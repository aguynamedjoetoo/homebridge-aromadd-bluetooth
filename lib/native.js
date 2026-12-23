'use strict';
// Bluetooth on macOS and Windows, through noble. It's an optional dependency, because its
// install step fails on Linux, where lib/bluez.js is used instead.
const { withTimeout } = require('./timeout');

let shared;

function load() {
  if (!shared) {
    try {
      shared = require('@stoprocent/noble');
    } catch (err) {
      throw new Error(`the Bluetooth library could not be loaded: ${err.message}`);
    }
    shared.on('warning', () => {});
  }
  return shared;
}

async function scan(onDiscover, fn) {
  const ble = load();
  await ble.waitForPoweredOnAsync(10000);
  ble.on('discover', onDiscover);
  try {
    await ble.startScanningAsync([], true);
    return await fn();
  } finally {
    ble.removeListener('discover', onDiscover);
    await ble.stopScanningAsync().catch(() => {});
  }
}

const nameOf = (peripheral) => peripheral.advertisement && peripheral.advertisement.localName;

async function withConnection(name, { service, notify, write }, { onData, onDisconnect }, fn) {
  let resolve;
  const found = new Promise((r) => { resolve = r; });
  const peripheral = await scan((p) => nameOf(p) === name && resolve(p),
    () => withTimeout(found, 20000, `"${name}" not found. Is it in range, and is the Aromadd app closed?`));
  peripheral.once('disconnect', onDisconnect);
  try {
    await withTimeout(peripheral.connectAsync(), 15000, 'connection timed out');
    const { characteristics } = await withTimeout(
      peripheral.discoverSomeServicesAndCharacteristicsAsync([service], [notify, write]), 15000, 'discovery timed out');
    const find = (uuid) => characteristics.find((c) => c.uuid.toLowerCase().replace(/^0000|-?0000-?1000.*$/g, '') === uuid);
    const rx = find(notify);
    const tx = find(write);
    if (!rx || !tx) throw new Error('not a supported diffuser: FFF1/FFF2 missing');
    rx.on('data', onData);
    await withTimeout(rx.subscribeAsync(), 10000, 'subscribe timed out');
    return await fn({ write: (data) => tx.writeAsync(data, false) });
  } finally {
    peripheral.removeListener('disconnect', onDisconnect);
    await withTimeout(peripheral.disconnectAsync(), 5000, 'disconnect timed out').catch(() => {});
  }
}

async function listNames(ms) {
  const names = [];
  await scan((p) => nameOf(p) && names.push(nameOf(p)), () => new Promise((resolve) => setTimeout(resolve, ms)));
  return names;
}

module.exports = { listNames, stop: () => shared && shared.stop(), withConnection };
