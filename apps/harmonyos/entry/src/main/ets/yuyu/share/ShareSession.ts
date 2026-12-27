import type { PublishedArtifact, ShareAccess, SharingStatus } from '../../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import { HostCallError } from '../../state/HostSessions';
import { buildSharingNewCodeParams, buildSharingPublishParams, buildSharingSetAccessParams,
  buildSharingUpdateParams } from '../../state/ArtifactsProtocol';
import { actionLevel, canSend, destination, sharePage, targets } from './SharePage';
import type { Destination, ShareAction, ShareFailure, SharePage, SharePageData } from './SharePage';

export interface ShareInput {
  head: number;
  shown: number;
  connection: number;
  cloudEnabled: boolean;
  companyOff: boolean;
}

export interface ShareClient {
  input: () => ShareInput;
  publishes: () => Promise<boolean>;
  refresh: () => Promise<SharingStatus | undefined>;
  write: (method: string, params: Object, current: () => boolean) => Promise<SharingStatus | undefined>;
  changed: () => void;
}

export type Availability = 'loading' | 'ready' | 'unsupported' | 'forbidden' | 'failed' | 'pending' | 'unreached';

export interface ShareSnapshot {
  serial: number;
  availability: Availability;
  data: SharePageData;
  plan: SharePage;
}

export type ShareItemKind = 'copy' | 'send' | 'code' | 'link';

export interface ShareItem {
  text: string;
  sensitive: boolean;
}

export function shareItem(snapshot: ShareSnapshot, kind: ShareItemKind, label: string): ShareItem | undefined {
  const page = snapshot.data.page;
  const plan = snapshot.plan;
  if (snapshot.availability !== 'ready' || !page || !plan.open) return undefined;
  if (kind === 'link') return { text: page.url, sensitive: false };
  if (kind === 'send' && !canSend(plan)) return undefined;
  const code = plan.buttons[0] === 'copyLinkAndCode' ? page.code : undefined;
  if (kind === 'code') return code ? { text: code.toUpperCase(), sensitive: true } : undefined;
  if (plan.buttons[0] !== 'copyLink' && !code) return undefined;
  return { text: code ? page.url + '\n' + label + ': ' + code : page.url, sensitive: !!code };
}

export function countVisitors(snapshot: ShareSnapshot): boolean {
  const data = snapshot.data;
  const page = data.page;
  return snapshot.availability === 'ready' && data.cloudEnabled && data.status?.kettu.offered !== false &&
    page?.target === 'kettu' && !page.otherAccount && !page.unconfirmed && !page.takenDown && page.access !== 'private';
}

interface Selection {
  connection: number;
  cloudEnabled: boolean;
  companyOff: boolean;
  head: number;
  version: number;
  page?: PublishedArtifact;
  target?: Destination;
  account?: string;
  access: ShareAccess;
  closed: boolean;
  auto: boolean;
  receipt: 'none' | 'pending' | 'unmatched';
}

function sameSelection(a: Selection, b: Selection): boolean {
  return a.connection === b.connection && a.cloudEnabled === b.cloudEnabled && a.companyOff === b.companyOff &&
    a.head === b.head && a.version === b.version && a.target === b.target && a.account === b.account &&
    a.access === b.access && a.closed === b.closed && a.auto === b.auto && a.receipt === b.receipt &&
    JSON.stringify(a.page) === JSON.stringify(b.page);
}

function unavailable(error: Error): Availability {
  if (error instanceof HostCallError) {
    if (error.code === 'forbidden') return 'forbidden';
    if (error.code === 'unknown_method') return 'unsupported';
  }
  return 'failed';
}

// One session belongs to one host and artifact. Buttons retain only a serial, never a code or a request.
export class ShareSession {
  private id: string;
  private client: ShareClient;
  private status?: SharingStatus;
  private selection?: Selection;
  private target?: Destination;
  private choice: ShareAccess = 'private';
  private doing?: ShareAction;
  private failure?: ShareFailure;
  private checkFailed: boolean = false;
  private destinationChanged: boolean = false;
  private read: Availability = 'loading';
  private serial: number = 0;
  private turn: number = 0;
  private revision: number = 0;
  private active: boolean = true;

  constructor(id: string, client: ShareClient) {
    this.id = id;
    this.client = client;
  }

  private current(): Selection {
    const input = this.client.input();
    const status = this.status;
    const page = status?.published.find((item: PublishedArtifact): boolean => item.id === this.id);
    const receipt = page ? undefined : status?.unanswered?.find(item => item.id === this.id);
    const target = destination({ status, page, target: this.target, choice: this.choice,
      cloudEnabled: input.cloudEnabled, companyOff: input.companyOff });
    return {
      connection: input.connection, cloudEnabled: input.cloudEnabled, companyOff: input.companyOff,
      head: input.head, version: page ? input.head : input.shown, page, target,
      access: page?.access ?? (target === 'cloudflare' ? 'public' : this.choice),
      account: target === 'cloudflare' ? status?.cloudflare?.accountId : status?.kettu.accountEmail,
      auto: page?.target === 'kettu' && status?.auto?.enabled === true,
      closed: target === 'kettu' && status?.kettu.offered === false,
      receipt: !receipt ? 'none' : receipt.unmatched ? 'unmatched' : 'pending'
    };
  }

  private reset(): void {
    this.failure = undefined;
    this.checkFailed = false;
    this.destinationChanged = false;
    this.serial++;
  }

  private sync(): Selection {
    const next = this.current();
    const old = this.selection;
    // A lookup that did not reach the service cannot settle an earlier unmatched receipt.
    if (old?.receipt === 'unmatched' && next.receipt === 'none' && !next.page &&
      this.status?.kettu.unreached && this.failure?.what === 'publish') next.receipt = 'unmatched';
    if (old && !sameSelection(old, next)) {
      this.reset();
      this.destinationChanged = !next.page && !!old.target &&
        (old.target !== next.target || old.account !== next.account);
    }
    this.selection = next;
    return next;
  }

  receive(status: SharingStatus): void {
    if (!this.active) return;
    const changed = this.status?.kettu.unreached !== status.kettu.unreached;
    this.status = status;
    this.revision++;
    this.sync();
    if (changed) this.serial++;
    this.client.changed();
  }

  snapshot(visitors?: number): ShareSnapshot {
    const selected = this.sync();
    const status = this.status;
    let availability = this.read;
    if (!this.active || selected.connection < 0) availability = 'failed';
    if (availability === 'ready' && !selected.page) {
      if (selected.receipt === 'pending') availability = 'pending';
      else if (!selected.companyOff && !this.failure && selected.cloudEnabled && status?.kettu.accountEmail &&
        !status.cloudflare && status.kettu.offered !== true &&
        (status.kettu.unreached || status.kettu.offered === undefined)) availability = 'unreached';
    }
    const data: SharePageData = {
      status: availability === 'ready' ? status : undefined, page: selected.page, head: selected.head,
      cloudEnabled: selected.cloudEnabled, companyOff: selected.companyOff, choice: this.choice,
      target: selected.target, visitors, doing: this.doing, failed: this.failure,
      unmatched: selected.receipt === 'unmatched', destinationChanged: this.destinationChanged, checkFailed: this.checkFailed
    };
    const plan = sharePage(data);
    if ((availability === 'pending' || availability === 'unreached') && selected.cloudEnabled &&
      status?.kettu.accountEmail && status.kettu.unreached) plan.refreshProblem = 'unreached';
    return { serial: this.serial, availability, data, plan };
  }

  private async load(turn: number): Promise<boolean> {
    const before = this.revision;
    const status = await this.client.refresh();
    if (turn !== this.turn || !status) return false;
    if (before !== this.revision) return JSON.stringify(status) === JSON.stringify(this.status);
    this.receive(status);
    return true;
  }

  async open(): Promise<void> {
    if (!this.active) return;
    const turn = ++this.turn;
    const connection = this.sync().connection;
    this.serial++;
    this.read = connection < 0 ? 'failed' : 'loading';
    this.client.changed();
    if (connection < 0) return;
    const revision = this.revision;
    try {
      const supported = await this.client.publishes();
      if (turn !== this.turn || connection !== this.client.input().connection) return;
      if (!supported) {
        this.reset();
        this.read = 'unsupported';
        return;
      }
      const loaded = await this.load(turn);
      if (turn !== this.turn || connection !== this.client.input().connection) return;
      if (!loaded && revision === this.revision) throw new Error('No sharing status');
      this.read = 'ready';
      if (loaded && (!this.status?.kettu.unreached || this.selection?.target !== 'kettu')) {
        if (this.failure?.what === 'publish') this.reset();
        else this.checkFailed = false;
      }
    } catch (error) {
      if (turn !== this.turn) return;
      this.sync();
      this.read = unavailable(error as Error);
      if (this.read !== 'failed') this.reset();
      else if (revision !== this.revision || (this.checkFailed && this.failure)) this.read = 'ready';
    } finally {
      if (turn === this.turn) {
        this.serial++;
        this.client.changed();
      }
    }
  }

  close(): void {
    this.active = false;
    this.turn++;
    this.status = undefined;
    this.selection = undefined;
    this.reset();
  }

  select(serial: number, value: ShareAccess | Destination): void {
    const button = this.snapshot();
    const status = this.status;
    if (this.checkFailed || !status || serial !== button.serial || button.availability !== 'ready' || button.data.page || this.doing) return;
    if (value === 'kettu' || value === 'cloudflare') {
      if (!button.plan.publishTo || !targets(status, button.data.cloudEnabled).includes(value)) return;
      this.target = value;
    } else {
      if (button.plan.levels !== 'on') return;
      this.choice = value;
    }
    this.reset();
    this.selection = this.current();
    this.client.changed();
  }

  item(serial: number, kind: ShareItemKind, label: string): ShareItem | undefined {
    const now = this.snapshot();
    return serial === now.serial ? shareItem(now, kind, label) : undefined;
  }

  private permits(action: ShareAction, button: ShareSnapshot): boolean {
    const plan = button.plan;
    const page = button.data.page;
    const next = actionLevel(action);
    if (next) return !!page && plan.levels === 'on' && plan.selected !== next;
    if (action === 'newCode') return plan.code && plan.levels === 'on';
    if (action === 'unpublish') return plan.unpublish === 'on';
    if (action === 'update') return !!page && !button.data.companyOff && plan.unpublish === 'on' && plan.open &&
      (plan.notice === 'newer' || button.data.failed?.what === 'update');
    return !page && !!button.data.target && (plan.buttons[0] === 'publish' ||
      (plan.buttons[0] === 'retry' && button.data.failed?.what === 'publish'));
  }

  async perform(serial: number, action: ShareAction, confirmed: boolean = false): Promise<void> {
    const button = this.snapshot();
    if (this.checkFailed || serial !== button.serial || button.availability !== 'ready' || this.doing || !this.permits(action, button)) return;
    if (!confirmed && (action === 'access:public' || action === 'unpublish')) return;
    const selected = this.current();
    if ((action === 'publish' || action === 'update') && selected.version <= 0) return;
    const retry = this.failure?.what === action && (action === 'publish' || action === 'update');
    const turn = this.turn;
    this.doing = action;
    const token = ++this.serial;
    this.client.changed();
    const current = (): boolean => this.active && turn === this.turn && token === this.serial &&
      sameSelection(selected, this.current()) && (action !== 'publish' || selected.receipt === 'none' || !retry);
    try {
      if (retry) {
        let checked = false;
        try {
          checked = await this.load(turn);
        } catch (error) {
          const problem = unavailable(error as Error);
          if (turn === this.turn && problem !== 'failed') {
            this.reset();
            this.read = problem;
            return;
          }
        }
        if (turn !== this.turn || !sameSelection(selected, this.sync()) || !this.failure) return;
        if (!checked || (selected.target === 'kettu' && this.status?.kettu.unreached)) {
          this.checkFailed = true;
          return;
        }
        if (selected.receipt !== 'none') {
          this.reset();
          return;
        }
      }
      if (!current()) return;
      this.failure = undefined;
      this.checkFailed = false;
      this.destinationChanged = false;
      const before = this.revision;
      const next = actionLevel(action);
      let method: string;
      let params: Object;
      if (action === 'publish') {
        if (!selected.target) return;
        method = 'sharing.publish';
        params = buildSharingPublishParams(this.id, selected.version, selected.target, selected.access);
      } else if (action === 'update') {
        method = 'sharing.update';
        params = buildSharingUpdateParams(this.id, selected.version);
      } else if (next) {
        method = 'sharing.setAccess';
        params = buildSharingSetAccessParams(this.id, next);
      } else {
        method = action === 'newCode' ? 'sharing.newCode' : 'sharing.unpublish';
        params = buildSharingNewCodeParams(this.id);
      }
      const answer = await this.client.write(method, params, current);
      if (turn !== this.turn) return;
      if (before === this.revision && answer) {
        this.receive(answer);
      }
      const latest = this.current();
      const unchanged = action === 'publish' ? sameSelection(selected, latest) :
        action !== 'update' && JSON.stringify(selected.page) === JSON.stringify(latest.page);
      if (unchanged) {
        // A status event about a different page is not confirmation of this write.
        throw new Error('No sharing receipt');
      }
      if (action === 'update' && !answer && current()) throw new Error('No update receipt');
      if (action === 'unpublish' && !latest.page) {
        this.choice = 'private';
        this.target = undefined;
      }
    } catch (error) {
      if (!this.active || turn !== this.turn) return;
      const problem = unavailable(error as Error);
      if (problem !== 'failed') {
        if (!current()) return;
        this.reset();
        this.read = problem;
        return;
      }
      const refusal = error instanceof HostCallError ? error : undefined;
      const reason = refusal?.reason ?? (action === 'publish' ? 'unconfirmed' : 'unavailable');
      const latest = this.current();
      const page = latest.page;
      if (page?.target === 'kettu' && action !== 'update' && action !== 'publish' && !refusal?.sharingUnchanged &&
        selected.account === latest.account && JSON.stringify(page) === JSON.stringify(selected.page) &&
        ['unconfirmed', 'network', 'unavailable', 'failed'].includes(reason)) {
        // A reply can be lost before the host's sharing.changed event arrives.
        const next = actionLevel(action);
        page.unconfirmed = next && (next === 'public' || page.access === 'private') ? next : page.access;
        page.code = undefined;
      } else if (current()) {
        this.failure = { what: action, reason, error: error as Error };
      }
    } finally {
      this.doing = undefined;
      this.serial++;
      if (this.active) this.client.changed();
    }
  }
}
