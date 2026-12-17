import { randomBytes } from 'node:crypto'
import type { WebContents } from 'electron'
import { PAIRING_CONFIRM_TIMEOUT_MS } from '@shared/host-control'
import type { AddConfirmation, AddDecision, ReapprovalDecision } from '@shared/remote/hosts'
import { MAX_GROUP_HOSTS } from '@shared/remote/discovery'
import { sendEvent } from './events'

export function isDecision(value: unknown, pair: true): value is ReapprovalDecision
export function isDecision(value: unknown, pair: false): value is AddDecision
export function isDecision(value: unknown, pair: boolean): boolean {
  if (!value || typeof value !== 'object') return false
  const { approvalId, approve, pairId } = value as Partial<ReapprovalDecision>
  return (
    Object.keys(value).length === (pair ? 3 : 2) &&
    typeof approvalId === 'string' &&
    /^[a-zA-Z0-9_-]{43}$/.test(approvalId) &&
    typeof approve === 'boolean' &&
    (!pair || (Number.isSafeInteger(pairId) && pairId! > 0))
  )
}

type Target = Omit<AddConfirmation, 'approvalId' | 'expiresAt'>

// A WebContents can survive navigation. Invalidate the old document, even on
// reload to the very same URL, and close any operations it was responsible for.
class PairingPage {
  private readonly pending = new Map<string, (approve: boolean) => void>()
  readonly pairs = new Map<number, () => void>()
  closed = false

  constructor(private readonly page: WebContents) {
    const close = () => {
      this.closed = true
      for (const finish of this.pending.values()) finish(false)
      for (const stop of this.pairs.values()) stop()
      page.off('did-start-navigation', navigate)
      page.off('destroyed', close)
    }
    const navigate = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
      if (event.isMainFrame && !event.isSameDocument) close()
    }
    page.once('destroyed', close)
    page.on('did-start-navigation', navigate)
  }

  confirm(target: Target, active: () => boolean): Promise<boolean> {
    if (!active() || this.closed || this.pending.size >= MAX_GROUP_HOSTS)
      return Promise.resolve(false)
    const approvalId = randomBytes(32).toString('base64url')
    const expiresAt = Date.now() + PAIRING_CONFIRM_TIMEOUT_MS
    return new Promise((resolve) => {
      const finish = (approve: boolean) => {
        clearTimeout(timer)
        this.pending.delete(approvalId)
        resolve(approve && Date.now() < expiresAt && active())
      }
      const timer = setTimeout(() => finish(false), PAIRING_CONFIRM_TIMEOUT_MS)
      this.pending.set(approvalId, finish)
      try {
        sendEvent(this.page, 'hosts:confirm-add', { ...target, approvalId, expiresAt })
      } catch {
        finish(false)
      }
    })
  }

  answer({ approvalId, approve }: AddDecision): boolean {
    const finish = this.pending.get(approvalId)
    if (!finish) return false
    finish(approve)
    return true
  }
}

const pages = new WeakMap<WebContents, PairingPage>()
export function pairingPage(page: WebContents): PairingPage {
  let owner = pages.get(page)
  if (!owner || owner.closed) {
    owner = new PairingPage(page)
    pages.set(page, owner)
  }
  return owner
}
