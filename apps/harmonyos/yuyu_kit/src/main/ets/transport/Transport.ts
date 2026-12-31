// Platform-agnostic transport contracts for direct LAN TCP and relay WebSockets.

import type { RdGrant } from '../protocol/RdCatalog';

/** Pure ArkTS cancellation token (no DOM AbortSignal dependency). */
export interface CancelSignal {
  readonly aborted: boolean;
  onCancel(listener: () => void): () => void;
}

class CancelToken implements CancelSignal {
  private readonly readAborted: () => boolean;
  private readonly register: (listener: () => void) => () => void;

  constructor(readAborted: () => boolean, register: (listener: () => void) => () => void) {
    this.readAborted = readAborted;
    this.register = register;
  }

  get aborted(): boolean {
    return this.readAborted();
  }

  onCancel(listener: () => void): () => void {
    return this.register(listener);
  }
}

export class CancelController {
  private listeners: (() => void)[] = [];
  private cancelled: boolean = false;
  readonly signal: CancelSignal;

  constructor() {
    this.signal = new CancelToken(
      (): boolean => this.cancelled,
      (listener: () => void): (() => void) => this.subscribe(listener),
    );
  }

  abort(): void {
    if (this.cancelled) {
      return;
    }
    this.cancelled = true;
    const pending = this.listeners;
    this.listeners = [];
    for (let i = 0; i < pending.length; i++) {
      try {
        pending[i]();
      } catch {
        // One listener failing must not prevent other sockets from closing.
      }
    }
  }

  private subscribe(listener: () => void): () => void {
    if (this.cancelled) {
      listener();
      return (): void => {};
    }
    this.listeners.push(listener);
    return (): void => {
      const index = this.listeners.indexOf(listener);
      if (index >= 0) {
        this.listeners.splice(index, 1);
      }
    };
  }
}

export interface DirectDialOptions {
  timeoutMs?: number;
  signal?: CancelSignal;
}

export interface RelayDialOptions {
  /** Checked again after the socket opens, immediately before sending the credential. */
  canSend?: () => boolean;
  /** Resolve a rotation on this socket, without giving an owner relay a credential. */
  credential?: () => string | null;
  timeoutMs?: number;
  signal?: CancelSignal;
  /** Official SPKI pin from a verified signed region list (allows scoped relay token). */
  officialPin?: string;
  /** The sponsor node dialed, as its signed list gives it: it takes only the token that names it. */
  sponsor?: SponsorTarget;
}

export interface SponsorTarget {
  id: string;
  pin: string;
}

export interface FrameTransport {
  /** For a company owner relay, recheck its actual route before handing the socket on. */
  relayCurrent?: () => boolean;
  send(frame: Uint8Array): Promise<void>;
  close(code?: number, reason?: string): void;
  onFrame(handler: (frame: Uint8Array) => void): void;
  onClose(handler: (code: number, reason: string) => void): void;
}

export interface RdDialOptions {
  /** Cancellation covers the entire viewer, including the joined socket. */
  signal: CancelSignal;
  timeoutMs: number;
  /** Recheck the authenticated caller and the live catalog before sending. */
  current: (grant: RdGrant) => boolean;
}

export interface RdTransport extends FrameTransport {
  renew(grant: RdGrant): Promise<void>;
}

export interface TransportDialer {
  dialDirect(host: string, port: number, options?: DirectDialOptions): Promise<FrameTransport>;
  dialRdRelay?(hostId: string, grant: RdGrant, options: RdDialOptions): Promise<RdTransport>;
  dialRelay(relayOrigin: string, hostId: string, token: string | null, onDrain?: (origin: string) => void,
    expectedPin?: string, options?: RelayDialOptions): Promise<FrameTransport>;
}
