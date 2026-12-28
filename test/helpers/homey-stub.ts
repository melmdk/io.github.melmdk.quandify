/* eslint-disable max-classes-per-file */
import Module from 'node:module';
import type { CloudDevice } from '../../lib/types';

/** Stands in for the Homey runtime, which does not exist under node:test. */
export class Env {

  data = { id: 'device-1' };
  store: Record<string, any> = {};
  settings: Record<string, any> = {};
  values: Record<string, any> = {};
  capabilities: string[] = [];
  manifest = { capabilities: [] as string[] };
  available = true;
  message = '';
  warning = '';
  triggers: Array<[string, any]> = [];
  listeners: Record<string, (value: any) => Promise<void>> = {};
  commands: Array<[string, any]> = [];
  appSettings: Record<string, any> = {};
  timers: Array<{ run: () => void, ms: number }> = [];
  intervals: Array<() => void> = [];
  logged: string[] = [];
  client: any = {
    command: async (_id: string, command: string, body?: unknown) => {
      this.commands.push([command, body]);
    },
    setWaterType: async (_id: string, type: string) => {
      this.commands.push(['water-type', type]);
    },
    getConsumption: async () => [],
    getPressureTests: async () => [],
    getAlarms: async () => [],
    getSettings: async () => ({}),
  };

  homey = {
    app: {
      watch: () => undefined,
      unwatch: () => undefined,
      pollSoon: () => undefined,
      client: this.client,
      requireClient: () => this.client,
    } as any,
    __: (key: string, tokens?: object) => (tokens ? `${key} ${JSON.stringify(tokens)}` : key),
    clock: { getTimezone: () => 'Europe/Copenhagen' },
    settings: {
      get: (key: string) => this.appSettings[key],
      set: (key: string, value: unknown) => {
        this.appSettings[key] = value;
      },
    },
    setTimeout: (run: () => void, ms: number) => this.timers.push({ run, ms }),
    clearTimeout: () => undefined,
    setInterval: (run: () => void) => this.intervals.push(run),
    clearInterval: (id: number) => {
      this.intervals.splice(id - 1, 1);
    },
    flow: {
      getDeviceTriggerCard: (id: string) => ({
        trigger: async (_device: unknown, tokens: unknown) => {
          this.triggers.push([id, tokens]);
        },
      }),
      getActionCard: () => ({ registerRunListener: () => undefined }),
      getConditionCard: () => ({ registerRunListener: () => undefined }),
    },
  };

}

let env = new Env();
export function use(next: Env): void {
  env = next;
}

class Base {

  env = env;
  homey = env.homey;
  manifest = env.manifest;
  driver = { manifest: env.manifest };
  log = (...args: unknown[]) => this.env.logged.push(args.join(' '));
  error = (...args: unknown[]) => this.env.logged.push(args.join(' '));

}

class Device extends Base {

  getData = () => this.env.data;
  getStoreValue = (key: string) => this.env.store[key];
  setStoreValue = async (key: string, value: unknown) => {
    this.env.store[key] = value;
  };

  getSetting = (key: string) => this.env.settings[key];
  setSettings = async (values: object) => {
    Object.assign(this.env.settings, values);
  };

  hasCapability = (id: string) => this.env.capabilities.includes(id);
  addCapability = async (id: string) => this.env.capabilities.push(id);
  getCapabilityValue = (id: string) => this.env.values[id] ?? null;
  setCapabilityValue = async (id: string, value: unknown) => {
    this.env.values[id] = value;
  };

  registerCapabilityListener = (id: string, run: (value: any) => Promise<void>) => {
    this.env.listeners[id] = run;
  };

  getAvailable = () => this.env.available;
  setAvailable = async () => {
    this.env.available = true;
  };

  setUnavailable = async (message: string) => {
    this.env.available = false;
    this.env.message = message;
  };

  setWarning = async (text: string) => {
    this.env.warning = text;
  };

  unsetWarning = async () => {
    this.env.warning = '';
  };

}

const internals = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = internals._load;
internals._load = (request, ...rest) => (request === 'homey'
  ? { App: Base, Driver: Base, Device } : load.call(Module, request, ...rest));

/** Answer of the cloud for a CubicSecure, as seen on real hardware; identifiers are made up. */
export function secure(change: Partial<CloudDevice> = {}, status: object = {}): CloudDevice {
  return {
    id: 'device-1',
    serial: 'A00000000001',
    type: 'waterfuse',
    sub_type: 'cold',
    hardware_version: 4,
    firmware_version: '2.11.7',
    last_seen: 1798478155.13,
    last_status: 1798478155,
    deleted_at: null,
    status: {
      gain: 22,
      uptime: 5271565,
      mute_leak: 0,
      paired_role: 'none',
      valve_state: 'open',
      ambient_temp: 24.3359375,
      total_volume: 149090,
      paired_serial: '',
      avg_water_temp: 12.0546875,
      leakage_status: 0,
      max_water_temp: 16.15625,
      min_water_temp: 10.21875,
      water_pressure: 4240,
      firmware_version: '2.11.7',
      total_volume_hot: 250456,
      pressure_test_time: '04:00',
      wifi_signal_strength: -72,
      signal_strength_level: 'medium',
      ...status,
    },
    settings: {
      leak: {
        pressure: {
          time: '04:00', sensitivity: 0.3, duration: 45, notificationDelay: 165600, closeDelay: 252000,
        },
        flowRate: {
          medium: { threshold: 5, notificationDelay: 5430, closeDelay: 5430 },
          large: { threshold: 1500, notificationDelay: 90, closeDelay: 90 },
        },
      },
      deviceType: 'waterfuse',
    },
    leak_status: { leak_state: 'noLeak', mean_flow_lph: 0, acknowledged: false },
    node: { name: 'Water' },
    is_offline: false,
    ...change,
  };
}
