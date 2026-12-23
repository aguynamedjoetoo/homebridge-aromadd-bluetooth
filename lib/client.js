'use strict';
const os = require('os');
const { Assembler, READ, buildFrame, startsWith } = require('./protocol');
const { withTimeout } = require('./timeout');

const UUIDS = { service: 'fff0', notify: 'fff1', write: 'fff2' };
const backend = () => (os.platform() === 'linux' ? require('./bluez') : require('./native'));

/** An open connection. The diffuser accepts one at a time, so keep it short. */
class Session {
  constructor(write) {
    this.write = write;
    this.replies = [];
    this.waiters = new Set();
    this.closed = false;
    this.changed = false; // whether anything but reads was sent
  }

  receive(payload) {
    this.replies.push(payload);
    for (const check of [...this.waiters]) check();
  }

  close() {
    this.closed = true;
    for (const check of [...this.waiters]) check();
  }

  /** The first reply after index `since` starting with `prefix`, or null on timeout. */
  waitFor(prefix, since, ms) {
    return new Promise((resolve, reject) => {
      let timer;
      const check = () => {
        const hit = this.replies.slice(since).find((p) => startsWith(p, prefix));
        if (!hit && !this.closed) return;
        clearTimeout(timer);
        this.waiters.delete(check);
        if (hit) resolve(hit);
        else reject(new Error('diffuser disconnected'));
      };
      timer = setTimeout(() => {
        this.waiters.delete(check);
        resolve(null);
      }, ms);
      this.waiters.add(check);
      check();
    });
  }

  /** Send a payload and wait for a reply starting with `expect` (its own first two bytes by default). */
  async request(payload, expect = payload.subarray(0, 2), ms = 5000) {
    if (this.closed) throw new Error('diffuser disconnected');
    if (payload[0] !== READ.power[0]) this.changed = true;
    const since = this.replies.length;
    await withTimeout(this.write(buildFrame(payload)), ms, 'write timed out');
    return this.waitFor(expect, since, ms);
  }
}

/**
 * Run `fn(session)`, retrying for about a minute as long as only reads were sent.
 * On Linux, another program with a raw Bluetooth socket (such as a Homebridge plugin using
 * noble's default mode) sends its own requests on our connection. When its request goes
 * first, BlueZ sees a reply it didn't ask for and drops the connection, so many attempts
 * can fail in a row.
 */
async function connectWithRetry(connect, fn, { attempts = 20, delayMs = 500, budgetMs = 60000, onRetry = () => {} } = {}) {
  const deadline = Date.now() + budgetMs;
  for (let attempt = 1; ; attempt++) {
    let session;
    try {
      return await connect((s) => {
        session = s;
        return fn(s);
      });
    } catch (err) {
      // After a change was sent, repeating it could spray twice.
      if ((session && session.changed) || attempt >= attempts || Date.now() >= deadline) throw err;
      onRetry(attempt, err);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/** noble sometimes rejects with plain strings. */
const asError = (err) => { throw err instanceof Error ? err : new Error(String(err)); };

/** Connect to the diffuser called `name`, run `fn(session)`, and always disconnect. */
async function withDiffuser(name, fn) {
  const assembler = new Assembler();
  const session = new Session();
  const handlers = {
    onData: (chunk) => assembler.feed(chunk).forEach((p) => session.receive(p)),
    onDisconnect: () => session.close(),
  };
  return backend().withConnection(name, UUIDS, handlers, async ({ write }) => {
    session.write = write;
    // The system can report a connection that has already failed, so make sure the diffuser answers.
    if (!(await session.request(READ.power))) throw new Error('connected, but the diffuser did not answer');
    return fn(session);
  }).catch(asError);
}

/** Names come from any device nearby, so remove characters that could control a terminal. */
const printable = (name) => name.replace(/[\p{Cc}\p{Cf}]/gu, '?');

const listNames = async (ms) => [...new Set((await backend().listNames(ms).catch(asError)).map(printable))].sort();

const stop = () => backend().stop();

module.exports = { Session, connectWithRetry, listNames, printable, stop, withDiffuser };
