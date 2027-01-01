// What becomes of a Remote Desktop picture that ended. One whose line broke comes back by itself,
// however long that takes; one that a person ended, or that is not allowed, does not.

import type { PortError } from './port-rpc'
import {
  REMOTE_DESKTOP_CLOSE_REASONS,
  type RemoteDesktopBinaryViewerOpenParams,
  type RemoteDesktopCloseReason,
  type RemoteDesktopErrorReason,
  type RemoteDesktopRouteKind,
  type RemoteDesktopViewerError,
  type RemoteDesktopViewerInbound,
} from './remote-desktop'

/**
 * Named by a host that reads which viewer a returning one replaces, and then gives it what its
 * owner allows. Asking for the control on top of that would undo their "Read-only".
 */
export const READS_REPLACES_FEATURE = 'remote-desktop-replaces'

/** The wait before each try; the last one repeats. */
const TRY_AFTER_MS = [0, 1_000, 2_000, 4_000, 8_000, 10_000]
/** A route that carried the picture this long is good, and the tries after it start over. */
const PROVEN_MS = 30_000
/** P2P that took over from a relay and dropped within this time is left alone for a while. */
const P2P_SETTLED_MS = 120_000

/** Refusals that trying again does not change. */
const FINAL_REASONS: ReadonlySet<RemoteDesktopErrorReason> = new Set([
  'host_unsupported',
  'plugin_not_installed',
  'host_disabled',
  'permissions_missing',
  'control_permission_missing',
  'bot_forbidden',
] as const)

/** What a sponsor's relay cannot carry until somebody changes something at either end. */
const FINAL_AT_RELAY: ReadonlySet<RemoteDesktopViewerError['relayReason']> = new Set([
  'forbidden',
  'unsupported',
  'host-disabled',
  'host-signed-out',
] as const)

/** What a person ended stays ended; the helper that stopped starts again with the next viewer. */
export function remoteDesktopReturnsAfter(reason: RemoteDesktopCloseReason): boolean {
  return reason === 'plugin_stopped'
}

/**
 * The reason a host closed a picture's streams for, or null when it named none. Its goodbye says
 * the same, but on a line full of the picture that is dropped with its stream.
 */
export function remoteDesktopClosedFor(
  error: PortError | undefined,
): RemoteDesktopCloseReason | null {
  const word = /^Closed: (\w+)$/.exec(error?.message ?? '')?.[1]
  return REMOTE_DESKTOP_CLOSE_REASONS.find((reason) => reason === word) ?? null
}

/** What a window hears when a host turned it away: a picture that its owner ended is over. */
export function remoteDesktopRefused(error: RemoteDesktopViewerError): RemoteDesktopViewerInbound {
  return error.reason === 'rd_owner_disconnected'
    ? { type: 'closed', reason: 'host_disconnected' }
    : { type: 'error', error }
}

/** One window's memory of how its picture ran, from which it is opened again. */
export class RemoteDesktopComeback {
  private failures = 0
  private route: RemoteDesktopRouteKind | null = null
  private routeSince = 0
  private liveSince = 0
  private afterRelay = false
  private lastRoute: RemoteDesktopRouteKind | null = null
  private avoidP2p = false
  private viewerId: string | null = null
  /** Original monotonic deadline while an early return is opening. */
  retryAt = 0
  /** The user refused a sponsor's relay, and is not asked again before opening it anew. */
  nodeDeclined = false

  /** The picture runs over `route` from now on: it opened, or it moved there. */
  live(route: RemoteDesktopRouteKind | undefined, viewerId: string | undefined, now: number): void {
    this.retryAt = 0
    const before = this.route
    if (before === null) this.liveSince = now
    else this.judge(now)
    this.afterRelay = before === 'rd-relay' || before === 'relay' || before === 'own-relay'
    this.route = route ?? null
    this.routeSince = now
    this.viewerId = viewerId ?? null
  }

  /** The line broke. */
  dropped(now: number): void {
    const settled = now - this.routeSince >= P2P_SETTLED_MS
    this.avoidP2p = this.route === 'p2p' && this.afterRelay && !settled
    this.judge(now)
    if (this.route !== null && now - this.liveSince >= PROVEN_MS) this.failures = 0
    this.route = null
  }

  /** How long to wait before the next try. */
  nextWait(): number {
    return TRY_AFTER_MS[Math.min(this.failures++, TRY_AFTER_MS.length - 1)]!
  }

  /** Whether another try may bring the picture back, or the reason has to reach the user. */
  possibleAfter(error: RemoteDesktopViewerError): boolean {
    if (error.code === 'forbidden') return false
    // Said here, of a computer that is no longer paired: the host names a reason with it.
    if (error.code === 'not_found' && !error.errorReason) return false
    if (error.errorReason && FINAL_REASONS.has(error.errorReason)) return false
    // Direct and P2P may still come back, unless the picture never ran over them.
    return !(this.lastRoute === 'rd-relay' && FINAL_AT_RELAY.has(error.relayReason))
  }

  /** What the picture is opened again with. */
  params(): Partial<RemoteDesktopBinaryViewerOpenParams> {
    return {
      bypassP2pBackoff: true,
      ...(this.lastRoute ? { lastRoute: this.lastRoute } : {}),
      ...(this.avoidP2p ? { avoidP2p: true } : {}),
      ...(this.viewerId ? { replaces: this.viewerId } : {}),
      ...(this.nodeDeclined ? { nodeDeclined: true } : {}),
    }
  }

  private judge(now: number): void {
    if (this.route === null) return
    if (this.lastRoute === null || now - this.routeSince >= PROVEN_MS) this.lastRoute = this.route
  }
}
