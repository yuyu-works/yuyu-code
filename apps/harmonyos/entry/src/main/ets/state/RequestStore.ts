// App-wide waiting request aggregation and pending-ask state helpers,
// ported 1:1 from Kettu for iOS RequestStore.swift, NeedItem.swift, and PendingAsks.swift.

import {
  allBotChats,
  botWorkRequestWaits,
  buildBotHomeHostSnapshots,
  botChatForSessionId,
  buildHomeGroups,
  isPairedBotHomeHost,
  permissionAnswerKey,
  rawSessionIdOf,
  resolveBotHomeHost,
  routineRowStatus,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  BotHomeHostSnapshot,
  BotHomeHostSnapshotProvider,
  BotRequest,
  BotView,
  HostSummary,
  OpenRequest,
  Routine,
  RoutineRun,
  SessionSummary,
  TaskSummary,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { botWorkAskedIn, collectWaitingBotWork } from './BotHelpers';
import type { WaitingBotWorkItem } from './BotHelpers';

export type NeedItemKind = 'session' | 'task' | 'bot_work' | 'routine_run';

export interface NeedItem {
  id: string;
  kind: NeedItemKind;
  hostId: string;
  hostName: string;
  hostPlatform: string;
  hostOnline: boolean;
  askedAt: number;
  title: string;
  /** Full host-prefixed session id when backed by a session. */
  sessionId?: string;
  session?: SessionSummary;
  parentTitle?: string;
  task?: TaskSummary;
  routine?: Routine;
  routineRun?: RoutineRun;
  botId?: string;
  botHomeHostId?: string;
  botName?: string;
  botWork?: WaitingBotWorkItem;
  folder: string;
  projectName: string;
  agentIds: string[];
  /** Present once `sessions.requests` has resolved the individual waiting request. */
  request?: OpenRequest;
}

export interface PendingSessionAskState {
  resolutionScope: string;
  requests: OpenRequest[];
  planDrafts?: Map<string, RequestPlanDraft>;
  askedAt?: number;
  askedAtByEntry?: Record<string, number>;
  answeredHere: boolean;
  answeredRequestIds?: string[];
  /** Requests optimistically answered here, kept so forwarded Bot work requests stay deduplicated. */
  answeredRequests?: OpenRequest[];
  loading: boolean;
  failure?: string;
  readKey: string;
}

/** What a computer said about the requests a session waits with. */
export interface PendingAskRead {
  requests: OpenRequest[];
  askedAt: number;
  askedAtByEntry?: Record<string, number>;
}

/** Only editable fields live with a pending plan. A rebuilt card always verifies a new answer. */
export interface RequestPlanDraft {
  scope: string;
  optionId: string;
  feedback: string;
  keepMode: boolean;
}

export interface RequestPlanEdit {
  draft?: RequestPlanDraft;
  save: (optionId: string, feedback: string, keepMode: boolean) => void;
}

export function pendingPlanKey(request: OpenRequest): string {
  const work = request.entry?.botWorkRequest;
  const plan = work ? work.step?.permission : request.entry?.permission;
  if (!plan?.plan || !plan.requestId || plan.resolvedOptionId !== undefined ||
    (work && (!botWorkRequestWaits(work) || !work.permission?.requestId || !work.workSessionId || !work.step?.id))) {
    return '';
  }
  return JSON.stringify([request.id, request.entryId, work?.id, work?.permission?.requestId,
    work?.workHostId, work?.workSessionId, work?.step?.id, plan.requestId, plan.planVersion, plan.plan.markdown]);
}

export function retainPlanDrafts(previous: Map<string, RequestPlanDraft>, state: PendingSessionAskState): void {
  if (state.answeredHere) return;
  for (const request of state.requests) {
    const key = pendingPlanKey(request);
    const draft = previous.get(key);
    if (!draft) continue;
    if (!state.planDrafts) state.planDrafts = new Map<string, RequestPlanDraft>();
    state.planDrafts.set(key, draft);
  }
}

export interface BuildNeedItemsInput {
  hosts: HostSummary[];
  hostOnline: (hostId: string) => boolean;
  sessions: SessionSummary[];
  subSessions: SessionSummary[];
  tasks: TaskSummary[];
  taskSessions: SessionSummary[];
  bots: BotView[];
  botRequests: BotRequest[];
  botSessions: SessionSummary[];
  routines?: Routine[];
  pendingAsks: Record<string, PendingSessionAskState>;
  hostIds?: string[];
  botHomeHostSnapshots?: ReadonlyArray<BotHomeHostSnapshot> | BotHomeHostSnapshotProvider;
}

/** What a session's requests are read at. `round` is its `RequestRounds.of`, for what the rest does not tell. */
export function pendingAskReadKey(session: SessionSummary, round: string = ''): string {
  return `${session.updatedAt}:${session.pendingRequestCount}:${session.phase}:${session.needsYouReason ?? ''}:${round}`;
}

export function isSessionPending(session: SessionSummary): boolean {
  if (session.archivedAt !== undefined) return false;
  if (session.status === 'auth_required' || session.needsYouReason === 'auth_required') return false;
  return session.attention === 'permission' || session.pendingRequestCount > 0 || session.phase === 'needs_you';
}

/**
 * Bot work whose question waits in a Bot's chat, too, as `<computer>/<session>`. It is one question, so it is
 * counted and listed for that chat alone.
 */
export function botWorkAskedInChats(bots: BotView[], requests: BotRequest[], botSessions: SessionSummary[]): Set<string> {
  const chats = new Set<string>();
  for (const session of botSessions) {
    if (session.origin === 'bot_main' && isSessionPending(session)) chats.add(session.id);
  }
  for (const bot of bots) {
    for (const chat of allBotChats(bot)) {
      if (chat.archived) chats.delete(`${bot.hostId}/${chat.sessionId ?? ''}`);
    }
  }
  return botWorkAskedIn(chats, requests);
}

function workRequestAnswerKey(req: OpenRequest): string {
  const entry = req.entry;
  const bwrId = entry?.botWorkRequest?.permission?.requestId;
  if (bwrId !== undefined && bwrId.length > 0) return bwrId;
  const permId = entry?.permission?.requestId;
  if (permId !== undefined && permId.length > 0) return permId;
  const qId = entry?.question?.requestId;
  if (qId !== undefined && qId.length > 0) return qId;
  return '';
}

function workRequestToken(hostId: string, fullOrRawSessionId: string, req: OpenRequest): string {
  const key = workRequestAnswerKey(req);
  if (key.length === 0) return '';
  return `${hostId}/${rawSessionIdOf(fullOrRawSessionId)}/${key}`;
}

function isArchivedBotMainSession(session: SessionSummary, bots: BotView[]): boolean {
  if (session.origin !== 'bot_main') return false;
  if (session.archivedAt !== undefined) return true;
  const botId = session.bot?.botId;
  if (botId === undefined || botId.length === 0) return false;
  const bot = bots.find((b: BotView): boolean => b.id === botId && b.hostId === (session.bot?.homeHostId ?? session.hostId));
  if (bot === undefined) return false;
  return botChatForSessionId(bot, rawSessionIdOf(session.id))?.archived === true;
}

/** Collects every pending NeedItem across all (or filtered) paired hosts, newest ask first. */
export function buildGlobalNeedItems(input: BuildNeedItemsInput): NeedItem[] {
  const allowedHosts: Set<string> | null = input.hostIds !== undefined ? new Set<string>(input.hostIds) : null;
  const hostMap = new Map<string, HostSummary>();
  for (let i = 0; i < input.hosts.length; i++) {
    hostMap.set(input.hosts[i].id, input.hosts[i]);
  }
  const allowHost = (hostId: string): boolean => allowedHosts === null || allowedHosts.has(hostId);

  // Requests of a Bot's work that its waiting chat shows as well, where they are answered.
  const passedOnWorkRequests = new Set<string>();
  for (let i = 0; i < input.botSessions.length; i++) {
    const bs = input.botSessions[i];
    if (bs.origin !== 'bot_main' || !allowHost(bs.hostId) || !isSessionPending(bs)) continue;
    if (isArchivedBotMainSession(bs, input.bots)) continue;
    const askState = input.pendingAsks[bs.id];
    if (askState === undefined) continue;
    const allChatAsks: OpenRequest[] = askState.answeredRequests !== undefined
      ? askState.requests.concat(askState.answeredRequests)
      : askState.requests;
    for (let j = 0; j < allChatAsks.length; j++) {
      const req = allChatAsks[j];
      if (req.kind !== 'bot_work_request' || req.entry?.botWorkRequest === undefined) continue;
      const wr = req.entry.botWorkRequest;
      if (wr.workSessionId.length === 0) continue;
      const workHost = wr.workHostId !== null && wr.workHostId !== undefined && wr.workHostId.length > 0
        ? wr.workHostId
        : bs.hostId;
      const token = workRequestToken(workHost, wr.workSessionId, req);
      if (token.length > 0) passedOnWorkRequests.add(token);
    }
  }

  const items: NeedItem[] = [];
  const botRequestsHere = input.botRequests.filter((r: BotRequest): boolean => allowHost(r.hostId));
  const seenSessionIds = botWorkAskedInChats(input.bots, botRequestsHere, input.botSessions);
  const seenTaskIds = new Set<string>();

  const pushExpandedSessionItem = (
    base: NeedItem,
    askState: PendingSessionAskState | undefined,
    fallbackUpdatedAt: number,
    skipPassedOn: boolean = false,
  ): void => {
    if (askState !== undefined && askState.requests.length > 0) {
      const answeredIds = askState.answeredRequestIds ?? [];
      let pushed = 0;
      for (let idx = 0; idx < askState.requests.length; idx++) {
        const req = askState.requests[idx];
        if (answeredIds.includes(permissionAnswerKey(base.sessionId, req) ?? req.id)) continue;
        if (skipPassedOn && base.sessionId !== undefined) {
          const token = workRequestToken(base.hostId, base.sessionId, req);
          if (token.length > 0 && passedOnWorkRequests.has(token)) continue;
        }
        const entryAskedAt = askState.askedAtByEntry !== undefined ? askState.askedAtByEntry[req.entryId] : undefined;
        const reqAskedAt = entryAskedAt !== undefined
          ? entryAskedAt
          : (req.entry !== undefined && req.entry.createdAt > 0
            ? req.entry.createdAt
            : (askState.askedAt ?? fallbackUpdatedAt));
        items.push({
          id: `${base.id}::${req.id}`,
          kind: base.kind,
          hostId: base.hostId,
          hostName: base.hostName,
          hostPlatform: base.hostPlatform,
          hostOnline: base.hostOnline,
          askedAt: reqAskedAt,
          title: base.title,
          sessionId: base.sessionId,
          session: base.session,
          parentTitle: base.parentTitle,
          task: base.task,
          routine: base.routine,
          routineRun: base.routineRun,
          botId: base.botId,
          botHomeHostId: base.botHomeHostId,
          botName: base.botName,
          botWork: base.botWork,
          folder: base.folder,
          projectName: base.projectName,
          agentIds: base.agentIds,
          request: req,
        });
        pushed++;
      }
      if (pushed === 0) return;
      return;
    }
    if (askState !== undefined && askState.answeredHere) return;
    items.push(base);
  };

  const pushSessionItem = (
    session: SessionSummary,
    parentTitle?: string,
    botId?: string,
    botHomeHostId?: string,
    botName?: string,
    botWork?: WaitingBotWorkItem,
  ): void => {
    if (!allowHost(session.hostId)) return;
    if (seenSessionIds.has(session.id)) return;
    const askState = input.pendingAsks[session.id];
    seenSessionIds.add(session.id);
    const host = hostMap.get(session.hostId);
    const title = session.title.trim().length > 0 ? session.title.trim()
      : (botWork !== undefined && botWork.title.length > 0 ? botWork.title : session.agentName);
    const askedAt = askState?.askedAt ?? session.updatedAt;
    const skipPassedOn = session.origin === 'bot_work' || botWork !== undefined;
    pushExpandedSessionItem({
      id: session.id,
      kind: botId !== undefined ? 'bot_work' : 'session',
      hostId: session.hostId,
      hostName: host?.name ?? session.hostName,
      hostPlatform: host?.platform ?? 'linux',
      hostOnline: input.hostOnline(session.hostId),
      askedAt,
      title,
      sessionId: session.id,
      session,
      parentTitle,
      botId,
      botHomeHostId,
      botName,
      botWork,
      folder: session.projectPath,
      projectName: session.projectName,
      agentIds: session.agentId.length > 0 ? [session.agentId] : [],
    }, askState, session.updatedAt, skipPassedOn);
  };

  // 1. Regular sessions, sub-sessions, subagents, and workflow tasks from HomeTree.
  const combinedSessions = input.sessions.concat(input.subSessions);
  const groups = buildHomeGroups(combinedSessions, input.tasks, input.taskSessions, null);
  for (let i = 0; i < groups.needsYou.length; i++) {
    const node = groups.needsYou[i];
    const host = hostMap.get(node.hostId);

    if (node.kind === 'session' && node.session !== undefined) {
      if (!allowHost(node.hostId)) continue;
      const parentTitle = node.session.title.trim().length > 0 ? node.session.title.trim() : node.session.agentName;
      if (isSessionPending(node.session)) {
        pushSessionItem(node.session);
      }
      for (let j = 0; j < node.subagents.length; j++) {
        if (isSessionPending(node.subagents[j])) {
          pushSessionItem(node.subagents[j], parentTitle);
        }
      }
      for (let j = 0; j < node.children.length; j++) {
        const ch = node.children[j];
        if (ch.session !== undefined && isSessionPending(ch.session)) {
          pushSessionItem(ch.session, parentTitle);
        }
        for (let k = 0; k < ch.subagents.length; k++) {
          if (isSessionPending(ch.subagents[k])) {
            pushSessionItem(ch.subagents[k], parentTitle);
          }
        }
      }
    } else if (node.kind === 'task' && node.task !== undefined) {
      const task = node.task;
      const taskTitle = task.title.trim().length > 0 ? task.title.trim() : task.workflowName;
      if (allowHost(node.hostId) && node.ownWaits && task.status !== 'cancelled') {
        const key = `${node.hostId}/task/${task.id}`;
        if (!seenTaskIds.has(key)) {
          seenTaskIds.add(key);
          const agents: string[] = [];
          for (let j = 0; j < task.steps.length; j++) {
            const aid = task.steps[j].agentId;
            if (aid !== undefined && aid.length > 0 && !agents.includes(aid)) agents.push(aid);
          }
          items.push({
            id: key,
            kind: 'task',
            hostId: node.hostId,
            hostName: host?.name ?? node.hostName,
            hostPlatform: host?.platform ?? 'linux',
            hostOnline: input.hostOnline(node.hostId),
            askedAt: task.updatedAt,
            title: taskTitle,
            task,
            folder: task.projectPath ?? '',
            projectName: task.projectName ?? '',
            agentIds: agents,
          });
        }
      }
      for (let j = 0; j < node.children.length; j++) {
        const ch = node.children[j];
        if (task.status === 'cancelled' && ch.kind === 'step') continue;
        if (ch.session !== undefined && isSessionPending(ch.session)) {
          pushSessionItem(ch.session, taskTitle);
        }
        for (let k = 0; k < ch.subagents.length; k++) {
          if (isSessionPending(ch.subagents[k])) {
            pushSessionItem(ch.subagents[k], taskTitle);
          }
        }
      }
    }
  }

  // 2. Waiting bot work items (and any waiting bot_main sessions).
  let builtHomeHostSnapshots: BotHomeHostSnapshot[] | undefined = undefined;
  const homeHostSnapshots: ReadonlyArray<BotHomeHostSnapshot> | BotHomeHostSnapshotProvider =
    input.botHomeHostSnapshots !== undefined
      ? input.botHomeHostSnapshots
      : (): ReadonlyArray<BotHomeHostSnapshot> => {
          if (builtHomeHostSnapshots === undefined) {
            builtHomeHostSnapshots = buildBotHomeHostSnapshots(
              input.hosts,
              input.bots,
              input.botRequests,
              input.botSessions,
            );
          }
          return builtHomeHostSnapshots;
        };
  const waitingBotItems = collectWaitingBotWork(
    input.bots,
    input.botRequests,
    input.botSessions,
    input.hosts,
    input.bots,
    homeHostSnapshots,
  );
  for (let i = 0; i < waitingBotItems.length; i++) {
    const bw = waitingBotItems[i];
    if (!allowHost(bw.targetHostId)) continue;
    // Delivered work waits only for its delivery, which Overview lists on its own, unless its session asks again.
    if (bw.request?.status === 'delivered' && !(bw.summary !== undefined && isSessionPending(bw.summary)) &&
      (bw.fullSessionId === undefined || (input.pendingAsks[bw.fullSessionId]?.requests.length ?? 0) === 0)) {
      continue;
    }
    if (bw.summary !== undefined) {
      pushSessionItem(bw.summary, undefined, bw.botId, bw.homeHostId, bw.botName, bw);
    } else if (bw.fullSessionId !== undefined) {
      if (seenSessionIds.has(bw.fullSessionId)) continue;
      const askState = input.pendingAsks[bw.fullSessionId];
      seenSessionIds.add(bw.fullSessionId);
      const host = hostMap.get(bw.targetHostId);
      pushExpandedSessionItem({
        id: bw.fullSessionId,
        kind: 'bot_work',
        hostId: bw.targetHostId,
        hostName: host?.name ?? bw.hostName,
        hostPlatform: host?.platform ?? 'linux',
        hostOnline: input.hostOnline(bw.targetHostId),
        askedAt: askState?.askedAt ?? bw.updatedAt,
        title: bw.title.length > 0 ? bw.title : bw.botName,
        sessionId: bw.fullSessionId,
        botId: bw.botId,
        botHomeHostId: bw.homeHostId,
        botName: bw.botName,
        botWork: bw,
        folder: '',
        projectName: bw.projectName,
        agentIds: [],
      }, askState, bw.updatedAt, true);
    }
  }

  for (let i = 0; i < input.botSessions.length; i++) {
    const bs = input.botSessions[i];
    if (!allowHost(bs.hostId) || !isSessionPending(bs)) continue;
    if (isArchivedBotMainSession(bs, input.bots)) continue;
    if (seenSessionIds.has(bs.id)) continue;
    const resolvedHomeHostId = resolveBotHomeHost(bs.hostId, bs.bot, homeHostSnapshots);
    const matchedBot = bs.bot !== undefined && isPairedBotHomeHost(hostMap.get(resolvedHomeHostId))
      ? input.bots.find((b: BotView): boolean => b.hostId === resolvedHomeHostId && b.id === bs.bot?.botId)
      : undefined;
    pushSessionItem(
      bs,
      undefined,
      bs.bot?.botId ?? matchedBot?.id,
      resolvedHomeHostId,
      matchedBot?.name ?? bs.bot?.botName,
    );
  }

  // 3. Waiting routine runs (matching iOS RoutineNeeds.swift).
  const routines = input.routines ?? [];
  for (let i = 0; i < routines.length; i++) {
    const routine = routines[i];
    if (!allowHost(routine.hostId)) continue;
    const status = routineRowStatus(routine);
    if (status.kind !== 'waiting') continue;
    const run = routine.activeRun;
    if (run === undefined || run.sessionId === undefined || run.sessionId.length === 0) continue;
    const fullSid = run.sessionId.startsWith(`${routine.hostId}/`) ? run.sessionId : `${routine.hostId}/${run.sessionId}`;
    if (seenSessionIds.has(fullSid)) continue;
    const askState = input.pendingAsks[fullSid];
    seenSessionIds.add(fullSid);
    const host = hostMap.get(routine.hostId);
    const folder = routine.projectPath ?? '';
    const projectName = folder.length > 0 ? (folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '') : '';
    const fallbackTs = status.since ?? run.startedAt ?? routine.updatedAt;
    const askedAt = askState?.askedAt ?? fallbackTs;
    pushExpandedSessionItem({
      id: fullSid,
      kind: 'routine_run',
      hostId: routine.hostId,
      hostName: host?.name ?? routine.hostId,
      hostPlatform: host?.platform ?? 'linux',
      hostOnline: input.hostOnline(routine.hostId),
      askedAt,
      title: routine.name.length > 0 ? routine.name : routine.id,
      sessionId: fullSid,
      routine,
      routineRun: run,
      folder,
      projectName,
      agentIds: routine.agentId.length > 0 ? [routine.agentId] : [],
    }, askState, fallbackTs);
  }

  return items.sort((a: NeedItem, b: NeedItem): number => {
    if (a.askedAt !== b.askedAt) return b.askedAt - a.askedAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** Formats the raw session ID out of a full host-prefixed ID. */
export function needRawSessionId(fullSessionId: string): string {
  return rawSessionIdOf(fullSessionId);
}
