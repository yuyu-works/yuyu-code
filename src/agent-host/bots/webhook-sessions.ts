// The sessions a Bot's webhook calls go on in: which one a call's key stands for, the calls waiting
// for it, and when a new session takes the key over. The manager owns the work itself; this decides,
// again for every call and from the webhook's settings of that moment, whether a session may still
// take one.

import { createHmac, randomUUID } from 'node:crypto'
import {
  BOT_QUEUE_EXPIRE_MS,
  BOT_QUEUE_MAX,
  BOT_TERMINAL_STATUSES,
  BOT_WEBHOOK_ID_RE,
  holdsBotSlot,
  isBotPrivate,
  type Bot,
  type BotGrantLevel,
  type BotRequest,
  type BotWebhook,
  type BotWorkSessionState,
} from '@shared/bots'
import { effectiveBotRequestLevel, grantLevelRank } from '@shared/bot-grants'
import type { BotWebhookCause } from '@shared/bot-webhook-answers'
import { HostError } from '../errors'
import { t } from '../i18n'
import { WAITING_HOST_RECONCILE_MS } from './manager-timings'
import { outsideReason, outsideWorkError, webhookRemoved } from './outside-reasons'
import { headerToken, isHostOutdated, queryToken, webhookRefusal } from './webhook-fields'
import {
  matchesSecretValue,
  webhookBodyKey,
  type WebhookCall,
  type WebhookKeyAsk,
} from './webhooks'
import { lacksOwnCopy } from './work-levels'

/** The latest redelivery ids each key remembers, to take a repeated call once. */
const SEEN_KEPT = 200

/** All keys share one runtime file, rewritten on each acceptance. */
const WAITING_BYTES = 4 * 1024 * 1024

// The same credential can arrive in several fields, regardless of how the call authenticated.
function routingToken(value: string | null, secret?: string | null) {
  return matchesSecretValue(value, secret) ? null : value
}

export function webhookDeliveryOf(call: WebhookCall, secret?: string | null): string | null {
  return (
    routingToken(headerToken(call.headers['x-github-delivery']), secret) ??
    routingToken(headerToken(call.headers['x-kettu-delivery']), secret)
  )
}

/** The key a call names its session with: header, then query, then body. */
export function webhookKeyOf(
  call: Pick<WebhookCall, 'headers' | 'query' | 'body'>,
  secret?: string | null,
): WebhookKeyAsk {
  const key =
    routingToken(headerToken(call.headers['x-kettu-key']), secret) ??
    routingToken(queryToken(call.query, 'kettu_key'), secret)
  const body = webhookBodyKey(call, secret)
  return key ? { ...(body.kind === 'key' ? body : {}), kind: 'key', key } : body
}

/** Whether work ended before it got a session, so the call that opened it may be sent again. */
export function neverStarted(request: BotRequest): boolean {
  return request.sessionId === null && (request.status === 'failed' || request.status === 'expired')
}

/** Retry the opening delivery only if no attempt ever got a session. */
export function canRetryWebhookDelivery(
  key: string,
  requests: ReadonlyMap<string, BotRequest>,
  starting: (id: string) => boolean,
): boolean {
  let found = false
  for (const request of requests.values()) {
    if (request.joinedDedupKeys?.includes(key)) return false
    if (request.dedupKey !== key) continue
    found = true
    const seen = new Set<string>()
    let attempt = request
    for (;;) {
      if (attempt.startedAt !== null || !neverStarted(attempt) || starting(attempt.id)) return false
      if (!attempt.supersededBy) break
      seen.add(attempt.id)
      const next = requests.get(attempt.supersededBy)
      if (!next || seen.has(next.id)) return false
      attempt = next
    }
  }
  return found
}

interface WebhookSend {
  workId: string
  hostId: string
  sessionId: string
  requestId: string
  /** Only a failure before dispatch lets the key move to a new session without a receipt. */
  unsent?: true
}

function sameTarget(send: WebhookSend, request: BotRequest | undefined): boolean {
  return (
    request?.id === send.workId &&
    request.targetHostId === send.hostId &&
    request.sessionId === send.sessionId
  )
}

/** A call that waits for its session, already rendered as the data the session gets. */
export interface WebhookWaitingCall {
  /** Saved before sending so a restart asks the same computer about the same message. */
  send?: WebhookSend
  deliveryId: string
  at: number
  title: string
  data: string
  /** The key as the caller gave it, which the callback names; gone once the call was handed over. */
  key: string | null
  /** It asked for a new session, whatever its key's one could still take. */
  reset?: true
  /** The sender's own id of the call, the same when it is delivered again. */
  repeatId: string | null
}

/** What one key of one webhook stands for, by the key's hash. */
export interface WebhookKeySession {
  webhookId: string
  keyHash: string
  /** The work whose session the key's calls go on in; null before the first one started. */
  requestId: string | null
  /** The project, or the Bot's own space, that work was opened for. */
  place: string
  lastUsedAt: number
  waiting: WebhookWaitingCall[]
  seen: string[]
}

export interface WebhookSessionsState {
  sessions: WebhookKeySession[]
  /** Calls that went on in a session on the day of `at`; each counts as work of that day. */
  followUps: { at: number; count: number } | null
}

export interface WebhookCallOutcome {
  outcome?: 'opened' | 'joined' | 'repeat'
  requestId?: string
  /** Set when the call opened work that could not start. */
  error?: string
}

type SessionProbe =
  | { kind: 'found'; state: BotWorkSessionState }
  | { kind: 'missing' }
  | { kind: 'offline' | 'failed'; message: string }
  | { kind: 'unavailable' }

/** What the sessions need of the manager. */
export interface WebhookSessionsHost {
  now(): number
  disposed(): boolean
  moving(botId: string): boolean
  log(level: 'info' | 'warn', message: string): void
  bot(botId: string): Bot | undefined
  request(requestId: string): BotRequest | undefined
  /** The work a call already led to, as after a restart in the middle of it. */
  requestOfCall(webhookId: string, deliveryId: string): BotRequest | undefined
  /** The latest work a key opened before its session was kept here. */
  requestOfKey(webhookId: string, key: string): BotRequest | undefined
  /** How far the webhook's work may go right now; null when its project's grant is gone. */
  allowedLevel(bot: Bot, hook: BotWebhook): BotGrantLevel | null
  /** Whether the end of the work's turn, or its start, is still being recorded. */
  settling(request: BotRequest): boolean
  worktreeGone(request: BotRequest): boolean
  probe(request: BotRequest): Promise<SessionProbe>
  /**
   * Whether open work `request` can still take a call at `allowed`, or must be left to the user
   * for a new work to open. Throws `HostError('conflict', ...)` when another computer does not
   * answer.
   */
  openFit(request: BotRequest, allowed: BotGrantLevel): Promise<'wait' | 'new'>
  /**
   * Whether ended work `request` is still within `allowed` and the turn it carries; `'offline'`
   * when another computer did not answer.
   */
  levelFits(request: BotRequest, allowed: BotGrantLevel): Promise<'yes' | 'no' | 'offline'>
  /** Whether the Bot currently has a free concurrency slot. */
  hasSlot(bot: Bot): boolean
  limited(bot: Bot): boolean
  slotReleased(request: BotRequest): void
  /** Whether work at `level` must wait for a free slot, or for other work in its folder. */
  mustWait(bot: Bot, request: BotRequest, level: BotGrantLevel, at: number): boolean
  assertQueueRoom(bot: Bot, except?: string): void
  assertQuota(bot: Bot, request: BotRequest): Promise<void>
  checkSend(send: WebhookSend): Promise<boolean | null>
  joined(request: BotRequest, repeatId: string | null): Promise<void>
  open(
    bot: Bot,
    hook: BotWebhook,
    call: WebhookWaitingCall,
    repeatId: string | null,
    options: { alreadyAccepted: () => boolean },
  ): Promise<BotRequest>
  /** Hands the call to the work's session, whose turn for it runs at `level`. */
  follow(
    bot: Bot,
    hook: BotWebhook,
    request: BotRequest,
    call: WebhookWaitingCall,
    repeatId: string | null,
    level: BotGrantLevel,
  ): Promise<void>
  /** Lowers work that has not started yet. */
  lower(request: BotRequest, level: BotGrantLevel): Promise<void>
  /** Stops running work with everything it started. */
  stop(request: BotRequest): Promise<void>
  /** Puts away a session its key no longer leads to. */
  retire(request: BotRequest): Promise<void>
  /** What a call that had to wait led to, now that its turn came. */
  led(bot: Bot, webhookId: string, call: WebhookWaitingCall, outcome: WebhookCallOutcome): void
  /** A call taken earlier that will not be worked on after all. */
  dropped(
    bot: Bot,
    webhookId: string,
    call: WebhookWaitingCall,
    status: 'failed' | 'expired',
    cause: BotWebhookCause,
    reason: string,
    error?: unknown,
  ): void
  sameDay(a: number, b: number): boolean
  changed(): void
  save(beforeSend?: true): Promise<void>
}

/** A key's hash, different for every Bot and webhook, so equal keys never meet. */
export function webhookKeyHash(botId: string, webhookId: string, key: string): string {
  return createHmac('sha256', webhookId).update(`${botId}\n${key}`).digest('hex')
}

// Calls without a key wait only during a move. A caller's key cannot contain a newline.
function queueKey(call: WebhookWaitingCall): string {
  return call.key ?? `\n${call.repeatId ?? call.deliveryId}`
}

// 0.1.97 kept only the hash of a conversation key. A missing key alone does not mark a move.
function isUnkeyed(bot: Bot, session: WebhookKeySession, call: WebhookWaitingCall): boolean {
  if (call.key !== null) return false
  return webhookKeyHash(bot.id, session.webhookId, queueKey(call)) === session.keyHash
}

function placeOf(hook: BotWebhook): string {
  return hook.project ? `${hook.project.hostId ?? ''}\n${hook.project.path}` : ''
}

function placeOfWork(request: BotRequest): string {
  return request.workspace ? '' : `${request.targetHostId ?? ''}\n${request.projectPath}`
}

function isOpen(request: BotRequest): boolean {
  return !BOT_TERMINAL_STATUSES.has(request.status) && request.archivedAt === null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseWaiting(raw: unknown): WebhookWaitingCall | null {
  if (!isRecord(raw)) return null
  const { deliveryId, at, title, data } = raw
  if (typeof deliveryId !== 'string' || !deliveryId || typeof at !== 'number') return null
  if (typeof title !== 'string' || typeof data !== 'string') return null
  let send: WebhookSend | undefined
  if (raw.send !== undefined) {
    if (!isRecord(raw.send)) return null
    const { workId, hostId, sessionId, requestId, unsent } = raw.send
    if (typeof workId !== 'string' || !workId || typeof hostId !== 'string' || !hostId) return null
    if (typeof sessionId !== 'string' || !sessionId) return null
    if (typeof requestId !== 'string' || !requestId) return null
    send = { workId, hostId, sessionId, requestId, ...(unsent === true ? { unsent } : {}) }
  }
  return {
    deliveryId,
    ...(send ? { send } : {}),
    at,
    title,
    data,
    key: typeof raw.key === 'string' ? raw.key : null,
    ...(raw.reset === true ? { reset: true } : {}),
    repeatId: typeof raw.repeatId === 'string' ? raw.repeatId : null,
  }
}

function parseSession(raw: unknown): WebhookKeySession | null {
  if (!isRecord(raw)) return null
  const { webhookId, keyHash, requestId, place, lastUsedAt } = raw
  if (typeof webhookId !== 'string' || !BOT_WEBHOOK_ID_RE.test(webhookId)) return null
  if (typeof keyHash !== 'string' || !/^[0-9a-f]{64}$/.test(keyHash)) return null
  if (typeof lastUsedAt !== 'number' || !Number.isFinite(lastUsedAt)) return null
  return {
    webhookId,
    keyHash,
    requestId: typeof requestId === 'string' ? requestId : null,
    place: typeof place === 'string' ? place : '',
    lastUsedAt,
    waiting: Array.isArray(raw.waiting)
      ? raw.waiting.map(parseWaiting).filter((call) => call !== null)
      : [],
    seen: Array.isArray(raw.seen)
      ? raw.seen.filter((id): id is string => typeof id === 'string').slice(-SEEN_KEPT)
      : [],
  }
}

/** One Bot's keys read from the runtime file; malformed ones are dropped. */
export function parseWebhookSessionsState(raw: unknown): WebhookSessionsState | null {
  if (!isRecord(raw)) return null
  const sessions = Array.isArray(raw.sessions)
    ? raw.sessions.map(parseSession).filter((session) => session !== null)
    : []
  const f = isRecord(raw.followUps) ? raw.followUps : null
  const followUps =
    f && typeof f.at === 'number' && typeof f.count === 'number' && f.count > 0
      ? { at: f.at, count: f.count }
      : null
  return sessions.length > 0 || followUps ? { sessions, followUps } : null
}

type Settle = {
  resolve: (outcome: WebhookCallOutcome) => void
  reject: (error: unknown) => void
}

/** What became of handing a call to its key's session. */
type Fit = 'wait' | 'new' | { level: BotGrantLevel }

export class WebhookSessions {
  private readonly bots = new Map<string, WebhookSessionsState>()
  private readonly routing = new Map<string, Set<string>>()
  private readonly sizes = new WeakMap<WebhookWaitingCall, number>()
  private readonly byRequest = new Map<string, WebhookKeySession>()
  /** One pass at a time per key; a call or change during it runs another. */
  private readonly passes = new Map<WebhookKeySession, Promise<void>>()
  private readonly again = new Set<WebhookKeySession>()
  /** The call being handed to a session now, which no longer waits. */
  private readonly starting = new Set<WebhookWaitingCall>()
  /** A follow-up owns its slot before the work is marked running. */
  readonly reserved = new Set<string>()
  private readonly waitingForSlot = new WeakSet<WebhookWaitingCall>()
  private sequence = 0
  private readonly order = new WeakMap<WebhookWaitingCall, number>()
  /** Wait for one decision, never the entire pass (the next head can come after ours). */
  private readonly decisions = new Map<
    WebhookKeySession,
    { promise: Promise<void>; finish(): void }
  >()
  private readonly blocked = new WeakSet<WebhookWaitingCall>()
  private readonly retryAt = new WeakMap<WebhookWaitingCall, number>()
  /** Callers still held for their answer. */
  private readonly callers = new Map<WebhookWaitingCall, Settle>()
  private readonly enforcing = new Map<string, Promise<void>>()

  constructor(private readonly host: WebhookSessionsHost) {}

  restore(state: Record<string, WebhookSessionsState>): void {
    this.bots.clear()
    this.byRequest.clear()
    for (const [botId, kept] of Object.entries(state)) {
      if (!this.host.bot(botId)) continue
      const hooks = new Set((this.host.bot(botId)?.webhooks ?? []).map((hook) => hook.id))
      const sessions = kept.sessions.filter((session) => hooks.has(session.webhookId))
      this.bots.set(botId, { ...kept, sessions })
      for (const session of sessions) {
        for (const call of session.waiting) this.order.set(call, ++this.sequence)
        if (session.requestId) this.byRequest.set(session.requestId, session)
      }
    }
  }

  snapshot(): Record<string, WebhookSessionsState> {
    return Object.fromEntries(
      [...this.bots]
        .filter(([, state]) => state.sessions.length > 0 || state.followUps)
        .map(([botId, state]) => [botId, structuredClone(state)]),
    )
  }

  /** Whether a key still leads to this work, whose session is then kept. */
  holds(request: BotRequest): boolean {
    return this.sessionOf(request) !== undefined
  }

  /**
   * Keyed conversations waiting for a Bot slot: at most one per key, excluding keys whose own work
   * is still open (running or already counted in the ledger queue) or currently starting a call.
   */
  waitingCount(botId: string, except?: string): number {
    const state = this.bots.get(botId)
    if (!state) return 0
    let count = 0
    for (const session of state.sessions) {
      if (session.requestId === except || session.waiting.length === 0) continue
      if (session.waiting.some((call) => this.starting.has(call))) continue
      const request = session.requestId ? this.host.request(session.requestId) : undefined
      if (request && isOpen(request)) continue
      count++
    }
    return count
  }

  /** Includes unkeyed calls, which can still be opening work when the connector gets its answer. */
  routingCall(botId: string, id: string): () => void {
    const active = this.routing.get(botId) ?? new Set<string>()
    active.add(id)
    this.routing.set(botId, active)
    return () => {
      active.delete(id)
      if (active.size === 0) this.routing.delete(botId)
    }
  }

  /** Count a call just once while the router and the session both know of it. */
  pendingCount(botId: string): number {
    const pending = new Set(this.routing.get(botId))
    for (const session of this.bots.get(botId)?.sessions ?? []) {
      for (const call of session.waiting) pending.add(call.deliveryId)
    }
    return pending.size
  }

  /** Calls queued on one key, excluding any call currently starting or already running. */
  private keyWaitingCount(session: WebhookKeySession): number {
    let count = 0
    for (const call of session.waiting) {
      if (!this.starting.has(call)) count++
    }
    const request = session.requestId ? this.host.request(session.requestId) : undefined
    if (
      request &&
      request.archivedAt === null &&
      !request.supersededBy &&
      (request.status === 'queued' || request.status === 'waiting_host')
    ) {
      count++
    }
    return count
  }

  /** Calls of today that no work of their own stands for: gone on in a session, or waiting. */
  todayCount(botId: string): number {
    const state = this.bots.get(botId)
    if (!state) return 0
    const now = this.host.now()
    let count =
      state.followUps && this.host.sameDay(state.followUps.at, now) ? state.followUps.count : 0
    for (const session of state.sessions) {
      for (const call of session.waiting) {
        if (!this.starting.has(call) && this.host.sameDay(call.at, now)) count++
      }
    }
    return count
  }

  /** The same timer checks interrupted deliveries and expires calls at their original deadline. */
  nextExpiry(): number | null {
    let soonest: number | null = null
    for (const { sessions } of this.bots.values()) {
      for (const { waiting } of sessions) {
        const head = waiting[0]
        if (!head) continue
        const due = Math.min(head.at + BOT_QUEUE_EXPIRE_MS, this.retryAt.get(head) ?? Infinity)
        if (soonest === null || due < soonest) soonest = due
      }
    }
    return soonest
  }

  /** Count JSON escaping once per call, invalidating the size when a send is attached. */
  private savedBytes(call: WebhookWaitingCall): number {
    let bytes = this.sizes.get(call)
    if (bytes === undefined) {
      bytes = Buffer.byteLength(JSON.stringify(call, null, 2))
      this.sizes.set(call, bytes)
    }
    return bytes
  }

  private fitsStorage(call: WebhookWaitingCall): boolean {
    let left = WAITING_BYTES - this.savedBytes(call)
    for (const { sessions } of this.bots.values()) {
      for (const { waiting } of sessions) {
        for (const queued of waiting) {
          left -= this.savedBytes(queued)
          if (left < 0) return false
        }
      }
    }
    return left >= 0
  }

  /**
   * Takes a call for a key and tells what came of it. It is in line, and saved, before anything is
   * awaited that another call could overtake; a call still in line then has no outcome yet.
   */
  async accept(bot: Bot, hook: BotWebhook, call: WebhookWaitingCall): Promise<WebhookCallOutcome> {
    const state = this.bots.get(bot.id) ?? { sessions: [], followUps: null }
    const keyHash = webhookKeyHash(bot.id, hook.id, queueKey(call))
    let session = state.sessions.find(
      (item) => item.webhookId === hook.id && item.keyHash === keyHash,
    )
    if (session && this.isRepeat(bot, session, call)) return { outcome: 'repeat' }
    if (!this.host.hasSlot(bot)) this.host.assertQueueRoom(bot)
    if (session && this.keyWaitingCount(session) >= BOT_QUEUE_MAX) {
      throw new HostError('conflict', t('bot.webhook.conversationFull'), {
        reason: 'conversation_full',
      })
    }
    if (!this.fitsStorage(call)) {
      throw new HostError('restricted', t('bot.webhook.storageFull'), {
        reason: 'queue_storage_full',
      })
    }
    this.bots.set(bot.id, state)
    if (!session) {
      const earlier = call.key === null ? null : this.host.requestOfKey(hook.id, call.key)
      session = {
        webhookId: hook.id,
        keyHash,
        requestId: null,
        place: earlier ? placeOfWork(earlier) : placeOf(hook),
        lastUsedAt: call.at,
        waiting: [],
        seen: [],
      }
      state.sessions.push(session)
      if (earlier) this.lead(session, earlier.id)
    }
    this.order.set(call, ++this.sequence)
    session.waiting.push(call)
    if (call.repeatId) session.seen = [...session.seen, call.repeatId].slice(-SEEN_KEPT)
    const settled = new Promise<WebhookCallOutcome>((resolve, reject) => {
      this.callers.set(call, { resolve, reject })
    })
    // Turned down before anyone waits for it is still handled below.
    settled.catch(() => {})
    this.host.changed()
    await this.host.save()
    const inLine = this.run(bot.id, session).then(() => ({}))
    try {
      return await Promise.race([settled, inLine])
    } finally {
      this.callers.delete(call)
    }
  }

  /** The connector got an early answer while the session was being checked. */
  answered(deliveryId: string): boolean {
    for (const [call, caller] of this.callers) {
      if (call.deliveryId !== deliveryId) continue
      // From here on the delivery log and callback own the outcome, just as for a queued call.
      this.callers.delete(call)
      caller.resolve({})
      return true
    }
    return false
  }

  /** Looks again at a request's key after its work, session or level changed. */
  wake(request: BotRequest): void {
    const session = this.sessionOf(request)
    if (session) void this.run(request.botId, session)
  }

  /** Looks again at every key with calls waiting, as when a slot or a computer is free again. */
  wakeWaiting(slotOnly = false): void {
    for (const [botId, state] of this.bots) {
      for (const session of state.sessions) {
        const head = session.waiting[0]
        if (!head || (slotOnly && !this.waitingForSlot.delete(head))) continue
        void this.run(botId, session)
      }
    }
  }

  /**
   * Applies a Bot's webhook settings to what its keys already lead to. Resolves once no work above
   * the allowed level goes on; what waits then carries on by itself.
   */
  async settingsChanged(botId: string): Promise<void> {
    const state = this.bots.get(botId)
    if (!state) return
    const bot = this.host.bot(botId)
    const hooks = new Map((bot?.webhooks ?? []).map((hook) => [hook.id, hook]))
    for (const session of [...state.sessions]) {
      const hook = hooks.get(session.webhookId)
      if (!bot || !hook) {
        for (const call of session.waiting.splice(0)) {
          this.callers.get(call)?.reject(webhookRemoved())
        }
        this.forget(botId, session)
        continue
      }
      await this.enforce(botId, session)
      if (session.waiting.length > 0) void this.run(botId, session)
    }
  }

  /** Drops joined repeat ids from `seen` when `request` restarts from its opening prompt alone. */
  forgetJoined(request: BotRequest, keys: readonly string[]): void {
    const session = this.sessionOf(request)
    if (!session || keys.length === 0) return
    const dropped = new Set(keys)
    const next = session.seen.filter((id) => !dropped.has(this.repeatKeyOf(session, id)))
    if (next.length === session.seen.length) return
    session.seen = next
    this.host.changed()
  }

  removeBot(botId: string): void {
    for (const session of this.bots.get(botId)?.sessions ?? []) this.lead(session, null)
    if (this.bots.delete(botId)) this.host.changed()
  }

  /** Resolves once no key is being worked on; for tests. */
  async settled(): Promise<void> {
    while (this.passes.size > 0) await Promise.all(this.passes.values())
  }

  private sessionOf(request: BotRequest): WebhookKeySession | undefined {
    return this.byRequest.get(request.id)
  }

  /** Whether the session's webhook, or its Bot, was removed while something was awaited. */
  private isGone(botId: string, session: WebhookKeySession): boolean {
    const hooks = this.host.bot(botId)?.webhooks ?? []
    return (
      !this.bots.get(botId)?.sessions.includes(session) ||
      !hooks.some((hook) => hook.id === session.webhookId)
    )
  }

  private lead(session: WebhookKeySession, requestId: string | null): void {
    if (session.requestId) this.byRequest.delete(session.requestId)
    session.requestId = requestId
    if (requestId) this.byRequest.set(requestId, session)
  }

  private isRepeat(bot: Bot, session: WebhookKeySession, call: WebhookWaitingCall): boolean {
    if (!call.repeatId) return false
    const repeatKey = this.repeatIdOf(bot, session, call)
    const request = session.requestId ? this.host.request(session.requestId) : undefined
    const inJoined = repeatKey !== null && request?.joinedDedupKeys?.includes(repeatKey) === true
    if (!session.seen.includes(call.repeatId) && !inJoined) return false
    if (session.waiting.some((item) => item.repeatId === call.repeatId)) return true
    return !(request && (request.dedupKey === repeatKey || inJoined) && neverStarted(request))
  }

  /** Bound to the key, so one delivery id sent with two keys never leads to the same work. */
  private repeatKeyOf(session: WebhookKeySession, repeatId: string): string {
    return `webhook:${session.webhookId}:${session.keyHash.slice(0, 16)}:${repeatId}`
  }

  private repeatIdOf(
    bot: Bot,
    session: WebhookKeySession,
    call: WebhookWaitingCall,
  ): string | null {
    if (!call.repeatId) return null
    if (isUnkeyed(bot, session, call)) return `webhook:${session.webhookId}:${call.repeatId}`
    return this.repeatKeyOf(session, call.repeatId)
  }

  /** Older returning keys get the first chance at a slot, even when their probes take longer.
   * Ledger work wins timestamp ties. Keys tied with each other keep their arrival order. */
  async giveEarlierKeysATurn(
    botId: string,
    at: number,
    current?: WebhookWaitingCall,
  ): Promise<void> {
    const waiting: Promise<void>[] = []
    for (const session of this.bots.get(botId)?.sessions ?? []) {
      const head = session.waiting[0]
      if (!head || head.at > at || !session.requestId || this.starting.has(head)) continue
      if (head.at === at && (!current || this.order.get(head)! >= this.order.get(current)!))
        continue
      const work = this.host.request(session.requestId)
      if (!work || isOpen(work) || this.host.settling(work)) continue
      if (!this.passes.has(session)) {
        if (this.blocked.has(head)) continue
        void this.run(botId, session)
      }
      let decision = this.decisions.get(session)
      if (!decision) {
        let finish!: () => void
        const promise = new Promise<void>((resolve) => (finish = resolve))
        decision = { promise, finish }
        this.decisions.set(session, decision)
      }
      waiting.push(decision.promise)
    }
    await Promise.all(waiting)
  }

  private decided(session: WebhookKeySession): void {
    this.decisions.get(session)?.finish()
    this.decisions.delete(session)
  }

  private run(botId: string, session: WebhookKeySession): Promise<void> {
    const running = this.passes.get(session)
    if (running) {
      this.again.add(session)
      return running
    }
    const pass = (async () => {
      await Promise.resolve()
      try {
        do {
          this.again.delete(session)
          await this.pass(botId, session)
          this.decided(session)
        } while (this.again.has(session) && !this.host.disposed())
      } catch (error) {
        this.host.log(
          'warn',
          `Webhook ${session.webhookId}: could not go on with a session: ${String(error)}`,
        )
      } finally {
        this.decided(session)
        this.passes.delete(session)
        this.again.delete(session)
      }
    })()
    this.passes.set(session, pass)
    return pass
  }

  /** Hands over the calls waiting for a key, one turn at a time, until one has to wait. */
  private async pass(botId: string, session: WebhookKeySession): Promise<void> {
    await this.enforce(botId, session)
    while (!this.host.disposed()) {
      const call = session.waiting[0]
      if (!call) break
      const retrying = this.retryAt.delete(call)
      this.waitingForSlot.delete(call)
      const bot = this.host.bot(botId)
      const hook = bot?.webhooks?.find((item) => item.id === session.webhookId)
      if (!bot || !hook) return
      if (this.host.now() - call.at >= BOT_QUEUE_EXPIRE_MS) {
        this.drop(bot, session, call, 'expired', 'expired', 'It waited a day without its turn.')
        continue
      }
      const allowed = this.host.allowedLevel(bot, hook)
      if (!hook.enabled || isBotPrivate(bot) || allowed === null) {
        const cause = !hook.enabled ? 'off' : isBotPrivate(bot) ? 'private' : 'grant_gone'
        this.drop(bot, session, call, 'failed', cause, t('bot.webhook.notTaken'))
        continue
      }
      if (bot.paused || this.host.moving(botId)) return
      const request = session.requestId ? this.host.request(session.requestId) : undefined
      const pending = call.send && !call.send.unsent ? call.send : undefined
      if (pending) {
        // An idle session alone says nothing about a send whose answer was lost.
        const arrived = await this.host.checkSend(pending)
        if (this.host.disposed() || this.isGone(botId, session)) return
        if (this.host.bot(botId) !== bot || session.waiting[0] !== call) continue
        if (arrived) {
          await this.joined(bot, session, call, pending.workId)
          continue
        }
        if (arrived === null || !sameTarget(pending, request)) {
          this.blocked.add(call)
          this.retryLater(session, call)
          return
        }
      }
      const before = !pending && this.host.requestOfCall(hook.id, call.deliveryId)
      if (before) {
        this.lead(session, before.id)
        this.done(bot, session, call, { outcome: 'opened', requestId: before.id })
        continue
      }
      if (request) {
        if (this.host.settling(request)) return
        if (isOpen(request)) {
          let open: 'wait' | 'new'
          try {
            open = await this.host.openFit(request, allowed)
          } catch (error) {
            if (this.callers.has(call)) this.refuse(bot, session, call, error)
            return
          }
          if (this.host.disposed()) return
          if (this.host.bot(botId) !== bot) continue
          if (this.host.settling(request)) return
          if (!isOpen(request)) {
            if (request.status === 'delivered' && request.archivedAt === null) continue
          } else if (open === 'wait') {
            return
          }
        } else {
          const fit = await this.fit(bot, hook, allowed, session, request, call)
          if (fit === 'wait') {
            this.blocked.add(call)
            if (retrying || pending) this.retryLater(session, call)
          } else this.blocked.delete(call)
          if (this.host.disposed()) return
          // What was read may be from before a change of the settings or of the work.
          if (this.host.bot(botId) !== bot) continue
          if (isOpen(request) || this.host.settling(request)) return
          if (
            fit === 'wait' ||
            (fit !== 'new' && this.host.mustWait(bot, request, fit.level, call.at))
          ) {
            if (this.leaveWaiting(bot, session, call)) return
            continue
          }
          if (fit !== 'new') {
            try {
              await this.host.assertQuota(bot, request)
            } catch (error) {
              this.refuse(bot, session, call, error)
              continue
            }
            if (this.host.limited(bot)) await this.giveEarlierKeysATurn(botId, call.at, call)
            if (this.host.disposed()) return
            if (this.host.bot(botId) !== bot || isOpen(request)) continue
            // Other work may have taken the free slot, or the folder, while the quota was read.
            if (this.host.mustWait(bot, request, fit.level, call.at)) {
              if (this.leaveWaiting(bot, session, call)) return
              continue
            }
            const taken = await this.follow(bot, hook, session, request, call, fit.level)
            if (taken === 'wait') {
              if (this.leaveWaiting(bot, session, call)) return
              continue
            }
            if (taken === 'yes') {
              await this.enforce(botId, session)
              continue
            }
            // Not taken while the app ends: it waits for the next start.
            if (this.host.disposed()) return
          }
        }
      }
      // A key that moved cannot answer for an earlier session. Never open replacement work
      // while that session may already have taken this call.
      if (call.send && !call.send.unsent) {
        this.retryLater(session, call)
        return
      }
      if (!request && this.host.limited(bot)) {
        await this.giveEarlierKeysATurn(botId, call.at, call)
        if (this.host.disposed() || this.isGone(botId, session)) return
        if (this.host.bot(botId) !== bot || session.waiting[0] !== call) continue
      }
      await this.open(bot, hook, session, request, call)
      await this.enforce(botId, session)
    }
  }

  /** Only a caller still awaiting its answer can be refused a place in the Bot's line. */
  private leaveWaiting(bot: Bot, session: WebhookKeySession, call: WebhookWaitingCall): boolean {
    if (this.reserved.size && !this.host.hasSlot(bot)) this.waitingForSlot.add(call)
    if (call.send && !call.send.unsent) return true
    const caller = this.callers.get(call)
    if (!caller) return true
    try {
      this.host.assertQueueRoom(bot, session.requestId ?? undefined)
      return true
    } catch (error) {
      this.refuse(bot, session, call, error)
      return false
    }
  }

  /**
   * Whether the key's session takes its next call, and at which level; must be waited for; or gives
   * way to a new one: once it ended, is for another agent or project, or was idle for longer than
   * the webhook allows, and when the call asks for one.
   */
  private async fit(
    bot: Bot,
    hook: BotWebhook,
    allowed: BotGrantLevel,
    session: WebhookKeySession,
    request: BotRequest,
    call: WebhookWaitingCall,
  ): Promise<Fit> {
    if (
      call.reset ||
      !request.sessionId ||
      request.agentId !== (hook.start?.agentId ?? bot.agentId) ||
      session.place !== placeOf(hook) ||
      this.host.worktreeGone(request)
    ) {
      return 'new'
    }
    const idle = call.at - Math.max(session.lastUsedAt, request.endedAt ?? 0)
    if (hook.sessionIdleMinutes && idle > hook.sessionIdleMinutes * 60_000) return 'new'
    const probe = await this.host.probe(request)
    if (
      probe.kind === 'offline' ||
      (request.targetHostId !== null && (probe.kind === 'failed' || probe.kind === 'unavailable'))
    )
      return 'wait'
    if (probe.kind !== 'found') return 'new'
    const { state } = probe
    if ((state.archivedAt ?? null) !== null || state.agentId !== request.agentId) return 'new'
    if (state.outsideOnly !== true) return 'new'
    const fits = await this.host.levelFits(request, allowed)
    if (fits === 'offline') return 'wait'
    if (fits === 'no') return 'new'
    let level = allowed
    if (state.outsideTurns !== true) {
      level = effectiveBotRequestLevel(request)
      if (grantLevelRank(level) > grantLevelRank(allowed)) return 'new'
    } else if (lacksOwnCopy(request, allowed)) {
      return 'new'
    }
    const working =
      state.status === 'running' ||
      state.status === 'starting' ||
      state.status === 'awaiting_permission' ||
      state.permissionCount > 0 ||
      state.workPending
    return working ? 'wait' : { level }
  }

  private retryLater(session: WebhookKeySession, call: WebhookWaitingCall): void {
    // A wake queued during this pass predates the interruption. Leave the next attempt
    // to the timer or a fresh wake, such as the computer coming online.
    this.again.delete(session)
    this.retryAt.set(call, this.host.now() + WAITING_HOST_RECONCILE_MS)
    this.host.changed()
  }

  /** Record the destination before dispatch. Only an unsent message can change destinations. */
  private async prepareSend(
    bot: Bot,
    session: WebhookKeySession,
    request: BotRequest,
    call: WebhookWaitingCall,
  ): Promise<boolean> {
    if (call.send && !call.send.unsent) return sameTarget(call.send, request)
    if (request.targetHostId === null || !request.sessionId) {
      delete call.send
      return true
    }
    const send: WebhookSend = {
      workId: request.id,
      hostId: request.targetHostId,
      sessionId: request.sessionId,
      requestId: call.send?.requestId ?? randomUUID(),
    }
    call.send = send
    this.sizes.delete(call)
    try {
      await this.host.save(true)
    } catch {
      send.unsent = true
      return false
    }
    if (
      this.host.disposed() ||
      this.host.bot(bot.id) !== bot ||
      session.waiting[0] !== call ||
      session.requestId !== request.id ||
      !sameTarget(send, this.host.request(request.id)) ||
      isOpen(request)
    ) {
      send.unsent = true
      return false
    }
    return true
  }

  private async follow(
    bot: Bot,
    hook: BotWebhook,
    session: WebhookKeySession,
    request: BotRequest,
    call: WebhookWaitingCall,
    level: BotGrantLevel,
  ): Promise<'yes' | 'no' | 'wait'> {
    this.starting.add(call)
    if (this.host.limited(bot)) this.reserved.add(request.id)
    try {
      if (
        (request.targetHostId !== null || call.send) &&
        !(await this.prepareSend(bot, session, request, call))
      ) {
        this.retryLater(session, call)
        return 'wait'
      }
      await this.host.follow(bot, hook, request, call, this.repeatIdOf(bot, session, call), level)
    } catch (error) {
      if (isHostOutdated(error) || this.isGone(bot.id, session)) {
        this.refuse(bot, session, call, error)
        return 'yes'
      }
      if (webhookRefusal(error) === 'host_offline') {
        // A brief disconnect can end before the send reports it. No further online event is due.
        this.retryLater(session, call)
        return 'wait'
      }
      delete call.send
      this.sizes.delete(call)
      this.host.log(
        'warn',
        `Webhook ${hook.id}: call ${call.deliveryId} opens a new session, the last one did not take it: ${String(error)}`,
      )
      return 'no'
    } finally {
      this.starting.delete(call)
      // A running turn takes over the slot. Otherwise give the other queues a chance,
      // without waking this same key in the pass that just tried to send it.
      if (this.reserved.delete(request.id) && !holdsBotSlot(request) && !this.host.disposed()) {
        this.host.slotReleased(request)
        this.wakeWaiting(true)
      }
    }
    await this.joined(bot, session, call, request.id)
    return 'yes'
  }

  private async joined(
    bot: Bot,
    session: WebhookKeySession,
    call: WebhookWaitingCall,
    requestId: string,
  ): Promise<void> {
    const request = this.host.request(requestId)
    if (request) await this.host.joined(request, this.repeatIdOf(bot, session, call))
    if (this.isGone(bot.id, session)) {
      this.callers.get(call)?.reject(webhookRemoved())
      return
    }
    const now = this.host.now()
    const state = this.bots.get(bot.id)
    if (state) {
      const today = state.followUps && this.host.sameDay(state.followUps.at, now)
      state.followUps = { at: now, count: today ? state.followUps!.count + 1 : 1 }
    }
    this.done(bot, session, call, { outcome: 'joined', requestId })
  }

  private async open(
    bot: Bot,
    hook: BotWebhook,
    session: WebhookKeySession,
    previous: BotRequest | undefined,
    call: WebhookWaitingCall,
  ): Promise<void> {
    this.starting.add(call)
    let request: BotRequest
    try {
      request = await this.host.open(
        bot,
        hook,
        call,
        this.repeatIdOf(bot, session, call),
        // The connector can get its early answer during dispatch, before the queue check.
        { alreadyAccepted: () => !this.callers.has(call) },
      )
    } catch (error) {
      this.refuse(bot, session, call, error)
      return
    } finally {
      this.starting.delete(call)
    }
    // The work goes on, but nothing leads to it from a webhook that is gone.
    if (this.isGone(bot.id, session)) {
      this.callers.get(call)?.reject(webhookRemoved())
      return
    }
    this.lead(session, request.id)
    session.place = placeOf(hook)
    this.done(bot, session, call, {
      outcome: 'opened',
      requestId: request.id,
      ...(request.status === 'failed'
        ? { error: outsideWorkError(request) ?? 'The work could not start.' }
        : {}),
    })
    if (previous && previous.id !== request.id) await this.putAway(previous)
  }

  private done(
    bot: Bot,
    session: WebhookKeySession,
    call: WebhookWaitingCall,
    outcome: WebhookCallOutcome,
  ): void {
    this.decided(session)
    session.waiting = session.waiting.filter((item) => item !== call)
    session.lastUsedAt = this.host.now()
    const caller = this.callers.get(call)
    if (caller) caller.resolve(outcome)
    else this.host.led(bot, session.webhookId, call, outcome)
    if (session.waiting.length === 0 && isUnkeyed(bot, session, call)) this.forget(bot.id, session)
    this.host.changed()
  }

  /** A call that cannot be worked on: its caller hears so, or its callback address does. */
  private refuse(bot: Bot, session: WebhookKeySession, call: WebhookWaitingCall, error: unknown) {
    const caller = this.callers.get(call)
    if (this.isGone(bot.id, session)) {
      caller?.reject(webhookRemoved())
      return
    }
    if (!caller) {
      const cause = webhookRefusal(error) ?? 'start_failed'
      this.drop(bot, session, call, 'failed', cause, outsideReason(error), error)
      return
    }
    this.take(bot.id, session, call)
    caller.reject(error)
  }

  private drop(
    bot: Bot,
    session: WebhookKeySession,
    call: WebhookWaitingCall,
    status: 'failed' | 'expired',
    cause: BotWebhookCause,
    reason: string,
    error?: unknown,
  ): void {
    this.take(bot.id, session, call)
    const caller = this.callers.get(call)
    if (caller) caller.reject(new HostError('restricted', reason, { reason: cause }))
    else this.host.dropped(bot, session.webhookId, call, status, cause, reason, error)
  }

  /** Takes a call out as if it had never come, so the sender may deliver it again. */
  private take(botId: string, session: WebhookKeySession, call: WebhookWaitingCall): void {
    this.decided(session)
    session.waiting = session.waiting.filter((item) => item !== call)
    session.seen = session.seen.filter((id) => id !== call.repeatId)
    if (session.requestId === null && session.waiting.length === 0) this.forget(botId, session)
    else this.host.changed()
  }

  private forget(botId: string, session: WebhookKeySession): void {
    const state = this.bots.get(botId)
    if (!state) return
    this.lead(session, null)
    state.sessions = state.sessions.filter((item) => item !== session)
    this.host.changed()
  }

  /**
   * Lets no work a key leads to go further than its webhook may now. Its session stays the key's:
   * the next call runs there at what is allowed by then.
   */
  private enforce(botId: string, session: WebhookKeySession): Promise<void> {
    const request = session.requestId ? this.host.request(session.requestId) : undefined
    const bot = this.host.bot(botId)
    const hook = bot?.webhooks?.find((item) => item.id === session.webhookId)
    if (!request || !bot || !hook || !isOpen(request)) return Promise.resolve()
    const allowed = this.host.allowedLevel(bot, hook)
    if (
      allowed !== null &&
      grantLevelRank(effectiveBotRequestLevel(request)) <= grantLevelRank(allowed)
    ) {
      return Promise.resolve()
    }
    const running = this.enforcing.get(request.id)
    if (running) return running
    const change = (async () => {
      if (request.sessionId) {
        await this.host.stop(request)
        return
      }
      // Work being started is looked at again once its session exists; work without its grant is
      // turned down when its turn comes.
      if (allowed !== null && !this.host.settling(request)) await this.host.lower(request, allowed)
    })().finally(() => this.enforcing.delete(request.id))
    this.enforcing.set(request.id, change)
    return change
  }

  /** Archives a session its key left, unless the owner made it theirs or is at work in it. */
  private async putAway(request: BotRequest): Promise<void> {
    if (!request.sessionId || this.holds(request) || isOpen(request)) return
    const probe = await this.host.probe(request).catch(() => null)
    if (probe?.kind !== 'found' || probe.state.outsideOnly !== true) return
    if ((probe.state.archivedAt ?? null) !== null) return
    if (probe.state.status === 'running' || probe.state.workPending) return
    await this.host.retire(request)
  }
}
