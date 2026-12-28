import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError } from '../lib/client';
import { Env, secure, use } from './helpers/homey-stub';

function create() {
  const env = new Env();
  use(env);
  // eslint-disable-next-line global-require, @typescript-eslint/no-var-requires
  const App = require('../app');
  const app = new App();
  const seen: string[] = [];
  const watcher = {
    cloudId: 'device-1',
    onCloud: async () => {
      seen.push('data');
    },
    onOutage: async (outage: string) => {
      seen.push(outage);
    },
  };
  app.watch(watcher);
  return { app, env, seen };
}

test('one bad answer is ridden out; three make the devices unavailable', async () => {
  const { app, seen } = create();
  app.client = {
    listDevices: async () => {
      throw new Error('down');
    },
  };
  await app.poll();
  await app.poll();
  assert.deepEqual(seen, []);
  await app.poll();
  assert.deepEqual(seen, ['cloud']);
  app.client = { listDevices: async () => [secure()] };
  await app.poll();
  assert.deepEqual(seen, ['cloud', 'data']);
});

test('a refused login shows at once', async () => {
  const { app, seen } = create();
  app.client = {
    listDevices: async () => {
      throw new AuthError('no');
    },
  };
  await app.poll();
  assert.deepEqual(seen, ['login']);
});

test('a device must be missing three times', async () => {
  const { app, seen } = create();
  app.client = { listDevices: async () => [] };
  await app.poll();
  await app.poll();
  assert.deepEqual(seen, []);
  await app.poll();
  assert.deepEqual(seen, ['missing']);
});

test('logs what it does not know once, without values', async () => {
  const { app, env } = create();
  app.client = { listDevices: async () => [secure({ type: 'newthing' }, { secret: 'value' })] };
  await app.poll();
  await app.poll();
  assert.deepEqual(env.logged, [
    'Device not supported yet: type newthing, hardware 4',
    'Unknown status fields (type newthing, hardware 4): secret',
  ]);
});

test('a new login during a poll is used at once', async () => {
  const { app, seen } = create();
  app.client = {
    listDevices: async () => {
      app.client = { listDevices: async () => [secure()] };
      throw new AuthError('old login');
    },
  };
  await app.poll();
  assert.deepEqual(seen, ['data']);
});
