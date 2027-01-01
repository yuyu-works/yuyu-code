// Tracks each library MCP server's check state, throttles failure-triggered checks, and clears a
// stale "cannot connect" result once the router starts the server cleanly without spawning a
// second check process.

import type { MarketServer } from '@shared/marketplace'
import type { McpCheck } from '@shared/mcp-discovery'
import type { McpRunState } from '@shared/mcp-insight'
import { specDigest } from '../mcp-router/answers'
import { FAILURE_CHECK_MS } from './timings'

export interface McpCheckTrackerDeps {
  servers(): readonly MarketServer[]
  heldCheck(server: MarketServer): McpCheck | null
  hasHeldKeys(serverId: string): boolean
  sessionFolder(sessionId: string): string | null
  routerState(server: MarketServer): McpRunState
  knownTools(server: MarketServer): readonly unknown[] | null
  check(server: MarketServer, project?: string): Promise<McpCheck>
  changed(serverId: string, check: McpCheck): void
  now?(): number
  throttleMs?: number
}

interface PendingRecovery {
  spec: string
  startMs: number
  tools: number | null
}

export class McpCheckTracker {
  private readonly states = new Map<string, McpCheck>()
  /** The checks going now, by server id, which a second ask joins. */
  private readonly checking = new Map<string, Promise<McpCheck>>()
  /** When each server was last checked after a failed call or failed start. */
  private readonly failureChecks = new Map<string, number>()
  /** Starts that succeeded while an error check had to wait for an in-flight check or tool list. */
  private readonly pending = new Map<string, PendingRecovery>()

  constructor(private readonly deps: McpCheckTrackerDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  private throttleMs(): number {
    return this.deps.throttleMs ?? FAILURE_CHECK_MS
  }

  last(serverId: string): McpCheck | undefined {
    return this.states.get(serverId)
  }

  has(serverId: string): boolean {
    return this.states.has(serverId)
  }

  inFlight(serverId: string): Promise<McpCheck> | undefined {
    return this.checking.get(serverId)
  }

  set(serverId: string, check: McpCheck): McpCheck {
    this.states.set(serverId, check)
    this.deps.changed(serverId, check)
    return check
  }

  /** Runs a check, or joins the one already going for `serverId`, and reports every state change. */
  run(
    serverId: string,
    runCheck: (current: () => boolean) => Promise<McpCheck>,
  ): Promise<McpCheck> {
    const going = this.checking.get(serverId)
    if (going) return going
    this.pending.delete(serverId)
    const job = Promise.withResolvers<McpCheck>()
    const current = (): boolean => this.checking.get(serverId) === checked
    const checked: Promise<McpCheck> = job.promise
      .catch((): McpCheck => ({ state: 'error', reason: 'cannot-connect' }))
      .then((result) => (current() ? this.set(serverId, result) : result))
      .finally(() => {
        if (current()) this.checking.delete(serverId)
      })
    this.checking.set(serverId, checked)
    this.set(serverId, { state: 'checking' })
    try {
      job.resolve(runCheck(current))
    } catch (error) {
      job.reject(error)
    }
    return checked
  }

  /** What the last check of each server found; held keys are known without one. */
  snapshot(): Record<string, McpCheck> {
    const checks = Object.fromEntries(this.states)
    for (const server of this.deps.servers()) {
      const held = server.on && this.deps.heldCheck(server)
      if (held) checks[server.id] = held
    }
    return checks
  }

  /**
   * A call or start through the router failed: the server is checked once, as an agent would
   * connect, so its page says why; not again within a minute, however many failures happen.
   */
  checkAfterFailure(serverId: string, sessionId: string | null): void {
    const server = this.deps.servers().find((item) => item.id === serverId)
    if (!server) return
    const now = this.now()
    if (now - (this.failureChecks.get(serverId) ?? 0) < this.throttleMs()) return
    this.failureChecks.set(serverId, now)
    const folder = sessionId ? this.deps.sessionFolder(sessionId) : null
    void this.deps.check(server, folder ?? undefined)
  }

  /** An instance failed to start: drop any pending recovery and trigger the throttled check. */
  startFailed(serverId: string, sessionId: string | null): void {
    this.pending.delete(serverId)
    const server = this.deps.servers().find((item) => item.id === serverId)
    if (!server) return
    const state = this.deps.routerState(server)
    if (state.state !== 'error' || state.held) return
    this.checkAfterFailure(serverId, sessionId)
  }

  /** Stop publishing a removed or replaced server's checks, including late tool lists. */
  invalidate(serverId: string): void {
    this.checking.delete(serverId)
    this.states.delete(serverId)
    this.failureChecks.delete(serverId)
    this.pending.delete(serverId)
  }

  /** An instance started cleanly: clear a prior non-held error once any in-flight check settles. */
  started(serverId: string, startMs: number): void {
    const server = this.deps.servers().find((item) => item.id === serverId)
    if (!server?.on) return
    const going = this.checking.get(serverId)
    if (!going && !this.canRecover(serverId)) {
      this.pending.delete(serverId)
      return
    }
    const entry: PendingRecovery = {
      spec: specDigest(server.spec),
      startMs: Math.max(0, Math.round(startMs)),
      tools: null,
    }
    this.pending.set(serverId, entry)
    void this.tryComplete(serverId, entry)
  }

  /** First page of `tools/list` arrived: completes recovery when `knownTools` was not ready yet. */
  listed(serverId: string, tools: number): void {
    const entry = this.pending.get(serverId)
    if (!entry) return
    entry.tools = tools
    void this.tryComplete(serverId, entry)
  }

  private canRecover(serverId: string): boolean {
    if (this.deps.hasHeldKeys(serverId)) return false
    const last = this.states.get(serverId)
    return last?.state === 'error' && last.held !== true
  }

  private async tryComplete(serverId: string, entry: PendingRecovery): Promise<void> {
    while (true) {
      const going = this.checking.get(serverId)
      if (!going) break
      await going.catch(() => undefined)
      if (this.pending.get(serverId) !== entry) return
    }
    if (this.pending.get(serverId) !== entry) return
    const server = this.deps.servers().find((item) => item.id === serverId)
    if (!server?.on || specDigest(server.spec) !== entry.spec) {
      this.pending.delete(serverId)
      return
    }
    if (!this.canRecover(serverId)) {
      this.pending.delete(serverId)
      return
    }
    if (this.deps.routerState(server).state !== 'running') {
      this.pending.delete(serverId)
      return
    }
    const known = this.deps.knownTools(server)
    const tools = entry.tools ?? (known ? known.length : null)
    if (tools === null) return
    this.pending.delete(serverId)
    this.set(serverId, {
      state: 'connected',
      tools,
      startMs: entry.startMs,
      initializeMs: 0,
      toolsMs: 0,
    })
  }
}
