'use strict';

const number = (value, fallback, min, max) =>
  (Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback);

/** Hand-edited settings can hold a number, or something that isn't a name at all. */
const text = (value) => (['string', 'number'].includes(typeof value) ? String(value).trim() : '');

function time(value, fallback) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value || '');
  return match ? [Number(match[1]), Number(match[2])] : fallback;
}

/** Apply defaults and limits to one entry of `diffusers`. */
function parseDiffuser(raw) {
  if (!raw || typeof raw !== 'object') raw = {};
  const schedule = raw.schedule || {};
  return {
    name: text(raw.name) || 'Diffuser',
    bluetoothName: typeof raw.bluetoothName === 'string' ? raw.bluetoothName : undefined,
    spraySeconds: number(raw.spraySeconds, 7, 5, 120),
    cooldownMinutes: number(raw.cooldownMinutes, 0, 0, 1440),
    scheduleMode: ['app', 'off', 'custom'].includes(raw.scheduleMode) ? raw.scheduleMode : 'app',
    schedule: {
      start: time(schedule.start, [9, 0]),
      end: time(schedule.end, [21, 0]),
      spraySeconds: number(schedule.spraySeconds, 7, 5, 900),
      pauseSeconds: number(schedule.pauseSeconds, 300, 5, 900),
    },
  };
}

module.exports = { parseDiffuser };
