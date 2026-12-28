export interface PendingCommand {
  open: boolean;
  /** The position the cloud showed when the command was sent. */
  before?: boolean;
  /** Unix time in ms. */
  sentAt: number;
}

export type ValveUpdate = {
  /** The value to show, or undefined to leave it. */
  value?: boolean,
  result?: 'confirmed' | 'failed',
};

/** A report made this soon after the command may still show the old position. */
const MOVE_MS = 60_000;
/** The device reports at least every hour: with no report for this long the command counts as lost. */
const GIVE_UP_MS = 75 * 60_000;

/**
 * Follows a valve command until the device's own report confirms it. The cloud only answers that it has
 * passed the command on, and keeps showing the old position until the next report.
 */
export class ValveTracker {

  constructor(public pending: PendingCommand | null = null) {}

  command(open: boolean, now: number, before?: boolean): void {
    this.pending = { open, sentAt: now, before };
  }

  observe(reported: boolean | undefined, reportedAt: number, now: number): ValveUpdate {
    if (!this.pending) return { value: reported };
    const { open, sentAt, before } = this.pending;
    // The cloud may still show a report from before the command
    const old = before === open && reportedAt <= sentAt;
    if (reported === open && !old) {
      this.pending = null;
      return { value: reported, result: 'confirmed' };
    }
    const contradicted = reported === !open && reportedAt > sentAt + MOVE_MS;
    if (contradicted || now > sentAt + GIVE_UP_MS) {
      this.pending = null;
      return { value: reported ?? before, result: 'failed' };
    }
    return {};
  }

}
