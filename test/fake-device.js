'use strict';
const { Session } = require('../lib/client');
const { Assembler, buildFrame, dayOf, startsWith, WRITE_SCHEDULE, DAY } = require('../lib/protocol');

/** Simulates the behaviour measured on a real diffuser. */
class FakeDevice {
  constructor({ week, power = true, minute = 20 * 60, weekday = 2 }) {
    Object.assign(this, { week: Buffer.from(week), power, minute, weekday });
    this.sprays = [];
    this.writes = [];
    this.dropAfterWrites = Infinity; // cut the connection once this many schedule writes were made
    this.unreachable = 0; // refuse this many connections
    this.phase = this.activeSlot() ? 2 : 0;
  }

  activeSlot() {
    const day = dayOf(this.week, this.weekday - 1);
    for (let i = 0; i < DAY; i += 9) {
      const s = day.subarray(i, i + 9);
      const inside = this.minute >= s[0] * 60 + s[1] && this.minute < s[2] * 60 + s[3];
      if (this.power && s[4] & 1 && inside) return s;
    }
    return null;
  }

  phaseReport() {
    const slot = this.activeSlot();
    if (!slot) return [this.phase, 0, 7, 0, 90, 0, 0, 23, 59, 1];
    return [this.phase, ...slot.subarray(5, 9), ...slot.subarray(0, 4), 1];
  }

  connect = async (fn) => {
    if (this.unreachable-- > 0) throw new Error('not found');
    const incoming = new Assembler();
    const session = new Session(async (frame) => {
      for (const p of incoming.feed(frame)) this.handle(p, session);
    });
    return fn(session);
  };

  handle(p, session) {
    const reply = (...parts) => {
      const outgoing = new Assembler();
      const frame = buildFrame(Buffer.concat(parts.map((x) => Buffer.from(x))));
      for (let i = 0; i < frame.length; i += 17) outgoing.feed(frame.subarray(i, i + 17)).forEach((r) => session.receive(r));
    };
    if (p[0] === 0x52) {
      const data = {
        0x02: [0x07, 0xe9, 1, 1, 20, 0, 0, this.weekday], 0x08: [this.power ? 1 : 0],
        0x09: this.phaseReport(), 0x15: this.week,
      }[p[1]];
      return reply(p, data);
    }
    if (!startsWith(p, WRITE_SCHEDULE)) throw new Error(`unexpected command ${p.toString('hex')}`);
    this.writes.push(p);
    for (let day = 0; day < 7; day++) if (p[2] & (1 << day)) p.copy(this.week, day * DAY, 3);
    const slot = this.activeSlot();
    this.phase = slot ? 2 : 0;
    if (slot) this.sprays.push(slot.readUInt16BE(5));
    if (this.writes.length >= this.dropAfterWrites) {
      this.dropAfterWrites = Infinity;
      return session.close();
    }
    reply(WRITE_SCHEDULE, 'ACK');
    if (slot) for (const phase of [1, 2]) reply([0x53, 0x09, phase], slot.subarray(5, 9), slot.subarray(0, 4), [1]);
  }
}

module.exports = { FakeDevice };
