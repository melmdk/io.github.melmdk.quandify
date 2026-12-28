import type {
  CloudDevice, ConsumptionBucket, Kind, Reading,
} from './types';

export const KIND_NAMES: Record<Kind, string> = {
  secure: 'CubicSecure', watergrip: 'Water Grip', meter: 'CubicMeter', detector: 'CubicDetector',
};

export const LEAK_STATES = ['noLeak', 'pressure', 'small', 'medium', 'large', 'forceOpen'];

/** Quandify's own limit for the built-in battery of the CubicMeter. */
const METER_LOW_BATTERY_MV = 3100;

/** The Water Grip and the CubicSecure share the type "waterfuse" and differ in hardware version. */
export function kindOf(device: CloudDevice): Kind | null {
  switch (device.type) {
    case 'watergrip': return 'watergrip';
    case 'waterfuse': return device.hardware_version === 5 || device.hardware_version === 7 ? 'watergrip' : 'secure';
    case 'cubicmeter': return 'meter';
    case 'cubicdetector': return 'detector';
    default: return null;
  }
}

/** Status fields that are known, by the names seen in the API and in Quandify's own code. */
const FIELDS = {
  volume: ['total_volume'],
  water: ['avg_water_temp', 'avg_water_temperature'],
  waterMin: ['min_water_temp', 'min_water_temperature', 'water_temperature_min'],
  waterMax: ['max_water_temp', 'max_water_temperature', 'water_temperature_max'],
  ambient: ['ambient_temp', 'ambient_temperature'],
  humidity: ['humidity', 'ambient_humidity'],
  pressure: ['water_pressure'],
  signal: ['wifi_signal_strength', 'rssi'],
  valve: ['valve_state'],
  batteryPercent: ['battery_level', 'battery_percentage', 'battery_percent'],
  batteryMillivolt: ['battery_recovered'],
  batteryLow: ['low_battery', 'battery_low'],
};

/** Known, and not shown because they say nothing in Homey. */
const IGNORED = ['gain', 'uptime', 'mute_leak', 'paired_role', 'paired_serial', 'leakage_status', 'firmware_version',
  'total_volume_hot', 'pressure_test_time', 'signal_strength_level'];

const camel = (name: string) => name.replace(/_(.)/g, (_match, letter) => letter.toUpperCase());

function find(status: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) {
    const value = status[name] ?? status[camel(name)];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function number(status: Record<string, unknown>, names: string[], min = -Infinity, max = Infinity): number | undefined {
  const value = find(status, names);
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined;
}

const round = (value: number | undefined, decimals: number) => (value === undefined
  ? undefined : Math.round(value * 10 ** decimals) / 10 ** decimals);

/** true = open, false = closed, undefined = not known (also while it moves). */
export function valveOf(device: CloudDevice): boolean | undefined {
  const state = find(device.status ?? {}, FIELDS.valve);
  if (state === 'open') return true;
  if (state === 'closed' || state === 'close') return false;
  return undefined;
}

/** true/false, or undefined when the cloud does not say: an alarm is then left as it is. */
export function leakOf(device: CloudDevice): boolean | undefined {
  const state = device.leak_status?.leak_state;
  if (!state) return undefined;
  if (state === 'forceOpen') return false; // leak detection is paused
  return state !== 'noLeak';
}

/** The Homey capability values in a cloud answer. Values the device does not send are left out. */
export function readingOf(kind: Kind, device: CloudDevice): Reading {
  const status = device.status ?? {};
  const temperature = (names: string[]) => round(number(status, names, -60, 150), 1);
  const volume = number(status, FIELDS.volume, 0);
  const pressure = number(status, FIELDS.pressure, 0);
  const millivolt = number(status, FIELDS.batteryMillivolt, 1000, 5000);
  const humidity = number(status, FIELDS.humidity, 0, 1000);
  const low = find(status, FIELDS.batteryLow);
  const state = device.leak_status?.leak_state;

  const values: Record<string, number | boolean | string | undefined> = {
    alarm_water: leakOf(device),
    quandify_leak: state ? (LEAK_STATES.includes(state) ? state : 'unknown') : undefined,
    alarm_connectivity: typeof device.is_offline === 'boolean' ? device.is_offline : undefined,
    measure_signal_strength: number(status, FIELDS.signal, -150, 0),
    measure_battery: number(status, FIELDS.batteryPercent, 0, 100),
    // Some detectors send tenths of a percent
    measure_humidity: humidity !== undefined && humidity > 100 ? humidity / 10 : humidity,
  };
  if (typeof low === 'boolean') values.alarm_battery = low;
  else if (kind === 'meter' && millivolt !== undefined) values.alarm_battery = millivolt <= METER_LOW_BATTERY_MV;

  if (kind === 'detector') {
    values.measure_temperature = temperature(FIELDS.ambient);
  } else {
    values.meter_water = volume === undefined ? undefined : volume / 1000;
    values.measure_temperature = temperature(FIELDS.water);
    values['measure_temperature.min'] = temperature(FIELDS.waterMin);
    values['measure_temperature.max'] = temperature(FIELDS.waterMax);
    values['measure_temperature.ambient'] = temperature(FIELDS.ambient);
    values.measure_water_pressure = pressure === undefined ? undefined : round(pressure / 1000, 2);
  }
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Reading;
}

/** Status fields this app does not know, so they can be logged and added. */
export function unknownFields(device: CloudDevice): string[] {
  const known = new Set([...Object.values(FIELDS).flat(), ...IGNORED].flatMap((name) => [name, camel(name)]));
  return Object.keys(device.status ?? {}).filter((name) => !known.has(name));
}

function localDate(seconds: number, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(seconds * 1000));
}

/** Litres used since local midnight: hot, cold and unspecified water together. */
export function litresToday(buckets: ConsumptionBucket[], now: number, timezone: string): number {
  const today = localDate(now, timezone);
  const litres = buckets
    .filter((bucket) => Number.isFinite(bucket.value) && localDate(bucket.ts, timezone) === today)
    .reduce((sum, bucket) => sum + bucket.value, 0);
  return Math.round(litres);
}

export type TestResult = 'ok' | 'leak' | 'low_pressure' | 'postponed' | 'disturbed' | 'running' | 'unknown';

/** What a pressure test says about the pipes. Only successYesLeak means that a leak was found. */
export function testResult(outcome: string): TestResult {
  if (outcome === 'successNoLeak') return 'ok';
  if (outcome === 'successYesLeak') return 'leak';
  if (outcome === 'pressureLow') return 'low_pressure';
  if (outcome.startsWith('postponed')) return 'postponed';
  if (outcome.startsWith('disrupted')) return 'disturbed';
  if (['idle', 'closing', 'sampling'].includes(outcome)) return 'running';
  return 'unknown';
}

/**
 * What to show for the tests, newest first. By Quandify's documentation a leak that was found stands until
 * a test passes, so a postponed or disturbed test does not hide it.
 */
export function shownTest(outcomes: string[], shown: unknown): TestResult | undefined {
  const results = outcomes.map(testResult).filter((result) => result !== 'running');
  const last = results.find((result) => result === 'ok' || result === 'leak') ?? shown;
  return last === 'leak' ? 'leak' : results[0];
}

/** Reports that came after the last one handled, oldest first. */
export function newReports<T extends { id: string }>(newestFirst: T[], lastId: string | null): T[] {
  const index = newestFirst.findIndex((report) => report.id === lastId);
  return (index < 0 ? newestFirst : newestFirst.slice(0, index)).slice().reverse();
}
