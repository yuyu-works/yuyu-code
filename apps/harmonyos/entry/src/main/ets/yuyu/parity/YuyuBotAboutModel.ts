import {
  botActiveChannels, botChannelTakesPrivateChats, botChannelTitle, botSpaceTotalFileCount, BotSpendPoller, botTodayCount, buildBotTaskSections,
  effectiveBotGrants, hostOffersBotSpend, resolveBotSpendHostName, standardBotCollab, standardBotNotify, subscribeBotSpendForeground,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type {
  BotChannelView, BotGrant, BotRequest, BotSettingsTab, BotSpaceList, BotSpend, BotSpendDaySpan, BotSpendHostNameResolver, BotSpendPollHost, BotView, HostSummary, Routine,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import { botHandoffTodayCount } from '../../state/BotHelpers';
import type { BotHandoffTasks } from '../../state/BotHelpers';
import { formatBotSpendLine, formatBotSpendMissingLine, todayBotSpendRange } from '../../state/BotSpendFormat';

export {
  BotSpendPoller,
  formatBotSpendLine,
  formatBotSpendMissingLine,
  hostOffersBotSpend,
  resolveBotSpendHostName,
  subscribeBotSpendForeground,
  todayBotSpendRange,
};
export type { BotSpend, BotSpendDaySpan, BotSpendHostNameResolver, BotSpendPollHost };

export type BotAboutState = 'reading' | 'failed' | 'offline' | 'unsupported' | 'empty' | 'ready';
export type BotAboutPanel = 'tasks' | 'memory' | 'space';
export type BotAboutRow = 'identity' | 'agent' | 'projects' | 'servers' | 'workspace' | 'channels' |
  'webhooks' | 'routines' | 'others' | 'guardrails' | 'notifications' | 'limits' | 'home' | 'lifecycle';

// The owner of the route supplies the outcomes of reads that are not public store state.
// An absent result is not an empty list. The space response carries its own Bot id.
export interface BotAboutRead {
  hostId: string;
  botId?: string;
  bot?: BotView | null;
  routines?: Routine[];
  reviews?: number;
  reviewsFailed?: boolean;
  phase: 'reading' | 'failed' | 'unsupported' | 'ready';
  missing?: string[];
  space?: BotSpaceList;
}

export interface BotAboutGroup {
  tab: BotSettingsTab;
  rows: BotAboutRow[];
}

export interface BotAbout {
  state: BotAboutState;
  hostName: string;
  bot?: BotView;
  newChat: boolean;
  dispatch: boolean;
  canChat: boolean;
  canDispatch: boolean;
  togglePause: boolean;
  hub: boolean;
  files?: number;
  bytes?: number;
  panels: BotAboutPanel[];
  groups: BotAboutGroup[];
}

function settings(missing: string[], space: boolean): BotAboutGroup[] {
  const edit = !missing.includes('bots.update');
  const access: BotAboutRow[] = [];
  if (edit && !missing.includes('bots.listTargets')) access.push('projects');
  if (edit && !missing.includes('sshVault.get')) access.push('servers');
  if (space) access.push('workspace');
  const triggers: BotAboutRow[] = [];
  if (edit && !missing.includes('bots.channelsList')) triggers.push('channels');
  if (!missing.includes('bots.webhookCreate')) triggers.push('webhooks');
  if (!missing.includes('routines.list')) triggers.push('routines');
  if (edit) triggers.push('others', 'guardrails');
  const system: BotAboutRow[] = [];
  if (edit) system.push('notifications', 'limits');
  if (!missing.includes('bots.moveHome')) system.push('home');
  if (!missing.includes('bots.setPaused') && !missing.includes('bots.delete')) system.push('lifecycle');
  const groups: BotAboutGroup[] = [
    { tab: 'brain', rows: edit ? ['identity', 'agent'] : [] },
    { tab: 'access', rows: access },
    { tab: 'triggers', rows: triggers },
    { tab: 'system', rows: system },
  ];
  return groups.filter((group: BotAboutGroup): boolean => group.rows.length > 0);
}

export function botAbout(
  hostId: string, botId: string, hosts: HostSummary[], bots: BotView[], online: boolean, readings: BotAboutRead[],
): BotAbout {
  const host = hosts.find((item: HostSummary): boolean => item.id === hostId);
  const read = readings.find((item: BotAboutRead): boolean =>
    item.hostId === hostId && (item.botId === undefined || item.botId === botId));
  const missing = read?.missing ?? [];
  const bot = read?.bot === null ? undefined : read?.bot ??
    bots.find((item: BotView): boolean => item.hostId === hostId && item.id === botId);
  let state: BotAboutState = read?.phase ?? (bot ? 'ready' : 'reading');
  if (!online) state = 'offline';
  else if (state === 'ready' && !bot) state = 'empty';
  const hasSpace = !missing.includes('bots.spaceList');
  const space = hasSpace && read?.space?.botId === botId ? read.space : undefined;
  const panels: BotAboutPanel[] = [];
  if (!missing.includes('bots.get')) panels.push('tasks');
  if (!missing.includes('memory.list')) panels.push('memory');
  if (hasSpace) panels.push('space');
  const newChat = !missing.includes('bots.newChat');
  const dispatch = !missing.includes('bots.dispatch');
  return {
    state, hostName: host?.name || hostId, bot, newChat, dispatch,
    canChat: newChat && online && bot !== undefined,
    canDispatch: dispatch && online && bot !== undefined && !bot.paused,
    togglePause: !missing.includes('bots.setPaused'),
    hub: !missing.includes('bots.get'),
    files: space ? botSpaceTotalFileCount(space) : undefined,
    bytes: space?.totalBytes, panels, groups: settings(missing, hasSpace),
  };
}

export interface BotAboutFacts {
  lines: number;
  projects: number;
  servers: number;
  channels: string;
  webhooks: number;
  routines?: number;
  privateBot: boolean;
  accepts: boolean;
  notifications: number;
  limits: number;
}

export function botAboutFacts(
  bot: BotView, channels: BotChannelView[], routines: Routine[], routinesRead: boolean, language: string,
): BotAboutFacts {
  const role = bot.roleMarkdown.trim();
  const grants = effectiveBotGrants(bot);
  const collab = bot.collab ?? standardBotCollab();
  const notify = bot.notify ?? standardBotNotify();
  const limits = bot.limits;
  const active = botActiveChannels(bot, channels);
  const shownChannels = collab.isPrivate
    ? active.filter((ch: BotChannelView): boolean => botChannelTakesPrivateChats(ch, bot.id))
    : active;
  return {
    lines: role ? role.split(/\r\n?|\n/).length : 0,
    projects: grants.filter((g: BotGrant): boolean =>
      g.kind === 'computer' || g.kind === 'project' || g.kind === 'folder').length,
    servers: grants.filter((g: BotGrant): boolean => g.kind === 'ssh').length,
    channels: shownChannels.map((ch: BotChannelView): string => botChannelTitle(ch, language))
      .join(language === 'zh-CN' ? '、' : ', '),
    webhooks: bot.webhooks?.length ?? 0,
    routines: routinesRead ? routines.filter((r: Routine): boolean =>
      r.hostId === bot.hostId && r.botId === bot.id && r.enabled).length : undefined,
    privateBot: collab.isPrivate, accepts: collab.acceptHandoffs,
    notifications: [notify.waiting, notify.done, notify.failed].filter((on: boolean): boolean => on).length,
    limits: [limits.maxConcurrent, limits.maxDaily, limits.timeLimitMinutes, limits.maxUnattendedRounds,
      limits.inactivityLimitMinutes ?? null].filter((n: number | null): boolean => n !== null).length,
  };
}

// todayCount on the Bot is quota usage. The tile follows the task panel, including delegated work.
export function botAboutToday(requests: BotRequest[], handedOut: BotHandoffTasks, now: number): number {
  return botTodayCount(buildBotTaskSections(requests, now), now) + botHandoffTodayCount(handedOut, now);
}
