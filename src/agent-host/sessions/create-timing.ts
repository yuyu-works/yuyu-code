// Tracks per-step durations of `sessions.create` and logs a sanitized breakdown when creation
// reaches the slow threshold. Only step labels and millisecond counts are ever emitted.

import { AsyncLocalStorage } from 'node:async_hooks'

export const SLOW_SESSION_CREATE_MS = 2_000

const SAFE_STEP_NAME_RE = /^[a-zA-Z]+$/

export interface SlowCreateLogger {
  log(level: 'info' | 'warn' | 'error', message: string): void
}

export class SessionCreateTiming {
  private readonly startedAt: number
  private readonly steps = new Map<string, number>()

  constructor(private readonly now: () => number) {
    this.startedAt = now()
  }

  async measure<T>(step: string, run: () => Promise<T>): Promise<T> {
    const start = this.now()
    try {
      return await run()
    } finally {
      this.add(step, this.now() - start)
    }
  }

  add(step: string, ms: number): void {
    if (!SAFE_STEP_NAME_RE.test(step)) return
    const delta = Math.max(0, Math.round(ms))
    this.steps.set(step, (this.steps.get(step) ?? 0) + delta)
  }

  formatSlow(thresholdMs = SLOW_SESSION_CREATE_MS): string | null {
    const total = Math.max(0, Math.round(this.now() - this.startedAt))
    if (total < thresholdMs) return null
    const parts = [`total=${total}ms`]
    for (const [step, ms] of this.steps) parts.push(`${step}=${ms}ms`)
    return `Slow session create (${parts.join(', ')})`
  }
}

const currentCreateTiming = new AsyncLocalStorage<SessionCreateTiming>()

export function runTimedSessionCreate<T>(
  now: () => number,
  logger: SlowCreateLogger,
  run: () => Promise<T>,
): Promise<T> {
  const timing = new SessionCreateTiming(now)
  return currentCreateTiming.run(timing, async () => {
    try {
      return await run()
    } finally {
      const line = timing.formatSlow()
      if (line) logger.log('info', line)
    }
  })
}

export function timeCreateStep<T>(step: string, run: () => Promise<T>): Promise<T> {
  const timing = currentCreateTiming.getStore()
  return timing ? timing.measure(step, run) : run()
}
