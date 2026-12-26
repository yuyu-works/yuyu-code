import type { RdCredential, RdCredentialSet } from './AccountClient';
import type { RegionList } from './RelayRegions';
import { rankRdNodes, rdFamily, rdGrant, rdOriginKey, sameRdRoute } from './RdCatalog';
import type { RdGrant, RdNode, RdSwitch } from './RdCatalog';

interface Catalog {
  serial: number;
  nodes: RdNode[];
  origins: string[];
}

interface GrantSource {
  account(): string;
  session(): number;
  now(): number;
  ready(): Promise<void>;
  exchange(): Promise<RdCredentialSet | null>;
  refresh(request: RdRead): Promise<boolean>;
  preferredId(): string | undefined;
  latency(origin: string): number | null;
  persist(metadata: string): Promise<void>;
  changed(): void;
}

export interface RdRead {
  epoch: number;
  sequence: number;
  etag: string | null;
  credential: RdCredential;
  batch?: RdCredentialSet;
  viewer: boolean;
}

interface CatalogHistory {
  serial: number;
  origins: string[];
}

export function sameRdNode(left: RdNode, right: RdNode): boolean {
  return left.id === right.id && left.origin === right.origin && left.ordinary === right.ordinary &&
    left.generation === right.generation && left.pin === right.pin && left.maxStreams === right.maxStreams;
}

function distinctRoutes(nodes: RdNode[], official: RegionList): RdNode[] {
  return nodes.filter(node => !official.regions.some(region =>
    region.id === node.id || rdOriginKey(region.origin) === rdOriginKey(node.origin) ||
    rdOriginKey(region.origin) === rdOriginKey(node.ordinary)));
}

// Only the serial floor and the addresses barred from self-hosted routing survive a restart.
export class RdGrantStore {
  private readonly source: GrantSource;
  private serial = -1;
  private origins = new Set<string>();
  private durable = false;
  private writing: Promise<void> = Promise.resolve();
  private account = '';
  private session = -1;
  private epoch = 0;
  private sequence = 0;
  private family = '';
  private etag: string | null = null;
  private nodes: RdNode[] = [];
  private grants = new Map<string, RdGrant>();
  private held: RdCredential | null = null;
  private retryAt = new Map<string, number>();
  private pending: Promise<boolean> | null = null;

  constructor(source: GrantSource) {
    this.source = source;
  }

  restore(text: string): void {
    if (text) {
      const saved = JSON.parse(text) as CatalogHistory;
      if (!Number.isSafeInteger(saved.serial) || saved.serial < 0 || !Array.isArray(saved.origins) ||
          !saved.origins.every(origin => typeof origin === 'string')) return;
      this.origins = new Set(saved.origins);
      this.serial = saved.serial;
    }
    this.durable = true;
  }

  isSponsor(origin: string): boolean {
    return this.origins.has(rdOriginKey(origin));
  }

  // Never let a response from a previous account, sign-in or policy restore a route.
  sync(): void {
    const account = this.source.account();
    const session = this.source.session();
    if (this.session === session && this.account === account) return;
    this.account = account;
    this.session = session;
    this.reset();
  }

  private reset(): void {
    this.epoch++;
    this.pending = null;
    this.family = '';
    this.retryAt.clear();
    this.clear();
  }

  private clear(): void {
    this.sequence++;
    this.etag = null;
    this.nodes = [];
    this.held = null;
    this.grants.clear();
    this.source.changed();
  }

  private active(): boolean {
    return this.account !== '' && this.source.account() === this.account && this.source.session() === this.session;
  }

  visible(): RdNode[] {
    if (!this.active()) return [];
    return this.nodes.filter(node => {
      const grant = this.grants.get(node.id);
      return !this.held || (grant && this.current(grant));
    }).map(node => ({ ...node, names: { ...node.names } }));
  }

  switchTarget(node: RdNode): RdSwitch | undefined {
    const grant = this.grants.get(node.id);
    if (!grant || !this.current(grant) || !sameRdNode(grant.node, node)) return undefined;
    return { node, authorization: grant.authorization };
  }

  current(grant: RdGrant): boolean {
    const known = this.grants.get(grant.node.id);
    const now = this.source.now();
    return this.active() && !!known && !!this.held && this.held.expiresAtMs > now &&
      known.expiresAtMs > now && grant.expiresAtMs > now && sameRdRoute(known, grant);
  }

  narrowOfficial(official: RegionList): void {
    this.narrow(distinctRoutes(this.nodes, official));
    this.source.changed();
  }

  private narrow(nodes: RdNode[]): void {
    this.etag = null;
    this.nodes = nodes;
    for (const id of this.grants.keys()) {
      if (!nodes.some(node => node.id === id)) this.grants.delete(id);
    }
  }

  begin(credential: RdCredential | null, viewer = false, batch?: RdCredentialSet): RdRead | null {
    this.sync();
    if (!credential) credential = this.held;
    if (!credential || !this.active()) return null;
    const family = rdFamily(credential, this.account, this.source.now());
    if (!family) {
      this.reset();
      return null;
    }
    if (this.family && this.family !== family) this.reset();
    this.family = family;
    return { epoch: this.epoch, sequence: ++this.sequence, etag: this.etag, credential, viewer, batch };
  }

  live(read: RdRead): boolean {
    return this.active() && read.epoch === this.epoch && read.sequence === this.sequence &&
      read.credential.expiresAtMs > this.source.now();
  }

  invalidate(read: RdRead): void {
    if (this.live(read)) this.clear();
  }

  // A verified forwarded list or mirror can narrow an existing view, never create one.
  async remember(catalog: Catalog): Promise<boolean> {
    const newer = catalog.serial > this.serial;
    const known = this.origins.size;
    for (const origin of catalog.origins) this.origins.add(rdOriginKey(origin));
    if (newer || known !== this.origins.size) {
      this.serial = Math.max(catalog.serial, this.serial);
      const record: CatalogHistory = { serial: this.serial, origins: Array.from(this.origins) };
      if (newer) this.narrow(this.nodes.filter(node => catalog.nodes.some(other => sameRdNode(node, other))));
      this.source.changed();
      this.writing = this.writing.then(() => this.source.persist(JSON.stringify(record))).catch(() => {
        this.durable = false;
        this.clear();
      });
    }
    await this.writing;
    return this.durable && catalog.serial === this.serial;
  }

  accept(read: RdRead, official: RegionList, sponsors: Catalog | null, etag: string | null): boolean {
    if (!this.live(read)) return false;
    if (sponsors) {
      if (!this.durable || sponsors.serial !== this.serial) {
        this.clear();
        return false;
      }
      this.nodes = distinctRoutes(sponsors.nodes, official);
      this.etag = etag && etag.length <= 512 && /^"[!#-~]+"$/.test(etag) ? etag : null;
    } else if (!read.etag || this.etag !== read.etag || (etag !== null && etag !== read.etag)) {
      this.clear();
      return false;
    }
    const next = new Map<string, RdGrant>();
    const now = this.source.now();
    for (const node of this.nodes) {
      const previous = this.grants.get(node.id);
      const old = previous && this.current(previous) && sameRdNode(previous.node, node) ? previous : undefined;
      if (read.batch) {
        const credential = read.batch.nodeTokens.get(node.id);
        const grant = credential && rdGrant(node, credential, now, old);
        if (grant) next.set(node.id, grant);
      } else if (old) next.set(node.id, old);
    }
    this.grants = next;
    // Store node secrets only in current grants so a re-added node needs a new exchange.
    if (read.batch) this.held = { token: read.batch.token, expiresAtMs: read.batch.expiresAtMs };
    this.source.changed();
    return true;
  }

  private async fetch(force: boolean, epoch: number): Promise<boolean> {
    const held = !force && this.held && this.held.expiresAtMs > this.source.now() ? this.held : null;
    const batch = held ? null : await this.source.exchange();
    const credential = held ?? batch;
    if (!credential || this.epoch !== epoch || !this.active()) return false;
    const read = this.begin(credential, true, batch ?? undefined);
    return !!read && read.epoch === epoch && await this.source.refresh(read) && this.live(read);
  }

  private async refresh(force: boolean, previous?: RdGrant): Promise<boolean> {
    if (this.pending) return this.pending;
    if (force) {
      const now = this.source.now();
      for (const [id, retry] of this.retryAt) if (retry <= now) this.retryAt.delete(id);
      const ids = previous ? [previous.node.id] : this.nodes.map(node => node.id);
      if (ids.every(id => this.retryAt.has(id))) return false;
      for (const id of ids) if (!this.retryAt.has(id)) this.retryAt.set(id, now + 60000);
    }
    const pending = this.fetch(force, this.epoch).catch(() => false);
    this.pending = pending;
    try {
      return await pending;
    } finally {
      if (this.pending === pending) this.pending = null;
    }
  }

  // The viewer may wait for consent and host preparation. Both sides of that wait
  // need a live main read. Only a new viewer may switch to a faster node.
  async acquire(previous?: RdGrant, renewal = false, rejected = false, preferred?: RdNode): Promise<RdGrant | null> {
    this.sync();
    const epoch = this.epoch;
    if (!this.active() || (previous && !this.current(previous))) return null;
    await this.source.ready();
    if (!this.active() || this.epoch !== epoch || (previous && !this.current(previous))) return null;
    for (const force of [false, true]) {
      if (!await this.refresh(force, previous) || this.epoch !== epoch || !this.active()) return null;
      if (!previous) {
        const last = preferred && this.grants.get(preferred.id);
        if (last && preferred && sameRdNode(last.node, preferred) && this.current(last)) return last;
        const id = this.source.preferredId();
        const choice = id && this.grants.get(id);
        if (choice && this.current(choice)) return choice;
        for (const node of rankRdNodes(this.nodes, origin => this.source.latency(origin))) {
          const grant = this.grants.get(node.id);
          if (grant && this.current(grant)) return grant;
        }
      } else {
        if (!this.current(previous)) return null;
        const current = this.grants.get(previous.node.id);
        if (!current) return null;
        if (!renewal) return current;
        if (current.token !== previous.token) return rejected || current.expiresAtMs > previous.expiresAtMs ? current : null;
      }
    }
    return null;
  }
}
