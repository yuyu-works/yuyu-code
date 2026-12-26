import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

const WAIT_MS = 5_000
const VALID_MS = 15_000

// Only a call that started with permission can refresh it after asynchronous preparation.
// Another tool (including one running concurrently in the same session) cannot borrow it.
const active = new AsyncLocalStorage<{
  sessionId: string
  holds: () => boolean
  owner: HomeGrant
  refresh: () => Promise<void>
} | null>()

/** A temporary decision is valid only during this call, never as a user's session approval. */
export function homeGrantForCall(sessionId: string): (() => boolean) | undefined {
  const call = active.getStore()
  return call?.sessionId === sessionId ? call.holds : undefined
}

/** Resume the caller only after rechecking an expired decision. The gate itself stays synchronous. */
export function afterPreflight<T>(result: Promise<T>): Promise<T> {
  const call = active.getStore()
  if (!call) return result
  return result.then(async (value) => {
    await call.refresh()
    return value
  })
}

interface Check {
  id: string
  scope: string
  started: number
  pending?: {
    result: Promise<boolean>
    resolve: (holds: boolean) => void
    timer: ReturnType<typeof setTimeout>
  }
}

/** One outstanding question per session. Concurrent calls can share the same answer. */
export class HomeGrant {
  private readonly checks = new Map<string, Check>()
  private readonly timedOut = new Set<string>()

  constructor(
    private readonly scope: (sessionId: string, includeOffline?: boolean) => string | undefined,
    private readonly changed: (sessionId: string) => void,
    private readonly now = () => performance.now(),
  ) {}

  async forTool<T>(
    id: string,
    eligible: boolean,
    sameTurn: () => boolean,
    run: () => Promise<T>,
  ): Promise<T> {
    const scope = eligible && this.scope(id)
    if (!scope || !(await this.ask(id))) return active.run(null, run)
    let allowed = true
    const current = (sessionId: string) =>
      allowed && id === sessionId && sameTurn() && this.scope(id) === scope
    const refresh = async () => {
      if (current(id) && !this.holds(id) && !(await this.ask(id))) allowed = false
    }
    try {
      const holds = () => current(id) && this.holds(id)
      return await active.run({ sessionId: id, holds, owner: this, refresh }, run)
    } finally {
      allowed = false
    }
  }

  forCurrentCall(id: string): boolean {
    return active.getStore()?.owner === this && homeGrantForCall(id)?.() === true
  }

  summary(sessionId: string): { botGrantCheck?: string } {
    const check = this.checks.get(sessionId)
    return check?.pending ? { botGrantCheck: check.id } : {}
  }

  holds(sessionId: string): boolean {
    const check = this.checks.get(sessionId)
    if (!check || check.pending) return false
    if (this.now() - check.started < VALID_MS && this.scope(sessionId) === check.scope) return true
    this.checks.delete(sessionId)
    return false
  }

  async ask(sessionId: string): Promise<boolean> {
    if (this.timedOut.has(sessionId)) return false
    if (this.holds(sessionId)) return true
    const scope = this.scope(sessionId)
    if (!scope) return false
    const current = this.checks.get(sessionId)
    if (current?.pending) return current.scope === scope && current.pending.result

    const id = randomUUID()
    const started = this.now()
    const { promise: result, resolve } = Promise.withResolvers<boolean>()
    const timer = setTimeout(() => this.settle(sessionId, id, false, true), WAIT_MS)
    this.checks.set(sessionId, { id, scope, started, pending: { result, resolve, timer } })
    this.changed(sessionId)
    return result
  }

  answer(sessionId: string, id: string, holds: boolean): void {
    this.settle(sessionId, id, holds, false)
  }

  private settle(sessionId: string, id: string, holds: boolean, timeout: boolean): void {
    const check = this.checks.get(sessionId)
    if (!check?.pending || check.id !== id) return
    const { timer, resolve } = check.pending
    clearTimeout(timer)
    delete check.pending
    // The timer may not have run yet when a late answer arrives.
    if (timeout || this.now() - check.started >= WAIT_MS) this.timedOut.add(sessionId)
    const allowed = holds && !this.timedOut.has(sessionId) && this.scope(sessionId) === check.scope
    if (!allowed) this.checks.delete(sessionId)
    resolve(allowed)
    this.changed(sessionId)
  }

  /** A change away and back while the reply travels must still cancel the original check. */
  invalidateIfChanged(sessionId: string): void {
    const check = this.checks.get(sessionId)
    // A disconnect invalidates a cached yes. An unanswered question keeps its original
    // deadline, even if the session publishes another summary while the home is offline.
    if (check && this.scope(sessionId, !!check.pending) !== check.scope) this.reset(sessionId)
  }

  portClosed(): void {
    for (const id of this.checks.keys()) this.invalidateIfChanged(id)
  }

  reset(sessionId: string): void {
    this.timedOut.delete(sessionId)
    const check = this.checks.get(sessionId)
    if (check?.pending) {
      clearTimeout(check.pending.timer)
      check.pending.resolve(false)
    }
    this.checks.delete(sessionId)
  }
}
