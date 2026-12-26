import type { DataLaneRoute } from './ClientDataLane';
import type { P2pFailureReason } from './P2PProtocol';

export type ViewerNetwork = 'wifi' | 'cellular' | 'vpn' | 'unknown';

const steps = ['status', 'legacy', 'listed', 'ask', 'prepare', 'prepared', 'socket', 'welcome', 'picked',
  'control', 'video', 'ready', 'frame'] as const;
type Step = typeof steps[number];

const routes = ['direct', 'p2p', 'rdRelay', 'ownRelay'];
const results = ['picture', 'offline', 'unsupported', 'install', 'enable', 'permission', 'restricted', 'owner',
  'disconnected', 'timeout', 'resolution', 'paused', 'noAddresses', 'cellular', 'localNetworkDenied', 'unreachable',
  'timedOut', 'handshake', 'failed', 'no-node', 'declined', 'signed-out', 'host-signed-out', 'policy',
  'host-policy', 'approval-timeout', 'forbidden', 'busy', 'account-limit', 'node-failed', 'unavailable', 'left',
  'lost', 'refused', 'symmetric_nat', 'udp_blocked', 'no_stun', 'ice_failed', 'rate_limited', 'closed', 'canceled'];

function result(word: string): string {
  return results.includes(word) ? word : 'unknown';
}

// SDP and trickled ICE can name the same endpoint. Keep it only long enough to count it once.
class Candidates {
  private readonly seen = new Set<string>();
  private readonly counts = new Map<string, number>();
  private firstStun?: number;

  add(line: string, ms: number): void {
    const fields = line.trim().toLowerCase().split(/\s+/);
    if (fields.length < 8 || fields[6] !== 'typ') return;
    const kind = fields[7];
    if (kind !== 'host' && kind !== 'srflx' && kind !== 'prflx') return;
    const address = fields[4];
    const key = kind + ' ' + address + ' ' + fields[5];
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const family = address.includes(':') ? '6' : /^[0-9.]+$/.test(address) ? '4' : 'Name';
    const group = kind + family;
    this.counts.set(group, (this.counts.get(group) ?? 0) + 1);
    if (kind === 'srflx' && this.firstStun === undefined) this.firstStun = ms;
  }

  summary(): string {
    let line = this.seen.size.toString();
    this.counts.forEach((n, kind) => { line += ' ' + kind + '=' + n; });
    this.seen.clear();
    if (this.firstStun !== undefined) line += ' stun=' + this.firstStun + 'ms';
    return line;
  }
}

export class PunchTrace {
  private readonly phone = new Candidates();
  private readonly host = new Candidates();
  private readonly now: () => number;
  private readonly report: (line: string) => void;
  private readonly started: number;
  private steps = '';
  private done = false;

  constructor(now: () => number, report: (line: string) => void) {
    this.now = now;
    this.started = now();
    this.report = report;
  }

  private ms(): number { return Math.round(this.now() - this.started); }

  described(local: boolean, candidates: string[]): void {
    if (this.done) return;
    this.steps += (local ? ' offer=' : ' answer=') + this.ms() + 'ms';
    for (const line of candidates) this.found(local, line);
  }

  found(local: boolean, line: string): void {
    if (!this.done) (local ? this.phone : this.host).add(line, this.ms());
  }

  finish(end: 'open' | 'phone' | 'host' | 'canceled', reason?: P2pFailureReason): void {
    if (this.done) return;
    this.done = true;
    if (end !== 'host' && end !== 'phone' && end !== 'open') end = 'canceled';
    this.report(this.steps + ' phone=' + this.phone.summary() + ' host=' + this.host.summary() +
      ' elapsed=' + this.ms() + 'ms end=' + end + (reason ? ' reason=' + result(reason) : ''));
  }
}

// One summary at the first presentation or failure, plus one line per ICE negotiation.
// All variable fields are numbers or fixed labels. Never pass an error message or a node name here.
export class ViewerTrace {
  private readonly started: number;
  private readonly now: () => number;
  private readonly write: (line: string) => void;
  private readonly network: ViewerNetwork;
  private line: string;
  private lastPunch = '';
  private done = false;

  constructor(retry: boolean, network: ViewerNetwork, now: () => number, write: (line: string) => void) {
    this.started = now();
    this.now = now;
    this.write = write;
    this.network = network === 'wifi' || network === 'cellular' || network === 'vpn' ? network : 'unknown';
    this.line = 'desktop ' + (retry ? 'retry' : 'open') + ' network=' + this.network;
  }

  private elapsed(): string { return Math.round(this.now() - this.started) + 'ms'; }

  private emit(line: string): void {
    try { this.write(line); } catch { /* Local diagnostics cannot hold up a picture. */ }
  }

  punch(): PunchTrace {
    return new PunchTrace(this.now, line => {
      this.lastPunch = line;
      this.emit('punch network=' + this.network + line);
    });
  }

  mark(step: Step | DataLaneRoute): void {
    if (this.done || (!routes.includes(step) && !steps.some(label => label === step))) return;
    this.line += ' ' + step + '=' + this.elapsed();
  }

  failed(way: DataLaneRoute, reason: string): void {
    if (!this.done && routes.includes(way)) this.line += ' ' + way + '_' + result(reason) + '=' + this.elapsed();
  }

  finish(outcome: string, route?: DataLaneRoute): void {
    if (this.done) return;
    this.done = true;
    this.emit(this.line + ' ' + result(outcome) + '=' + this.elapsed() +
      (route && routes.includes(route) ? ' route=' + route : '') + this.lastPunch);
  }
}
