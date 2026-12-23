#!/usr/bin/env node
'use strict';
// Read-only: never sprays.
//   aromadd-check          list nearby Bluetooth names
//   aromadd-check <name>   connect and read the diffuser's state
const client = require('../lib/client');
const { READ, WEEK, dayOf } = require('../lib/protocol');

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const two = (n) => String(n).padStart(2, '0');

async function check(name) {
  const retry = { onRetry: (n, err) => console.log(`Attempt ${n} failed (${err.message}), trying again...`) };
  await client.connectWithRetry((fn) => client.withDiffuser(name, fn), async (s) => {
    console.log(`Connected to ${name}`);
    const read = async (key) => {
      const reply = await s.request(READ[key]);
      if (!reply) throw new Error(`no reply when reading the ${key}`);
      return reply.subarray(2);
    };
    console.log(`Power: ${(await read('power'))[0] ? 'on' : 'off'}`);
    console.log(`State: ${['idle', 'spraying', 'paused'][(await read('phase'))[0]] || 'unknown'}`);
    const clock = await read('clock');
    console.log(`Clock: ${DAYS[clock[clock.length - 1] - 1]} ${two(clock[4])}:${two(clock[5])}`);
    const week = await read('schedule');
    if (week.length !== WEEK) throw new Error('unexpected schedule format');
    for (let day = 0; day < 7; day++) {
      const slots = dayOf(week, day);
      for (let i = 0; i < slots.length; i += 9) {
        const t = slots.subarray(i, i + 9);
        if (t[4] & 0x0f) {
          console.log(`${DAYS[day]}: ${two(t[0])}:${two(t[1])}-${two(t[2])}:${two(t[3])}, `
            + `spray ${t.readUInt16BE(5)}s, pause ${t.readUInt16BE(7)}s`);
        }
      }
    }
  }, retry);
}

async function main() {
  const name = process.argv[2];
  if (name) return check(name);
  const names = await client.listNames(10000);
  console.log(names.length ? names.join('\n') : 'No named Bluetooth devices found.');
}

main().then(() => 0, (err) => {
  console.error(`Failed: ${err.message}`);
  return 1;
}).then((code) => {
  client.stop();
  process.exit(code);
});
