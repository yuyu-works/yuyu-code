// What the tests of company sign-ins share: a company server in memory that renews sign-ins by the
// real one's rules, and a phone that can sleep, lose its network and have its app killed. Time is
// their own, so a week takes no longer than the work in it.

import assert from 'node:assert/strict';
import {
  createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman,
  generateKeyPairSync, randomBytes, sign, verify,
} from 'node:crypto';
import {
  AccountError, AccountService, AccountSession, buildPinnedHttpRequest,
  currentCryptoPrimitives, decodeBase64, decodeTeamCbor, pinnedTarget, SessionRenewal, setCryptoPrimitives,
} from '../main/ets/index.ts';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const TOKEN = '/api/oauth/token';
export const ME = '/api/v1/me';
export const REQUEST_ID = '0190f3a4-5b6c-7d8e-9fa0-b1c2d3e4f506';

const PROOF_DOMAIN = Buffer.from('yuyu-instance/v1/session-proof\0', 'utf8');
const PROOF_SKEW_S = 120;
const RETRY_WINDOW_MS = 30 * SECOND;
const RENEWALS_A_MINUTE = 6;
const PKCS8 = {
  Ed25519: Buffer.from('302e020100300506032b657004220420', 'hex'),
  X25519: Buffer.from('302e020100300506032b656e04220420', 'hex'),
};
const CLIENT = { kind: 'harmonyos', name: 'Test phone', os: 'HarmonyOS 6.1', arch: 'arm64', version: '1.4.0' };

const sha256 = (data) => createHash('sha256').update(data).digest();
const token = (prefix) => prefix + randomBytes(32).toString('base64url');
const publicKeyOf = (raw, crv = 'Ed25519') => createPublicKey({
  key: { kty: 'OKP', crv, x: Buffer.from(raw).toString('base64url') }, format: 'jwk',
});
const privateKeyOf = (raw, crv = 'Ed25519') => createPrivateKey({
  key: Buffer.concat([PKCS8[crv], raw]), format: 'der', type: 'pkcs8',
});
/** The public part of a private key, both as their bytes. */
const publicPartOf = (raw, crv) =>
  new Uint8Array(Buffer.from(createPublicKey(privateKeyOf(raw, crv)).export({ format: 'jwk' }).x, 'base64url'));

/** The private key of every sign-in, in each form it could be written down in. */
const seeds = [];

// The kit's own primitives answer from another thread, at a time no test can know.
const syncCrypto = Object.create(currentCryptoPrimitives());
syncCrypto.sha256 = async (data) => new Uint8Array(sha256(data));
syncCrypto.generateEd25519KeyPair = async () => {
  const { d, x } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  const seed = Buffer.from(d, 'base64url');
  seeds.push(d, seed.toString('base64').replace('=', ''), seed.toString('hex'), seed.join(), JSON.stringify(new Uint8Array(seed)));
  return { seed: new Uint8Array(seed), publicKey: new Uint8Array(Buffer.from(x, 'base64url')) };
};
syncCrypto.importEd25519KeyPair = async (seed) => ({ seed: seed.slice(), publicKey: publicPartOf(seed, 'Ed25519') });
syncCrypto.ed25519Sign = async (seed, data) => new Uint8Array(sign(null, data, privateKeyOf(seed)));
syncCrypto.ed25519Verify = async (key, signature, data) => verify(null, data, publicKeyOf(key), signature);
syncCrypto.importX25519KeyPair = async (raw) => ({ privateKey: raw.slice(), publicKey: publicPartOf(raw, 'X25519') });
syncCrypto.x25519 = async (own, other) => new Uint8Array(
  diffieHellman({ privateKey: privateKeyOf(own, 'X25519'), publicKey: publicKeyOf(other, 'X25519') }));
syncCrypto.hmacSha256 = async (key, data) => new Uint8Array(createHmac('sha256', key).update(data).digest());
syncCrypto.aesGcm = async (raw) => {
  const key = Buffer.from(raw);
  const name = `aes-${key.length * 8}-gcm`;
  return {
    seal: async (nonce, plaintext, aad) => {
      const cipher = createCipheriv(name, key, nonce).setAAD(aad);
      return new Uint8Array(Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]));
    },
    open: async (nonce, sealed, aad) => {
      const cipher = createDecipheriv(name, key, nonce).setAAD(aad).setAuthTag(sealed.subarray(-16));
      return new Uint8Array(Buffer.concat([cipher.update(sealed.subarray(0, -16)), cipher.final()]));
    },
  };
};
setCryptoPrimitives(syncCrypto);

/** Lets everything that waits for nothing but other code come to its end. */
export async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
}

export class Clock {
  /** What a clock that nobody can set says, sleep included. */
  up = 5 * DAY;
  /** The real time. */
  now = Date.UTC(2026, 11, 23, 9);
  timers = new Set();

  after(delayMs, run) {
    const timer = { at: this.up + delayMs, run };
    this.timers.add(timer);
    return () => this.timers.delete(timer);
  }

  wait(delayMs) {
    return new Promise((resolve) => this.after(delayMs, resolve));
  }

  async pass(ms) {
    const end = this.up + ms;
    await settle();
    for (;;) {
      const next = [...this.timers].filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
      const to = next === undefined ? end : Math.max(next.at, this.up);
      this.now += to - this.up;
      this.up = to;
      if (next === undefined) return;
      this.timers.delete(next);
      next.run();
      await settle();
    }
  }

  /** Time goes by for the clocks, and timers stand still. */
  sleep(ms) {
    this.now += ms;
    this.up += ms;
    for (const timer of this.timers) timer.at += ms;
  }
}

export function reply(status, body, headers = {}) {
  return {
    status,
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'x-request-id': REQUEST_ID, ...headers },
  };
}

export class CompanyServer {
  accountId = 'account-1';
  /** Off for a server that renews nothing, which also refuses parameters it does not know. */
  renews = true;
  /** What it says it is, and what else it says of itself. */
  mode = 'self-hosted';
  says = {};
  accessMs = 15 * MINUTE;
  sessionMs = 7 * DAY;
  isIdpDown = false;
  /** Answers in the server's place, or leaves it to the server with null. */
  answer = null;
  /** What an answer goes through after the server did what it was asked. It gets lost when this throws. */
  wayBack = null;
  seen = [];
  sessions = [];
  /** How often it had to turn a renewal away because there were too many. */
  tooMany = 0;
  #codes = new Map();
  #nonces = new Set();

  constructor(clock, instanceId = '550e8400-e29b-41d4-a716-446655440010', origin = 'https://yuyu.corp.example') {
    this.clock = clock;
    this.instanceId = instanceId;
    this.origin = origin;
  }

  config() {
    return {
      mode: 'self-hosted', instanceId: this.instanceId, origin: this.origin, minimumClientVersion: '0.1.20',
      oidcStartPath: '/api/auth/oidc/start', tokenPath: TOKEN, revokePath: '/api/oauth/revoke', mePath: ME,
    };
  }

  renewals() {
    return this.seen.filter(({ form }) => form.grant_type === 'refresh_token');
  }

  /**
   * What the browser does with the address the app opened. The result is where it goes afterwards, with a code or the
   * `error`, and from the servers in `named` by its own account.
   */
  browse(startUrl, { named = [this.origin], error = '' } = {}) {
    const { origin, pathname, searchParams } = new URL(startUrl);
    assert.equal(origin + pathname, `${this.origin}/api/auth/oidc/start`);
    const known = ['client_id', 'client_version', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state'];
    if (this.renews) known.push('bind_pk_sha256');
    for (const name of searchParams.keys()) assert.ok(known.includes(name), `The server refuses ${name}`);
    const back = new URLSearchParams();
    if (error !== '') {
      back.set('error', error);
    } else {
      const code = token('code+/=');
      this.#codes.set(code, {
        challenge: searchParams.get('code_challenge'), keyHash: searchParams.get('bind_pk_sha256'),
      });
      back.set('code', code);
    }
    for (const name of named) back.append('iss', name);
    back.set('state', searchParams.get('state'));
    return `${searchParams.get('redirect_uri')}?${back}`;
  }

  end(reason) {
    for (const session of this.sessions) session.over ??= reason;
  }

  /** Makes every access token out there one that the server does not know. */
  dropAccess() {
    for (const session of this.sessions) session.access.clear();
  }

  async request(path, method, headers, body) {
    const request = {
      at: this.clock.up, path, method, body, form: Object.fromEntries(new URLSearchParams(body)),
      headers: Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])),
    };
    this.seen.push(request);
    const response = this.answer?.(request) ?? this.#route(request);
    await this.wayBack?.(request);
    return response;
  }

  #route(request) {
    switch (`${request.method} ${request.path}`) {
      case 'GET /api/v1/instance':
        return reply(200, {
          schemaVersion: 1, instanceId: this.instanceId, mode: this.mode, name: 'Work',
          identityProviders: [{ type: 'oidc', issuer: 'https://sso.corp.example', start: '/api/auth/oidc/start' }],
          endpoints: { account: this.origin, token: TOKEN, revoke: '/api/oauth/revoke', me: ME },
          minimumClientVersion: '0.1.20', modules: ['account'], egress: 'internal',
          recovery: this.mode === 'hosted' ? 'members-only' : 'company-optional',
          ...(this.renews ? { session: { renewal: 'idp', accessTtlSeconds: this.accessMs / SECOND } } : {}),
          ...this.says,
        });
      case `POST ${TOKEN}`:
        return request.form.grant_type === 'refresh_token' ? this.#renew(request) : this.#exchange(request);
      case 'POST /api/oauth/revoke': {
        const given = request.form.token;
        const session = this.sessions.find(({ access, refresh }) => access.has(given) || refresh.has(given));
        if (session !== undefined) session.over ??= 'signed_out';
        return reply(200, {});
      }
    }
    const bearer = request.headers.authorization?.replace('Bearer ', '');
    const session = this.sessions.find(({ over, access }) =>
      over === null && (access.get(bearer) ?? 0) > this.clock.up);
    if (session === undefined) return reply(401, { error: 'invalid_token' });
    switch (`${request.method} ${request.path}`) {
      case `GET ${ME}`:
        return reply(200, {
          instanceId: this.instanceId, account: { id: session.accountId, instanceAdmin: false, name: 'Lin' },
        });
      case 'PATCH /api/v1/me/clients/current':
        assert.ok(this.renews, 'Only a server that renews sign-ins lists devices');
        session.device = JSON.parse(request.body);
        return reply(200, {});
    }
    return reply(404, { error: 'not_found' });
  }

  #grant(session, renewable) {
    const leftMs = session.endsAt - this.clock.up;
    const lifetimeMs = Math.min(this.accessMs, leftMs);
    const access = token('yca_');
    session.access.set(access, this.clock.up + lifetimeMs);
    const answer = { access_token: access, token_type: 'Bearer', expires_in: Math.floor(lifetimeMs / SECOND) };
    if (renewable) {
      answer.refresh_token = token('ycr_');
      answer.session_expires_in = Math.floor(leftMs / SECOND);
      session.refresh.set(answer.refresh_token, { usedAt: null, next: null });
    }
    return answer;
  }

  #exchange(request) {
    const known = ['grant_type', 'client_id', 'redirect_uri', 'code', 'code_verifier'];
    if (this.renews) known.push('bind_pk');
    for (const name of Object.keys(request.form)) assert.ok(known.includes(name), `The server refuses ${name}`);
    const code = this.#codes.get(request.form.code);
    if (code?.challenge !== sha256(request.form.code_verifier).toString('base64url')) {
      return reply(400, { error: 'invalid_grant', reason: 'expired' });
    }
    const key = code.keyHash === null ? null : Buffer.from(request.form.bind_pk ?? '', 'base64');
    if (key !== null) {
      const refused = sha256(key).toString('base64url') === code.keyHash
        ? this.#refuseProof(request, key) : this.#proofError('signature');
      if (refused !== null) return refused;
    }
    this.#codes.delete(request.form.code);
    const session = {
      accountId: this.accountId, key, over: null, endsAt: this.clock.up + this.sessionMs, device: null,
      access: new Map(), refresh: new Map(), renewedAt: [],
    };
    this.sessions.push(session);
    return reply(200, this.#grant(session, key !== null && !this.isIdpDown));
  }

  #renew(request) {
    const given = request.form.refresh_token;
    const session = this.sessions.find(({ refresh }) => refresh.has(given));
    if (session === undefined) return reply(400, { error: 'invalid_grant', reason: 'expired' });
    const held = session.refresh.get(given);
    if (held.usedAt !== null &&
      (this.clock.up - held.usedAt >= RETRY_WINDOW_MS || session.refresh.get(held.next)?.usedAt !== null)) {
      session.over ??= 'refresh_token_reused';
    }
    if (this.clock.up >= session.endsAt) session.over ??= 'expired';
    if (session.over !== null) return reply(400, { error: 'invalid_grant', reason: session.over });
    const refused = this.#refuseProof(request, session.key);
    if (refused !== null) return refused;
    session.renewedAt = session.renewedAt.filter((at) => at > this.clock.up - MINUTE);
    if (session.renewedAt.length === RENEWALS_A_MINUTE) {
      this.tooMany++;
      return reply(429, { error: 'rate_limited' }, { 'retry-after': '60' });
    }
    session.renewedAt.push(this.clock.up);
    if (this.isIdpDown) return reply(503, { error: 'idp_unavailable' }, { 'retry-after': '30' });
    // One whose answer got lost must not come back either.
    if (held.next !== null) session.refresh.get(held.next).usedAt = this.clock.up;
    const answer = this.#grant(session, true);
    held.usedAt ??= this.clock.up;
    held.next = answer.refresh_token;
    return reply(200, answer);
  }

  #proofError(reason) {
    return reply(400, {
      error: 'invalid_session_proof', reason,
      ...(reason === 'clock_skew' ? { serverTime: Math.floor(this.clock.now / SECOND) } : {}),
    });
  }

  #refuseProof(request, key) {
    const [payload, signature] = (request.headers['yuyu-session-proof'] ?? '.').split('.').map(decodeBase64);
    if (!verify(null, Buffer.concat([PROOF_DOMAIN, payload]), publicKeyOf(key), signature)) {
      return this.#proofError('signature');
    }
    const proof = decodeTeamCbor(payload, true).asMap();
    const isForThis = Buffer.from(proof.get(0).asBytes()).toString('hex') === this.instanceId.replaceAll('-', '') &&
      proof.get(1).asText() === request.method && proof.get(2).asText() === request.path &&
      sha256(request.body).equals(proof.get(3).asBytes());
    if (!isForThis) return this.#proofError('signature');
    if (Math.abs(proof.get(4).asUint() - this.clock.now / SECOND) > PROOF_SKEW_S) return this.#proofError('clock_skew');
    const nonce = Buffer.from(proof.get(5).asBytes(16)).toString('hex');
    if (this.#nonces.has(nonce)) return this.#proofError('replayed');
    this.#nonces.add(nonce);
    return null;
  }
}

/** The app on one device. What the device keeps outlives the app, which `start` begins anew. */
export class Phone {
  clockOffMs = 0;
  isOffline = false;
  /** What the store of secrets fails at: 'read', 'write' and 'remove'. */
  broken = new Set();
  files = new Map();
  secrets = new Map();
  /** Every state the pages were told of, and every line that went into the log. */
  states = [];
  logged = [];
  /** How many times the app has asked for time in the background and not given it back. */
  leases = 0;
  random = 0.5;
  /** Every company server it was used with. */
  servers = new Set();

  constructor(server) {
    this.server = server;
    this.clock = server.clock;
    this.start();
  }

  get state() {
    return this.session.state;
  }

  /** The app starts, after being killed if it ran: nothing it still waited for gets to it. */
  start() {
    if (this.process !== undefined) this.process.isAlive = false;
    this.process = { isAlive: true };
    const process = this.process;
    this.leases = 0;
    const now = () => Math.floor(this.clock.now + this.clockOffMs);
    this.renewal = new SessionRenewal({
      now,
      uptime: () => this.clock.up,
      random: () => this.random,
      after: (delayMs, run) => this.clock.after(delayMs, () => { if (process.isAlive) run(); }),
      keepRunning: () => {
        this.leases++;
        return () => { this.leases--; };
      },
      clientVersion: () => CLIENT.version,
      log: (line) => this.logged.push(line),
    });
    this.service = (server) => new AccountService({
      request: async (path, method, headers, body) => {
        // What the socket to a company server cannot send does not get there here either.
        buildPinnedHttpRequest(pinnedTarget(server.origin), method, path, headers, Buffer.from(body));
        if (this.isOffline) throw new Error('connect ECONNREFUSED');
        try {
          return await server.request(path, method, headers, body);
        } finally {
          if (!process.isAlive) await new Promise(() => {});
        }
      },
    }, now, server.config());
    this.session = new AccountSession(this.service(this.server), this.file(this.server), {
      randomToken: (bytes) => randomBytes(bytes).toString('base64url'),
      challenge: async (verifier) => sha256(verifier).toString('base64url'),
    }, (state) => this.states.push(state), now, this.renewal, (line) => this.logged.push(line),
    (delayMs, run) => { this.clock.after(delayMs, () => { if (process.isAlive) run(); }); });
    this.use(this.server);
  }

  use(server) {
    this.server = server;
    this.servers.add(server);
    this.session.reconfigure(this.service(server), this.file(server), this.vault(server));
  }

  file({ instanceId }) {
    return {
      read: () => this.files.get(instanceId) ?? null,
      write: (value) => { this.files.set(instanceId, value); },
    };
  }

  vault({ instanceId }) {
    const check = (what) => {
      if (this.broken.has(what)) throw new AccountError('storage');
    };
    return {
      scope: instanceId,
      read: (secret) => {
        check('read');
        return this.secrets.get(`${instanceId} ${secret}`) ?? null;
      },
      write: (secret, value) => {
        check('write');
        this.secrets.set(`${instanceId} ${secret}`, value);
      },
      remove: (secret) => {
        check('remove');
        this.secrets.delete(`${instanceId} ${secret}`);
      },
    };
  }

  /** Goes as far as the browser, and says where that then leads. */
  async openSignIn(answer) {
    this.opened = '';
    await this.session.signIn(CLIENT, async (url) => { this.opened = url; });
    return this.opened === '' ? '' : this.server.browse(this.opened, answer);
  }

  async signIn() {
    assert.equal(await this.session.completeSignIn(await this.openSignIn()), true);
    await settle();
  }

  async signInRefused(error) {
    await this.session.completeSignIn(await this.openSignIn({ error }));
  }

  toBackground() {
    this.session.setForeground(false);
  }

  /** As the app does each time it gets in front, the first time included. */
  async toFront() {
    this.session.setForeground(true);
    await this.session.check();
  }

  /** The access a request would go out with now, or null. `refused` is one that the server turned away. */
  access(refused = '') {
    return this.session.mainRelayCredential(refused);
  }

  /** A sign-in that goes on, with nothing to say to the user. */
  assertQuiet(states = [this.state]) {
    for (const { status, error, accessTrouble } of states) {
      assert.deepEqual({ status, error, accessTrouble }, { status: 'signedIn', error: '', accessTrouble: '' });
    }
  }

  /** Tokens, keys and signatures are in the store of secrets and nowhere else. */
  assertSecretsKept() {
    // A file is text in here, whose quotes are escaped once more.
    const plain = (value) => JSON.stringify(value).replaceAll('\\', '');
    const elsewhere = plain([this.states, this.logged, [...this.files]]);
    // Random text spells anything in time, so these are whole names, a token's start and the secrets themselves.
    assert.doesNotMatch(elsewhere, /(?<![\w-])ycr_|"seed":|Yuyu-Session-Proof/i);
    const servers = [...this.servers];
    const tokens = servers.flatMap(({ sessions }) => sessions.flatMap(({ refresh }) => [...refresh.keys()]));
    const proofs = servers.flatMap(({ seen }) => seen.flatMap(({ headers }) =>
      headers['yuyu-session-proof']?.split('.') ?? []));
    for (const secret of [...tokens, ...proofs, ...seeds]) {
      assert.ok(!elsewhere.includes(secret), 'A secret is outside the store of secrets');
    }
    // Access that cannot be renewed is all there is of a sign-in, so only its own file has that.
    const files = [...this.files.values()].filter((file) => JSON.parse(file).renews);
    assert.doesNotMatch(plain([this.states, this.logged, files]), /(?<![\w-])yca_/);
  }
}

/** Runs a check on a phone and a company server of its own, both at the same moment. */
export async function withPhone(run) {
  const clock = new Clock();
  const server = new CompanyServer(clock);
  const phone = new Phone(server);
  await run({ clock, server, phone });
  phone.assertSecretsKept();
  assert.equal(server.tooMany, 0);
  assert.ok(phone.leases === 0 || phone.leases === 1, `${phone.leases} requests for background time are open`);
}
