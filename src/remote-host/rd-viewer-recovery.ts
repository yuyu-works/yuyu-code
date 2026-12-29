import { PortRequestError } from '@shared/port-rpc'
import { portError } from '@shared/hosts-text'
import type { RdRelayGrant } from '@shared/remote/rd-relay'
import type { RemoteDesktopViewerError } from '@shared/remote-desktop'
import type { RdRelay, RdRelayPending } from './rd-relay'
import type { ViewerSession } from './rd-viewer-session'

/** One host link. Its pictures can survive several connections of the session. */
export class ViewerRecovery {
  private readonly viewers = new Set<ViewerSession>()
  private lostAt = -Infinity
  private lastEndedAt = -Infinity

  watch(viewer: ViewerSession, signal: AbortSignal): void {
    this.viewers.add(viewer)
    const ended = (): void => {
      this.viewers.delete(viewer)
      this.lastEndedAt = performance.now()
    }
    signal.addEventListener('abort', ended, { once: true })
  }

  get showing(): boolean {
    for (const viewer of this.viewers) if (viewer.showing) return true
    return false
  }

  wake(silent: () => void): void {
    for (const viewer of this.viewers) void viewer.probe(silent)
  }

  online(): void {
    for (const viewer of this.viewers) viewer.online()
  }

  offline(): void {
    this.lostAt = performance.now()
  }

  /** A sleeping host may miss every short retry. Keep the failure count for longer outages. */
  retryDelay(delay: number): number {
    const now = performance.now()
    if (now - this.lostAt >= 60_000) return delay
    // RemoteDesktopComeback leaves up to ten seconds between two viewers of the same window.
    const between = this.lastEndedAt >= this.lostAt && now - this.lastEndedAt <= 10_000
    return this.viewers.size || between ? Math.min(delay, 5_000) : delay
  }
}

/** A failed pick clears the last node, which can still get a new grant during this race. */
export async function pickViewerGrant(
  relay: RdRelay,
  comesBack: boolean,
): Promise<RdRelayGrant | RdRelayPending> {
  const last = relay.lastNode
  const grant = await relay.pick(comesBack).catch(() => null)
  return grant ?? relay.pending(null, last)
}

export function relayErrors(grant: RdRelayGrant, nodeName: string, direct: boolean) {
  const { message } = portError('restricted', 'remoteDesktop.officialRelayRestricted')
  const diagnostic = (
    relayReason: NonNullable<RemoteDesktopViewerError['relayReason']>,
  ): RemoteDesktopViewerError => ({
    code: 'restricted',
    message,
    officialRelayRestricted: true,
    directReason: direct ? 'failed' : 'unavailable',
    relayReason,
    nodeName,
    maxStreams: grant.maxStreams,
  })
  const failure = (
    reason: NonNullable<RemoteDesktopViewerError['relayReason']>,
    lineBroke = false,
  ): PortRequestError =>
    new PortRequestError({
      ...portError('restricted', 'remoteDesktop.officialRelayRestricted'),
      data: { ...diagnostic(reason), lineBroke },
    })
  return { diagnostic, failure }
}
