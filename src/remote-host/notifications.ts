// A host's notifications to its devices: what each device set over the channel, kept with it in
// the device file, what the agent host reports through the host's parent, and the notifier and the
// senders between them, the push gateway's for APNs and Web Push's for browsers. Only a host with
// its Ed25519 key has them, since every push is signed.

import type { Locale } from '@shared/locale'
import type { ExpiryAttention } from '@shared/subscription-expiry'
import { readExpiryItems } from '../agent-host/host/subscription-receipts'
import { BOT_NAME_CHARS, isBotId } from '@shared/bots'
import { template, type MessageTemplate, type TemplateValue } from '@shared/message-templates'
import { attentionBackgroundTasks } from '@shared/attention'
import { parseAttentionParts } from '@shared/attention-parts'
import { t } from '@shared/hosts-text'
import type {
  HostActivityBackground,
  HostActivityLimit,
  HostActivityRunning,
  HostActivitySnapshot,
  HostActivityWaitingMeta,
} from '@shared/host-control'
import { addLogSecret } from '@shared/log/process-log'
import type { PairedDevice } from '@shared/remote/device'
import type { HostAttention } from '@shared/remote/host-admin'
import type { DiscoveryRequestEvent } from '@shared/remote/discovery'
import { isAccountId } from '@shared/remote/protocol'
import {
  DEFAULT_CHOICES,
  encodeSealed,
  pushTag,
  type DevicePush,
  type LiveQuickOption,
  type LiveQuickOptions,
  type LiveQuickOptionStyle,
  type NotificationsState,
  type NotificationsUpdate,
  type PushActions,
  type PushPrimaryDeliverable,
} from '@shared/remote/push'
import type { RelayKey } from '@shared/remote/relay'
import { MAX_WITHDRAWN, type NotificationsWithdrawn } from '@shared/remote/web-push'
import { cutText } from '@shared/whole-text'
import type { LogFn } from '../agent-host/storage'
import { publicKeyBytes, type DeviceStore } from './devices'
import {
  DEVICE_REQUEST_SUBJECT,
  Notifier,
  type Attention,
  type AttentionKind,
  type NotifierDevice,
  type PushJob,
} from './notifier'
import { PushSender, type PushSenderOptions, type PushTokenKind } from './push-sender'
import { isUsableSubscription, openWebPushSecrets, storeWebPush } from './web-push'
import { WebPushSender } from './web-push-sender'

export interface DeviceNotificationsOptions {
  userDataPath?: string
  locale?(): Locale
  account?(): string | null
  devices: DeviceStore
  key: RelayKey
  hostId: string
  /** The push gateway's origin. */
  url: string
  hostName(): string
  token(): string | null
  /** Whether the device shows the session in front now. */
  showing(deviceId: string, sessionId: string): boolean
  /** Whether the device is connected and in the foreground, as a browser's page in view. */
  foreground(deviceId: string): boolean
  /** Sessions the device last showed in front (retained while backgrounded) for Live Activity focus. */
  focusedSessions?(deviceId: string): readonly string[]
  /** Sends a message to the device's connected sessions, if it has any. */
  tell(deviceId: string, message: NotificationsWithdrawn): void
  /** The key browsers' subscriptions are sealed with in the device file. */
  storeKey: Uint8Array
  log: LogFn
  fetch?: typeof fetch
  mergeMs?: number
  retry?: PushSenderOptions['retry']
}

const KINDS: readonly string[] = [
  'permission',
  'turn-ended',
  'error',
  'routine-ended',
  'routine-paused',
  'plan-limit',
  'subscription-expiry',
] satisfies AttentionKind[]

const MAX_TEXT = 4000
const MAX_FRONT_DEVICES = 1000

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200

function parseAnswer(value: unknown): { optionId: string; label: string } | null {
  if (typeof value !== 'object' || value === null) return null
  const { optionId, name } = value as Record<string, unknown>
  return isId(optionId) && typeof name === 'string' && name.length > 0 && name.length <= 200
    ? { optionId, label: name }
    : null
}

const ACTION_KINDS = new Set(['execute', 'edit', 'review', 'question'])
const OPTION_STYLES = new Set<LiveQuickOptionStyle>(['normal', 'recommended', 'allow', 'deny'])

/** 校验跨进程传入的灵动岛快捷选项，严格限制最多 3 项并防御超长字符串。 */
function parseQuickOptions(value: unknown): LiveQuickOptions | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (raw.target !== 'question' && raw.target !== 'permission') return null
  const rawItems = Array.isArray(raw.items) ? raw.items : []
  const items: LiveQuickOption[] = []
  for (const entry of rawItems.slice(0, 3)) {
    if (typeof entry !== 'object' || entry === null) continue
    const item = entry as Record<string, unknown>
    if (!isId(item.id) || typeof item.label !== 'string') continue
    const label = cutText(item.label.trim(), 80)
    if (!label) continue
    const style =
      typeof item.style === 'string' && OPTION_STYLES.has(item.style as LiveQuickOptionStyle)
        ? (item.style as LiveQuickOptionStyle)
        : 'normal'
    items.push({ id: item.id, label, style })
  }
  const total =
    typeof raw.total === 'number' && Number.isInteger(raw.total) && raw.total >= items.length
      ? raw.total
      : items.length
  const questionCount =
    typeof raw.questionCount === 'number' &&
    Number.isInteger(raw.questionCount) &&
    raw.questionCount >= 1
      ? raw.questionCount
      : 1
  const multiSelect = raw.multiSelect === true
  if (items.length === 0 && total === 0 && questionCount <= 1) return null
  return { target: raw.target, total, questionCount, multiSelect, items }
}

const TEMPLATE_KEY =
  /^(attention|joined|notice|planLimitNotice|planWindow|planWindowInText|routines|tasks|turnFailure)\.[a-zA-Z0-9._]{1,100}$/
// A failed turn's line says what happened, with why, and why may name a reason of its own.
const MAX_TEMPLATE_DEPTH = 3

function readTemplate(value: unknown, depth = 0): MessageTemplate | undefined {
  if (!value || typeof value !== 'object' || depth > MAX_TEMPLATE_DEPTH) return
  const { key, params } = value as Record<string, unknown>
  if (typeof key !== 'string' || !TEMPLATE_KEY.test(key)) return
  if (params === undefined) return template(key as MessageTemplate['key'])
  if (!params || typeof params !== 'object' || Array.isArray(params)) return
  const entries = Object.entries(params).map(
    ([name, item]) => [name, readParam(item, depth)] as const,
  )
  if (
    entries.length > 8 ||
    entries.some(([name, item]) => !/^[a-zA-Z]{1,40}$/.test(name) || item === undefined)
  )
    return
  return template(
    key as MessageTemplate['key'],
    Object.fromEntries(entries) as Record<string, TemplateValue>,
  )
}

function readParam(value: unknown, depth: number): TemplateValue | undefined {
  if (typeof value === 'object') return readTemplate(value, depth + 1)
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  return typeof value === 'string' && value.length <= MAX_TEXT ? value : undefined
}

/**
 * An attention message from the host's parent, as the remote host reads it; null when it is not
 * one. The parent passes on the agent host's, so it is checked like any message across processes.
 */
export function parseAttention(value: unknown): Attention | null {
  if (typeof value !== 'object' || value === null) return null
  const {
    kind,
    sessionId,
    agentId,
    changedFiles,
    botId,
    botName,
    requestId,
    deliverableCount,
    primaryDeliverable,
    level,
    key,
    title,
    body,
    request,
    front,
    reminder,
    parts,
  } = value as Record<string, unknown>
  if (typeof kind !== 'string' || !KINDS.includes(kind)) return null
  if (typeof title !== 'string' || typeof body !== 'string') return null
  if (title.length > MAX_TEXT || body.length > MAX_TEXT) return null
  const attention: Attention = {
    kind: kind as AttentionKind,
    titleTemplate: readTemplate((value as Record<string, unknown>).titleTemplate),
    bodyTemplate: readTemplate((value as Record<string, unknown>).bodyTemplate),
    title,
    body,
    inFront: false,
    devices: [],
  }
  if (kind === 'subscription-expiry') {
    const items = readExpiryItems(value as ExpiryAttention)
    if (!items) return null
    return { kind, items, title: '', body: '', devices: [], inFront: false }
  }
  if (kind === 'routine-paused' || kind === 'plan-limit') {
    if (!isId(agentId)) return null
    attention.agentId = agentId
    if (kind === 'plan-limit') {
      if (isId(key)) attention.limitKey = key
      if (level === 'near') attention.limitLevel = 'warning'
      else if (level === 'reached' || level === 'reset') attention.limitLevel = level
    }
  } else {
    if (!isId(sessionId)) return null
    attention.sessionId = sessionId
    if (kind === 'turn-ended' && typeof reminder === 'object' && reminder !== null) {
      attention.reminder = true
    }
    if (isId(agentId)) attention.agentId = agentId
    if (
      typeof changedFiles === 'number' &&
      Number.isInteger(changedFiles) &&
      changedFiles > 0 &&
      changedFiles <= 10_000
    ) {
      attention.changedFiles = changedFiles
    }
    if (kind === 'turn-ended') {
      if (isBotId(botId)) attention.botId = botId
      if (typeof botName === 'string' && botName.trim().length > 0) {
        attention.botName = botName.trim().slice(0, BOT_NAME_CHARS)
      }
      if (isId(requestId)) attention.requestId = requestId
      if (
        typeof deliverableCount === 'number' &&
        Number.isInteger(deliverableCount) &&
        deliverableCount >= 0 &&
        deliverableCount <= 1_000
      ) {
        attention.deliverableCount = deliverableCount
      }
      const parsedPrimary = parsePrimaryDeliverable(primaryDeliverable)
      if (parsedPrimary) attention.primaryDeliverable = parsedPrimary
    }
    const background = attentionBackgroundTasks(value as HostAttention)
    if (background > 0) attention.body = t('push.stillRunning', { count: background, body })
    const made = parseAttentionParts(parts)
    if (made && (made.kind === 'turn-ended' ? kind === 'turn-ended' : kind === 'permission')) {
      attention.parts = made
    }
  }
  if (kind === 'permission' && typeof request === 'object' && request !== null) {
    const { id, allow, deny, actionKind, quickOptions, diffAdded, diffRemoved } = request as Record<
      string,
      unknown
    >
    if (isId(id)) {
      attention.requestId = id
      const allowed = parseAnswer(allow)
      if (allowed) {
        const denied = parseAnswer(deny)
        const actions: PushActions = { allow: allowed, ...(denied ? { deny: denied } : {}) }
        attention.actions = actions
      }
      if (typeof actionKind === 'string' && ACTION_KINDS.has(actionKind)) {
        attention.actionKind = actionKind as 'execute' | 'edit' | 'review' | 'question'
      }
      const parsedQuick = parseQuickOptions(quickOptions)
      if (parsedQuick) attention.quickOptions = parsedQuick
      if (typeof diffAdded === 'number' && Number.isInteger(diffAdded) && diffAdded >= 0) {
        attention.diffAdded = diffAdded
      }
      if (typeof diffRemoved === 'number' && Number.isInteger(diffRemoved) && diffRemoved >= 0) {
        attention.diffRemoved = diffRemoved
      }
    }
  }
  if (typeof front === 'object' && front !== null) {
    const { any, local, devices } = front as Record<string, unknown>
    attention.inFront = any === true
    if (typeof local === 'boolean') attention.localInFront = local
    if (Array.isArray(devices)) {
      attention.devices = devices.slice(0, MAX_FRONT_DEVICES).filter(isId)
    }
  }
  return attention
}

function parsePrimaryDeliverable(value: unknown): PushPrimaryDeliverable | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const o = value as Record<string, unknown>
  if (o.kind !== 'artifact' && o.kind !== 'file') return null
  if (typeof o.title !== 'string' || o.title.trim().length === 0) return null
  const title = o.title.trim().slice(0, 120)
  const where = o.hostId === null || isId(o.hostId) ? { hostId: o.hostId } : {}
  if (o.kind === 'artifact') {
    if (o.artifactId !== undefined && !isId(o.artifactId)) return null
    return {
      kind: 'artifact',
      title,
      ...(typeof o.artifactId === 'string' ? { artifactId: o.artifactId } : {}),
      ...where,
    }
  }
  return { kind: 'file', title, ...where }
}

/** What waits for an answer by session, as the parent passes it on; null when it is not that. */
export function parseWaiting(value: unknown): Record<string, string[]> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const waiting: Record<string, string[]> = {}
  for (const [sessionId, ids] of Object.entries(value)) {
    if (!isId(sessionId) || !Array.isArray(ids) || !ids.every(isId)) return null
    waiting[sessionId] = ids
  }
  return waiting
}

/** 校验并解析父进程转发的主机实时活动快照，防御跨进程非法字段。 */
export function parseHostActivity(value: unknown): HostActivitySnapshot | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (!Array.isArray(raw.running) || !Array.isArray(raw.error) || !Array.isArray(raw.ended)) {
    return null
  }
  const running: HostActivityRunning[] = []
  for (const item of raw.running.slice(0, 50)) {
    if (typeof item !== 'object' || item === null) continue
    const r = item as Record<string, unknown>
    if (
      !isId(r.sessionId) ||
      !isId(r.agentId) ||
      typeof r.title !== 'string' ||
      typeof r.turnStartedAt !== 'number'
    ) {
      continue
    }
    const planRaw =
      typeof r.plan === 'object' && r.plan !== null ? (r.plan as Record<string, unknown>) : null
    const plan =
      planRaw &&
      typeof planRaw.done === 'number' &&
      typeof planRaw.total === 'number' &&
      planRaw.total > 0
        ? {
            done: planRaw.done,
            total: planRaw.total,
            ...(typeof planRaw.current === 'string' && planRaw.current
              ? { current: cutText(planRaw.current, 200) }
              : {}),
            ...(typeof planRaw.lastCompleted === 'string' && planRaw.lastCompleted
              ? { lastCompleted: cutText(planRaw.lastCompleted, 200) }
              : {}),
          }
        : undefined
    running.push({
      sessionId: r.sessionId,
      agentId: r.agentId,
      title: cutText(r.title, 200),
      turnStartedAt: r.turnStartedAt,
      ...(typeof r.project === 'string' && r.project ? { project: cutText(r.project, 120) } : {}),
      ...(typeof r.body === 'string' && r.body
        ? { body: cutText(r.body, 300), bodyTemplate: readTemplate(r.bodyTemplate) }
        : {}),
      ...(typeof r.phase === 'string' && r.phase ? { phase: cutText(r.phase, 40) } : {}),
      ...(typeof r.activityKind === 'string' && r.activityKind
        ? { activityKind: r.activityKind.slice(0, 40) }
        : {}),
      ...(plan ? { plan } : {}),
      ...(typeof r.parentId === 'string' || r.parentId === null ? { parentId: r.parentId } : {}),
      ...(r.waitsOnBackground === true ? { waitsOnBackground: true as const } : {}),
    })
  }
  const parseRecent = (arr: unknown[]): HostActivityBackground[] => {
    const out: HostActivityBackground[] = []
    for (const item of arr.slice(0, 10)) {
      if (typeof item !== 'object' || item === null) continue
      const r = item as Record<string, unknown>
      if (
        !isId(r.sessionId) ||
        !isId(r.agentId) ||
        typeof r.title !== 'string' ||
        typeof r.endedAt !== 'number'
      ) {
        continue
      }
      out.push({
        sessionId: r.sessionId,
        agentId: r.agentId,
        title: cutText(r.title, 200),
        endedAt: r.endedAt,
        ...(typeof r.body === 'string' && r.body
          ? { body: cutText(r.body, 300), bodyTemplate: readTemplate(r.bodyTemplate) }
          : {}),
        ...(typeof r.project === 'string' && r.project ? { project: cutText(r.project, 120) } : {}),
        ...(typeof r.workedMs === 'number' && Number.isFinite(r.workedMs) && r.workedMs >= 0
          ? { workedMs: r.workedMs }
          : {}),
        ...(typeof r.changedFiles === 'number' &&
        Number.isInteger(r.changedFiles) &&
        r.changedFiles > 0
          ? { changedFiles: r.changedFiles }
          : {}),
        ...(typeof r.exitCode === 'number' && Number.isInteger(r.exitCode)
          ? { exitCode: r.exitCode }
          : {}),
        ...(typeof r.backgroundTasks === 'number' &&
        Number.isInteger(r.backgroundTasks) &&
        r.backgroundTasks > 0
          ? { backgroundTasks: r.backgroundTasks }
          : {}),
        ...(r.turnOpen === true ? { turnOpen: true as const } : {}),
      })
    }
    return out
  }
  let limit: HostActivityLimit | null = null
  if (typeof raw.limit === 'object' && raw.limit !== null) {
    const l = raw.limit as Record<string, unknown>
    if (isId(l.agentId) && typeof l.label === 'string' && l.label) {
      limit = {
        ...(isAccountId(l.limitAccount) ? { limitAccount: l.limitAccount } : {}),
        agentId: l.agentId,
        label: cutText(l.label, 60),
        ...(typeof l.planLabel === 'string' && l.planLabel
          ? { planLabel: cutText(l.planLabel, 80) }
          : {}),
        ...(typeof l.resetsAt === 'number' ? { resetsAt: l.resetsAt } : {}),
        ...(typeof l.pausedSessions === 'number' && l.pausedSessions > 0
          ? { pausedSessions: l.pausedSessions }
          : {}),
        ...(typeof l.pausedAt === 'number' && Number.isFinite(l.pausedAt) && l.pausedAt >= 0
          ? { pausedAt: l.pausedAt }
          : {}),
      }
      const { pausedAt, pausedSessions } = limit
      if (
        pausedAt !== undefined &&
        Array.isArray(l.pauseTimes) &&
        l.pauseTimes.length === pausedSessions &&
        l.pauseTimes.includes(pausedAt) &&
        l.pauseTimes.every((at) => Number.isFinite(at) && at >= 0 && at <= pausedAt)
      ) {
        limit.pauseTimes = l.pauseTimes
      }
    }
  }
  const waitingMeta: Record<string, HostActivityWaitingMeta> = {}
  if (
    typeof raw.waitingMeta === 'object' &&
    raw.waitingMeta !== null &&
    !Array.isArray(raw.waitingMeta)
  ) {
    for (const [sid, val] of Object.entries(raw.waitingMeta as Record<string, unknown>)) {
      if (!isId(sid) || typeof val !== 'object' || val === null) continue
      const m = val as Record<string, unknown>
      if (!isId(m.agentId) || typeof m.title !== 'string' || typeof m.since !== 'number') continue
      waitingMeta[sid] = {
        agentId: m.agentId,
        title: cutText(m.title, 200),
        since: m.since,
        ...(typeof m.project === 'string' && m.project ? { project: cutText(m.project, 120) } : {}),
      }
    }
  }
  return {
    running,
    error: parseRecent(raw.error),
    ended: parseRecent(raw.ended),
    ...(Array.isArray(raw.background) ? { background: parseRecent(raw.background) } : {}),
    limit,
    waitingMeta,
  }
}

export class DeviceNotifications {
  private readonly notifier: Notifier
  private readonly sender: PushSender
  private readonly webSender: WebPushSender
  private readonly registrations = new Map<string, symbol>()
  private readonly publicKey: string
  /**
   * Per browser, the tags of its notifications withdrawn since one of the same subject was sent,
   * by subject, oldest first. A push cannot withdraw a notification, so the page closes these.
   */
  private readonly withdrawn = new Map<string, Map<string, string>>()
  /** The discovery request the devices were told of, told once however often it changes. */
  private toldRequest: number | null = null

  constructor(private readonly options: DeviceNotificationsOptions) {
    const { devices } = options
    this.publicKey = encodeSealed(options.key.publicKey)
    this.sender = new PushSender({
      url: options.url,
      key: options.key,
      hostId: options.hostId,
      hostName: options.hostName,
      token: options.token,
      device: (id) => {
        const device = devices.get(id)
        const push = devices.push(id)
        return device && push ? { publicKey: device.publicKey, push } : null
      },
      unregistered: (deviceId, token, value) => void this.unregistered(deviceId, token, value),
      shouldSend: (job) => this.notifier.isJobValid(job),
      accepted: (job) => this.notifier.accepted(job),
      notSent: (job) => {
        if (!devices.push(job.deviceId)?.web) this.notifier.notSent(job)
      },
      locale: options.locale,
      activityStartNotSent: (job) => this.notifier.activityStartNotSent(job),
      log: options.log,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.retry ? { retry: options.retry } : {}),
    })
    this.webSender = new WebPushSender({
      notSent: (job) => {
        if (!devices.push(job.deviceId)?.target) this.notifier.notSent(job)
      },
      shouldSend: (job) => this.notifier.isJobValid(job),
      accepted: (job) => this.notifier.accepted(job),
      locale: options.locale,
      key: options.key,
      hostId: options.hostId,
      hostName: options.hostName,
      device: (id) => {
        const device = devices.get(id)
        const push = devices.push(id)
        return device && push?.web
          ? { publicKey: device.publicKey, web: push.web, details: push.choices.details }
          : null
      },
      secrets: (deviceId, web) => openWebPushSecrets(web, deviceId, options.storeKey),
      gone: (deviceId, endpoint) => void this.webGone(deviceId, endpoint),
      log: options.log,
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.retry ? { retry: options.retry } : {}),
    })
    this.notifier = new Notifier({
      userDataPath: options.userDataPath,
      locale: options.locale,
      account: options.account,
      receiptError: () => options.log('warn', 'Could not record subscription notifications'),
      devices: () =>
        devices.list().flatMap((device): NotifierDevice[] => {
          const push = devices.push(device.id)
          if (!push) return []
          const { id, account } = device
          return [{ id, account, push, registration: this.registrations.get(id) }]
        }),
      showing: options.showing,
      // A browser's page in view shows what the host tells it; Web Push is for a page in the
      // background or closed, which then shows none of its own.
      notifiesItself: (deviceId) => {
        const push = devices.push(deviceId)
        return Boolean(push?.web && !push.target && options.foreground(deviceId))
      },
      foreground: options.foreground,
      ...(options.focusedSessions ? { focusedSessions: options.focusedSessions } : {}),
      send: (job) => {
        const spentUpdateToken =
          job.type === 'activity' && job.action === 'end'
            ? devices.push(job.deviceId)?.target?.activity?.update
            : undefined
        this.sender.send(job)
        this.sendWeb(job)
        // An ended activity's token is spent; only clear the exact token handed to the end push.
        if (spentUpdateToken) {
          void this.dropActivityToken(job.deviceId, spentUpdateToken)
        }
      },
      cancel: (deviceId, key) => this.sender.cancel(deviceId, key),
      ...(options.mergeMs === undefined ? {} : { mergeMs: options.mergeMs }),
    })
  }

  /** What `notifications.get` answers the device. */
  state(deviceId: string): NotificationsState {
    const push = this.options.devices.push(deviceId)
    const target = push?.target
    const withdrawn = this.withdrawn.get(deviceId)
    return {
      choices: { ...DEFAULT_CHOICES, ...push?.choices },
      target: {
        apns: Boolean(target),
        activityStart: Boolean(target?.activity?.start),
        activityUpdate: Boolean(target?.activity?.update),
        ...(target?.activity?.version === undefined
          ? {}
          : { activityVersion: target.activity.version }),
        activityKey: Boolean(target?.activity?.key),
      },
      web: push?.web
        ? { endpoint: push.web.endpoint, withdrawn: withdrawn ? [...withdrawn.values()] : [] }
        : null,
      signedIn: this.options.token() !== null,
      host: { id: this.options.hostId, key: this.publicKey },
    }
  }

  /**
   * `notifications.set`: the device's new target, subscription or choices, kept with it; null when
   * the device is gone, `invalid` for a subscription whose keys are not ones.
   */
  async update(
    deviceId: string,
    update: NotificationsUpdate,
  ): Promise<NotificationsState | 'invalid' | null> {
    const { devices } = this.options
    const before = devices.push(deviceId)
    // Each explicit registration has its own identity, even when the token is reused.
    let target = before?.target ?? null
    if (update.target !== undefined) {
      target = update.target ? { ...update.target, apns: { ...update.target.apns } } : null
    }
    for (const token of [target?.apns.token, target?.activity?.start, target?.activity?.update]) {
      if (token) addLogSecret(token)
    }
    let web = before?.web
    if (update.web === null) web = undefined
    else if (update.web) {
      if (!isUsableSubscription(update.web)) return 'invalid'
      const { endpoint, auth, vapid } = update.web
      for (const secret of [endpoint, auth, vapid.privateKey]) addLogSecret(secret)
      web = storeWebPush(update.web, deviceId, this.options.storeKey)
    }
    // A new subscription shows none of the old one's notifications.
    if (web?.endpoint !== before?.web?.endpoint) this.withdrawn.delete(deviceId)
    const next: DevicePush = {
      target,
      ...(web ? { web } : {}),
      choices: { ...DEFAULT_CHOICES, ...before?.choices, ...update.choices },
    }
    // Re-registering the same token supersedes in-flight expiry jobs before the write flushes.
    if (update.target || (before?.target && !target) || web !== before?.web) {
      this.registrations.set(deviceId, Symbol())
    }
    if (!(await devices.setPush(deviceId, next))) return null
    this.notifier.deviceChanged()
    return this.state(deviceId)
  }

  attention(attention: Attention): void {
    this.notifier.attention(attention)
  }

  setWaiting(sessions: Record<string, string[]>): void {
    this.notifier.setWaiting(sessions)
  }

  setActivity(activity: HostActivitySnapshot): void {
    this.notifier.setActivity(activity)
  }

  seen(sessionId: string): void {
    this.notifier.seen(sessionId)
  }

  setPresent(present: boolean): void {
    this.notifier.setPresent(present)
  }

  /** Re-evaluates device Live Activities when a device's foreground or connection state changes. */
  deviceChanged(): void {
    this.notifier.deviceChanged()
  }

  accountChanged(): void {
    this.notifier.expiryChanged()
  }

  /** A device of the account asks to be added, which the devices hear until it ends. */
  discoveryChanged({ requestId, request }: DiscoveryRequestEvent): void {
    if (request.state === 'closed') {
      if (this.toldRequest !== requestId) return
      this.toldRequest = null
      this.notifier.withdrawNotice(DEVICE_REQUEST_SUBJECT)
      return
    }
    if (this.toldRequest === requestId) return
    this.toldRequest = requestId
    const host = this.options.hostName()
    this.notifier.deviceNotice({
      subject: DEVICE_REQUEST_SUBJECT,
      event: { kind: 'device-request', requestId },
      title: t('push.deviceRequestTitle', { device: request.device.name, host }),
      body: t('push.deviceRequestBody'),
      titleTemplate: template('push.deviceRequestTitle', { device: request.device.name, host }),
      bodyTemplate: template('push.deviceRequestBody'),
    })
  }

  /** A device joined: every other device hears it. */
  deviceJoined(device: PairedDevice): void {
    const host = this.options.hostName()
    this.notifier.deviceNotice(
      {
        subject: `device-joined:${device.id}`,
        event: { kind: 'device-joined', deviceId: device.id },
        title: t('push.deviceJoinedTitle', { device: device.name, host }),
        body: t('push.deviceJoinedBody'),
        titleTemplate: template('push.deviceJoinedTitle', { device: device.name, host }),
        bodyTemplate: template('push.deviceJoinedBody'),
      },
      device.id,
    )
  }

  /** A device was removed, and its notifications with it. */
  forget(deviceId: string): void {
    this.notifier.forget(deviceId)
    this.registrations.delete(deviceId)
    this.withdrawn.delete(deviceId)
  }

  stop(): void {
    this.notifier.stop()
    this.sender.stop()
    this.webSender.stop()
  }

  /**
   * A job for a browser: an alert goes as Web Push. Discovery approval requests are excluded from
   * Web Push because only the host computer and paired native mobile apps can approve them. A
   * withdrawal cannot be silent in browsers, so its tag is kept for the page to close when open.
   */
  private sendWeb(job: PushJob): void {
    if (job.type === 'activity' || job.subject === DEVICE_REQUEST_SUBJECT) return
    if (!this.options.devices.push(job.deviceId)?.web) return
    const kept = this.withdrawn.get(job.deviceId)
    if (job.type === 'alert') {
      kept?.delete(job.subject)
      this.webSender.send(job)
      return
    }
    void this.withdraw(job.deviceId, job.subject)
  }

  private async withdraw(deviceId: string, subject: string): Promise<void> {
    const key = publicKeyBytes(this.options.devices.get(deviceId)?.publicKey)
    if (!key) return
    const tag = await pushTag(key, this.options.hostId, subject)
    const kept = this.withdrawn.get(deviceId) ?? new Map<string, string>()
    kept.delete(subject)
    kept.set(subject, tag)
    for (const oldest of kept.keys()) {
      if (kept.size <= MAX_WITHDRAWN) break
      kept.delete(oldest)
    }
    this.withdrawn.set(deviceId, kept)
    this.options.tell(deviceId, { type: 'notifications.withdrawn', tags: [tag] })
  }

  /** The push service dropped the subscription: the browser hears nothing until it sends one. */
  private async webGone(deviceId: string, endpoint: string): Promise<void> {
    const { devices } = this.options
    const push = devices.push(deviceId)
    if (push?.web?.endpoint !== endpoint) return
    await devices.setPush(deviceId, { target: push.target, choices: push.choices })
    this.withdrawn.delete(deviceId)
    this.notifier.deviceChanged()
  }

  private async unregistered(
    deviceId: string,
    token: PushTokenKind,
    tokenValue?: string,
  ): Promise<void> {
    const { devices } = this.options
    const push = devices.push(deviceId)
    if (!push?.target) return
    // Ignore stale 410s from an older token that has already been replaced.
    if (token === 'device' && tokenValue && push.target.apns.token !== tokenValue) return
    if (token === 'activity-start' && tokenValue && push.target.activity?.start !== tokenValue) {
      return
    }
    if (token === 'activity-update' && tokenValue && push.target.activity?.update !== tokenValue) {
      return
    }
    // A dead device token ends every push to it; a dead activity token only that activity's.
    const target =
      token === 'device'
        ? null
        : withoutEmptyActivity({
            ...push.target,
            activity: {
              ...push.target.activity,
              ...(token === 'activity-start' ? { start: undefined } : { update: undefined }),
            },
          })
    await devices.setPush(deviceId, { ...push, target })
    this.notifier.deviceChanged()
  }

  private async dropActivityToken(deviceId: string, spentToken?: string): Promise<void> {
    const { devices } = this.options
    const push = devices.push(deviceId)
    const current = push?.target?.activity?.update
    if (!push?.target || !current || (spentToken && current !== spentToken)) return
    const target = withoutEmptyActivity({
      ...push.target,
      activity: { ...push.target.activity, update: undefined },
    })
    await devices.setPush(deviceId, { ...push, target })
  }
}

/** A target without the Live Activity tokens that are gone, preserving capability metadata. */
function withoutEmptyActivity(target: NonNullable<DevicePush['target']>): DevicePush['target'] {
  const start = target.activity?.start
  const update = target.activity?.update
  const version = target.activity?.version
  const key = target.activity?.key
  const { apns } = target
  if (!start && !update && version === undefined && key === undefined) return { apns }
  return {
    apns,
    activity: {
      ...(start ? { start } : {}),
      ...(update ? { update } : {}),
      ...(version === undefined ? {} : { version }),
      ...(key === undefined ? {} : { key }),
    },
  }
}
