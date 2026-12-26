import { sameRdRoute, validRdGrant } from '../protocol/RdCatalog';
import type { ViewerAttempt } from './ViewerDial';
import type { RdGrant, RdNode } from '../protocol/RdCatalog';
import { isRelayHostId } from '../protocol/Relay';
import { localizedRegionName } from '../protocol/RelayRegions';
import type { HostRelay } from '../protocol/ProtocolTypes';
import { CancelController } from '../transport/Transport';
import type { CancelSignal, FrameTransport, RdTransport, TransportDialer } from '../transport/Transport';

export const RD_RELAY_FEATURE = 'rd-relay-v1';
export const RD_PLUGIN_ID = 'sh.kettu.remote-desktop';
const reasons = ['signed-out', 'policy', 'unavailable', 'failed', 'forbidden', 'busy', 'account-limit', 'approval-timeout'] as const;
type Reply = typeof reasons[number];
export type RdFailure = 'signed-out' | 'host-signed-out' | 'policy' | 'host-policy' | 'unsupported' |
  'no-node' | 'declined' | 'approval-timeout' | 'forbidden' | 'busy' | 'account-limit' | 'node-failed';

export interface RdApproval {
  approved(): boolean;
  remember(): void;
}

export interface RdRelayAccess {
  rdApproval?(account: string, node: RdNode): Promise<RdApproval>;
  rdAccountCurrent(account: string): boolean;
  allowsRdRelay(hostId: string, relay: HostRelay): boolean;
  isSponsorOrigin(origin: string): boolean;
  rdGrant(previous?: RdGrant, preferred?: RdNode): Promise<RdGrant | null>;
  renewRdGrant(previous: RdGrant, rejected: boolean): Promise<RdGrant | null>;
  isRdGrantCurrent(grant: RdGrant): boolean;
  onRdChange(listener: () => void): () => void;
}

interface Binding {
  regionId: string;
  generation: number;
  viewerId: string;
  purpose?: string;
}

export interface RdRequest {
  preferred?: RdNode;
  freshId?: () => string;
  hostAnswers?: () => Promise<boolean>;
  viewerId: string;
  purpose?: string;
  language?: string;
  consent?: (name: string) => Promise<boolean>;
  withdraw?: () => void;
}

// One preparation on exactly the authenticated control connection that advertised the capability.
export class RdControl {
  readonly access: RdRelayAccess;
  readonly account: string;
  readonly check: () => RdFailure | undefined;
  private readonly send: (raw: string) => Promise<void>;
  private binding?: Binding;
  private reply?: (reason?: Reply) => void;
  private onWithdraw?: (reason: RdFailure) => void;

  constructor(access: RdRelayAccess, account: string, check: () => RdFailure | undefined,
    send: (raw: string) => Promise<void>) {
    this.access = access;
    this.account = account;
    this.check = check;
    this.send = send;
  }

  get bindingActive(): boolean { return this.binding !== undefined; }

  prepare(info: Binding, onWithdraw?: (reason: RdFailure) => void): Promise<Reply | undefined> {
    if (this.binding || this.check()) return Promise.resolve('failed');
    const { regionId, generation, viewerId, purpose } = info;
    const binding: Binding = purpose !== undefined
      ? { regionId, generation, viewerId, purpose }
      : { regionId, generation, viewerId };
    this.binding = binding;
    this.onWithdraw = onWithdraw;
    const wire: Record<string, unknown> = { type: 'rd.prepare', regionId, generation, viewerId };
    if (purpose !== undefined) wire.purpose = purpose;
    const raw = JSON.stringify(wire);
    return new Promise(resolve => {
      const done = (reason?: Reply): void => {
        if (this.reply !== done) return;
        this.reply = undefined;
        clearTimeout(timer);
        resolve(reason);
      };
      const timer = setTimeout(() => done('failed'), 30000);
      this.reply = done;
      void this.send(raw).catch(() => done('failed'));
    });
  }

  receive(message: Record<string, unknown>): void {
    const b = this.binding;
    if (!b || message.type !== 'rd.prepared' || message.purpose !== b.purpose || message.regionId !== b.regionId ||
      message.generation !== b.generation || message.viewerId !== b.viewerId) return;
    if (message.reason === undefined) this.reply?.();
    else {
      const reason = reasons.find(r => r === message.reason);
      if (reason) this.reply?.(reason);
    }
  }

  // The registration can already own a socket while another path is opening video.
  withdraw(reason: RdFailure): void {
    if (this.onWithdraw) this.onWithdraw(reason);
    else this.cancel();
  }

  cancel(info?: Binding): void {
    const b = this.binding;
    if (!b || (info && (b.regionId !== info.regionId || b.generation !== info.generation ||
      b.viewerId !== info.viewerId || b.purpose !== info.purpose))) return;
    this.binding = undefined;
    this.onWithdraw = undefined;
    this.reply?.('failed');
    const wire: Record<string, unknown> = {
      type: 'rd.cancel', regionId: b.regionId, generation: b.generation, viewerId: b.viewerId,
    };
    if (b.purpose !== undefined) wire.purpose = b.purpose;
    void this.send(JSON.stringify(wire)).catch(() => {});
  }
}

export class RdDenied extends Error {
  readonly reason: RdFailure;
  constructor(reason: RdFailure) { super('Desktop relay unavailable'); this.reason = reason; }
}

export type NodeEnd = 'left' | 'refused' | 'lost';

function nodeEnd(code: number): NodeEnd {
  if (code === 1000 || code === 4404) return 'left';
  return code >= 4400 && code < 4500 ? 'refused' : 'lost';
}

function refused(code: number): RdFailure {
  if (code === 4430) return 'busy';
  if (code === 4431) return 'account-limit';
  return code === 4401 || code === 4403 ? 'forbidden' : 'node-failed';
}

function prepared(reason: Reply): RdFailure {
  if (reason === 'signed-out') return 'host-signed-out';
  if (reason === 'policy') return 'host-policy';
  if (reason === 'unavailable') return 'no-node';
  return reason === 'failed' ? 'node-failed' : reason;
}

// The viewer owns the grant, socket and timers. Never put them in a pooled data lane.
export class RdSession {
  private readonly control: RdControl;
  private readonly lifetime = new CancelController();
  private unsubscribe?: () => void;
  private unwatch?: () => void;
  private grant?: RdGrant;
  private socket?: RdTransport;
  private renewal?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private active?: Binding;
  private ended = false;
  private pendingFrames = 0;
  private pendingClose?: RdFailure;
  private closeHandler?: (code: number, reason: string) => void;
  failure?: RdFailure;
  nodeEnd?: NodeEnd;
  get node(): RdNode | undefined { return this.grant?.node; }
  name = '';
  maxStreams = 0;

  constructor(control: RdControl) { this.control = control; }

  get signal(): CancelSignal { return this.lifetime.signal; }
  get binding(): Binding | undefined { return this.active; }
  get account(): string { return this.control.account; }

  frameHandled(): void {
    if (--this.pendingFrames === 0 && this.pendingClose) this.fail(this.pendingClose);
  }

  private valid(item: RdGrant): boolean {
    return !this.ended && !this.control.check() && item.expiresAtMs > Date.now() &&
      (this.grant === item || validRdGrant(item, Date.now())) &&
      this.control.access.isRdGrantCurrent(item) && (!this.grant || sameRdRoute(item, this.grant));
  }

  check(): void {
    const reason = this.failure ?? this.control.check();
    if (reason || this.ended || (this.grant && !this.valid(this.grant))) throw new RdDenied(reason ?? 'node-failed');
  }

  private bounded<T>(work: Promise<T>, ms: number, timeoutReason: RdFailure = 'node-failed'): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let stop = (): void => {};
      const done = (): void => { clearTimeout(timer); stop(); };
      const fail = (reason: RdFailure): void => { done(); reject(new RdDenied(this.failure ?? reason)); };
      const timer = setTimeout(() => fail(timeoutReason), ms);
      stop = this.signal.onCancel(() => fail('node-failed'));
      void work.then(value => { done(); resolve(value); }, () => fail('node-failed'));
    });
  }

  async connect(id: string, request: RdRequest, dialer: TransportDialer,
    signal?: CancelSignal, timeoutMs = 10000, path?: ViewerAttempt): Promise<FrameTransport> {
    this.check();
    if (!isRelayHostId(id) || !/^[A-Za-z0-9_-]{1,128}$/.test(request.viewerId) || !dialer.dialRdRelay) {
      throw new RdDenied('no-node');
    }
    this.unsubscribe = signal?.onCancel(() => this.close());
    this.check();
    const access = this.control.access;
    const offered = await this.bounded(access.rdGrant(undefined, request.preferred), 15000);
    if (!offered || !this.valid(offered)) throw new RdDenied('no-node');
    path?.trace?.mark('listed');
    this.grant = offered;
    this.unwatch = access.onRdChange(() => {
      if (this.grant && !this.valid(this.grant)) this.fail(this.control.check() ?? 'policy');
    });
    this.check();
    const node = offered.node;
    this.name = localizedRegionName(node.name, node.names, request.language ?? '');
    this.maxStreams = node.maxStreams;
    const approval = access.rdApproval ? await access.rdApproval(this.account, node) : undefined;
    this.check();
    if (!approval?.approved()) {
      if (path) await path.turn();
      this.check();
      if (!request.consent) throw new RdDenied('declined');
      path?.trace?.mark('ask');
      path?.asking(true);
      try {
        if (!await this.bounded(request.consent(this.name), 120000, 'approval-timeout')) throw new RdDenied('declined');
        this.check();
        approval?.remember();
      } finally {
        path?.asking(false);
        request.withdraw?.();
      }
    }
    this.check();
    this.active = request.purpose !== undefined
      ? { regionId: node.id, generation: node.generation, viewerId: request.viewerId, purpose: request.purpose }
      : { regionId: node.id, generation: node.generation, viewerId: request.viewerId };
    path?.trace?.mark('prepare');
    const answer = await this.bounded(this.control.prepare(this.active, reason => this.fail(reason)), 31000);
    if (answer) throw new RdDenied(prepared(answer));
    path?.trace?.mark('prepared');
    this.check();
    // Approval and host registration can outlive the original signed view.
    const confirmed = await this.bounded(access.rdGrant(offered), 15000);
    this.check();
    if (!confirmed || !this.valid(confirmed)) throw new RdDenied('no-node');
    let grant: RdGrant = confirmed;
    for (let attempt = 0; attempt < 2; attempt++) {
      this.grant = grant;
      this.check();
      let socket: RdTransport;
      try {
        socket = await dialer.dialRdRelay(id, grant, {
          current: item => this.valid(item), signal: this.signal, timeoutMs,
        });
      } catch (error) {
        this.check();
        const code = (error as { code?: number })?.code ?? 0;
        this.nodeEnd = nodeEnd(code);
        const reason = refused(code);
        if (reason !== 'forbidden' || attempt !== 0) throw new RdDenied(reason);
        const fresh = await this.bounded(access.renewRdGrant(grant, true), 15000);
        this.check();
        if (!fresh || fresh.token === grant.token || !this.valid(fresh)) throw new RdDenied('forbidden');
        grant = fresh;
        continue;
      }
      if (!this.valid(grant)) { socket.close(); throw new RdDenied('node-failed'); }
      path?.trace?.mark('socket');
      this.socket = socket;
      this.nodeEnd = undefined;
      socket.onClose(code => {
        if (this.ended) return;
        this.nodeEnd = nodeEnd(code);
        // A host refusal can still be queued or decrypting when the socket closes.
        if (this.pendingFrames) this.pendingClose = refused(code);
        else this.fail(refused(code));
      });
      this.check();
      this.schedule(grant);
      return {
        send: async frame => { this.check(); await socket.send(frame); },
        onFrame: handler => socket.onFrame(frame => {
          if (this.nodeEnd) return;
          this.pendingFrames++;
          if (this.grant && this.valid(this.grant)) handler(frame);
          else this.fail('node-failed');
        }),
        onClose: handler => {
          this.closeHandler = handler;
          if (this.ended) handler(0, '');
        },
        close: () => this.close(),
      };
    }
    throw new RdDenied('forbidden');
  }

  private schedule(grant: RdGrant): void {
    clearTimeout(this.expiry);
    const remaining = grant.expiresAtMs - Date.now();
    this.expiry = setTimeout(() => this.fail('node-failed'), remaining);
    this.renewal = setTimeout(() => {
      void this.renew(grant).catch(() => this.fail('node-failed'));
    }, Math.max(0, remaining - 60000));
  }

  private async renew(old: RdGrant): Promise<void> {
    this.check();
    const fresh = await this.bounded(this.control.access.renewRdGrant(old, false), 15000);
    this.check();
    if (!fresh) return; // The independent expiry deadline still applies.
    if (!this.socket || !this.valid(fresh) || fresh.expiresAtMs <= old.expiresAtMs || fresh.token === old.token) {
      throw new RdDenied('node-failed');
    }
    await this.socket.renew(fresh);
    this.check();
    this.grant = fresh;
    this.schedule(fresh);
  }

  private fail(reason: RdFailure): void {
    if (this.ended) return;
    this.failure = reason;
    this.close();
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.unwatch?.();
    this.unsubscribe?.();
    clearTimeout(this.expiry);
    clearTimeout(this.renewal);
    this.lifetime.abort();
    if (this.active) this.control.cancel(this.active);
    this.socket?.close();
    this.closeHandler?.(0, '');
  }
}
