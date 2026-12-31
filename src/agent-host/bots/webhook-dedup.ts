// Deduplicates signed webhook deliveries (Kettu, GitHub, Gitee) while aligning concurrent
// duplicates with the first call's outcome: duplicates arriving while the first is still routing
// wait for its result instead of being acknowledged early and dropped if the first is turned down.

import { createHash } from 'node:crypto'
import { GITHUB_WEBHOOK_SEEN_MS, WEBHOOK_SEEN_MS } from './manager-timings'
import type { WebhookAuthMatch, WebhookCall } from './webhooks'

export const MAX_SIGNED_WEBHOOK_SEEN = 4096

// The optional suffix remembers only a digest of the original delivery route. A restart
// can release a joined delivery without authorizing a replay under a different key.
const SIGNED_KEY_RE =
  /^((?:kettu|github|gitee):([^:\s]{1,64}):[a-f0-9]{64})(?::(anonymous|(?:retry-)?[a-f0-9]{64}))?$/

interface ReplayMarker {
  until: number
  route?: string
}

interface PendingDelivery<T> {
  kind: 'in_flight'
  outcome: Promise<T>
  route?: string
  retired?: true
}

export type SignedWebhookLookup<T> = { kind: 'accepted' } | PendingDelivery<T> | { kind: 'fresh' }

export interface SignedWebhookDedupSpec {
  key: string
  ttlMs: number
}

function sha256Hex(...parts: readonly (string | Buffer)[]): string {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest('hex')
}

function hookIdOfKey(key: string): string | null {
  const match = SIGNED_KEY_RE.exec(key)
  return match ? match[2]! : null
}

/**
 * Derives a cryptographic replay-dedup key and retention window from a verified signed webhook
 * call. Keys depend only on the verified hook, normalized signature, and raw body so changing or
 * omitting unsigned headers (such as `X-GitHub-Delivery` or `X-Kettu-Key`) cannot bypass dedup.
 */
export function signedWebhookDedupFor(
  hookId: string,
  auth: WebhookAuthMatch,
  call: Pick<WebhookCall, 'headers' | 'body'>,
): SignedWebhookDedupSpec | null {
  if (auth.kind === 'kettu') {
    const sig = call.headers['x-kettu-signature']?.trim().toLowerCase()
    if (!sig) return null
    return {
      key: `kettu:${hookId}:${sha256Hex(sig)}`,
      ttlMs: WEBHOOK_SEEN_MS,
    }
  }
  if (auth.kind === 'github') {
    const sig = call.headers['x-hub-signature-256']?.trim().toLowerCase()
    if (!sig) return null
    return {
      key: `github:${hookId}:${sha256Hex(`${sig}\0`, call.body)}`,
      ttlMs: GITHUB_WEBHOOK_SEEN_MS,
    }
  }
  if (auth.kind === 'gitee') {
    const stamp = call.headers['x-gitee-timestamp']?.trim()
    const token = call.headers['x-gitee-token']?.trim()
    if (!stamp || !token) return null
    return {
      key: `gitee:${hookId}:${sha256Hex(`${stamp}\n${token}\0`, call.body)}`,
      ttlMs: WEBHOOK_SEEN_MS,
    }
  }
  return null
}

/** Validates persisted signed-webhook replay markers read from runtime state. */
export function parseSignedWebhookSeen(raw: unknown): Record<string, number> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const entries: [string, number][] = []
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!SIGNED_KEY_RE.test(key)) continue
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue
    entries.push([key, Math.floor(value)])
  }
  if (entries.length > MAX_SIGNED_WEBHOOK_SEEN) {
    entries.sort((a, b) => a[1] - b[1])
    entries.splice(0, entries.length - MAX_SIGNED_WEBHOOK_SEEN)
  }
  return Object.fromEntries(entries)
}

export class SignedWebhookDedup<T> {
  private readonly seen = new Map<string, ReplayMarker>()
  private readonly inFlight = new Map<string, PendingDelivery<T>>()
  private readonly maxEntries: number
  private readonly onChanged?: () => void

  constructor(
    private readonly ttlMs: number,
    options?: { maxEntries?: number; onChanged?: () => void },
  ) {
    this.maxEntries = Math.max(1, options?.maxEntries ?? MAX_SIGNED_WEBHOOK_SEEN)
    this.onChanged = options?.onChanged
  }

  private prune(now: number): boolean {
    let changed = false
    for (const [key, { until }] of this.seen) {
      if (until <= now) {
        this.seen.delete(key)
        changed = true
      }
    }
    return changed
  }

  private trim(): void {
    if (this.seen.size <= this.maxEntries) return
    const byExpiry = [...this.seen.entries()].sort((a, b) => a[1].until - b[1].until)
    const drop = this.seen.size - this.maxEntries
    for (let i = 0; i < drop; i++) {
      this.seen.delete(byExpiry[i]![0])
    }
  }

  lookup(
    signature: string,
    now: number,
    route?: string,
    canRetry?: () => boolean,
  ): SignedWebhookLookup<T> {
    this.prune(now)
    // A retry may already be starting work. A duplicate on its route waits for the result.
    const pending = this.inFlight.get(signature)
    if (pending && pending.route === route) return pending
    const marker = this.seen.get(signature)
    if (marker) {
      // GitHub signs only the body. Two independent calls with neither a delivery ID nor
      // a session key can be identical. Dropping either from a routed call is still a repeat.
      const independent = route === 'anonymous' && marker.route === 'anonymous'
      const released = route && marker.route === `retry-${route}`
      const unstarted = route && marker.route === route && canRetry?.()
      if (!independent && !released && !unstarted) return { kind: 'accepted' }
    }
    if (pending) return pending
    return { kind: 'fresh' }
  }

  /** A manual restart clears the old start time. Keep the original delivery settled. */
  keepAccepted(key: string): void {
    const route = sha256Hex(key)
    let changed = false
    for (const [signature, marker] of this.seen) {
      if (marker.route !== route || !signature.startsWith('github:')) continue
      delete marker.route
      changed = true
    }
    if (changed) this.onChanged?.()
  }

  /** A restart from the opening prompt drops follow-ups already sent to the old session. */
  forgetJoined(keys: readonly string[]): void {
    const dropped = new Set(keys.map((key) => sha256Hex(key)))
    let changed = false
    for (const marker of this.seen.values()) {
      if (!marker.route || !dropped.has(marker.route)) continue
      marker.route = `retry-${marker.route}`
      changed = true
    }
    if (changed) this.onChanged?.()
  }

  track(
    signature: string,
    outcome: Promise<T>,
    isAccepted: (value: T) => boolean,
    now: () => number,
    ttlMs = this.ttlMs,
    route?: string,
  ): Promise<T> {
    const tracked = outcome.then(
      (value) => {
        if (this.inFlight.get(signature)?.outcome !== tracked) return value
        this.inFlight.delete(signature)
        if (isAccepted(value)) {
          const ts = now()
          this.prune(ts)
          this.seen.set(signature, { until: ts + ttlMs, route })
          this.trim()
          this.onChanged?.()
        }
        return value
      },
      (error: unknown) => {
        if (this.inFlight.get(signature)?.outcome === tracked) {
          this.inFlight.delete(signature)
        }
        throw error
      },
    )
    this.inFlight.set(signature, { kind: 'in_flight', outcome: tracked, route })
    return tracked
  }

  /**
   * Resolves a signed webhook delivery: returns `null` when already accepted (caller answers
   * immediately as a repeat), shares the in-flight promise for concurrent duplicates, or starts and
   * tracks a fresh routing attempt.
   */
  resolve(
    signature: string,
    now: () => number,
    start: () => Promise<T>,
    isAccepted: (value: T) => boolean,
    asRepeat: (value: T) => T,
    ttlMs = this.ttlMs,
    route?: string,
    canRetry?: () => boolean,
  ): Promise<T> | null {
    const seen = this.lookup(signature, now(), route, canRetry)
    if (seen.kind === 'accepted') return null
    if (seen.kind === 'in_flight') {
      return seen.outcome.then((value) => {
        // Recheck the queue for each independent anonymous GitHub call, even after success.
        // Same-ID redeliveries queue only after failure. Changed or omitted IDs never queue.
        const accepted = isAccepted(value)
        const sameGitHubRoute =
          !seen.retired && route && route === seen.route && signature.startsWith('github:')
        if (!sameGitHubRoute || (accepted && route !== 'anonymous')) {
          return accepted ? asRepeat(value) : value
        }
        return (
          this.resolve(signature, now, start, isAccepted, asRepeat, ttlMs, route, canRetry) ??
          asRepeat(value)
        )
      })
    }
    return this.track(signature, start(), isAccepted, now, ttlMs, route)
  }

  /**
   * Resolves a verified webhook call using its cryptographic signature/payload dedup spec when
   * applicable, or runs `start()` directly for unsigned/static-token calls.
   */
  resolveCall(
    hookId: string,
    auth: WebhookAuthMatch,
    call: Pick<WebhookCall, 'headers' | 'body'>,
    now: () => number,
    start: () => Promise<T>,
    isAccepted: (value: T) => boolean,
    asRepeat: (value: T) => T,
    deliveryKey?: string | null,
    canRetry?: (key: string) => boolean,
  ): Promise<T> | null {
    const spec = signedWebhookDedupFor(hookId, auth, call)
    if (!spec) return start()
    const route = deliveryKey
      ? sha256Hex(deliveryKey)
      : auth.kind === 'github' && deliveryKey === null
        ? 'anonymous'
        : undefined
    const retry =
      auth.kind === 'github' && deliveryKey && canRetry ? () => canRetry(deliveryKey) : undefined
    return this.resolve(spec.key, now, start, isAccepted, asRepeat, spec.ttlMs, route, retry)
  }

  /** Restores unexpired replay markers for still-existing webhooks on startup. */
  restore(
    saved: Readonly<Record<string, number>> | undefined,
    now: number,
    keepHook?: (hookId: string) => boolean,
  ): void {
    this.seen.clear()
    if (!saved) return
    for (const [key, until] of Object.entries(saved)) {
      if (until <= now) continue
      const match = SIGNED_KEY_RE.exec(key)
      if (!match || (keepHook && !keepHook(match[2]!))) continue
      this.seen.set(match[1]!, { until, route: match[3] })
    }
    this.trim()
  }

  /** Serializes unexpired replay markers for runtime persistence. */
  snapshot(now: number): Record<string, number> {
    this.prune(now)
    const saved: Record<string, number> = {}
    for (const [key, { route, until }] of this.seen) {
      saved[route ? `${key}:${route}` : key] = until
    }
    return saved
  }

  /** Drops stored replay markers for a removed or secret-rotated webhook entry. */
  removeHook(hookId: string): boolean {
    let removed = false
    for (const [key, pending] of this.inFlight) {
      if (hookIdOfKey(key) !== hookId) continue
      pending.retired = true
      this.inFlight.delete(key)
    }
    for (const key of [...this.seen.keys()]) {
      if (hookIdOfKey(key) === hookId) {
        this.seen.delete(key)
        removed = true
      }
    }
    if (removed) this.onChanged?.()
    return removed
  }

  clear(): void {
    this.seen.clear()
    for (const pending of this.inFlight.values()) pending.retired = true
    this.inFlight.clear()
  }
}
