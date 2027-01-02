import type { HostParams } from './agent-host'

// The panes a split view shows at most, before deduplication.
const SHOWN_SESSIONS = 9
export const SESSION_ID_CHARS = 256

const isSessionId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= SESSION_ID_CHARS

/** Also validate before a background device's list is replaced with an empty one. */
export function parseShownSessions(params: unknown): HostParams<'sessions.show'> | string {
  if (!params || typeof params !== 'object' || Array.isArray(params))
    return 'params must be an object'
  const { sessionIds, focused, opened, reminders } = params as Record<string, unknown>
  if (!Array.isArray(sessionIds)) return 'sessionIds must be a list'
  if (sessionIds.length > SHOWN_SESSIONS) return `sessionIds holds more than ${SHOWN_SESSIONS}`
  if (focused !== undefined && typeof focused !== 'boolean') return 'focused must be a boolean'
  if (reminders !== undefined && typeof reminders !== 'boolean')
    return 'reminders must be a boolean'
  if (opened !== undefined && !(Array.isArray(opened) && opened.length <= SHOWN_SESSIONS)) {
    return `opened must be a list of at most ${SHOWN_SESSIONS}`
  }
  if (!sessionIds.every(isSessionId) || opened?.every(isSessionId) === false) {
    return `sessionId must be a string of 1 to ${SESSION_ID_CHARS} characters`
  }
  return {
    sessionIds: [...sessionIds],
    ...(focused !== undefined ? { focused } : {}),
    ...(opened !== undefined ? { opened: [...opened] } : {}),
    ...(reminders !== undefined ? { reminders } : {}),
  }
}

/**
 * What one host hears of the sessions a window shows, `own` being those of that host. With none in
 * view at all, `focused` tells a window that is hidden from one that shows another page.
 */
export function shownOnHost(
  own: string[],
  { sessionIds, focused, opened, reminders }: HostParams<'sessions.show'>,
): HostParams<'sessions.show'> {
  return {
    sessionIds: own,
    ...(focused !== undefined && (own.length > 0 || sessionIds.length === 0) ? { focused } : {}),
    ...(opened !== undefined && own.length > 0
      ? { opened: opened.filter((id) => own.includes(id)) }
      : {}),
    ...(reminders !== undefined && own.length > 0 ? { reminders } : {}),
  }
}

/**
 * Tracks foreground `sessions.show` synchronization with local and remote hosts.
 *
 * Key invariants:
 * - Sending clears the acknowledged key until the `sessions.show` RPC resolves, so an in-flight or
 *   failed switch never suppresses switching back and a transient disconnect never blocks retries.
 * - While a request is in flight, identical non-forced syncs are coalesced, except when a visible
 *   session became unread (which must re-send immediately to beat race conditions).
 * - Out-of-order completions from superseded requests are ignored via a monotonic sequence number.
 */
export interface FrontSessionsSyncInput {
  sessionIds: string[]
  key: string
  unreadSessionIds?: readonly string[]
  /** Those the user opened just now, which the host has to hear of even when it shows them. */
  openedSessionIds?: readonly string[]
  force?: boolean
  send: (sessionIds: string[]) => Promise<unknown>
  onClearUnread?: (sessionIds: readonly string[]) => void
}

export class FrontSessionsTracker {
  private acknowledgedKey: string | null = ''
  private inFlightKey: string | null = null
  private seq = 0

  sync(input: FrontSessionsSyncInput): boolean {
    const unread = input.unreadSessionIds ?? []
    const hasUnread = unread.length > 0
    const shouldSend =
      input.force === true ||
      hasUnread ||
      (input.openedSessionIds?.length ?? 0) > 0 ||
      (input.key !== this.acknowledgedKey && input.key !== this.inFlightKey)
    if (!shouldSend) return false

    if (hasUnread) {
      input.onClearUnread?.(unread)
    }

    const seq = ++this.seq
    this.acknowledgedKey = null
    this.inFlightKey = input.key
    void input.send(input.sessionIds).then(
      () => {
        if (seq !== this.seq) return
        this.acknowledgedKey = input.key
        this.inFlightKey = null
      },
      () => {
        if (seq !== this.seq) return
        this.inFlightKey = null
      },
    )
    return true
  }

  reset(): void {
    this.acknowledgedKey = null
    this.inFlightKey = null
    this.seq++
  }
}

export interface OpenedBotInput {
  botId: string | null
  /** Session ID of the shown chat, or null when blank, loading, or absent. */
  chat: string | null
  /** Open chat ID currently shown on `botId`, even while blank (`chat === null`). */
  chatId?: string | null
  /** Whether this Bot's chats had already been loaded. */
  read: boolean
  /** Whether `chatId` is still an open (unarchived) chat on `botId`. */
  hasOpenChat?: (botId: string, chatId: string) => boolean
}

export interface OpenedSessionsInput {
  /** The sessions in view. */
  shown: readonly string[]
  /** Those of every pane, the ones folded for lack of room included. */
  held: readonly string[]
  /** The session of the pane in focus. */
  focused: string | null
  /** The app changed the view itself, such as when it restores the last one. */
  automatic?: boolean
  /** Current Bot workbench state, so loaded/fallback chat transitions do not count as opened. */
  bot?: OpenedBotInput
}

export interface ShownBotView {
  botId: string | null
  chat: string | null
  /** Open chat ID shown on `botId`, even when blank (`chat === null`). */
  chatId?: string | null
  /** Whether this Bot's chats had already been loaded. */
  read: boolean
}

/**
 * Whether a Bot's chat came into view automatically rather than from a user click: either the Bot's
 * chat list just loaded while its page was open, or the previously shown chat disappeared and the
 * page fell back to another chat.
 */
export function botChatAutoRevealed(
  previous: ShownBotView,
  next: Pick<ShownBotView, 'botId' | 'chat'> & { previousChatStillOpen?: boolean },
): boolean {
  if (next.botId === null || next.chat === null || previous.botId !== next.botId) return false
  if (previous.chat === null && !previous.read) return true
  return (
    previous.chatId != null && next.chat !== previous.chat && next.previousChatStillOpen === false
  )
}

/**
 * Tells a session the user opened from one that only came into view: a restored layout, a pane
 * that unfolds as the window grows, or a Bot chat that loaded or fell back automatically. A window
 * that hides must not report, so that its return opens nothing.
 */
export class OpenedSessionsTracker {
  private shown = new Set<string>()
  private held = new Set<string>()
  /** Opened in a pane that is not in view yet. */
  private readonly pending = new Set<string>()
  private lastBot: ShownBotView = { botId: null, chat: null, chatId: null, read: false }

  note({ shown, held, focused, automatic = false, bot }: OpenedSessionsInput): string[] {
    let autoBotChat: string | null = null
    if (bot) {
      const previousChatStillOpen =
        this.lastBot.botId !== null &&
        this.lastBot.chatId != null &&
        bot.botId === this.lastBot.botId &&
        bot.hasOpenChat !== undefined
          ? bot.hasOpenChat(bot.botId, this.lastBot.chatId)
          : undefined
      if (
        botChatAutoRevealed(this.lastBot, {
          botId: bot.botId,
          chat: bot.chat,
          previousChatStillOpen,
        })
      ) {
        autoBotChat = bot.chat
      }
      this.lastBot = {
        botId: bot.botId,
        chat: bot.chat,
        chatId: bot.chatId ?? null,
        read: bot.read,
      }
    }
    const all = new Set([...held, ...shown])
    for (const id of this.pending) if (!all.has(id)) this.pending.delete(id)
    if (automatic) {
      this.shown = all
      this.held = all
      return []
    }
    for (const id of all) if (!this.held.has(id)) this.pending.add(id)
    const opened = shown.filter(
      (id) => this.pending.has(id) || (id === focused && !this.shown.has(id)),
    )
    for (const id of opened) this.pending.delete(id)
    this.shown = new Set(shown)
    this.held = all
    return autoBotChat ? opened.filter((id) => id !== autoBotChat) : opened
  }
}

/** Input for syncing the active Bot workbench (`bots.show`) across local and paired hosts. */
export interface FrontBotSyncInput {
  hostId: string | null
  botId: string | null
  chatSessionId: string | null
  unread?: boolean
  force?: boolean
  send: (
    hostId: string | null,
    params: { botId: string | null; chatSessionId?: string | null },
  ) => Promise<unknown>
  onClearUnread?: () => void
}

function frontBotKey(
  hostId: string | null,
  botId: string | null,
  chatSessionId: string | null,
): string {
  if (botId === null) return ''
  return `${hostId ?? ''}\0${botId}\0${chatSessionId ?? ''}`
}

/**
 * Tracks foreground `bots.show` synchronization with the same reliability invariants as
 * `FrontSessionsTracker`:
 * - Clears the acknowledged key on send until `bots.show` resolves, so an in-flight or failed
 *   switch never suppresses switching back and transient startup/remote errors never block retries.
 * - Tracks which hosts previously heard a non-null `botId`, clears them when switching hosts or
 *   leaving the Bot workbench, and retains any host whose clear failed so the next sync retries.
 * - Coalesces identical in-flight non-forced syncs unless unread arrived on the shown Bot/chat.
 */
export class FrontBotTracker {
  private acknowledgedKey: string | null = ''
  private inFlightKey: string | null = null
  private readonly shownHosts = new Set<string | null>()
  private seq = 0

  sync(input: FrontBotSyncInput): boolean {
    // A blank chat must withdraw the previous one. Omitting the session would show the default.
    const botId = input.chatSessionId === null ? null : input.botId
    const key = frontBotKey(input.hostId, botId, input.chatSessionId)
    const staleHosts = [...this.shownHosts].filter(
      (hostId) => botId === null || hostId !== input.hostId,
    )
    const hasUnread = botId !== null && input.unread === true
    const shouldSend =
      input.force === true ||
      hasUnread ||
      staleHosts.length > 0 ||
      (key !== this.acknowledgedKey && key !== this.inFlightKey)
    if (!shouldSend) return false

    if (botId !== null) input.onClearUnread?.()

    const seq = ++this.seq
    this.acknowledgedKey = null
    this.inFlightKey = key
    for (const hostId of staleHosts) this.shownHosts.delete(hostId)
    if (botId !== null) this.shownHosts.add(input.hostId)

    const clearTasks = staleHosts.map((hostId) => ({
      hostId,
      promise: input.send(hostId, { botId: null }),
    }))
    const mainPromise =
      botId !== null
        ? input.send(input.hostId, { botId, chatSessionId: input.chatSessionId })
        : clearTasks.length === 0
          ? input.send(null, { botId: null })
          : null

    const promises = [
      ...clearTasks.map((task) => task.promise),
      ...(mainPromise ? [mainPromise] : []),
    ]
    void Promise.allSettled(promises).then((settled) => {
      let anyRejected = false
      for (let i = 0; i < clearTasks.length; i++) {
        if (settled[i]?.status === 'rejected') {
          anyRejected = true
          // Re-queue failed clears unless a newer sync already re-selected that host.
          this.shownHosts.add(clearTasks[i]!.hostId)
        }
      }
      if (mainPromise && settled[clearTasks.length]?.status === 'rejected') {
        anyRejected = true
      }
      if (seq !== this.seq) return
      this.inFlightKey = null
      if (!anyRejected) {
        this.acknowledgedKey = key
      }
    })
    return true
  }

  reset(): void {
    this.acknowledgedKey = null
    this.inFlightKey = null
    this.shownHosts.clear()
    this.seq++
  }
}
