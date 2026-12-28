import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LimitError, toCommand, toHomey } from '../lib/thresholds';
import { secure } from './helpers/homey-stub';

const settings = secure().settings as Record<string, unknown>;

test('shows the limits in readable units', () => {
  assert.deepEqual(toHomey(settings), {
    pressure_sensitivity: 0.3,
    pressure_duration: 45,
    pressure_notify: 46,
    pressure_close: 70,
    medium_flow: 5,
    medium_notify: 90.5,
    medium_close: 90.5,
    large_flow: 1500,
    large_notify: 90,
    large_close: 90,
  });
  assert.deepEqual(toHomey(null), {});
});

test('sends the complete set with only the changed limit replaced', () => {
  assert.deepEqual(toCommand(settings, { pressure_close: 1 }), {
    pressureTestSensitivity: 0.3,
    pressureTestDuration: 45,
    pressureLeakNotificationDelay: 165600,
    pressureLeakValveCloseDelay: 3600,
    mediumLeakFlowRateThreshold: 5,
    mediumLeakNotificationDelay: 5430,
    mediumLeakValveCloseDelay: 5430,
    largeLeakFlowRateThreshold: 1500,
    largeLeakNotificationDelay: 90,
    largeLeakValveCloseDelay: 90,
  });
});

test('refuses values outside the limits, a close delay of 0, and incomplete present limits', () => {
  assert.throws(() => toCommand(settings, { pressure_sensitivity: 0.1 }), LimitError);
  assert.throws(() => toCommand(settings, { medium_close: 0 }), LimitError);
  assert.throws(() => toCommand(settings, { large_flow: Number.NaN }), LimitError);
  assert.throws(() => toCommand({}, { large_flow: 600 }), /present limits/);
});
