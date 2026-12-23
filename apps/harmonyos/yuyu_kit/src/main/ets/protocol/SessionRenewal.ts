// Keeps a sign-in to a company server going: renews it before its access runs out, one request at a
// time for the whole app. A server that cannot be reached, or cannot tell for now, never costs a
// sign-in; only its own word that the sign-in is over does.

import { decodeBase64Url, encodeBase64Url } from '../crypto/BaseEncoding';
import type { Ed25519KeyPair } from '../crypto/Primitives';
import { AccountError, isRenewedForNothing, readCompanyTokens, readServiceFailure } from './AccountClient';
import type { AccountResponse, AccountService, AccountTokens, ServiceFailure } from './AccountClient';

const LEAD_MS = 3 * 60 * 1000;
/** Spreads the renewals of an office that signed in at the same time. */
const SPREAD_MS = 30 * 1000;
const BACKOFF_MS: number[] = [30 * 1000, 60 * 1000, 120 * 1000, 300 * 1000];
const SLOWEST_MS = 300 * 1000;
/**
 * A refresh token whose answer got lost can be sent again for 30 seconds after the server took it. Later the server
 * ends the sign-in, since only a copy would come that late.
 */
const RESEND_WINDOW_MS = 28 * 1000;
/** Pauses before the tries that still fit the window, after one at once. */
const RESEND_PAUSES_MS: number[] = [5 * 1000, 10 * 1000];
const MAX_BUSY_TRIES = 5;
const MIN_PAUSE_MS = 1000;
const SEED_BYTES = 32;

/** A server's two secrets: the sign-in it renews, and the key of one that is still in the browser. */
export type SessionSecret = 'session' | 'signIn';

/** Where the device keeps the secrets of its sign-in to one company server, apart from all others'. */
export interface SessionVault {
  /** The same for every vault of one server's data. */
  readonly scope: string;
  /** Null when nothing is kept. Throws when the store cannot tell, which is something else. */
  read(secret: SessionSecret): string | null;
  /** Replaces the secret as a whole. Throws when it was not stored. */
  write(secret: SessionSecret, value: string): void;
  /** Throws when the secret may still be there. */
  remove(secret: SessionSecret): void;
}

/** What the platform gives the renewals. */
export interface RenewalPlatform {
  /** Unix milliseconds by the clock that the user can set. */
  now: () => number;
  /** Milliseconds by a clock that nobody can set and that goes on while the device sleeps. */
  uptime: () => number;
  random: () => number;
  /** Runs something later, unless the result is called first. */
  after: (delayMs: number, run: () => void) => () => void;
  /** Lets the app finish in the background, for as long as the system allows, until the result is called. */
  keepRunning: () => () => void;
  clientVersion: () => string;
  /** Takes no secret: only what the server called a problem, and the request's number. */
  log: (line: string) => void;
}

export interface RenewalListener {
  /** What the sign-in can do for now may have changed. */
  changed: (scope: string) => void;
  /** The server renews this sign-in no more. The access it gave still counts, for this long. */
  renewsNoMore: (scope: string, accessToken: string, leftMs: number) => void;
  /** The server ended the sign-in. Nothing of it is left on this device. */
  ended: (scope: string, code: string) => void;
}

export interface RenewalView {
  /** Why there is no access for now, or ''. While the access still lasts, nobody has to know. */
  trouble: string;
  /** When the server asks for the browser again whatever happens, in unix milliseconds; 0 if it did not say. */
  endsAt: number;
}

/** One sign-in as it is stored. The key and the token it signs for are never written apart. */
interface SessionRecord {
  instanceId: string;
  origin: string;
  accountId: string;
  refreshToken: string;
  seed: string;
  endsAt: number;
}

interface KeyRecord {
  seed: string;
  publicKey: string;
}

class HeldSession {
  service: AccountService;
  vault: SessionVault;
  readonly record: SessionRecord;
  readonly seed: Uint8Array;
  access: string = '';
  /** By the clock that counts sleep, like every time here. */
  accessUntil: number = 0;
  leadMs: number = 0;
  /** Set once the app let go of it. Nothing the server still answers may be used after that. */
  released: boolean = false;
  /** The renewal in use is only in memory, because the store refused it. */
  unsaved: boolean = false;
  flight: Promise<void> | null = null;
  stopTimer: (() => void) | null = null;
  stopRunning: (() => void) | null = null;
  trouble: string = '';
  failures: number = 0;
  /** How often the refresh token has been sent without a usable answer, and since when. */
  unanswered: number = 0;
  unansweredSince: number = 0;
  /** The next try is a resend, which cannot wait until the app is back in front. */
  resending: boolean = false;
  /** The server asked for no request before this. */
  notBefore: number = 0;
  /** The next try, unless something asks for one sooner. */
  retryAt: number = 0;

  constructor(service: AccountService, vault: SessionVault, record: SessionRecord, seed: Uint8Array) {
    this.service = service;
    this.vault = vault;
    this.record = record;
    this.seed = seed;
  }
}

/**
 * - `renewed`: `tokens` go on with the sign-in
 * - `ended`: it is over for good, for the reason in `code`
 * - `lost`: nothing usable came back, so the server may or may not have taken the token
 * - `trouble`: the server or the app cannot go on for now, for the reason in `code`
 * - `busy`: another renewal of it is under way, such as one whose connection broke
 * - `limited`: too many requests
 * - `off`: the server renews no more
 */
type RenewalAnswerKind = 'renewed' | 'ended' | 'lost' | 'trouble' | 'busy' | 'limited' | 'off';

interface RenewalAnswer {
  kind: RenewalAnswerKind;
  code: string;
  pauseMs: number;
  tokens: AccountTokens | null;
}

function answered(kind: RenewalAnswerKind, code: string = '', pauseMs: number = 0,
  tokens: AccountTokens | null = null): RenewalAnswer {
  return { kind: kind, code: code, pauseMs: pauseMs, tokens: tokens };
}

function header(response: AccountResponse, name: string): string {
  return response.headers !== undefined ? response.headers[name] ?? '' : '';
}

function retryAfterMs(response: AccountResponse, fallbackMs: number): number {
  const seconds = Number(header(response, 'retry-after'));
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return fallbackMs;
  }
  return Math.min(Math.max(seconds * 1000, MIN_PAUSE_MS), SLOWEST_MS);
}

function endedBy(reason: string): string {
  switch (reason) {
    case 'refresh_token_reused':
    case 'authorization_code_reused':
      return 'signed_out_for_safety';
    case 'signed_out_from_account_page':
      return 'signed_out_elsewhere';
    case 'signed_out_by_admin':
      return 'signed_out_by_admin';
    case 'account_disabled':
      return 'account_disabled';
    default:
      return 'expired';
  }
}

function readRenewalAnswer(response: AccountResponse, failure: ServiceFailure | null, now: number): RenewalAnswer {
  if (response.status >= 200 && response.status < 300) {
    if (isRenewedForNothing(response.body)) {
      return answered('ended', 'expired');
    }
    const tokens = readCompanyTokens(response.body, now);
    return tokens !== null ? answered('renewed', '', 0, tokens) : answered('lost', 'service');
  }
  if (response.status === 429) {
    return answered('limited', '', retryAfterMs(response, 60 * 1000));
  }
  if (response.status === 426) {
    return answered('trouble', 'client_upgrade_required', SLOWEST_MS);
  }
  if (failure === null) {
    // Without a word of the server's own it came from something in between, such as a proxy.
    return answered('lost', 'service');
  }
  const reason = typeof failure.reason === 'string' ? failure.reason : '';
  if (response.status >= 500) {
    return answered('trouble', failure.error === 'idp_unavailable' ? 'sign_in_unconfirmed' : 'service',
      retryAfterMs(response, 0));
  }
  switch (failure.error) {
    case 'refresh_in_progress':
      return answered('busy', '', retryAfterMs(response, 2000));
    case 'unsupported_grant_type':
      return answered('off');
    case 'group_not_allowed':
      return answered('ended', 'no_access');
    case 'account_disabled':
      return answered('ended', 'account_disabled');
    case 'forbidden':
      // The server says this to every request that does not reach it as set up, such as by a proxy it does not know.
      return answered('trouble', 'service');
    case 'invalid_session_proof':
      // Signed again already. Only a wrong key means that this is not the sign-in's own.
      return reason === 'clock_skew' || reason === 'replayed' ? answered('trouble', 'service') : answered('ended', 'expired');
    case 'invalid_grant':
      return answered('ended', endedBy(reason));
    default:
      return answered('ended', 'expired');
  }
}

/** Only what names a problem and the request: an answer can hold anything, a token too, and this goes into the log. */
function forLog(response: AccountResponse, failure: ServiceFailure | null): string {
  const name = (value: string | undefined): string =>
    typeof value === 'string' && /^[a-z_]{1,64}$/.test(value) ? value : '?';
  const reason = failure === null || failure.reason === undefined ? '' : ` (${name(failure.reason)})`;
  const id = header(response, 'x-request-id');
  return `${response.status} ${name(failure?.error)}${reason}, request ${/^[0-9a-f-]{1,64}$/i.test(id) ? id : '?'}`;
}

function parseSeed(text: string): Uint8Array | null {
  const seed = typeof text === 'string' ? decodeBase64Url(text) : null;
  return seed !== null && seed.length === SEED_BYTES ? seed : null;
}

/** Null for a damaged record: nothing in it can go on with the sign-in. */
function parseSession(raw: string): SessionRecord | null {
  try {
    const value = JSON.parse(raw) as SessionRecord | null;
    return value !== null && typeof value === 'object' &&
      typeof value.instanceId === 'string' && typeof value.origin === 'string' &&
      typeof value.accountId === 'string' && typeof value.refreshToken === 'string' && value.refreshToken.length > 0 &&
      parseSeed(value.seed) !== null && Number.isSafeInteger(value.endsAt) ? value : null;
  } catch {
    return null;
  }
}

/** Whether a sign-in is from this very server. No other one may ever get its token. */
function isFrom(service: AccountService, record: SessionRecord): boolean {
  const server = service.instanceConfig();
  return record.instanceId === server.instanceId && record.origin === server.origin;
}

export class SessionRenewal {
  listener: RenewalListener | null = null;
  private readonly platform: RenewalPlatform;
  private readonly sessions: Map<string, HeldSession> = new Map();
  /** The server in use. The sign-in to another one waits until the app is back there. */
  private scope: string = '';
  private awake: boolean = true;
  private lastRequest: Promise<void> = Promise.resolve();

  constructor(platform: RenewalPlatform) {
    this.platform = platform;
  }

  /** Keeps the key of a sign-in that goes to the browser. False when it cannot be kept safely here. */
  keepKey(vault: SessionVault, key: Ed25519KeyPair): boolean {
    const record: KeyRecord = { seed: encodeBase64Url(key.seed), publicKey: encodeBase64Url(key.publicKey) };
    try {
      vault.write('signIn', JSON.stringify(record));
      return true;
    } catch {
      return false;
    }
  }

  /** The key of the sign-in that comes back from the browser, or null when it is gone. Throws like the store. */
  takeKey(vault: SessionVault): Ed25519KeyPair | null {
    const raw = vault.read('signIn');
    try {
      vault.remove('signIn');
    } catch {
      // The next sign-in replaces it, and signing out deletes it.
    }
    let record: KeyRecord | null = null;
    try {
      record = raw === null ? null : JSON.parse(raw) as KeyRecord | null;
    } catch {
      return null;
    }
    const seed = record !== null && typeof record === 'object' ? parseSeed(record.seed) : null;
    const publicKey = record !== null && typeof record === 'object' ? parseSeed(record.publicKey) : null;
    return seed !== null && publicKey !== null ? { seed: seed, publicKey: publicKey } : null;
  }

  /** Takes on a new sign-in, stored before anything uses it, in place of the one before. */
  begin(service: AccountService, vault: SessionVault, accountId: string, seed: Uint8Array, tokens: AccountTokens,
    sentAt: number): void {
    this.release(vault);
    const record: SessionRecord = {
      instanceId: service.instanceConfig().instanceId,
      origin: service.instanceConfig().origin,
      accountId: accountId,
      refreshToken: tokens.refreshToken,
      seed: encodeBase64Url(seed),
      endsAt: this.endsAt(tokens),
    };
    const held = new HeldSession(service, vault, record, seed);
    this.sessions.set(vault.scope, held);
    this.scope = vault.scope;
    this.save(held);
    this.use(held, tokens, sentAt);
  }

  /**
   * Takes on the sign-in kept for the server now in use, or goes on with the one already held. False when there is
   * none for this server and account. Throws when the store cannot tell.
   */
  restore(service: AccountService, vault: SessionVault, accountId: string): boolean {
    this.scope = vault.scope;
    const known = this.sessions.get(vault.scope);
    if (known !== undefined && isFrom(service, known.record) && known.record.accountId === accountId) {
      known.service = service;
      known.vault = vault;
      this.wake();
      return true;
    }
    this.release(vault);
    const raw = vault.read('session');
    const record = raw === null ? null : parseSession(raw);
    if (record === null || !isFrom(service, record) || record.accountId !== accountId) {
      return false;
    }
    this.sessions.set(vault.scope, new HeldSession(service, vault, record, parseSeed(record.seed) as Uint8Array));
    return true;
  }

  /** The app goes to another server's data. A sign-in it has not let go of waits there. */
  leave(): void {
    this.scope = '';
    this.stopWaiting();
  }

  /** The refresh token of a server's sign-in, with which the caller can end it there, or ''. */
  tokenOf(service: AccountService, vault: SessionVault): string {
    let record: SessionRecord | null = this.sessions.get(vault.scope)?.record ?? null;
    if (record === null) {
      try {
        const raw = vault.read('session');
        record = raw === null ? null : parseSession(raw);
      } catch {
        return '';
      }
    }
    return record !== null && isFrom(service, record) ? record.refreshToken : '';
  }

  /** Lets go of a server's sign-in, which gives no access from now on. */
  release(vault: SessionVault): void {
    const held = this.sessions.get(vault.scope);
    if (held !== undefined) {
      held.access = '';
      this.letGo(held);
    }
  }

  /** Deletes a server's secrets. Throws when one may still be there. */
  erase(vault: SessionVault): void {
    let left = false;
    const secrets: SessionSecret[] = ['signIn', 'session'];
    for (let i = 0; i < secrets.length; i++) {
      try {
        vault.remove(secrets[i]);
      } catch {
        left = true;
      }
    }
    if (left) {
      throw new AccountError('storage');
    }
  }

  /** By the clock of all times here, for `begin`. */
  uptime(): number {
    return this.platform.uptime();
  }

  view(scope: string): RenewalView | null {
    const held = this.sessions.get(scope);
    if (held === undefined) {
      return null;
    }
    // An app that is too old gets nothing from the server, whatever access it still holds.
    const shows = held.trouble === 'client_upgrade_required' || this.accessLeft(held) <= 0;
    return { trouble: shows ? held.trouble : '', endsAt: held.record.endsAt };
  }

  /** Access that counts now. `refused` is one the server turned away, for which the sign-in renews once. */
  async accessToken(scope: string, refused: string = ''): Promise<string> {
    const held = this.sessions.get(scope);
    if (held === undefined) {
      throw new AccountError('cancelled');
    }
    const isRefused = refused.length > 0 && refused === held.access;
    if (isRefused) {
      held.access = '';
    }
    if (this.accessLeft(held) <= 0) {
      await this.renew(held, isRefused);
    }
    if (this.accessLeft(held) > 0) {
      return held.access;
    }
    throw new AccountError(held.released ? 'cancelled' : held.trouble.length > 0 ? held.trouble : 'network');
  }

  /**
   * The app is in front or the user asks for another try. Timers may be late by now, so this looks at the clock and
   * renews what is due. Resolves once that is over, whatever came of it.
   */
  async resume(): Promise<void> {
    const held = this.sessions.get(this.scope);
    if (held === undefined) {
      return;
    }
    if (held.unsaved) {
      this.save(held);
    }
    const left = this.accessLeft(held);
    if (held.trouble.length > 0 || held.unanswered > 0 || left <= held.leadMs) {
      await this.renew(held, true);
    } else if (held.flight === null) {
      this.schedule(held, left - held.leadMs);
    }
  }

  /** What was in the way may be gone, such as a missing network. */
  wake(): void {
    if (this.awake) {
      void this.resume();
    }
  }

  /** While the app is away, nothing new starts by itself. A renewal under way still ends and is stored. */
  setForeground(isForeground: boolean): void {
    this.awake = isForeground;
    if (isForeground) {
      void this.resume();
    } else {
      this.stopWaiting();
    }
  }

  private stopWaiting(): void {
    this.sessions.forEach((held: HeldSession): void => {
      if (!held.resending) {
        this.stopTimer(held);
      }
    });
  }

  private accessLeft(held: HeldSession): number {
    return held.access.length > 0 ? held.accessUntil - this.platform.uptime() : 0;
  }

  private endsAt(tokens: AccountTokens): number {
    const lasts = tokens.sessionEndsInMs ?? 0;
    return lasts > 0 ? Math.floor(this.platform.now() + lasts) : 0;
  }

  /**
   * Renews, or joins the renewal under way, and resolves when that is over, whatever came of it. `now` also tries
   * while the next try is still to come, but never before the server allows one.
   */
  private renew(held: HeldSession, now: boolean): Promise<void> {
    if (held.flight !== null) {
      return held.flight;
    }
    if (held.released) {
      return Promise.resolve();
    }
    const waitMs = Math.max(held.notBefore, now ? 0 : held.retryAt) - this.platform.uptime();
    if (waitMs > 0) {
      // A timer can fire a moment early, and that must not have been the last one.
      if (held.stopTimer === null) {
        this.schedule(held, waitMs);
      }
      return Promise.resolve();
    }
    this.stopTimer(held);
    held.resending = false;
    if (held.stopRunning === null) {
      held.stopRunning = this.platform.keepRunning();
    }
    // Shared before it starts, since whoever hears of its outcome can ask for access again.
    const flight = Promise.resolve().then((): Promise<void> => this.run(held)).catch((): void => {
      this.wait(held, 'service', 0);
    }).then((): void => {
      held.flight = null;
      this.finishRunning(held);
    });
    held.flight = flight;
    return flight;
  }

  /** The app needs no more time in the background, unless an answer may still be got. */
  private finishRunning(held: HeldSession): void {
    if (held.flight === null && !held.resending) {
      held.stopRunning?.();
      held.stopRunning = null;
    }
  }

  private async run(held: HeldSession): Promise<void> {
    let busyTries = 0;
    while (true) {
      const sentAt = this.platform.uptime();
      if (held.unanswered > 0 && sentAt - held.unansweredSince > RESEND_WINDOW_MS) {
        held.unanswered = 0;
      }
      const answer = await this.inTurn((): Promise<RenewalAnswer> => this.ask(held));
      if (held.released) {
        if (answer.tokens !== null) {
          this.giveBack(held.service, answer.tokens.refreshToken);
        }
        return;
      }
      if (answer.kind !== 'lost') {
        held.unanswered = 0;
      }
      switch (answer.kind) {
        case 'renewed':
          this.take(held, answer.tokens as AccountTokens, sentAt);
          return;
        case 'lost':
          if (held.unanswered === 0) {
            held.unansweredSince = sentAt;
          }
          held.unanswered++;
          if (held.unanswered === 1) {
            continue;
          }
          this.resendLater(held, answer.code);
          return;
        case 'busy':
          busyTries++;
          if (busyTries >= MAX_BUSY_TRIES) {
            this.retryIn(held, BACKOFF_MS[0]);
            return;
          }
          await this.pauseFor(answer.pauseMs);
          if (held.released) {
            return;
          }
          continue;
        case 'limited':
          held.notBefore = this.platform.uptime() + answer.pauseMs;
          this.retryIn(held, answer.pauseMs);
          return;
        case 'trouble':
          this.wait(held, answer.code, answer.pauseMs);
          return;
        case 'off':
          this.drop(held);
          this.handOver(held);
          return;
        case 'ended':
          this.drop(held);
          held.access = '';
          this.listener?.ended(held.vault.scope, answer.code);
          return;
      }
    }
  }

  private async ask(held: HeldSession): Promise<RenewalAnswer> {
    if (held.released) {
      return answered('lost');
    }
    let response: AccountResponse;
    try {
      response = await held.service.renew(held.record.refreshToken, held.seed, this.platform.clientVersion());
    } catch (error) {
      if (!(error instanceof AccountError)) {
        return answered('trouble', 'service'); // Nothing was sent.
      }
      // Anything but the network stopped the request on this device, such as a certificate that changed.
      return error.code === 'network' ? answered('lost', 'network') : answered('trouble', error.code, SLOWEST_MS);
    }
    const failure = response.status >= 400 ? readServiceFailure(response) : null;
    if (response.status >= 400) {
      this.platform.log(`Company sign-in renewal: ${forLog(response, failure)}`);
    }
    return readRenewalAnswer(response, failure, this.platform.now());
  }

  private take(held: HeldSession, tokens: AccountTokens, sentAt: number): void {
    if (tokens.refreshToken.length === 0) {
      this.drop(held);
      this.use(held, tokens, sentAt);
      this.handOver(held);
      return;
    }
    held.record.refreshToken = tokens.refreshToken;
    const endsAt = this.endsAt(tokens);
    // The time a request takes would move it a little with every renewal.
    if (endsAt > 0 && Math.abs(endsAt - held.record.endsAt) > 60 * 1000) {
      held.record.endsAt = endsAt;
    }
    this.save(held);
    this.use(held, tokens, sentAt);
    this.listener?.changed(held.vault.scope);
  }

  /**
   * Stores the sign-in before anything uses it. When that fails, the old record goes too: the server has taken its
   * token, and would treat it as stolen if the next start sent it again.
   */
  private save(held: HeldSession): void {
    try {
      held.vault.write('session', JSON.stringify(held.record));
      held.unsaved = false;
    } catch {
      held.unsaved = true;
      try {
        held.vault.remove('session');
      } catch {
        // The next renewal, or the next time the app is in front, tries again.
      }
    }
  }

  /** The access counts from when it was asked for, since the server's count began before its answer got here. */
  private use(held: HeldSession, tokens: AccountTokens, sentAt: number): void {
    const lifetimeMs = tokens.lifetimeMs ?? 0;
    held.access = tokens.accessToken;
    held.accessUntil = sentAt + lifetimeMs;
    held.leadMs = Math.min(lifetimeMs / 3, LEAD_MS) + this.platform.random() * Math.min(lifetimeMs / 6, SPREAD_MS);
    held.trouble = '';
    held.failures = 0;
    held.retryAt = 0;
    const left = this.accessLeft(held);
    if (held.record.endsAt > 0 && held.record.endsAt - this.platform.now() <= left + MIN_PAUSE_MS) {
      // It lasts as long as the sign-in, so a renewal could add nothing. The server says so once it is over.
      held.leadMs = 0;
    }
    this.schedule(held, Math.max(left - held.leadMs, MIN_PAUSE_MS));
  }

  private resendLater(held: HeldSession, code: string): void {
    const pauseMs: number | undefined = RESEND_PAUSES_MS[held.unanswered - 2];
    if (pauseMs === undefined || this.platform.uptime() + pauseMs - held.unansweredSince > RESEND_WINDOW_MS) {
      this.wait(held, code, 0);
      return;
    }
    held.trouble = code;
    held.resending = true;
    this.retryIn(held, pauseMs);
    this.listener?.changed(held.vault.scope);
  }

  /** Waits longer after each failure in a row, and says why there may be no access until then. */
  private wait(held: HeldSession, code: string, atLeastMs: number): void {
    if (held.released) {
      return;
    }
    const step = BACKOFF_MS[Math.min(held.failures, BACKOFF_MS.length - 1)];
    held.failures++;
    held.trouble = code;
    this.retryIn(held, Math.max(step, atLeastMs) * (1 + this.platform.random() * 0.2));
    this.listener?.changed(held.vault.scope);
  }

  private retryIn(held: HeldSession, delayMs: number): void {
    held.retryAt = this.platform.uptime() + delayMs;
    this.schedule(held, delayMs);
  }

  private schedule(held: HeldSession, delayMs: number): void {
    this.stopTimer(held);
    const isWaited = held.resending || (this.awake && held.vault.scope === this.scope);
    if (held.released || !isWaited) {
      return;
    }
    // Trouble that nobody has seen yet shows as soon as the access runs out.
    const left = this.accessLeft(held);
    const isHidden = held.trouble.length > 0 && left > 0;
    held.stopTimer = this.platform.after(isHidden ? Math.min(delayMs, left) : delayMs, (): void => {
      held.stopTimer = null;
      if (isHidden && this.accessLeft(held) <= 0) {
        this.listener?.changed(held.vault.scope);
      }
      void this.renew(held, false);
    });
  }

  private stopTimer(held: HeldSession): void {
    held.stopTimer?.();
    held.stopTimer = null;
  }

  private pauseFor(delayMs: number): Promise<void> {
    return new Promise<void>((resolve): void => {
      this.platform.after(delayMs, resolve);
    });
  }

  private letGo(held: HeldSession): void {
    held.released = true;
    held.resending = false;
    this.stopTimer(held);
    this.finishRunning(held);
    this.sessions.delete(held.vault.scope);
  }

  /** Forgets a sign-in the server is done with. */
  private drop(held: HeldSession): void {
    this.letGo(held);
    try {
      held.vault.remove('session');
    } catch {
      // It opens nothing any more. The next start without a sign-in deletes it.
    }
  }

  private handOver(held: HeldSession): void {
    const left = this.accessLeft(held);
    if (left > 0) {
      this.listener?.renewsNoMore(held.vault.scope, held.access, left);
    } else {
      this.listener?.ended(held.vault.scope, 'expired');
    }
  }

  private giveBack(service: AccountService, refreshToken: string): void {
    if (refreshToken.length > 0) {
      service.revoke(refreshToken).catch((): void => {
        // The server ends it once nobody renews it.
      });
    }
  }

  private inTurn(request: () => Promise<RenewalAnswer>): Promise<RenewalAnswer> {
    const answer = this.lastRequest.then(request);
    this.lastRequest = answer.then((): void => {}, (): void => {});
    return answer;
  }
}
