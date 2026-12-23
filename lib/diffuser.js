'use strict';
const { connectWithRetry } = require('./client');
const {
  ACK, PHASE, READ, REPORT, WEEK, WRITE_SCHEDULE,
  buildDay, buildScheduleWrite, dayOf, disableSlots, scheduleWrites,
} = require('./protocol');

const MAX_PAUSE = 900; // longest pause the vendor app allows
const RETRY_MS = 60000;

/**
 * There is no "spray now" command. Saving a schedule while the diffuser is on
 * restarts its cycle, and a cycle begins with a spray. So:
 *  - during a scheduled window, save today's schedule unchanged
 *  - otherwise, save a temporary slot, let it spray once, then put today's schedule back
 *
 * `store` is { load(), save(state) } and keeps:
 *   original, applied, complete   the user's own schedule while scheduleMode replaces it
 *   pending                       a day still to be put back after a temporary slot
 */
class Diffuser {
  constructor({ connect, store, log, scheduleMode = 'app', schedule, spraySeconds = 7, attempts, connectDelayMs, retryMs = RETRY_MS }) {
    Object.assign(this, { connect, store, log, scheduleMode, schedule, spraySeconds, attempts, connectDelayMs, retryMs });
    this.queue = Promise.resolve();
    this.state = store.load() || {};
  }

  /** Run operations one at a time. */
  enqueue(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => {});
    return run;
  }

  save(changes) {
    this.state = { ...this.state, ...changes };
    this.store.save(this.state);
  }

  session(fn) {
    return connectWithRetry(this.connect, fn, {
      attempts: this.attempts,
      delayMs: this.connectDelayMs,
      onRetry: (attempt, err) => this.log.debug(`Connection attempt ${attempt} failed: ${err.message}`),
    });
  }

  async read(s, name) {
    const reply = await s.request(READ[name]);
    if (!reply) throw new Error(`no reply when reading the ${name}`);
    return reply.subarray(2);
  }

  async readWeek(s) {
    const week = await this.read(s, 'schedule');
    if (week.length !== WEEK) throw new Error('unexpected schedule format');
    return week;
  }

  async write(s, payload) {
    const reply = await s.request(payload, WRITE_SCHEDULE);
    if (!reply || !reply.subarray(2).equals(ACK)) throw new Error('schedule write not confirmed');
  }

  async restorePending(s) {
    const { pending } = this.state;
    if (!pending) return;
    await this.write(s, buildScheduleWrite(1 << pending.day, Buffer.from(pending.slots, 'hex')));
    this.save({ pending: undefined });
  }

  /** Keep trying to remove a temporary slot that could not be removed right away. */
  retryRestore() {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.enqueue(() => this.session((s) => this.restorePending(s))).then(
        () => this.log.info('Schedule restored.'),
        (err) => {
          this.log.warn(`Could not restore the schedule yet: ${err.message}`);
          this.retryRestore();
        });
    }, this.retryMs);
    if (this.retryTimer.unref) this.retryTimer.unref();
  }

  /** Spray once. Resolves to 'sprayed', 'already-spraying', 'off' or 'no-spray'. */
  spray() {
    return this.enqueue(async () => {
      try {
        return await this.session((s) => this.sprayOnce(s));
      } finally {
        if (this.state.pending) this.retryRestore();
      }
    });
  }

  async sprayOnce(s) {
    if (!(await this.read(s, 'power'))[0]) return 'off';
    await this.restorePending(s);
    const phase = (await this.read(s, 'phase'))[0];
    if (phase === PHASE.spraying) return 'already-spraying';
    const clock = await this.read(s, 'clock');
    const day = clock[clock.length - 1] - 1; // 1 = Monday
    if (!(day >= 0 && day < 7)) throw new Error('the diffuser clock has no valid weekday');
    const today = dayOf(await this.readWeek(s), day);

    if (phase === PHASE.paused) {
      const since = s.replies.length;
      await this.write(s, buildScheduleWrite(1 << day, today));
      return this.watchSpray(s, since);
    }

    const temporary = buildDay({
      start: [0, 0], end: [23, 59], spraySeconds: this.spraySeconds, pauseSeconds: MAX_PAUSE,
    });
    this.save({ pending: { day, slots: today.toString('hex') } }); // before writing, in case we are cut off
    const since = s.replies.length;
    await this.write(s, buildScheduleWrite(1 << day, temporary));
    const result = await this.watchSpray(s, since);
    await this.restorePending(s);
    return result;
  }

  async watchSpray(s, since) {
    const report = await s.waitFor(REPORT.spraying, since, 5000);
    if (!report) return 'no-spray';
    const seconds = report.readUInt16BE(3);
    this.log.debug(`Spraying for ${seconds}s`);
    await s.waitFor(REPORT.paused, since, (seconds + 3) * 1000);
    return 'sprayed';
  }

  wantedWeek(current) {
    if (this.scheduleMode === 'off') return disableSlots(current);
    return Buffer.concat(Array.from({ length: 7 }, () => buildDay(this.schedule)));
  }

  /** Make the diffuser's own schedule match scheduleMode. Does nothing in 'app' mode unless there is something to undo. */
  applySchedule() {
    if (this.scheduleMode === 'app' && !this.state.original && !this.state.pending) return Promise.resolve(false);
    return this.enqueue(() => this.session(async (s) => {
      await this.restorePending(s);
      const current = await this.readWeek(s);
      const { original, applied, complete } = this.state;
      const editedSince = complete && current.toString('hex') !== applied;

      let wanted;
      if (this.scheduleMode === 'app') {
        if (!original) return false;
        wanted = editedSince ? current : Buffer.from(original, 'hex');
      } else {
        // Remember the user's own schedule, including edits made in the vendor app since.
        if (!original || editedSince) this.save({ original: current.toString('hex') });
        wanted = this.wantedWeek(current);
      }

      this.save({ applied: wanted.toString('hex'), complete: false });
      const writes = scheduleWrites(current, wanted);
      for (const payload of writes) await this.write(s, payload);
      if (writes.length && !(await this.readWeek(s)).equals(wanted)) {
        throw new Error('the schedule did not match after writing it');
      }
      this.save(this.scheduleMode === 'app'
        ? { original: undefined, applied: undefined, complete: undefined }
        : { complete: true });
      return writes.length > 0;
    }));
  }
}

module.exports = { Diffuser };
