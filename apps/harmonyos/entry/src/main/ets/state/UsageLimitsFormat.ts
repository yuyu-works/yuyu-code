import { UsageFormat } from '../components/UsageFormat';
import { formattedPlanPercent, shownPlanPercent, usageLimitsLength, usageLimitsScope } from './UsageLimitsModel';
import type { UsageExternalCard, PlanLimitDisplayMode, UsageLimitsBalance, UsageLimitsClosest, UsageLimitsPool, UsageLimitsFullest, UsageLimitsWindow } from './UsageLimitsModel';

export function usageLimitsText(language: string, en: string, zh: string): string {
  return language === 'zh-CN' ? zh : en;
}

export function externalWindowValue(window: UsageLimitsWindow, mode: PlanLimitDisplayMode): string {
  return window.usedPercent == null ? '—' : formattedPlanPercent(window.usedPercent, mode, window.state === 'reached');
}

export function externalQuotaNote(card: UsageExternalCard, now: number, language: string): string {
  const t = (en: string, zh: string): string => usageLimitsText(language, en, zh);
  let note = '';
  if (card.state === 'reading') note = t('Reading…', '正在读取…');
  else if (card.state === 'needs_setup') note = t('Set up on the computer', '请在电脑上配置');
  else if (card.state === 'disabled') note = t('Disabled', '已停用');
  else if (card.state === 'stale') note = t('Out of date', '读数已过期');
  else if (card.state === 'error') {
    if (card.failure === 'denied') note = t('Access denied', '没有读取权限');
    else if (card.failure === 'timeout') note = t('Read timed out', '读取超时');
    else if (card.failure === 'invalid') note = t('Invalid quota data', '额度数据格式异常');
    else note = t('Could not read quota. Pull down to retry.', '额度读取失败，下拉可重试。');
  } else if (!card.limits.length && !card.balances.length) note = t('Not reported', '尚未报告额度');
  if (card.observedAt !== null && (card.limits.length || card.balances.length)) {
    const at = usageLimitsReadAt(card.observedAt, now, language);
    if (!note) return t('Read ' + at, '读取于 ' + at);
    return note + t(' · Last read ', ' · 上次读取于 ') + at;
  }
  return note;
}

export function usageLimitsDuration(milliseconds: number, language: string): string {
  const minutes = Math.max(1, Math.ceil(milliseconds / 60000));
  if (minutes < 60) return usageLimitsText(language, `${minutes}m`, `${minutes} 分钟`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return usageLimitsText(language, `${hours}h ${minutes % 60}m`, `${hours} 小时 ${minutes % 60} 分钟`);
  const days = Math.floor(hours / 24);
  return usageLimitsText(language, `${days}d ${hours % 24}h`, `${days} 天 ${hours % 24} 小时`);
}

export function usageLimitsDate(at: number, language: string): string {
  const date = new Date(at);
  return date.toLocaleString(language === 'zh-CN' ? 'zh-CN' : 'en-US', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/** Compact "Read at" timestamp: HH:mm today, or short date + HH:mm on earlier days. */
export function usageLimitsReadAt(at: number, now: number, language: string): string {
  const date = new Date(at);
  const today = new Date(now);
  const hhmm = `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
  if (date.getFullYear() === today.getFullYear() &&
      date.getMonth() === today.getMonth() &&
      date.getDate() === today.getDate()) {
    return hhmm;
  }
  return usageLimitsDate(at, language);
}

/** Card clocks omit the day period, whose full form remains on the account page. */
export function usageLimitsClock(at: number, language: string): string {
  const date = new Date(at);
  if (language === 'zh-CN') return `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
  return date.toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit',
  }).replace(/\s*[AP]M$/i, '');
}

export function usageLimitsResetShort(at: number, now: number, language: string): string {
  const date = new Date(at);
  const today = new Date(now);
  // Compare local calendar days so a daylight-saving change keeps the same weekday cutoff.
  const days = (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
    Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000;
  if (days === 0) return usageLimitsClock(at, language);
  if (days > 0 && days < 7 && language === 'zh-CN') {
    return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()];
  }
  const locale = language === 'zh-CN' ? 'zh-CN' : 'en-US';
  return days > 0 && days < 7 ? date.toLocaleDateString(locale, { weekday: 'short' }) :
    date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

export function usageLimitsShortName(limit: UsageLimitsWindow, language: string): string {
  const length = usageLimitsLength(limit.window);
  if (limit.window === 'annual') return usageLimitsText(language, '1y', '1年');
  if (length === null || length < 60000) return limit.label.split(' · ').slice(-1)[0];
  const minutes = length / 60000;
  if (minutes % 1440 === 0) return usageLimitsText(language, `${minutes / 1440}d`, `${minutes / 1440}天`);
  if (minutes % 60 === 0) return usageLimitsText(language, `${minutes / 60}h`, `${minutes / 60}小时`);
  return usageLimitsText(language, `${minutes}m`, `${minutes}分钟`);
}

export function usageLimitsBarName(limit: UsageLimitsWindow, language: string): string {
  const scope = usageLimitsScope(limit);
  const short = usageLimitsShortName(limit, language);
  return scope !== null ? `${scope} ${short}` : short;
}

export interface UsageLimitsWindowTitle {
  name: string;
  model: string | null;
}

function usageLimitsBaseDurationName(windowId: string, language: string): string | null {
  const lang = isChineseLanguage(language) ? 'zh-CN' : 'en';
  if (windowId === 'daily' || windowId === '1_day') {
    return usageLimitsText(lang, 'Daily', '每日');
  }
  const counted = /^(\d+)_(minute|hour|day)$/.exec(windowId);
  if (counted !== null) {
    const count = Number(counted[1]);
    if (!Number.isFinite(count) || count <= 0) return null;
    if (counted[2] === 'minute') return usageLimitsText(lang, `${count}-minute`, `${count} 分钟`);
    if (counted[2] === 'hour') return usageLimitsText(lang, `${count}-hour`, `${count} 小时`);
    return usageLimitsText(lang, `${count}-day`, `${count} 天`);
  }
  if (windowId === 'five_hour' || windowId === 'rolling') return usageLimitsText(lang, '5-hour', '5 小时');
  if (windowId === 'seven_day' || windowId === 'weekly') return usageLimitsText(lang, 'Weekly', '每周');
  if (windowId === 'monthly') return usageLimitsText(lang, 'Monthly', '每月');
  if (windowId === 'annual') return usageLimitsText(lang, 'Annual', '每年');
  const length = usageLimitsLength(windowId);
  if (length === null || length < 60000) return null;
  const minutes = Math.round(length / 60000);
  if (minutes <= 0) return null;
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? usageLimitsText(lang, 'Daily', '每日') : usageLimitsText(lang, `${days}-day`, `${days} 天`);
  }
  if (minutes % 60 === 0) return usageLimitsText(lang, `${minutes / 60}-hour`, `${minutes / 60} 小时`);
  return usageLimitsText(lang, `${minutes}-minute`, `${minutes} 分钟`);
}

export function usageLimitsDurationName(window: string, label: string, language: string): string | null {
  const colon = window.indexOf(':');
  const id = colon >= 0 ? window.substring(colon + 1) : window;
  const base = usageLimitsBaseDurationName(id, language);
  if (base === null) return null;
  if (colon >= 0) {
    const dot = label.indexOf(' · ');
    if (dot >= 0) return label.substring(0, dot + 3) + base;
  }
  return base;
}

export function usageLimitsWindowTitle(limit: UsageLimitsWindow, language: string): UsageLimitsWindowTitle {
  const scope = usageLimitsScope(limit);
  const length = usageLimitsLength(limit.window);
  if (limit.window === 'five_hour') return { name: usageLimitsText(language, '5-hour', '5 小时'), model: null };
  if (limit.window === 'seven_day') return { name: usageLimitsText(language, '7-day', '7 天'), model: null };
  if (limit.window === 'monthly') return { name: usageLimitsText(language, 'Monthly', '每月'), model: null };
  if (limit.window === 'annual') return { name: usageLimitsText(language, 'Annual', '每年'), model: null };
  if (scope !== null) {
    return {
      name: length === 18000000 ? usageLimitsText(language, '5-hour', '5 小时') : usageLimitsText(language, '7-day', '7 天'),
      model: scope,
    };
  }
  return { name: usageLimitsDurationName(limit.window, limit.label, language) ?? limit.label, model: null };
}

/** When a window resets: HH:mm today, weekday + HH:mm within 6 days, else month + day (iOS `UsageFormat.reset`). */
export function usageLimitsResetTime(at: number, now: number, language: string): string {
  const date = new Date(at);
  const today = new Date(now);
  const hhmm = `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
  const days = (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) -
    Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000;
  if (days === 0) return hhmm;
  if (days >= 0 && days <= 6) {
    if (language === 'zh-CN') {
      const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()];
      return `${weekday} ${hhmm}`;
    }
    const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()];
    return `${weekday} ${hhmm}`;
  }
  if (language === 'zh-CN') return `${date.getMonth() + 1}月${date.getDate()}日`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[date.getMonth()]} ${date.getDate()}`;
}

export function usageLimitsWindowName(limit: UsageLimitsWindow, language: string): string {
  const scope = usageLimitsScope(limit);
  if (scope !== null) return `${usageLimitsShortName(limit, language)} · ${scope}`;
  if (limit.window === 'seven_day' || limit.window === 'weekly') return usageLimitsText(language, 'Weekly', '每周');
  if (limit.window === 'five_hour' || limit.window === 'rolling') return usageLimitsText(language, '5 hours', '5 小时');
  if (limit.window === 'monthly') return usageLimitsText(language, 'Monthly', '每月');
  if (limit.window === 'annual') return usageLimitsText(language, 'Annual', '每年');
  return usageLimitsDurationName(limit.window, limit.label, language) ?? limit.label;
}

/** Whose limit it is: the plan's name alone, or with the pool when only that one is meant. */
export function usageLimitsPoolSubject(plan: string, pool: UsageLimitsPool): string {
  return pool.name === null ? plan : `${plan} · ${pool.name}`;
}

/** What is used up: the whole plan, or the pool and the window of it. */
export function usageLimitsUsedUpText(closest: UsageLimitsClosest, language: string): string {
  if (closest.summary.usedUp) {
    return usageLimitsText(language, `${closest.title} plan limit reached`, `${closest.title} 额度已达上限`);
  }
  const lead = closest.summary.pools[0];
  const subject = usageLimitsPoolSubject(closest.title, lead);
  // A provider's window has the provider in front of its id.
  const window = lead.window.limit.window.split(':').slice(-1)[0];
  const length = usageLimitsLength(window);
  if (length === 18000000) return usageLimitsText(language, `${subject} 5-hour limit used up`, `${subject} 5 小时额度已用完`);
  if (length === 604800000) return usageLimitsText(language, `${subject} weekly limit used up`, `${subject} 周额度已用完`);
  if (window === 'monthly') return usageLimitsText(language, `${subject} monthly limit used up`, `${subject} 月额度已用完`);
  return usageLimitsText(language, `${subject} limit used up`, `${subject} 额度已用完`);
}

export function usageLimitsFullestLine(
  fullest: UsageLimitsFullest | null,
  language: string,
  displayMode: PlanLimitDisplayMode = 'used',
): string {
  if (fullest === null) return '';
  const share = usageLimitsFullestShare(fullest, language, displayMode);
  if (displayMode === 'left') {
    return usageLimitsText(language, `${fullest.title} has ${share}`, `${fullest.title} 剩余${share}`);
  }
  return usageLimitsText(language, `${fullest.title} is at ${share}`, `${fullest.title} 已用${share}`);
}

export function usageLimitsFullestShare(
  fullest: UsageLimitsFullest,
  language: string,
  displayMode: PlanLimitDisplayMode = 'used',
): string {
  const limit = fullest.window.limit;
  const percent = shownPlanPercent(fullest.window.percent, displayMode, fullest.window.reached);
  const scope = usageLimitsScope(limit);
  const name = usageLimitsWindowName(limit, language);
  if (language === 'zh-CN') return `${name}限额的 ${percent}%`;
  const length = usageLimitsLength(limit.window);
  let period = `${name} window`;
  if (length === 604800000) period = scope === null ? 'week' : `${scope} week`;
  else if (length === 18000000) period = scope === null ? '5 hours' : `${scope} 5 hours`;
  else if (limit.window === 'monthly') period = 'month';
  else if (limit.window === 'annual') period = 'year';
  return displayMode === 'left' ? `${percent}% left of its ${period}` : `${percent}% of its ${period}`;
}

function isChineseLanguage(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

export function usageLimitsBalanceLabel(label: string, language: string): string {
  if (!isChineseLanguage(language)) {
    switch (label) {
      case 'Paid overage on': return 'Paid overage on · charges so far';
      default: return label;
    }
  }
  switch (label) {
    case 'Balance': return '余额';
    case 'Prepaid balance': return '预付余额';
    case 'Extra usage': return '额外用量';
    case 'Add-on credits': return '加购积分';
    case 'Org resource pack': return '组织资源包';
    case 'Dedicated credits': return '专属积分';
    case 'Workspace AI Credits': return 'Workspace AI 积分';
    case 'Recharge balance': return '充值余额';
    case 'Bonus balance': return '赠送余额';
    case 'Bonus credits': return '赠送积分';
    case 'Paid overage on': return '已开启超额付费 · 目前费用';
    default: return label;
  }
}

export function usageLimitsBalanceUnit(unit: string, language: string): string {
  const trimmed = unit.trim();
  if (trimmed.length === 0) return '';
  const lower = trimmed.toLowerCase();
  if (lower === 'credits') return isChineseLanguage(language) ? '积分' : 'credits';
  if (lower === 'requests') return isChineseLanguage(language) ? '高级请求' : 'premium requests';
  return trimmed;
}

export function usageLimitsMoney(balance: UsageLimitsBalance, language: string): string {
  if (balance.qualifiedSymbol !== undefined) {
    return UsageFormat.money(balance.amount, balance.qualifiedSymbol, language);
  }
  const code = balance.currency.trim();
  const locale = isChineseLanguage(language) ? 'zh-CN' : 'en-US';
  if (/^[A-Z]{3}$/.test(code)) {
    try {
      return balance.amount.toLocaleString(locale, { style: 'currency', currency: code, maximumFractionDigits: 2 });
    } catch {
      return `${balance.amount.toLocaleString(locale, { maximumFractionDigits: 2 })} ${code}`;
    }
  }
  const number = balance.amount.toLocaleString(locale, { maximumFractionDigits: 2 });
  const unit = usageLimitsBalanceUnit(code, language);
  return unit.length > 0 ? `${number} ${unit}` : number;
}

export function usageLimitsBalanceTotals(balances: UsageLimitsBalance[]): UsageLimitsBalance[] {
  const totals: UsageLimitsBalance[] = [];
  for (const balance of balances) {
    const total = totals.find(item => item.currency === balance.currency);
    if (total) total.amount += balance.amount;
    else totals.push({ label: balance.label, currency: balance.currency, amount: balance.amount,
      qualifiedSymbol: balance.qualifiedSymbol });
  }
  return totals;
}

export function usageLimitsCalendarDate(at: number, language: string, timeZone?: string): string {
  const locale = language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
  const date = new Date(at);
  if (timeZone !== undefined && timeZone.length > 0) {
    return date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone });
  }
  return date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function usageLimitsBalanceExpiry(
  balance: UsageLimitsBalance,
  now: number,
  language: string,
  timeZone?: string,
): string | null {
  if (balance.expiresAt == null || !Number.isFinite(balance.expiresAt) || balance.expiresAt <= 0) {
    return null;
  }
  const date = usageLimitsCalendarDate(balance.expiresAt, language, timeZone);
  if (balance.expiresAt <= now) {
    return usageLimitsText(language, `Expired ${date}`, `已于 ${date} 过期`);
  }
  return usageLimitsText(language, `Expires ${date}`, `${date} 到期`);
}

export function usageLimitsBalanceSummary(
  balance: UsageLimitsBalance,
  now: number,
  language: string,
  timeZone?: string,
): string {
  const money = usageLimitsMoney(balance, language);
  const expiry = usageLimitsBalanceExpiry(balance, now, language, timeZone);
  return expiry !== null ? `${money} · ${expiry}` : money;
}

export function usageLimitsHasBalanceExpiry(balances: UsageLimitsBalance[]): boolean {
  for (let i = 0; i < balances.length; i++) {
    const expiry = balances[i].expiresAt;
    if (expiry != null && Number.isFinite(expiry) && expiry > 0) return true;
  }
  return false;
}

export function usageLimitsResetError(code: string, language: string): string {
  if (code === 'sign-in-expired') return usageLimitsText(language,
    'The sign-in has expired. Run Codex once so it renews it.', '登录已过期。请在电脑上运行一次 Codex 以续期。');
  if (code === 'details') return usageLimitsText(language, "Couldn't read when the resets run out.", '无法读取重置次数的到期时间。');
  return usageLimitsText(language, "Couldn't read the resets; these are from the last read.", '无法读取重置次数，当前显示上次读取的结果。');
}

export function usageLimitsSpendError(code: string, title: string, language: string): string {
  if (code === 'nothing_to_reset') return usageLimitsText(language, `${title} had nothing to reset.`, `${title} 没有需要重置的用量。`);
  if (code === 'no_credit') return usageLimitsText(language, 'That reset is no longer available.', '该重置次数已不可用。');
  if (code === 'already_redeemed') return usageLimitsText(language, 'That reset was already used.', '该重置次数已使用。');
  return usageLimitsText(language, 'The reset was not used.', '未使用重置次数。');
}
