import { cardDate, cardTime, sessionCardText } from '../yuyu/YuyuSessionCardText';
import type { SessionCardText } from '../yuyu/YuyuSessionCardText';
import { tightest } from './HomeSnapshot';
import type { HomeRow, HomeSnapshot } from './HomeSnapshot';

interface DisplayLine {
  title: string;
  label: string;
  detail: string;
  link: string;
  attention: boolean;
}

export interface HomeData {
  heading: string;
  updated: string;
  hint: string;
  link: string;
  rows: DisplayLine[];
  small: boolean;
}

function amount(value: number): string {
  if (value >= 1000000000) return (value / 1000000000).toFixed(1) + 'B';
  if (value >= 1000000) return (value / 1000000).toFixed(1) + 'M';
  if (value >= 10000) return (value / 1000).toFixed(1) + 'K';
  return value.toString();
}

function botLine(row: HomeRow, words: SessionCardText): DisplayLine {
  const state = row.state;
  const label = state === 'waiting' ? words.waiting : state === 'running' ? words.running :
    state === 'paused' ? words.paused : state === 'done' ? words.done : state === 'error' ? words.error : words.idle;
  return { title: row.title || words.bot, label, link: 'bot/' + row.id, detail: '', attention: state === 'waiting' };
}

export function homeData(name: string, data: HomeSnapshot | null, zh: boolean, now: number,
  dimension: number = 3, scale: number = 1): HomeData {
  const words = sessionCardText(zh);
  const small = dimension === 2;
  const count = small ? 1 : Math.max(1, (dimension === 4 ? 6 : 3) - (scale > 1.15 ? 1 : 0));
  const result: HomeData = { heading: words.overview, updated: data?.ready ? cardTime(data.updatedAt) : '',
    hint: data?.ready ? words.noUpdates : words.update, link: 'overview', rows: [], small };
  if (name === 'Usage') {
    result.heading = words.usage;
    result.hint = data?.ready ? words.noUsage : words.update;
    result.link = 'usage';
    const spend = data?.spend;
    if (spend) {
      result.rows.push({ title: cardDate(spend.day), label: amount(spend.days[13]) + ' ' + words.tokens,
        link: 'usage', detail: '', attention: false });
      if (!small) {
        const sum = spend.days.reduce((a: number, b: number): number => a + b, 0);
        result.rows.push({ title: words.fortnight, label: amount(sum) + ' ' + words.tokens,
          link: 'usage', detail: '', attention: false });
      }
    }
    return result;
  }
  if (name === 'PlanLimits') {
    result.heading = words.plans;
    result.hint = data?.ready ? words.noPlans : words.update;
    result.link = 'usage';
  }
  if (!data) return result;
  const plans: DisplayLine[] = [];
  for (const plan of data.limits) {
    const item = tightest(plan, now);
    const link = 'usage/' + plan.host;
    if (name === 'PlanLimits' && !plans.length) result.link = link;
    plans.push({ title: plan.title || words.plan, label: item.percent.toString() + '%', link,
      detail: item.reset ? words.resets + ' ' + cardTime(item.reset) : '', attention: item.percent >= 90 });
  }
  if (name === 'PlanLimits') result.rows = plans.slice(0, count);
  else {
    const waiting: DisplayLine[] = data.waiting.map((row: HomeRow): DisplayLine => ({
      title: row.title || words.untitled, label: words.waiting, attention: true, link: 'session/' + row.id, detail: '',
    }));
    const bots = data.bots.map((row: HomeRow): DisplayLine => botLine(row, words));
    for (let i = 0; i < count; i++) {
      if (waiting[i]) result.rows.push(waiting[i]);
      if (bots[i]) result.rows.push(bots[i]);
      if (plans[i]) result.rows.push(plans[i]);
    }
    result.rows = result.rows.slice(0, count);
  }
  return result;
}
