import type { UsageKind } from './UsageStats';
import type { DayRange, UsageCurrency } from '../state/UsageTypes';
import { UsageCalendar } from '../state/UsageCalendar';

export function usageText(language: string, english: string, chinese: string): string {
  return language.startsWith('zh') ? chinese : english;
}

function narrowSymbol(code: string): string {
  if (code === 'CNY' || code === 'JPY') return '¥';
  if (code === 'USD' || code === 'CAD') return '$';
  try {
    return (0).toLocaleString('en-US', {
      style: 'currency', currency: code, currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0,
    }).replace('0', '').trim();
  } catch {
    return code;
  }
}

export class UsageFormat {
  /** Resolve collisions once for the visible set, even when a row has just one currency. */
  static qualifiedSymbols(currencies: string[]): Map<string, string> {
    const codes = new Set<string>();
    for (const raw of currencies) {
      const code = raw.trim().toUpperCase();
      if (/^[A-Z]{3}$/.test(code)) codes.add(code);
    }
    const qualified = new Map<string, string>();
    if (codes.size < 2) return qualified;
    const first = new Map<string, string>();
    codes.forEach((code: string): void => {
      const sign = narrowSymbol(code);
      const other = first.get(sign);
      if (other === undefined) {
        first.set(sign, code);
      } else {
        qualified.set(other, other.slice(0, 2) + sign);
        qualified.set(code, code.slice(0, 2) + sign);
      }
    });
    return qualified;
  }

  static money(value: number, sign: string, language: string): string {
    const locale = language.startsWith('zh') ? 'zh-CN' : 'en-US';
    const amount = Number.isFinite(value) ? value : 0;
    return (amount < 0 ? '-' : '') + sign + Math.abs(amount).toLocaleString(locale, {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
  }

  static costs(currencies: UsageCurrency[], symbols: Map<string, string>, language: string): string {
    const out: string[] = [];
    for (const item of currencies) {
      if (item.cost === null) continue;
      const code = item.currency.toUpperCase() || 'USD';
      const sign = symbols.get(code) ?? narrowSymbol(code);
      out.push(code === 'USD' ? UsageFormat.usd(item.cost, sign) : UsageFormat.money(item.cost, sign, language));
    }
    return out.join(' · ');
  }

  static count(value: number, language: string = 'en', significant: boolean = false): string {
    if (!Number.isFinite(value)) return '0';
    const chinese = language.startsWith('zh');
    const units: string[] = chinese ? ['', '万', '亿', '万亿'] : ['', 'K', 'M', 'B', 'T'];
    const base = chinese ? 10000 : 1000;
    let amount = value;
    let unit = 0;
    while (Math.abs(amount) >= base && unit < units.length - 1) { amount /= base; unit++; }
    let digits = significant ? Math.max(0, 2 - Math.floor(Math.log10(Math.max(Math.abs(amount), 0.001)))) : 1;
    let rounded = Number(amount.toFixed(digits));
    if (Math.abs(rounded) >= base && unit < units.length - 1) {
      rounded /= base;
      unit++;
      digits = significant ? 2 : 1;
    }
    return String(Number(rounded.toFixed(digits))) + units[unit];
  }

  static figure(value: number, language: string = 'en'): string { return UsageFormat.count(value, language, true); }

  static whole(value: number, language: string = 'en'): string {
    if (!Number.isFinite(value)) return '0';
    return Math.abs(value) >= 100000 ? UsageFormat.count(value, language) :
      Math.round(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  static usd(value: number, sign: string = '$'): string {
    if (!Number.isFinite(value)) return sign + '0.00';
    const fixed = value.toFixed(value < 100 ? 2 : 0).split('.');
    return sign + fixed[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fixed.length > 1 ? '.' + fixed[1] : '');
  }

  static axisUsd(value: number, sign: string = '$'): string {
    if (!Number.isFinite(value)) return sign + '0';
    const isWhole = Math.abs(value - Math.round(value)) < 0.001;
    const fixed = value.toFixed(isWhole || value >= 100 ? 0 : (value < 10 ? 2 : 1)).split('.');
    return sign + fixed[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fixed.length > 1 ? '.' + fixed[1] : '');
  }

  static share(value: number): string {
    if (!Number.isFinite(value)) return '0%';
    return value > 0 && value < 0.005 ? '<1%' : `${Math.round(value * 100)}%`;
  }

  static value(value: number, kind: UsageKind, language: string = 'en', dollar: string = '$'): string {
    return kind === 'cost' ? UsageFormat.usd(value, dollar) : UsageFormat.count(value, language);
  }

  static axisValue(value: number, kind: UsageKind, language: string = 'en', dollar: string = '$'): string {
    return kind === 'cost' ? UsageFormat.axisUsd(value, dollar) : UsageFormat.count(value, language);
  }

  static metric(kind: UsageKind, language: string): string {
    switch (kind) {
      case 'tokens': return usageText(language, 'Tokens', 'Token');
      case 'requests': return usageText(language, 'Requests', '请求');
      case 'turns': return usageText(language, 'Turns', '轮数');
      case 'cost': return usageText(language, 'Cost estimate', '估算费用');
    }
  }

  static day(at: number, language: string, now: number = Date.now()): string {
    const date = new Date(at);
    const year = date.getFullYear();
    const otherYear = year !== new Date(now).getFullYear();
    if (language.startsWith('zh')) {
      return `${otherYear ? `${year}年` : ''}${date.getMonth() + 1}月${date.getDate()}日`;
    }
    return `${UsageFormat.month(at, language)} ${date.getDate()}${otherYear ? `, ${year}` : ''}`;
  }

  static month(at: number, language: string): string {
    const month = new Date(at).getMonth();
    const names: string[] = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return language.startsWith('zh') ? `${month + 1}月` : names[month];
  }

  static weekday(day: number, language: string): string {
    const english: string[] = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const chinese: string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return language.startsWith('zh') ? chinese[day] : english[day];
  }

  static weekdayDay(at: number, language: string): string {
    const weekday = UsageFormat.weekday(new Date(at).getDay(), language);
    return `${language.startsWith('zh') ? weekday : weekday.slice(0, 3)} · ${UsageFormat.day(at, language)}`;
  }

  static hour(hour: number, language: string): string {
    const normalized = ((hour % 24) + 24) % 24;
    return language.startsWith('zh') ? `${normalized}:00` : `${normalized % 12 || 12}:00 ${normalized < 12 ? 'AM' : 'PM'}`;
  }

  static hourSpan(hour: number, language: string, length: number = 1): string {
    return `${UsageFormat.hour(hour, language)}–${UsageFormat.hour(hour + length, language)}`;
  }

  static range(range: DayRange, language: string): string {
    const last = new UsageCalendar().add(-1, range.to);
    return last === range.from ? UsageFormat.day(range.from, language) :
      `${UsageFormat.day(range.from, language)} – ${UsageFormat.day(last, language)}`;
  }
}
