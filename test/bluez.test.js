'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const dbus = require('dbus-next');
const { withConnection, listNames } = require('../lib/bluez');

const ADAPTER = '/org/bluez/hci0';
const DEVICE = `${ADAPTER}/dev_00`;
const SERVICE = `${DEVICE}/service0010`;
const uuid = (short) => `0000${short}-0000-1000-8000-00805f9b34fb`;
const variants = (props) => Object.fromEntries(Object.entries(props).map(([k, v]) => [k, { value: v }]));

/** Just enough of BlueZ, behind a fake D-Bus connection. */
class FakeBus extends EventEmitter {
  constructor(options = {}) {
    super();
    Object.assign(this, { services: true, powered: true, errors: {}, calls: [], ...options });
    this._connection = new EventEmitter();
  }

  disconnect() { this.closed = true; }

  signal(path, member, body) {
    const iface = `org.freedesktop.DBus.${member === 'PropertiesChanged' ? 'Properties' : 'ObjectManager'}`;
    this.emit('message', { type: dbus.MessageType.SIGNAL, path, interface: iface, member, body });
  }

  change(path, iface, props, gone = []) { this.signal(path, 'PropertiesChanged', [iface, variants(props), gone]); }

  add(path, iface, props) { this.signal('/', 'InterfacesAdded', [path, { [iface]: variants(props) }]); }

  async call({ member, path, body }) {
    this.calls.push(member);
    if (this.errors[member]) throw new dbus.DBusError(this.errors[member], 'refused');
    if (member === 'GetManagedObjects') {
      return { body: [{ [ADAPTER]: { 'org.bluez.Adapter1': variants({ Powered: this.powered }) } }] };
    }
    if (member === 'StartDiscovery') {
      // Known from earlier but out of range, so it has no RSSI.
      this.add(`${ADAPTER}/dev_01`, 'org.bluez.Device1', { Name: 'Gone', Connected: false });
      setImmediate(() => this.add(DEVICE, 'org.bluez.Device1', { Name: 'Diffuser', RSSI: -60, Connected: false }));
    }
    if (member === 'Connect') {
      this.change(DEVICE, 'org.bluez.Device1', { Connected: true });
      setImmediate(() => {
        if (this.services) {
          this.add(SERVICE, 'org.bluez.GattService1', { UUID: uuid('fff0') });
          this.add(`${SERVICE}/a`, 'org.bluez.GattCharacteristic1', { UUID: uuid('fff1'), Service: SERVICE });
          this.add(`${SERVICE}/b`, 'org.bluez.GattCharacteristic1', { UUID: uuid('fff2'), Service: SERVICE });
        }
        this.change(DEVICE, 'org.bluez.Device1', { ServicesResolved: true });
      });
    }
    if (member === 'WriteValue') {
      assert.equal(path, `${SERVICE}/b`);
      setImmediate(() => this.change(`${SERVICE}/a`, 'org.bluez.GattCharacteristic1', { Value: [...body[0]].reverse() }));
    }
    return { body: [] };
  }
}

async function run(t, options, fn) {
  const bus = new FakeBus(options);
  t.mock.method(dbus, 'systemBus', () => bus);
  try {
    return { bus, result: await fn(bus) };
  } finally {
    assert.ok(bus.closed);
  }
}
const UUIDS = { service: 'fff0', notify: 'fff1', write: 'fff2' };
const connect = (handlers, fn) => () =>
  withConnection('Diffuser', UUIDS, { onData() {}, onDisconnect() {}, ...handlers }, fn);

test('BlueZ: finds, connects, writes, receives, and disconnects', async (t) => {
  let received;
  const got = new Promise((resolve) => { received = resolve; });
  const { bus, result } = await run(t, {}, connect({ onData: received }, async ({ write }) => {
    await write(Buffer.from([1, 2, 3]));
    return got;
  }));
  assert.deepEqual([...result], [3, 2, 1]);
  assert.ok(bus.calls.indexOf('StopDiscovery') < bus.calls.indexOf('Connect'));
  assert.equal(bus.calls.at(-1), 'Disconnect');
});

test('BlueZ: a connection that drops before its services are read is an error', async (t) => {
  await assert.rejects(run(t, { services: false }, connect({}, () => assert.fail('started'))), /dropped before it was ready/);
});

test('BlueZ: a disconnect is reported', async (t) => {
  let dropped = false;
  await run(t, {}, async (bus) => connect({ onDisconnect: () => { dropped = true; } }, async () => {
    bus.change(DEVICE, 'org.bluez.Device1', { Connected: false });
  })());
  assert.ok(dropped);
});

test('BlueZ: problems are explained', async (t) => {
  const cases = [
    [{ errors: { GetManagedObjects: 'org.freedesktop.DBus.Error.AccessDenied' } }, /not allowed to use Bluetooth/],
    [{ errors: { GetManagedObjects: 'org.freedesktop.DBus.Error.ServiceUnknown' } }, /BlueZ is not running/],
    [{ powered: false }, /turned off/],
    [{ errors: { Connect: 'org.bluez.Error.Failed' } }, /refused/],
  ];
  for (const [options, expected] of cases) await assert.rejects(run(t, options, connect({}, () => assert.fail('started'))), expected);
});

test('BlueZ: only lists devices in range', async (t) => {
  const { result } = await run(t, {}, () => listNames(20));
  assert.deepEqual(result, ['Diffuser']);
});
