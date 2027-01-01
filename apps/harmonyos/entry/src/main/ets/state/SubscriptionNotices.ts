import type { HostNotificationChoices, RichAgentStatus } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import type { NotificationDeepLinkParams } from '../../../../../yuyu_kit/src/main/ets/model/ExternalNavigationPlan';
import type { HostWireEvent } from './LiveSessions';
import { subscriptionExpiryTitle } from '../yuyu/YuyuSoundText';

export interface SubscriptionNoticeSource {
  hostId: string;
  hostName: string;
  agents: RichAgentStatus[];
  choices?: HostNotificationChoices;
  language: string;
}

interface SubscriptionItem {
  key: string;
  soon?: Object;
}

interface SubscriptionEvent {
  kind?: string;
  away?: boolean;
  items?: SubscriptionItem[];
  title?: string;
  body?: string;
  key?: string;
  keys?: string[];
  level?: string;
  agentId?: string;
  route?: string;
}

interface SubscriptionLink extends NotificationDeepLinkParams {
  hostId: string;
}

export interface SubscriptionNotice {
  link: SubscriptionLink;
  keys: string[];
  title: string;
  text: string;
  additionalText: string;
  stopped: boolean;
}

// Never display notification payload text, account identifiers or an email used as a display name.
function safeName(name: string | undefined, fallback: string, source: SubscriptionNoticeSource, route?: string): string {
  const text = name?.trim() ?? '';
  if (!/^[\p{L}\p{M}\p{N} ._'’()-]+$/u.test(text) || !/\p{L}/u.test(text) ||
    /\d{5}|[a-f0-9]{8}-[a-f0-9]{4}-|(?:^|\W)(?:acct|account|org|user)[-_]|[a-z0-9]{18}/i.test(text)) return fallback;
  const lower = text.toLowerCase();
  if (typeof route === 'string' && route && lower.includes(route.toLowerCase())) return fallback;
  for (const agent of source.agents) {
    const id = agent.account?.id;
    if (id && lower.includes(id.toLowerCase())) return fallback;
  }
  return text;
}

export function subscriptionWithdrawal(raw: Object): boolean {
  const event = raw as SubscriptionEvent;
  return Array.isArray(event.items) && event.items.length === 0 && event.level === 'soon' &&
    typeof event.key === 'string' && event.key.trim().length > 0 && event.title === '' && event.body === '' &&
    event.agentId === undefined && event.keys === undefined;
}

interface WaitingSubscription {
  generation: number;
  requestId?: number;
  event?: HostWireEvent;
}

export interface SubscriptionDelivery {
  selectSubscriptionOwner(owner: string, hosts?: string[]): void;
  observeSubscriptions(keys?: Set<string>): void;
  forgetSubscriptions(hostId?: string, hosts?: string[]): void;
  subscriptionPaired(hostId: string): void;
  flushSubscriptionRemovals(): void;
}

// A connection can replay the latest snapshot before notifications.get answers. Keep
// only that snapshot for each computer and never use choices from the previous link.
export class SubscriptionInbox {
  private waiting: Map<string, WaitingSubscription> = new Map();
  private readonly delivery: SubscriptionDelivery;
  readingOwner: boolean = false;

  constructor(delivery: SubscriptionDelivery) {
    this.delivery = delivery;
  }

  selectOwner(owner?: string, hosts?: string[]): boolean {
    const pending = this.readingOwner;
    this.readingOwner = owner === undefined;
    if (owner === undefined) return false;
    this.delivery.selectSubscriptionOwner(owner, hosts);
    return pending;
  }

  // The account can finish loading without replacing the live connection. Track the
  // snapshot's own generation, including a first packet that beat the welcome callback.
  welcome(hostId: string, generation: number, resumed: boolean): void {
    const pending = this.waiting.get(hostId);
    if (!pending) return;
    if (!resumed && pending.generation !== 0 && pending.generation !== generation) this.waiting.delete(hostId);
    else pending.generation = generation;
  }

  connected(hostId: string, requestId: number): void {
    const pending = this.waiting.get(hostId);
    if (pending) pending.requestId = requestId;
    else this.waiting.set(hostId, { requestId, generation: 0 });
  }

  hold(hostId: string, event: HostWireEvent, generation: number, choices?: HostNotificationChoices): boolean {
    if (event.type !== 'host:attention' || (event.raw as SubscriptionEvent)?.kind !== 'subscription-expiry') return false;
    const pending = this.waiting.get(hostId);
    // Muted and deferred snapshots still establish that a delivered item is current.
    if (!this.readingOwner && (pending || !choices?.subscriptionExpiry)) {
      this.delivery.observeSubscriptions(activeSubscriptionKeys(event.raw));
    }
    if (choices && !pending && !this.readingOwner) return false;
    // Withdraw immediately, even if the computer never answers.
    const withdraw = subscriptionWithdrawal(event.raw);
    this.waiting.set(hostId, { generation, requestId: pending?.requestId, event: withdraw ? undefined : event });
    return !withdraw;
  }

  holds(hostId: string): boolean {
    return this.waiting.get(hostId)?.event !== undefined;
  }

  confirmed(hostId: string, requestId?: number): HostWireEvent | undefined {
    const pending = this.waiting.get(hostId);
    if (!pending || (pending.requestId !== undefined && (requestId === undefined || requestId < pending.requestId))) {
      return undefined;
    }
    if (this.readingOwner) {
      pending.requestId = undefined;
      return undefined;
    }
    this.waiting.delete(hostId);
    return pending?.event;
  }

  disconnect(hostId?: string): void {
    if (hostId === undefined) this.waiting.clear();
    else this.waiting.delete(hostId);
  }

  paired(hostId: string): void {
    this.delivery.subscriptionPaired(hostId);
  }

  flush(): void {
    this.delivery.flushSubscriptionRemovals();
  }

  forget(hostId?: string, hosts?: string[]): void {
    this.disconnect(hostId);
    this.delivery.forgetSubscriptions(hostId, hosts);
  }
}

// A system notification outlives the process and can outlive its deduplication receipts.
// Store only the login and member fingerprints and the system notification id.
export class DisplayedSubscriptions {
  owner: string = '';
  legacy: boolean = false;
  readonly members: Map<number, string[]> = new Map();

  constructor(text: string) {
    const rows = text.split('\n');
    const header = rows.shift();
    if (!header || !/^1:[a-f0-9]{32}(:legacy)?$/.test(header)) return;
    this.owner = header.slice(2, 34);
    this.legacy = header.endsWith(':legacy');
    for (const row of rows) {
      const fields = row.split(':');
      const id = fields.shift();
      if (!id || !/^1?[1-7][0-9]{5}$/.test(id) || fields.length === 0) continue;
      // A failed sign-out cancellation can leave an id with unknown members.
      if (fields.length === 1 && fields[0] === '') fields.pop();
      if (!fields.every((field: string): boolean => /^[a-f0-9]{32}$/.test(field))) continue;
      this.members.set(Number(id), fields);
    }
  }

  encode(excludeId?: number): string {
    if (!/^[a-f0-9]{32}$/.test(this.owner)) return '';
    const rows = ['1:' + this.owner + (this.legacy ? ':legacy' : '')];
    this.members.forEach((keys: string[], id: number): void => {
      if (id !== excludeId && keys.every((key: string): boolean => /^[a-f0-9]{32}$/.test(key))) {
        rows.push(id.toString() + ':' + keys.join(':'));
      }
    });
    return rows.join('\n');
  }
}

// Keep explicit removals across a restart. A missing computer list alone proves nothing.
export class SubscriptionRemovals {
  dirty: boolean = false;
  readonly clearing: Set<string> = new Set();
  readonly pending: Map<string, number> = new Map();

  constructor(text: string) {
    const rows = text.split('\n');
    if (rows.shift() !== '1') return;
    for (const row of rows) {
      if (!/^[a-f0-9]{32}:1?[1-7][0-9]{5}$/.test(row)) continue;
      this.pending.set(row.slice(0, 32), Number(row.slice(33)));
    }
  }

  encode(): string {
    const rows = ['1'];
    this.pending.forEach((id: number, sender: string): void => {
      if (/^[a-f0-9]{32}$/.test(sender)) rows.push(sender + ':' + id.toString());
    });
    return rows.length > 1 ? rows.join('\n') : '';
  }
}

const RECEIPT_LIMIT: number = 256;
const RECEIPT_DAYS: number = 14;

interface SubscriptionReceipt {
  sender: string;
  day: number;
}

function utcDay(): number {
  return Math.floor(Date.now() / 86400000);
}

// Keep a single sender per item across computers. Only fingerprints and UTC day
// numbers are persisted. Older receipts without a confirmed owner cannot be reused.
export class SubscriptionReceipts {
  readonly owner: string;
  private delivered: Map<string, SubscriptionReceipt> = new Map();

  constructor(owner: string, text: string) {
    this.owner = owner;
    const rows = text.split('\n');
    if (!owner || rows.shift() !== owner) return;
    const today = utcDay();
    for (const row of rows.slice(-RECEIPT_LIMIT)) {
      if (!/^[a-f0-9]{32}:[a-f0-9]{32}:[0-9]{1,8}$/.test(row)) continue;
      const fields = row.split(':');
      const day = Number(fields[2]);
      if (day <= today && today - day < RECEIPT_DAYS) this.delivered.set(fields[0], { sender: fields[1], day });
    }
  }

  seen(): Set<string> {
    return new Set<string>(Array.from(this.delivered.keys()));
  }

  // A repeat renews an existing receipt at most once a day. It cannot change the
  // sender or claim a previously undelivered item.
  observe(keys?: Set<string>): boolean {
    const today = utcDay();
    let changed = false;
    this.delivered.forEach((receipt: SubscriptionReceipt, key: string): void => {
      if (receipt.day > today || today - receipt.day >= RECEIPT_DAYS) {
        this.delivered.delete(key);
        changed = true;
      } else if (receipt.day < today && keys?.has(key)) {
        receipt.day = today;
        changed = true;
      }
    });
    return changed;
  }

  remember(keys: string[], sender: string): void {
    const day = utcDay();
    for (const key of keys) this.delivered.set(key, { sender, day });
    if (this.delivered.size > RECEIPT_LIMIT) {
      for (const key of Array.from(this.delivered.keys()).slice(0, -RECEIPT_LIMIT)) this.delivered.delete(key);
    }
  }

  forget(sender?: string): void {
    if (sender === undefined) this.delivered.clear();
    else this.delivered.forEach((receipt: SubscriptionReceipt, key: string): void => {
      if (receipt.sender === sender) this.delivered.delete(key);
    });
  }

  encode(): string {
    if (!/^[a-f0-9]{32}$/.test(this.owner)) return '';
    const rows: string[] = [];
    this.delivered.forEach((receipt: SubscriptionReceipt, key: string): void => {
      if (/^[a-f0-9]{32}$/.test(key) && /^[a-f0-9]{32}$/.test(receipt.sender)) {
        rows.push(key + ':' + receipt.sender + ':' + receipt.day.toString());
      }
    });
    return rows.length > 0 ? this.owner + '\n' + rows.join('\n') : '';
  }
}

// The host already includes the warning threshold in the item fingerprint. Older
// events may carry arbitrary labels instead. Keep those only in memory, by level.
function receiptKey(key: string): string {
  const id = key.substring(key.indexOf('/') + 1);
  return /^[a-f0-9]{32}$/.test(id) ? id : key;
}

// A mixed snapshot is marked stopped if even one subscription stopped. The rest can still be soon.
function subscriptionKeys(event: SubscriptionEvent): string[] {
  const keys: Set<string> = new Set();
  if (event.items !== undefined) {
    if (!Array.isArray(event.items)) return [];
    for (const item of event.items) {
      if (!item || typeof item.key !== 'string' || !item.key.trim()) return [];
      keys.add((item.soon ? 'soon/' : 'stopped/') + item.key);
    }
  } else if (Array.isArray(event.keys)) {
    for (const key of event.keys) {
      if (typeof key === 'string' && key.trim()) keys.add(event.level + '/' + key);
    }
  } else {
    keys.add(event.level + '/' + event.key);
  }
  return Array.from(keys);
}

// Only a complete snapshot can retract pending items. Older flat alerts have no item list.
export function activeSubscriptionKeys(raw: Object): Set<string> | undefined {
  const event = raw as SubscriptionEvent;
  if (!Array.isArray(event.items) || (event.level !== 'soon' && event.level !== 'stopped') ||
    typeof event.key !== 'string' || !event.key.trim()) return undefined;
  const keys = subscriptionKeys(event);
  return keys.length > 0 || subscriptionWithdrawal(raw) ? new Set<string>(keys.map(receiptKey)) : undefined;
}

export function subscriptionNotice(raw: Object, source: SubscriptionNoticeSource,
  showDetails: boolean, seen: Set<string>): SubscriptionNotice | undefined {
  const event = raw as SubscriptionEvent;
  const choices = source.choices;
  // A legacy computer cannot confirm absence for an away-only alert.
  if (!source.hostId || /[/@＠\s\x00-\x1f]/.test(source.hostId) ||
    choices?.subscriptionExpiry !== true || (choices.onlyAway && event.away !== true) ||
    (event.level !== 'soon' && event.level !== 'stopped') ||
    typeof event.key !== 'string' || !event.key.trim()) return undefined;
  const keys = subscriptionKeys(event).filter(key => !seen.has(receiptKey(key)));
  if (keys.length === 0) return undefined;
  const stopped = keys.some(key => key.startsWith('stopped/'));
  const zh = source.language.toLowerCase().startsWith('zh');
  const heading = subscriptionExpiryTitle(source.language);
  const computer = safeName(source.hostName, zh ? '电脑' : 'Computer', source, event.route);
  // The live profile is only a display hint. A tap can follow a sign-in change, and the
  // usage card key cannot verify the host's expiry route against a fresh account snapshot.
  const link: SubscriptionLink = { kind: 'usage', hostId: source.hostId };
  const agent = event.keys === undefined && event.agentId ?
    source.agents.find(item => item.id === event.agentId) : undefined;
  const detail = showDetails && choices.details;
  let title = heading;
  let text = zh ? '有个订阅要你处理' : 'A subscription needs your attention.';
  if (detail && agent) {
    const label = safeName(agent.name, zh ? '智能体' : 'Agent', source, event.route);
    title = stopped ? (zh ? label + '的订阅停了' : label + ' subscription stopped') :
      (zh ? label + '的订阅快到期了' : label + ' subscription expires soon');
    text = stopped ? (zh ? '没续费，或者扣款没成。' : 'The plan wasn’t renewed or payment failed.') :
      (zh ? '打开账号查看到期日和自动续费设置。' : 'Check the expiry date and automatic renewal settings.');
  } else if (detail && event.keys !== undefined) {
    const count = keys.length;
    title = zh ? `${count} 个账号要你处理` : count === 1 ? '1 account needs your attention' :
      `${count} accounts need your attention`;
    text = zh ? '打开套餐限额查看详情。' : 'Open plan limits for details.';
  }
  return { link, keys: keys.map(receiptKey), title, text, stopped,
    additionalText: detail ? heading + ' · ' + computer : computer };
}
