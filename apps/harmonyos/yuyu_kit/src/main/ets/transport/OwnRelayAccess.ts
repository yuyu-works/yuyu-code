// Company policy belongs to the actual socket. A LAN control link, a viewer and a standby can
// all be using different routes to the same computer, and a pairing has no saved computer yet.

import { CancelController } from './Transport';
import type { FrameTransport, RelayDialOptions, TransportDialer } from './Transport';
import { RelayDialCancelledError } from '../protocol/RelayDial';

interface RelayUse {
  withdrawn: boolean;
  current: () => boolean;
  revoke: () => void;
}

export class OwnRelayAccess {
  readonly allows: (origin: string) => boolean;
  private readonly account: () => string | undefined;
  private readonly uses = new Set<RelayUse>();

  constructor(allows: (origin: string) => boolean, account: () => string | undefined = () => undefined) {
    this.allows = allows;
    this.account = account;
  }

  /** Detach first. Closing a socket can synchronously start another dial or change the policy. */
  refresh(): void {
    const withdrawn = Array.from(this.uses).filter((use: RelayUse): boolean => !use.current());
    for (const use of withdrawn) {
      use.withdrawn = true;
      this.uses.delete(use);
    }
    for (const use of withdrawn) {
      try {
        use.revoke();
      } catch {
        // A failed close callback must not leave the rest of the withdrawn routes open.
      }
    }
  }

  async dial(dialer: TransportDialer, origin: string, id: string, drain?: (origin: string) => void,
    pin?: string, options?: RelayDialOptions): Promise<FrameTransport> {
    let owner = this.account();
    const controller = new CancelController();
    const current = (): boolean => {
      const account = this.account();
      // An existing, still permitted route can survive the first sign-in.
      if (owner === undefined) owner = account;
      return !use.withdrawn && !controller.signal.aborted && owner === account && this.allows(origin);
    };
    const use: RelayUse = { withdrawn: false, current, revoke: (): void => controller.abort() };
    const canSend = (): boolean => current() && options?.canSend?.() !== false;
    if (!canSend() || options?.signal?.aborted) throw new RelayDialCancelledError();
    const detach = options?.signal?.onCancel((): void => controller.abort());
    this.uses.add(use);
    let socket: FrameTransport;
    try {
      socket = await dialer.dialRelay(origin, id, null, drain, pin, {
        timeoutMs: options?.timeoutMs, signal: controller.signal, canSend,
      });
    } catch (error) {
      this.uses.delete(use);
      throw error as Error;
    } finally {
      detach?.();
    }
    if (!canSend()) {
      this.uses.delete(use);
      socket.close();
      throw new RelayDialCancelledError();
    }
    // The dial race stops owning the signal once joined. Keep watching this socket until it closes.
    let closed = false;
    let onClose: ((code: number, reason: string) => void) | undefined;
    const ended = (code: number, reason: string): void => {
      if (closed) return;
      closed = true;
      this.uses.delete(use);
      onClose?.(code, reason);
    };
    use.revoke = (): void => {
      controller.abort();
      try {
        ended(1008, 'Relay no longer allowed');
      } finally {
        socket.close();
      }
    };
    socket.onClose(ended);
    const tracked: FrameTransport = {
      relayCurrent: current,
      send: (frame: Uint8Array): Promise<void> =>
        closed || use.withdrawn ? Promise.reject(new RelayDialCancelledError()) : socket.send(frame),
      close: (code?: number, reason?: string): void => {
        if (closed) return;
        try {
          ended(code ?? 1000, reason ?? 'closed');
        } finally {
          socket.close(code, reason);
        }
      },
      onFrame: (handler: (frame: Uint8Array) => void): void =>
        socket.onFrame((frame: Uint8Array): void => { if (!closed && !use.withdrawn) handler(frame); }),
      onClose: (handler: (code: number, reason: string) => void): void => {
        onClose = handler;
        if (closed) handler(1006, 'closed');
      },
    };
    return tracked;
  }
}

/** Without a company scope, use the original dialer. Owner endpoints never take tokens. */
export function dialOwnRelay(access: OwnRelayAccess | undefined, dialer: TransportDialer, origin: string, id: string,
  drain?: (origin: string) => void, pin?: string, options?: RelayDialOptions): Promise<FrameTransport> {
  return access ? access.dial(dialer, origin, id, drain, pin, options)
    : dialer.dialRelay(origin, id, null, drain, pin, options);
}
