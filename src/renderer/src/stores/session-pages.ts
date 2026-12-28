import type { SessionSummary } from '@shared/agent-host'
import { rawSessionId, sessionKey } from '@shared/session-keys'
import { MAX_PAGE_CHARS, type PageReadState, type SessionPagesApi } from '@shared/session-pages'
import type { SessionSnapshot, SessionStatus, ThreadEntry } from '@shared/thread'
import { sessionHost } from '@renderer/lib/host'
import {
  qualifyRemoteSessionSummaryIds,
  qualifyRemoteSessionViewExtras,
} from '@renderer/lib/host-session-qualify'
import { sessionArchived, useSessionsStore } from './sessions'
import { pageIsKept } from './kept-page'
import { followKeptPages, latestPage, useThreadsStore } from './threads'

// The latest page of each other host's session the window showed or read ahead, kept on this
// computer (`src/main/session-pages.ts`) so that opening one shows it at once. What is kept is
// only shown: a snapshot takes its place, and nothing in it can be answered.

/** The form of a kept page; those of another are deleted. */
const VERSION = 1

/** How long a thread rests before its page is written, and how often one at work is. */
const REST_MS = 2_000
const WORKING_MS = 60_000

type PageText = { v: typeof VERSION } & Omit<SessionSnapshot, 'hostNow'>

const isWorking = (status: SessionStatus | undefined): boolean =>
  status === 'running' || status === 'starting'

const isWaiting = (summary: SessionSummary): boolean =>
  summary.status === 'awaiting_permission' ||
  summary.permissionCount > 0 ||
  summary.attention === 'permission'

/** A kept page, or null for one that is damaged, another session's or of another version. */
export function parsePage(sessionId: string, text: string): SessionSnapshot | null {
  let page: Partial<PageText> | null
  try {
    page = JSON.parse(text) as Partial<PageText> | null
  } catch {
    return null
  }
  if (typeof page !== 'object' || page?.v !== VERSION || page.session?.id !== sessionId) return null
  const { session, entries, seq, older = null, plan = null } = page
  const isEntry = (entry: ThreadEntry | null): boolean =>
    typeof entry?.id === 'string' && typeof entry.kind === 'string'
  if (typeof seq !== 'number' || !Array.isArray(entries) || !entries.every(isEntry)) return null
  if ((older !== null && typeof older !== 'number') || (plan !== null && plan.kind !== 'plan')) {
    return null
  }
  return { session, entries, seq, older, plan }
}

/** Whether an entry still offers an action whose current state only its host can confirm. */
function asks(entry: ThreadEntry): boolean {
  switch (entry.kind) {
    case 'tool':
      return false
    case 'notice':
      return false
    case 'decision':
      return entry.status === 'waiting'
    case 'browser_origin':
    case 'device_access':
    case 'surface_access':
    case 'computer_app':
    case 'project_hooks':
      return entry.decision === null
    case 'control_ask':
    case 'computer_setup':
    case 'problem_report':
    case 'routine_change':
    case 'mcp_change':
    case 'extension_change':
    case 'bot_change':
    case 'bot_target_access':
    case 'bot_ssh_access':
    case 'ssh_access':
      return entry.outcome === null
    case 'file_access':
      return entry.outcome === null && !entry.dismissed
    case 'project_mcp':
      return !entry.notice && entry.decision === null
    case 'market_publish':
      return !entry.auto && entry.outcome === null
    case 'settings_change':
      return entry.asked && entry.outcome === null
    case 'bot_work_request':
      return entry.permission !== null
    case 'bot_channel_reply':
      return entry.state === 'waiting'
    case 'ssh_exec':
      return entry.outcome === null
    case 'memory':
      return entry.status === 'proposed'
    case 'genui':
      return entry.status !== 'submitted' && entry.status !== 'dismissed'
    case 'user':
    case 'agent':
    case 'thought':
    case 'subagent':
    case 'session_started':
    case 'session_message':
    case 'plan':
    case 'compaction':
    case 'turn_end':
    case 'takeover':
    case 'git':
    case 'artifact':
    case 'control_note':
      return false
    case 'task_delivery':
    case 'remote_delegation':
    case 'plugin_denial':
    case 'plugin_approval':
    case 'bot_dispatch':
    case 'bot_handoff':
    case 'bot_receipt':
    case 'bot_notice':
    case 'bot_event':
    case 'bot_delivery':
    case 'ssh_alert':
      return false
    default: {
      const exhaustive: never = entry
      return exhaustive
    }
  }
}

/**
 * A kept page fit to show before the host answers: without prompts or live controls whose current
 * state only the host can confirm, and with the session at work only if its list says so.
 */
export function shownPage(page: SessionSnapshot, summary?: SessionSummary): SessionSnapshot {
  const listed = summary?.status ?? 'ready'
  const status = listed === 'awaiting_permission' ? 'running' : listed
  const working = isWorking(status)
  const entries = page.entries
    .filter((entry) => !asks(entry))
    .map((entry): ThreadEntry => {
      if (entry.kind === 'tool' && entry.permission) return { ...entry, permission: null }
      if (
        entry.kind === 'tool' &&
        !working &&
        (entry.status === 'pending' || entry.status === 'in_progress')
      ) {
        return { ...entry, status: 'cancelled' }
      }
      if (entry.kind === 'agent' && entry.streaming && !working) {
        return { ...entry, streaming: false }
      }
      return entry
    })
  return {
    ...page,
    session: {
      ...page.session,
      status,
      turnStartedAt: working ? page.session.turnStartedAt : null,
      pendingProvider: null,
      context: undefined,
      queue: [],
      queuePaused: false,
      pendingInterSession: [],
      mcpChanged: [],
      projectConfigSkipped: null,
      restartHint: false,
      restart: null,
      thinkingTokens: null,
      computer: null,
      background: [],
      waitingBackground: false,
      modelWait: null,
      cacheDrop: null,
      suggestion: null,
      suggestionSkippedReason: null,
      heldOutside: false,
      extensionUi: null,
      rewound: null,
      swarm: null,
      interrupted: null,
      sideChat: page.session.sideChat
        ? { ...page.session.sideChat, queue: [], canSteer: false }
        : undefined,
    },
    entries,
  }
}

/** Whether a page of the session may be kept: one still listed and not archived. */
export function keepable(sessionId: string): boolean {
  const { byId } = useSessionsStore.getState()
  return Boolean(byId[sessionId]) && !sessionArchived(byId, sessionId)
}

export interface SessionPageKeeper {
  /**
   * Keeps a page as its host sent it, unless its session went meanwhile or it is too long. False
   * when this computer has no room, or no safe place, for more.
   */
  save(
    hostId: string,
    page: SessionSnapshot,
    viewed: boolean,
    state?: PageReadState,
  ): Promise<boolean>
  /** The host's list was read: the pages of sessions it no longer has, or archived, go. */
  listed(hostId: string): Promise<void>
  /** Writes what still waits to be written. */
  flush(): void
  stop(): void
}

/** Keeps the pages of the threads in memory as they change, and shows them. */
export function keepSessionPages(
  api: SessionPagesApi,
  hostListed: (hostId: string) => boolean,
): SessionPageKeeper {
  // Where each page that may be on disk is from, noted before it is written.
  const stored = new Map<string, string>()
  const timers = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>()

  const remove = (hostId: string, sessionIds: string[]): void => {
    if (sessionIds.length === 0) return
    for (const sessionId of sessionIds) stored.delete(sessionId)
    api
      .remove(hostId, sessionIds.map(rawSessionId))
      .catch((error: unknown) => console.warn('Could not delete kept session pages', error))
  }

  const save = async (
    hostId: string,
    page: SessionSnapshot,
    viewed: boolean,
    state?: PageReadState,
  ): Promise<boolean> => {
    const { session, entries, seq, older, plan } = page
    if (!keepable(session.id)) return true
    const text = JSON.stringify({ v: VERSION, session, entries, seq, older, plan } as PageText)
    if (text.length > MAX_PAGE_CHARS) return true
    const summary = useSessionsStore.getState().byId[session.id]
    const readState =
      state ??
      (summary
        ? { running: isWorking(summary.status), waiting: isWaiting(summary) }
        : {
            running: isWorking(session.status),
            waiting: session.status === 'awaiting_permission',
          })
    stored.set(session.id, hostId)
    try {
      return await api.save(hostId, {
        sessionId: rawSessionId(session.id),
        updatedAt: session.updatedAt,
        ...readState,
        viewed,
        text,
      })
    } catch (error) {
      console.warn('Could not keep a session page', error)
      return false
    }
  }

  const cancel = (sessionId: string): boolean => {
    const waiting = timers.get(sessionId)
    if (waiting) clearTimeout(waiting.timer)
    return timers.delete(sessionId)
  }
  const write = (sessionId: string): void => {
    cancel(sessionId)
    const hostId = sessionHost(sessionId)
    const page = hostId === null ? null : latestPage(sessionId)
    if (hostId !== null && page) void save(hostId, page, true)
  }
  const writeIn = (sessionId: string, ms: number): void => {
    const at = Date.now() + ms
    if ((timers.get(sessionId)?.at ?? Infinity) <= at) return
    cancel(sessionId)
    timers.set(sessionId, { at, timer: setTimeout(() => write(sessionId), ms) })
  }

  followKeptPages({
    async read(sessionId) {
      const hostId = sessionHost(sessionId)
      if (hostId === null) return null
      const text = await api.read(hostId, rawSessionId(sessionId))
      if (text === null) return null
      stored.set(sessionId, hostId)
      let page = parsePage(sessionId, text)
      // Earlier versions kept a bare id inside the host's own cache. Only this host's
      // directory can supply such a page. Never reassign a page bearing a different host.
      if (!page && sessionKey(hostId, sessionId) === sessionId) {
        page = parsePage(rawSessionId(sessionId), text)
        if (page) {
          qualifyRemoteSessionSummaryIds(hostId, page.session)
          qualifyRemoteSessionViewExtras(hostId, page.session)
        }
      }
      if (!page) {
        remove(hostId, [sessionId])
        return null
      }
      return shownPage(page, useSessionsStore.getState().byId[sessionId])
    },
    leaving(sessionId) {
      if (timers.has(sessionId)) write(sessionId)
    },
  })

  const stopThreads = useThreadsStore.subscribe(({ replicas }, { replicas: before }) => {
    if (replicas === before) return
    for (const [sessionId, replica] of Object.entries(replicas)) {
      const previous = before[sessionId]
      if (
        replica === previous ||
        replica.status !== 'ready' ||
        pageIsKept(sessionId) ||
        !replica.state
      ) {
        continue
      }
      if (previous?.state === replica.state || sessionHost(sessionId) === null) continue
      const wasWorking = previous?.status === 'ready' && isWorking(previous.state?.session.status)
      const working = isWorking(replica.state.session.status)
      writeIn(sessionId, working && wasWorking ? WORKING_MS : REST_MS)
    }
    for (const sessionId of timers.keys()) if (!replicas[sessionId]) cancel(sessionId)
  })
  const stopSessions = useSessionsStore.subscribe(({ byId }, { byId: before }) => {
    if (byId === before) return
    for (const [sessionId, hostId] of stored) {
      // Until the host's list was read, a session missing from it says nothing.
      if (byId[sessionId] ? sessionArchived(byId, sessionId) : hostListed(hostId)) {
        remove(hostId, [sessionId])
      }
    }
  })

  const flush = (): void => {
    for (const sessionId of [...timers.keys()]) write(sessionId)
  }
  return {
    save,
    async listed(hostId) {
      const pages = await api.list(hostId)
      if (!hostListed(hostId)) return
      const keys = pages.map(({ sessionId }) => sessionKey(hostId, sessionId))
      for (const key of keys) stored.set(key, hostId)
      remove(
        hostId,
        keys.filter((key) => !keepable(key)),
      )
    },
    flush,
    stop() {
      stopThreads()
      stopSessions()
      followKeptPages(null)
      for (const sessionId of [...timers.keys()]) cancel(sessionId)
    },
  }
}
