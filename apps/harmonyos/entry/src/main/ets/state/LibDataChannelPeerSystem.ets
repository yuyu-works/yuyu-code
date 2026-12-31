import {
  MAX_NOISE_MESSAGE, P2P_DATA_LABEL, P2P_LABEL, P2P_OPEN_TIMEOUT_MS, P2pPunchError, onlyDataSection, selectStunServers,
} from '@yuyu/kit';
import type {
  DesktopMediaEvent, DesktopMediaPeer, ChannelCallbacks, PeerCallbacks, PeerConnection, PeerDataChannel, PeerSystem, P2pChannelLabel,
} from '@yuyu/kit';
import { createPeer, NativePeer, PeerEvent } from 'libyuyu_rd_native.so';

const MAX_QUEUED_FRAMES: number = 16;
const LOW_WATER_BYTES: number = 256 * 1024;

// libdatachannel does not support STUN over TLS. Never downgrade a secure URL.
function iceServers(servers: ReadonlyArray<string>): string[] {
  return selectStunServers(servers.filter((url: string): boolean => !/^\s*stuns:/i.test(url)));
}

export function createMediaPeer(servers: ReadonlyArray<string>,
  receive: (event: DesktopMediaEvent) => void): DesktopMediaPeer {
  return createPeer(iceServers(servers), (event: PeerEvent): void => receive(event));
}

interface PendingWrite {
  data: Uint8Array;
  resolve: () => void;
  reject: (error: P2pPunchError) => void;
}

class LibDataChannel implements PeerDataChannel {
  readonly ordered: boolean = true;
  readonly label: string;
  private readonly native: NativePeer;
  private readonly id: number;
  private readonly release: () => void;
  private callbacks: ChannelCallbacks | null = null;
  private opened: boolean = false;
  private closed: boolean = false;
  private readonly early: Uint8Array[] = [];
  private readonly writes: PendingWrite[] = [];
  private drainTimeout: number = -1;

  constructor(native: NativePeer, id: number, label: string, release: () => void) {
    this.native = native;
    this.id = id;
    this.label = label;
    this.release = release;
  }

  get isOpen(): boolean { return this.opened && !this.closed; }
  get isClosed(): boolean { return this.closed; }

  setCallbacks(callbacks: ChannelCallbacks | null): void {
    if (this.closed) return;
    this.callbacks = callbacks;
    this.deliver();
  }

  // The opening listener is replaced by the transport in onOpen. Use the
  // current listener for each frame, including a handoff during delivery.
  private deliver(): void {
    try {
      while (this.isOpen && this.callbacks?.onMessage && this.early.length > 0) {
        this.callbacks.onMessage(this.early.shift()!);
      }
    } catch {
      this.finish(true);
    }
  }

  receive(event: PeerEvent): void {
    if (this.closed) return;
    if (event.type === 'open' && !this.opened) {
      this.opened = true;
      this.callbacks?.onOpen?.();
      this.deliver();
    } else if (event.type === 'message') {
      const frame = event.data;
      if (!frame || !frame.length || frame.length > MAX_NOISE_MESSAGE || this.early.length >= MAX_QUEUED_FRAMES) {
        this.finish(true);
        return;
      }
      this.early.push(this.isOpen && this.callbacks?.onMessage ? frame : frame.slice());
      this.deliver();
    } else if (event.type === 'low') {
      this.flush();
    } else if (event.type === 'closed') {
      this.close();
    }
  }

  send(frame: Uint8Array): Promise<void> {
    if (!this.isOpen) return Promise.reject(new P2pPunchError('closed'));
    if (!frame.length || frame.length > MAX_NOISE_MESSAGE) {
      return Promise.reject(new RangeError('Invalid peer frame length'));
    }
    if (this.writes.length >= MAX_QUEUED_FRAMES) {
      this.finish(true);
      return Promise.reject(new P2pPunchError('closed'));
    }
    return new Promise<void>((resolve, reject) => {
      this.writes.push({ data: frame.slice(), resolve: resolve, reject: reject });
      this.flush();
    });
  }

  private flush(): void {
    try {
      while (this.isOpen && this.writes.length > 0) {
        const amount = this.native.bufferedAmount(this.id);
        if (amount > LOW_WATER_BYTES) {
          if (this.drainTimeout < 0) {
            this.drainTimeout = setTimeout((): void => this.finish(true), P2P_OPEN_TIMEOUT_MS);
          }
          return;
        }
        if (this.drainTimeout >= 0) {
          clearTimeout(this.drainTimeout);
          this.drainTimeout = -1;
        }
        if (amount < 0 || !this.native.send(this.id, this.writes[0].data)) {
          this.finish(true);
          return;
        }
        this.writes.shift()!.resolve();
      }
    } catch {
      this.finish(true);
    }
  }

  private finish(failed: boolean): void {
    if (this.closed) return;
    this.closed = true;
    const callbacks = this.callbacks;
    this.callbacks = null;
    if (this.drainTimeout >= 0) clearTimeout(this.drainTimeout);
    this.early.length = 0;
    for (const write of this.writes) write.reject(new P2pPunchError('closed'));
    this.writes.length = 0;
    this.release();
    try {
      if (failed) callbacks?.onError();
      else callbacks?.onClose();
    } catch { /* A sibling channel can still be active. */ }
  }

  close(): void {
    this.finish(false);
  }
}

function supportedLabel(label: string): boolean {
  return label === P2P_LABEL || label === P2P_DATA_LABEL;
}

class LibPeerConnection implements PeerConnection {
  private readonly native: NativePeer;
  private readonly channels: Map<number, LibDataChannel> = new Map<number, LibDataChannel>();
  private callbacks: PeerCallbacks | null = null;
  private closed: boolean = false;

  constructor(servers: string[]) {
    this.native = createPeer(servers, (event: PeerEvent): void => this.receive(event));
  }

  get isClosed(): boolean { return this.closed; }

  setCallbacks(callbacks: PeerCallbacks | null): void {
    if (!this.closed) this.callbacks = callbacks;
  }

  private register(id: number, label: string): LibDataChannel {
    if (id < 0 || this.channels.has(id)) throw new P2pPunchError('ice_failed');
    const channel = new LibDataChannel(this.native, id, label, (): void => {
      this.channels.delete(id);
      if (!this.closed) {
        try { this.native.closeChannel(id); } catch { /* Already closed. */ }
      }
    });
    this.channels.set(id, channel);
    return channel;
  }

  createDataChannel(label: P2pChannelLabel, ordered: boolean): PeerDataChannel {
    if (this.closed) throw new P2pPunchError('closed');
    if (!ordered || !supportedLabel(label) || this.channels.size >= 2) throw new P2pPunchError('unsupported');
    return this.register(this.native.createChannel(label), label);
  }

  createOffer(): void {
    if (this.closed) throw new P2pPunchError('closed');
    if (!this.native.offer()) throw new P2pPunchError('ice_failed');
  }

  setRemoteAnswer(sdp: string): void {
    if (this.closed) throw new P2pPunchError('closed');
    if (!onlyDataSection(sdp) || !this.native.answer(sdp)) throw new P2pPunchError('ice_failed');
  }

  addIceCandidate(candidate: string, mid: string): void {
    if (this.closed) throw new P2pPunchError('closed');
    if (/[\r\n\0]/.test(candidate + mid) || /\btyp\s+relay\b/i.test(candidate) ||
      !this.native.candidate(candidate, mid || '0')) throw new P2pPunchError('ice_failed');
  }

  private receive(event: PeerEvent): void {
    if (this.closed) return;
    try {
      if (event.type === 'failed') {
        this.finish(event.text === 'closed' ? 'closed' : 'ice_failed');
      } else if (event.type === 'offer') {
        this.callbacks?.onLocalOffer(event.text);
      } else if (event.type === 'candidate') {
        this.callbacks?.onIceCandidate(event.text, event.mid);
      } else if (event.type === 'channel') {
        if (!this.callbacks || !supportedLabel(event.text) || this.channels.size >= 2) {
          this.native.closeChannel(event.id);
          return;
        }
        this.callbacks.onDataChannel(this.register(event.id, event.text));
      } else {
        this.channels.get(event.id)?.receive(event);
      }
    } catch {
      this.finish('ice_failed');
    }
  }

  private finish(reason?: 'ice_failed' | 'closed'): void {
    if (this.closed) return;
    this.closed = true;
    const callbacks = this.callbacks;
    this.callbacks = null;
    // Preserve the ICE diagnosis before closing an opening channel.
    if (reason) {
      try { callbacks?.onFailure(reason); } catch { /* Always release the peer. */ }
    }
    for (const channel of Array.from(this.channels.values())) channel.close();
    try { this.native.close(); } catch { /* Already closed. */ }
  }

  close(): void {
    this.finish();
  }
}

export class LibDataChannelPeerSystem implements PeerSystem {
  private readonly servers: () => ReadonlyArray<string>;

  constructor(servers: () => ReadonlyArray<string>) {
    this.servers = servers;
  }

  stunServers(): ReadonlyArray<string> {
    return iceServers(this.servers());
  }

  createPeerConnection(servers: string[]): PeerConnection {
    return new LibPeerConnection(iceServers(servers));
  }
}
