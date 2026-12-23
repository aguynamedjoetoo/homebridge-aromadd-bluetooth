'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FakeDevice } = require('./fake-device');
const { Diffuser } = require('../lib/diffuser');
const { parseDiffuser } = require('../lib/config');
const { printable } = require('../lib/client');
const { AromaddPlatform, PLATFORM, SpraySwitch, describe, fileStore } = require('../lib/platform');
const { Assembler, buildDay, buildFrame, disableSlots, scheduleWrites } = require('../lib/protocol');

const log = { debug() {}, info() {}, warn() {}, error() {} };
const DAYTIME = Buffer.concat(Array(7).fill(buildDay({ start: [9, 0], end: [21, 0], spraySeconds: 7, pauseSeconds: 300 })));
const OFF = disableSlots(DAYTIME);
const NIGHT = 23 * 60;

function memoryStore(state) {
  return { state, load() { return this.state; }, save(s) { this.state = JSON.parse(JSON.stringify(s)); } };
}
const make = (device, options = {}) =>
  new Diffuser({ connect: device.connect, store: memoryStore(), log, retryMs: 5, connectDelayMs: 0, attempts: 5, ...options });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('frames match bytes captured from a real diffuser', () => {
  assert.equal(buildFrame(Buffer.from('570801', 'hex')).toString('hex'), 'a5aaac5e570801c5ccca');
});

test('assembler handles chunks, noise, bad checksums and trailer bytes inside a payload', () => {
  const tricky = Buffer.from('5215c5ccca01', 'hex');
  const bad = buildFrame(Buffer.from('520801', 'hex'));
  bad[3] ^= 1;
  const stream = Buffer.concat([Buffer.from('0011a5', 'hex'), buildFrame(tricky), bad, buildFrame(Buffer.from('520300', 'hex'))]);
  const a = new Assembler();
  const out = [...stream].flatMap((b) => a.feed(Buffer.from([b])));
  assert.deepEqual(out.map((p) => p.toString('hex')), ['5215c5ccca01', '520300']);
});

test('assembler stays small and fast on data made to be slow, then recovers', () => {
  const chunk = (hex) => Buffer.concat(Array(60).fill(Buffer.from(hex, 'hex')));
  for (const junk of ['010101', 'c5ccca', 'a5aaac', 'a5aaacc5ccca']) {
    const a = new Assembler();
    a.feed(Buffer.from('a5aaac01', 'hex'));
    const start = Date.now();
    for (let i = 0; i < 600; i++) {
      a.feed(chunk(junk));
      assert.ok(a.buf.length <= 1024);
    }
    assert.ok(Date.now() - start < 2000, `${junk} took ${Date.now() - start}ms`);
    for (let i = 0; i < 9; i++) a.feed(Buffer.alloc(180));
    assert.deepEqual(a.feed(buildFrame(Buffer.from('520801', 'hex'))).map((p) => p.toString('hex')), ['520801']);
  }
});

test('names from nearby devices cannot control the terminal', () => {
  assert.equal(printable('Caf\u00e9 \u{1f33f}'), 'Caf\u00e9 \u{1f33f}');
  assert.equal(printable('a\x1b[2Jb\nc\u202ed\x9b'), 'a?[2Jb?c?d?');
});

test('invalid settings are reported and never remove accessories', () => {
  for (const diffusers of [{}, 'x', 5, [null], [5], [{}], [{ bluetoothName: 5 }]]) {
    const errors = [];
    const api = {
      on() {}, hap: { uuid: { generate: (x) => x } },
      unregisterPlatformAccessories: () => assert.fail('removed an accessory'),
    };
    const platform = new AromaddPlatform({ ...log, error: (m) => errors.push(m) }, { diffusers }, api);
    platform.configureAccessory({ UUID: 'saved' });
    platform.start();
    assert.equal(errors.length, 1, JSON.stringify(diffusers));
  }
});

test('inside a scheduled window: one write, one spray, schedule unchanged', async () => {
  const device = new FakeDevice({ week: DAYTIME });
  assert.equal(await make(device).spray(), 'sprayed');
  assert.deepEqual(device.sprays, [7]);
  assert.equal(device.writes.length, 1);
  assert.ok(device.week.equals(DAYTIME));
});

// Two slots, so that only the running one may change. The short pause keeps the tests fast.
const slotDay = (pauseSeconds) => Buffer.concat([
  buildDay({ start: [1, 0], end: [2, 0], spraySeconds: 9, pauseSeconds }).subarray(0, 9),
  buildDay({ start: [9, 0], end: [21, 0], spraySeconds: 7, pauseSeconds }).subarray(0, 36),
]);
const weekOf = (day) => Buffer.concat(Array(7).fill(day));

test('inside a window with another length: sprays the configured length, restores when the next spray is due', async () => {
  const week = weekOf(slotDay(1));
  const device = new FakeDevice({ week });
  const store = memoryStore();
  assert.equal(await make(device, { store, spraySeconds: 20 }).spray(), 'sprayed');
  assert.deepEqual(device.sprays, [20]);
  assert.ok(store.state.pending);
  const today = device.week.subarray(45, 90);
  assert.ok(today.subarray(0, 9).equals(week.subarray(0, 9)));
  assert.equal(today.readUInt16BE(9 + 7), 900);
  await sleep(500);
  assert.deepEqual(device.sprays, [20]);
  await sleep(1000);
  assert.deepEqual(device.sprays, [20, 7]);
  assert.ok(device.week.equals(week));
  assert.equal(store.state.pending, undefined);
});

test('a second trigger before the schedule is back sprays once more and postpones the restore', async () => {
  const week = weekOf(slotDay(1));
  const device = new FakeDevice({ week });
  const diffuser = make(device, { spraySeconds: 20 });
  await diffuser.spray();
  await sleep(600);
  await diffuser.spray();
  assert.deepEqual(device.sprays, [20, 20]);
  await sleep(600);
  assert.deepEqual(device.sprays, [20, 20]);
  await sleep(900);
  assert.deepEqual(device.sprays, [20, 20, 7]);
  assert.ok(device.week.equals(week));
});

test('a trigger after the window ended still restores the real schedule', async () => {
  const week = weekOf(slotDay(300));
  const device = new FakeDevice({ week });
  const diffuser = make(device, { spraySeconds: 20 });
  await diffuser.spray();
  device.minute = NIGHT;
  device.phase = 0;
  await diffuser.spray();
  assert.deepEqual(device.sprays, [20, 20]);
  assert.ok(device.week.equals(week));
});

test('a changed length is undone after a restart, unless the schedule was edited since', async () => {
  const week = weekOf(slotDay(300));
  for (const edited of [false, true]) {
    const device = new FakeDevice({ week });
    const store = memoryStore();
    device.dropAfterWrites = 1;
    await assert.rejects(make(device, { store, spraySeconds: 20 }).spray(), /disconnected/);
    if (edited) device.week = Buffer.from(DAYTIME);
    await make(device, { store }).applySchedule();
    assert.ok(device.week.equals(edited ? DAYTIME : week));
    assert.equal(store.state.pending, undefined);
  }
});

test('outside the window: temporary slot sprays once, then is removed', async () => {
  for (let weekday = 1; weekday <= 7; weekday++) {
    const device = new FakeDevice({ week: DAYTIME, minute: NIGHT, weekday });
    assert.equal(await make(device, { spraySeconds: 12 }).spray(), 'sprayed');
    assert.deepEqual(device.sprays, [12]);
    assert.ok(device.week.equals(DAYTIME));
  }
});

test('switched off: nothing is written', async () => {
  const device = new FakeDevice({ week: DAYTIME, power: false });
  assert.equal(await make(device).spray(), 'off');
  assert.equal(device.writes.length, 0);
});

test('already spraying: nothing is written', async () => {
  const device = new FakeDevice({ week: DAYTIME });
  device.phase = 1;
  assert.equal(await make(device).spray(), 'already-spraying');
  assert.equal(device.writes.length, 0);
});

test('connection problems before sending are retried, then reported', async () => {
  const device = new FakeDevice({ week: DAYTIME });
  device.unreachable = 4;
  assert.equal(await make(device).spray(), 'sprayed');
  device.unreachable = 9;
  await assert.rejects(make(device).spray(), /not found/);
});

test('a stalled read is retried, but nothing is repeated once a change was sent', async () => {
  const device = new FakeDevice({ week: DAYTIME });
  const { handle } = device;
  let stalls = 2;
  device.handle = function (p, session) {
    if (p[1] === 0x02 && stalls-- > 0) return session.close();
    return handle.call(this, p, session);
  };
  assert.equal(await make(device).spray(), 'sprayed');
  assert.deepEqual(device.sprays, [7]);

  device.dropAfterWrites = 2;
  await assert.rejects(make(device).spray(), /disconnected/);
  assert.deepEqual(device.sprays, [7, 7]);
});

test('a temporary slot is removed later if the connection drops, even after a restart', async () => {
  for (const drop of [1, 2]) {
    for (const restart of [false, true]) {
      const device = new FakeDevice({ week: DAYTIME, minute: NIGHT });
      device.dropAfterWrites = drop;
      const store = memoryStore();
      await assert.rejects(make(device, { store, retryMs: restart ? 1e6 : 5 }).spray(), /disconnected/);
      assert.ok(store.state.pending);
      if (restart) await make(device, { store }).applySchedule();
      else await sleep(50);
      assert.ok(device.week.equals(DAYTIME));
      assert.equal(store.state.pending, undefined);
    }
  }
});

test('app mode never touches the diffuser at startup', async () => {
  const device = new FakeDevice({ week: DAYTIME });
  device.connect = () => assert.fail('connected');
  assert.equal(await make(device).applySchedule(), false);
});

test('off mode disables the schedule, still sprays on demand, and app mode restores it', async () => {
  const device = new FakeDevice({ week: DAYTIME });
  const store = memoryStore();
  const off = make(device, { store, scheduleMode: 'off' });
  assert.equal(await off.applySchedule(), true);
  assert.ok(device.week.equals(OFF));
  assert.deepEqual(device.sprays, []);
  assert.equal(await off.applySchedule(), false);
  assert.equal(await off.spray(), 'sprayed');
  assert.deepEqual(device.sprays, [7]);
  assert.ok(device.week.equals(OFF));
  assert.equal(await make(device, { store }).applySchedule(), true);
  assert.ok(device.week.equals(DAYTIME));
  assert.equal(store.state.original, undefined);
});

test('custom mode writes the configured schedule and remembers the original', async () => {
  const device = new FakeDevice({ week: DAYTIME });
  const store = memoryStore();
  const schedule = { start: [8, 0], end: [9, 0], spraySeconds: 5, pauseSeconds: 600 };
  await make(device, { store, scheduleMode: 'custom', schedule }).applySchedule();
  assert.ok(device.week.equals(Buffer.concat(Array(7).fill(buildDay(schedule)))));
  await make(device, { store }).applySchedule();
  assert.ok(device.week.equals(DAYTIME));
});

test('an interrupted schedule change never loses the original', async () => {
  const mixed = Buffer.concat(Array.from({ length: 7 }, (_, d) => buildDay({ start: [d, 0], end: [d + 1, 0], spraySeconds: 7, pauseSeconds: 300 })));
  for (let drop = 1; drop <= 7; drop++) {
    const device = new FakeDevice({ week: mixed, minute: NIGHT });
    const store = memoryStore();
    device.dropAfterWrites = drop;
    await assert.rejects(make(device, { store, scheduleMode: 'off' }).applySchedule());
    await make(device, { store, scheduleMode: 'off' }).applySchedule();
    assert.ok(device.week.equals(disableSlots(mixed)));
    device.dropAfterWrites = device.writes.length + drop;
    await assert.rejects(make(device, { store }).applySchedule());
    await make(device, { store }).applySchedule();
    assert.ok(device.week.equals(mixed));
  }
});

test('edits made in the vendor app win when returning to app mode', async () => {
  const device = new FakeDevice({ week: DAYTIME });
  const store = memoryStore();
  await make(device, { store, scheduleMode: 'off' }).applySchedule();
  const edited = Buffer.concat(Array(7).fill(buildDay({ start: [1, 0], end: [2, 0] })));
  device.week = Buffer.from(edited);
  await make(device, { store }).applySchedule();
  assert.ok(device.week.equals(edited));
});

test('identical days share one write', () => {
  assert.equal(scheduleWrites(DAYTIME, OFF).length, 1);
  assert.equal(scheduleWrites(DAYTIME, OFF)[0][2], 0x7f);
  assert.equal(scheduleWrites(DAYTIME, DAYTIME).length, 0);
});

test('config defaults and limits', () => {
  const c = parseDiffuser({ bluetoothName: 'x', spraySeconds: 9999, scheduleMode: 'nope', schedule: { start: '25:00', end: '7:05' } });
  assert.equal(c.spraySeconds, 120);
  assert.equal(c.scheduleMode, 'app');
  assert.deepEqual([c.schedule.start, c.schedule.end], [[9, 0], [7, 5]]);
});

test('switch turns itself off, and ignores triggers while busy or cooling down', async () => {
  let sprays = 0;
  let value;
  const on = { onGet() { return this; }, onSet() { return this; }, updateValue(v) { value = v; } };
  const sw = new SpraySwitch({
    service: { getCharacteristic: () => on }, Characteristic: {}, log,
    settings: { name: 'x', cooldownMinutes: 5 },
    diffuser: { spray: async () => { sprays++; return 'sprayed'; } },
  });
  sw.set(true);
  sw.set(true);
  assert.equal(sw.active, true);
  await sw.done;
  assert.equal(value, false);
  sw.set(true);
  await sw.done;
  assert.equal(sprays, 1);
});

test('state file survives, and a damaged one is not overwritten', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aromadd-')), 's.json');
  const store = fileStore(file);
  assert.deepEqual(store.load(), {});
  store.save({ original: 'ab' });
  assert.deepEqual(store.load(), { original: 'ab' });
  fs.writeFileSync(file, '{');
  assert.throws(() => store.load());
});

test('errors are described even when they are not Errors', () => {
  assert.equal(describe(new Error('boom')), 'boom');
  for (const odd of [undefined, null, 'text', 5, { code: 7 }, new Error('')]) {
    assert.ok(!/^undefined$/.test(describe(odd)) || odd === undefined);
    assert.ok(describe(odd).length > 0);
  }
  assert.match(describe({ code: 7 }), /code: 7/);
});

test('package and settings form meet what Homebridge checks for verification', () => {
  const pkg = require('../package.json');
  const { schema, pluginAlias } = require('../config.schema.json');
  assert.equal(pluginAlias, PLATFORM);
  assert.match(pkg.bugs.url, /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues$/);
  for (const script of ['preinstall', 'install', 'postinstall']) assert.equal(pkg.scripts[script], undefined);
  // "required" must be a list on the object, never true on a field
  assert.deepEqual(JSON.stringify(schema).match(/"required":[^[]/g), null);
});

test('a diffuser name is always text', () => {
  const names = [' Hall ', 123, '  ', {}, null].map((name) => parseDiffuser({ name }).name);
  assert.deepEqual(names, ['Hall', '123', 'Diffuser', 'Diffuser', 'Diffuser']);
});
