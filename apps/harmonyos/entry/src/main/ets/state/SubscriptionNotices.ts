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

interface SubscriptionFront {
  local?: boolean;
}

interface SubscriptionEvent {
  front?: SubscriptionFront;
  key?: string;
  keys?: string[];
  level?: string;
  agentId?: string;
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
function safeName(name: string | undefined, fallback: string): string {
  if (!name || !name.trim() || /[@＠\x00-\x1f\x7f]/.test(name)) return fallback;
  return name.trim();
}

export function subscriptionNotice(raw: Object, source: SubscriptionNoticeSource,
  showDetails: boolean, seen: Set<string>): SubscriptionNotice | undefined {
  const event = raw as SubscriptionEvent;
  const choices = source.choices;
  // Presence filtering belongs to the host. A local desktop viewer also confirms presence.
  if (!choices?.subscriptionExpiry || (choices.onlyAway && event.front?.local === true) ||
    (event.level !== 'soon' && event.level !== 'stopped') ||
    typeof event.key !== 'string' || !event.key.trim()) return undefined;
  const stopped = event.level === 'stopped';
  const all: string[] = [event.key];
  if (Array.isArray(event.keys)) {
    for (const key of event.keys) {
      if (typeof key === 'string' && key.trim()) all.push(key);
    }
  }
  const keys = Array.from(new Set(all)).map(key => event.level + '/' + key);
  if (seen.has(keys[0]) || (keys.length > 1 && keys.slice(1).every(key => seen.has(key)))) return undefined;
  const zh = source.language.toLowerCase().startsWith('zh');
  const heading = subscriptionExpiryTitle(source.language);
  const computer = safeName(source.hostName, zh ? '电脑' : 'Computer');
  const link: NotificationDeepLinkParams = { kind: 'usage', hostId: source.hostId };
  const id = event.agentId;
  const agent = source.agents.find(item => item.id === id);
  if (typeof id === 'string' && id && !/[@＠\s\x00-\x1f]/.test(id)) {
    link.agentId = id;
  }
  const detail = showDetails && choices.details;
  let title = heading;
  let text = zh ? '有个订阅要你处理' : 'A subscription needs your attention.';
  if (detail && link.agentId) {
    const fallback = zh ? '智能体' : 'Agent';
    const name = safeName(agent?.name, fallback);
    const label = agent?.account?.id && name.includes(agent.account.id) ? fallback : name;
    title = stopped ? (zh ? label + '的订阅停了' : label + ' subscription stopped') :
      (zh ? label + '的订阅快到期了' : label + ' subscription expires soon');
    text = stopped ? (zh ? '没续费，或者扣款没成。' : 'The plan wasn’t renewed or payment failed.') :
      (zh ? '打开账号查看到期日和自动续费设置。' : 'Check the expiry date and automatic renewal settings.');
  } else if (detail && keys.length > 1) {
    const count = keys.slice(1).filter(key => !seen.has(key)).length;
    title = zh ? `${count} 个账号要你处理` : count === 1 ? '1 account needs your attention' :
      `${count} accounts need your attention`;
    text = zh ? '打开套餐限额查看详情。' : 'Open plan limits for details.';
  }
  return { link, keys: keys.filter(key => !seen.has(key)), title, text, stopped,
    additionalText: detail ? heading + ' · ' + computer : computer };
}
