// Activity and idle auto-disconnect supervisor for an SSH host connection.
// Tracks live remote Agent sessions, busy terminals, and user-driven RPCs (ignoring passive
// telemetry like `host.load`), defers auto-disconnect while any local or remote work is active,
// and runs a final live session/terminal verification before closing `ssh -W` into standby.

import type { LinkRequests } from './link-requests'

/** RPC methods that are passive background telemetry/sync and must not reset the idle clock. */
const PASSIVE_RPC_METHODS: ReadonlySet<string> = new Set([
  'host.load',
  'host.load.watch',
  'host.load.unwatch',
  'host.status',
  'host.info',
  'sessions.show',
  'sessions.list',
  'projects.list',
  'agents.list',
  'agents.checkUpdates',
  'terminals.list',
  'terminals.ack',
  'usage.summary',
  'usage.limits',
  'usage.history',
  'routines.list',
  'plugins.list',
])

const ACTIVE_SESSION_STATUSES: ReadonlySet<string> = new Set([
  'starting',
  'running',
  'awaiting_permission',
])

const DEFAULT_PROBE_TIMEOUT_MS = 3_000

/** Whether a session summary object represents an active turn or pending permission. */
export function isActiveRemoteSession(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record.status === 'string' && ACTIVE_SESSION_STATUSES.has(record.status)) return true
  if (record.running === true) return true
  if (typeof record.permissionCount === 'number' && record.permissionCount > 0) return true
  return false
}

/** Whether a `TerminalInfo` object represents a terminal running a foreground command or agent turn. */
export function isBusyRemoteTerminal(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (record.exitCode !== undefined && record.exitCode !== null) return false
  if (record.busy === true) return true
  if (record.commandPending === true) return true
  if (record.waiting !== undefined && record.waiting !== null) return true
  const control = record.control
  if (
    typeof control === 'object' &&
    control !== null &&
    typeof (control as { kind?: unknown }).kind === 'string' &&
    (control as { kind: string }).kind !== 'idle'
  ) {
    return true
  }
  return false
}

/** Whether an outgoing RPC method counts as interactive user/app activity. */
export function isInteractiveRpcMethod(method: unknown): boolean {
  return typeof method === 'string' && method.length > 0 && !PASSIVE_RPC_METHODS.has(method)
}

interface TrackedRequest {
  method: string
  projectPath: string | undefined
  excludeArchived: boolean
}

interface ActiveSession {
  projectPath: unknown
  unlisted: boolean
  pending: boolean
}

interface IdleProbe {
  sessions?: readonly unknown[] | null
  terminals?: readonly unknown[] | null
}

/** A running session settles the check even if a terminal query would stall. */
export async function probeSshRemoteBusy(
  requests: LinkRequests,
  terminalEnabled: () => boolean,
  signal: AbortSignal,
): Promise<IdleProbe | null> {
  const list = async (method: string): Promise<readonly unknown[] | null> => {
    const reply = await requests.call(method, {}, signal)
    return reply.type === 'response' && Array.isArray(reply.result) ? reply.result : null
  }
  const sessions = await list('sessions.list')
  if (!sessions || signal.aborted) return null
  if (sessions.some(isActiveRemoteSession)) return { sessions }
  return { sessions, terminals: terminalEnabled() ? await list('terminals.list') : [] }
}

export interface SshIdleMonitorOptions {
  /** Current effective idle timeout in ms (`0` disables idle auto-disconnect). */
  timeoutMs(): number
  /** Whether the SSH connection is currently online and eligible to idle out. */
  isOnline(): boolean
  /** External live activity outside tracked sessions/terminals (in-flight RPCs, forwards, data lanes). */
  hasExternalWork(): boolean
  /** Optional live check against the connected host before dropping `ssh -W`. */
  probeRemoteBusy?: (signal: AbortSignal) => Promise<IdleProbe | null>
  /** Called once the host is verified idle past `timeoutMs()`. */
  onIdleDisconnect(): void
  /** Timeout for a live check before deferring to the next idle interval. */
  probeTimeoutMs?: number
  now?: () => number
}

/**
 * Tracks active remote sessions, busy terminals, and recent user interaction for one SSH `HostLink`.
 * Also drives idle auto-disconnect without resetting on passive telemetry polls.
 */
export class SshIdleMonitor {
  private readonly activeSessions = new Map<string, ActiveSession>()
  private readonly busyTerminals = new Map<string, string | undefined>()
  /** Outgoing request IDs (`id > 0`) whose response shape should reconcile tracked state. */
  private readonly trackedRequests = new Map<number, TrackedRequest>()
  private lastActivityAt: number
  private timer: ReturnType<typeof setTimeout> | null = null
  private probe: AbortController | null = null
  private readonly now: () => number

  constructor(private readonly options: SshIdleMonitorOptions) {
    this.now = options.now ?? Date.now
    this.lastActivityAt = this.now()
  }

  /** Whether any remote Agent session or terminal is currently tracked as active. */
  get hasTrackedWork(): boolean {
    return this.activeSessions.size > 0 || this.busyTerminals.size > 0
  }

  /** Whether either tracked remote work or external local work (forwards/tunnels/RPCs) is active. */
  hasActiveWork(): boolean {
    return this.hasTrackedWork || this.options.hasExternalWork()
  }

  /** Resets per-connection tracking when a fresh session opens (or resumes) and arms the timer. */
  onConnected(resumed: boolean): void {
    this.cancelProbe()
    if (!resumed) {
      this.activeSessions.clear()
      this.busyTerminals.clear()
      this.trackedRequests.clear()
    }
    this.lastActivityAt = this.now()
    this.reschedule()
  }

  /** Cancels timers and clears tracked state when the session ends or link closes. */
  onDisconnected(preserveTrackedWork = false): void {
    this.cancelProbe()
    this.clearTimer()
    if (!preserveTrackedWork) {
      this.trackedRequests.clear()
      this.activeSessions.clear()
      this.busyTerminals.clear()
    }
  }

  /** Records an outgoing RPC request sent over the link (ignores internal negative IDs). */
  observeRequest(message: Record<string, unknown>): void {
    const id = message.id
    const method = message.method
    if (typeof id !== 'number' || id <= 0 || typeof method !== 'string') return
    if (
      method === 'sessions.list' ||
      method === 'sessions.create' ||
      method === 'sessions.summary' ||
      method === 'sessions.sides' ||
      method === 'sessions.open' ||
      method === 'sessions.snapshot' ||
      method === 'terminals.list' ||
      method === 'terminals.create' ||
      method === 'terminals.signIn' ||
      method === 'terminals.restart'
    ) {
      const params = message.params as Record<string, unknown> | undefined
      this.trackedRequests.set(id, {
        method,
        projectPath: typeof params?.projectPath === 'string' ? params.projectPath : undefined,
        excludeArchived: params?.excludeArchived === true,
      })
    } else if (method === 'terminals.kill') {
      const params = message.params as { id?: unknown } | undefined
      if (typeof params?.id === 'string') this.busyTerminals.delete(params.id)
    }
    if (isInteractiveRpcMethod(method)) {
      this.touchActivity()
    }
  }

  /** Records an incoming response or event delivered from the remote host. */
  observeIncoming(message: Record<string, unknown>): void {
    const type = message.type
    if (type === 'response' || type === 'error') {
      const id = message.id
      if (typeof id === 'number') {
        const request = this.trackedRequests.get(id)
        if (request) {
          this.trackedRequests.delete(id)
          if (type === 'response') this.applyResponse(request, message.result)
        }
      }
      this.reschedule()
      return
    }
    if (type === 'terminals.restarted') {
      if (Array.isArray(message.ids)) {
        for (const id of message.ids) {
          if (typeof id === 'string') this.busyTerminals.delete(id)
        }
      }
      this.reschedule()
      return
    }
    if (type !== 'event') return
    const event = message.event as Record<string, unknown> | undefined
    if (!event || typeof event !== 'object') return
    const eventType = event.type
    if (eventType === 'host.load') return

    if (eventType === 'session.summary' || eventType === 'session.side') {
      const changedToIdle = this.applySessionSummary(event.summary, eventType)
      if (isActiveRemoteSession(event.summary) || changedToIdle) {
        this.touchActivity()
      } else {
        this.reschedule()
      }
      return
    }
    if (eventType === 'session.removed') {
      if (typeof event.sessionId === 'string') {
        const wasActive = this.activeSessions.delete(event.sessionId)
        if (wasActive) this.touchActivity()
        else this.reschedule()
      }
      return
    }
    if (eventType === 'session.patches' || eventType === 'session.patch') {
      this.touchActivity()
      return
    }
    if (eventType === 'terminal.info') {
      const changedToIdle = this.applyTerminalInfo(event.info)
      if (isBusyRemoteTerminal(event.info) || changedToIdle) {
        this.touchActivity()
      } else {
        this.reschedule()
      }
      return
    }
    if (eventType === 'terminal.removed') {
      if (typeof event.id === 'string') {
        const wasBusy = this.busyTerminals.delete(event.id)
        if (wasBusy) this.touchActivity()
        else this.reschedule()
      }
      return
    }
    if (
      eventType === 'terminal.data' ||
      eventType === 'terminal.replay' ||
      eventType === 'attention' ||
      eventType === 'browser.call'
    ) {
      this.touchActivity()
    }
  }

  /** A filtered list says nothing about omitted archived sessions or their descendants. */
  reconcileSessions(
    sessions: readonly unknown[],
    projectPath?: string,
    excludeArchived = false,
  ): void {
    const prevHadActive = this.activeSessions.size > 0
    if (!excludeArchived) {
      for (const [id, session] of this.activeSessions) {
        if (session.unlisted) continue
        if (projectPath === undefined || projectPath === session.projectPath)
          this.activeSessions.delete(id)
      }
    }
    for (const item of sessions) this.applySessionSummary(item)
    if (prevHadActive && this.activeSessions.size === 0) {
      this.lastActivityAt = this.now()
    }
  }

  /** A project list omits other projects and sign-in terminals, even in the same folder. */
  reconcileTerminals(terminals: readonly unknown[], projectPath?: string): void {
    const prevHadBusy = this.busyTerminals.size > 0
    for (const [id, project] of this.busyTerminals) {
      if (projectPath === undefined || projectPath === project) this.busyTerminals.delete(id)
    }
    for (const item of terminals) this.applyTerminalInfo(item)
    if (prevHadBusy && this.busyTerminals.size === 0) {
      this.lastActivityAt = this.now()
    }
  }

  /** Marks activity now (e.g. external forward/data traffic finished) and re-arms the idle timer. */
  touchActivity(): void {
    this.lastActivityAt = this.now()
    this.reschedule()
  }

  /** Re-evaluates the idle timer after policy or external work changes. */
  reschedule(): void {
    this.clearTimer()
    if (!this.options.isOnline() || this.probe) return
    const timeoutMs = this.options.timeoutMs()
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return
    const remaining = Math.max(0, this.lastActivityAt + timeoutMs - this.now())
    const delay = this.hasActiveWork() ? Math.max(remaining, timeoutMs) : remaining
    this.timer = setTimeout(() => {
      this.timer = null
      void this.checkIdle()
    }, delay)
    this.timer.unref?.()
  }

  /** Stops all timers immediately. */
  stop(): void {
    this.cancelProbe()
    this.clearTimer()
    this.trackedRequests.clear()
    this.activeSessions.clear()
    this.busyTerminals.clear()
  }

  private cancelProbe(): void {
    this.probe?.abort()
    this.probe = null
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private applyResponse(request: TrackedRequest, result: unknown): void {
    const { method, projectPath, excludeArchived } = request
    if (method === 'sessions.list' && Array.isArray(result)) {
      this.reconcileSessions(result, projectPath, excludeArchived)
      return
    }
    if (method === 'sessions.create') {
      this.applySessionSummary(result)
      return
    }
    const fields = result as Record<string, unknown> | null
    if (method === 'sessions.summary') {
      this.applySessionSummary(fields?.summary ?? result)
      return
    }
    if (method === 'sessions.sides' && Array.isArray(fields?.sides)) {
      for (const side of fields.sides) this.applySessionSummary(side, 'session.side')
      return
    }
    if (method === 'sessions.open' || method === 'sessions.snapshot') {
      this.applySessionSummary(fields?.session, 'snapshot')
      return
    }
    if (method === 'terminals.list' && Array.isArray(result)) {
      this.reconcileTerminals(result, projectPath)
      return
    }
    if (
      method === 'terminals.create' ||
      method === 'terminals.signIn' ||
      method === 'terminals.restart'
    ) {
      this.applyTerminalInfo(result)
    }
  }

  private applySessionSummary(
    summary: unknown,
    source: 'session.summary' | 'session.side' | 'snapshot' = 'session.summary',
  ): boolean {
    if (typeof summary !== 'object' || summary === null) return false
    const { id, projectPath, origin, side, prepared, permissionCount } = summary as Record<
      string,
      unknown
    >
    if (typeof id !== 'string') return false
    // Snapshots omit side chat membership and the number of outstanding decisions.
    const previous = source === 'snapshot' ? this.activeSessions.get(id) : undefined
    const pending =
      previous?.pending ?? (typeof permissionCount === 'number' && permissionCount > 0)
    if (pending || isActiveRemoteSession(summary)) {
      const unlisted =
        origin === 'routine' ||
        origin === 'task' ||
        source === 'session.side' ||
        Boolean(side || prepared || previous?.unlisted)
      this.activeSessions.set(id, { projectPath, unlisted, pending })
      return false
    }
    return this.activeSessions.delete(id)
  }

  private applyTerminalInfo(info: unknown): boolean {
    if (typeof info !== 'object' || info === null) return false
    const { id, projectPath, signIn } = info as Record<string, unknown>
    if (typeof id !== 'string') return false
    if (isBusyRemoteTerminal(info)) {
      const project = !signIn && typeof projectPath === 'string' ? projectPath : undefined
      this.busyTerminals.set(id, project)
      return false
    }
    return this.busyTerminals.delete(id)
  }

  private async checkIdle(): Promise<void> {
    if (!this.options.isOnline() || this.probe) return
    const timeoutMs = this.options.timeoutMs()
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return
    if (this.hasActiveWork()) {
      this.lastActivityAt = this.now()
      this.reschedule()
      return
    }
    if (this.now() - this.lastActivityAt < timeoutMs) {
      this.reschedule()
      return
    }

    const activityBeforeProbe = this.lastActivityAt
    if (this.options.probeRemoteBusy) {
      const probe = (this.probe = new AbortController())
      let result: IdleProbe | null
      try {
        const probeTimeout = this.options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
        result = await raceTimeout(this.options.probeRemoteBusy(probe.signal), probeTimeout)
      } catch {
        result = null
      }
      if (this.probe !== probe) return
      this.cancelProbe()
      if (!this.options.isOnline()) return
      // A newer event takes precedence over the snapshot the host was preparing.
      if (this.lastActivityAt !== activityBeforeProbe || this.hasTrackedWork) {
        return this.reschedule()
      }
      if (result?.sessions) this.reconcileSessions(result.sessions)
      if (result?.terminals) this.reconcileTerminals(result.terminals)
      if (!result?.sessions || !result.terminals) return this.touchActivity()
    }

    const currentTimeoutMs = this.options.timeoutMs()
    if (!Number.isFinite(currentTimeoutMs) || currentTimeoutMs <= 0) return
    if (
      this.lastActivityAt !== activityBeforeProbe ||
      this.hasActiveWork() ||
      this.now() - this.lastActivityAt < currentTimeoutMs
    ) {
      if (this.hasActiveWork()) this.lastActivityAt = this.now()
      this.reschedule()
      return
    }
    this.options.onIdleDisconnect()
  }
}

function raceTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), timeoutMs)
    timer.unref?.()
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
