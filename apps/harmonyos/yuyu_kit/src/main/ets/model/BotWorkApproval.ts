// Pure ArkTS-strict routing and execution-level helpers for direct in-place approvals in
// `bot_work` sessions (Kettu#4795, #4023), with transparent `restricted` fallback for older hosts.

import type { SessionConfig, ThreadEntry } from './DomainModels';
import type { BotRequest } from './BotModels';
import { isBotRequestTerminal } from './BotModels';
import { botPermissionHarness, botWorkRequestWaits, isBotFullAccessMode } from './BotModelsV2';
import type { BotGrantLevel, BotWorkRequestEntry } from './BotModelsV2';
import type { OpenRequestKind } from './OpenRequests';

/**
 * Returns true when an open request travels over `permissions.respond` (Permission, Questions,
 * Plan approval, MCP elicitation) — supported directly inside `bot_work` on modern hosts (#4795)
 * and rejected with `restricted` on older hosts.
 */
export function isBotWorkHostRestrictedRequest(kind: OpenRequestKind): boolean {
  return kind === 'permission' || kind === 'questions' || kind === 'plan' || kind === 'mcp_ask';
}

/** True when a Bot work request is actively awaiting user approval (including escalated timeout). */
export function isBotRequestAwaitingApproval(request: BotRequest): boolean {
  if (request.archivedAt !== undefined) return false;
  if (request.status === 'waiting_user') return true;
  return request.status === 'approval_timeout' &&
    request.escalatedEntryId !== undefined &&
    request.escalatedEntryId.trim().length > 0;
}

function isBlank(text: string | undefined): boolean {
  return text === undefined || text.trim().length === 0;
}

/**
 * Work a restart of the computer interrupted: it waits for the user, but nothing asks them anything.
 * `bots.retryPending` carries it on. The same rule as the desktop's `isInterruptedWaitingRequest`.
 */
export function isBotRequestInterrupted(request: BotRequest | undefined): boolean {
  return request !== undefined && request.status === 'waiting_user' &&
    isBlank(request.escalatedEntryId) && isBlank(request.waitingTitle) &&
    request.waitingUserSince === undefined && request.askedAt === undefined;
}

/**
 * Work that waits for the user with nothing left to answer, since a restart took its card. The same
 * rule as the desktop's `isCutOffRequest`, for the cards of a job in a chat.
 */
export function isBotRequestCutOff(request: BotRequest | undefined): boolean {
  return isBotRequestInterrupted(request) ||
    (request !== undefined && request.status === 'approval_timeout' && isBlank(request.escalatedEntryId));
}

/**
 * The caller scopes requests to a home computer and Bot. Work session ids are local to the
 * target computer. Never substitute another job for an explicit id, or break ties by recency.
 * The execution-level display can also ask about running work, outside the approval flow.
 */
export function findBotWorkRequest(
  requests: BotRequest[],
  workSessionId: string,
  explicitRequestId?: string,
  workHostId?: string,
): BotRequest | undefined {
  if (isBlank(workSessionId)) return undefined;
  let match: BotRequest | undefined = undefined;
  for (const req of requests) {
    if (!isBlank(explicitRequestId) && req.id !== explicitRequestId) continue;
    if (isBlank(req.id) || req.sessionId !== workSessionId || req.archivedAt !== undefined ||
      req.supersededBy !== undefined || isBotRequestTerminal(req.status)) continue;
    if (workHostId !== undefined && (req.targetHostId ?? req.hostId) !== workHostId) continue;
    if (match !== undefined) return undefined;
    match = req;
  }
  return match;
}

export type BotWorkApprovalRouteKind = 'direct' | 'fallback_banner';

export interface BotWorkApprovalRoute {
  kind: BotWorkApprovalRouteKind;
  targetHostId: string;
  targetSessionId: string;
  fallbackHostId?: string;
  fallbackSessionId?: string;
  /** Also distinguishes jobs that use the same escalation chat. */
  workKey?: string;
  escalatedEntryId?: string;
  /** An answer started before bots.list may only go to the original work session. */
  localOnly?: boolean;
}

// The Bot adds its reason to the chat's display text and assigns a new request id. Compare
// the actual step, including form fields, choices and their meanings, before using that id.
function workStepKey(entry: ThreadEntry, chatReason?: string): string {
  const q = entry.question;
  if (q !== undefined && !q.submitted) {
    return JSON.stringify([entry.kind, q.title, q.header, q.prompt, q.multiSelect, q.allowsText, q.secret, q.choices, q.prompts]);
  }
  const p = entry.permission;
  if (!p || p.resolvedOptionId !== undefined || p.rawInputDigest !== undefined) return '';
  return JSON.stringify([entry.kind, p.actionKind, p.toolKind, p.title, p.titleMessage,
    chatReason && p.summary === chatReason ? '' : p.summary,
    chatReason && p.description === chatReason ? undefined : p.description,
    p.questionText, p.command, p.commandInput, p.commandPreview, p.rawInput, p.filePath, p.locationPaths,
    p.mcpTool, p.displayMcpTool, p.risk, p.risky, p.reason, p.texts, p.hasOtherContent, p.diff, p.diffs,
    p.plan, p.planVersion, p.elicitation, p.askedElicitation, p.options]);
}

export function botWorkChatRequestId(workSession: string, source: ThreadEntry, entryId: string,
  card: BotWorkRequestEntry): string | undefined {
  const step = card.step;
  const permission = card.permission;
  if (!step || !permission || !botWorkRequestWaits(card) || !permission.requestId ||
    card.id !== entryId || step.id !== entryId || !card.workHostId ||
    card.workHostId + '/' + card.workSessionId !== workSession ||
    (step.permission?.requestId ?? step.question?.requestId) !== permission.requestId) return undefined;
  const key = workStepKey(source);
  return key && key === workStepKey(step, card.reason) ? permission.requestId : undefined;
}

export interface BotWorkApprovalRecipients {
  primary: string;
  fallback?: string;
}

/** A banner points to another chat, but does not itself redirect the answer. */
export function botWorkApprovalRecipients(sessionId: string, route?: BotWorkApprovalRoute): BotWorkApprovalRecipients {
  const primary = route?.kind === 'direct' ? `${route.targetHostId}/${route.targetSessionId}` : sessionId;
  const fallback = route?.fallbackHostId !== undefined && route.fallbackSessionId
    ? `${route.fallbackHostId}/${route.fallbackSessionId}` : undefined;
  return { primary, fallback };
}

export interface BotWorkApprovalRouteInput {
  isBotWorkSession: boolean;
  requestKind: OpenRequestKind;
  workHostId: string;
  workSessionId: string;
  workRequest?: BotRequest;
  botHomeHostId?: string;
  botHomeHostOnline: boolean;
  botHomeHostPaired?: boolean;
  botMainSessionId?: string;
  directRestrictedByHost?: boolean;
}

/** True when a direct `bot_work` approval failure came from an older host refusing with `restricted`. */
export function shouldFallbackFromBotWorkDirectError(errorCode: string | undefined): boolean {
  return errorCode === 'restricted';
}

/**
 * Resolves how an approval request inside a `bot_work` session should be routed:
 * 1. Cross-host escalation with online home host routes straight to the escalated session on the home host.
 * 2. If the host already refused direct approval (`restricted`), show the one-tap fallback banner.
 * 3. Otherwise submit directly to `workSessionId` with an optional transparent fallback to the Bot's
 *    main/escalated session for older hosts.
 */
export function resolveBotWorkApprovalRoute(input: BotWorkApprovalRouteInput): BotWorkApprovalRoute {
  if (!input.isBotWorkSession || !isBotWorkHostRestrictedRequest(input.requestKind)) {
    const direct: BotWorkApprovalRoute = {
      kind: 'direct',
      targetHostId: input.workHostId,
      targetSessionId: input.workSessionId,
    };
    return direct;
  }

  const homeRaw = (input.botHomeHostId ?? '').trim();
  const resolvedHomeHostId = homeRaw.length > 0 ? homeRaw : input.workHostId;
  const job = input.workRequest;
  // No usable job means no escalation and no retry against an arbitrary main chat. When
  // the home is unpaired only the local work session itself can still be addressed.
  if (job === undefined || job.hostId !== resolvedHomeHostId ||
    (job.targetHostId ?? job.hostId) !== input.workHostId || job.sessionId !== input.workSessionId ||
    isBlank(job.id) || job.supersededBy !== undefined || !isBotRequestAwaitingApproval(job)) {
    if (job !== undefined || input.botHomeHostPaired === true || input.botHomeHostOnline ||
      input.directRestrictedByHost === true) {
      return { kind: 'fallback_banner', targetHostId: resolvedHomeHostId, targetSessionId: '' };
    }
    return { kind: 'direct', targetHostId: input.workHostId, targetSessionId: input.workSessionId,
      fallbackHostId: undefined, fallbackSessionId: undefined };
  }
  const workKey = JSON.stringify([job.hostId, job.botId, job.id, job.escalatedEntryId ?? '']);
  const escalatedSessionId = (job.escalatedSessionId ?? '').trim();
  const mainSessionId = (input.botMainSessionId ?? '').trim();
  const resolvedMainSid = escalatedSessionId.length > 0 ? escalatedSessionId : mainSessionId;
  const isCrossHostEscalation = escalatedSessionId.length > 0 &&
    resolvedHomeHostId !== input.workHostId &&
    input.botHomeHostOnline;

  if (isCrossHostEscalation) {
    const cross: BotWorkApprovalRoute = {
      kind: 'direct',
      targetHostId: resolvedHomeHostId,
      targetSessionId: escalatedSessionId,
      workKey,
      escalatedEntryId: job.escalatedEntryId,
    };
    return cross;
  }

  if (input.directRestrictedByHost === true) {
    const banner: BotWorkApprovalRoute = {
      kind: 'fallback_banner',
      targetHostId: resolvedHomeHostId,
      targetSessionId: resolvedMainSid,
    };
    return banner;
  }

  const hasUsableFallback = resolvedMainSid.length > 0 &&
    (resolvedHomeHostId === input.workHostId || input.botHomeHostOnline);

  const directWithFallback: BotWorkApprovalRoute = {
    kind: 'direct',
    targetHostId: input.workHostId,
    targetSessionId: input.workSessionId,
    workKey,
    escalatedEntryId: job.escalatedEntryId,
    fallbackHostId: hasUsableFallback ? resolvedHomeHostId : undefined,
    fallbackSessionId: hasUsableFallback ? resolvedMainSid : undefined,
  };
  return directWithFallback;
}

/**
 * Resolves the actual execution permission level of a `bot_work` session, decoupled from its
 * watch-only user interaction bar (matching Desktop #4023 / #4843).
 */
export function resolveBotWorkExecutionLevel(
  agentId: string,
  request: BotRequest | undefined,
  config?: SessionConfig[],
): BotGrantLevel | undefined {
  if (request?.level !== undefined) {
    return request.level;
  }
  if (request !== undefined) {
    switch (request.scope.level) {
      case 'read': return 'read';
      case 'edit': return 'write';
      case 'commands': return 'commands';
    }
  }
  if (config === undefined) return undefined;
  let modeVal = '';
  for (let i = 0; i < config.length; i++) {
    const item = config[i];
    if (item.category === 'mode' && typeof item.value === 'string') {
      modeVal = item.value.trim();
      break;
    }
  }
  if (modeVal.length === 0) return undefined;
  const lower = modeVal.toLowerCase();
  if (lower === 'plan' || lower === 'read-only' || lower === 'read') return 'read';
  if (isBotFullAccessMode(modeVal, agentId)) return 'full';
  const harness = botPermissionHarness(agentId);
  if (harness === 'claude-code') {
    if (modeVal === 'auto') return 'commands';
    if (modeVal === 'acceptEdits') return 'write';
    return undefined;
  }
  if (harness === 'codex') {
    if (modeVal === 'agent') return 'commands';
    if (modeVal === 'workspace-write') return 'write';
    return undefined;
  }
  if (harness === 'deepseek') {
    if (modeVal === 'workspace-write') return 'write';
    return undefined;
  }
  if (harness === 'antigravity') {
    if (modeVal === 'auto') return 'commands';
    if (modeVal === 'accept-edits') return 'write';
    return undefined;
  }
  return undefined;
}
