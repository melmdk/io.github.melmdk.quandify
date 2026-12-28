'use strict';

import Homey from 'homey';
import type { Outage, QuandifyApp } from '../app';
import { ApiError, AuthError } from './client';
import {
  litresToday, newReports, readingOf, shownTest, testResult, valveOf,
} from './model';
import {
  FIELDS, LimitError, toCommand, toHomey,
} from './thresholds';
import type { CloudDevice, Kind } from './types';
import { ValveTracker } from './valve';

/** Read consumption, pressure tests and alarms at least this often; also at every new status report. */
const DETAILS_MS = 10 * 60_000;
/** After the limits are changed here, wait this long for the cloud to show them. */
const LIMITS_HOLD_MS = 90 * 60_000;

/** Minutes between requests for a new report, counted from the full hour; without them the device reports every hour. */
const REPORT_MINUTES = 5;
const MINUTE_MS = 60_000;
/** Ask a valve that has not confirmed: when it should have moved, and when it certainly should have. */
const VALVE_ASK_MS = [30_000, 75_000];
/** The answer to a request takes about 3 seconds. */
const ANSWER_MS = [5_000, 12_000];

type Settings = Record<string, any>;

export class QuandifyDevice extends Homey.Device {

  kind: Kind = 'secure';
  private cloud: CloudDevice | null = null;
  private valve = new ValveTracker();
  private outage: Outage | 'offline' = null;
  private detailsAt = 0;
  private detailsOf: number | null = null;
  private limitsHeldUntil = 0;
  /** Limits changed here that the cloud may not show yet. */
  private limitsHeld: Settings = {};
  private checkedAt = Date.now();
  private reportTimer: NodeJS.Timeout | null = null;

  get cloudId(): string {
    return this.getData().id;
  }

  private get quandify(): QuandifyApp {
    return this.homey.app as unknown as QuandifyApp;
  }

  async onInit() {
    this.valve = new ValveTracker(this.getStoreValue('valve') ?? null);
    const listen = (id: string, run: (value: any) => Promise<void>) => {
      if (this.hasCapability(id)) this.registerCapabilityListener(id, run);
    };
    listen('quandify_valve', (open) => this.setValve(open));
    listen('button.acknowledge', () => this.send('acknowledge-alarm'));
    listen('button.pressure_test', () => this.send('perform-pressure-test'));
    this.quandify.watch(this);
    // Only tried on the CubicSecure. The CubicDetector runs on a battery.
    if (this.kind === 'secure') this.nextCheck();
  }

  async onUninit() {
    this.quandify.unwatch(this);
    if (this.reportTimer) this.homey.clearTimeout(this.reportTimer);
  }

  async onDeleted() {
    this.quandify.unwatch(this);
  }

  async onCloud(device: CloudDevice): Promise<void> {
    this.cloud = device;
    const reading = readingOf(this.kind, device);
    await this.updateValve(device);
    const leakBefore = this.getCapabilityValue('quandify_leak');
    for (const [id, value] of Object.entries(reading)) await this.show(id, value);
    await this.leakTriggers(leakBefore, device);
    await this.updateSettings(device);
    await this.updateDetails(device);
    await this.setOutage(device.is_offline ? 'offline' : null);
  }

  async onOutage(outage: Outage): Promise<void> {
    await this.setOutage(outage);
  }

  /** Open or close the valve. Reports an error when the cloud does not take the command. */
  async setValve(open: boolean): Promise<void> {
    await this.send(open ? 'open-valve' : 'close-valve');
    this.valve.command(open, Date.now(), this.cloud ? valveOf(this.cloud) : undefined);
    await this.setStoreValue('valve', this.valve.pending);
    await this.setWarning(this.homey.__('valve.waiting')).catch(this.error);
    await this.show('quandify_valve', open);
    for (const delay of VALVE_ASK_MS) {
      this.homey.setTimeout(() => {
        if (this.valve.pending) this.askReport();
      }, delay);
    }
  }

  /** Look at every full minute whether it is time to ask, so a new interval is used without a restart. */
  private nextCheck(): void {
    this.reportTimer = this.homey.setTimeout(() => {
      this.keepFresh();
      this.nextCheck();
    }, MINUTE_MS - (Date.now() % MINUTE_MS));
  }

  /** Ask at 00, 05, 10 and so on by the clock, for an interval of 5 minutes. */
  private keepFresh(): void {
    const now = Date.now();
    const since = this.checkedAt;
    this.checkedAt = now;
    const chosen = this.getSetting('report_interval');
    if (chosen === 'off') return;
    const interval = (Number(chosen) || REPORT_MINUTES) * MINUTE_MS;
    if (now - (now % interval) > since) this.askReport();
  }

  /** Ask the device for a new report. Nobody is waiting for it, so a failure only goes to the log. */
  private askReport(): void {
    const { client } = this.quandify;
    if (!client || !this.cloud || this.outage !== null) return;
    client.command(this.cloudId, 'send-status-report')
      .then(() => this.quandify.pollSoon(ANSWER_MS))
      .catch((error: unknown) => this.error('Asking for a report failed:', error instanceof Error ? error.message : error));
  }

  async send(command: string, body?: Record<string, unknown>): Promise<void> {
    if (!this.cloud) throw new Error(this.homey.__('error.no_data'));
    if (this.outage === 'offline') throw new Error(this.homey.__('error.offline'));
    this.log(`Command: ${command}`);
    await this.explain(() => this.quandify.requireClient().command(this.cloudId, command, body));
    this.detailsAt = 0;
    this.quandify.pollSoon();
  }

  async onSettings({ newSettings, changedKeys }: { newSettings: Settings, changedKeys: string[] }): Promise<void> {
    const client = this.quandify.requireClient();
    if (changedKeys.includes('water_type') && newSettings.water_type !== 'unset') {
      await this.explain(() => client.setWaterType(this.cloudId, newSettings.water_type));
    }
    if (this.kind !== 'secure') return;
    if (Date.now() >= this.limitsHeldUntil) this.limitsHeld = {};

    const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(newSettings.pressure_time).trim());
    if (changedKeys.includes('pressure_time') && !time) throw new Error(this.homey.__('error.time'));
    const limits = changedKeys.filter((key) => FIELDS.some((field) => field.setting === key));
    if (limits.length) {
      const changed = {
        ...(Date.now() < this.limitsHeldUntil ? this.limitsHeld : {}),
        ...Object.fromEntries(limits.map((key) => [key, newSettings[key]])),
      };
      const present = await this.explain(() => client.getSettings(this.cloudId));
      await this.send('set-pressure-and-leak-thresholds', this.limitsCommand(present, changed));
      this.limitsHeld = changed;
      this.limitsHeldUntil = Date.now() + LIMITS_HOLD_MS;
    }
    if (changedKeys.includes('pressure_time') && time) {
      await this.send('pressure-test-time', { hour: Number(time[1]), minute: Number(time[2]) });
      this.limitsHeldUntil = Date.now() + LIMITS_HOLD_MS;
    }
  }

  private limitsCommand(present: Record<string, unknown>, changed: Settings) {
    try {
      return toCommand(present, changed);
    } catch (error) {
      if (!(error instanceof LimitError)) throw new Error(this.homey.__('error.limits_unknown'));
      const never = error.max > 100_000;
      throw new Error(this.homey.__(never ? 'error.limit_min' : 'error.limit', {
        name: this.homey.__(`limit.${error.setting}`), min: error.min, max: error.max,
      }));
    }
  }

  private async updateValve(device: CloudDevice): Promise<void> {
    if (!this.hasCapability('quandify_valve')) return;
    const wasPending = this.valve.pending;
    const before = this.getCapabilityValue('quandify_valve');
    const { value, result } = this.valve.observe(valveOf(device), (device.last_status ?? 0) * 1000, Date.now());
    if (wasPending && !this.valve.pending) await this.setStoreValue('valve', null);
    if (value !== undefined) await this.show('quandify_valve', value);
    if (result === 'confirmed') {
      this.log(`Valve is ${value ? 'open' : 'closed'}`);
      await this.unsetWarning().catch(this.error);
      await this.trigger(value ? 'valve_opened' : 'valve_closed');
    } else if (result === 'failed') {
      this.error(`The valve did not confirm that it ${wasPending?.open ? 'opened' : 'closed'}`);
      await this.setWarning(this.homey.__('valve.failed')).catch(this.error);
      await this.trigger('valve_failed');
    } else if (value !== undefined && typeof before === 'boolean' && before !== value) {
      await this.unsetWarning().catch(this.error); // of an earlier command
      await this.trigger(value ? 'valve_opened' : 'valve_closed'); // at the device, in the Quandify app or by itself
    }
  }

  private async leakTriggers(before: unknown, device: CloudDevice): Promise<void> {
    const state = this.getCapabilityValue('quandify_leak');
    if (typeof before !== 'string' || typeof state !== 'string' || before === state) return;
    await this.trigger('leak_changed', {
      state: this.homey.__(`leak.${state}`), flow: device.leak_status?.mean_flow_lph ?? 0,
    }, { state });
  }

  private async updateSettings(device: CloudDevice): Promise<void> {
    const time = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000).toLocaleString('da-DK', {
      timeZone: this.homey.clock.getTimezone(), dateStyle: 'short', timeStyle: 'short',
    }) : '-');
    const wanted: Settings = {
      serial: device.serial ?? '-',
      firmware: device.firmware_version ?? '-',
      hardware: String(device.hardware_version ?? '-'),
      last_report: time(device.last_status),
    };
    if (this.kind !== 'detector') {
      wanted.water_type = ['hot', 'cold', 'unknown'].includes(device.sub_type ?? '') ? device.sub_type : 'unset';
    }
    if (this.kind === 'secure') {
      const limits: Settings = toHomey(device.settings);
      const testTime = device.status?.pressure_test_time;
      if (typeof testTime === 'string') limits.pressure_time = testTime;
      const same = Object.entries(limits).every(([key, value]) => this.getSetting(key) === value);
      if (same) this.limitsHeldUntil = 0;
      if (Date.now() >= this.limitsHeldUntil) Object.assign(wanted, limits);
    }
    const changed = Object.entries(wanted).filter(([key, value]) => this.getSetting(key) !== value);
    if (changed.length) await this.setSettings(Object.fromEntries(changed)).catch(this.error);
  }

  /** What the device list does not hold. A failure here leaves the values as they are until the next time. */
  private async updateDetails(device: CloudDevice): Promise<void> {
    const report = device.last_status ?? null;
    if (report === this.detailsOf && Date.now() - this.detailsAt < DETAILS_MS) return;
    const { client } = this.quandify;
    if (!client) return;
    const results = await Promise.allSettled([
      this.kind === 'detector' ? null : this.updateToday(),
      this.kind === 'secure' ? this.updatePressureTests() : null,
      this.updateAlarms(),
    ]);
    let failed = false;
    for (const result of results) {
      if (result.status === 'fulfilled') continue;
      failed = true;
      this.error('Reading the details failed:', result.reason instanceof Error ? result.reason.message : result.reason);
    }
    if (failed) return;
    this.detailsOf = report;
    this.detailsAt = Date.now();
  }

  private async updateToday(): Promise<void> {
    const now = Date.now() / 1000;
    const timezone = this.homey.clock.getTimezone();
    const buckets = await this.quandify.requireClient().getConsumption(this.cloudId, now - 26 * 3600, now, timezone);
    await this.show('measure_water_today', litresToday(buckets, now, timezone));
  }

  private async updatePressureTests(): Promise<void> {
    const reports = await this.quandify.requireClient().getPressureTests(this.cloudId, 5);
    const lastId: string | null = this.getStoreValue('pressureTest') ?? null;
    const finished = reports.filter((report) => testResult(report.outcome) !== 'running');
    if (finished.length === 0) {
      if (lastId === null) await this.setStoreValue('pressureTest', 'none');
      return;
    }
    const shown = shownTest(finished.map(({ outcome }) => outcome), this.getCapabilityValue('quandify_pressure_test'));
    if (shown) await this.show('quandify_pressure_test', shown);
    if (finished[0].id === lastId) return;
    await this.setStoreValue('pressureTest', finished[0].id);
    if (lastId === null) return; // just added: old tests are not news
    for (const report of newReports(finished, lastId)) {
      const result = testResult(report.outcome);
      const tokens = {
        result: this.homey.__(`test.${result}`),
        pressure: Math.round((report.pressure_start ?? 0) / 10) / 100,
        drop: Math.round(-(report.pressure_delta ?? 0)) / 1000,
      };
      this.log(`Pressure test: ${report.outcome}`);
      await this.trigger('pressure_test_done', tokens);
      if (result === 'leak') await this.trigger('pressure_test_leak', tokens);
    }
  }

  private async updateAlarms(): Promise<void> {
    const alarms = await this.quandify.requireClient().getAlarms(this.cloudId, 10);
    if (alarms.length === 0) {
      if (!this.getStoreValue('alarm')) await this.setStoreValue('alarm', 'none');
      return;
    }
    const lastId: string | null = this.getStoreValue('alarm') ?? null;
    if (alarms[0].id === lastId) return;
    await this.setStoreValue('alarm', alarms[0].id);
    if (lastId === null) return;
    for (const alarm of newReports(alarms, lastId)) {
      const state = alarm.data?.state ?? alarm.data?.status ?? '';
      await this.trigger('quandify_message', { type: alarm.type ?? '', state: String(state) });
    }
  }

  private async setOutage(outage: Outage | 'offline'): Promise<void> {
    if (outage === this.outage && this.getAvailable() === (outage === null)) return;
    this.outage = outage;
    if (outage === null) await this.setAvailable();
    else await this.setUnavailable(this.homey.__(`outage.${outage}`));
  }

  /** Show a value. A capability the driver has but this device did not get is added when a value comes for it. */
  private async show(id: string, value: number | boolean | string): Promise<void> {
    if (!this.hasCapability(id)) {
      if (!(this.driver.manifest.capabilities as string[]).includes(id)) return;
      await this.addCapability(id);
    }
    if (this.getCapabilityValue(id) !== value) await this.setCapabilityValue(id, value).catch(this.error);
  }

  private async trigger(card: string, tokens: Record<string, unknown> = {}, state: object = {}): Promise<void> {
    await this.homey.flow.getDeviceTriggerCard(card).trigger(this, tokens, state).catch(this.error);
  }

  /** Run a request the user is waiting for, and say in their language what went wrong. */
  private async explain<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      this.error(error instanceof Error ? error.message : error);
      if (error instanceof AuthError) throw new Error(this.homey.__('error.login'));
      if (error instanceof ApiError) throw new Error(this.homey.__('error.refused', { status: error.status }));
      throw new Error(this.homey.__('error.no_answer'));
    }
  }

}
