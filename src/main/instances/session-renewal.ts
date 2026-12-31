// Keeps sign-ins to company servers going: renews each before its access runs out, one request at a
// time for the whole app. A server that cannot be reached, or cannot tell for now, never costs a
// sign-in; only its own word that the sign-in is over does.

import { DESKTOP_CLIENT_ID } from '@shared/yuyu/brand'
import {
  parseClientVersion,
  type CertificateSummary,
  type InstanceSignInFailure,
  type SavedInstanceRecord,
} from '@shared/instances'
import type { Logger } from '../log'
import { SESSION_PROOF_HEADER, signSessionProof } from './session-proof'
import type { SessionStore, StoredSession } from './session-store'
import { InstanceCertificateChangedError, type InstanceFetch } from './tls'

export const TOKEN_TIMEOUT_MS = 15_000
/** Access is never taken to last longer, whatever the server says. */
export const MAX_ACCESS_SECONDS = 15 * 60

const LEAD_MS = 3 * 60_000
/** Spreads the renewals of an office that signed in at the same time. */
const SPREAD_MS = 30_000
const BACKOFF_MS = [30_000, 60_000, 120_000, 300_000]
const SLOWEST_MS = 300_000
/**
 * A token whose answer got lost can be sent again for 30 seconds after the server took it. Later the
 * server ends the sign-in, since only a copy would come that late.
 */
const RESEND_WINDOW_MS = 28_000
/** Pauses before the tries that still fit the window, after one at once. */
const RESEND_PAUSES_MS = [5_000, 10_000]
const MAX_BUSY_TRIES = 5
const MIN_PAUSE_MS = 1_000

/** Why a sign-in that is still held gives no access for now. */
export interface RenewalTrouble {
  failure: Extract<
    InstanceSignInFailure,
    'network' | 'service' | 'sign-in-unconfirmed' | 'upgrade-required' | 'certificate-changed'
  >
  /** Shown at once, since the server serves nothing to this app until it is solved. */
  blocks?: boolean
  minimumClientVersion?: string | null
  changedCertificate?: CertificateSummary
}

export type SessionEnd = Extract<
  InstanceSignInFailure,
  | 'no-access'
  | 'disabled'
  | 'signed-out-for-safety'
  | 'signed-out-elsewhere'
  | 'signed-out-by-admin'
>

/** What the server said to a renewal. */
export type RenewalAnswer =
  | {
      kind: 'renewed'
      accessToken: string
      refreshToken: string | null
      lifetimeMs: number
      endsInMs: number | null
    }
  /** Over for good; null is the plain "sign in again". */
  | { kind: 'ended'; failure: SessionEnd | null }
  /** Nothing usable came back, so the server may or may not have taken the token. */
  | { kind: 'lost'; failure: 'network' | 'service' }
  | { kind: 'trouble'; trouble: RenewalTrouble; pauseMs: number }
  /** Another renewal of this sign-in is under way, as one whose connection broke. */
  | { kind: 'busy'; pauseMs: number }
  | { kind: 'limited'; pauseMs: number }
  /** The server renews no more. The access it gave still counts. */
  | { kind: 'off' }

export interface TokenAnswer {
  status: number
  headers: Headers
  body: Record<string, unknown> | null
}

const END_REASONS = new Map<string, SessionEnd>([
  ['refresh_token_reused', 'signed-out-for-safety'],
  ['authorization_code_reused', 'signed-out-for-safety'],
  ['signed_out_from_account_page', 'signed-out-elsewhere'],
  ['signed_out_by_admin', 'signed-out-by-admin'],
])

/** The words a server gives a reason with. */
const WITH_REASON = new Set(['invalid_grant', 'invalid_session_proof', 'account_disabled'])

export function errorOf(body: Record<string, unknown> | null): string {
  return typeof body?.error === 'string' ? body.error : ''
}

function retryAfterMs(headers: Headers, fallbackMs: number): number {
  const seconds = Number(headers.get('retry-after') ?? '')
  if (!Number.isFinite(seconds) || seconds <= 0) return fallbackMs
  return Math.min(Math.max(seconds * 1000, MIN_PAUSE_MS), SLOWEST_MS)
}

function positive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

export function readRenewalAnswer({ status, headers, body }: TokenAnswer): RenewalAnswer {
  const error = errorOf(body)
  if (status >= 200 && status < 300) {
    // In a sign-in's last second the server still renews it, for no time at all.
    if (body?.session_expires_in === 0) return { kind: 'ended', failure: null }
    const accessToken = typeof body?.access_token === 'string' ? body.access_token : ''
    const seconds = positive(body?.expires_in)
    if (!accessToken || seconds === null) return { kind: 'lost', failure: 'service' }
    const ends = positive(body?.session_expires_in)
    return {
      kind: 'renewed',
      accessToken,
      refreshToken:
        typeof body?.refresh_token === 'string' && body.refresh_token ? body.refresh_token : null,
      lifetimeMs: Math.min(seconds, MAX_ACCESS_SECONDS) * 1000,
      endsInMs: ends === null ? null : ends * 1000,
    }
  }
  if (status === 429) return { kind: 'limited', pauseMs: retryAfterMs(headers, 60_000) }
  if (status === 426) {
    const minimum = body?.minimumClientVersion
    const version = typeof minimum === 'string' ? parseClientVersion(minimum, true) : null
    return {
      kind: 'trouble',
      trouble: {
        failure: 'upgrade-required',
        blocks: true,
        // A page shows it as the version to get, so only a version will do.
        minimumClientVersion: version?.join('.') ?? null,
      },
      pauseMs: SLOWEST_MS,
    }
  }
  // Without a word of the server's own it came from something in between, as a proxy or a gateway.
  if (!error) return { kind: 'lost', failure: 'service' }
  if (status >= 500) {
    return {
      kind: 'trouble',
      trouble: { failure: error === 'idp_unavailable' ? 'sign-in-unconfirmed' : 'service' },
      pauseMs: retryAfterMs(headers, 0),
    }
  }
  switch (`${status} ${error}`) {
    case '409 refresh_in_progress':
      return { kind: 'busy', pauseMs: retryAfterMs(headers, 2_000) }
    case '400 unsupported_grant_type':
      return { kind: 'off' }
    case '403 group_not_allowed':
      return { kind: 'ended', failure: 'no-access' }
    case '403 account_disabled':
      return { kind: 'ended', failure: 'disabled' }
    case '400 invalid_grant': {
      const reason = typeof body?.reason === 'string' ? body.reason : ''
      return { kind: 'ended', failure: END_REASONS.get(reason) ?? null }
    }
    case '400 invalid_session_proof':
      // The key is not this sign-in's. Refused for anything else, it was signed again already.
      if (body?.reason === 'signature') return { kind: 'ended', failure: null }
  }
  // The server has the words above for a sign-in that is over. Any other can be from a proxy of the
  // company's, and one that is not set up as it has to be gives it to every request.
  return { kind: 'trouble', trouble: { failure: 'service' }, pauseMs: retryAfterMs(headers, 0) }
}

/** Only what names a problem: a response can hold anything, and this goes into the log. */
function forLog(answer: TokenAnswer): string {
  const word = (value: unknown): string =>
    typeof value === 'string' && /^[\w.-]{1,64}$/.test(value) ? value : '?'
  const error = errorOf(answer.body)
  const reason = WITH_REASON.has(error) ? ` (${word(answer.body?.reason)})` : ''
  return `${answer.status} ${word(error)}${reason}, request ${word(answer.headers.get('x-request-id'))}`
}

interface HeldSession extends StoredSession {
  readonly instanceId: string
  readonly storageKey: string
  /** Set once the app let go of it. Nothing the server still answers may be used after that. */
  over: 'ended' | 'replaced' | null
  /** Whether it has had access since the app started, so that a page is open on it. */
  used: boolean
  leadMs: number
  flight: Promise<void> | null
  timer: ReturnType<typeof setTimeout> | null
  trouble: RenewalTrouble | null
  failures: number
  /** Since when the current refresh token has been sent without a usable answer, and how often. */
  unanswered: { since: number; times: number } | null
  /** By the monotonic clock: the server asked for no request before this. */
  notBefore: number
  /** By the monotonic clock: the next try, unless something asks for one sooner. */
  retryAt: number
}

export interface SessionRenewalOptions {
  clientVersion: string
  store: SessionStore
  log: Logger
  now: () => number
  /** A clock the user cannot set, and that may stand still while the computer sleeps. */
  monotonic: () => number
  random?: () => number
  /** The server as saved now, or null while this app may not contact it. */
  instance: (instanceId: string) => SavedInstanceRecord | null
  refreshPolicy: (instanceId: string) => Promise<void> | undefined
  fetch: (instance: SavedInstanceRecord, timeoutMs: number) => InstanceFetch
  /** Gives a refresh token back to its server, which ends the sign-in there. */
  revoke: (instance: SavedInstanceRecord, refreshToken: string) => Promise<void>
  /** How long the access in memory still lasts, by whichever clock says less; 0 without any. */
  accessLeftMs: (instanceId: string) => number
  renewed: (instanceId: string, accessToken: string, lifetimeMs: number) => void
  /** The server ended the sign-in, and nothing of it is left on this computer. */
  ended: (instanceId: string, failure: SessionEnd | null) => void
  /** The state of a sign-in may have changed, or the server renews it no more. */
  changed: (instanceId: string) => void
}

export class SessionRenewal {
  private readonly sessions = new Map<string, HeldSession>()
  /** How far each server's clock is ahead of this one. Used for signing and nothing else. */
  private readonly clockOffsets = new Map<string, number>()
  private lastRequest: Promise<unknown> = Promise.resolve()
  private stopped = false

  constructor(private readonly options: SessionRenewalOptions) {}

  /** Takes on a sign-in: a new one, whose access the caller has just stored, or a kept one. */
  hold(instance: SavedInstanceRecord, session: StoredSession, lifetimeMs: number | null): void {
    const held: HeldSession = {
      ...session,
      instanceId: instance.id,
      storageKey: instance.storageKey,
      over: null,
      used: lifetimeMs !== null,
      leadMs: 0,
      flight: null,
      timer: null,
      trouble: null,
      failures: 0,
      unanswered: null,
      notBefore: 0,
      retryAt: 0,
    }
    this.sessions.set(instance.id, held)
    if (lifetimeMs !== null) this.plan(held, lifetimeMs)
  }

  /**
   * Lets go of a sign-in. Its refresh token is good for revoking it and nothing else, which a
   * renewal under way does by itself, except for one a new sign-in replaced: tasks may still run on
   * that one, so the caller decides when.
   */
  release(instanceId: string, why: 'ended' | 'replaced' = 'ended'): StoredSession | null {
    const held = this.sessions.get(instanceId)
    if (!held) return null
    held.over = why
    if (held.timer) clearTimeout(held.timer)
    this.sessions.delete(instanceId)
    return held
  }

  view(instanceId: string): { endsAt: number; trouble: RenewalTrouble | null } | null {
    const held = this.sessions.get(instanceId)
    return held ? { endsAt: held.endsAt, trouble: held.trouble } : null
  }

  /**
   * Renews, or joins the renewal under way, and resolves when that is over, whatever came of it.
   * `now` also tries while the next try is still to come, but never before the server allows one.
   */
  renew(instanceId: string, now = false): Promise<void> {
    const held = this.sessions.get(instanceId)
    if (!held || this.stopped) return Promise.resolve()
    if (held.flight) return held.flight
    const waitMs = Math.max(held.notBefore, now ? 0 : held.retryAt) - this.options.monotonic()
    if (waitMs > 0) {
      // Timers can fire a moment early, and that must not have been the last one.
      if (!held.timer) this.schedule(held, waitMs)
      return Promise.resolve()
    }
    if (held.timer) clearTimeout(held.timer)
    held.flight = this.run(held)
      .catch((error: unknown) => {
        this.options.log.error('Could not renew a company sign-in', error)
        this.pause(held, { failure: 'service' }, 0)
      })
      .finally(() => {
        held.flight = null
      })
    return held.flight
  }

  /**
   * The computer woke up, the network came back or a window did: timers may be late, so this looks
   * at the clocks and renews what is due. Resolves once those renewals are over.
   */
  async wake(instanceId?: string): Promise<void> {
    const sessions = [...this.sessions.values()].filter(
      (held) => instanceId === undefined || held.instanceId === instanceId,
    )
    await Promise.all(
      sessions.map((held) => {
        const left = this.options.accessLeftMs(held.instanceId)
        if (held.trouble || left <= held.leadMs) return this.renew(held.instanceId, true)
        if (!held.flight && !this.lastsToTheEnd(held, left)) {
          this.schedule(held, left - held.leadMs, false)
        }
        return undefined
      }),
    )
  }

  /** Something else found out why the server serves nothing to this app. */
  block(instanceId: string, trouble: RenewalTrouble): void {
    const held = this.sessions.get(instanceId)
    if (held) this.pause(held, { ...trouble, blocks: true }, SLOWEST_MS)
  }

  /** Starts nothing more. A renewal under way still ends and is saved, since the server counts it. */
  stop(): void {
    this.stopped = true
    for (const held of this.sessions.values()) if (held.timer) clearTimeout(held.timer)
  }

  async settled(): Promise<void> {
    await Promise.all([...this.sessions.values()].map((held) => held.flight))
    await this.lastRequest
  }

  /**
   * Sends a token request, signed when there is a key. A signature the server refuses uses up
   * neither a code nor a refresh token, so one refused for its time or its number is made again,
   * once for each.
   */
  async request(
    instance: SavedInstanceRecord,
    seed: Uint8Array | null,
    form: Record<string, string>,
  ): Promise<TokenAnswer> {
    const url = `${instance.origin}${instance.endpoints.token}`
    // Signed as the bytes that are sent, so the form is written out once.
    const body = new URLSearchParams(form).toString()
    if (!seed) return this.post(instance, url, body, {})
    const refused = new Set<unknown>()
    for (;;) {
      const answer = await this.post(instance, url, body, {
        [SESSION_PROOF_HEADER]: signSessionProof({
          seed,
          instanceId: instance.id,
          path: new URL(url).pathname,
          body: Buffer.from(body, 'utf8'),
          time: Math.floor((this.options.now() + (this.clockOffsets.get(instance.id) ?? 0)) / 1000),
        }),
      })
      const reason = answer.body?.reason
      if (errorOf(answer.body) !== 'invalid_session_proof' || refused.has(reason)) return answer
      refused.add(reason)
      const serverTime = positive(answer.body?.serverTime)
      if (reason === 'clock_skew' && serverTime !== null) {
        this.clockOffsets.set(instance.id, serverTime * 1000 - this.options.now())
      } else if (reason !== 'replayed') {
        return answer
      }
    }
  }

  private async post(
    instance: SavedInstanceRecord,
    url: string,
    body: string,
    headers: Record<string, string>,
  ): Promise<TokenAnswer> {
    const abort = new AbortController()
    const timer = setTimeout(
      () => abort.abort(new Error('The company server did not answer in time')),
      TOKEN_TIMEOUT_MS,
    )
    try {
      const response = await this.options.fetch(instance, TOKEN_TIMEOUT_MS)(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
          ...headers,
        },
        body,
        signal: abort.signal,
      })
      return { status: response.status, headers: response.headers, body: await readJson(response) }
    } finally {
      clearTimeout(timer)
    }
  }

  private async run(held: HeldSession): Promise<void> {
    if (held.unanswered && this.options.monotonic() - held.unanswered.since > RESEND_WINDOW_MS) {
      held.unanswered = null
    }
    for (let busy = 0; ;) {
      let instance = this.options.instance(held.instanceId)
      if (!instance) {
        // Reuse the ordinary slow retry while the server's last policy is out of date.
        await this.options.refreshPolicy(held.instanceId)
        if (held.over || this.stopped) return
        instance = this.options.instance(held.instanceId)
      }
      if (!instance) {
        this.schedule(held, SLOWEST_MS)
        return
      }
      const sentAt = this.options.monotonic()
      const answer = await this.oneAtATime(() => this.ask(held, instance))
      if (held.over) {
        if (answer?.kind === 'renewed') await this.giveBack(held, instance, answer.refreshToken)
        return
      }
      if (!answer) return
      if (answer.kind !== 'lost') held.unanswered = null
      switch (answer.kind) {
        case 'renewed':
          await this.take(held, instance, answer, sentAt)
          return
        case 'lost': {
          const { since, times } = held.unanswered ?? { since: sentAt, times: 0 }
          held.unanswered = { since, times: times + 1 }
          if (times === 0) continue
          this.resendLater(held, answer.failure, since, times)
          return
        }
        case 'busy':
          if (++busy >= MAX_BUSY_TRIES) {
            this.schedule(held, BACKOFF_MS[0]!)
            return
          }
          await new Promise((resolve) => setTimeout(resolve, answer.pauseMs))
          if (held.over || this.stopped) return
          continue
        case 'limited':
          held.notBefore = this.options.monotonic() + answer.pauseMs
          this.schedule(held, answer.pauseMs)
          return
        case 'trouble':
          this.pause(held, answer.trouble, answer.pauseMs)
          return
        case 'off':
          await this.drop(held, () => this.options.changed(held.instanceId))
          return
        case 'ended':
          await this.drop(held, () => this.options.ended(held.instanceId, answer.failure))
          return
      }
    }
  }

  /** One renewal request. Null when the sign-in was let go before its turn came. */
  private async ask(
    held: HeldSession,
    instance: SavedInstanceRecord,
  ): Promise<RenewalAnswer | null> {
    if (held.over || this.stopped) return null
    let answer: TokenAnswer
    try {
      answer = await this.request(instance, held.seed, {
        grant_type: 'refresh_token',
        refresh_token: held.refreshToken,
        client_id: DESKTOP_CLIENT_ID,
        client_version: this.options.clientVersion,
      })
    } catch (error) {
      if (error instanceof InstanceCertificateChangedError) {
        return {
          kind: 'trouble',
          trouble: {
            failure: 'certificate-changed',
            blocks: true,
            changedCertificate: error.certificate,
          },
          pauseMs: SLOWEST_MS,
        }
      }
      return { kind: 'lost', failure: 'network' }
    }
    if (answer.status >= 400) this.options.log.info(`Company sign-in renewal: ${forLog(answer)}`)
    return readRenewalAnswer(answer)
  }

  private async take(
    held: HeldSession,
    instance: SavedInstanceRecord,
    answer: Extract<RenewalAnswer, { kind: 'renewed' }>,
    sentAt: number,
  ): Promise<void> {
    // Counted from the request, since the server's count began before its answer got here.
    const leftMs = (): number =>
      Math.max(0, answer.lifetimeMs - (this.options.monotonic() - sentAt))
    if (!answer.refreshToken) {
      await this.drop(held, () => {
        this.options.renewed(held.instanceId, answer.accessToken, leftMs())
        this.options.changed(held.instanceId)
      })
      return
    }
    held.refreshToken = answer.refreshToken
    if (answer.endsInMs !== null) {
      const endsAt = this.options.now() + answer.endsInMs
      // The time a request takes would move it a little with every renewal.
      if (Math.abs(endsAt - held.endsAt) > 60_000) held.endsAt = endsAt
    }
    // On disk before anything uses it. The server has taken the old one, which is useless now.
    await this.options.store.save(instance, held)
    if (held.over) {
      await this.giveBack(held, instance, answer.refreshToken)
      return
    }
    held.trouble = null
    held.failures = 0
    held.retryAt = 0
    held.used = true
    const lifetimeMs = leftMs()
    this.options.renewed(held.instanceId, answer.accessToken, lifetimeMs)
    this.plan(held, lifetimeMs)
    this.options.changed(held.instanceId)
  }

  /** Forgets a sign-in the server renews no more, and says so before anything else can happen. */
  private async drop(held: HeldSession, tell: () => void): Promise<void> {
    this.release(held.instanceId)
    const removed = this.options.store.remove(held.storageKey)
    tell()
    await removed
  }

  private async giveBack(
    held: HeldSession,
    instance: SavedInstanceRecord,
    refreshToken: string | null,
  ): Promise<void> {
    if (!refreshToken) return
    held.refreshToken = refreshToken
    if (held.over === 'ended') await this.options.revoke(instance, refreshToken)
  }

  private resendLater(
    held: HeldSession,
    failure: 'network' | 'service',
    since: number,
    times: number,
  ): void {
    const pause = held.failures === 0 ? RESEND_PAUSES_MS[times - 1] : undefined
    if (pause === undefined || this.options.monotonic() + pause - since > RESEND_WINDOW_MS) {
      this.pause(held, { failure }, 0)
      return
    }
    this.schedule(held, pause)
    // An open page waits for these few seconds, as after sleep, when the network is not back yet.
    if (held.used) return
    held.trouble = { failure }
    this.options.changed(held.instanceId)
  }

  /** Waits longer after each failure in a row, and says why there may be no access until then. */
  private pause(held: HeldSession, trouble: RenewalTrouble, atLeastMs: number): void {
    if (held.over) return
    if (held.trouble?.failure !== trouble.failure) {
      this.options.log.info(`Company sign-in renewal is waiting: ${trouble.failure}`)
    }
    const step = BACKOFF_MS[Math.min(held.failures, BACKOFF_MS.length - 1)]!
    held.failures++
    held.trouble = trouble
    this.schedule(held, Math.max(step, atLeastMs) * (1 + this.random() * 0.2))
    this.options.changed(held.instanceId)
  }

  private plan(held: HeldSession, lifetimeMs: number): void {
    held.leadMs =
      Math.min(lifetimeMs / 3, LEAD_MS) + this.random() * Math.min(lifetimeMs / 6, SPREAD_MS)
    const left = this.options.accessLeftMs(held.instanceId)
    if (this.lastsToTheEnd(held, left)) {
      if (held.timer) clearTimeout(held.timer)
      held.timer = null
      return
    }
    this.schedule(held, Math.max(left - held.leadMs, MIN_PAUSE_MS), false)
  }

  /** Whether a renewal could add nothing, because the access already lasts as long as the sign-in. */
  private lastsToTheEnd(held: HeldSession, leftMs: number): boolean {
    return leftMs > 0 && held.endsAt - this.options.now() <= leftMs + MIN_PAUSE_MS
  }

  private schedule(held: HeldSession, delayMs: number, isRetry = true): void {
    if (held.timer) clearTimeout(held.timer)
    if (isRetry) held.retryAt = this.options.monotonic() + delayMs
    if (this.stopped) return
    held.timer = setTimeout(() => {
      held.timer = null
      void this.renew(held.instanceId, true)
    }, delayMs)
    held.timer.unref?.()
  }

  private random(): number {
    return (this.options.random ?? Math.random)()
  }

  private oneAtATime<T>(request: () => Promise<T>): Promise<T> {
    const run = this.lastRequest.then(request, request)
    this.lastRequest = run.catch(() => undefined)
    return run
  }
}

export async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await response.text())
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}
