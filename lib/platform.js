'use strict';
const fs = require('fs');
const path = require('path');
const { inspect } = require('util');
const { parseDiffuser } = require('./config');
const { Diffuser } = require('./diffuser');
const client = require('./client');

const PLUGIN = 'homebridge-aromadd-bluetooth';
const PLATFORM = 'AromaddDiffuser';
const APPLY_RETRY_MS = 5 * 60000;

/** Libraries sometimes reject with something that isn't an Error, or has no message. */
const describe = (err) => (err && err.message) || inspect(err);

function fileStore(file) {
  return {
    load() {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        if (err.code === 'ENOENT') return {};
        throw err; // it may hold the only copy of the user's schedule, so never overwrite it
      }
    },
    save(state) {
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
      fs.renameSync(`${file}.tmp`, file);
    },
  };
}

/** One HomeKit switch that sprays once and turns itself back off. */
class SpraySwitch {
  constructor({ service, Characteristic, diffuser, settings, log }) {
    Object.assign(this, { diffuser, settings, log });
    this.active = false;
    this.lastSpray = 0;
    this.on = service.getCharacteristic(Characteristic.On);
    this.on.onGet(() => this.active).onSet((value) => this.set(value));
  }

  set(value) {
    if (!value || this.active) {
      if (!value && this.active) setTimeout(() => this.on.updateValue(this.active), 100); // a spray can't be cancelled
      return;
    }
    this.active = true;
    // Bluetooth takes longer than HomeKit waits, so finish in the background.
    this.done = this.run().finally(() => {
      this.active = false;
      this.on.updateValue(false);
    });
  }

  async run() {
    const { name, cooldownMinutes } = this.settings;
    const wait = this.lastSpray + cooldownMinutes * 60000 - Date.now();
    if (wait > 0) {
      this.log.info(`${name}: skipped, cooling down for another ${Math.ceil(wait / 60000)} min.`);
      await new Promise((resolve) => setTimeout(resolve, 500)); // let HomeKit see the switch turn on first
      return;
    }
    try {
      const result = await this.diffuser.spray();
      if (result === 'sprayed') this.lastSpray = Date.now();
      const messages = {
        sprayed: 'sprayed.',
        'already-spraying': 'already spraying.',
        off: 'the diffuser is switched off, so it was left alone.',
        'no-spray': 'the diffuser accepted the request but did not report a spray.',
      };
      this.log[result === 'no-spray' ? 'warn' : 'info'](`${name}: ${messages[result]}`);
    } catch (err) {
      this.log.error(`${name}: could not spray: ${describe(err)}`);
      this.log.debug(inspect(err));
    }
  }
}

class AromaddPlatform {
  constructor(log, config, api) {
    Object.assign(this, { log, config: config || {}, api });
    this.cached = new Map();
    this.connect = client.withDiffuser;
    api.on('didFinishLaunching', () => this.start());
    api.on('shutdown', () => client.stop());
  }

  configureAccessory(accessory) {
    this.cached.set(accessory.UUID, accessory);
  }

  start() {
    const { Service, Characteristic, uuid } = this.api.hap;
    const seen = new Set();
    const diffusers = this.config.diffusers || [];
    if (!Array.isArray(diffusers)) {
      this.log.error('"diffusers" in the plugin settings must be a list.');
      return;
    }
    let invalid = false;
    for (const raw of diffusers) {
      const settings = parseDiffuser(raw);
      if (!settings.bluetoothName) {
        this.log.error(`${settings.name}: set its Bluetooth name in the plugin settings.`);
        invalid = true;
        continue;
      }
      const id = uuid.generate(`${PLUGIN}:${settings.bluetoothName}`);
      if (seen.has(id)) {
        this.log.error(`${settings.name}: another diffuser already uses "${settings.bluetoothName}".`);
        continue;
      }
      seen.add(id);
      try {
        this.addDiffuser(id, settings, Service, Characteristic);
      } catch (err) {
        this.log.error(`${settings.name}: ${describe(err)}`);
      }
    }
    if (invalid) return; // removing an accessory also breaks its automations, so don't do it over a typo
    const stale = [...this.cached.values()].filter((a) => !seen.has(a.UUID));
    if (stale.length) this.api.unregisterPlatformAccessories(PLUGIN, PLATFORM, stale);
  }

  addDiffuser(id, settings, Service, Characteristic) {
    const diffuser = new Diffuser({
      ...settings,
      connect: (fn) => this.connect(settings.bluetoothName, fn),
      store: fileStore(path.join(this.api.user.storagePath(), `aromadd-${id}.json`)),
      log: this.log,
    });
    let accessory = this.cached.get(id);
    const isNew = !accessory;
    if (isNew) accessory = new this.api.platformAccessory(settings.name, id);
    accessory.getService(Service.AccessoryInformation)
      .setCharacteristic(Characteristic.Manufacturer, 'Aromadd')
      .setCharacteristic(Characteristic.Model, 'Bluetooth diffuser')
      .setCharacteristic(Characteristic.SerialNumber, settings.bluetoothName);
    const service = accessory.getService(Service.Switch) || accessory.addService(Service.Switch, `${settings.name} Spray`);
    new SpraySwitch({ service, Characteristic, diffuser, settings, log: this.log });
    if (isNew) this.api.registerPlatformAccessories(PLUGIN, PLATFORM, [accessory]);
    this.applySchedule(diffuser, settings.name);
  }

  applySchedule(diffuser, name) {
    return diffuser.applySchedule().then(
      (changed) => changed && this.log.info(`${name}: schedule updated.`),
      (err) => {
        this.log.warn(`${name}: could not update the schedule, will retry: ${describe(err)}`);
        this.log.debug(inspect(err));
        const timer = setTimeout(() => this.applySchedule(diffuser, name), APPLY_RETRY_MS);
        timer.unref();
      });
  }
}

module.exports = { AromaddPlatform, PLATFORM, PLUGIN, SpraySwitch, describe, fileStore };
