// Coordinates on-demand host device list polling (`devices.watchList` / `devices.unwatchList`)
// across one or more foreground views.
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread, no Node/DOM globals).

export interface MobileDeviceListWatchTransport {
  watchList: () => Promise<void>;
  unwatchList: () => Promise<void>;
}

/**
 * Coordinates on-demand host device list polling (`devices.watchList` / `devices.unwatchList`)
 * across one or more foreground views:
 * - Reference-counts active consumers by token so overlapping transitions never send a premature
 *   `devices.unwatchList`.
 * - Serializes RPC calls onto a promise chain so concurrent updates never reorder watch state.
 * - Re-sends `devices.watchList` after `devices.restarted` or a new non-resume connection while
 *   at least one consumer is still on screen.
 * - Preserves host watch state across a resumed connection unless visibility changed while offline
 *   or a prior sync failed.
 * - Skips stale queued RPCs invalidated by a non-resume reconnect or `devices.restarted`.
 */
export class MobileDeviceListWatcher {
  private readonly transport: MobileDeviceListWatchTransport;
  private readonly consumers: Set<string> = new Set();
  private connected: boolean = false;
  private syncedState: 'unknown' | 'sent' = 'sent';
  private syncedWatching: boolean = false;
  private generation: number = 0;
  private resetEpoch: number = 0;
  private syncTail: Promise<void> | null = null;

  constructor(transport: MobileDeviceListWatchTransport) {
    this.transport = transport;
  }

  /** True while at least one foreground view is retaining the host's device list. */
  isWatching(): boolean {
    return this.consumers.size > 0;
  }

  /** True while `token` currently holds a watch claim. */
  isRetained(token: string): boolean {
    return this.consumers.has(token);
  }

  /** Registers `token` as an active device list consumer and sends `devices.watchList` if needed. */
  retain(token: string): void {
    if (token.length === 0) return;
    this.consumers.add(token);
    this.syncIfNeeded();
  }

  /** Releases `token`'s claim and sends `devices.unwatchList` once no consumers remain. */
  release(token: string): void {
    if (token.length === 0) return;
    this.consumers.delete(token);
    this.syncIfNeeded();
  }

  /** Pauses sending while the host connection is down until reconnect or resume. */
  disconnected(): void {
    this.connected = false;
  }

  /**
   * Called on a fresh non-resume host connection where the host starts with list watching off:
   * resets synced state to `false` and immediately re-sends `devices.watchList` if watched.
   */
  reconnected(): void {
    this.connected = true;
    this.resetEpoch += 1;
    this.generation += 1;
    this.syncedState = 'sent';
    this.syncedWatching = false;
    this.syncIfNeeded();
  }

  /**
   * Called when an existing connection resumes:
   * preserves host watch state unless visibility changed while offline or a prior sync failed.
   */
  resumed(): void {
    this.connected = true;
    this.syncIfNeeded();
  }

  /**
   * Called when the host emits `devices.restarted`, indicating the device port reset and dropped
   * its watch registration: re-sends `devices.watchList` if any view is currently watching.
   */
  onDevicesRestarted(): void {
    this.resetEpoch += 1;
    this.generation += 1;
    this.syncedState = 'sent';
    this.syncedWatching = false;
    this.syncIfNeeded();
  }

  /** Awaits all queued `devices.watchList` / `devices.unwatchList` RPCs to settle. */
  async flush(): Promise<void> {
    while (this.syncTail !== null) {
      const tail = this.syncTail;
      await tail;
      if (this.syncTail === tail) break;
    }
  }

  private syncIfNeeded(): void {
    if (!this.connected) return;
    const wantWatching = this.consumers.size > 0;
    if (this.syncedState === 'sent' && this.syncedWatching === wantWatching) {
      return;
    }
    this.syncedState = 'sent';
    this.syncedWatching = wantWatching;
    this.generation += 1;
    const currentGen = this.generation;
    const epoch = this.resetEpoch;
    const previous = this.syncTail;
    const run = async (): Promise<void> => {
      if (previous !== null) {
        await previous;
      }
      if (this.resetEpoch !== epoch) {
        return;
      }
      try {
        if (wantWatching) {
          await this.transport.watchList();
        } else {
          await this.transport.unwatchList();
        }
      } catch {
        // Mark unknown if no newer transition superseded this generation so resume/reconnect retries.
        if (this.generation === currentGen) {
          this.syncedState = 'unknown';
        }
      }
    };
    this.syncTail = run();
  }
}
