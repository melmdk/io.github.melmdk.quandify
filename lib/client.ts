import type {
  AlarmReport, CloudDevice, ConsumptionBucket, PressureTestReport,
} from './types';

const AUTH_URL = 'https://auth.quandify.com';
const API_URL = 'https://api.prod.quandify.com';
const TIMEOUT_MS = 20_000;
/** Renew the token this long before it expires. */
const RENEW_MARGIN_MS = 120_000;
/** After a refused login, wait this long before trying the same login again. */
const LOGIN_BLOCK_MS = 60 * 60_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 20;

/** The login was refused: the user must enter it again. */
export class AuthError extends Error {}

/** The cloud answered with an error status. */
export class ApiError extends Error {

  constructor(readonly status: number, what: string) {
    super(`Quandify answered ${status} to ${what}`);
  }

}

interface Tokens {
  id: string;
  refresh: string;
  organization: string;
  expiresAt: number;
}

export interface Credentials {
  /** Email address, or the account id. */
  login: string;
  password: string;
}

export interface ClientOptions {
  fetch?: typeof fetch;
  now?: () => number;
}

type Json = Record<string, unknown>;

/** Client for the Quandify cloud (https://api.quandify.com/docs). One per account. */
export class QuandifyClient {

  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private tokens: Tokens | null = null;
  private renewing: Promise<Tokens> | null = null;
  private loginBlockedUntil = 0;

  constructor(private readonly credentials: Credentials, options: ClientOptions = {}) {
    this.fetch = options.fetch ?? ((...args) => fetch(...args));
    this.now = options.now ?? Date.now;
  }

  /** Log in now, so a wrong password shows at once. */
  async login(): Promise<void> {
    await this.token();
  }

  async listDevices(): Promise<CloudDevice[]> {
    const devices: CloudDevice[] = [];
    let page: number | null = 1;
    for (let i = 0; page !== null && i < MAX_PAGES; i++) {
      const answer = await this.request('GET', `devices/?perPage=${PAGE_SIZE}&currentPage=${page}`) as Json;
      if (!Array.isArray(answer?.data)) throw new Error('Quandify sent a device list without devices');
      devices.push(...answer.data as CloudDevice[]);
      const next = (answer.pagination as Json | undefined)?.nextPage;
      page = typeof next === 'number' && next > page ? next : null;
    }
    return devices.filter((device) => device && typeof device.id === 'string' && !device.deleted_at);
  }

  async getSettings(id: string): Promise<Json> {
    const answer = await this.request('GET', `${path(id)}/settings`) as Json;
    return (answer?.settings ?? {}) as Json;
  }

  async getConsumption(id: string, from: number, to: number, timezone: string): Promise<ConsumptionBucket[]> {
    const query = new URLSearchParams({
      truncate: 'day', timezone, from: String(Math.floor(from)), to: String(Math.floor(to)),
    });
    const answer = await this.request('GET', `${path(id)}/consumption?${query}`);
    if (!Array.isArray(answer)) throw new Error('Quandify sent no consumption list');
    return answer as ConsumptionBucket[];
  }

  async getPressureTests(id: string, count: number): Promise<PressureTestReport[]> {
    return this.list<PressureTestReport>(`${path(id)}/pressure-test-reports?perPage=${count}`);
  }

  async getAlarms(id: string, count: number): Promise<AlarmReport[]> {
    return this.list<AlarmReport>(`${path(id)}/device-alarms?perPage=${count}`);
  }

  /** Send a command to a device. Sent once: a lost answer is reported, not repeated. */
  async command(id: string, command: string, body?: Json): Promise<void> {
    await this.request('POST', `${path(id)}/commands/${command}`, body);
  }

  async setWaterType(id: string, subType: string): Promise<void> {
    await this.request('PATCH', `${path(id)}/update`, { sub_type: subType });
  }

  private async list<T>(url: string): Promise<T[]> {
    const answer = await this.request('GET', url) as Json;
    return Array.isArray(answer?.data) ? answer.data as T[] : [];
  }

  private async request(method: string, url: string, body?: Json): Promise<unknown> {
    let tokens = await this.token();
    let response = await this.send(method, url, tokens, body);
    if (response.status === 401) {
      // Refused before it was carried out, so sending it again is safe
      if (this.tokens === tokens) tokens.expiresAt = 0;
      tokens = await this.token();
      response = await this.send(method, url, tokens, body);
    }
    const what = `${method} ${url.replace(/\?.*/, '').replace(/^devices\/[^/]+/, 'devices/…')}`;
    if (!response.ok) throw new ApiError(response.status, what);
    const text = await response.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (error) {
      if (method === 'GET') throw new Error(`Quandify sent an unreadable answer to ${what}`);
      return null;
    }
  }

  private send(method: string, url: string, tokens: Tokens, body?: Json) {
    return this.fetch(`${API_URL}/organization/${encodeURIComponent(tokens.organization)}/${url}`, {
      method,
      headers: {
        authorization: `Bearer ${tokens.id}`,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  private async token(): Promise<Tokens> {
    if (this.tokens && this.tokens.expiresAt - RENEW_MARGIN_MS > this.now()) return this.tokens;
    if (!this.renewing) {
      this.renewing = this.renew().finally(() => {
        this.renewing = null;
      });
    }
    return this.renewing;
  }

  private async renew(): Promise<Tokens> {
    if (this.tokens) {
      const response = await this.post('/login/refresh', { refresh_token: this.tokens.refresh });
      if (response.ok) {
        this.tokens = this.read(await response.json() as Json, this.tokens);
        return this.tokens;
      }
      if (response.status >= 500) throw new ApiError(response.status, 'the token renewal');
      this.tokens = null; // the refresh token is no longer valid: log in again
    }

    if (this.now() < this.loginBlockedUntil) throw new AuthError('Quandify refused the login');
    const { login, password } = this.credentials;
    const response = login.includes('@')
      ? await this.post('/login/email', { email: login, password })
      : await this.post('/login/id', { account_id: login, password });
    if ([400, 401, 403, 404, 422].includes(response.status)) {
      this.loginBlockedUntil = this.now() + LOGIN_BLOCK_MS;
      throw new AuthError('Quandify refused the login');
    }
    if (!response.ok) throw new ApiError(response.status, 'the login');
    this.tokens = this.read(await response.json() as Json, null);
    return this.tokens;
  }

  private post(url: string, body: Json) {
    return this.fetch(AUTH_URL + url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  private read(answer: Json, previous: Tokens | null): Tokens {
    const id = answer.id_token;
    const refresh = answer.refresh_token ?? previous?.refresh;
    const organization = answer.organization_id ?? previous?.organization
      ?? (this.credentials.login.includes('@') ? undefined : this.credentials.login);
    if (typeof id !== 'string' || typeof refresh !== 'string' || typeof organization !== 'string') {
      throw new Error('Quandify sent an incomplete login answer');
    }
    const seconds = Number(answer.expires_in);
    return {
      id, refresh, organization, expiresAt: this.now() + (seconds > 0 ? seconds : 3600) * 1000,
    };
  }

}

function path(id: string): string {
  return `devices/${encodeURIComponent(id)}`;
}
