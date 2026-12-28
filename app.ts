'use strict';

import Homey from 'homey';
import { AuthError, QuandifyClient } from './lib/client';
import type { Credentials } from './lib/client';
import { kindOf, unknownFields } from './lib/model';
import type { CloudDevice } from './lib/types';

/** The devices report every hour, when they are asked, and at once when they find a leak. */
const POLL_MS = 2 * 60_000;
/** After a command, look sooner. */
const SOON_MS = [5_000, 15_000, 25_000, 40_000, 60_000];
/** Failed polls in a row before the devices become unavailable. */
const MAX_FAILURES = 3;

export type Outage = 'login' | 'cloud' | 'missing' | null;

export interface CloudListener {
  readonly cloudId: string;
  onCloud(device: CloudDevice): Promise<void>;
  onOutage(outage: Outage): Promise<void>;
}

class QuandifyApp extends Homey.App {

  client: QuandifyClient | null = null;
  private readonly watchers = new Set<CloudListener>();
  private readonly latest = new Map<string, CloudDevice>();
  private readonly missed = new Map<string, number>();
  private readonly reported = new Set<string>();
  private polling: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private failures = 0;

  async onInit() {
    const login = this.homey.settings.get('login');
    const password = this.homey.settings.get('password');
    if (login && password) this.client = new QuandifyClient({ login, password });
    this.registerFlowCards();
    this.schedule(0);
    this.log('Quandify app started');
  }

  /** Log in, and keep the login when it works. Throws AuthError when it is refused. */
  async signIn(credentials: Credentials): Promise<void> {
    const client = new QuandifyClient(credentials);
    await client.login();
    this.homey.settings.set('login', credentials.login);
    this.homey.settings.set('password', credentials.password);
    this.client = client;
    this.failures = 0;
    this.missed.clear();
    this.schedule(0);
  }

  requireClient(): QuandifyClient {
    if (!this.client) throw new Error(this.homey.__('error.login'));
    return this.client;
  }

  watch(listener: CloudListener): void {
    this.watchers.add(listener);
    const known = this.latest.get(listener.cloudId);
    if (known) listener.onCloud(known).catch(this.error);
    else if (this.failures === 0 && this.latest.size > 0) this.schedule(0);
  }

  unwatch(listener: CloudListener): void {
    this.watchers.delete(listener);
  }

  /** Look a few times soon, to see the effect of a command. */
  pollSoon(delays: number[] = SOON_MS): void {
    for (const delay of delays) this.homey.setTimeout(() => this.poll().catch(this.error), delay);
  }

  poll(): Promise<void> {
    if (!this.polling) {
      this.polling = this.readCloud().finally(() => {
        this.polling = null;
      });
    }
    return this.polling;
  }

  private schedule(delay: number): void {
    if (this.timer) this.homey.clearTimeout(this.timer);
    this.timer = this.homey.setTimeout(() => {
      this.poll().catch(this.error).finally(() => this.schedule(POLL_MS));
    }, delay);
  }

  private async readCloud(): Promise<void> {
    const { client } = this;
    if (!client) {
      await this.tellOutage('login');
      return;
    }
    let devices: CloudDevice[];
    try {
      devices = await client.listDevices();
    } catch (error) {
      if (client !== this.client) {
        await this.readCloud(); // a new login was entered meanwhile
        return;
      }
      this.failures += 1;
      this.error(`Reading the devices failed (${this.failures}):`, error instanceof Error ? error.message : error);
      if (error instanceof AuthError) await this.tellOutage('login');
      else if (this.failures >= MAX_FAILURES) await this.tellOutage('cloud');
      return;
    }
    if (client !== this.client) {
      await this.readCloud();
      return;
    }
    this.failures = 0;
    this.latest.clear();
    for (const device of devices) {
      this.latest.set(device.id, device);
      this.reportUnknown(device);
    }
    await Promise.all([...this.watchers].map((listener) => this.tell(listener).catch(this.error)));
  }

  private async tell(listener: CloudListener): Promise<void> {
    const device = this.latest.get(listener.cloudId);
    if (device) {
      this.missed.delete(listener.cloudId);
      await listener.onCloud(device);
      return;
    }
    const missed = (this.missed.get(listener.cloudId) ?? 0) + 1;
    this.missed.set(listener.cloudId, missed);
    if (missed >= MAX_FAILURES) await listener.onOutage('missing');
  }

  private async tellOutage(outage: Outage): Promise<void> {
    await Promise.all([...this.watchers].map((listener) => listener.onOutage(outage).catch(this.error)));
  }

  /** Log, once, what this app does not know, so support for it can be added. Names only, no values. */
  private reportUnknown(device: CloudDevice): void {
    const about = `type ${device.type}, hardware ${device.hardware_version}`;
    const once = (text: string) => {
      if (this.reported.has(text)) return;
      this.reported.add(text);
      this.log(text);
    };
    if (!kindOf(device)) once(`Device not supported yet: ${about}`);
    const fields = unknownFields(device);
    if (fields.length) once(`Unknown status fields (${about}): ${fields.join(', ')}`);
  }

  private registerFlowCards(): void {
    const action = (id: string, run: (args: any) => Promise<unknown>) => {
      this.homey.flow.getActionCard(id).registerRunListener(async (args) => {
        await run(args);
        return true;
      });
    };
    action('open_valve', ({ device }) => device.setValve(true));
    action('close_valve', ({ device }) => device.setValve(false));
    action('acknowledge_alarm', ({ device }) => device.send('acknowledge-alarm'));
    action('pressure_test', ({ device }) => device.send('perform-pressure-test'));
    action('beep', ({ device, seconds }) => device.send('beep', { seconds: Math.round(seconds) }));
    action('blink', ({ device, seconds }) => device.send('blink', { seconds: Math.round(seconds) }));
    action('beep_on_alarm', ({ device, state }) => device.send('set-beep-on-alarm', { beep: state === 'on' }));
    action('freeze_limit', ({ device, degrees }) => device.send('set-freeze-threshold', { degrees: Math.round(degrees) }));

    this.homey.flow.getConditionCard('valve_is_open')
      .registerRunListener(async ({ device }) => {
        const open = device.getCapabilityValue('quandify_valve');
        if (typeof open !== 'boolean') throw new Error(this.homey.__('error.valve_unknown'));
        return open;
      });
    this.homey.flow.getConditionCard('leak_is')
      .registerRunListener(async ({ device, state }) => device.getCapabilityValue('quandify_leak') === state);
  }

}

export type { QuandifyApp };

module.exports = QuandifyApp;
