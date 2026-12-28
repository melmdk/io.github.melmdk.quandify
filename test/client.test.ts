import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, AuthError, QuandifyClient } from '../lib/client';

type Answer = { status?: number, body?: unknown };

/** A cloud that answers by "METHOD path" and keeps the calls. */
function cloud(answers: Record<string, (body: any, headers: any) => Answer>) {
  const calls: string[] = [];
  const state = { now: 1_000_000 };
  const fake = async (url: any, init: any) => {
    const { host, pathname, search } = new URL(url);
    const key = `${init.method} ${host.startsWith('auth') ? '' : 'api:'}${pathname.replace('/organization/org', '')}${search}`;
    calls.push(key);
    const run = answers[key] ?? answers[key.replace(/\?.*/, '')];
    if (!run) throw new Error(`unexpected ${key}`);
    const { status = 200, body = {} } = run(init.body && JSON.parse(init.body), init.headers);
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  };
  const client = new QuandifyClient({ login: 'a@b.c', password: 'pw' }, { fetch: fake as typeof fetch, now: () => state.now });
  return { calls, client, state };
}

let serial = 0;
const tokens = () => ({
  body: {
    id_token: `id${++serial}`, refresh_token: `r${serial}`, organization_id: 'org', expires_in: 3600,
  },
});
const list = () => ({ body: { data: [{ id: 'x' }], pagination: { nextPage: null } } });

test('logs in once for requests made at the same time', async () => {
  const { client, calls } = cloud({ 'POST /login/email': tokens, 'GET api:/devices/': list });
  await Promise.all([client.listDevices(), client.listDevices()]);
  assert.equal(calls.filter((call) => call.includes('login')).length, 1);
});

test('reads every page, and leaves out deleted devices', async () => {
  const { client } = cloud({
    'POST /login/email': tokens,
    'GET api:/devices/?perPage=100&currentPage=1': () => ({ body: { data: [{ id: 'a' }], pagination: { nextPage: 2 } } }),
    'GET api:/devices/?perPage=100&currentPage=2': () => ({
      body: { data: [{ id: 'b', deleted_at: 5 }, { id: 'c', deleted_at: null }], pagination: { nextPage: null } },
    }),
  });
  assert.deepEqual((await client.listDevices()).map((device) => device.id), ['a', 'c']);
});

test('renews the token before it expires, and uses the newest refresh token', async () => {
  const seen: string[] = [];
  const { client, state } = cloud({
    'POST /login/email': tokens,
    'GET api:/devices/': list,
    'POST /login/refresh': (body) => {
      seen.push(body.refresh_token);
      return tokens();
    },
  });
  await client.listDevices();
  const first = `r${serial}`;
  state.now += 3_500_000;
  await client.listDevices();
  const second = `r${serial}`;
  state.now += 3_500_000;
  await client.listDevices();
  assert.deepEqual(seen, [first, second]);
});

test('logs in again when the refresh token is refused', async () => {
  const { client, calls, state } = cloud({
    'POST /login/email': tokens, 'GET api:/devices/': list, 'POST /login/refresh': () => ({ status: 401 }),
  });
  await client.listDevices();
  state.now += 3_600_000;
  await client.listDevices();
  assert.equal(calls.filter((call) => call.includes('login/email')).length, 2);
});

test('a server fault during renewal does not throw the session away', async () => {
  let down = true;
  const { client, calls, state } = cloud({
    'POST /login/email': tokens, 'GET api:/devices/': list, 'POST /login/refresh': () => (down ? { status: 503 } : tokens()),
  });
  await client.listDevices();
  state.now += 3_600_000;
  await assert.rejects(client.listDevices(), ApiError);
  down = false;
  await client.listDevices();
  assert.equal(calls.filter((call) => call.includes('login/email')).length, 1);
});

test('a refused login is not repeated for an hour', async () => {
  const { client, calls, state } = cloud({ 'POST /login/email': () => ({ status: 401 }) });
  await assert.rejects(client.login(), AuthError);
  await assert.rejects(client.login(), AuthError);
  assert.equal(calls.length, 1);
  state.now += 3_600_001;
  await assert.rejects(client.login(), AuthError);
  assert.equal(calls.length, 2);
});

test('a refused token is renewed and the request repeated once', async () => {
  let refused = 0;
  const { client } = cloud({
    'POST /login/email': tokens,
    'POST /login/refresh': tokens,
    'POST api:/devices/x/commands/close-valve': () => (refused++ ? { body: { status: 'sent' } } : { status: 401 }),
  });
  await client.command('x', 'close-valve');
  assert.equal(refused, 2);
});

test('a command that fails is sent once, and the error holds no identifiers', async () => {
  const { client, calls } = cloud({ 'POST /login/email': tokens, 'POST api:/devices/x/commands/open-valve': () => ({ status: 500 }) });
  await assert.rejects(client.command('x', 'open-valve'), (error: Error) => {
    assert.match(error.message, /500 to POST devices\/…\/commands\/open-valve/);
    return true;
  });
  assert.equal(calls.filter((call) => call.includes('open-valve')).length, 1);
});
