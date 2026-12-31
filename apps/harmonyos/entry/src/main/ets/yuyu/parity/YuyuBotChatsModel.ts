import { allBotChats, archivedChatCount, canPinSessionSummary, chatCursor, defaultBotChat, isBotChatDefaultCandidate, openChatCount } from '../../../../../../yuyu_kit/src/main/ets/index';
import type { BotChat, BotView, SessionSummary } from '../../../../../../yuyu_kit/src/main/ets/index';
import { attachListChildren, dispatchedByBot, homeCan } from './YuyuHomeModel';
import type { HomeInput, HomeTab } from './YuyuHomeModel';
import { homeWords } from './YuyuHomeText';
import { listCan, listGroups, listMatches, projectWork, sessionActions, workRow } from './YuyuProjectListModel';
import type { ListAction, ListPhase, ListRow, ListSource, ListView } from './YuyuProjectListModel';

export interface BotChatsInput extends ListSource {
  botId: string;
  home: HomeInput;
  botListCurrent?: boolean;
  // For a project drill-down, distinguish the work computer from the Bot's home.
  workHostId?: string;
  workPath?: string;
  workProject?: string;
  workArchivedCount?: number;
  workMissing?: string[];
  sentPhase?: ListPhase;
  archivedPhase?: ListPhase;
}

export interface BotTabCount {
  tab: HomeTab;
  count?: number;
}

export type BotChatsLoadPhase = 'idle' | 'loading' | 'failed';

export interface BotChatsView extends ListView {
  bot?: BotView;
  tab: HomeTab;
  tabs: BotTabCount[];
  totalChats?: number;
  hasMore?: boolean;
}

export type ChatAction = 'rename' | 'makeMain' | 'read' | 'unread' | 'archive' | 'restore' | 'confirmDelete';

function tabPhase(input: BotChatsInput, tab: HomeTab): ListPhase {
  if (input.phase !== 'ready') return input.phase;
  if (tab === 'sent') return input.sentPhase ?? input.phase;
  if (tab === 'archived') return input.archivedPhase ?? input.phase;
  return input.phase;
}

function chatRow(input: BotChatsInput, bot: BotView, chat: BotChat,
  session: SessionSummary | undefined, main: boolean, language: string): ListRow {
  const words = homeWords(language);
  const title = chat.channel?.chatTitle || chat.title || (main ? words.main : session?.title || words.chat);
  const channel = chat.channel ? input.home.channels?.find(c => c.hostId === input.hostId &&
    c.channelKey === chat.channel?.channelKey) : undefined;
  const waiting = chat.archived ? 0 : Math.max(session?.pendingRequestCount ?? 0, session?.phase === 'needs_you' ? 1 : 0);
  return {
    key: chat.id, id: chat.id, kind: 'chat', hostId: input.hostId, session, chatBotId: bot.id, chat, title, main, channel,
    activity: session ? input.home.detailBySession?.[session.id] : undefined,
    agentId: session?.agentId || bot.agentId, updatedAt: session?.updatedAt ?? chat.updatedAt,
    waiting, running: !chat.archived && !waiting && session?.phase === 'running' ? 1 : 0,
    fresh: !!session?.unread,
    failed: session?.phase === 'error',
  };
}

function dispatched(input: BotChatsInput, language: string): ListRow[] {
  const scoped = input.workPath !== undefined;
  const sessions = input.workPath !== undefined ?
    projectWork(input.home, input.workHostId ?? input.hostId, input.workPath) : input.home.botSessions ?? [];
  const hidden = new Set<string>(input.home.dustHiddenSessionIds ?? []);
  const sent = dispatchedByBot(sessions, hidden).get(input.hostId + '/' + input.botId) ?? [];
  return sent.map((session: SessionSummary): ListRow => {
    const row = workRow(session, input.home);
    if (!scoped) {
      row.project = session.scratch || !session.projectPath ? homeWords(language).noProject :
        input.home.projectsByHost[session.hostId]?.find(project => project.path === session.projectPath)?.name ||
        session.projectName || session.projectPath;
    }
    return row;
  });
}

export function botChatsView(input: BotChatsInput, requested: HomeTab, query: string,
  nowMs: number, language: string): BotChatsView {
  const bot = input.home.bots.find(b => b.id === input.botId && b.hostId === input.hostId);
  const scoped = input.workPath !== undefined;
  const missing = scoped && input.workHostId && input.workHostId !== input.hostId ? input.workMissing : input.missing;
  const hasSent = !missing?.includes('sessions.list');
  const tab = scoped ? 'sent' : requested === 'sent' && !hasSent ? 'chats' : requested;
  const chats = bot ? allBotChats(bot) : [];
  const active = chats.filter(chat => !chat.archived);
  const archived = chats.filter(chat => chat.archived);
  const work = hasSent ? dispatched(input, language) : [];
  const tabs: BotTabCount[] = [];
  if (!scoped) {
    tabs.push({ tab: 'chats', count: bot && input.phase === 'ready' ? openChatCount(bot) : undefined });
    if (hasSent) tabs.push({ tab: 'sent', count: tabPhase(input, 'sent') === 'ready' ? work.length : undefined });
    tabs.push({ tab: 'archived', count: bot && tabPhase(input, 'archived') === 'ready' ? archivedChatCount(bot) : undefined });
  }
  const rows: ListRow[] = [];
  if (tab === 'sent') {
    for (const row of work) rows.push(row);
  } else if (bot) {
    const sessions = new Map<string, SessionSummary>();
    for (const s of input.home.sessions.concat(input.home.botSessions ?? [])) {
      if (s.hostId === input.hostId) sessions.set(s.id, s);
    }
    const mainId = defaultBotChat(bot)?.id;
    for (const chat of tab === 'archived' ? archived : active) {
      const id = chat.sessionId ?? '';
      const session = id ? sessions.get(id.startsWith(input.hostId + '/') ? id : input.hostId + '/' + id) : undefined;
      rows.push(chatRow(input, bot, chat, session, !chat.archived && chat.id === mainId, language));
    }
  }
  attachListChildren(rows, input.home);
  const phase = tabPhase(input, tab);
  const unavailable = !bot || (tab === 'sent' && !hasSent);
  const state = phase !== 'ready' ? phase : unavailable ? 'failed' : rows.length ? 'ready' : 'empty';
  const shown = rows.filter(row => listMatches(row, query)).sort((a, b) => b.updatedAt - a.updatedAt);
  const totalChats = tab === 'chats' && bot ? openChatCount(bot) :
    tab === 'archived' && bot ? archivedChatCount(bot) : rows.length;
  const hasMore = !scoped && tab !== 'sent' && bot !== undefined && chatCursor(bot, tab === 'archived') !== null;
  return {
    bot, tab, tabs, state, total: rows.length, totalChats, hasMore,
    groups: listGroups(shown, nowMs, tab === 'sent' && !scoped),
  };
}

export function chatActions(input: BotChatsInput, row: ListRow): ChatAction[] {
  const chat = row.chat;
  const actions: ChatAction[] = [];
  if (!chat || row.hostId !== input.hostId || row.chatBotId !== input.botId ||
    tabPhase(input, chat.archived ? 'archived' : 'chats') !== 'ready') return actions;
  if (!chat.archived) {
    if (listCan(input, 'bots.renameChat')) actions.push('rename');
    if (!row.main && isBotChatDefaultCandidate(chat) && listCan(input, 'bots.setDefaultChat')) actions.push('makeMain');
    if (row.session && listCan(input, 'sessions.markUnread')) actions.push(row.fresh ? 'read' : 'unread');
  }
  if (listCan(input, 'bots.deleteChat')) actions.push('confirmDelete');
  if (chat.archived && listCan(input, 'bots.restoreChat')) actions.push('restore');
  if (!chat.archived && listCan(input, 'bots.archiveChat') && listCan(input, 'bots.restoreChat')) actions.push('archive');
  return actions;
}

// A project is scoped to one worker. The Bot's full list can mix many workers.
function workSource(input: BotChatsInput, row: ListRow): ListSource | undefined {
  const session = row.session;
  const phase = tabPhase(input, 'sent');
  if (phase !== 'ready' || session?.origin !== 'bot_work' || session.archivedAt !== undefined ||
    session.hostId !== row.hostId || session.bot?.botId !== input.botId ||
    (session.bot.homeHostId || row.hostId) !== input.hostId) return undefined;
  if (input.workPath !== undefined) {
    if (row.hostId !== (input.workHostId ?? input.hostId) || session.projectPath !== input.workPath) return undefined;
    if (row.hostId === input.hostId) return input;
    if (!input.workMissing) return undefined;
    return { hostId: row.hostId, hostName: input.hostName, phase, missing: input.workMissing };
  }
  if (row.hostId === input.hostId) return input;
  const worker = input.home.hosts.find(h => h.id === row.hostId);
  const reading = input.home.readings.find(r => r.hostId === row.hostId);
  if (!worker || !reading || !homeCan(worker, reading, 'sessions.list')) return undefined;
  return { hostId: worker.id, hostName: worker.name, phase, missing: reading.missing };
}

export function workActions(input: BotChatsInput, row: ListRow): ListAction[] {
  const source = workSource(input, row);
  if (!source || !listCan(source, 'sessions.list')) return [];
  // Keep legacy pins removable even when Home cannot display a new pin for this work.
  return sessionActions(source, row).filter(action => action !== 'pin' || canPinSessionSummary(row.session));
}

export function botSwipeActions(input: BotChatsInput, row: ListRow): ListAction[] {
  if (!row.chat) return workActions(input, row);
  const actions: ListAction[] = [];
  for (const action of chatActions(input, row)) {
    if (action !== 'rename' && action !== 'makeMain') actions.push(action);
  }
  return actions;
}

export function commonActions(input: BotChatsInput, rows: ListRow[]): ListAction[] {
  if (!rows.length) return [];
  return botSwipeActions(input, rows[0]).filter(action =>
    rows.every(row => botSwipeActions(input, row).includes(action)));
}
