import { usageLimitsText } from './UsageLimitsFormat';
import type { UsageLimitsCard } from './UsageLimitsModel';
import { subscriptionDays, subscriptionRisk } from './UsageSubscriptions';
import type { SubscriptionRisk } from './UsageSubscriptions';

export function subscriptionDateLabel(day: string, language: string): string {
  const parts = day.split('-').map(Number);
  if (language === 'zh-CN') return `${parts[1]}月${parts[2]}日`;
  return new Date(parts[0], parts[1] - 1, parts[2], 12).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function subscriptionDayLine(card: UsageLimitsCard, now: number, language: string): string {
  const plan = card.subscription;
  if (!plan) return '';
  const date = plan.date;
  if (!date) return usageLimitsText(language, 'No expiry date yet', '还没有到期日');
  const label = subscriptionDateLabel(date.day, language);
  const shown = date.source === 'estimated' ? usageLimitsText(language, `Around ${label}`, `约${label}`) : label;
  let line = plan.renews ? usageLimitsText(language, `Renews ${shown}`, `${shown}续费`) :
    usageLimitsText(language, `Expires ${shown}`, `${shown}到期`);
  if (subscriptionDays(date.day, now) < 0) {
    line = date.source === 'exact' ? usageLimitsText(language, `${label} has passed. Awaiting confirmation.`,
      `${label}过了，还没核对到新日期`) : usageLimitsText(language, `${shown} has passed`, `${shown}过了`);
  }
  if (date.source === 'user') line += usageLimitsText(language, ' · Entered by you', '（你填的）');
  if (date.source === 'exact' && date.asOf) {
    const asOf = subscriptionDateLabel(date.asOf, language);
    line += usageLimitsText(language, ` · As of ${asOf}`, ` · 截至${asOf}`);
  }
  return line;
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

export function subscriptionSummary(cards: UsageLimitsCard[], now: number, language: string): string {
  const count = (risk: SubscriptionRisk): number => cards.filter(card => subscriptionRisk(card, now) === risk).length;
  const stopped = count('stopped');
  const login = count('login');
  const soon = count('soon');
  const total = stopped + login + soon;
  if (!total) return '';
  const title = total === 1 ? '1 account needs your attention' : `${total} accounts need your attention`;
  return usageLimitsText(language, `${title}\nStopped ${stopped} · Sign in ${login} · Expiring ${soon}`,
    `${total} 个账号要你处理\n已停 ${stopped} · 要登录 ${login} · 快到期 ${soon}`);
}
