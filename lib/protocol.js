'use strict';
// Aroma-Link frames: A5 AA AC | XOR(payload) | payload | C5 CC CA

const HEADER = Buffer.from('a5aaac', 'hex');
const TRAILER = Buffer.from('c5ccca', 'hex');
const SLOT = 9;
const DAY = 5 * SLOT;
const WEEK = 7 * DAY;
const MAX_FRAME = 1024; // the longest real one, a week's schedule, is 324 bytes

const hex = (s) => Buffer.from(s, 'hex');
const READ = { clock: hex('5202'), power: hex('5208'), phase: hex('5209'), schedule: hex('5215') };
const WRITE_SCHEDULE = hex('5716');
const REPORT = { spraying: hex('530901'), paused: hex('530902') };
const ACK = Buffer.from('ACK');
const PHASE = { idle: 0, spraying: 1, paused: 2 };

const xor = (data) => data.reduce((a, b) => a ^ b, 0);
const startsWith = (data, prefix) => data.subarray(0, prefix.length).equals(prefix);

function buildFrame(payload) {
  return Buffer.concat([HEADER, Buffer.from([xor(payload)]), payload, TRAILER]);
}

/**
 * Where the payload of the frame at the start of `buf` ends, or -1. The trailer bytes can
 * also occur inside a payload, so the checksum decides. One pass, because anyone nearby
 * can imitate a diffuser and send data made to be slow to check.
 */
function payloadEnd(buf) {
  let sum = 0;
  for (let i = 4; i + TRAILER.length <= buf.length; i++) {
    if (i >= 6 && sum === buf[3] && startsWith(buf.subarray(i), TRAILER)) return i;
    sum ^= buf[i];
  }
  return -1;
}

/** Joins notification chunks into checksum-verified payloads. */
class Assembler {
  constructor() {
    this.buf = Buffer.alloc(0);
  }

  feed(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out = [];
    for (;;) {
      const start = this.buf.indexOf(HEADER);
      if (start < 0) {
        this.buf = this.buf.subarray(-2);
        return out;
      }
      this.buf = this.buf.subarray(start);
      const end = payloadEnd(this.buf);
      if (end < 0) {
        const next = this.buf.indexOf(HEADER, 3);
        if (next < 0) {
          if (this.buf.length > MAX_FRAME) this.buf = Buffer.alloc(0); // not a real frame
          return out;
        }
        this.buf = this.buf.subarray(next); // a new frame started, so the old one is lost
        continue;
      }
      out.push(Buffer.from(this.buf.subarray(4, end)));
      this.buf = this.buf.subarray(end + TRAILER.length);
    }
  }
}

function buildSlot({ start = [0, 0], end = [0, 0], enabled = false, spraySeconds = 10, pauseSeconds = 120 }) {
  const slot = Buffer.alloc(SLOT);
  slot.set([...start, ...end, enabled ? 0x11 : 0x10]);
  slot.writeUInt16BE(spraySeconds, 5);
  slot.writeUInt16BE(pauseSeconds, 7);
  return slot;
}

/** One day: a single enabled slot, the other four disabled. */
const buildDay = (slot) =>
  Buffer.concat([buildSlot({ ...slot, enabled: true }), ...Array.from({ length: 4 }, () => buildSlot({}))]);

/** The same day or week with every slot's enabled flag (the low nibble) cleared. */
function disableSlots(slots) {
  const out = Buffer.from(slots);
  for (let i = 4; i < out.length; i += SLOT) out[i] &= 0xf0;
  return out;
}

/** The enabled slot of a day with these start and end times (start h, m, end h, m), if there is one. */
function findSlot(day, times) {
  for (let offset = 0; offset < DAY; offset += SLOT) {
    const slot = day.subarray(offset, offset + SLOT);
    if ((slot[4] & 1) && slot.subarray(0, 4).equals(times)) {
      return { offset, spraySeconds: slot.readUInt16BE(5), pauseSeconds: slot.readUInt16BE(7) };
    }
  }
  return undefined;
}

/** The same day with other spray and pause times for the slot at `offset`. */
function withTimes(day, offset, spraySeconds, pauseSeconds) {
  const out = Buffer.from(day);
  out.writeUInt16BE(spraySeconds, offset + 5);
  out.writeUInt16BE(pauseSeconds, offset + 7);
  return out;
}

const dayOf = (week, day) => week.subarray(day * DAY, (day + 1) * DAY);

/** Writes that turn `from` into `to`, with identical days sharing one message. */
function scheduleWrites(from, to) {
  const masks = new Map();
  for (let day = 0; day < 7; day++) {
    if (dayOf(from, day).equals(dayOf(to, day))) continue;
    const key = dayOf(to, day).toString('hex');
    masks.set(key, (masks.get(key) || 0) | (1 << day));
  }
  return [...masks].map(([slots, mask]) => buildScheduleWrite(mask, hex(slots)));
}

/** Day mask: bit 0 = Monday. */
const buildScheduleWrite = (mask, slots) => Buffer.concat([WRITE_SCHEDULE, Buffer.from([mask]), slots]);

module.exports = {
  ACK, DAY, PHASE, READ, REPORT, WEEK, WRITE_SCHEDULE,
  Assembler, buildDay, buildFrame, buildScheduleWrite, buildSlot, dayOf, disableSlots, findSlot, scheduleWrites, startsWith, withTimes,
};
