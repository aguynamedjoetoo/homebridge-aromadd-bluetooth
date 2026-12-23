'use strict';
// Bluetooth on Linux: talks to the system's Bluetooth service (BlueZ) over D-Bus.
// Needs no root and no native code, and leaves other programs' connections alone.
const dbus = require('dbus-native');
const { withTimeout } = require('./timeout');

const BLUEZ = 'org.bluez';
const ADAPTER = 'org.bluez.Adapter1';
const DEVICE = 'org.bluez.Device1';
const GATT_SERVICE = 'org.bluez.GattService1';
const CHARACTERISTIC = 'org.bluez.GattCharacteristic1';
const OBJECTS = 'org.freedesktop.DBus.ObjectManager';
const PROPERTIES = 'org.freedesktop.DBus.Properties';
const uuid = (short) => `0000${short}-0000-1000-8000-00805f9b34fb`;

function explain(err) {
  if (/AccessDenied/.test(err.dbusName)) {
    return new Error('this user is not allowed to use Bluetooth. See "Bluetooth permission" in the README.');
  }
  if (/ServiceUnknown|NameHasNoOwner/.test(err.dbusName)) return new Error('Bluetooth service unavailable: BlueZ is not running');
  return new Error(err.message || String(err));
}

/** A live copy of BlueZ's objects: path -> interface -> property -> value. */
class Bluez {
  /** `failed` rejects when the D-Bus connection is lost. */
  constructor(bus, failed) {
    this.bus = bus;
    this.failed = failed;
    this.objects = new Map();
    this.watchers = new Set();
    this.onValue = () => {};
    bus.connection.on('message', (msg) => {
      if (msg.type === dbus.messageType.signal) this.signal(msg);
    });
  }

  async call(path, iface, member, signature = '', body = [], ms = 10000, destination = BLUEZ) {
    const reply = new Promise((resolve, reject) => {
      this.bus.invoke({ destination, path, interface: iface, member, signature, body }, { timeout: ms },
        (err, ...values) => (err ? reject(err) : resolve(values)));
    });
    try {
      return await withTimeout(Promise.race([reply, this.failed]), ms, `Bluetooth service did not answer (${member})`);
    } catch (err) {
      throw explain(err);
    }
  }

  async start() {
    const daemon = 'org.freedesktop.DBus';
    await this.call('/org/freedesktop/DBus', daemon, 'AddMatch', 's', [`type='signal',sender='${BLUEZ}'`], 10000, daemon);
    const [objects] = await this.call('/', OBJECTS, 'GetManagedObjects');
    for (const [path, interfaces] of Object.entries(objects)) this.add(path, interfaces);
    const adapters = [...this.objects].filter(([, o]) => o[ADAPTER]);
    if (!adapters.length) throw new Error('no Bluetooth adapter found');
    const on = adapters.find(([, o]) => o[ADAPTER].Powered);
    if (!on) throw new Error('Bluetooth is turned off');
    [this.adapter] = on;
  }

  add(path, interfaces) {
    const object = this.objects.get(path) || {};
    this.objects.set(path, object);
    for (const [iface, props] of Object.entries(interfaces)) this.update(object, iface, props);
  }

  update(object, iface, props) {
    object[iface] = object[iface] || {};
    Object.assign(object[iface], props);
  }

  signal({ path, interface: iface, member, body }) {
    if (iface === OBJECTS && member === 'InterfacesAdded') this.add(body[0], body[1]);
    else if (iface === OBJECTS && member === 'InterfacesRemoved') {
      for (const name of body[1]) delete (this.objects.get(body[0]) || {})[name];
    } else if (iface === PROPERTIES && member === 'PropertiesChanged') {
      const object = this.objects.get(path);
      if (!object) return;
      this.update(object, body[0], body[1]);
      for (const key of body[2]) delete object[body[0]][key];
      if (body[0] === CHARACTERISTIC && body[1].Value) this.onValue(path, Buffer.from(body[1].Value));
    } else return;
    for (const check of [...this.watchers]) check();
  }

  /** Wait until `find()` returns something. It may throw to give up early. */
  until(find, ms, message) {
    let check;
    const found = new Promise((resolve, reject) => {
      check = () => {
        try {
          const result = find();
          if (result) resolve(result);
        } catch (err) {
          reject(err);
        }
      };
      this.watchers.add(check);
      check();
    });
    return withTimeout(Promise.race([found, this.failed]), ms, message).finally(() => this.watchers.delete(check));
  }

  /** Named devices in range. BlueZ only gives a signal strength (RSSI) to those it hears during a scan. */
  nearby() {
    return [...this.objects].filter(([path, o]) =>
      path.startsWith(`${this.adapter}/`) && o[DEVICE] && o[DEVICE].Name && o[DEVICE].RSSI !== undefined);
  }

  async scan(fn) {
    await this.call(this.adapter, ADAPTER, 'SetDiscoveryFilter', 'a{sv}', [{ Transport: new dbus.Variant('s', 'le') }]);
    await this.call(this.adapter, ADAPTER, 'StartDiscovery');
    try {
      return await fn();
    } finally {
      await this.call(this.adapter, ADAPTER, 'StopDiscovery').catch(() => {});
    }
  }

  characteristic(device, service, name) {
    const isService = ([path, o]) => path.startsWith(`${device}/`) && o[GATT_SERVICE] && o[GATT_SERVICE].UUID === uuid(service);
    const [parent] = [...this.objects].find(isService) || [];
    const [path] = [...this.objects].find(([, o]) =>
      parent && o[CHARACTERISTIC] && o[CHARACTERISTIC].Service === parent && o[CHARACTERISTIC].UUID === uuid(name)) || [];
    return path;
  }
}

/** Run `fn(bluez)` with its own D-Bus connection, so a restarted Bluetooth service is picked up next time. */
async function withBluez(fn) {
  const bus = dbus.systemBus();
  let onError;
  const failed = new Promise((_, reject) => {
    onError = (err) => reject(new Error(`Bluetooth service unavailable: ${(err && err.message) || err}`));
  });
  failed.catch(() => {});
  bus.connection.on('error', onError); // stays attached: an unhandled one would crash Homebridge
  bus.connection.on('close', () => onError('it closed the connection'));
  const run = async () => {
    const bluez = new Bluez(bus, failed);
    await bluez.start();
    return fn(bluez);
  };
  try {
    return await Promise.race([run(), failed]);
  } finally {
    bus.connection.end();
  }
}

/** Connect to the device called `name` and run `fn({ write })`. */
const withConnection = (name, { service, notify, write }, { onData, onDisconnect }, fn) => withBluez(async (bluez) => {
  const device = await bluez.scan(() => bluez.until(() => {
    const [path] = bluez.nearby().find(([, o]) => o[DEVICE].Name === name) || [];
    return path;
  }, 20000, `"${name}" not found. Is it in range, and is the Aromadd app closed?`));
  const state = () => (bluez.objects.get(device) || {})[DEVICE] || {};

  let watch;
  try {
    await bluez.call(device, DEVICE, 'Connect', '', [], 15000);
    const [rx, tx] = await bluez.until(() => {
      if (!state().Connected) throw new Error('the connection dropped right away');
      if (!state().ServicesResolved) return null;
      const found = [notify, write].map((c) => bluez.characteristic(device, service, c));
      if (found.every(Boolean)) return found;
      // BlueZ says "resolved" even when it gave up on a connection before reading any services.
      const any = [...bluez.objects].some(([path, o]) => path.startsWith(`${device}/`) && o[GATT_SERVICE]);
      throw new Error(any ? 'not a supported diffuser: FFF1/FFF2 missing' : 'the connection dropped before it was ready');
    }, 15000, 'connected, but its services could not be read in time');

    bluez.onValue = (path, value) => path === rx && onData(value);
    watch = () => !state().Connected && onDisconnect();
    bluez.watchers.add(watch);
    await bluez.call(rx, CHARACTERISTIC, 'StartNotify');
    const options = { type: new dbus.Variant('s', 'request') };
    return await fn({ write: (data) => bluez.call(tx, CHARACTERISTIC, 'WriteValue', 'aya{sv}', [data, options]) });
  } finally {
    bluez.watchers.delete(watch);
    await bluez.call(device, DEVICE, 'Disconnect', '', [], 5000).catch(() => {});
  }
});

const listNames = (ms) => withBluez((bluez) => bluez.scan(async () => {
  await new Promise((resolve) => setTimeout(resolve, ms));
  return bluez.nearby().map(([, o]) => o[DEVICE].Name);
}));

module.exports = { listNames, stop() {}, withConnection };
