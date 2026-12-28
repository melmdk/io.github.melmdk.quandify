import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Env, secure, use } from './helpers/homey-stub';
import type { CloudDevice } from '../lib/types';

interface TestDevice {
  onInit(): Promise<void>;
  onCloud(device: CloudDevice): Promise<void>;
  onOutage(outage: string): Promise<void>;
  setValve(open: boolean): Promise<void>;
  onSettings(event: { newSettings: object, changedKeys: string[] }): Promise<void>;
}

let env: Env;
let device: TestDevice;
const triggers = () => env.triggers.map(([id]) => id);
const now = () => Date.now() / 1000;

async function create(): Promise<TestDevice> {
  use(env);
  // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
  const Secure = require('../drivers/secure/device');
  const created = new Secure();
  await created.onInit();
  return created;
}

beforeEach(async () => {
  env = new Env();
  env.capabilities = ['quandify_valve', 'alarm_water', 'quandify_leak', 'button.acknowledge', 'button.pressure_test'];
  env.manifest.capabilities = [...env.capabilities, 'meter_water', 'measure_water_today', 'quandify_pressure_test'];
  device = await create();
});

test('shows the values, adds what the device turns out to have, and starts no flows for the first data', async () => {
  await device.onCloud(secure());
  assert.equal(env.values.quandify_valve, true);
  assert.equal(env.values.meter_water, 149.09);
  assert.equal(env.settings.pressure_close, 70);
  assert.equal(env.settings.water_type, 'cold');
  assert.deepEqual(env.triggers, []);
});

test('closing the valve: waits for the device to confirm', async () => {
  await device.onCloud(secure());
  await env.listeners.quandify_valve(false);
  assert.deepEqual(env.commands, [['close-valve', undefined]]);
  assert.equal(env.values.quandify_valve, false);
  assert.equal(env.warning, 'valve.waiting');

  await device.onCloud(secure()); // an old report still says open
  assert.equal(env.values.quandify_valve, false);
  assert.deepEqual(triggers(), []);

  await device.onCloud(secure({ last_status: now() }, { valve_state: 'closed' }));
  assert.equal(env.warning, '');
  assert.deepEqual(triggers(), ['valve_closed']);
  assert.equal(env.store.valve, null);
});

test('a command still waiting survives a restart of the app', async () => {
  await device.onCloud(secure());
  await device.setValve(false);
  device = await create();
  await device.onCloud(secure());
  assert.equal(env.values.quandify_valve, false);
});

test('a valve that reports the old position after the command goes back and warns', async () => {
  await device.onCloud(secure());
  await device.setValve(false);
  await device.onCloud(secure({ last_status: now() + 300 }));
  assert.equal(env.values.quandify_valve, true);
  assert.equal(env.warning, 'valve.failed');
  assert.deepEqual(triggers(), ['valve_failed']);
});

test('a refused command leaves the valve as it was', async () => {
  await device.onCloud(secure());
  env.client.command = async () => {
    throw new Error('timeout');
  };
  await assert.rejects(device.setValve(false), /error.no_answer/);
  assert.equal(env.values.quandify_valve, true);
  assert.equal(env.store.valve, undefined);
});

test('no commands before there is data, or while the device is offline', async () => {
  await assert.rejects(device.setValve(true), /error.no_data/);
  await device.onCloud(secure({ is_offline: true }));
  assert.equal(env.available, false);
  await assert.rejects(device.setValve(true), /error.offline/);
  assert.deepEqual(env.commands, []);
  await device.onCloud(secure());
  assert.equal(env.available, true);
});

test('a valve that closes by itself starts the flow, and is not opened again', async () => {
  await device.onCloud(secure());
  await device.onCloud(secure({ leak_status: { leak_state: 'medium', mean_flow_lph: 12 } }, { valve_state: 'closed' }));
  assert.deepEqual(env.triggers, [['valve_closed', {}], ['leak_changed', { state: 'leak.medium', flow: 12 }]]);
  assert.equal(env.values.alarm_water, true);
  await device.onCloud(secure({ leak_status: null }, { valve_state: 'closed' }));
  assert.equal(env.values.alarm_water, true);
  await device.onCloud(secure({}, { valve_state: 'closed' }));
  assert.equal(env.values.alarm_water, false);
  assert.deepEqual(env.commands, []);
});

test('a pressure test that finds a leak starts its flow once, and old tests start none', async () => {
  const ok = {
    id: 'a', timestamp_start: 1, pressure_start: 3906, pressure_delta: -8, outcome: 'successNoLeak',
  };
  let reports = [ok];
  env.client.getPressureTests = async () => reports;
  await device.onCloud(secure());
  assert.equal(env.values.quandify_pressure_test, 'ok');
  assert.deepEqual(env.triggers, []);

  reports = [{ ...ok, id: 'c', outcome: 'sampling' }, {
    ...ok, id: 'b', outcome: 'successYesLeak', pressure_delta: -412,
  }, ok];
  await device.onCloud(secure({ last_status: 1798481755 }));
  await device.onCloud(secure({ last_status: 1798485355 }));
  assert.equal(env.values.quandify_pressure_test, 'leak');
  assert.deepEqual(env.triggers, [
    ['pressure_test_done', { result: 'test.leak', pressure: 3.91, drop: 0.412 }],
    ['pressure_test_leak', { result: 'test.leak', pressure: 3.91, drop: 0.412 }],
  ]);
});

test('failing details do not hide the main values, and are read again', async () => {
  let calls = 0;
  env.client.getConsumption = async () => {
    calls += 1;
    throw new Error('500');
  };
  await device.onCloud(secure());
  await device.onCloud(secure());
  assert.equal(env.values.meter_water, 149.09);
  assert.equal(env.available, true);
  assert.equal(calls, 2);
});

test('changing a limit sends the full set, and an older cloud answer does not undo it', async () => {
  await device.onCloud(secure());
  env.client.getSettings = async () => secure().settings;
  await device.onSettings({ newSettings: { ...env.settings, pressure_close: 2 }, changedKeys: ['pressure_close'] });
  const [[name, body]] = env.commands;
  assert.equal(name, 'set-pressure-and-leak-thresholds');
  assert.equal(body.pressureLeakValveCloseDelay, 7200);
  assert.equal(Object.keys(body).length, 10);
  env.settings.pressure_close = 2;
  await device.onCloud(secure());
  assert.equal(env.settings.pressure_close, 2);
});

test('wrong settings are refused before anything is sent', async () => {
  await device.onCloud(secure());
  env.client.getSettings = async () => secure().settings;
  await assert.rejects(device.onSettings({
    newSettings: { ...env.settings, pressure_close: 2, pressure_time: '25:00' }, changedKeys: ['pressure_close', 'pressure_time'],
  }), /error.time/);
  await assert.rejects(device.onSettings({
    newSettings: { ...env.settings, medium_notify: 500 }, changedKeys: ['medium_notify'],
  }), /error.limit/);
  assert.deepEqual(env.commands, []);
});
