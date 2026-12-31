// This browser's Web Push subscription for the other computers of the page, each handed it over the
// connection the page keeps to it, as `WebPush` hands it to the page's own.

import type { SettingsFile } from '@shared/settings'
import type { HostPool } from './host-pool'
import { closeNotifications, syncPush } from './push'

export class PoolPush {
  private readonly subscribed = new Set<string>()

  constructor(
    private readonly pool: HostPool,
    private readonly settings: () => SettingsFile,
  ) {
    pool.api.onSession((hostId, change) => {
      if (change.kind === 'open') void this.sync(hostId)
    })
  }

  /** Whether the host has the subscription, to push to while the page is away. */
  active(hostId: string): boolean {
    return this.subscribed.has(hostId)
  }

  /** Hands it to every host connected now, as when notifications or their choices changed. */
  syncAll(): void {
    for (const { id } of this.pool.connected()) void this.sync(id)
  }

  private async sync(hostId: string): Promise<void> {
    const entry = this.pool.connected().find(({ id }) => id === hostId)
    if (!entry) return
    const { link } = entry
    const { state } = link
    if (state.kind !== 'connected') return
    const expected = entry.host.relay.id
    const current = () =>
      this.pool.linkOf(hostId) === link && this.pool.relayIdOf(hostId) === expected
    // A kept session resumes without another open. Re-read only the interrupted hand-off.
    const stop = link.onState((next) => {
      if (next === state || (next.kind === 'reconnecting' && next.kept)) return
      stop()
      if (
        next.kind === 'connected' &&
        next.welcome.resumed &&
        next.welcome.account === state.welcome.account &&
        next.welcome.device.id === state.welcome.device.id &&
        current()
      )
        void this.sync(hostId)
    })
    try {
      const synced = await syncPush(
        link,
        this.settings(),
        expected,
        () => link.state === state && current(),
      )
      if (!synced || !current() || link.state !== state) return
      if (synced.subscribed) this.subscribed.add(hostId)
      else this.subscribed.delete(hostId)
      await closeNotifications(synced.withdrawn)
    } catch (error) {
      console.warn(`Could not hand ${entry.host.name} this browser's notifications`, error)
    } finally {
      if (link.state.kind !== 'reconnecting' || !link.state.kept) stop()
    }
  }
}
