// When the host notifies its devices through the push gateway, decided from what the agent host
// reports: a request starts waiting, a turn ends out of view, a turn or a routine fails, a
// routine's run ends. Each device's choices decide what it hears; one that shows the session in
// front hears nothing of it; while the user is at the desktop app, its own notifications tell them
// and devices that want it only while the user is away wait until they leave. A session's
// notifications merge into one, and one that no longer applies, a request answered elsewhere or a
// turn seen since, is withdrawn. Requests that wait also drive each device's Live Activity.
// Devices joining the host are notices of their own: a device of the account that asks to be
// added, until it is answered, and a device that joined, to every device that is not in front.

import { isDeepStrictEqual } from 'node:util'
import type { Locale } from '@shared/locale'
import type { ExpiryEvent, ExpiryItem } from '@shared/subscription-expiry'
import { ExpiryReceipts } from '../agent-host/host/subscription-receipts'
import { expiryMessage } from '../agent-host/subscription-notices'
import type { AttentionParts } from '@shared/attention-parts'
import type { NotificationTemplates } from '@shared/message-templates'
import type { HostActivityBackground, HostActivitySnapshot } from '@shared/host-control'
import { otherAccount } from '@shared/remote/device'
import {
  supportsBackgroundActivity,
  supportsRichLiveActivity,
  supportsRunningRowsActivity,
  type DevicePush,
  type LiveActivityPlan,
  type LiveActivityRunningRow,
  type LiveQuickOptions,
  type NotificationChoices,
  type PushActions,
  type PushEvent,
  type PushPrimaryDeliverable,
  type PushTarget,
  type PushFollowTarget,
  type StoredFollowEnd,
} from '@shared/remote/push'
import { LIMIT_ACTIVITY_MS, LimitActivityScope } from '@shared/remote/limit-activity'
import {
  FOLLOW_DONE_END_MS,
  FollowTracker,
  buildRunningRows,
  followEndKey,
  followTagSubject,
  followUpdateKey,
  type FollowActivityPayload,
  type FollowPushJob,
} from './follow-activity'

export {
  FOLLOW_DONE_END_MS,
  followEndKey,
  followTagSubject,
  followUpdateKey,
  type FollowActivityPayload,
}

/** Multi-state semantic payload sent to mobile Live Activities and Lock Screen banners. */
export type LiveActivityPayload = NotificationTemplates &
  (
    | {
        kind: 'waiting'
        count: number
        sessionId: string | null
        title: string | null
        body?: string
        agentId?: string
        requestId?: string
        actions?: PushActions
        since?: number
        actionKind?: 'execute' | 'edit' | 'review' | 'question'
        diffAdded?: number
        diffRemoved?: number
        quickOptions?: LiveQuickOptions
        parts?: AttentionParts
      }
    | {
        kind: 'error'
        sessionId: string
        title: string | null
        body?: string
        agentId?: string
        exitCode?: number
        project?: string
      }
    | {
        kind: 'running'
        sessionId: string
        title: string | null
        body?: string
        agentId?: string
        turnStartedAt?: number
        phase?: string
        activityKind?: string
        runningCount?: number
        rows?: LiveActivityRunningRow[]
        rowCount?: number
        plan?: LiveActivityPlan
        project?: string
      }
    | {
        kind: 'turn-ended'
        sessionId: string
        title: string | null
        body?: string
        agentId?: string
        workedMs?: number
        changedFiles?: number
        project?: string
        waitsOnBackground?: true
        backgroundTasks?: number
      }
    | {
        kind: 'limit'
        agentId: string
        label?: string
        planLabel?: string
        resetsAt?: number
        pausedSessions?: number
        pausedAt?: number
      }
  )

export type AttentionKind =
  | 'permission'
  | 'turn-ended'
  | 'error'
  | 'routine-ended'
  | 'routine-paused'
  | 'plan-limit'
  | 'subscription-expiry'

/** What the agent host says needs the user, as the remote host hears it from its parent. */
export interface Attention extends NotificationTemplates {
  kind: AttentionKind
  /** A complete snapshot. Empty when the previous reminders no longer apply. */
  items?: ExpiryItem[]
  expiry?: ExpiryEvent
  sessionId?: string
  /** The workflow task it is about, whose step the session is. */
  taskId?: string
  sideSessionId?: string
  agentId?: string
  /** Number of modified files on turn completion for mobile subtitles. */
  changedFiles?: number
  /** Aggregated Personal Agent / Bot metadata carried on `turn-ended` pushes. */
  botId?: string
  botName?: string
  deliverableCount?: number
  primaryDeliverable?: PushPrimaryDeliverable
  /** Plan limit alert severity and deduplication key. */
  limitLevel?: 'warning' | 'reached' | 'reset'
  limitKey?: string
  /** A session's reminder came due: told as a request that waits is, until it is handled. */
  reminder?: boolean
  /** Inbox summary item opened when tapping an auto-archive completion notification. */
  inboxItemId?: string
  title: string
  body: string
  /** What the title and body are made of. */
  parts?: AttentionParts
  /** Waiting permission request ID, or Bot work request ID on `turn-ended` pushes. */
  requestId?: string
  /** The one-time answers a notification may offer, when the request fits in one. */
  actions?: PushActions
  /** Request semantic kind and 2-3 quick options for mobile Live Activities and alerts. */
  actionKind?: 'execute' | 'edit' | 'review' | 'question'
  quickOptions?: LiveQuickOptions
  /** Line diff counts for file edit approvals. */
  diffAdded?: number
  diffRemoved?: number
  /** The session was in front of a window or a device when this happened. */
  inFront: boolean
  /** Whether a local desktop window (non-device port) had the session in front then. */
  localInFront?: boolean
  /** The devices that had it in front then. */
  devices: string[]
}

/** A push for the sender to seal, sign and send. */
export type PushJob =
  | ({
      deviceId: string
      /**
       * What the notification's tag is made of: a session's id, `task:<id>`, `routines:<agent>` or
       * `activity`.
       */
      subject: string
    } & (
      | (NotificationTemplates & {
          type: 'alert'
          event: PushEvent
          title: string
          body: string
          occurredAt?: number
        })
      | { type: 'background'; event: PushEvent }
      | {
          type: 'activity'
          action: 'start' | 'update' | 'end'
          count: number
          sessionId: string | null
          title: string | null
          payload?: LiveActivityPayload
        }
    ))
  | FollowPushJob

interface ExpiryRecipient {
  host: string | null
  account: string | null
  registration?: symbol
  apns?: PushTarget['apns']
  web?: DevicePush['web']
}

interface ExpiryDelivery {
  job: PushJob
  recipient: ExpiryRecipient
  items: ExpiryItem[]
  accepted?: boolean
}

export interface NotifierDevice {
  id: string
  account?: string | null
  registration?: symbol
  push: DevicePush
}

export interface NotifierOptions {
  userDataPath?: string
  locale?(): Locale
  account?(): string | null
  receiptError?(): void
  /** The paired devices that set notifications. */
  devices(): NotifierDevice[]
  /** Whether the device shows the session in front now. */
  showing(deviceId: string, sessionId: string): boolean
  /**
   * Whether the device shows the host's notifications itself now, as a browser's page does while
   * it is connected: it is pushed nothing meanwhile.
   */
  notifiesItself?(deviceId: string): boolean
  /** Whether the device is connected and in front, so it shows a notice in the app instead. */
  foreground?(deviceId: string): boolean
  /** Sessions the device last showed in front (retained while backgrounded) to prefer on its Live Activity. */
  focusedSessions?(deviceId: string): readonly string[]
  send(job: PushJob): unknown
  /** Cancels a queued or retrying push for the same device and key. */
  cancel?(deviceId: string, key: string): void
  /** Persists that a followed card was observed working so restart after stop updates and ends it. */
  setFollowActive?(deviceId: string, entry: PushFollowTarget): void
  /** Persists a followed card's post-completion end deadline with the device for restart survival. */
  setFollowEnd?(deviceId: string, entry: StoredFollowEnd): void
  /** Clears a persisted post-completion end deadline when work resumes or the card ends. */
  clearFollowEnd?(deviceId: string, token: string): void
  /** How long a device's notifications of one subject wait to merge into one. */
  mergeMs?: number
  /**
   * Minimum interval between minor in-flight `running` Live Activity updates (such as tool `body`,
   * `phase`, or `activityKind` churn). High-priority transitions (`kind`, `sessionId`, `plan`,
   * `runningCount`, `waiting`, `error`, `turn-ended`, `limit`, `end`) bypass this cooldown.
   */
  runningUpdateMinIntervalMs?: number
  /** Clock used for expiry and catch-up age checks; defaults to `Date.now`. */
  now?: () => number
}

/** The subject of the Live Activity's tag. */
export const ACTIVITY_SUBJECT = 'activity'

/** Sender cancellation key for an automatic Live Activity `end` push (scoped to one token). */
export const activityEndKey = (token: string): string => `activity-end:${token}`

/** The subject of the notice of a device of the account that asks to be added. */
export const DEVICE_REQUEST_SUBJECT = 'device-request'

const REMINDER_SUBJECT = 'reminder:'

const reminderSubject = (sessionId: string): string => `${REMINDER_SUBJECT}${sessionId}`

/** Whether a push is about a session's reminder, not a turn of it. */
export const isReminderSubject = (subject: string): boolean => subject.startsWith(REMINDER_SUBJECT)

const TASK_SUBJECT = 'task:'

const isTaskSubject = (subject: string): boolean => subject.startsWith(TASK_SUBJECT)

/** A notice about devices, which goes out at once to each device that wants it. */
export interface DeviceNotice extends NotificationTemplates {
  subject: string
  event: PushEvent
  title: string
  body: string
}

const MERGE_MS = 1000
/** Minimum interval between minor running Live Activity refreshes (`body`/`phase`/`activityKind`). */
export const RUNNING_UPDATE_MIN_INTERVAL_MS = 20_000
const ERROR_ACTIVITY_MS = 15 * 60_000
const ENDED_ACTIVITY_MS = 2 * 60_000
/** How often an unchanged background wait is sent again, inside the 30 minutes until it is stale. */
const BACKGROUND_REFRESH_MS = 20 * 60_000
/** Maximum age for non-blocking terminal notices (`turn-ended`, `error`, `routine-ended`) when catching up on away transition. */
export const AWAY_CATCHUP_MAX_AGE_MS = 5 * 60_000
/** Maximum age after which non-blocking turn/routine completion alerts are dropped instead of delivered late. */
export const STALE_TURN_ALERT_MS = 15 * 60_000
/** Maximum retention window waiting for an update token to send a deferred Live Activity `end` (matches iOS 8h Live Activity lifetime). */
const PENDING_END_TTL_MS = 8 * 60 * 60_000
/** Node.js setTimeout caps delays at 2^31 - 1 ms (~24.8 days); chain longer waits. */
const MAX_ACTIVITY_TIMER_MS = 2_147_483_647

/**
 * Only actionable `waiting` requests may remotely push-to-start a new Live Activity when the device
 * has not reported an active update token. Starting a `running` activity via push-to-start while
 * the iOS app is suspended does not wake the app to report an update token, leaving the host
 * unable to remotely end the activity when work finishes or the user returns to the desktop.
 * Foreground-created local activities report an update token and receive all multi-state updates
 * (`running`, `waiting`, `error`, `turn-ended`, `limit`, and `end`) in the background.
 */
function canStartActivity(payload: LiveActivityPayload): boolean {
  return payload.kind === 'waiting'
}

/**
 * Computes the high-priority semantic key for a Live Activity payload. Changes to this key always
 * flush immediately (after `mergeMs`), while minor `running` text/phase churn (`body`, `phase`,
 * `activityKind`) is throttled to prevent repeated Dynamic Island icon bounce.
 */
function activityUrgentKey(payload: LiveActivityPayload): string {
  if (payload.kind !== 'running') return JSON.stringify(payload)
  return JSON.stringify({
    kind: payload.kind,
    sessionId: payload.sessionId,
    agentId: payload.agentId ?? null,
    title: payload.title,
    project: payload.project ?? null,
    runningCount: payload.runningCount ?? null,
    plan: payload.plan ?? null,
    ...(payload.rows ? { rows: payload.rows, rowCount: payload.rowCount ?? null } : {}),
  })
}

const waitsOnBackground = (payload: LiveActivityPayload): boolean =>
  payload.kind === 'turn-ended' && payload.waitsOnBackground === true

function endedPayload(item: HostActivityBackground): LiveActivityPayload & { kind: 'turn-ended' } {
  return {
    kind: 'turn-ended',
    sessionId: item.sessionId,
    title: item.title,
    agentId: item.agentId,
    ...(item.body ? { body: item.body, bodyTemplate: item.bodyTemplate } : {}),
    ...(item.workedMs !== undefined ? { workedMs: item.workedMs } : {}),
    ...(item.changedFiles !== undefined ? { changedFiles: item.changedFiles } : {}),
    ...(item.project ? { project: item.project } : {}),
  }
}

function backgroundPayload(item: HostActivityBackground): LiveActivityPayload {
  return {
    ...endedPayload(item),
    waitsOnBackground: true,
    ...(item.backgroundTasks ? { backgroundTasks: item.backgroundTasks } : {}),
  }
}

/** What a device's notification of a subject is about now. */
interface Told {
  inboxItemId?: string
  kind: AttentionKind
  requestId: string | undefined
}

interface Activity {
  running: boolean
  limitRecipient?: LimitRecipient
  /** Last fingerprint sent to the gateway, used to decide whether an update is needed once a token arrives. */
  fingerprint: string
  /** High-priority semantic key of the last sent Live Activity payload. */
  urgentKey?: string
  /** Timestamp (ms) when the last remote Live Activity start/update was sent. */
  lastSentAt?: number
  /** Update token targeted by the last remote update so token rotation always triggers a fresh sync. */
  token?: string
  /** A push-to-start was issued and the device has not reported an update token yet. */
  awaitingToken?: boolean
  /** The exact start job awaiting delivery/token so unsent starts can clear `awaitingToken` safely. */
  startJob?: PushJob
  /** Activity cleared before an update token arrived; send `end` immediately once the token arrives. */
  pendingEnd?: boolean
  pendingEndAt?: number
}

// The plan label and limit key describe a provider account. Only the host login
// and the account from the device's last hello establish the recipient.
function limitOwner(options: NotifierOptions & { account?(): string | null }): string | null {
  const account = options.account?.()
  return account?.trim() ? account : null
}

type PendingAttention = Attention & { recipient?: LimitRecipient }

interface LimitRecipient {
  account: string
  registration?: symbol
  apns?: NonNullable<DevicePush['target']>['apns']
  token?: string
  environment?: string
  web?: DevicePush['web']
  update?: string
}

function sameRecipient(a?: LimitRecipient, b?: LimitRecipient): boolean {
  return (
    !!a &&
    !!b &&
    a.account === b.account &&
    a.registration === b.registration &&
    a.apns === b.apns &&
    a.token === b.token &&
    a.environment === b.environment &&
    a.web === b.web &&
    a.update === b.update
  )
}

/** Whether a push reaches the device: through APNs or Web Push. */
const reachable = (push: DevicePush): boolean => push.target !== null || push.web !== undefined

const subjectOf = (attention: Attention): string => {
  if (attention.kind === 'subscription-expiry') return 'subscription-expiry'
  if (attention.kind === 'routine-paused') return `routines:${attention.agentId}`
  if (attention.kind === 'plan-limit') return `limit:${attention.limitKey ?? attention.agentId}`
  if (attention.reminder) return reminderSubject(attention.sessionId!)
  // A task needs the user whether or not a request waits in its step's session.
  if (attention.kind === 'permission' && attention.taskId) return TASK_SUBJECT + attention.taskId
  return attention.sideSessionId ?? attention.sessionId!
}

function wants(choices: NotificationChoices, attention: Attention): boolean {
  if (attention.reminder) return choices.permission
  switch (attention.kind) {
    case 'permission':
      return choices.permission
    case 'turn-ended':
      return choices.turnEnded
    case 'error':
      return choices.errors
    case 'routine-ended':
    case 'routine-paused':
      return choices.routines
    case 'subscription-expiry':
      return choices.subscriptionExpiry !== false
    case 'plan-limit':
      return choices.planLimits === true
  }
}

function pushEvent(attention: Attention): PushEvent {
  const side = attention.sideSessionId ? { sideSessionId: attention.sideSessionId } : {}
  const task = attention.taskId ? { taskId: attention.taskId } : {}
  switch (attention.kind) {
    case 'permission':
      return {
        kind: 'permission',
        sessionId: attention.sessionId!,
        ...task,
        ...side,
        ...(attention.agentId ? { agentId: attention.agentId } : {}),
        ...(attention.requestId ? { requestId: attention.requestId } : {}),
        ...(attention.actions ? { actions: attention.actions } : {}),
        ...(attention.actionKind ? { actionKind: attention.actionKind } : {}),
        ...(attention.quickOptions ? { quickOptions: attention.quickOptions } : {}),
        ...(attention.parts ? { parts: attention.parts } : {}),
      }
    case 'turn-ended':
      return {
        kind: 'turn-ended',
        sessionId: attention.sessionId!,
        ...task,
        ...side,
        ...(attention.agentId ? { agentId: attention.agentId } : {}),
        ...(attention.changedFiles ? { changedFiles: attention.changedFiles } : {}),
        ...(attention.botId ? { botId: attention.botId } : {}),
        ...(attention.botName ? { botName: attention.botName } : {}),
        ...(attention.requestId ? { requestId: attention.requestId } : {}),
        ...(attention.deliverableCount !== undefined
          ? { deliverableCount: attention.deliverableCount }
          : {}),
        ...(attention.primaryDeliverable
          ? { primaryDeliverable: attention.primaryDeliverable }
          : {}),
        ...(attention.parts ? { parts: attention.parts } : {}),
        ...(attention.inboxItemId ? { inboxItemId: attention.inboxItemId } : {}),
      }
    case 'error':
      return {
        kind: 'error',
        sessionId: attention.sessionId!,
        ...side,
        ...(attention.agentId ? { agentId: attention.agentId } : {}),
      }
    case 'routine-ended':
      return {
        kind: 'routine-ended',
        sessionId: attention.sessionId!,
        ...side,
        ...(attention.agentId ? { agentId: attention.agentId } : {}),
      }
    case 'routine-paused':
      return { kind: 'routine-paused', agentId: attention.agentId! }
    case 'subscription-expiry':
      return attention.expiry!
    case 'plan-limit':
      return {
        kind: 'plan-limit',
        agentId: attention.agentId!,
        ...(attention.limitLevel ? { limitLevel: attention.limitLevel } : {}),
      }
  }
}

/** An unresolved attention entry kept in `open` alongside the timestamp when it occurred. */
interface OpenAttention {
  attention: Attention
  at: number
}

export class Notifier {
  /** Whether the user is at the desktop app; null where the host cannot tell, as the daemon. */
  private present: boolean | null = null
  /** What waits for an answer, by session: the ids the agent host listed. */
  private waiting = new Map<string, Set<string>>()
  /** Sessions by when a request in them last started waiting, the newest last. */
  private order: string[] = []
  /** Per subject, what a device may still need to hear: a request that waits or a recent turn not seen. */
  private readonly open = new Map<string, OpenAttention>()
  /** Per session, all unresolved permission requests keyed by `requestId` (insertion order = oldest first). */
  private readonly openRequests = new Map<string, Map<string, OpenAttention>>()
  /** Per device, what its notification of each subject is about. */
  private readonly told = new Map<string, Map<string, Told>>()
  /** Per device and subject, the notification waiting to merge with a newer one. */
  private readonly queued = new Map<
    string,
    { attention: Attention; occurredAt: number; timer: NodeJS.Timeout }
  >()
  private readonly activities = new Map<string, Activity>()
  private readonly limitScope = new LimitActivityScope()
  // A later step can need attention under the same task id while an earlier push retries.
  private readonly alertJobs = new WeakMap<PushJob, Attention>()
  // Keep account and registration data off the wire, including on retries.
  private readonly limitJobs = new WeakMap<PushJob, LimitRecipient>()
  private readonly activityTimers = new Map<string, NodeJS.Timeout>()
  /** Deferred trailing-edge timers for throttled minor `running` updates. */
  private readonly activityThrottleTimers = new Map<string, NodeJS.Timeout>()
  /** Re-evaluates Live Activities when the earliest timed state (error / ended / limit) expires. */
  private activityExpiryTimer: NodeJS.Timeout | null = null
  /** Per device, the subjects of the device notices it was sent. */
  private readonly noticed = new Map<string, Set<string>>()
  /** Latest host session, error, completion, and limit snapshot driving Live Activities. */
  private hostActivity: HostActivitySnapshot | null = null
  private readonly follows: FollowTracker
  private readonly receipts: ExpiryReceipts
  private expiry?: Attention
  private readonly expiryJobs = new Map<string, Map<string, ExpiryDelivery>>()
  private readonly expiryWithdrawals = new WeakMap<PushJob, ExpiryRecipient>()
  private readonly mergeMs: number
  private readonly runningUpdateMinIntervalMs: number
  private readonly now: () => number

  constructor(private readonly options: NotifierOptions) {
    this.receipts = new ExpiryReceipts(options.userDataPath, 'push')
    this.mergeMs = options.mergeMs ?? MERGE_MS
    this.runningUpdateMinIntervalMs =
      options.runningUpdateMinIntervalMs ?? RUNNING_UPDATE_MIN_INTERVAL_MS
    this.now = options.now ?? (() => Date.now())
    this.follows = new FollowTracker({
      devices: () => this.options.devices(),
      ...(this.options.foreground ? { foreground: (id) => this.options.foreground!(id) } : {}),
      send: (job) => this.options.send(job),
      ...(this.options.cancel ? { cancel: (id, key) => this.options.cancel!(id, key) } : {}),
      ...(this.options.setFollowActive
        ? { setFollowActive: (id, entry) => this.options.setFollowActive!(id, entry) }
        : {}),
      ...(this.options.setFollowEnd
        ? { setFollowEnd: (id, entry) => this.options.setFollowEnd!(id, entry) }
        : {}),
      ...(this.options.clearFollowEnd
        ? { clearFollowEnd: (id, token) => this.options.clearFollowEnd!(id, token) }
        : {}),
      waiting: () => this.waiting,
      waitingAttention: (sessionId) =>
        this.latestOpenRequest(sessionId)?.attention ?? this.open.get(sessionId)?.attention,
      mergeMs: this.mergeMs,
      runningUpdateMinIntervalMs: this.runningUpdateMinIntervalMs,
      now: () => this.now(),
    })
  }

  /** Something needs the user. */
  attention(attention: Attention): void {
    if (attention.kind === 'subscription-expiry') {
      if (!attention.items) return
      this.expiry = attention
      this.expiryChanged()
      return
    }
    const agentScoped = attention.kind === 'routine-paused' || attention.kind === 'plan-limit'
    if (agentScoped ? !attention.agentId : !attention.sessionId) return
    // A turn that ended in front of a local window or an actively foregrounded device was seen there.
    if (attention.kind === 'turn-ended' && !attention.reminder && this.seenInFront(attention)) {
      return
    }
    const now = this.now()
    this.pruneStaleOpen(now)
    const subject = subjectOf(attention)
    if (!agentScoped) this.open.set(subject, { attention, at: now })
    if (attention.kind === 'permission' && !isTaskSubject(subject)) {
      if (attention.requestId) {
        const byReq = this.openRequests.get(subject) ?? new Map<string, OpenAttention>()
        byReq.delete(attention.requestId)
        byReq.set(attention.requestId, { attention, at: now })
        this.openRequests.set(subject, byReq)
      }
      this.order = [...this.order.filter((id) => id !== subject), subject]
    }
    for (const device of this.options.devices()) this.consider(device, subject, attention, now)
    if (attention.kind === 'permission') this.activitiesChanged()
  }

  /** What waits for an answer now, by session; requests answered or withdrawn are gone from it. */
  setWaiting(sessions: Record<string, string[]>): void {
    this.waiting = new Map(
      Object.entries(sessions)
        .filter(([, ids]) => ids.length > 0)
        .map(([sessionId, ids]) => [sessionId, new Set(ids)]),
    )
    this.order = this.order.filter((sessionId) => this.waiting.has(sessionId))
    for (const [sessionId, byReq] of this.openRequests) {
      const liveIds = this.waiting.get(sessionId)
      if (!liveIds) {
        this.openRequests.delete(sessionId)
        continue
      }
      for (const reqId of byReq.keys()) {
        if (!liveIds.has(reqId)) byReq.delete(reqId)
      }
      if (byReq.size === 0) this.openRequests.delete(sessionId)
    }
    for (const [subject, entry] of this.open) {
      if (entry.attention.kind === 'permission' && !this.stillWaiting(entry.attention)) {
        const remaining = this.latestOpenRequest(subject)
        if (remaining) {
          this.open.set(subject, remaining)
        } else {
          this.open.delete(subject)
        }
      }
    }
    for (const [key, queued] of this.queued) {
      if (queued.attention.kind === 'permission' && !this.stillWaiting(queued.attention)) {
        clearTimeout(queued.timer)
        this.queued.delete(key)
      }
    }
    for (const [deviceId, told] of this.told) {
      for (const [subject, what] of told) {
        // Another request of the session may still wait, whose answer finds out it was answered.
        if (what.kind === 'permission' && !isTaskSubject(subject) && !this.waiting.has(subject)) {
          this.withdraw(deviceId, subject, told)
        }
      }
    }
    this.activitiesChanged()
  }

  /** Takes back the notices of tasks that no longer need the user, by the latest snapshot. */
  private settleTasks(): void {
    const tasks = this.hostActivity?.follow?.tasks
    if (!tasks) return
    const settled = (subject: string): boolean =>
      isTaskSubject(subject) && !tasks[subject.slice(TASK_SUBJECT.length)]?.told
    for (const subject of this.open.keys()) {
      if (settled(subject)) this.open.delete(subject)
    }
    for (const [key, queued] of this.queued) {
      if (!settled(subjectOf(queued.attention))) continue
      clearTimeout(queued.timer)
      this.queued.delete(key)
    }
    for (const [deviceId, told] of this.told) {
      for (const subject of told.keys()) {
        if (settled(subject)) this.withdraw(deviceId, subject, told)
      }
    }
  }

  /** A session was seen: its turn's notifications no longer apply. */
  seen(sessionId: string, inboxItemId?: string): void {
    const matches = (a: Attention) =>
      a.kind !== 'permission' && (!inboxItemId || !a.inboxItemId || a.inboxItemId === inboxItemId)
    for (const subject of [sessionId, reminderSubject(sessionId)]) {
      const entry = this.open.get(subject)
      if (entry && matches(entry.attention)) this.open.delete(subject)
      for (const [key, queued] of this.queued) {
        if (subjectOf(queued.attention) === subject && matches(queued.attention)) {
          clearTimeout(queued.timer)
          this.queued.delete(key)
        }
      }
      for (const [deviceId, told] of this.told) {
        const what = told.get(subject)
        if (what && what.kind !== 'permission')
          this.withdraw(deviceId, subject, told, what.inboxItemId ? inboxItemId : undefined)
      }
    }
  }

  /**
   * Whether the user is at the desktop app now. Once they leave, still-waiting requests and
   * recent unseen terminal notices (within `AWAY_CATCHUP_MAX_AGE_MS`) reach held-back devices;
   * older unread turns that finished while the user was working at the host are not replayed.
   */
  setPresent(present: boolean): void {
    const was = this.present
    this.present = present
    if (present) {
      // User returned to the desktop: recompute Live Activities so background `onlyAway` devices end promptly.
      if (was !== true) this.activitiesChanged()
      return
    }
    if (was !== true) return
    this.expiryChanged()
    const now = this.now()
    this.pruneStaleOpen(now)
    for (const [subject, entry] of this.open) {
      const { attention, at } = entry
      if (attention.kind === 'permission') {
        if (!this.stillWaiting(attention)) {
          this.open.delete(subject)
          continue
        }
      } else if (!attention.reminder && now - at > AWAY_CATCHUP_MAX_AGE_MS) {
        // Older unread terminal events happened while the user was at the host; do not replay hours later.
        continue
      }
      for (const device of this.options.devices()) {
        const what = this.told.get(device.id)?.get(subject)
        if (what?.kind === attention.kind && what.requestId === attention.requestId) continue
        this.consider(device, subject, attention, at)
      }
    }
    this.activitiesChanged()
  }

  /** Re-validates a push right before sending to the gateway so stale or resolved notices are dropped. */
  isJobValid(job: PushJob): boolean {
    const device = this.options.devices().find((entry) => entry.id === job.deviceId)
    if (!device || !reachable(device.push)) return false
    // A withdrawal can outlive the registration that received the alert.
    if (job.type === 'background')
      return (
        !job.subject.startsWith('subscription:') ||
        isDeepStrictEqual(this.expiryRecipient(device), this.expiryWithdrawals.get(job))
      )
    if (job.type === 'follow') return this.follows.isJobValid(job)
    if (job.type === 'activity' && job.action === 'end') return true
    const { choices } = device.push
    if (job.type === 'alert') {
      if (this.held(choices)) return false
      const { event } = job
      if (event.kind === 'subscription-expiry') {
        return (
          choices.subscriptionExpiry !== false &&
          !this.options.notifiesItself?.(device.id) &&
          this.expiryDelivery(job, device) !== undefined
        )
      }
      if (event.kind === 'plan-limit') {
        return (
          choices.planLimits === true &&
          !this.options.notifiesItself?.(device.id) &&
          sameRecipient(this.limitJobs.get(job), this.limitRecipient(device, 'alert'))
        )
      }
      if (this.options.notifiesItself?.(device.id)) return false
      if (event.kind === 'device-joined' || event.kind === 'device-request') return choices.device
      const attention = this.alertJobs.get(job)
      if (!attention || !wants(choices, attention)) return false
      if (attention.sessionId && choices.muted.includes(attention.sessionId)) return false
      if (
        (event.kind === 'turn-ended' || event.kind === 'routine-ended') &&
        !isReminderSubject(job.subject) &&
        job.occurredAt !== undefined &&
        this.now() - job.occurredAt > STALE_TURN_ALERT_MS
      )
        return false
      return this.applies(job.subject, attention)
    }
    // `onlyAway` blocks remote push-to-start while the user is at the desktop, but lets an
    // already-active Live Activity (with an update token from the phone) keep updating until done.
    if (this.held(choices) && (job.action === 'start' || !device.push.target?.activity?.update)) {
      return false
    }
    // Suppress remote push-to-start and updates while the foreground app drives the Live Activity locally.
    if (this.options.foreground?.(job.deviceId)) return false
    const allowRich = supportsRichLiveActivity(device.push)
    const supportsV2 = Boolean(
      device.push.target?.activity?.version && device.push.target.activity.version >= 2,
    )
    if (job.payload && job.payload.kind !== 'waiting') {
      if (!supportsV2) return false
      if (job.payload.kind !== 'error' && !allowRich) return false
    }
    const hasFollows = Boolean(device.push.target?.activity?.follows?.length)
    const focusedSessions = this.options.focusedSessions?.(job.deviceId) ?? []
    const recipient = this.limitRecipient(device, 'activity')
    const current = this.pickActivityPayload(
      choices,
      recipient,
      allowRich,
      supportsV2,
      focusedSessions,
      supportsBackgroundActivity(device.push),
      supportsRunningRowsActivity(device.push) && !hasFollows,
    )
    if (!current) return false
    if (job.payload?.kind === 'limit') {
      return (
        job.action === 'update' &&
        current.kind === 'limit' &&
        sameRecipient(this.limitJobs.get(job), recipient) &&
        JSON.stringify(current) === JSON.stringify(job.payload)
      )
    }
    if (job.action === 'start') {
      if (!canStartActivity(current)) return false
      if (job.payload && !canStartActivity(job.payload)) return false
    }
    const isWaitingJob = job.payload ? job.payload.kind === 'waiting' : job.count > 0
    if (isWaitingJob && current.kind !== 'waiting') return false
    return true
  }

  /**
   * Clears `awaitingToken` when `PushSender` confirms a `push-to-start` job was never sent to APNs
   * (e.g., cancelled while queued, signed out, or definitively refused by the gateway), preventing
   * the device from getting stuck waiting for an update token that will never arrive.
   */
  activityStartNotSent(job: PushJob): void {
    if (job.type !== 'activity' || job.action !== 'start') return
    const state = this.activities.get(job.deviceId)
    if (state?.awaitingToken && state.startJob === job) {
      this.activities.delete(job.deviceId)
    }
  }

  /** Tells every device that wants notices about devices, but `except`. */
  deviceNotice(notice: DeviceNotice, except?: string): void {
    for (const device of this.options.devices()) {
      if (device.id === except) continue
      const { push } = device
      if (!reachable(push) || !push.choices.device || this.held(push.choices)) continue
      if (this.options.notifiesItself?.(device.id)) continue
      if (this.options.foreground?.(device.id)) continue
      const { subject, event, title, body } = notice
      // Only a request is withdrawn later; a device that joined stays told.
      if (subject === DEVICE_REQUEST_SUBJECT) {
        const noticed = this.noticed.get(device.id) ?? new Set<string>()
        noticed.add(subject)
        this.noticed.set(device.id, noticed)
      }
      this.options.send({
        deviceId: device.id,
        subject,
        type: 'alert',
        event,
        title,
        body,
        titleTemplate: notice.titleTemplate,
        bodyTemplate: notice.bodyTemplate,
        occurredAt: this.now(),
      })
    }
  }

  /** A device notice no longer applies, as a request answered elsewhere: it is withdrawn. */
  withdrawNotice(subject: string): void {
    for (const [deviceId, noticed] of this.noticed) {
      if (!noticed.delete(subject)) continue
      this.options.send({ deviceId, subject, type: 'background', event: { kind: 'withdraw' } })
    }
  }

  /** A device changed its target or choices: its Live Activity follows. */
  deviceChanged(): void {
    this.expiryChanged()
    this.activitiesChanged()
  }

  /** Clears tracked follow state after a previously deferred `end` push is queued or discarded. */
  followEndSettled(deviceId: string, token: string): void {
    this.follows.endSettled(deviceId, token)
  }

  /** Syncs device Live Activities when the host's running, error, ended, or limit snapshot changes. */
  setActivity(activity: HostActivitySnapshot): void {
    this.hostActivity = this.limitScope.apply(activity, limitOwner(this.options))
    this.settleTasks()
    this.follows.setActivity(this.hostActivity)
    this.scheduleActivityExpiry()
    this.activitiesChanged()
  }

  /** A device was removed: nothing more goes to it. */
  forget(deviceId: string): void {
    this.expiryJobs.delete(deviceId)
    this.told.delete(deviceId)
    this.noticed.delete(deviceId)
    this.activities.delete(deviceId)
    const timer = this.activityTimers.get(deviceId)
    if (timer) clearTimeout(timer)
    this.activityTimers.delete(deviceId)
    this.clearActivityThrottle(deviceId)
    this.follows.forget(deviceId)
    const prefix = `${deviceId}\n`
    for (const [key, queued] of this.queued) {
      if (key.startsWith(prefix)) {
        clearTimeout(queued.timer)
        this.queued.delete(key)
      }
    }
  }

  stop(): void {
    for (const queued of this.queued.values()) clearTimeout(queued.timer)
    this.queued.clear()
    this.expiry = undefined
    this.expiryJobs.clear()
    for (const timer of this.activityTimers.values()) clearTimeout(timer)
    this.activityTimers.clear()
    for (const timer of this.activityThrottleTimers.values()) clearTimeout(timer)
    this.activityThrottleTimers.clear()
    this.follows.stop()
    this.clearActivityExpiry()
  }

  private clearActivityThrottle(deviceId: string): void {
    const timer = this.activityThrottleTimers.get(deviceId)
    if (!timer) return
    clearTimeout(timer)
    this.activityThrottleTimers.delete(deviceId)
  }

  /**
   * Whether the session was genuinely in front of a local desktop window or an actively
   * foregrounded device when `attention` happened (ignoring stale backgrounded device ports
   * kept open by `agent-host` for quick resume).
   */
  private seenInFront(attention: Attention): boolean {
    if (attention.localInFront === true) return true
    if (
      attention.localInFront === undefined &&
      attention.inFront &&
      attention.devices.length === 0
    ) {
      return true
    }
    const sessionId = attention.sideSessionId ?? attention.sessionId
    if (sessionId === undefined) return false
    if (
      attention.devices.some((deviceId) =>
        this.options.foreground
          ? this.options.foreground(deviceId)
          : this.options.showing(deviceId, sessionId),
      )
    ) {
      return true
    }
    return this.options.devices().some((device) => this.options.showing(device.id, sessionId))
  }

  private held(choices: NotificationChoices): boolean {
    return choices.onlyAway && this.present === true
  }

  private pruneStaleOpen(now: number): void {
    for (const [subject, entry] of this.open) {
      if (entry.attention.kind === 'permission' || entry.attention.reminder) continue
      if (now - entry.at > STALE_TURN_ALERT_MS) {
        this.open.delete(subject)
      }
    }
  }

  private limitRecipient(
    device: NotifierDevice & { account?: string | null; registration?: symbol },
    kind: 'alert' | 'activity',
  ): LimitRecipient | undefined {
    const account = limitOwner(this.options)
    if (!account || device.account !== account) return
    if (kind === 'activity' && account !== this.limitScope.account) return
    const { target, web } = device.push
    return {
      account,
      registration: device.registration,
      apns: target?.apns,
      token: target?.apns.token,
      environment: target?.apns.environment,
      web: kind === 'alert' ? web : undefined,
      update: kind === 'activity' ? target?.activity?.update : undefined,
    }
  }

  /** Queues the attention for a device that wants it now. */
  private consider(
    device: NotifierDevice,
    subject: string,
    attention: PendingAttention,
    occurredAt: number,
  ): void {
    const { choices } = device.push
    if (!reachable(device.push) || !wants(choices, attention) || this.held(choices)) return
    if (this.options.notifiesItself?.(device.id)) return
    if (attention.kind === 'plan-limit') {
      const recipient = this.limitRecipient(device, 'alert')
      if (!recipient) return
      attention = { ...attention, recipient }
    }
    const { sessionId } = attention
    if (sessionId !== undefined) {
      if (choices.muted.includes(sessionId)) return
      // Agent-host `front.devices` stays populated while a backgrounded mobile session
      // waits to resume, so only suppress on it when the device is actually foregrounded.
      if (attention.devices.includes(device.id) && this.options.foreground?.(device.id)) return
      if (this.options.showing(device.id, attention.sideSessionId ?? sessionId)) return
    }
    const key = `${device.id}\n${subject}`
    const queued = this.queued.get(key)
    if (queued) clearTimeout(queued.timer)
    const timer = setTimeout(() => {
      this.queued.delete(key)
      if (attention.kind === 'subscription-expiry') {
        void this.deliverExpiry(device.id, attention, occurredAt)
      } else this.deliver(device.id, subject, attention, occurredAt)
    }, this.mergeMs)
    timer.unref?.()
    this.queued.set(key, { attention, occurredAt, timer })
  }

  /** A paired device can outlive its account's connection. Wait for a matching sign-in. */
  private expiryRecipient(device: NotifierDevice): ExpiryRecipient | null {
    const host = this.options.account?.() ?? null
    const account = device.account ?? null
    if (otherAccount({ account }, host) || (account !== null && host === null)) return null
    const { target, web } = device.push
    return {
      host,
      account,
      registration: device.registration,
      apns: target ? { ...target.apns } : undefined,
      web,
    }
  }

  /** A new snapshot invalidates delayed deliveries before any replacement is considered. */
  expiryChanged(): void {
    const attention = this.expiry
    if (!attention) return
    const active = new Map(attention.items!.map((item) => [item.key, item]))
    for (const device of this.options.devices()) {
      const subject = subjectOf(attention)
      const queued = device.id + '\n' + subject
      clearTimeout(this.queued.get(queued)?.timer)
      this.queued.delete(queued)
      const recipient = this.expiryRecipient(device)
      const jobs = this.expiryJobs.get(device.id)
      if (jobs) {
        for (const [tag, delivery] of jobs) {
          if (!isDeepStrictEqual(recipient, delivery.recipient)) {
            jobs.delete(tag)
            this.options.cancel?.(device.id, `tag:${tag}`)
            continue
          }
          const { items, accepted } = delivery
          if (
            wants(device.push.choices, attention) &&
            items.every((item) => {
              const current = active.get(item.key)
              return accepted ? current?.agentId === item.agentId : isDeepStrictEqual(current, item)
            })
          )
            continue
          jobs.delete(tag)
          const withdrawal: PushJob = {
            deviceId: device.id,
            subject: tag,
            type: 'background',
            event: { kind: 'withdraw' },
          }
          this.expiryWithdrawals.set(withdrawal, delivery.recipient)
          this.options.send(withdrawal)
        }
      }
      if (recipient && active.size) this.consider(device, subject, attention, this.now())
    }
  }

  private async deliverExpiry(
    deviceId: string,
    attention: Attention,
    occurredAt: number,
  ): Promise<void> {
    if (!(await this.receipts.ready()) || this.expiry !== attention) return
    const device = this.options.devices().find((entry) => entry.id === deviceId)
    if (
      !device ||
      !reachable(device.push) ||
      this.held(device.push.choices) ||
      !wants(device.push.choices, attention) ||
      this.options.notifiesItself?.(deviceId)
    )
      return
    const recipient = this.expiryRecipient(device)
    if (!recipient) return
    const jobs = this.expiryJobs.get(deviceId) ?? new Map<string, ExpiryDelivery>()
    const pending = new Set(
      [...jobs.values()].flatMap(({ items }) => items.map((item) => item.key)),
    )
    const items = this.receipts
      .unseen(deviceId, attention.items!)
      .filter((item) => !pending.has(item.key))
    if (!items.length) return
    const message = expiryMessage(items, this.options.locale?.() ?? 'en')
    const { kind, key, level, keys, agentId, title, body, titleTemplate, bodyTemplate } = message
    const subject = 'subscription:' + key
    const expiry: ExpiryEvent = { kind, key, level, ...(keys ? { keys } : { agentId }) }
    if (agentId && !items[0]!.anonymous) expiry.route = items[0]!.group
    const job: PushJob = {
      deviceId,
      subject,
      type: 'alert',
      event: pushEvent({ ...attention, expiry }),
      title,
      body,
      titleTemplate,
      bodyTemplate,
      occurredAt,
    }
    jobs.set(subject, { job, items, recipient })
    this.expiryJobs.set(deviceId, jobs)
    this.options.send(job)
  }

  // A replacement profile can inherit the same event key. A late result for the old
  // route must neither remove nor acknowledge its replacement.
  private expiryDelivery(job: PushJob, device?: NotifierDevice): ExpiryDelivery | undefined {
    if (job.type !== 'alert' || job.event.kind !== 'subscription-expiry') return
    const delivery = this.expiryJobs.get(job.deviceId)?.get(job.subject)
    if (delivery?.job !== job) return
    const current = device ?? this.options.devices().find((entry) => entry.id === job.deviceId)
    if (current && isDeepStrictEqual(this.expiryRecipient(current), delivery.recipient))
      return delivery
  }

  /** Release an unsent batch so a later change of presence or preferences can retry it. */
  notSent(job: PushJob): void {
    const delivery = this.expiryDelivery(job)
    if (delivery && !delivery.accepted) this.expiryJobs.get(job.deviceId)?.delete(job.subject)
  }

  /** Queueing, retrying and rejecting a push never write a receipt. */
  accepted(job: PushJob): void {
    const delivery = this.expiryDelivery(job)
    if (!delivery || delivery.accepted) return
    delivery.accepted = true
    void this.receipts
      .accepted(job.deviceId, delivery.items)
      .catch(() => this.options.receiptError?.())
  }

  private deliver(
    deviceId: string,
    subject: string,
    attention: PendingAttention,
    occurredAt: number,
  ): void {
    const device = this.options.devices().find((entry) => entry.id === deviceId)
    if (!device || !reachable(device.push) || this.held(device.push.choices)) return
    if (this.options.notifiesItself?.(deviceId)) return
    const sessionId = attention.sideSessionId ?? attention.sessionId
    if (sessionId !== undefined && this.options.showing(deviceId, sessionId)) {
      return
    }
    if (!this.applies(subject, attention)) return
    if (
      attention.kind === 'plan-limit' &&
      (!wants(device.push.choices, attention) ||
        !sameRecipient(attention.recipient, this.limitRecipient(device, 'alert')))
    ) {
      return
    }
    let told = this.told.get(deviceId)
    if (!told) {
      told = new Map()
      this.told.set(deviceId, told)
    }
    const { kind, requestId, inboxItemId } = attention
    told.set(subject, { kind, requestId, inboxItemId })
    const job: PushJob = {
      deviceId,
      subject,
      type: 'alert',
      event: pushEvent(attention),
      title: attention.title,
      body: attention.body,
      titleTemplate: attention.titleTemplate,
      bodyTemplate: attention.bodyTemplate,
      occurredAt,
    }
    if (attention.recipient) this.limitJobs.set(job, attention.recipient)
    else this.alertJobs.set(job, attention)
    this.options.send(job)
  }

  /** Whether the attention still needs the user: its request waits, or its turn was not seen. */
  private applies(subject: string, attention: Attention): boolean {
    if (attention.kind === 'routine-paused' || attention.kind === 'plan-limit') return true
    if (attention.kind === 'permission') return this.stillWaiting(attention)
    return this.open.get(subject)?.attention === attention
  }

  private stillWaiting(attention: Attention): boolean {
    const subject = subjectOf(attention)
    // Snapshots take a task's notice out of `open` once it no longer needs the user.
    if (isTaskSubject(subject)) return this.open.get(subject)?.attention === attention
    const ids = this.waiting.get(attention.sideSessionId ?? attention.sessionId!)
    if (!ids) return false
    // A routine's request names none: its session waiting is enough.
    return attention.requestId === undefined || ids.has(attention.requestId)
  }

  private withdraw(deviceId: string, subject: string, told: Map<string, Told>, itemId?: string) {
    if (!itemId || told.get(subject)?.inboxItemId === itemId) told.delete(subject)
    // A task goes by its own id: no session has it, so an iPhone's Live Activity of a request that
    // waits in the step's session stays.
    const id = [REMINDER_SUBJECT, TASK_SUBJECT].find((prefix) => subject.startsWith(prefix)) ?? ''
    const sessionId = subject.slice(id.length)
    const event: PushEvent = subject.startsWith('routines:')
      ? { kind: 'withdraw' }
      : { kind: 'withdraw', sessionId, ...(itemId ? { inboxItemId: itemId } : {}) }
    this.options.send({ deviceId, subject, type: 'background', event })
  }

  private clearActivityExpiry(): void {
    if (!this.activityExpiryTimer) return
    clearTimeout(this.activityExpiryTimer)
    this.activityExpiryTimer = null
  }

  /** Returns the latest still-waiting permission attention for `sessionId`, if any. */
  private latestOpenRequest(sessionId: string): OpenAttention | undefined {
    const byReq = this.openRequests.get(sessionId)
    if (!byReq || byReq.size === 0) return undefined
    let latest: OpenAttention | undefined
    for (const entry of byReq.values()) {
      if (this.stillWaiting(entry.attention)) latest = entry
    }
    return latest
  }

  /** Earliest future timestamp at which a timed activity entry expires, or null if none remain. */
  private nextActivityExpiry(now: number): number | null {
    const snap = this.hostActivity
    if (!snap) return null
    let earliest: number | null = null
    const consider = (at: number): void => {
      if (!Number.isFinite(at) || at <= now) return
      if (earliest === null || at < earliest) earliest = at
    }
    for (const item of snap.error) consider(item.endedAt + ERROR_ACTIVITY_MS)
    for (const item of snap.ended) consider(item.endedAt + ENDED_ACTIVITY_MS)
    for (const item of snap.background ?? []) consider(item.endedAt + ENDED_ACTIVITY_MS)
    const limit = snap.limit
    if (limit?.pausedAt !== undefined) {
      const end = Math.min(limit.pausedAt + LIMIT_ACTIVITY_MS, limit.resetsAt ?? Infinity)
      if (end > now) {
        consider(end)
        for (const at of limit.pauseTimes ?? []) consider(at + LIMIT_ACTIVITY_MS)
      }
    }
    return earliest
  }

  /** Schedules a single timer for the earliest upcoming expiry so idle hosts still end activities. */
  private scheduleActivityExpiry(): void {
    this.clearActivityExpiry()
    const now = this.now()
    const earliest = this.nextActivityExpiry(now)
    if (earliest === null) return
    const delay = Math.min(earliest - now, MAX_ACTIVITY_TIMER_MS)
    const timer = setTimeout(() => {
      this.activityExpiryTimer = null
      if (this.now() < earliest) {
        this.scheduleActivityExpiry()
        return
      }
      this.activitiesChanged()
      this.scheduleActivityExpiry()
    }, delay)
    timer.unref?.()
    this.activityExpiryTimer = timer
  }

  /** Each device's Live Activity catches up after a moment, so a burst sends one update. */
  private activitiesChanged(): void {
    const deviceIds = new Set<string>(this.follows.trackedDeviceIds())
    for (const device of this.options.devices()) deviceIds.add(device.id)
    for (const deviceId of deviceIds) {
      this.clearActivityThrottle(deviceId)
      if (this.activityTimers.has(deviceId)) continue
      const timer = setTimeout(() => {
        this.activityTimers.delete(deviceId)
        this.updateActivity(deviceId)
        this.follows.updateDevice(deviceId)
      }, this.mergeMs)
      timer.unref?.()
      this.activityTimers.set(deviceId, timer)
    }
  }

  private pickActivityPayload(
    choices: NotificationChoices,
    recipient: LimitRecipient | undefined,
    allowRich: boolean,
    supportsV2 = allowRich,
    focusedSessions: readonly string[] = [],
    knowsBackground = false,
    allowRunningRows = false,
  ): LiveActivityPayload | null {
    const snap = this.hostActivity
    const now = this.now()
    const isMuted = (sessionId: string): boolean => choices.muted.includes(sessionId)
    const focused = new Set(focusedSessions)

    // P1: waiting permission / question requests (highest priority; supported by all iOS versions).
    if (choices.permission) {
      let count = 0
      for (const [sessionId, ids] of this.waiting) {
        if (!isMuted(sessionId)) count += ids.size
      }
      if (count > 0) {
        const focusedWaiting =
          focusedSessions.find((sessionId) => !isMuted(sessionId) && this.waiting.has(sessionId)) ??
          null
        const latest =
          focusedWaiting ??
          this.order.findLast((sessionId) => !isMuted(sessionId)) ??
          [...this.waiting.keys()].find((sessionId) => !isMuted(sessionId)) ??
          null
        const att = latest
          ? (this.latestOpenRequest(latest)?.attention ?? this.open.get(latest)?.attention)
          : undefined
        const meta = latest ? snap?.waitingMeta[latest] : undefined
        const body = att?.body
        const actionKind: 'execute' | 'edit' | 'review' | 'question' | undefined =
          att?.actionKind ??
          (body === undefined
            ? undefined
            : /^(?:Wants to run|Run)\b/i.test(body)
              ? 'execute'
              : /^(?:Wants to (?:edit|delete|move)|Edit)\b/i.test(body)
                ? 'edit'
                : 'review')
        return {
          kind: 'waiting',
          count,
          sessionId: latest,
          title: att?.title ?? meta?.title ?? null,
          titleTemplate: att?.titleTemplate,
          bodyTemplate: att?.bodyTemplate,
          ...(body ? { body } : {}),
          ...(meta?.agentId
            ? { agentId: meta.agentId }
            : att?.agentId
              ? { agentId: att.agentId }
              : {}),
          ...(att?.requestId ? { requestId: att.requestId } : {}),
          ...(att?.actions ? { actions: att.actions } : {}),
          ...(meta?.since ? { since: meta.since } : {}),
          ...(actionKind ? { actionKind } : {}),
          ...(att?.diffAdded !== undefined ? { diffAdded: att.diffAdded } : {}),
          ...(att?.diffRemoved !== undefined ? { diffRemoved: att.diffRemoved } : {}),
          ...(att?.quickOptions ? { quickOptions: att.quickOptions } : {}),
          ...(att?.parts ? { parts: att.parts } : {}),
        }
      }
    }

    if (!supportsV2 || !snap) return null

    // P2: recent unread error session within the 15-minute window (shown even in needs-you-only mode on v2 devices).
    if (choices.errors) {
      const recentErrors = snap.error.filter(
        (item) => !isMuted(item.sessionId) && now - item.endedAt < ERROR_ACTIVITY_MS,
      )
      const err = recentErrors.find((item) => focused.has(item.sessionId)) ?? recentErrors[0]
      if (err) {
        return {
          kind: 'error',
          sessionId: err.sessionId,
          title: err.title,
          agentId: err.agentId,
          ...(err.body ? { body: err.body, bodyTemplate: err.bodyTemplate } : {}),
          ...(err.exitCode !== undefined ? { exitCode: err.exitCode } : {}),
          ...(err.project ? { project: err.project } : {}),
        }
      }
    }

    if (!allowRich) return null

    // P3: running session (prefer the session the device left from, then its running child, then top-level)
    const activeRunning = snap.running.filter(
      (item) => !isMuted(item.sessionId) && !(knowsBackground && item.waitsOnBackground),
    )
    if (activeRunning.length > 0) {
      const top =
        activeRunning.find((item) => focused.has(item.sessionId)) ??
        activeRunning.find((item) => item.parentId != null && focused.has(item.parentId)) ??
        activeRunning.find((item) => !item.parentId) ??
        activeRunning[0]!
      const grouped =
        allowRunningRows && activeRunning.length > 1
          ? buildRunningRows(activeRunning, snap, focused)
          : null
      return {
        kind: 'running',
        sessionId: top.sessionId,
        title: top.title,
        agentId: top.agentId,
        turnStartedAt: top.turnStartedAt,
        runningCount: activeRunning.length,
        ...(top.body ? { body: top.body, bodyTemplate: top.bodyTemplate } : {}),
        ...(top.phase ? { phase: top.phase } : {}),
        ...(top.activityKind ? { activityKind: top.activityKind } : {}),
        ...(top.plan ? { plan: top.plan } : {}),
        ...(top.project ? { project: top.project } : {}),
        ...(grouped ? { rows: grouped.rows, rowCount: grouped.rowCount } : {}),
      }
    }

    const background = knowsBackground
      ? (snap.background ?? []).filter(
          (item) => !isMuted(item.sessionId) && (item.turnOpen || choices.turnEnded),
        )
      : []

    // P4: recently finished unread turn within the 2-minute window (outranks plan limits). A reply
    // that left background tasks is as new, and says that they still run.
    if (choices.turnEnded) {
      const waiting = new Set(background.filter((item) => !item.turnOpen))
      const recentEnded = [...snap.ended, ...waiting]
        .filter((item) => !isMuted(item.sessionId) && now - item.endedAt < ENDED_ACTIVITY_MS)
        .sort((a, b) => b.endedAt - a.endedAt)
      const done = recentEnded.find((item) => focused.has(item.sessionId)) ?? recentEnded[0]
      if (done) return waiting.has(done) ? backgroundPayload(done) : endedPayload(done)
    }

    // P5: plan limit only when at least one session was paused within the 30-minute window
    if (
      recipient &&
      snap.limit &&
      choices.planLimits !== false &&
      (snap.limit.resetsAt === undefined || snap.limit.resetsAt > now) &&
      snap.limit.pausedAt !== undefined &&
      now - snap.limit.pausedAt < LIMIT_ACTIVITY_MS
    ) {
      const pausedSessions =
        snap.limit.pauseTimes?.filter((at) => now - at < LIMIT_ACTIVITY_MS).length ??
        snap.limit.pausedSessions
      return {
        kind: 'limit',
        agentId: snap.limit.agentId,
        label: snap.limit.label,
        ...(snap.limit.planLabel ? { planLabel: snap.limit.planLabel } : {}),
        ...(snap.limit.resetsAt !== undefined ? { resetsAt: snap.limit.resetsAt } : {}),
        ...(pausedSessions ? { pausedSessions } : {}),
        pausedAt: snap.limit.pausedAt,
      }
    }

    // P6: background tasks of an older reply, for as long as they run
    const left = background.find((item) => focused.has(item.sessionId)) ?? background[0]
    return left ? backgroundPayload(left) : null
  }

  /** Runs `updateActivity` again after a wait, unless something changes before. */
  private updateActivityIn(deviceId: string, waitMs: number): void {
    this.clearActivityThrottle(deviceId)
    const timer = setTimeout(() => {
      this.activityThrottleTimers.delete(deviceId)
      this.updateActivity(deviceId)
    }, waitMs)
    timer.unref?.()
    this.activityThrottleTimers.set(deviceId, timer)
  }

  private updateActivity(deviceId: string): void {
    this.clearActivityThrottle(deviceId)
    const now = this.now()
    const device = this.options.devices().find((entry) => entry.id === deviceId)
    let state = this.activities.get(deviceId)
    if (
      state?.pendingEnd &&
      state.pendingEndAt !== undefined &&
      now - state.pendingEndAt > PENDING_END_TTL_MS
    ) {
      this.activities.delete(deviceId)
      state = undefined
    }
    const target = device?.push.target
    const tokens = target?.activity
    const choices = device?.push.choices
    const enabled = Boolean(target && choices && (tokens?.start || tokens?.update))
    const held = Boolean(choices && this.held(choices))
    const inForeground = Boolean(this.options.foreground?.(deviceId))
    const allowRich = Boolean(device && supportsRichLiveActivity(device.push))
    const supportsV2 = Boolean(target?.activity?.version && target.activity.version >= 2)
    // D1: `onlyAway` blocks remote push-to-start while the user is at the desktop, but does not
    // forcibly end an already-active Live Activity with an update token started from the phone.
    const canKeepWhenHeld = Boolean(tokens?.update)
    const hasFollows = Boolean(tokens?.follows?.length)
    const focusedSessions = this.options.focusedSessions?.(deviceId) ?? []
    const recipient = device && this.limitRecipient(device, 'activity')
    const rawPayload =
      enabled && choices && (!held || canKeepWhenHeld)
        ? this.pickActivityPayload(
            choices,
            recipient,
            allowRich,
            supportsV2,
            focusedSessions,
            Boolean(device && supportsBackgroundActivity(device.push)),
            Boolean(device && supportsRunningRowsActivity(device.push) && !hasFollows),
          )
        : null
    const payload = rawPayload

    if (inForeground) {
      // While foregrounded the app updates the Live Activity locally over the live channel.
      // Suppress remote start/update/end pushes so they never race local writes, and invalidate
      // host dedup state so backgrounding sends a fresh authoritative handover update (or end).
      if (state?.awaitingToken && !tokens?.update) {
        this.activities.set(deviceId, {
          running: Boolean(payload),
          fingerprint: '',
          awaitingToken: true,
          ...(state.startJob ? { startJob: state.startJob } : {}),
          pendingEnd: !payload,
          ...(payload ? {} : { pendingEndAt: state.pendingEndAt ?? now }),
        })
        this.options.cancel?.(deviceId, ACTIVITY_SUBJECT)
        return
      }
      if (state) {
        this.activities.delete(deviceId)
        this.options.cancel?.(deviceId, ACTIVITY_SUBJECT)
      }
      return
    }

    // Once a start was issued or the device reported an update token, treat the lifecycle as active.
    const hasLiveActivity = Boolean(state?.running || state?.awaitingToken || tokens?.update)

    const buildJob = (
      action: 'start' | 'update' | 'end',
      next: LiveActivityPayload | null,
    ): PushJob => ({
      deviceId,
      subject: ACTIVITY_SUBJECT,
      type: 'activity',
      action,
      count: next?.kind === 'waiting' ? next.count : 0,
      sessionId: next && 'sessionId' in next ? (next.sessionId ?? null) : null,
      title: next && 'title' in next ? (next.title ?? null) : null,
      ...(next ? { payload: next } : {}),
    })

    if (payload) {
      if (tokens?.update) {
        this.options.cancel?.(deviceId, activityEndKey(tokens.update))
      }
      const fingerprint = JSON.stringify(payload)
      const urgentKey = activityUrgentKey(payload)
      if (!hasLiveActivity) {
        if (!tokens?.start || !canStartActivity(payload)) {
          return
        }
        const job = buildJob('start', payload)
        // Record awaitingToken before calling send() so a synchronous drop callback can clear it.
        this.activities.set(deviceId, {
          running: true,
          fingerprint,
          urgentKey,
          lastSentAt: now,
          awaitingToken: true,
          startJob: job,
          pendingEnd: false,
        })
        this.options.send(job)
        return
      }
      // A start is still awaiting the device's update token: do not burst duplicate starts.
      if (!tokens?.update) {
        this.activities.set(deviceId, {
          running: true,
          fingerprint: state?.fingerprint ?? fingerprint,
          ...(state?.urgentKey !== undefined ? { urgentKey: state.urgentKey } : {}),
          ...(state?.lastSentAt !== undefined ? { lastSentAt: state.lastSentAt } : {}),
          awaitingToken: true,
          ...(state?.startJob ? { startJob: state.startJob } : {}),
          pendingEnd: false,
        })
        return
      }
      const refreshIn = waitsOnBackground(payload)
        ? (state?.lastSentAt ?? now) + BACKGROUND_REFRESH_MS - now
        : null
      if (
        state?.running &&
        !state.pendingEnd &&
        fingerprint === state.fingerprint &&
        (payload.kind !== 'limit' || sameRecipient(state.limitRecipient, recipient)) &&
        (state.awaitingToken || state.token === tokens.update) &&
        (refreshIn === null || refreshIn > 0)
      ) {
        if (refreshIn !== null) this.updateActivityIn(deviceId, refreshIn)
        if (state.awaitingToken) {
          this.activities.set(deviceId, {
            running: true,
            fingerprint,
            urgentKey,
            lastSentAt: state.lastSentAt ?? now,
            token: tokens.update,
          })
        }
        return
      }
      // Throttle minor in-flight `running` churn (e.g. tool `body`/`phase`/`activityKind` changes)
      // so APNs does not repeatedly bounce the Dynamic Island icon every 1-2 seconds.
      const minorRunningChurn =
        payload.kind === 'running' &&
        Boolean(state?.running) &&
        !state?.pendingEnd &&
        !state?.awaitingToken &&
        state?.token === tokens.update &&
        state?.urgentKey === urgentKey &&
        state?.lastSentAt !== undefined
      if (minorRunningChurn && this.runningUpdateMinIntervalMs > 0) {
        const elapsed = now - state!.lastSentAt!
        if (elapsed < this.runningUpdateMinIntervalMs) {
          const waitMs = this.runningUpdateMinIntervalMs - elapsed
          this.updateActivityIn(deviceId, waitMs)
          return
        }
      }
      const job = buildJob('update', payload)
      const limitRecipient = payload.kind === 'limit' ? recipient : undefined
      if (limitRecipient) this.limitJobs.set(job, limitRecipient)
      this.options.send(job)
      this.activities.set(deviceId, {
        running: true,
        limitRecipient,
        fingerprint,
        urgentKey,
        lastSentAt: now,
        token: tokens.update,
      })
      if (waitsOnBackground(payload)) this.updateActivityIn(deviceId, BACKGROUND_REFRESH_MS)
      return
    }

    if (!hasLiveActivity) return
    if (tokens?.update) {
      this.options.send(buildJob('end', null))
      this.activities.delete(deviceId)
      return
    }
    // State cleared before the device reported an update token: record pendingEnd before
    // cancelling so a synchronous unsent-start callback clears it cleanly, while an already-sent
    // start still ends as soon as the device reports its update token. Also send a best-effort
    // silent withdraw once so suspended iOS apps can dismiss orphan push-to-start islands early.
    const alreadyPendingEnd = Boolean(state?.pendingEnd)
    this.activities.set(deviceId, {
      running: false,
      fingerprint: state?.fingerprint ?? '',
      awaitingToken: true,
      ...(state?.startJob ? { startJob: state.startJob } : {}),
      pendingEnd: true,
      pendingEndAt: state?.pendingEndAt ?? now,
    })
    this.options.cancel?.(deviceId, ACTIVITY_SUBJECT)
    if (!alreadyPendingEnd && target?.apns) {
      this.options.send({
        deviceId,
        subject: ACTIVITY_SUBJECT,
        type: 'background',
        event: { kind: 'withdraw' },
      })
    }
  }
}
