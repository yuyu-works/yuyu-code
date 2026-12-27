import { allBotChats, goneWorktreeHidesComposer } from '../../../../../yuyu_kit/src/main/ets/index';
import type { BotRequest, BotSessionRef, BotView, SessionSummary, SessionThread } from '../../../../../yuyu_kit/src/main/ets/index';

/** Read-only lookups. A session in the store has a host prefix; wire references do not. */
export interface RevisionLookup {
  bots: ReadonlyArray<BotView>;
  botRequests: ReadonlyArray<BotRequest>;
  archivedSessions: ReadonlyArray<SessionSummary>;
  findSession(id: string): SessionSummary | undefined;
  getThread(id: string): SessionThread;
  isHostConnected(hostId: string): boolean;
  personalBotIdForHost(hostId: string): string | null;
  resolveBotHomeHost(hostId: string, ref: BotSessionRef): string;
}

export interface RevisionTarget {
  hostId: string;
  sessionId: string;
  botId?: string;
  chatId?: string;
}

function available(store: RevisionLookup, host: string, raw: string): SessionSummary | undefined {
  if (!host || !raw || raw.includes('/') || !store.isHostConnected(host)) return undefined;
  const id = host + '/' + raw;
  const session = store.findSession(id);
  if (!session || session.hostId !== host || session.id !== id || session.archivedAt !== undefined ||
    session.prepared || store.archivedSessions.some(s => s.id === id)) return undefined;
  const thread = store.getThread(id);
  if (session.origin === 'subagent' || thread.origin === 'subagent' || thread.heldOutside ||
    thread.status === 'starting' || session.status === 'auth_required' || thread.status === 'auth_required' ||
    goneWorktreeHidesComposer(session)) {
    return undefined;
  }
  return session;
}

function chatTarget(store: RevisionLookup, host: string, botId: string, raw: string, chatId: string,
  assistantResult: boolean): RevisionTarget | undefined {
  if (!raw && !chatId) return undefined;
  let found: RevisionTarget | undefined;
  for (const bot of store.bots) {
    if (bot.hostId !== host || (botId && bot.id !== botId)) continue;
    // A synthetic blank default offered after archiving every chat cannot receive a revision.
    const chats = bot.chats?.length ? bot.chats : allBotChats(bot);
    for (const chat of chats) {
      if ((raw && chat.sessionId !== raw) || (chatId && chat.id !== chatId)) continue;
      if (found || chat.archived || !chat.sessionId || !chat.id || !bot.id) return undefined;
      const session = available(store, host, chat.sessionId);
      if (!session || session.origin === 'bot_work' || session.bot?.role === 'work' ||
        (session.bot && session.bot.botId !== bot.id)) return undefined;
      const thread = store.getThread(session.id);
      if (thread.origin === 'bot_work' || thread.bot?.role === 'work' ||
        (thread.bot && thread.bot.botId !== bot.id)) return undefined;
      if ((store.personalBotIdForHost(host) === bot.id) !== assistantResult) return undefined;
      found = { hostId: host, sessionId: session.id, botId: bot.id, chatId: chat.id };
    }
  }
  return found;
}

/** Resolve the original composer without choosing a current, default or new chat. */
export function resolveRevisionTarget(store: RevisionLookup, hostId: string, sessionId: string,
  assistantResult: boolean = false): RevisionTarget | undefined {
  const session = available(store, hostId, sessionId);
  if (!session) return undefined;
  const thread = store.getThread(session.id);
  const ref = session.bot ?? thread.bot;
  if (session.origin === 'bot_work' || thread.origin === 'bot_work') {
    if (assistantResult || ref?.role !== 'work' || !ref.requestId || !ref.botId) return undefined;
    const home = store.resolveBotHomeHost(hostId, ref);
    // Older hosts identify the Bot's computer by a device ID. A learned match must be unique.
    const matches = store.botRequests.filter(r => r.botId === ref.botId && r.id === ref.requestId &&
      (ref.homeHostId && ref.homeHostId !== home ? (r.targetHostId ?? r.hostId) === hostId : r.hostId === home));
    if (matches.length !== 1 || matches[0].hostId !== home) return undefined;
    const req = matches[0];
    const source = req.source;
    if (req.archivedAt !== undefined || req.sessionId !== sessionId || (req.targetHostId ?? home) !== hostId ||
      source.kind !== 'main' || (source.hostId && source.hostId !== home)) return undefined;
    return chatTarget(store, home, ref.botId, source.sessionId ?? '', source.chatId ?? '', false);
  }
  if (assistantResult || session.origin === 'bot_main' || thread.origin === 'bot_main' || ref?.role === 'main') {
    return chatTarget(store, hostId, ref?.botId ?? '', sessionId, '', assistantResult);
  }
  return { hostId, sessionId: session.id };
}
