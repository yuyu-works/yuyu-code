import type { RemoteDesktopVideoPacket } from '@shared/remote-desktop'
import type { ViewerRecord } from './host-viewer'

const CHANGED = 'The display changed. Take a new screenshot before using coordinates.'

/** Agent snapshots use the helper's JPEG stream directly, without a renderer. */
export class AgentPicture {
  private readonly waiters = new Set<PromiseWithResolvers<RemoteDesktopVideoPacket>>()
  private last?: { index: number; id?: number }
  revision = 0
  selecting = false

  get waiting(): boolean {
    return this.waiters.size > 0
  }

  wait(timeoutMs = 8_000) {
    const waiter = Promise.withResolvers<RemoteDesktopVideoPacket>()
    this.waiters.add(waiter)
    const timer = setTimeout(() => {
      this.waiters.delete(waiter)
      waiter.reject(new Error('Timed out waiting for a Remote Desktop frame'))
    }, timeoutMs)
    const cancel = () => {
      clearTimeout(timer)
      this.waiters.delete(waiter)
    }
    // A display report can arrive while the request for the frame is still being written.
    void waiter.promise.then(cancel, cancel)
    return { frame: waiter.promise, cancel }
  }

  receive(packet: RemoteDesktopVideoPacket): void {
    for (const waiter of this.waiters) waiter.resolve(packet)
    this.waiters.clear()
  }

  reject(message: string): void {
    for (const waiter of this.waiters) waiter.reject(new Error(message))
    this.waiters.clear()
  }

  changed(): void {
    this.revision++
    this.reject(CHANGED)
  }

  check(revision: number): void {
    if (revision !== this.revision) throw new Error(CHANGED)
  }

  presented(viewer: ViewerRecord, packet: RemoteDesktopVideoPacket, revision: number): void {
    this.check(revision)
    viewer.width = packet.width
    viewer.height = packet.height
    this.last = { index: viewer.displayIndex, id: viewer.displayId }
  }

  checkCoordinates(viewer: ViewerRecord, requested?: number): void {
    const last = this.last
    if (!last || (requested !== undefined && requested !== last.index)) return
    if (viewer.displayIndex !== last.index) throw new Error(CHANGED)
    // Index-only helpers cannot identify a replacement at the same index.
    if (last.id !== undefined && viewer.displayId !== undefined && last.id !== viewer.displayId) {
      throw new Error(CHANGED)
    }
  }
}
