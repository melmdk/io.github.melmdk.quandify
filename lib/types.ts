export type Kind = 'secure' | 'watergrip' | 'meter' | 'detector';

/** A device as the cloud sends it. Which fields status holds depends on the model. */
export interface CloudDevice {
  id: string;
  serial?: string | null;
  type?: string | null;
  sub_type?: string | null;
  hardware_version?: number | null;
  firmware_version?: string | null;
  status?: Record<string, unknown> | null;
  settings?: Record<string, unknown> | null;
  leak_status?: { leak_state?: string | null, mean_flow_lph?: number | null, acknowledged?: boolean | null } | null;
  /** Unix time in seconds of the last status report. */
  last_status?: number | null;
  last_seen?: number | null;
  is_offline?: boolean | null;
  deleted_at?: number | null;
  node?: { name?: string | null } | null;
}

export interface ConsumptionBucket {
  ts: number;
  type?: string;
  value: number;
}

export interface PressureTestReport {
  id: string;
  timestamp_start: number;
  pressure_start?: number | null;
  /** End pressure minus start pressure, in mbar. */
  pressure_delta?: number | null;
  outcome: string;
}

export interface AlarmReport {
  id: string;
  type?: string;
  data?: Record<string, unknown> | null;
  createdAt: number;
}

export type Reading = Record<string, number | boolean | string>;
