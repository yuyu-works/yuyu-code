// Pure helper functions for aggregating waiting Bot work sessions, discovered targets,
// and in-place pending approval extraction (mirrors Kettu for iOS BotChatView / BotsListView / BotBadges).

import { botRemovalTitle } from '../yuyu/YuyuBotRemovalText';
import {
  allBotChats,
  approvalDisplayTool,
  approvalToolTitle,
  asksForAccess,
  botChatForSessionId,
  botDeliveryAwaitsAction,
  botWorkRequestWaits,
  buildBotHomeHostSnapshots,
  isPairedBotHomeHost,
  resolveBotHomeHost,
  handoffJobState,
  handoffTitleText,
  isBotRequestAwaitingApproval,
  isBotRequestCutOff,
  isBotRequestInterrupted,
  isDestructivePermission,
  isPlanApproval,
  isSessionRunning,
  sessionNeedsAnswer,
  permissionArrivedWhole,
  permissionDiffs,
  permissionEditContentMissing,
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  localStartOfDayMs,
  permissionHeadline,
  permissionNotes,
  permissionReasons,
  permissionTarget,
  permissionTargetLine,
  wordedText,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  BotChangeEntry,
  BotChannelReplyEntry,
  BotChat,
  BotDeliveryEntry,
  BotHandoffView,
  BotHomeHostSnapshot,
  BotHomeHostSnapshotProvider,
  BotHostAgent,
  BotHostProject,
  BotHostTarget,
  BotRequest,
  BotRequestSource,
  BotRequestSourceKind,
  BotSshAccessEntry,
  BotTargetAccessEntry,
  BotView,
  BotWorkRequestEntry,
  HandoffJobState,
  HostMessage,
  HostSummary,
  PermissionOption,
  PermissionRequest,
  SessionSummary,
  SessionThread,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type { LiveAgent, LiveProject } from './LiveSessions';

function botSourceBadgeLabel(source: BotRequestSource): string | undefined {
  const short = source.channelShortLabel?.trim() ?? '';
  if (short.length > 0) return short;
  const title = source.channelTitle?.trim() ?? '';
  if (title.length > 0) return title;
  return undefined;
}

function normalizeBotHostId(hostId: string | null | undefined, homeHostId?: string): string | null {
  if (hostId === null || hostId === undefined) return null;
  const trimmed = hostId.trim();
  if (trimmed.length === 0) return null;
  if (homeHostId !== undefined && trimmed === homeHostId) return null;
  return trimmed;
}

export interface WaitingBotWorkItem {
  id: string;
  botId: string;
  botName: string;
  homeHostId: string;
  targetHostId: string;
  sessionId?: string;
  fullSessionId?: string;
  request?: BotRequest;
  summary?: SessionSummary;
  title: string;
  projectName: string;
  hostName: string;
  sourceKind: BotRequestSourceKind;
  sourceLabel?: string;
  updatedAt: number;
}

export type PendingBotAskKind =
  | 'permission'
  | 'bot_change'
  | 'bot_target_access'
  | 'bot_ssh_access'
  | 'bot_channel_reply'
  | 'bot_work_request'
  | 'bot_delivery';

export interface PendingBotAsk {
  kind: PendingBotAskKind;
  hostId: string;
  sessionId: string;
  fullSessionId: string;
  headline: string;
  headlineMessage?: HostMessage;
  /** What approving it runs, to show whole. */
  command?: string;
  requestId: string;
  /** What a permission request asks for, drawn in full by the cards that answer it. */
  permission?: PermissionRequest;
  approveOptionId?: string;
  approve?: PermissionOption;
  botMcpOptionId?: string;
  declineOptionId?: string;
  botChange?: BotChangeEntry;
  botTargetAccess?: BotTargetAccessEntry;
  botSshAccess?: BotSshAccessEntry;
  botChannelReply?: BotChannelReplyEntry;
  botWorkRequest?: BotWorkRequestEntry;
  botDelivery?: BotDeliveryEntry;
}

/** What approves it beside its headline; a request for more access is approved in its session, which lists it. */
function quickApproval(perm: PermissionRequest): PermissionOption | undefined {
  if (perm.commandInput !== undefined || asksForAccess(perm) ||
    isDestructivePermission(perm) ||
    permissionDiffs(perm).length > 0 ||
    permissionEditContentMissing(perm) ||
    !permissionArrivedWhole(perm) ||
    isPlanApproval(perm) ||
    perm.elicitation !== undefined) {
    return undefined;
  }
  return perm.options.find((o): boolean => o.kind === 'allow_once' && o.takesNote !== true);
}

function botMcpApproval(perm: PermissionRequest): PermissionOption | undefined {
  if (perm.commandInput !== undefined || asksForAccess(perm) ||
    isDestructivePermission(perm) ||
    permissionDiffs(perm).length > 0 ||
    permissionEditContentMissing(perm) ||
    !permissionArrivedWhole(perm) ||
    isPlanApproval(perm) ||
    perm.elicitation !== undefined) {
    return undefined;
  }
  return perm.options.find((o): boolean => o.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID && o.takesNote !== true);
}

interface AskWords {
  headline: string;
  headlineMessage?: HostMessage;
  command?: string;
}

/** Raw title and detail for caching and identity checks (never localized or branded). */
function askWords(perm: PermissionRequest): AskWords {
  const target = permissionTarget(perm);
  if (approvalDisplayTool(perm) !== undefined) return { headline: permissionTargetLine(target, false, 'raw') };
  const command = target.kind === 'command' && !target.missing ? target.text : undefined;
  const title = perm.title.trim() === command ? '' : perm.title;
  const notes = permissionNotes(perm, target);
  const detail = command !== undefined
    ? (permissionReasons(perm, '')[0] ?? '')
    : ((!target.missing ? permissionTargetLine(target, false, 'raw') : '') || notes.reason || notes.agentWords);
  if (title.length === 0) return { headline: detail, command };
  if (detail.length === 0 || detail === title) return { headline: title, headlineMessage: perm.titleMessage, command };
  return {
    headline: `${title}: ${detail}`,
    headlineMessage: perm.titleMessage !== undefined
      ? { key: 'joined.detail', params: { title: perm.titleMessage, detail } } : undefined,
    command,
  };
}

/** Localized display title and detail computed at draw time for a pending permission request. */
function displayAskWords(perm: PermissionRequest, language: string): AskWords {
  const zh = language.toLowerCase().startsWith('zh');
  const target = permissionTarget(perm);
  if (approvalDisplayTool(perm) !== undefined) return { headline: permissionTargetLine(target, zh) };
  const command = target.kind === 'command' && !target.missing ? target.text : undefined;
  const toolTitle = approvalToolTitle(perm, language);
  const title = perm.title.trim() === command ? '' : (toolTitle ?? perm.title);
  const notes = permissionNotes(perm, target);
  const detail = command !== undefined
    ? (permissionReasons(perm, '')[0] ?? '')
    : ((!target.missing ? permissionTargetLine(target, zh) : '') || notes.reason || notes.agentWords);
  if (title.length === 0) return { headline: detail, command };
  if (detail.length === 0 || detail === title) {
    return { headline: title, headlineMessage: toolTitle === undefined ? perm.titleMessage : undefined, command };
  }
  if (toolTitle !== undefined && detail.startsWith(`${title} · `)) {
    return { headline: detail, command };
  }
  return {
    headline: `${title}: ${detail}`,
    headlineMessage: toolTitle === undefined && perm.titleMessage !== undefined
      ? { key: 'joined.detail', params: { title: perm.titleMessage, detail } } : undefined,
    command,
  };
}

/** Display-only headline for a pending Bot ask, computed on demand in `language`. */
export function pendingBotAskDisplayHeadline(ask: PendingBotAsk, language: string): string {
  const perm = ask.permission;
  if (perm !== undefined) {
    const zh = language.toLowerCase().startsWith('zh');
    const words = displayAskWords(perm, language);
    if (ask.kind === 'bot_work_request') {
      const headline = words.headline || (words.command !== undefined ? '' : (ask.botWorkRequest?.workSessionTitle ?? ''));
      return wordedText(words.headlineMessage, headline, language);
    }
    const useHostTitle = words.command === undefined && perm.titleMessage !== undefined;
    const headline = useHostTitle ? words.headline : permissionHeadline(perm, '', zh);
    return wordedText(useHostTitle ? words.headlineMessage : undefined, headline, language);
  }
  return wordedText(ask.headlineMessage, ask.headline, language);
}

export function extractPendingAsk(
  hostId: string,
  sessionId: string,
  thread: SessionThread | undefined,
): PendingBotAsk | null {
  if (thread === undefined) return null;
  const fullSessionId = `${hostId}/${sessionId}`;
  for (let i = thread.entries.length - 1; i >= 0; i--) {
    const entry = thread.entries[i];
    if (entry.kind === 'permission' && entry.permission !== undefined && entry.permission.resolvedOptionId === undefined) {
      const perm: PermissionRequest = entry.permission;
      const approve = quickApproval(perm);
      const botMcp = botMcpApproval(perm);
      const decline = perm.options.find((o): boolean => o.tone === 'danger');
      const words = askWords(perm);
      const useHostTitle = words.command === undefined && perm.titleMessage !== undefined;
      const headline = useHostTitle ? words.headline : permissionHeadline(perm, '', false, 'raw');
      return {
        kind: 'permission',
        hostId,
        sessionId,
        fullSessionId,
        headline,
        headlineMessage: useHostTitle ? words.headlineMessage : undefined,
        command: words.command,
        requestId: perm.requestId,
        permission: perm,
        approveOptionId: approve?.optionId,
        approve,
        botMcpOptionId: botMcp?.optionId,
        declineOptionId: decline?.optionId,
      };
    }
    if (entry.kind === 'bot_change' && entry.botChange !== undefined && entry.botChange.outcome === undefined) {
      const ch = entry.botChange;
      const verb = ch.action === 'create' ? 'Create Bot' :
        ch.action === 'update' ? 'Update Bot' :
        ch.action === 'delete' ? 'Delete Bot' : 'Update Bot role';
      return {
        kind: 'bot_change',
        hostId,
        sessionId,
        fullSessionId,
        headline: `${verb} ${ch.bot.name}`,
        requestId: ch.id,
        botChange: ch,
      };
    }
    if (entry.kind === 'bot_target_access' && entry.botTargetAccess !== undefined &&
      entry.botTargetAccess.outcome === undefined) {
      const ta = entry.botTargetAccess;
      const target = ta.requestedProjectName ?? ta.hostName;
      const headline = ta.unregisterProjectOnly === true ? botRemovalTitle('en') : ta.handoff !== undefined
        ? handoffTitleText(ta.handoff, 'en')
        : (ta.registerProjectOnly === true
          ? (target.length > 0 ? `Register ${target} as project` : 'Register folder as project')
          : (target.length > 0 ? `Allow ${ta.botName} access to ${target}` : `Allow ${ta.botName} target access`));
      return {
        kind: 'bot_target_access',
        hostId,
        sessionId,
        fullSessionId,
        headline,
        requestId: ta.id,
        botTargetAccess: ta,
      };
    }
    if (entry.kind === 'bot_ssh_access' && entry.botSshAccess !== undefined &&
      entry.botSshAccess.outcome === undefined) {
      const ssh = entry.botSshAccess;
      return {
        kind: 'bot_ssh_access',
        hostId,
        sessionId,
        fullSessionId,
        headline: `Allow ${ssh.botName} SSH access to ${ssh.alias}`,
        requestId: ssh.id,
        botSshAccess: ssh,
      };
    }
    if (entry.kind === 'bot_channel_reply' && entry.botChannelReply !== undefined &&
      entry.botChannelReply.state === 'waiting') {
      const reply = entry.botChannelReply;
      const target = reply.chatTitle ?? reply.channelTitle;
      return {
        kind: 'bot_channel_reply',
        hostId,
        sessionId,
        fullSessionId,
        headline: target.length > 0 ? `Review reply for ${target}` : 'Review external reply',
        requestId: reply.replyId,
        botChannelReply: reply,
      };
    }
    if (entry.kind === 'bot_work_request' && entry.botWorkRequest !== undefined &&
      botWorkRequestWaits(entry.botWorkRequest)) {
      const wr = entry.botWorkRequest;
      const perm = wr.permission!;
      const approve = quickApproval(perm);
      const botMcp = botMcpApproval(perm);
      const decline = perm.options.find((o): boolean => o.tone === 'danger');
      const words = askWords(perm);
      return {
        kind: 'bot_work_request',
        hostId,
        sessionId,
        fullSessionId,
        headline: words.headline || (words.command !== undefined ? '' : wr.workSessionTitle),
        headlineMessage: words.headlineMessage,
        command: words.command,
        requestId: perm.requestId,
        permission: perm,
        approveOptionId: approve?.optionId,
        approve,
        botMcpOptionId: botMcp?.optionId,
        declineOptionId: decline?.optionId,
        botWorkRequest: wr,
      };
    }
    if (entry.kind === 'bot_delivery' && entry.botDelivery !== undefined &&
      botDeliveryAwaitsAction(entry.botDelivery.delivery)) {
      const del = entry.botDelivery;
      return {
        kind: 'bot_delivery',
        hostId,
        sessionId,
        fullSessionId,
        headline: del.title.length > 0 ? del.title : del.projectName,
        requestId: del.requestId,
        botDelivery: del,
      };
    }
  }
  return null;
}

/** Bot work, as `<computer>/<session>`, whose question is a card in one of the chats given, named alike. */
export function botWorkAskedIn(chats: Set<string>, requests: BotRequest[]): Set<string> {
  const work = new Set<string>();
  for (const req of requests) {
    if (!isBotRequestAwaitingApproval(req) || req.sessionId === undefined || req.escalatedEntryId === undefined) continue;
    if (!chats.has(`${req.hostId}/${req.escalatedSessionId ?? ''}`)) continue;
    const target = req.targetHostId ?? '';
    work.add(`${target.length > 0 ? target : req.hostId}/${req.sessionId}`);
  }
  return work;
}

/** Work asked in a chat of a Bot that is not one of those shown, as the assistant asks for what it hands out. */
function askedElsewhere(shown: (bot: BotView) => boolean, bots: BotView[], requests: BotRequest[]): Set<string> {
  const chats = new Set<string>();
  for (const bot of bots) {
    if (shown(bot)) continue;
    for (const chat of allBotChats(bot)) {
      if (chat.sessionId !== undefined) chats.add(`${bot.hostId}/${chat.sessionId}`);
    }
  }
  return botWorkAskedIn(chats, requests);
}

export function waitingBotWorkCountForBot(
  botId: string,
  botSessions: SessionSummary[],
  bots: BotView[] = [],
  requests: BotRequest[] = [],
): number {
  const elsewhere = askedElsewhere((bot: BotView): boolean => bot.id === botId, bots, requests);
  let count = 0;
  for (const s of botSessions) {
    if (s.archivedAt === undefined && s.origin === 'bot_work' && s.bot?.botId === botId && !elsewhere.has(s.id) &&
      (s.phase === 'needs_you' || s.pendingRequestCount > 0)) {
      count += 1;
    }
  }
  return count;
}

/** Where a job handed to a Bot on `hostId` stands, by the request made for it: a hand-off only knows it runs. */
export function botHandoffState(hostId: string, handoff: BotHandoffView, requests: BotRequest[]): HandoffJobState {
  return handoffJobState(handoff.id, handoff.status, handoff.summary, undefined,
    requests.filter((r: BotRequest): boolean => r.hostId === hostId));
}

/** The job waits for the user, but a restart took what it asked: it is resumed, not answered. */
export function isBotHandoffCutOff(hostId: string, handoff: BotHandoffView, requests: BotRequest[]): boolean {
  const job = botHandoffState(hostId, handoff, requests);
  return job.status === 'waiting_user' && isBotRequestCutOff(job.request);
}

/** The jobs a Bot handed to others, in the groups its own work is listed in. */
export interface BotHandoffTasks {
  needsYou: BotHandoffView[];
  running: BotHandoffView[];
  queued: BotHandoffView[];
  waitingHost: BotHandoffView[];
  todayDone: BotHandoffView[];
}

/** `requests` are all of the computer's: those of the Bots doing the jobs say where each one stands. */
export function botHandoffTasks(bot: BotView, requests: BotRequest[], nowMs: number = Date.now()): BotHandoffTasks {
  const tasks: BotHandoffTasks = { needsYou: [], running: [], queued: [], waitingHost: [], todayDone: [] };
  const today = localStartOfDayMs(nowMs);
  for (const handoff of bot.handoffs ?? []) {
    // One handed to the Bot itself is its own work, and one reassigned since is listed where it went.
    if (handoff.toBotId === bot.id || handoff.reassignedTo !== undefined) continue;
    if (handoff.status === 'completed' && (handoff.endedAt ?? 0) >= today) tasks.todayDone.push(handoff);
    if (handoff.status !== 'running') continue;
    switch (botHandoffState(bot.hostId, handoff, requests).status) {
      case 'waiting_user':
        tasks.needsYou.push(handoff);
        break;
      case 'waiting_host':
        tasks.waitingHost.push(handoff);
        break;
      case 'queued':
        tasks.queued.push(handoff);
        break;
      default:
        tasks.running.push(handoff);
    }
  }
  return tasks;
}

/** How many of the handed-off jobs listed in a Bot's Tasks view came in or ended today. */
export function botHandoffTodayCount(tasks: BotHandoffTasks, nowMs: number = Date.now()): number {
  const today = localStartOfDayMs(nowMs);
  const listed: BotHandoffView[] = tasks.needsYou.concat(
    tasks.running,
    tasks.queued,
    tasks.waitingHost,
    tasks.todayDone,
  );
  let count = 0;
  for (let i = 0; i < listed.length; i++) {
    const ho = listed[i];
    if (ho.createdAt >= today || (ho.status === 'completed' && (ho.endedAt ?? ho.createdAt) >= today)) {
      count += 1;
    }
  }
  return count;
}

/** The chat of `bot` that asks for a job it handed out, as the assistant's does; undefined when it asks nothing there. */
export function botHandoffAskedIn(bot: BotView, handoff: BotHandoffView, requests: BotRequest[]): BotChat | undefined {
  const job = botHandoffState(bot.hostId, handoff, requests);
  if (job.status !== 'waiting_user' || isBotRequestCutOff(job.request)) return undefined;
  const chat = botChatForSessionId(bot, job.request?.escalatedSessionId);
  return chat?.archived === false ? chat : undefined;
}

/** The work to resume where a restart interrupted it; undefined when it asks something that can be answered. */
export function interruptedWaitingWork(item: WaitingBotWorkItem | undefined): BotRequest | undefined {
  return isBotRequestInterrupted(item?.request) ? item?.request : undefined;
}

/** The waiting work of `bots`; `allBots` leaves out what the chat of a Bot that is not one of them asks. */
export function collectWaitingBotWork(
  bots: BotView[],
  allRequests: BotRequest[],
  allBotSessions: SessionSummary[],
  hosts: HostSummary[],
  allBots: BotView[] = [],
  hostSnapshots?: ReadonlyArray<BotHomeHostSnapshot> | BotHomeHostSnapshotProvider,
): WaitingBotWorkItem[] {
  const hostById = new Map<string, HostSummary>();
  for (const h of hosts) hostById.set(h.id, h);
  const summaryByFullId = new Map<string, SessionSummary>();
  for (const s of allBotSessions) summaryByFullId.set(s.id, s);
  let builtSnapshots: BotHomeHostSnapshot[] | undefined = undefined;
  const snapshots: ReadonlyArray<BotHomeHostSnapshot> | BotHomeHostSnapshotProvider =
    hostSnapshots !== undefined
      ? hostSnapshots
      : (): ReadonlyArray<BotHomeHostSnapshot> => {
          if (builtSnapshots === undefined) {
            builtSnapshots = buildBotHomeHostSnapshots(
              hosts,
              allBots.length > 0 ? allBots : bots,
              allRequests,
              allBotSessions,
            );
          }
          return builtSnapshots;
        };

  const seen = askedElsewhere(
    (bot: BotView): boolean => bots.some((b: BotView): boolean => b.hostId === bot.hostId && b.id === bot.id),
    allBots, allRequests);
  const out: WaitingBotWorkItem[] = [];

  for (const bot of bots) {
    const homeHost = hostById.get(bot.hostId);
    if (homeHost !== undefined && !isPairedBotHomeHost(homeHost)) continue;
    const homeHostName = homeHost?.name ?? bot.hostId;
    const requests = allRequests.filter((r: BotRequest): boolean =>
      r.hostId === bot.hostId && r.botId === bot.id && r.archivedAt === undefined);

    for (const req of requests) {
      const awaitsDelivery = req.status === 'delivered' && botDeliveryAwaitsAction(req.delivery);
      if (req.status !== 'waiting_user' && !awaitsDelivery) continue;
      const targetHostId = req.targetHostId !== null && req.targetHostId !== undefined && req.targetHostId.length > 0
        ? req.targetHostId : bot.hostId;
      const targetHost = hostById.get(targetHostId);
      const fullSessionId = req.sessionId !== undefined && req.sessionId.length > 0
        ? `${targetHostId}/${req.sessionId}` : undefined;
      const key = fullSessionId ?? `req/${bot.hostId}/${req.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const summary = fullSessionId !== undefined ? summaryByFullId.get(fullSessionId) : undefined;
      out.push({
        id: key,
        botId: bot.id,
        botName: bot.name,
        homeHostId: bot.hostId,
        targetHostId,
        sessionId: req.sessionId,
        fullSessionId,
        request: req,
        summary,
        title: req.title.length > 0 ? req.title : (summary?.title ?? bot.name),
        projectName: req.projectName.length > 0 ? req.projectName : (summary?.projectName ?? ''),
        hostName: req.targetHostName.length > 0 ? req.targetHostName : (targetHost?.name ?? homeHostName),
        sourceKind: req.source.kind,
        sourceLabel: botSourceBadgeLabel(req.source),
        updatedAt: Math.max(req.updatedAt, summary?.updatedAt ?? 0),
      });
    }

    for (const summary of allBotSessions) {
      if (summary.archivedAt !== undefined || summary.origin !== 'bot_work' || summary.bot?.botId !== bot.id) {
        continue;
      }
      if (resolveBotHomeHost(summary.hostId, summary.bot, snapshots) !== bot.hostId) {
        continue;
      }
      if (summary.phase !== 'needs_you' && summary.pendingRequestCount <= 0) continue;
      if (seen.has(summary.id)) continue;
      seen.add(summary.id);
      const rawSid = summary.id.startsWith(summary.hostId + '/')
        ? summary.id.substring(summary.hostId.length + 1) : summary.id;
      const matchedReq = requests.find((r: BotRequest): boolean =>
        r.sessionId === rawSid || (summary.bot?.requestId !== undefined && r.id === summary.bot.requestId));
      const targetHost = hostById.get(summary.hostId);
      out.push({
        id: summary.id,
        botId: bot.id,
        botName: bot.name,
        homeHostId: bot.hostId,
        targetHostId: summary.hostId,
        sessionId: rawSid,
        fullSessionId: summary.id,
        request: matchedReq,
        summary,
        title: matchedReq !== undefined && matchedReq.title.length > 0 ? matchedReq.title : summary.title,
        projectName: summary.projectName,
        hostName: targetHost?.name ?? summary.hostName,
        sourceKind: matchedReq?.source.kind ?? summary.bot?.sourceKind ?? 'main',
        sourceLabel: matchedReq !== undefined ? botSourceBadgeLabel(matchedReq.source) : undefined,
        updatedAt: summary.updatedAt,
      });
    }
  }

  return out.sort((a: WaitingBotWorkItem, b: WaitingBotWorkItem): number => b.updatedAt - a.updatedAt);
}

export function allDiscoveredBotTargets(
  homeHost: HostSummary,
  hosts: HostSummary[],
  hostOnline: (host: HostSummary) => boolean,
  botTargetsByHost: Record<string, BotHostTarget[]>,
  projectsByHost: Record<string, LiveProject[]>,
  agentsByHost: Record<string, LiveAgent[]>,
): BotHostTarget[] {
  const result: BotHostTarget[] = [];
  const seen = new Set<string>();
  const hostById = new Map<string, HostSummary>();
  for (const h of hosts) hostById.set(h.id, h);

  const mapProjects = (hostId: string): BotHostProject[] =>
    (projectsByHost[hostId] ?? []).map((p: LiveProject): BotHostProject => ({ path: p.path, name: p.name }));
  const mapAgents = (hostId: string): BotHostAgent[] =>
    (agentsByHost[hostId] ?? []).map((a: LiveAgent): BotHostAgent => ({
      id: a.id, name: a.name, ready: true, mcp: true,
    }));

  const rawTargets = botTargetsByHost[homeHost.id] ?? [];
  for (const target of rawTargets) {
    const normalizedId = target.isSelf ? null : normalizeBotHostId(target.hostId, homeHost.id);
    const key = normalizedId ?? '__self__';
    if (seen.has(key)) continue;
    seen.add(key);
    let projects = target.projects;
    if (projects.length === 0) {
      projects = mapProjects(normalizedId ?? homeHost.id);
    }
    let agents = target.agents;
    if (agents.length === 0) {
      agents = mapAgents(normalizedId ?? homeHost.id);
    }
    const peer = normalizedId !== null ? hostById.get(normalizedId) : undefined;
    result.push({
      hostId: normalizedId,
      name: target.name.length > 0 ? target.name : (normalizedId === null ? homeHost.name : (peer?.name ?? normalizedId)),
      platform: target.platform,
      online: target.online,
      isSelf: normalizedId === null,
      projects,
      agents,
      load: target.load,
    });
  }

  if (!seen.has('__self__')) {
    seen.add('__self__');
    result.unshift({
      hostId: null,
      name: homeHost.name,
      platform: homeHost.platform,
      online: hostOnline(homeHost),
      isSelf: true,
      projects: mapProjects(homeHost.id),
      agents: mapAgents(homeHost.id),
    });
  }

  for (const peer of hosts) {
    if (peer.id === homeHost.id || seen.has(peer.id)) continue;
    seen.add(peer.id);
    result.push({
      hostId: peer.id,
      name: peer.name,
      platform: peer.platform,
      online: hostOnline(peer),
      isSelf: false,
      projects: mapProjects(peer.id),
      agents: mapAgents(peer.id),
    });
  }

  return result;
}

/** Keep each list's recency order within the main, active and remaining groups. */
export function prioritizeBotChats(
  chats: BotChat[],
  sessionFor: (chat: BotChat) => SessionSummary | undefined,
  defaultId?: string,
): BotChat[] {
  const main: BotChat[] = [];
  const active: BotChat[] = [];
  const other: BotChat[] = [];
  for (const chat of chats) {
    if (chat.id === defaultId) {
      main.push(chat);
      continue;
    }
    const session = sessionFor(chat);
    if (session !== undefined && (isSessionRunning(session) || sessionNeedsAnswer(session))) {
      active.push(chat);
    } else {
      other.push(chat);
    }
  }
  return main.concat(active, other);
}
