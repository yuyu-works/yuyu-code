// Bridges Bot daily spend formatting and local-day bounds to the usage page's own UsageFormat and UsageCalendar.

import { UsageFormat } from '../components/UsageFormat';
import { UsageCalendar } from './UsageCalendar';
import type { UsageCurrency } from './UsageTypes';
import { formatBotSpendMissingNote, formatBotSpendSummary } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  BotSpend,
  BotSpendCost,
  BotSpendDaySpan,
  BotSpendFormatters,
  BotSpendHostNameResolver,
} from '../../../../../yuyu_kit/src/main/ets/index';

const USAGE_SPEND_FORMATTERS: BotSpendFormatters = {
  qualifiedSymbols: (currencies: string[]): Map<string, string> => UsageFormat.qualifiedSymbols(currencies),
  formatCosts: (costs: BotSpendCost[], symbols: Map<string, string>, language: string): string => {
    const parts: string[] = [];
    for (let i = 0; i < costs.length; i++) {
      const item = costs[i];
      const entry: UsageCurrency = { currency: item.currency, cost: item.amount, cacheSaved: 0 };
      const formatted = UsageFormat.costs([entry], symbols, language);
      if (formatted.length > 0) parts.push(formatted);
    }
    return parts.join(' + ');
  },
  formatCount: (value: number, language: string): string => UsageFormat.count(value, language),
};

export function todayBotSpendRange(now: number = Date.now()): BotSpendDaySpan {
  const calendar = new UsageCalendar();
  const from = calendar.day(now);
  const to = calendar.add(1, from);
  const span: BotSpendDaySpan = { from, to };
  return span;
}

export function formatBotSpendLine(spend: BotSpend | undefined, language: string): string {
  return formatBotSpendSummary(spend, language, USAGE_SPEND_FORMATTERS);
}

export function formatBotSpendMissingLine(
  spend: BotSpend | undefined,
  language: string,
  resolveHostName?: BotSpendHostNameResolver,
): string {
  return formatBotSpendMissingNote(spend, language, resolveHostName);
}
