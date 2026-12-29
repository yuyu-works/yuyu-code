import { usageLimitsClock, usageLimitsText } from './UsageLimitsFormat';
import type { UsageLimitsCard } from './UsageLimitsModel';
import { localSubscriptionDay, subscriptionDays, subscriptionRisk } from './UsageSubscriptions';
import type { SubscriptionRisk } from './UsageSubscriptions';

export function subscriptionDateLabel(day: string, language: string): string {
  const parts = day.split('-').map(Number);
  if (language === 'zh-CN') return `${parts[1]}月${parts[2]}日`;
  return new Date(parts[0], parts[1] - 1, parts[2], 12).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function subscriptionBadge(card: UsageLimitsCard, now: number, language: string): string {
  const risk = subscriptionRisk(card, now);
  if (risk === 'stopped') return usageLimitsText(language, 'Plan stopped', '已停');
  if (risk === 'login') return usageLimitsText(language, 'Sign in again', '要重新登录');
  if (risk !== 'soon' || !card.subscription?.date) return '';
  const days = subscriptionDays(card.subscription.date.day, now);
  if (days === 0) return usageLimitsText(language, 'Expires today', '今天到期');
  if (days === 1) return usageLimitsText(language, 'Expires tomorrow', '明天到期');
  return usageLimitsText(language, `Expires in ${days} days`, `${days} 天后到期`);
}

export function subscriptionNote(card: UsageLimitsCard, now: number, language: string): string {
  const risk = subscriptionRisk(card, now);
  if (risk === 'stopped') return usageLimitsText(language, 'Not renewed or payment failed. New sessions can’t start.',
    '没续费，或者扣款没成。现在开不了新会话。');
  if (risk === 'login') {
    const names = Array.from(new Set(card.loginHosts ?? [])).join(' · ');
    return usageLimitsText(language, `Sign-in expired. Sign in again on ${names}.`, `登录过期了。到 ${names} 上重新登录。`);
  }
  if (risk === 'soon') return usageLimitsText(language, 'New sessions can’t start after that.', '到期后开不了新会话。');
  return '';
}

export function limitsErrorText(card: UsageLimitsCard, language: string): string {
  if (card.limitsError === 'timeout') return usageLimitsText(language, 'Reading plan usage timed out.', '读取套餐限额超时。');
  if (card.limitsError === 'offline') return usageLimitsText(language, 'Network unavailable. Couldn’t read plan usage.',
    '网络不可用，无法读取套餐限额。');
  if (card.limitsError === 'denied') return usageLimitsText(language, 'Access to plan usage was denied.', '没有权限读取套餐限额。');
  return usageLimitsText(language, 'Couldn’t read plan usage. Try again.', '无法读取套餐限额，请重试。');
}

export interface SubscriptionCopy {
  title: string;
  detail: string;
  heading: string;
  note: string;
}

function relativeDay(at: number, now: number, language: string): string {
  const day = localSubscriptionDay(new Date(at));
  const diff = subscriptionDays(day, now);
  if (diff === 0) return usageLimitsText(language, 'today', '今天');
  if (diff === -1) return usageLimitsText(language, 'yesterday', '昨天');
  return subscriptionDateLabel(day, language);
}

export function subscriptionReadTime(at: number, now: number, language: string): string {
  const day = relativeDay(at, now, language);
  const clock = language === 'zh-CN' ? usageLimitsClock(at, language) :
    new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return day + ' ' + clock;
}

// Row (title/detail) and panel (heading/note) must agree even if the host still reports an old date.
export function subscriptionCopy(card: UsageLimitsCard, now: number, language: string): SubscriptionCopy {
  const t = (en: string, zh: string): string => usageLimitsText(language, en, zh);
  const plan = card.subscription;
  const badge = subscriptionBadge(card, now, language);
  if (plan?.stoppedAt !== undefined) {
    const date = subscriptionDateLabel(localSubscriptionDay(new Date(plan.stoppedAt)), language);
    const day = relativeDay(plan.stoppedAt, now, language);
    const time = subscriptionReadTime(plan.stoppedAt, now, language);
    return { title: badge, detail: t(`Detected ${day}`, `${day}发现的`),
      heading: t(`Stopped ${date}`, `${date}停了`),
      note: t(`Not renewed or payment failed. Detected ${time}.`, `没续费，或者扣款没成。${time} 发现的。`) };
  }
  if (card.loginRequired) {
    return { title: badge, detail: '', heading: badge, note: subscriptionNote(card, now, language) };
  }
  if (!plan) return { title: '', detail: '', heading: '', note: '' };
  const date = plan.date;
  const end = t('.', '。');
  if (!date) {
    const missing = t('No date in sign-in information', '登录信息里没有日期');
    return { title: t('Set expiry date', '填到期日'), detail: missing,
      heading: t('No expiry date yet', '还没有到期日'), note: missing + end };
  }
  const label = subscriptionDateLabel(date.day, language);
  const shown = date.source === 'estimated' ? t(`around ${label}`, `约${label}`) : label;
  const days = subscriptionDays(date.day, now);
  const manual = t('Entered by you', '你填的');
  if (days < 0) {
    const past = t(`${label} has passed`, `${shown}过了`);
    const detail = date.source === 'user' ? manual : t('Awaiting confirmation', '还没核对到新日期');
    return { title: past, detail: detail, heading: past, note: detail + end };
  }
  const heading = plan.renews ? t(`Renews ${shown}`, `${shown}续费`) : t(`Expires ${shown}`, `${shown}到期`);
  const remaining = days === 0 ? (plan.renews ? t('Renews today', '今天续费') : t('Expires today', '今天到期')) :
    t(days === 1 ? '1 day left' : `${days} days left`, `还有 ${days} 天`);
  const prefix = remaining + t('. ', '。');
  if (badge) {
    return { title: badge, detail: shown, heading: heading, note: prefix + subscriptionNote(card, now, language) };
  }
  let detail = remaining;
  let source = t('From the provider’s sign-in information', '来自官网的登录信息');
  if (date.source === 'user') {
    detail = manual + ' · ' + remaining;
    source = manual;
  } else if (date.source === 'estimated') {
    source = t('Estimated monthly from the start date. Check the provider’s website', '按开通日每月续一次推算，实际以官网为准');
  } else if (date.asOf) {
    const asOf = subscriptionDateLabel(date.asOf, language);
    detail = t(`As of ${asOf}`, `截至${asOf}`);
    source += ' · ' + detail;
  }
  return { title: heading, detail: detail, heading: heading, note: prefix + source + end };
}

export interface SubscriptionSummary {
  title: string;
  detail: string;
  stopped: boolean;
}

export function subscriptionSummary(cards: UsageLimitsCard[], now: number, language: string): SubscriptionSummary {
  const count = (risk: SubscriptionRisk): number => cards.filter(card => subscriptionRisk(card, now) === risk).length;
  const stopped = count('stopped');
  const login = count('login');
  const soon = count('soon');
  const total = stopped + login + soon;
  const title = total === 1 ? '1 account needs your attention' : `${total} accounts need your attention`;
  const parts: string[] = [];
  if (stopped) parts.push(usageLimitsText(language, `Stopped ${stopped}`, `已停 ${stopped}`));
  if (login) parts.push(usageLimitsText(language, `Sign in ${login}`, `要登录 ${login}`));
  if (soon) parts.push(usageLimitsText(language, `Expiring ${soon}`, `快到期 ${soon}`));
  return { title: total ? usageLimitsText(language, title, `${total} 个账号要你处理`) : '',
    detail: parts.join(' · '), stopped: stopped > 0 };
}
