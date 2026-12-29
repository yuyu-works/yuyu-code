import { isExpiryBroadcast, type HostAdminEvent } from '@shared/remote/host-admin'
import type { ExpiryAttention } from '@shared/subscription-expiry'
import { readExpiryItems } from '../agent-host/host/subscription-receipts'

interface Recipient {
  device: { kind: string }
  adminEvent(event: HostAdminEvent): void
}

/** Online delivery is independent of push subscriptions and their receipts. */
export class ExpiryEvents {
  private latest?: ExpiryAttention
  private present = false

  constructor(private readonly sessions: Iterable<Recipient>) {}

  accountChanged(): void {
    this.latest = undefined
  }

  setPresent(present: boolean): void {
    const left = this.present && !present
    this.present = present
    if (!left || !this.latest?.items.length) return
    for (const session of this.sessions) this.replay(session)
  }

  forward(event: HostAdminEvent, deviceId: string | null, except?: string): HostAdminEvent | null {
    if (event.type !== 'attention' || event.attention?.kind !== 'subscription-expiry') return event
    const { attention } = event
    if (!readExpiryItems(attention)) return null
    if (isExpiryBroadcast(event, deviceId, except)) {
      this.latest = { ...attention }
      // Recovery is a one-time receipt change, never part of a replay.
      delete this.latest.recovered
    }
    return this.snapshot(attention)
  }

  replay(session: Recipient): void {
    const { kind } = session.device
    if (kind !== 'android' && kind !== 'harmonyos') return
    // An empty snapshot withdraws a previous notice. No snapshot means we do not know yet.
    if (this.latest) session.adminEvent(this.snapshot(this.latest))
  }

  private snapshot(attention: ExpiryAttention): HostAdminEvent {
    return { type: 'attention', attention: { ...attention, away: !this.present } }
  }
}
