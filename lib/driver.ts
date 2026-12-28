'use strict';

import Homey from 'homey';
import type { QuandifyApp } from '../app';
import { AuthError } from './client';
import {
  KIND_NAMES, kindOf, readingOf, valveOf,
} from './model';
import { toHomey } from './thresholds';
import type { CloudDevice, Kind } from './types';

/** Shown from the start, also when the cloud has no value for them yet. */
const ALWAYS: Record<Kind, string[]> = {
  secure: ['quandify_valve', 'alarm_water', 'quandify_leak', 'meter_water', 'measure_water_today', 'measure_temperature',
    'measure_water_pressure', 'quandify_pressure_test', 'alarm_connectivity', 'button.acknowledge', 'button.pressure_test'],
  watergrip: ['alarm_water', 'quandify_leak', 'meter_water', 'measure_water_today', 'measure_temperature',
    'alarm_connectivity', 'button.acknowledge'],
  meter: ['alarm_water', 'quandify_leak', 'meter_water', 'measure_water_today', 'alarm_connectivity', 'button.acknowledge'],
  detector: ['alarm_water', 'alarm_connectivity', 'button.acknowledge'],
};

interface Session {
  setHandler(event: string, handler: (data: any) => Promise<any>): any;
  nextView(): Promise<void>;
  done(): Promise<void>;
}

export class QuandifyDriver extends Homey.Driver {

  kind: Kind = 'secure';

  private get quandify(): QuandifyApp {
    return this.homey.app as unknown as QuandifyApp;
  }

  async onPair(session: any) {
    const pairing = session as Session;
    pairing.setHandler('login', (data) => this.signIn(data));
    pairing.setHandler('showView', async (view: string) => {
      if (view !== 'login' || !this.quandify.client) return;
      try {
        await this.quandify.client.login();
      } catch (error) {
        return; // the saved login no longer works: let the user enter it
      }
      await pairing.nextView();
    });
    pairing.setHandler('list_devices', () => this.listDevices());
  }

  async onRepair(session: any) {
    const repair = session as Session;
    repair.setHandler('login', async (data) => {
      const ok = await this.signIn(data);
      if (ok) await repair.done();
      return ok;
    });
  }

  private async signIn({ username, password }: { username: string, password: string }): Promise<boolean> {
    try {
      await this.quandify.signIn({ login: username.trim(), password });
      return true;
    } catch (error) {
      if (error instanceof AuthError) return false;
      this.error('Login failed:', error instanceof Error ? error.message : error);
      throw new Error(this.homey.__('error.cloud'));
    }
  }

  private async listDevices() {
    let devices: CloudDevice[];
    try {
      devices = await this.quandify.requireClient().listDevices();
    } catch (error) {
      this.error('Listing the devices failed:', error instanceof Error ? error.message : error);
      throw new Error(this.homey.__(error instanceof AuthError ? 'error.login' : 'error.cloud'));
    }
    const mine = devices.filter((device) => kindOf(device) === this.kind);
    if (mine.length === 0) throw new Error(this.nothingFound(devices));
    return mine.map((device) => this.toHomey(device));
  }

  private nothingFound(devices: CloudDevice[]): string {
    const wanted = KIND_NAMES[this.kind];
    if (devices.length === 0) return this.homey.__('pair.none', { wanted });
    const names = devices.map((device) => {
      const kind = kindOf(device);
      return kind ? KIND_NAMES[kind] : `${device.type} (${this.homey.__('pair.unsupported')})`;
    });
    return this.homey.__('pair.others', { wanted, found: [...new Set(names)].join(', ') });
  }

  private toHomey(device: CloudDevice) {
    const present = readingOf(this.kind, device);
    const all = this.manifest.capabilities as string[];
    return {
      name: device.node?.name || KIND_NAMES[this.kind],
      data: { id: device.id },
      capabilities: all.filter((id) => ALWAYS[this.kind].includes(id) || id in present
        || (id === 'quandify_valve' && valveOf(device) !== undefined)),
      settings: this.kind === 'secure' ? toHomey(device.settings) : {},
    };
  }

}
