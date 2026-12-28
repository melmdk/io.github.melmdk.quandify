import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Env, secure, use } from './helpers/homey-stub';
import type { CloudDevice } from '../lib/types';

interface TestDevice {
  onInit(): Promise<void>;
  onUninit(): Promise<void>;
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

test('an old report that already shows the wanted position does not confirm a command', async () => {
  await device.onCloud(secure());
  await device.setValve(true); // the cloud says open, but the device may have closed since
  await device.onCloud(secure());
  assert.deepEqual(triggers(), []);
  assert.equal(env.warning, 'valve.waiting');
  await device.onCloud(secure({ last_status: now() + 5 }));
  assert.deepEqual(triggers(), ['valve_opened']);
  assert.equal(env.warning, '');
});

test('a changed position confirms, also when the report time does not follow', async () => {
  await device.onCloud(secure());
  await device.setValve(false);
  await device.onCloud(secure({}, { valve_state: 'closed' }));
  assert.deepEqual(triggers(), ['valve_closed']);
});

test('opening does not acknowledge the alarm: that would reset the leak detection', async () => {
  await device.onCloud(secure({ leak_status: { leak_state: 'medium', acknowledged: false } }, { valve_state: 'closed' }));
  await device.setValve(true);
  assert.deepEqual(env.commands, [['open-valve', undefined]]);
});

test('a command without any answer goes back to the last known position', async (t) => {
  await device.onCloud(secure());
  await device.setValve(false);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 76 * 60_000 });
  await device.onCloud(secure({}, { valve_state: 'moving' }));
  assert.equal(env.values.quandify_valve, true);
  assert.deepEqual(triggers(), ['valve_failed']);
});

test('the warning goes away when the valve moves later after all', async () => {
  await device.onCloud(secure());
  await device.setValve(false);
  await device.onCloud(secure({ last_status: now() + 300 }));
  assert.equal(env.warning, 'valve.failed');
  await device.onCloud(secure({ last_status: now() + 600 }, { valve_state: 'closed' }));
  assert.equal(env.warning, '');
});

test('a leak found by a pressure test stays until a test passes', async () => {
  const report = (id: string, outcome: string) => ({ id, timestamp_start: 1, outcome });
  let reports = [report('b', 'postponedFlow'), report('a', 'successYesLeak')];
  env.client.getPressureTests = async () => reports;
  await device.onCloud(secure());
  assert.equal(env.values.quandify_pressure_test, 'leak');

  reports = ['g', 'f', 'e', 'd', 'c'].map((id) => report(id, 'disruptedFlow')); // the leak is no longer in the list
  await device.onCloud(secure({ last_status: 1798481755 }));
  assert.equal(env.values.quandify_pressure_test, 'leak');

  reports = [report('h', 'successNoLeak'), ...reports];
  await device.onCloud(secure({ last_status: 1798485355 }));
  assert.equal(env.values.quandify_pressure_test, 'ok');
});

test('the first pressure test of a new device is news', async () => {
  let reports: object[] = [];
  env.client.getPressureTests = async () => reports;
  await device.onCloud(secure());
  reports = [{ id: 'a', timestamp_start: 1, outcome: 'successYesLeak' }];
  await device.onCloud(secure({ last_status: 1798481755 }));
  assert.deepEqual(triggers(), ['pressure_test_done', 'pressure_test_leak']);
});

test('a second change of limits keeps the first one, which the cloud does not show yet', async () => {
  await device.onCloud(secure());
  env.client.getSettings = async () => secure().settings;
  await device.onSettings({ newSettings: { ...env.settings, pressure_close: 2 }, changedKeys: ['pressure_close'] });
  await device.onSettings({ newSettings: { ...env.settings, large_close: 60 }, changedKeys: ['large_close'] });
  const body = env.commands[1][1];
  assert.equal(body.pressureLeakValveCloseDelay, 7200);
  assert.equal(body.largeLeakValveCloseDelay, 60);
});

test('a limit the cloud has taken over is not sent again later', async (t) => {
  await device.onCloud(secure());
  let present: any = secure().settings;
  env.client.getSettings = async () => present;
  await device.onSettings({ newSettings: { ...env.settings, large_close: 60 }, changedKeys: ['large_close'] });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 91 * 60_000 });
  await device.onSettings({ newSettings: { ...env.settings, pressure_time: '05:00' }, changedKeys: ['pressure_time'] });
  present = structuredClone(present);
  present.leak.flowRate.large.closeDelay = 120; // changed in the Quandify app
  await device.onSettings({ newSettings: { ...env.settings, medium_close: 30 }, changedKeys: ['medium_close'] });
  assert.equal(env.commands[2][1].largeLeakValveCloseDelay, 120);
});

test('without a new report a command is never confirmed', async (t) => {
  await device.onCloud(secure());
  await device.setValve(true);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 76 * 60_000 });
  await device.onCloud(secure());
  assert.deepEqual(triggers(), ['valve_failed']);
});

const STATUS = ['send-status-report', undefined];
const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 28, 20, 47, 46); // 21:47:46 in Denmark
const clock = () => new Date().toISOString().slice(11, 19);

/** Begin a test at a known time of day, with every request noted with the time it was sent. */
async function atStart(t: any): Promise<string[]> {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  env = new Env();
  env.capabilities = ['quandify_valve'];
  env.manifest.capabilities = ['quandify_valve'];
  device = await create();
  const asked: string[] = [];
  env.client.command = async (_id: string, command: string) => {
    env.commands.push([command, undefined]);
    if (command === STATUS[0]) asked.push(clock());
  };
  return asked;
}

/** Let the time pass, and run the timers that are due on the way. */
async function pass(t: any, ms: number): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    const [next] = env.timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at);
    if (!next) break;
    env.timers = env.timers.filter((timer) => timer !== next);
    t.mock.timers.tick(next.at - Date.now());
    next.run();
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setImmediate(resolve));
  }
  t.mock.timers.tick(end - Date.now());
}

test('asks for a new report at 00, 05, 10 and so on, also when nothing was chosen in the settings', async (t) => {
  const asked = await atStart(t);
  await device.onCloud(secure({ last_status: now() }));
  await pass(t, 14 * MINUTE);
  assert.deepEqual(asked, ['20:50:00', '20:55:00', '21:00:00']);
});

test('a device that does not answer is asked no more often than that', async (t) => {
  await atStart(t);
  env.client.command = async (_id: string, command: string) => {
    env.commands.push([command, undefined]);
    throw new Error('429');
  };
  await device.onCloud(secure()); // an old report
  await pass(t, 10 * MINUTE);
  assert.equal(env.commands.length, 2);
  assert.equal(env.warning, '');
});

test('the interval can be longer, or off, and is used without a restart', async (t) => {
  const asked = await atStart(t);
  env.settings.report_interval = '15';
  await device.onCloud(secure({ last_status: now() }));
  await pass(t, 30 * MINUTE); // 21:17:46
  assert.deepEqual(asked, ['21:00:00', '21:15:00']);
  env.settings.report_interval = '30';
  await pass(t, 20 * MINUTE); // 21:37:46
  assert.deepEqual(asked.slice(2), ['21:30:00']);
  env.settings.report_interval = 'off';
  await pass(t, 120 * MINUTE);
  assert.equal(asked.length, 3);
  env.settings.report_interval = '5'; // 23:37:46
  await pass(t, 5 * MINUTE);
  assert.deepEqual(asked.slice(3), ['23:40:00']);
});

test('no report is asked for without data, while offline, or after the device is gone', async (t) => {
  const asked = await atStart(t);
  await pass(t, 6 * MINUTE);
  await device.onCloud(secure({ is_offline: true }));
  await pass(t, 6 * MINUTE);
  assert.deepEqual(asked, []);
  await device.onUninit();
  assert.equal(env.timers.length, 0);
});

test('a valve that has not confirmed is asked, and one that did not move is found out soon', async (t) => {
  const asked = await atStart(t);
  env.settings.report_interval = 'off';
  await device.onCloud(secure({ last_status: now() }));
  await device.setValve(false);
  await pass(t, 31_000);
  assert.equal(asked.length, 1);
  await device.onCloud(secure({ last_status: now() })); // still moving
  assert.equal(env.warning, 'valve.waiting');
  await pass(t, 47_000);
  assert.equal(asked.length, 2);
  await device.onCloud(secure({ last_status: now() }));
  assert.deepEqual(triggers(), ['valve_failed']);
});

test('a confirmed valve is not asked again', async (t) => {
  const asked = await atStart(t);
  env.settings.report_interval = 'off';
  await device.onCloud(secure());
  await device.setValve(false);
  await device.onCloud(secure({ last_status: now() + 5 }, { valve_state: 'closed' }));
  await pass(t, 2 * MINUTE);
  assert.deepEqual(asked, []);
});
