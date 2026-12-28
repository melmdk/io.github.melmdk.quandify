/** Leak limits of the CubicSecure: Homey setting <-> cloud setting <-> command field. */
interface Field {
  setting: string;
  path: string[];
  command: string;
  /** Seconds (or other cloud units) per unit shown in Homey. */
  factor: number;
  min: number;
  max: number;
  integer: boolean;
}

const PRESSURE = ['leak', 'pressure'];
const MEDIUM = ['leak', 'flowRate', 'medium'];
const LARGE = ['leak', 'flowRate', 'large'];
const NEVER = 4294967295;

/** Limits in cloud units, from the API documentation. A close delay of 0 is refused: its meaning is not documented. */
export const FIELDS: Field[] = [
  ['pressure_sensitivity', [...PRESSURE, 'sensitivity'], 'pressureTestSensitivity', 1, 0.2, 0.8, false],
  ['pressure_duration', [...PRESSURE, 'duration'], 'pressureTestDuration', 1, 45, 600, true],
  ['pressure_notify', [...PRESSURE, 'notificationDelay'], 'pressureLeakNotificationDelay', 3600, 1800, NEVER, true],
  ['pressure_close', [...PRESSURE, 'closeDelay'], 'pressureLeakValveCloseDelay', 3600, 1800, NEVER, true],
  ['medium_flow', [...MEDIUM, 'threshold'], 'mediumLeakFlowRateThreshold', 1, 2, 2500, false],
  ['medium_notify', [...MEDIUM, 'notificationDelay'], 'mediumLeakNotificationDelay', 60, 30, 10800, true],
  ['medium_close', [...MEDIUM, 'closeDelay'], 'mediumLeakValveCloseDelay', 60, 30, NEVER, true],
  ['large_flow', [...LARGE, 'threshold'], 'largeLeakFlowRateThreshold', 1, 500, Infinity, false],
  ['large_notify', [...LARGE, 'notificationDelay'], 'largeLeakNotificationDelay', 1, 30, NEVER, true],
  ['large_close', [...LARGE, 'closeDelay'], 'largeLeakValveCloseDelay', 1, 30, NEVER, true],
].map(([setting, path, command, factor, min, max, integer]) => ({
  setting, path, command, factor, min, max, integer,
} as Field));

type Json = Record<string, unknown>;

function dig(settings: Json | null | undefined, path: string[]): number | undefined {
  let value: unknown = settings;
  for (const key of path) value = (value as Json | null | undefined)?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

const shown = (value: number) => Math.round(value * 100) / 100;

/** The limits as Homey settings. Limits the cloud does not send are left out. */
export function toHomey(settings: Json | null | undefined): Record<string, number> {
  const result: Record<string, number> = {};
  for (const field of FIELDS) {
    const value = dig(settings, field.path);
    if (value !== undefined) result[field.setting] = shown(value / field.factor);
  }
  return result;
}

export class LimitError extends Error {

  constructor(readonly setting: string, readonly min: number, readonly max: number) {
    super(`${setting} must be between ${min} and ${max}`);
  }

}

/** The complete command: the device's present limits with the changed ones replaced. */
export function toCommand(present: Json, changed: Record<string, unknown>): Record<string, number> {
  const command: Record<string, number> = {};
  for (const field of FIELDS) {
    let value = dig(present, field.path);
    if (field.setting in changed) {
      const wanted = Number(changed[field.setting]) * field.factor;
      value = field.integer ? Math.round(wanted) : wanted;
      if (!Number.isFinite(value) || value < field.min || value > field.max) {
        throw new LimitError(field.setting, shown(field.min / field.factor), shown(field.max / field.factor));
      }
    }
    if (value === undefined) throw new Error('Quandify did not send all of the present limits');
    command[field.command] = value;
  }
  return command;
}
