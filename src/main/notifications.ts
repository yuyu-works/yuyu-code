import { Notification, type BrowserWindow } from 'electron'
import type { Locale } from '@shared/locale'
import {
  expiryHostName,
  expiryKey,
  isExpiryKey,
  type ExpiryAttention,
  type ExpiryItem,
} from '@shared/subscription-expiry'
import { ExpiryReceipts, readExpiryItems } from '../agent-host/host/subscription-receipts'
import { planAccountKeys } from '@shared/plan-accounts'
import { acrossComputers, isCalendarDay, type AgentSubscription } from '@shared/agent-subscription'
import { toTrayHostAgent } from './tray-host-agents'
import type { AgentHost } from './agent-host'
import type { HostSessions } from './host-sessions'
import { expiryMessage } from '../agent-host/subscription-notices'
import type { HostEvent } from '@shared/agent-host'
import { hidesText } from '@shared/hidden-text'
import type { HostToMain } from '@shared/host-control'
import type { DiscoveryRequestEvent } from '@shared/remote/discovery'
import {
  attentionBackgroundTasks,
  attentionNotice,
  attentionReminder,
  attentionSetting,
  attentionSoundScenario,
  attentionTarget,
  attentionText,
} from '@shared/attention'
import {
  isPlayableNotificationSoundPreset,
  resolveNotificationSound,
  resolveTestNotificationSoundTarget,
  type NotificationSoundPreset,
  type NotificationSoundScenario,
} from '@shared/notification-sounds'
import { pluginNoticeShown } from '@shared/plugin-notice-choices'
import type { HostAttention } from '@shared/remote/host-admin'
import type { SettingsFile } from '@shared/settings'
import { sendCommand, sendEvent } from './events'
import { t } from './i18n'
import { liveContents } from './live-contents'
import { createLogger } from './log'
import { notificationSoundPlayer } from './notification-sound'
import type { PluginNoticeWords } from './plugin-system'
import { appFocused, currentWindow } from './window'

const log = createLogger('notifications')

type Attention = Extract<HostToMain, { type: 'host:attention' }>

/** Another host whose attention this computer shows, named in its notification. */
export interface AttentionHost {
  id: string
  name: string
}

// Held so a notification is not garbage collected before it is clicked; one per session, or per
// agent of a host for a pause, so a newer notice replaces the older one instead of stacking.
const shown = new Map<string, Notification>()

export type ThemeSoundResolver = (scenario: NotificationSoundScenario) => Promise<string | null>

let themeSoundResolver: ThemeSoundResolver | null = null

/** Registers a lookup for active theme-supplied notification audio files. */
export function configureThemeSoundResolver(resolver: ThemeSoundResolver | null): void {
  themeSoundResolver = resolver
}

/** Plays the theme sound (when provided) or built-in preset for a notification scenario. */
export function playScenarioSound(
  scenario: NotificationSoundScenario,
  settings: SettingsFile,
  options?: { focused?: boolean; bypassTiming?: boolean },
): void {
  const focused = options?.focused ?? appFocused()
  const preset = resolveNotificationSound(settings.notifications, scenario, {
    focused,
    bypassTiming: options?.bypassTiming,
  })
  if (!preset) return
  const resolver = themeSoundResolver
  if (!resolver) {
    void notificationSoundPlayer.play(preset)
    return
  }
  void resolver(scenario)
    .then(async (themeFile) => {
      if (themeFile && (await notificationSoundPlayer.playFile(themeFile))) return
      await notificationSoundPlayer.play(preset)
    })
    .catch(() => {
      void notificationSoundPlayer.play(preset)
    })
}

/** Plays a sound picked for one kind of notice, when Kettu's sounds are on and it is time for one. */
function playOwnSound(
  sound: NotificationSoundPreset,
  settings: SettingsFile,
  focused: boolean,
): void {
  const { sounds, ...rest } = settings.notifications
  const own = { ...rest, sounds: { ...sounds, turnEnded: sound } }
  const preset = resolveNotificationSound(own, 'turnEnded', { focused })
  if (preset) void notificationSoundPlayer.play(preset)
}

/**
 * Plays the scenario sound for an attention event if its category switch, master sound switch,
 * trigger timing, and scenario preset all allow it.
 */
export function playAttentionSound(
  message: Attention | HostAttention,
  settings: SettingsFile,
  options?: { focused?: boolean },
): void {
  if (!attentionTarget(message)) return
  if (!settings.notifications[attentionSetting(message)]) return
  playScenarioSound(attentionSoundScenario(message), settings, options)
}

/**
 * Plays an immediate Settings preview sound: uses the active theme/mix audio file for `scenario`
 * when configured, falling back to the built-in preset chime.
 */
export async function previewNotificationSound(
  preset: NotificationSoundPreset,
  scenario?: NotificationSoundScenario,
): Promise<boolean> {
  if (!isPlayableNotificationSoundPreset(preset)) {
    return notificationSoundPlayer.preview(preset)
  }
  const resolver = scenario ? themeSoundResolver : null
  if (resolver && scenario) {
    try {
      const themeFile = await resolver(scenario)
      if (themeFile && (await notificationSoundPlayer.playFile(themeFile, { preview: true }))) {
        return true
      }
    } catch {
      // Fall back to the built-in preview preset below.
    }
  }
  return notificationSoundPlayer.preview(preset)
}

/**
 * Returns the focused main app window when it is alive and can render in-app UI, or null when
 * focus is outside the app or on an auxiliary panel (e.g. detached DevTools or the tray panel).
 */
function focusedAppWindow(): BrowserWindow | null {
  if (!appFocused()) return null
  const window = currentWindow()
  return liveContents(window) ? window : null
}

/**
 * An OS notification for what needs the user, on this computer or on another host, shown whenever
 * no main app window is focused (including when focus is on an auxiliary panel such as detached
 * DevTools or the tray panel). A request that can be allowed once offers that and Open; clicking
 * it, or Open, opens its session, as does Allow once when the answer cannot be sent. While one of
 * the app's main windows is focused, a session's turn goes to that window instead, which shows it
 * unless the session is on screen.
 */
export function notifyAttention(
  message: Attention | HostAttention,
  settings: SettingsFile,
  allowOnce: (sessionId: string, requestId: string, optionId: string) => boolean,
  host: AttentionHost | null = null,
  multipleHosts = false,
  presented?: (ok: boolean) => void,
): boolean {
  const target = attentionTarget(message, host?.id)
  if (!target) {
    log.warn('Ignored a malformed attention message')
    return false
  }
  if (!settings.notifications[attentionSetting(message)]) return false
  const expiry = message.kind === 'subscription-expiry'
  const missingDirectory =
    host &&
    message.kind === 'permission' &&
    message.allowOnce &&
    message.sideSessionId === undefined &&
    !message.allowOnce.targetInTitle &&
    (!message.parts || message.parts.kind === 'run')
  const title = host
    ? t('notifications.onHost', {
        host: expiry ? expiryHostName(host.name) : host.name,
        title: missingDirectory
          ? t('notifications.directoryUnknown', { title: message.title })
          : message.title,
      })
    : message.title
  const command =
    target.command.kind === 'open-subscription' && !multipleHosts
      ? { ...target.command, hostId: host?.id ?? null }
      : target.command
  const window = focusedAppWindow()
  if (window) {
    if (command.kind === 'open-subscription') {
      sendEvent(liveContents(window), 'app:command', {
        ...command,
        notice: attentionText({ ...message, title }),
      })
      presented?.(true)
      return true
    }
    // Suppress focused toast and sound when the user is actively viewing the originating side chat.
    if (
      'sideSessionId' in message &&
      typeof message.sideSessionId === 'string' &&
      message.front?.local
    ) {
      return false
    }
    const notice = attentionNotice(message, title, host?.id)
    if (notice) sendEvent(liveContents(window), 'app:attention', notice)
    playScenarioSound(attentionSoundScenario(message), settings, { focused: true })
    return Boolean(notice)
  }
  if (!expiry) playScenarioSound(attentionSoundScenario(message), settings, { focused: false })
  if (!Notification.isSupported()) return false

  const key = expiry && host ? `${host.id}:${target.key}` : target.key
  const reminder = attentionReminder(message)
  const text = attentionText({ ...message, title })
  const answer =
    message.kind === 'permission' &&
    message.sideSessionId === undefined &&
    !text.body.split('\n').some(hidesText)
      ? validAnswer(message.allowOnce)
      : null
  const background = attentionBackgroundTasks(message)
  shown.get(key)?.close()
  const notification = new Notification({
    title: text.title,
    // First, since the system cuts a long body at its end.
    body:
      background > 0
        ? t('notifications.stillRunning', { count: background, body: text.body })
        : text.body,
    // Use the OS channel for expiry sounds so system Focus also silences them.
    silent:
      !expiry ||
      !resolveNotificationSound(settings.notifications, attentionSoundScenario(message), {
        focused: false,
      }),
    ...(answer
      ? {
          actions: [
            { type: 'button' as const, text: t('notifications.allowOnce') },
            { type: 'button' as const, text: t('notifications.open') },
          ],
        }
      : reminder
        ? {
            actions: [
              { type: 'button' as const, text: t('notifications.open') },
              { type: 'button' as const, text: t('notifications.remindAgain') },
            ],
          }
        : {}),
  })
  const forget = (): void => {
    if (shown.get(key) === notification) shown.delete(key)
  }
  if (presented) notification.on('show', () => presented(true))
  notification.on('click', () => {
    presented?.(true)
    forget()
    sendCommand(command)
  })
  notification.on('action', (details) => {
    forget()
    if (reminder && details.actionIndex === 1 && command.kind === 'open-session') {
      const { sessionId, hostId } = command
      sendCommand({
        kind: 'snooze-reminder',
        sessionId,
        ...(hostId ? { hostId } : {}),
        reminder,
        title,
      })
      return
    }
    const allowed =
      details.actionIndex === 0 &&
      answer !== null &&
      message.kind === 'permission' &&
      allowOnce(message.sessionId, answer.requestId, answer.optionId)
    if (!allowed) sendCommand(command)
  })
  notification.on('close', () => {
    presented?.(false)
    forget()
  })
  notification.on('failed', (_, error) => {
    presented?.(false)
    forget()
    log.warn(expiry ? 'Subscription notification failed' : `Notification failed: ${error}`)
  })
  shown.set(key, notification)
  notification.show()
  return true
}

/** A session's reminder was handled or put off, on whichever computer: its notification goes. */
export function closeReminder(sessionId: string, hostId: string | null = null): void {
  const key = `reminder:${sessionId}`
  shown.get(hostId === null ? key : `${hostId}:${key}`)?.close()
}

/** Another computer said what became of one of its reminders. */
export function closeRemoteReminder(hostId: string, event: unknown): void {
  const { type, reminder } = (event ?? {}) as Partial<
    Extract<HostEvent, { type: 'reminder.changed' }>
  >
  if (type !== 'reminder.changed' || !reminder || reminder.status === 'due') return
  closeReminder(reminder.sessionId, hostId)
}

/** The request a notification may allow once, when the host sent one that reads as one. */
function validAnswer(value: unknown): { requestId: string; optionId: string } | null {
  if (typeof value !== 'object' || value === null) return null
  const { requestId, optionId } = value as Record<string, unknown>
  return typeof requestId === 'string' &&
    typeof optionId === 'string' &&
    requestId.length > 0 &&
    optionId.length > 0 &&
    requestId.length <= 200 &&
    optionId.length <= 200
    ? { requestId, optionId }
    : null
}

let discovery: { requestId: number; notification: Notification } | null = null
/** The request last notified, which its later events do not notify again. */
let notifiedRequest: number | null = null

/**
 * A device of the account asks to be added: an OS notification while no main app window is
 * focused, whose click shows the window that asks the owner. It goes once the request ends.
 */
export function notifyDiscovery(
  event: DiscoveryRequestEvent,
  settings: SettingsFile,
  show: () => void,
): void {
  if (event.request.state !== 'confirm') {
    if (discovery?.requestId === event.requestId) {
      discovery.notification.close()
      discovery = null
    }
    // The remote host counts from 1 again once it restarts, which ends its open request too.
    if (notifiedRequest === event.requestId) notifiedRequest = null
    return
  }
  // The same request again, now that its device confirmed the code, is no new notice, even when
  // the first one was dismissed, failed, or already seen in a focused window.
  if (notifiedRequest === event.requestId || event.request.approved) return
  notifiedRequest = event.requestId
  if (focusedAppWindow()) {
    playScenarioSound('approval', settings, { focused: true })
    return
  }
  playScenarioSound('approval', settings, { focused: false })
  if (!Notification.isSupported()) return
  discovery?.notification.close()
  const notification = new Notification({
    title: t('notifications.discoveryTitle'),
    body: t('notifications.discoveryBody', { name: event.request.device.name }),
    silent: true,
  })
  const forget = (): void => {
    if (discovery?.notification === notification) discovery = null
  }
  notification.on('click', () => {
    forget()
    show()
  })
  notification.on('close', forget)
  notification.on('failed', (_, error) => {
    forget()
    log.warn(`Notification failed: ${error}`)
  })
  discovery = { requestId: event.requestId, notification }
  notification.show()
}

/**
 * A device joined this computer: an OS notification, focused or not, with Remove; Remove and its
 * click both do `ask`, the device's page with its remove confirmation, as removing asks first.
 */
export function notifyJoined(
  device: { id: string; name: string },
  hostName: string,
  settings: SettingsFile,
  ask: () => void,
): void {
  playScenarioSound('turnEnded', settings, { focused: appFocused() })
  if (!Notification.isSupported()) return
  const key = `joined:${device.id}`
  shown.get(key)?.close()
  const notification = new Notification({
    title: t('notifications.joinedTitle', { name: device.name, host: hostName }),
    body: t('notifications.joinedBody'),
    silent: true,
    actions: [{ type: 'button' as const, text: t('notifications.remove') }],
  })
  const forget = (): void => {
    if (shown.get(key) === notification) shown.delete(key)
  }
  notification.on('click', () => {
    forget()
    ask()
  })
  notification.on('action', () => {
    forget()
    ask()
  })
  notification.on('close', forget)
  notification.on('failed', (_, error) => {
    forget()
    log.warn(`Notification failed: ${error}`)
  })
  shown.set(key, notification)
  notification.show()
}

/**
 * A notice of Kettu's own, such as its update, as an OS notification while no main app window is
 * focused; a newer one of the same key replaces it, and its click does `open`.
 */
export function notifyNotice(
  key: string,
  words: { title: string; body: string },
  settings: SettingsFile,
  open: () => void,
): void {
  if (focusedAppWindow()) {
    playScenarioSound('turnEnded', settings, { focused: true })
    return
  }
  playScenarioSound('turnEnded', settings, { focused: false })
  if (!Notification.isSupported()) return
  shown.get(key)?.close()
  const notification = new Notification({ ...words, silent: true })
  const forget = (): void => {
    if (shown.get(key) === notification) shown.delete(key)
  }
  notification.on('click', () => {
    forget()
    open()
  })
  notification.on('close', forget)
  notification.on('failed', (_, error) => {
    forget()
    log.warn(`Notification failed: ${error}`)
  })
  shown.set(key, notification)
  notification.show()
}

/**
 * A plugin's notification, under its name, shown focused or not since nothing in the window says
 * it; null while the user keeps plugins' notifications, or those of its kind, away.
 */
export function notifyPlugin(
  words: PluginNoticeWords,
  settings: SettingsFile,
  done: { clicked(): void; closed(): void },
): Notification | null {
  const focused = appFocused()
  const how = pluginNoticeShown(settings, words.kind, focused)
  if (!how) return null
  if (how.sound === undefined) playScenarioSound('turnEnded', settings, { focused })
  else playOwnSound(how.sound, settings, focused)
  const { plugin, title, body } = words
  const notification = new Notification({
    title: t('notifications.fromPlugin', { plugin, title }),
    body,
    silent: true,
  })
  notification.on('click', done.clicked)
  notification.on('close', done.closed)
  notification.on('failed', (_, error) => {
    done.closed()
    log.warn(`Notification failed: ${error}`)
  })
  notification.show()
  return notification
}

/** How long a plan limit notice another host also says counts as the same one. */
const REPEAT_MS = 30 * 60_000

/**
 * Every host signed in to an account says its plan limit notices, and two agents may share an
 * account across hosts; this computer says each window's notice once.
 */
export class RepeatedNotices {
  private readonly seen = new Map<string, { receivedAt: number; observedAt?: number }>()

  repeated(message: HostAttention, now = Date.now()): boolean {
    if (message.kind !== 'plan-limit' || typeof message.key !== 'string') return false
    for (const [key, { receivedAt }] of this.seen) {
      if (now - receivedAt >= REPEAT_MS) this.seen.delete(key)
    }
    const key = `${message.key}:${message.level}`
    if (this.seen.has(key)) return true
    const observedAt = Number.isFinite(message.observedAt) ? message.observedAt : undefined
    // A reset starts a new period for this window. Only reaching the limit again
    // makes another reset distinct from a second host's copy.
    if (message.level === 'reset') {
      this.seen.delete(`${message.key}:near`)
      this.seen.delete(`${message.key}:reached`)
    } else if (message.level === 'reached') {
      // A host delays exhaustion notices, so one from the previous period can arrive late.
      const resetKey = `${message.key}:reset`
      const resetAt = this.seen.get(resetKey)?.observedAt
      if (resetAt !== undefined && observedAt !== undefined && observedAt < resetAt) return true
      this.seen.delete(resetKey)
    }
    this.seen.set(key, { receivedAt: now, observedAt })
    return false
  }
}

/** A sample from Settings › Notifications, shown even while a window is focused. */
export function notifyTest(settings: SettingsFile): boolean {
  if (!Notification.isSupported()) return false
  const target = resolveTestNotificationSoundTarget(settings.notifications)
  if (target) void previewNotificationSound(target.preset, target.scenario)
  const notification = new Notification({
    title: t('notifications.testTitle'),
    body: t('notifications.testBody'),
    silent: true,
  })
  notification.on('failed', (_, error) => log.warn(`Test notification failed: ${error}`))
  notification.show()
  return true
}

/** Host snapshots can overlap. Filter the individual reminders before choosing the click target. */
export class DesktopExpiry {
  private readonly receipts: ExpiryReceipts
  private readonly sources = new Map<
    string | null,
    { host: AttentionHost | null; items: ExpiryItem[] }
  >()
  private timer?: NodeJS.Timeout
  private revision = 0
  private readonly pending = new Set<string>()
  private readonly recoveries = new Map<string, Set<string>>()
  private profiles?: () => Promise<unknown[]>

  constructor(
    folder: string,
    private readonly settings: () => SettingsFile,
    private readonly locale: () => Locale,
  ) {
    this.receipts = new ExpiryReceipts(folder, 'desktop')
  }

  // A host that knows a later renewal or an explicit opt-in may have no alert of its own.
  connect(
    local: Pick<AgentHost, 'agentStatuses'>,
    remote: Pick<HostSessions, 'openHosts' | 'call'>,
  ): void {
    this.profiles = async () => {
      const other = remote.openHosts()
      if (!other.length) return []
      const reads = [
        local.agentStatuses(),
        ...other.map((id) => remote.call(id, 'agents.list', undefined)),
      ]
      const found: unknown[] = []
      const done = Promise.allSettled(
        reads.map(async (read) => {
          const agents = await read
          if (Array.isArray(agents)) found.push(...agents)
        }),
      )
      // An offline computer cannot hold up a local reminder.
      let timeout: NodeJS.Timeout | undefined
      await Promise.race([
        done,
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, 1000)
        }),
      ])
      clearTimeout(timeout)
      return found
    }
  }

  receive(message: ExpiryAttention, host: AttentionHost | null): void {
    const items = readExpiryItems(message)
    if (!items) return
    const id = host?.id ?? null
    const previous = this.sources.get(id)
    // Only a replacement snapshot can confirm recovery. Losing the connection cannot.
    // Keep transitions even when the next refusal arrives before the debounce expires.
    const retired = new Set(
      Array.isArray(message.recovered) ? message.recovered.filter(isExpiryKey) : [],
    )
    if (previous) {
      const current = new Set(items.filter((item) => !item.soon).map((item) => item.key))
      for (const item of previous.items) {
        if (!item.soon && !current.has(item.key)) retired.add(item.group)
      }
    }
    if (retired.size) {
      const others = new Set<string>()
      for (const source of this.sources.values()) {
        if (source === previous) continue
        for (const peer of source.items) if (!peer.soon) others.add(peer.group)
      }
      for (const group of retired) this.recoveries.set(group, others)
    }
    this.sources.set(id, { host, items })
    this.changed()
  }

  ended(hostId: string): void {
    if (this.sources.delete(hostId)) this.changed()
  }

  changed(): void {
    this.revision++
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      void this.flush().catch(() => log.warn('Could not record a subscription notification'))
    }, 250)
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer)
    const revision = this.revision
    if (!this.settings().notifications.subscriptionExpiry || !(await this.receipts.ready())) return
    if (!this.sources.size && !this.recoveries.size) return
    const accounts = desktopAccounts((await this.profiles?.()) ?? [])
    if (revision !== this.revision) return
    const recovered: string[] = []
    for (const [group, peers] of this.recoveries) {
      const account = accounts.of(group)
      if (![...peers].some((peer) => accounts.of(peer) === account)) {
        recovered.push(expiryKey(account, 'stopped'))
      }
    }
    this.recoveries.clear()
    if (recovered.length) await this.receipts.rearm('desktop', recovered)
    const settings = this.settings()
    if (revision !== this.revision || !settings.notifications.subscriptionExpiry) return

    // Only receipts use the cross-host identity. Keep the source's original fingerprint
    // for checking the account on click, even if that host knows only the email alias.
    const routes = new Map<ExpiryItem, { item: ExpiryItem; host: AttentionHost | null }>()
    for (const { host, items } of this.sources.values()) {
      for (const item of items) {
        const normalized = accounts.normalize(item)
        if (normalized) routes.set(normalized, { item, host })
      }
    }
    const items = this.receipts
      .unseen('desktop', [...routes.keys()])
      .filter((item) => !this.pending.has(item.key))
    if (!items.length) return
    const selected = items.map((item) => routes.get(item)!)
    const origins = new Set(selected.map(({ host }) => host))
    const host = origins.size === 1 ? selected[0]!.host : null
    const message = expiryMessage(
      selected.map(({ item }) => item),
      this.locale(),
    )
    const shown = Promise.withResolvers<boolean>()
    for (const item of items) this.pending.add(item.key)
    try {
      if (!notifyAttention(message, settings, () => false, host, origins.size > 1, shown.resolve))
        return
      if (await shown.promise) await this.receipts.accepted('desktop', items)
    } finally {
      for (const item of items) this.pending.delete(item.key)
    }
  }
}

function desktopAccounts(profiles: unknown[]) {
  const agents = profiles.flatMap((raw) => {
    const agent = toTrayHostAgent(raw)
    if (!agent || agent.officialDisabled) return []
    const status = raw as {
      subscription?: AgentSubscription
      disabled?: boolean
      registered?: boolean
    }
    const sub = status.subscription
    if (status.disabled || status.registered === false || !sub || typeof sub.renews !== 'boolean')
      return []
    if (
      sub.date &&
      (!isCalendarDay(sub.date.day) ||
        !['user', 'exact', 'estimated'].includes(sub.date.source) ||
        (sub.date.checkedAt !== undefined && !Number.isFinite(sub.date.checkedAt)))
    )
      return []
    return [{ ...agent, subscription: sub }]
  })
  const keys = planAccountKeys(agents)
  const known = new Map<string, AgentSubscription[]>()
  const aliases = new Map<string, string>()
  for (const agent of agents) {
    const key = keys.of(agent)
    if (!key) continue
    const group = expiryKey('profile', key)
    for (const alias of keys.aliases(key)) aliases.set(expiryKey('profile', alias), group)
    known.set(group, [...(known.get(group) ?? []), agent.subscription])
  }
  const of = (group: string) => aliases.get(group) ?? group
  function normalize(item: ExpiryItem): ExpiryItem | undefined {
    const group = of(item.group)
    const { soon } = item
    // Hosts count their own refusals independently. The desktop remembers one active
    // stop per account until every source that reported it has recovered.
    if (!soon) return { ...item, group, key: expiryKey(group, 'stopped') }
    const all = known.get(group)
    if (all) {
      if (all.some((sub) => sub.stopped)) return
      const best = acrossComputers([...all, { date: soon.date, renews: false }])!
      if (best.renews || best.date?.day !== soon.date.day) return
    }
    if (group === item.group) return item
    const weekKey = expiryKey(group, soon.date.day, 7)
    const key = item.key === soon.weekKey ? weekKey : expiryKey(group, soon.date.day, 1)
    return { ...item, group, key, soon: { ...soon, weekKey } }
  }
  return { of, normalize }
}
