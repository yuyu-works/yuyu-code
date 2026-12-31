import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

const WAIT_MS = 5_000
const VALID_MS = 15_000

// Only a call that started with permission can refresh it after asynchronous preparation.
// Another tool (including one running concurrently in the same session) cannot borrow it.
const active = new AsyncLocalStorage<{
  current: (id: string) => boolean
  refresh: () => Promise<void>
  upload: (id: string, gate: () => boolean) => Promise<boolean>
} | null>()

/** Only remote work with a grant at tool entry needs a fresh answer at the file gate. */
export function checkUpload(id: string, gate: () => boolean): boolean | Promise<boolean> {
  const call = active.getStore()
  return call ? call.upload(id, gate) : gate()
}

/** Refresh before a pending decision, never delay a final result for the next call's grant. */
export function afterPreflight<T>(
  result: Promise<T>,
  needsDecision?: (value: T) => boolean,
): Promise<T> {
  const call = active.getStore()
  if (!call) return result
  return result.then(async (value) => {
    if (!needsDecision || needsDecision(value)) await call.refresh()
    return value
  })
}

interface Check {
  scope: string
  approvedAt?: number
  pending?: {
    id: string
    started: number
    upload: boolean
    result: Promise<boolean>
    resolve: (holds: boolean) => void
    timer: ReturnType<typeof setTimeout>
  }
}

/** Ordinary calls can share a question. Each upload must receive its own answer. */
export class HomeGrant {
  private readonly checks = new Map<string, Check>()
  private readonly uploads = new Map<string, Promise<boolean>>()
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
    const upload = async (sessionId: string, gate: () => boolean) => {
      // The session summary has one slot. Consume each answer at the gate before
      // another upload can replace it, leaving the transfer itself outside the wait.
      while (current(sessionId)) {
        const prior = this.uploads.get(id) ?? this.checks.get(id)?.pending?.result
        if (prior) {
          await prior
          continue
        }
        const decision = this.ask(id, true).then((yes) => yes && current(sessionId) && gate())
        this.uploads.set(id, decision)
        try {
          return await decision
        } finally {
          this.uploads.delete(id)
        }
      }
      return false
    }
    try {
      return await active.run({ current, refresh, upload }, run)
    } finally {
      allowed = false
    }
  }

  forCurrentCall(id: string): boolean {
    return active.getStore()?.current(id) === true && this.holds(id)
  }

  summary(sessionId: string): { botGrantCheck?: string } {
    const pending = this.checks.get(sessionId)?.pending
    return pending ? { botGrantCheck: pending.id } : {}
  }

  holds(sessionId: string): boolean {
    const check = this.checks.get(sessionId)
    if (check?.approvedAt === undefined) return false
    if (this.now() - check.approvedAt < VALID_MS && this.scope(sessionId) === check.scope)
      return true
    if (check.pending) delete check.approvedAt
    else this.checks.delete(sessionId)
    return false
  }

  async ask(sessionId: string, upload = false): Promise<boolean> {
    if (this.timedOut.has(sessionId)) return false
    if (!upload && this.holds(sessionId)) return true
    const scope = this.scope(sessionId)
    if (!scope) return false
    const current = this.checks.get(sessionId)
    if (current?.pending) return current.scope === scope && current.pending.result

    const id = randomUUID()
    const started = this.now()
    const { promise: result, resolve } = Promise.withResolvers<boolean>()
    const timer = setTimeout(() => this.settle(sessionId, id, false, true), WAIT_MS)
    const check: Check = current?.scope === scope ? current : { scope }
    check.pending = { id, started, upload, result, resolve, timer }
    this.checks.set(sessionId, check)
    this.changed(sessionId)
    return result
  }

  answer(sessionId: string, id: string, holds: boolean): void {
    this.settle(sessionId, id, holds, false)
  }

  private settle(sessionId: string, id: string, holds: boolean, timeout: boolean): void {
    const check = this.checks.get(sessionId)
    if (!check?.pending || check.pending.id !== id) return
    const { timer, resolve, started } = check.pending
    clearTimeout(timer)
    delete check.pending
    // The timer may not have run yet when a late answer arrives.
    if (timeout || this.now() - started >= WAIT_MS) this.timedOut.add(sessionId)
    const allowed = holds && !this.timedOut.has(sessionId) && this.scope(sessionId) === check.scope
    if (!allowed) this.checks.delete(sessionId)
    else if (check.approvedAt === undefined || this.now() - check.approvedAt >= VALID_MS) {
      // An extra upload check must not extend the ordinary reuse window.
      check.approvedAt = started
    }
    resolve(allowed)
    this.changed(sessionId)
  }

  /** A change away and back while the reply travels must still cancel the original check. */
  invalidateIfChanged(sessionId: string): void {
    const check = this.checks.get(sessionId)
    // Only an ordinary pending question can keep its deadline across a disconnect.
    if (check && this.scope(sessionId, !!check.pending && !check.pending.upload) !== check.scope)
      this.reset(sessionId)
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
