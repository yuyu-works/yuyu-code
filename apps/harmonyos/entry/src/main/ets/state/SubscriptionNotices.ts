import type { HostNotificationChoices, RichAgentStatus } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import type { NotificationDeepLinkParams } from '../../../../../yuyu_kit/src/main/ets/model/ExternalNavigationPlan';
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
  items?: SubscriptionItem[];
  title?: string;
  body?: string;
  key?: string;
  keys?: string[];
  level?: string;
  agentId?: string;
  route?: string;
}

export interface SubscriptionNotice {
  link: NotificationDeepLinkParams;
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
  return keys.length > 0 || subscriptionWithdrawal(raw) ? new Set<string>(keys) : undefined;
}

export function subscriptionNotice(raw: Object, source: SubscriptionNoticeSource,
  showDetails: boolean, seen: Set<string>): SubscriptionNotice | undefined {
  const event = raw as SubscriptionEvent;
  const choices = source.choices;
  // Unlike a push filtered by the host, a live snapshot cannot establish desktop absence.
  if (!source.hostId || /[/@＠\s\x00-\x1f]/.test(source.hostId) ||
    !choices?.subscriptionExpiry || choices.onlyAway ||
    (event.level !== 'soon' && event.level !== 'stopped') ||
    typeof event.key !== 'string' || !event.key.trim()) return undefined;
  const keys = subscriptionKeys(event).filter(key => !seen.has(key));
  if (keys.length === 0) return undefined;
  const stopped = keys.some(key => key.startsWith('stopped/'));
  const zh = source.language.toLowerCase().startsWith('zh');
  const heading = subscriptionExpiryTitle(source.language);
  const computer = safeName(source.hostName, zh ? '电脑' : 'Computer', source, event.route);
  // The live profile is only a display hint. A tap can follow a sign-in change, and the
  // usage card key cannot verify the host's expiry route against a fresh account snapshot.
  const link: NotificationDeepLinkParams = { kind: 'usage', hostId: source.hostId };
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
  return { link, keys, title, text, stopped,
    additionalText: detail ? heading + ' · ' + computer : computer };
}
