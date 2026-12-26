import { randomUUID } from 'node:crypto'

const WAIT_MS = 5_000
const VALID_MS = 15_000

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
    private readonly scope: (sessionId: string) => string | undefined,
    private readonly changed: (sessionId: string) => void,
    private readonly now = () => performance.now(),
  ) {}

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
