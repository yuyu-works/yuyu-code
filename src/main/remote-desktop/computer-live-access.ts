import type { ComputerLiveReason } from '@shared/remote/computer-live'
import type { RemoteDesktopHostServiceDeps } from './host-service'

export class ComputerLiveAccess {
  private revocation?: { reason: ComputerLiveReason }

  revoke(reason: ComputerLiveReason): void {
    this.revocation = { reason }
  }

  async check(
    host: RemoteDesktopHostServiceDeps,
    platform: NodeJS.Platform,
    screenLock: { locked: boolean | null; ask(): Promise<boolean | null> },
    disposed: () => boolean,
  ): Promise<ComputerLiveReason | null> {
    const unavailable = (): ComputerLiveReason | null => {
      if (disposed() || !host.supported || !host.getSettings().enabled || !host.program)
        return 'remote_disabled'
      return host.getComputerUseEnabled?.() === false ? 'disabled' : null
    }
    const before = unavailable()
    if (before) return before
    const previous = this.revocation
    const [locked, recording] = await Promise.all([
      host.isScreenLocked ? screenLock.ask() : false,
      platform === 'darwin' ? host.hasScreenRecording?.() : true,
    ])
    // An off/on cycle invalidates the old request even if every switch is on again.
    if (this.revocation && previous !== this.revocation) return this.revocation.reason
    const after = unavailable()
    if (after) return after
    if (screenLock.locked || locked !== false) return 'locked'
    return recording === false ? 'screen_recording' : null
  }
}
