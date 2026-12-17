import { createHash } from 'node:crypto'
import type { WebContents } from 'electron'

// Local to main. This orders a single Add task against earlier attempts.
// It can retry only the stored id and never supersedes a revocation.
export interface DaemonRetry {
  readonly epoch: number
}

let sequence = 0
const starts = new WeakMap<DaemonRetry, number>()

export function beginDaemonPairing(epoch: number): DaemonRetry {
  const retry = Object.freeze({ epoch })
  starts.set(retry, ++sequence)
  return retry
}

export function takeDaemonRetry(retry: DaemonRetry, epoch: number): number | undefined {
  const order = starts.get(retry)
  starts.delete(retry)
  return retry.epoch === epoch ? order : undefined
}

export function finishDaemonAttempt(): number {
  return ++sequence
}

export function maskedAccount(email: string): string {
  const initial = (text: string) => text.match(/^[a-z0-9]/i)?.[0] ?? ''
  const [user, domain] = email.split('@')
  return initial(user) + '***' + (domain ? '@' + initial(domain) + '***' : '')
}

// A short code is one ordered Add, including time spent redeeming. Only the original
// page may claim its continuation. Keep no code, key or link in this table.
interface Redemption {
  id: string
  expiresAt: number
  active(): boolean
  retry?: DaemonRetry
}
const redemptions = new WeakMap<WebContents, Map<string, Redemption | null>>()

function digest(link: string): string {
  return createHash('sha256').update(link.trim()).digest('hex')
}

export function rememberRedemption(page: WebContents, link: string, entry?: Redemption): void {
  const links = redemptions.get(page) ?? new Map<string, Redemption | null>()
  const key = digest(link)
  links.set(key, entry ?? null)
  redemptions.set(page, links)
  if (entry) {
    // Drop the frame and account closure at expiry. Only a digest remains to
    // prevent a late callback being mistaken for a fresh manual operation.
    setTimeout(
      () => {
        if (links.get(key) === entry) links.set(key, null)
      },
      Math.max(0, entry.expiresAt - Date.now()),
    ).unref()
  }
}

export function takeRedemption(
  page: WebContents,
  link: string,
  id: unknown,
): Redemption | null | undefined {
  const links = redemptions.get(page)
  const key = digest(link)
  const entry = links?.get(key)
  if (id === undefined) return entry === undefined ? undefined : null
  if (!links || !entry || entry.id !== id) return null
  links.set(key, null)
  return Date.now() < entry.expiresAt && entry.active() ? entry : null
}
