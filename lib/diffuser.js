'use strict';
const { connectWithRetry } = require('./client');
const {
  ACK, PHASE, READ, REPORT, WEEK, WRITE_SCHEDULE,
  buildDay, buildScheduleWrite, dayOf, disableSlots, findSlot, scheduleWrites, withTimes,
} = require('./protocol');

const MAX_PAUSE = 900; // longest pause the vendor app allows
const RETRY_MS = 60000;

/**
 * There is no "spray now" command. Saving a schedule while the diffuser is on
 * restarts its cycle, and a cycle begins with a spray. So:
 *  - during a scheduled window that already uses the wanted length, save today's schedule unchanged
 *  - during any other scheduled window, change the running slot's length and put today's
 *    schedule back when its next spray is due, because putting it back also sprays
 *  - otherwise, save a temporary slot, let it spray once, then put today's schedule back
 *
 * `store` is { load(), save(state) } and keeps:
 *   original, applied, complete   the user's own schedule while scheduleMode replaces it
 *   pending                       a day still to be put back after a temporary change:
 *                                 { day, slots, temporary, scheduled }, where scheduled means
 *                                 it was made during a scheduled window
 */
class Diffuser {
  constructor({ connect, store, log, scheduleMode = 'app', schedule, spraySeconds = 7, attempts, connectDelayMs, retryMs = RETRY_MS }) {
    Object.assign(this, { connect, store, log, scheduleMode, schedule, spraySeconds, attempts, connectDelayMs, retryMs });
    this.queue = Promise.resolve();
    this.restoreAt = 0; // don't put the schedule back before this time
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
    // If the day no longer holds our change, it was never saved or was edited since, so leave it alone.
    const ours = !pending.temporary || dayOf(await this.readWeek(s), pending.day).toString('hex') === pending.temporary;
    if (ours) await this.write(s, buildScheduleWrite(1 << pending.day, Buffer.from(pending.slots, 'hex')));
    this.save({ pending: undefined });
  }

  /** Put the schedule back once it is due, and keep trying if that fails. */
  retryRestore() {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.enqueue(async () => {
        if (!this.state.pending) return;
        if (Date.now() < this.restoreAt) return this.retryRestore(); // another spray moved it
        await this.session((s) => this.restorePending(s));
        this.log.debug('Schedule restored.');
      }).catch(
        (err) => {
          this.log.warn(`Could not restore the schedule yet: ${err.message}`);
          this.retryRestore();
        });
    }, Math.max(this.retryMs, this.restoreAt - Date.now()));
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
    const clock = await this.read(s, 'clock');
    const day = clock[clock.length - 1] - 1; // 1 = Monday
    if (!(day >= 0 && day < 7)) throw new Error('the diffuser clock has no valid weekday');
    let today = dayOf(await this.readWeek(s), day);
    const { pending } = this.state;
    if (pending) {
      if (pending.scheduled && pending.day === day && today.toString('hex') === pending.temporary) {
        today = Buffer.from(pending.slots, 'hex'); // putting it back now would cause a spray of its own
      } else {
        await this.restorePending(s);
        today = dayOf(await this.readWeek(s), day);
      }
    }
    const report = await this.read(s, 'phase');
    if (report[0] === PHASE.spraying) return 'already-spraying';

    if (report[0] === PHASE.paused) {
      const slot = findSlot(today, report.subarray(5, 9));
      if (!slot || slot.spraySeconds === this.spraySeconds) {
        const since = s.replies.length;
        await this.write(s, buildScheduleWrite(1 << day, today));
        this.save({ pending: undefined });
        return this.watchSpray(s, since);
      }
      const temporary = withTimes(today, slot.offset, this.spraySeconds, Math.max(MAX_PAUSE, slot.pauseSeconds));
      const due = () => Date.now() + slot.pauseSeconds * 1000;
      this.restoreAt = due() + this.spraySeconds * 1000;
      const result = await this.sprayTemporary(s, day, today, temporary, true);
      this.restoreAt = due();
      return result;
    }

    this.restoreAt = 0;
    const temporary = buildDay({
      start: [0, 0], end: [23, 59], spraySeconds: this.spraySeconds, pauseSeconds: MAX_PAUSE,
    });
    const result = await this.sprayTemporary(s, day, today, temporary, false);
    await this.restorePending(s);
    return result;
  }

  async sprayTemporary(s, day, today, temporary, scheduled) {
    // Saved before writing, in case we are cut off.
    this.save({ pending: { day, slots: today.toString('hex'), temporary: temporary.toString('hex'), scheduled } });
    const since = s.replies.length;
    await this.write(s, buildScheduleWrite(1 << day, temporary));
    return this.watchSpray(s, since);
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
