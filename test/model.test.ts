import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  kindOf, leakOf, litresToday, newReports, readingOf, testResult, unknownFields, valveOf,
} from '../lib/model';
import type { CloudDevice } from '../lib/types';
import { secure } from './helpers/homey-stub';

const make = (type: string, version = 1, more: Partial<CloudDevice> = {}) => ({
  id: 'x', type, hardware_version: version, ...more,
});

test('tells the models apart', () => {
  assert.equal(kindOf(secure()), 'secure');
  assert.equal(kindOf(make('waterfuse', 5)), 'watergrip');
  assert.equal(kindOf(make('waterfuse', 7)), 'watergrip');
  assert.equal(kindOf(make('watergrip', 9)), 'watergrip');
  assert.equal(kindOf(make('cubicmeter')), 'meter');
  assert.equal(kindOf(make('cubicdetector')), 'detector');
  assert.equal(kindOf(make('toaster')), null);
});

test('reads a CubicSecure', () => {
  assert.deepEqual(readingOf('secure', secure()), {
    alarm_water: false,
    quandify_leak: 'noLeak',
    alarm_connectivity: false,
    measure_signal_strength: -72,
    meter_water: 149.09,
    measure_temperature: 12.1,
    'measure_temperature.min': 10.2,
    'measure_temperature.max': 16.2,
    'measure_temperature.ambient': 24.3,
    measure_water_pressure: 4.24,
  });
  assert.deepEqual(unknownFields(secure()), []);
});

test('copes with devices that have not reported', () => {
  const device = make('cubicmeter', 1, { status: null, leak_status: null, node: null });
  assert.deepEqual(readingOf('meter', device), {});
  assert.deepEqual(unknownFields(device), []);
});

test('a detector shows its own surroundings, not water', () => {
  const device = make('cubicdetector', 1, { status: { ambient_temp: 3.04, humidity: 61, battery_level: 80 } });
  assert.deepEqual(readingOf('detector', device), { measure_temperature: 3, measure_humidity: 61, measure_battery: 80 });
});

test('a detector that sends humidity in tenths', () => {
  const at = (humidity: number) => readingOf('detector', make('cubicdetector', 1, { status: { humidity } })).measure_humidity;
  assert.equal(at(431), 43.1);
  assert.equal(at(100), 100);
  assert.equal(at(1001), undefined);
});

test('the millivolt battery limit is for the CubicMeter only', () => {
  const at = (mv: number) => make('cubicmeter', 1, { status: { battery_recovered: mv } });
  assert.equal(readingOf('meter', at(3100)).alarm_battery, true);
  assert.equal(readingOf('meter', at(3500)).alarm_battery, false);
  assert.equal(readingOf('detector', at(2900)).alarm_battery, undefined);
});

test('names fields it does not know', () => {
  assert.deepEqual(unknownFields(make('cubicdetector', 1, { status: { ambientTemp: 1, frost: 2 } })), ['frost']);
});

test('an unclear leak state never clears an alarm', () => {
  const leak = (state: string | null) => leakOf(make('waterfuse', 4, { leak_status: { leak_state: state } }));
  assert.equal(leak('noLeak'), false);
  for (const state of ['pressure', 'small', 'medium', 'large', 'brandNew']) assert.equal(leak(state), true);
  assert.equal(leak('forceOpen'), false); // leak detection is paused: no alarm
  assert.equal(leak(null), undefined);
  assert.equal(leakOf(make('waterfuse', 4, { leak_status: null })), undefined);
  assert.equal(readingOf('secure', make('waterfuse', 4, { leak_status: { leak_state: 'brandNew' } })).quandify_leak, 'unknown');
});

test('a valve state it does not know is not "closed"', () => {
  assert.equal(valveOf(secure()), true);
  assert.equal(valveOf(secure({}, { valve_state: 'closed' })), false);
  assert.equal(valveOf(secure({}, { valve_state: 'closing' })), undefined);
  assert.equal(valveOf(make('waterfuse', 4)), undefined);
});

test('counts the litres of today only', () => {
  const buckets = [
    { ts: 1798326000, type: 'cold', value: 722.9 }, // 27 December, local midnight
    { ts: 1798412400, type: 'hot', value: 10.2 },
    { ts: 1798412400, type: 'cold', value: 422.7 },
  ];
  assert.equal(litresToday(buckets, 1798480335, 'Europe/Copenhagen'), 433);
  assert.equal(litresToday(buckets, 1798412399, 'Europe/Copenhagen'), 723); // a second before midnight
  assert.equal(litresToday(buckets.slice(0, 1), 1798412401, 'Europe/Copenhagen'), 0);
});

test('only successYesLeak is a leak', () => {
  assert.equal(testResult('successYesLeak'), 'leak');
  assert.equal(testResult('successNoLeak'), 'ok');
  assert.equal(testResult('postponedTemperature'), 'postponed');
  assert.equal(testResult('disruptedFlow'), 'disturbed');
  assert.equal(testResult('pressureLow'), 'low_pressure');
  assert.equal(testResult('sampling'), 'running');
  assert.equal(testResult('other'), 'unknown');
});

test('new reports come oldest first', () => {
  const reports = [{ id: 'c' }, { id: 'b' }, { id: 'a' }];
  assert.deepEqual(newReports(reports, 'a').map(({ id }) => id), ['b', 'c']);
  assert.deepEqual(newReports(reports, 'c'), []);
});
