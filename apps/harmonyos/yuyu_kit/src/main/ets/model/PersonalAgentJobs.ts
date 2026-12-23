// Where a job given to a Bot stands, and where its result is (#408).

import { botChatForSessionId, defaultBotChat } from './BotModels';
import type { BotHandoffEntry, BotRequest, BotRequestStatus, BotView } from './BotModels';
import type { BotGrantLevel, BotHandoffDispatchRef, BotHandoffView, BotHandoffViewStatus, BotReceiptJob } from './BotModelsV2';
import { isBotRequestCutOff, resolveBotWorkExecutionLevel } from './BotWorkApproval';
import type { ThreadEntry } from './DomainModels';
import type { HostMessage } from '../yuyu/HostMessage';
import { resolveEffectiveDeliverables } from './PersonalAgentModels';
import type {
  BotDeliverable,
  BotReassignParams,
  BotReassignRef,
  BotReassignResult,
  BotReassignTarget,
  FromHandoff,
} from './PersonalAgentModels';

export type BotJobEnding = 'completed' | 'failed' | 'expired' | 'cancelled';

/**
 * Reads the English sentence a computer writes for a job that ended without words of its own. It
 * says only how the job ended, which the app tells in the user's language.
 */
export function botJobEnding(summary: string | undefined): BotJobEnding | undefined {
  const text = (summary ?? '').trim();
  // What a part of a job is closed with when that job was cancelled.
  if (text === 'Parent task was cancelled.') return 'cancelled';
  // More quotation marks could be a Bot's own words, such as `Completed "A" and "B".`
  if (/^Completed "[^"]*"\.$/.test(text)) return 'completed';
  const ended = /^Task "[\s\S]*"(?: (failed|expired)\.| was (cancelled)\.)$/.exec(text);
  if (ended === null) return undefined;
  if (ended[2] !== undefined) return 'cancelled';
  return ended[1] === 'expired' ? 'expired' : 'failed';
}

/** How a job is going, as the app words it. `unknown` is a state this version has no word for. */
export type BotJobStatus =
  'queued' | 'running' | 'waiting_host' | 'waiting_user' | 'delivered' | 'failed' | 'expired' | 'cancelled' | 'unknown';

const JOB_STATUSES: BotJobStatus[] =
  ['queued', 'running', 'waiting_host', 'waiting_user', 'delivered', 'failed', 'expired', 'cancelled'];

export function botJobStatus(status: BotRequestStatus): BotJobStatus {
  if (status === 'received') return 'running';
  if (status === 'approval_timeout') return 'waiting_user';
  return JOB_STATUSES.find((known: BotJobStatus): boolean => known === status) ?? 'unknown';
}

/** Whether a job is over without a result. */
export function botJobFellThrough(status: BotJobStatus): boolean {
  return status === 'failed' || status === 'expired' || status === 'cancelled';
}

export interface HandoffJobState {
  status: BotJobStatus;
  /** The request that says so. */
  request?: BotRequest;
}

/** Which of a job's open requests says where it stands: the one that needs the most first. */
function openUrgency(status: BotJobStatus): number {
  switch (status) {
    case 'waiting_user': return 3;
    case 'waiting_host': return 2;
    case 'queued': return 1;
    default: return 0;
  }
}

function newestRequest(requests: BotRequest[]): BotRequest | undefined {
  let newest: BotRequest | undefined;
  for (let i = 0; i < requests.length; i++) {
    const at = requests[i].endedAt ?? requests[i].updatedAt;
    if (newest === undefined || at > (newest.endedAt ?? newest.updatedAt)) newest = requests[i];
  }
  return newest;
}

/**
 * Where a handed-off job stands. The hand-off itself only knows running, completed and failed;
 * queued, waiting for the user or a computer, expired and cancelled come from the request the
 * computer made for it, which names the hand-off in its source.
 */
export function handoffJobState(
  handoffId: string,
  status: BotHandoffViewStatus,
  summary: string | undefined,
  dispatches: ReadonlyArray<BotHandoffDispatchRef> | undefined,
  requests: ReadonlyArray<BotRequest>,
): HandoffJobState {
  const linked = requests.filter((request: BotRequest): boolean => {
    if (request.reassignedTo !== undefined || request.supersededBy !== undefined) return false;
    if (handoffId.length > 0 && request.source.handoffId === handoffId) return true;
    return dispatches?.some((item: BotHandoffDispatchRef): boolean => item.requestId === request.id) === true;
  });
  const newest = newestRequest(linked);

  if (status === 'completed') {
    const delivered = linked.filter((request: BotRequest): boolean => request.status === 'delivered');
    return { status: 'delivered', request: newestRequest(delivered) ?? newest };
  }
  if (status === 'failed') {
    const broken = linked.filter((request: BotRequest): boolean =>
      request.status === 'failed' || request.status === 'expired');
    const last = newestRequest(broken) ?? newest;
    const ending = botJobEnding(summary);
    if (ending === 'expired' || ending === 'cancelled') return { status: ending, request: last };
    const ended: BotJobStatus = last !== undefined ? botJobStatus(last.status) : 'unknown';
    return { status: botJobFellThrough(ended) ? ended : 'failed', request: last };
  }

  // Work that ended does not end the job: its Bot may still be writing it up or have more to do.
  let open: BotRequest | undefined;
  let openStatus: BotJobStatus = 'running';
  for (let i = 0; i < linked.length; i++) {
    const at = botJobStatus(linked[i].status);
    if (at === 'delivered' || botJobFellThrough(at)) continue;
    const more = openUrgency(at) - openUrgency(openStatus);
    if (open === undefined || more > 0 || (more === 0 && linked[i].updatedAt > open.updatedAt)) {
      open = linked[i];
      openStatus = at;
    }
  }
  return { status: openStatus === 'unknown' ? 'running' : openStatus, request: open ?? newest };
}

/** What is known where a job is shown. */
export interface BotJobContext {
  hostId: string;
  bots: ReadonlyArray<BotView>;
  requests: ReadonlyArray<BotRequest>;
  /** The Bot the chat is with, or empty. */
  chatBotId: string;
  personalBotId: string;
  /** The chat's session on its computer. */
  sessionId: string;
}

/** Why a job did not finish, as it was said, and the message a computer names for that. */
export interface BotJobFailure {
  text: string;
  message?: HostMessage;
}

/** One job on a receipt or behind a result: who has it, where it runs and how it is going. */
export interface BotJob {
  hostId: string;
  /** The Bot that gave the job away, or runs it itself; empty when it is not known. */
  originBotId: string;
  /** The Bot that has the job. */
  botId: string;
  botName: string;
  handedOff: boolean;
  requestId: string;
  handoffId: string;
  title: string;
  status: BotJobStatus;
  /** A restart took what the job asked, so it is resumed instead of answered. */
  cutOff: boolean;
  /** The assistant's own work was cancelled after it had begun. One that was handed off is only cancelled. */
  stopped: boolean;
  /** The user retried it, so another run has the job. */
  superseded: boolean;
  reassignedTo?: BotReassignRef;
  /** The user gave it to this Bot. */
  byUser: boolean;
  routingReason: string;
  /** The computer it runs on; empty for the Bot's own. */
  targetHostId: string;
  targetHostName: string;
  projectName: string;
  projectPath: string;
  workspace: boolean;
  level?: BotGrantLevel;
  sessionId: string;
  /** The computer `sessionId` is on; empty for the Bot's own. */
  sessionHostId: string;
  /** What it waits for the user for, in the agent's words. */
  waitingTitle: string;
  waitingTitleMessage?: HostMessage;
  /** The Bot whose work it is that waits, and its chat to answer in; empty when that is this chat. */
  requestBotId: string;
  answerChatId: string;
  /** The surest first. */
  failures: BotJobFailure[];
  /** What the Bot said, when it had words of its own. */
  summary: string;
  deliverables: BotDeliverable[];
  /** The computer lost the job's instructions, so a reassignment has to bring new ones. */
  needsPrompt: boolean;
}

function texts(values: (string | undefined)[]): string[] {
  const found: string[] = [];
  for (let i = 0; i < values.length; i++) {
    const text = (values[i] ?? '').trim();
    if (text.length > 0 && !found.includes(text)) found.push(text);
  }
  return found;
}

function firstText(values: (string | undefined)[]): string {
  return texts(values)[0] ?? '';
}

/** What the request says, then what was `said` where the job was handed out. */
function failuresOf(status: BotJobStatus, request: BotRequest | undefined, said: string): BotJobFailure[] {
  if (!botJobFellThrough(status)) return [];
  const error = firstText([request?.error]);
  return texts([error, said]).map((text: string): BotJobFailure =>
    ({ text, message: text === error ? request?.errorMessage : undefined }));
}

function botIn(context: BotJobContext, botId: string): BotView | undefined {
  return context.bots.find((bot: BotView): boolean => bot.hostId === context.hostId && bot.id === botId);
}

export interface BotAnswerChat {
  sessionId: string;
  chatId: string;
}

/** The chat a Bot's work asks the user in; undefined when the Bot has none yet. */
export function botAnswerChat(bot: BotView, request: BotRequest): BotAnswerChat | undefined {
  const asked = botChatForSessionId(bot, request.source.sessionId);
  const source = asked !== undefined && !asked.archived ? asked : undefined;
  const usual = defaultBotChat(bot);
  const sessionId = firstText([request.escalatedSessionId, source?.sessionId, bot.mainSessionId, usual?.sessionId]);
  if (sessionId.length === 0) return undefined;
  const chat = botChatForSessionId(bot, sessionId) ?? source ?? usual;
  return { sessionId, chatId: chat?.id ?? 'main' };
}

/** Empty when the chat shown is the one: the question is at its foot already. */
function answerChatIdOf(status: BotJobStatus, request: BotRequest | undefined, context: BotJobContext): string {
  if (status !== 'waiting_user' || request === undefined || isBotRequestCutOff(request)) return '';
  const bot = botIn(context, request.botId);
  const chat = bot !== undefined ? botAnswerChat(bot, request) : undefined;
  return chat === undefined || chat.sessionId === context.sessionId ? '' : chat.chatId;
}

/** The computer's own words for a job the user reassigned, or no words for it at all. */
function givenByUser(reason: string, from: BotReassignRef | undefined): boolean {
  return reason === 'Reassigned by user.' || (reason.length === 0 && from !== undefined);
}

/**
 * The live hand-off behind a receipt. It is matched by its own id alone: a reassigned or recurring
 * job has others with the same Bot and title.
 */
function liveHandoff(entry: BotHandoffEntry, context: BotJobContext): BotHandoffView | undefined {
  const id = entry.handoffId ?? '';
  for (let i = 0; i < context.bots.length; i++) {
    if (context.bots[i].hostId !== context.hostId) continue;
    const found = context.bots[i].handoffs?.find((view: BotHandoffView): boolean =>
      id.length > 0 ? view.id === id : view.entryId === entry.id);
    if (found !== undefined) return found;
  }
  return undefined;
}

function describeHandoff(
  entry: BotHandoffEntry,
  status: BotHandoffViewStatus,
  summary: string | undefined,
  deliverables: BotDeliverable[] | undefined,
  context: BotJobContext,
): BotJob {
  const live = liveHandoff(entry, context);
  const said = firstText([summary]);
  const handoffId = firstText([entry.handoffId, live?.id]);
  const requests = context.requests.filter((request: BotRequest): boolean => request.hostId === context.hostId);
  // The Bot list and the chat arrive apart; the one that says it ended is the newer.
  const state = handoffJobState(
    handoffId, live === undefined || live.status === 'running' ? status : live.status, said, entry.dispatches, requests);
  const request = state.request;
  const dispatch = entry.dispatches !== undefined && entry.dispatches.length > 0 ? entry.dispatches[0] : undefined;
  // The Bot that has a job never gave it to itself.
  const origin = [live?.fromBotId, context.chatBotId, context.personalBotId]
    .filter((id: string | undefined): boolean => id !== entry.botId);
  const reason = firstText([live?.routingReason, entry.routingReason]);
  const byUser = givenByUser(reason, live?.reassignedFrom ?? entry.reassignedFrom);
  const workSession = firstText([request?.sessionId]);
  const targetHostId = request !== undefined
    ? request.targetHostId : (live?.targetHostId ?? entry.targetHostId ?? dispatch?.targetHostId);
  return {
    hostId: context.hostId,
    originBotId: firstText(origin),
    botId: entry.botId,
    botName: firstText([entry.botName, botIn(context, entry.botId)?.name]),
    handedOff: true,
    requestId: firstText([request?.id, dispatch?.requestId]),
    handoffId,
    title: firstText([entry.title, entry.prompt]),
    status: state.status,
    cutOff: state.status === 'waiting_user' && isBotRequestCutOff(request),
    stopped: false,
    superseded: request?.supersededBy !== undefined,
    reassignedTo: live?.reassignedTo ?? entry.reassignedTo,
    byUser,
    routingReason: byUser ? '' : reason,
    targetHostId: targetHostId ?? '',
    targetHostName: firstText(
      [request?.targetHostName, live?.targetHostName, entry.targetHostName, dispatch?.targetHostName]),
    projectName: firstText([request?.projectName, live?.projectName, entry.projectName, dispatch?.projectName]),
    projectPath: firstText([request?.projectPath, live?.projectPath, entry.projectPath, dispatch?.projectPath]),
    workspace: request?.workspace ?? live?.workspace ?? entry.workspace ?? false,
    level: request !== undefined ? resolveBotWorkExecutionLevel(request.agentId, request) : undefined,
    sessionId: firstText([workSession, entry.botSessionId]),
    sessionHostId: workSession.length > 0 ? (request?.targetHostId ?? '') : '',
    waitingTitle: firstText([request?.waitingTitle]),
    waitingTitleMessage: request?.waitingTitleMessage,
    requestBotId: request?.botId ?? '',
    answerChatId: answerChatIdOf(state.status, request, context),
    failures: failuresOf(state.status, request, said),
    summary: state.status === 'delivered' && botJobEnding(said) === undefined ? said : '',
    deliverables: resolveEffectiveDeliverables(live?.deliverables, deliverables),
    needsPrompt: live?.originalPromptUnavailable === true && firstText([request?.prompt]).length === 0,
  };
}

/** A job handed to another Bot. */
export function botJobOfHandoff(entry: BotHandoffEntry, context: BotJobContext): BotJob {
  return describeHandoff(
    entry, entry.status === 'sent' ? 'running' : entry.status, entry.summary, entry.deliverables, context);
}

/** The job a result belongs to. Its receipt may be further up than the chat is loaded. */
export function botJobOfResult(
  result: FromHandoff,
  entries: ReadonlyArray<ThreadEntry>,
  context: BotJobContext,
): BotJob {
  let receipt: BotHandoffEntry | undefined;
  for (let i = entries.length - 1; i >= 0 && receipt === undefined; i--) {
    if (entries[i].botHandoff?.handoffId === result.id) receipt = entries[i].botHandoff;
  }
  const entry: BotHandoffEntry = receipt ?? {
    id: result.id,
    handoffId: result.id,
    botId: result.botId,
    botName: result.name,
    botHandle: '',
    prompt: '',
    title: result.title,
    status: result.failed ? 'failed' : 'completed',
  };
  // The receipt is kept up to date, the message with the result is not.
  return describeHandoff(
    entry, result.failed ? 'failed' : 'completed', result.result, entry.deliverables ?? result.deliverables, context);
}

/** Work a Bot runs itself. */
export function botJobOfReceipt(job: BotReceiptJob, originBotId: string, context: BotJobContext): BotJob {
  const request = context.requests.find((item: BotRequest): boolean =>
    item.hostId === context.hostId && item.id === job.requestId);
  const status = botJobStatus(request?.status ?? job.status);
  const reason = firstText([request?.routingReason, job.routingReason]);
  const byUser = givenByUser(reason, request?.reassignedFrom ?? job.reassignedFrom);
  const targetHostId = (request !== undefined ? request.targetHostId : job.targetHostId) ?? '';
  return {
    hostId: context.hostId,
    originBotId,
    botId: originBotId,
    botName: botIn(context, originBotId)?.name ?? '',
    handedOff: false,
    requestId: job.requestId,
    handoffId: '',
    title: firstText([job.title, request?.title, job.projectName]),
    status,
    cutOff: isBotRequestCutOff(request),
    stopped: status === 'cancelled' && request?.startedAt !== undefined,
    superseded: request?.supersededBy !== undefined,
    reassignedTo: request?.reassignedTo ?? job.reassignedTo,
    byUser,
    routingReason: byUser ? '' : reason,
    targetHostId,
    targetHostName: firstText([request?.targetHostName, job.targetHostName]),
    projectName: firstText([request?.projectName, job.projectName]),
    projectPath: firstText([request?.projectPath, job.projectPath]),
    workspace: request?.workspace ?? job.workspace ?? false,
    level: request !== undefined ? resolveBotWorkExecutionLevel(request.agentId, request) : job.level,
    sessionId: firstText([request?.sessionId, job.sessionId]),
    sessionHostId: targetHostId,
    waitingTitle: firstText([request?.waitingTitle]),
    waitingTitleMessage: request?.waitingTitleMessage,
    requestBotId: request?.botId ?? originBotId,
    answerChatId: answerChatIdOf(status, request, context),
    failures: failuresOf(status, request, ''),
    summary: '',
    deliverables: resolveEffectiveDeliverables(request?.deliverables, job.deliverables),
    needsPrompt: false,
  };
}

/** Whether the job can be run again as it was. A handed-off one goes to someone else instead. */
export function canRetryBotJob(job: BotJob): boolean {
  return !job.handedOff && job.requestId.length > 0 && !job.superseded &&
    (job.status === 'failed' || job.status === 'expired');
}

export function canReassignBotJob(job: BotJob): boolean {
  if (job.reassignedTo !== undefined || job.superseded || job.status === 'cancelled') return false;
  return job.handoffId.length > 0 || job.requestId.length > 0;
}

function linkedHandoffId(requestId: string, handoffId: string, requests: ReadonlyArray<BotRequest>): string {
  if (handoffId.length > 0 || requestId.length === 0) return handoffId;
  return requests.find((request: BotRequest): boolean => request.id === requestId)?.source.handoffId ?? '';
}

/**
 * The entry with a finished job's result, the newest first. A notification names the request,
 * while the result of a handed-off job only names its hand-off, so `requests` leads from one to
 * the other.
 */
export function botJobResultEntryId(
  requestId: string,
  handoffId: string,
  requests: ReadonlyArray<BotRequest>,
  entries: ReadonlyArray<ThreadEntry>,
): string | undefined {
  const handedOff = linkedHandoffId(requestId, handoffId, requests);
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (handedOff.length > 0 && entry.fromHandoff?.id === handedOff) return entry.id;
    if (requestId.length > 0 && entry.botDelivery?.requestId === requestId) return entry.id;
  }
  return undefined;
}

/** The entry with a job's result, or its receipt until the result has arrived. */
export function botJobEntryId(
  requestId: string,
  handoffId: string,
  requests: ReadonlyArray<BotRequest>,
  entries: ReadonlyArray<ThreadEntry>,
): string | undefined {
  const result = botJobResultEntryId(requestId, handoffId, requests, entries);
  if (result !== undefined) return result;
  const handedOff = linkedHandoffId(requestId, handoffId, requests);
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (handedOff.length > 0 && entry.botHandoff?.handoffId === handedOff) return entry.id;
    if (requestId.length === 0) continue;
    if (entry.botDispatch?.requestId === requestId) return entry.id;
    if (entry.botReceipt?.jobs.some((job: BotReceiptJob): boolean => job.requestId === requestId) === true) {
      return entry.id;
    }
  }
  return undefined;
}

export type ReassignOutcome = 'succeeded' | 'needs_prompt' | 'failed';

/**
 * What a reassignment came to. The computer sets `originalPromptUnavailable` on one it carried out
 * from what it still had, too, where asking again would only be refused as already reassigned. An
 * answer that names no job is no success.
 */
export function classifyReassignResult(result: BotReassignResult): ReassignOutcome {
  if (result.request !== undefined || result.handoff !== undefined) return 'succeeded';
  return result.originalPromptUnavailable === true ? 'needs_prompt' : 'failed';
}

/** What gives a reassigned job back to `previous`; undefined when the answer names no job. */
export function undoReassignParams(
  result: BotReassignResult,
  previous: BotReassignTarget,
): BotReassignParams | undefined {
  // Giving it back must not teach the assistant the opposite rule.
  if (result.request !== undefined) {
    return { requestId: result.request.id, target: previous, rememberRule: false };
  }
  return result.handoff !== undefined
    ? { handoffId: result.handoff.id, target: previous, rememberRule: false }
    : undefined;
}
