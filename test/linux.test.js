'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const net = require('net');
const os = require('os');
const path = require('path');

/** Run the real Linux code path against a given D-Bus socket. */
async function connectWith(socket) {
  const { platform } = os;
  const before = process.env.DBUS_SYSTEM_BUS_ADDRESS;
  os.platform = () => 'linux';
  process.env.DBUS_SYSTEM_BUS_ADDRESS = `unix:path=${socket}`;
  try {
    return await require('../lib/client').withDiffuser('x', () => assert.fail('connected'));
  } finally {
    os.platform = platform;
    if (before === undefined) delete process.env.DBUS_SYSTEM_BUS_ADDRESS;
    else process.env.DBUS_SYSTEM_BUS_ADDRESS = before;
  }
}

test('a missing Bluetooth service is reported, not a crash, every time', async () => {
  for (let i = 0; i < 2; i++) await assert.rejects(connectWith('/nonexistent/bus'), /Bluetooth service unavailable/);
});

test('a Bluetooth service that hangs up is reported, not a crash', async () => {
  const socket = path.join(os.tmpdir(), `aromadd-${process.pid}.sock`);
  const server = net.createServer((c) => c.on('error', () => {}).destroy());
  await new Promise((resolve) => server.listen(socket, resolve));
  try {
    await assert.rejects(connectWith(socket), /Bluetooth|powered on/);
  } finally {
    server.close();
  }
});

test('the Linux path loads no native code', () => {
  assert.ok(Object.keys(require.cache).some((f) => f.includes('dbus-native')));
  assert.deepEqual(Object.keys(require.cache).filter((f) => f.endsWith('.node')), []);
});
