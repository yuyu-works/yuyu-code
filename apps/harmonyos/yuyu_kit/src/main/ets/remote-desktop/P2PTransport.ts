import { MAX_NOISE_MESSAGE } from '../crypto/Noise';
import type { CancelSignal, FrameTransport } from '../transport/Transport';
import { P2pPunchError } from './P2PProtocol';
import type { P2pChannelLabel } from './P2PProtocol';

export interface ChannelCallbacks {
  onOpen?: () => void;
  onMessage?: (frame: Uint8Array) => void;
  onClose: () => void;
  onError: () => void;
}

/** Native adapters retain early messages until onMessage is installed. */
export interface PeerDataChannel {
  readonly label: string;
  readonly ordered: boolean;
  readonly isOpen: boolean;
  readonly isClosed: boolean;
  setCallbacks(callbacks: ChannelCallbacks | null): void;
  /** Respect SCTP backpressure and reject pending writes on close. */
  send(frame: Uint8Array): Promise<void>;
  close(): void;
}

function closeChannel(channel: PeerDataChannel): void {
  try { channel.setCallbacks(null); } catch { /* Already disposed. */ }
  try { channel.close(); } catch { /* Already disposed. */ }
}

class PeerTransport implements FrameTransport {
  private readonly channel: PeerDataChannel;
  private readonly release: () => void;
  private readonly early: Uint8Array[] = [];
  private frameHandler?: (frame: Uint8Array) => void;
  private closeHandler?: (code: number, reason: string) => void;
  private closed = false;

  constructor(channel: PeerDataChannel, release: () => void) {
    this.channel = channel;
    this.release = release;
  }

  attach(): void {
    this.channel.setCallbacks({
      onMessage: (frame: Uint8Array): void => {
        if (this.closed) return;
        if (!frame.length || frame.length > MAX_NOISE_MESSAGE) {
          this.close();
        } else if (this.frameHandler) {
          this.frameHandler(frame);
        } else if (this.early.length < 16) {
          this.early.push(frame.slice());
        } else {
          this.close();
        }
      },
      onClose: (): void => this.close(),
      onError: (): void => this.close(),
    });
    if (this.closed || this.channel.isClosed) throw new P2pPunchError('closed');
  }

  async send(frame: Uint8Array): Promise<void> {
    if (this.closed) throw new P2pPunchError('closed');
    if (!frame.length || frame.length > MAX_NOISE_MESSAGE) throw new RangeError('Invalid peer frame length');
    try {
      await this.channel.send(frame);
    } catch {
      this.close();
      throw new P2pPunchError('closed');
    }
  }

  onFrame(handler: (frame: Uint8Array) => void): void {
    this.frameHandler = handler;
    while (!this.closed && this.early.length > 0) handler(this.early.shift()!);
  }

  onClose(handler: (code: number, reason: string) => void): void {
    if (this.closed) handler(0, 'closed');
    else this.closeHandler = handler;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.early.length = 0;
    this.frameHandler = undefined;
    closeChannel(this.channel);
    this.release();
    const handler = this.closeHandler;
    this.closeHandler = undefined;
    try { handler?.(0, 'closed'); } catch { /* Let sibling channels finish closing. */ }
  }
}

type Finish = (error?: P2pPunchError) => void;

/** Bound one control and one data transport to the lifetime of one peer. */
export class SharedPeerConnection {
  private readonly live = new Map<P2pChannelLabel, PeerTransport>();
  private readonly opening = new Map<P2pChannelLabel, Finish>();
  private readonly onEmpty: () => void;
  private closed = false;

  constructor(onEmpty: () => void) {
    this.onEmpty = onEmpty;
  }

  has(label: P2pChannelLabel): boolean {
    return this.live.has(label) || this.opening.has(label);
  }

  openChannel(channel: PeerDataChannel, label: P2pChannelLabel, timeoutMs: number,
    signal?: CancelSignal, onAttached?: () => void): Promise<FrameTransport> {
    if (this.closed || channel.label !== label || !channel.ordered || this.has(label)) {
      closeChannel(channel);
      return Promise.reject(new P2pPunchError('closed'));
    }
    return new Promise<FrameTransport>((resolve, reject) => {
      let done = false;
      let unsubscribe: (() => void) | undefined;
      const cancel = (): void => finish(new P2pPunchError('closed'));
      const timer = setTimeout((): void => finish(new P2pPunchError('timeout')), timeoutMs);
      const finish: Finish = (error?: P2pPunchError): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        unsubscribe?.();
        this.opening.delete(label);
        if (error || signal?.aborted || channel.isClosed || this.closed) {
          closeChannel(channel);
          reject(error ?? new P2pPunchError('closed'));
          this.checkEmpty();
          return;
        }
        // Claim the result before removing temporary listeners. Both registration
        // and a late timeout can invoke these synchronously during handoff.
        const transport = new PeerTransport(channel, (): void => {
          this.live.delete(label);
          this.checkEmpty();
        });
        this.live.set(label, transport);
        try {
          channel.setCallbacks(null);
          transport.attach();
          onAttached?.();
          resolve(transport);
        } catch {
          transport.close();
          reject(new P2pPunchError('closed'));
        }
      };
      this.opening.set(label, finish);
      try {
        unsubscribe = signal?.onCancel(cancel);
        if (done) {
          unsubscribe?.();
          return;
        }
        channel.setCallbacks({
          onOpen: (): void => finish(),
          onClose: cancel,
          onError: (): void => finish(new P2pPunchError('ice_failed')),
        });
        if (done) return;
        if (signal?.aborted || channel.isClosed) cancel();
        else if (channel.isOpen) finish();
      } catch {
        finish(new P2pPunchError('ice_failed'));
      }
    });
  }

  close(error: P2pPunchError): void {
    if (this.closed) return;
    this.closed = true;
    for (const finish of Array.from(this.opening.values())) finish(error);
    for (const transport of Array.from(this.live.values())) transport.close();
  }

  private checkEmpty(): void {
    if (!this.closed && this.live.size === 0 && this.opening.size === 0) this.onEmpty();
  }
}
