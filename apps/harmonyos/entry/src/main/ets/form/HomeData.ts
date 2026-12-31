import { shownPlanPercent } from '../state/UsageLimitsModel';
import { cardDate, cardTime, sessionCardText } from '../yuyu/YuyuSessionCardText';
import type { SessionCardText } from '../yuyu/YuyuSessionCardText';
import { cardKey } from './HomeItems';
import { tightest } from './HomeSnapshot';
import type { HomeView, CardChoice, CardComputer, HomeRow, HomeSnapshot, ProjectRow } from './HomeSnapshot';

interface DisplayLine {
  key?: string;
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

function projectSummary(project: ProjectRow, words: SessionCardText): string {
  return words.waiting + ' ' + project.needs.toString() + '  ' + words.running + ' ' + project.working.toString() +
    '  ' + words.done + ' ' + project.unread.toString();
}

function showProjects(result: HomeData, data: HomeView, words: SessionCardText, single: boolean,
  selected: string, count: number): void {
  const projects = data.projects.filter((row: ProjectRow): boolean => !selected || row.id === selected);
  if (!projects.length) return;
  if (single) {
    const project = projects[0];
    result.link = 'project/' + project.id;
    const title = project.title || words.project;
    if (result.small) {
      result.heading = title;
      const labels = [words.waiting, words.running, words.done];
      const counts = [project.needs, project.working, project.unread];
      for (let i = 0; i < counts.length; i++) {
        if (counts[i] === 0 && count < 3 && project.rows.length) continue;
        result.rows.push({ title: labels[i], label: counts[i].toString(), detail: '', link: result.link,
          attention: i === 0 && counts[i] > 0 });
      }
      result.rows = result.rows.slice(0, count);
    } else if (project.rows.length) {
      result.heading = title;
      for (const row of project.rows.slice(0, count)) {
        const label = row.state === 'waiting' ? words.waiting : row.state === 'running' ? words.running : words.done;
        result.rows.push({ title: row.title || words.untitled, label, link: result.link, detail: '',
          attention: row.state === 'waiting' });
      }
    } else {
      result.rows.push({ title, label: projectSummary(project, words), detail: '', link: result.link,
        attention: project.needs > 0 });
    }
  } else {
    for (const project of projects.slice(0, count)) {
      result.rows.push({ title: project.title || words.project, label: projectSummary(project, words),
        detail: '', link: 'project/' + project.id, attention: project.needs > 0 });
    }
  }
}

export function homeData(name: string, data: HomeSnapshot | null, zh: boolean, now: number,
  dimension: number = 3, scale: number = 1, choice: CardChoice | null = null): HomeData {
  const words = sessionCardText(zh);
  const small = dimension === 2;
  const count = small && name !== 'Project' ? 1 : Math.max(1, (dimension === 4 ? 6 : 3) - (scale > 1.15 ? 1 : 0));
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
    result.link = 'quota';
  }
  if (name === 'Bot' || name === 'Bots') {
    result.heading = name === 'Bot' ? words.bot : words.bots;
    result.hint = data?.ready ? words.noBots : words.update;
  } else if (name === 'Project' || name === 'Projects') {
    result.heading = name === 'Project' ? words.project : words.projects;
    result.hint = data?.ready ? words.noProjects : words.update;
  }
  if (!data) return result;
  const selected = choice?.id ?? '';
  if (choice) {
    result.hint = name === 'Bot' ? words.goneBot : name === 'Project' ? words.goneProject : words.goneComputer;
    if (choice.ownerId !== data.ownerId) return result;
    const computer = data.hosts.find((host: CardComputer): boolean => host.id === selected.split('/')[0]);
    if (!computer) {
      if (!(data.hostsReady ?? data.ready)) result.hint = words.update;
      return result;
    }
    if (computer.offline || computer.loading) {
      result.hint = computer.offline ? words.disconnected : words.connecting;
      return result;
    }
    if (name === 'Overview') result.hint = words.noUpdates;
  }
  const view: HomeView = data.picks.find(item => item.id === selected) ?? data;
  if (name === 'Bot' || name === 'Bots') {
    const bots = view.bots.filter((row: HomeRow): boolean => !selected || row.id === selected);
    for (const row of bots.slice(0, name === 'Bot' ? 1 : count)) {
      const line = botLine(row, words);
      if (name === 'Bot') {
        result.link = line.link;
        if (row.activity) {
          result.heading = line.title;
          line.title = row.activity;
        }
      }
      result.rows.push(line);
    }
    return result;
  }
  if (name === 'Project' || name === 'Projects') {
    showProjects(result, view, words, name === 'Project', selected, count);
    return result;
  }
  const plans: DisplayLine[] = [];
  for (const plan of view.limits) {
    if (selected && plan.host !== selected) continue;
    const item = tightest(plan, now);
    const link = 'usage/' + plan.host;
    if (name === 'PlanLimits' && !plans.length) result.link = link;
    const mode = data.displayMode ?? 'used';
    const stale = plan.windows.every(window => window.reset > 0 && window.reset <= now);
    const label = stale ? words.awaitingRefresh : (mode === 'left' ? words.left : words.used) + ' ' +
      shownPlanPercent(item.percent, mode, item.reached).toString() + '%';
    const title = plan.title || words.plan;
    const detail = item.reset ? words.resets + ' ' + cardTime(item.reset) : '';
    const attention = item.reached || item.percent >= 90;
    const key = cardKey(JSON.stringify([plan.key, title, label, detail, attention]));
    plans.push({ key, title, label, link, detail, attention });
  }
  if (name === 'PlanLimits') result.rows = plans.slice(0, count);
  else {
    const matches = (row: HomeRow): boolean => !selected || row.id.startsWith(selected + '/');
    const waiting: DisplayLine[] = view.waiting.filter(matches).map((row: HomeRow): DisplayLine => ({
      title: row.title || words.untitled, label: words.waiting, attention: true, link: 'session/' + row.id, detail: '',
    }));
    const bots = view.bots.filter(matches).map((row: HomeRow): DisplayLine => botLine(row, words));
    for (let i = 0; i < count; i++) {
      if (waiting[i]) result.rows.push(waiting[i]);
      if (bots[i]) result.rows.push(bots[i]);
      if (plans[i]) result.rows.push(plans[i]);
    }
    result.rows = result.rows.slice(0, count);
  }
  return result;
}
