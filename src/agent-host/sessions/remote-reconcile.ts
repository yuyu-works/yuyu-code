// A host can come online before its first list request can get through. Only reconcile
// the turns that were open then, never the next turn queued behind one of them.

import type { SessionSummary } from '@shared/agent-host'
import type { PersistedRemoteDispatch } from '../session-dispatcher'
import { orderedTurnDispatches } from './remote-idle-reports'

interface ReconcileHost {
  dispatches(): Iterable<PersistedRemoteDispatch>
  list(hostId: string): Promise<SessionSummary[]>
  unread(hostId: string, sessionId: string): Promise<boolean>
  update(hostId: string, summary: SessionSummary): Promise<void>
  missing(item: PersistedRemoteDispatch): Promise<void>
}

interface Check {
  heads: Map<string, PersistedRemoteDispatch>
  timer?: ReturnType<typeof setTimeout>
}

export class RemoteReconcile {
  private readonly checks = new Map<string, Check>()
  private readonly offline = new Set<string>()
  private stopped = false

  constructor(private readonly host: ReconcileHost) {}

  stop(): void {
    this.stopped = true
    for (const check of this.checks.values()) clearTimeout(check.timer)
    this.checks.clear()
  }

  disconnect(hostId: string): void {
    this.offline.add(hostId)
    clearTimeout(this.checks.get(hostId)?.timer)
    this.checks.delete(hostId)
  }

  /** A newer event takes precedence over a pending list, even before it settles the turn. */
  observed(hostId: string, sessionId: string): void {
    const check = this.checks.get(hostId)
    if (!check?.heads.delete(sessionId) || check.heads.size) return
    clearTimeout(check.timer)
    this.checks.delete(hostId)
  }

  private head(hostId: string, sessionId: string): PersistedRemoteDispatch | undefined {
    return (
      orderedTurnDispatches(this.host.dispatches(), hostId, sessionId)[0] ??
      [...this.host.dispatches()].find(
        (item) =>
          !item.settled && item.targetHostId === hostId && item.targetSessionId === sessionId,
      )
    )
  }

  async request(hostId: string, afterStop?: string): Promise<void> {
    if (!afterStop) this.offline.delete(hostId)
    if (this.stopped || this.offline.has(hostId)) return
    const heads = new Map<string, PersistedRemoteDispatch>()
    for (const item of this.host.dispatches()) {
      const id = item.targetSessionId
      if (item.settled || item.targetHostId !== hostId || heads.has(id)) continue
      if (!afterStop || afterStop === id) heads.set(id, this.head(hostId, id)!)
    }
    if (heads.size === 0) return
    const running = this.checks.get(hostId)
    if (running) {
      for (const [id, head] of heads) running.heads.set(id, head)
      return
    }
    const check = { heads }
    this.checks.set(hostId, check)
    await this.read(hostId, check, 1000)
  }

  private async read(hostId: string, check: Check, delay: number): Promise<void> {
    const { heads } = check
    const current = (id: string, head: PersistedRemoteDispatch) =>
      this.checks.get(hostId) === check &&
      heads.get(id) === head &&
      !head.settled &&
      this.head(hostId, id) === head
    for (const [id, head] of heads) {
      if (!current(id, head)) this.observed(hostId, id)
    }
    if (!heads.size) return
    const asked = new Map(heads)
    const open = [...this.host.dispatches()].filter(
      (item) => !item.settled && item.targetHostId === hostId,
    )
    const sessions = await this.host.list(hostId).catch(() => null)
    if (this.checks.get(hostId) !== check) return
    if (!sessions) {
      const next = Math.min(delay * 2, 30_000)
      check.timer = setTimeout(() => void this.read(hostId, check, next), delay)
      check.timer.unref?.()
      return
    }
    const byId = new Map(sessions.map((s) => [s.id, s]))
    for (const [id, head] of asked) {
      if (!current(id, head)) continue
      const summary = byId.get(id)
      if (summary) {
        await this.host.update(hostId, summary)
      } else if (!(await this.host.unread(hostId, id)) && current(id, head)) {
        for (const item of open) {
          if (this.checks.get(hostId) !== check || !heads.has(id)) break
          if (!item.settled && item.targetSessionId === id) await this.host.missing(item)
        }
      }
      if (this.checks.get(hostId) === check && heads.get(id) === head) this.observed(hostId, id)
    }
    if (this.checks.get(hostId) === check) await this.read(hostId, check, 1000)
  }
}
