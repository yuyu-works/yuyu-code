// Pure ArkTS-strict routing and execution-level helpers for direct in-place approvals in
// `bot_work` sessions (Kettu#4795, #4023), with transparent `restricted` fallback for older hosts.

import type { SessionConfig } from './DomainModels';
import type { BotRequest } from './BotModels';
import { isBotRequestTerminal } from './BotModels';
import { botPermissionHarness, isBotFullAccessMode } from './BotModelsV2';
import type { BotGrantLevel } from './BotModelsV2';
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
 * Finds the best matching BotRequest for a `bot_work` session, preferring unarchived,
 * non-superseded requests that are currently awaiting approval or active.
 */
export function findBotWorkRequest(
  requests: BotRequest[],
  workSessionId: string,
  explicitRequestId?: string,
): BotRequest | undefined {
  if (explicitRequestId !== undefined && explicitRequestId.trim().length > 0) {
    for (let i = 0; i < requests.length; i++) {
      if (requests[i].id === explicitRequestId) return requests[i];
    }
  }
  let best: BotRequest | undefined = undefined;
  let bestRank = -1;
  for (let i = 0; i < requests.length; i++) {
    const req = requests[i];
    if (req.sessionId !== workSessionId) continue;
    let rank = 0;
    if (req.archivedAt === undefined && req.supersededBy === undefined && isBotRequestAwaitingApproval(req)) {
      rank = 4;
    } else if (req.archivedAt === undefined && req.supersededBy === undefined && !isBotRequestTerminal(req.status)) {
      rank = 3;
    } else if (req.archivedAt === undefined && req.supersededBy === undefined) {
      rank = 2;
    } else if (req.archivedAt === undefined) {
      rank = 1;
    }
    if (rank > bestRank || (rank === bestRank && best !== undefined && req.updatedAt >= best.updatedAt)) {
      best = req;
      bestRank = rank;
    }
  }
  return best;
}

export type BotWorkApprovalRouteKind = 'direct' | 'fallback_banner';

export interface BotWorkApprovalRoute {
  kind: BotWorkApprovalRouteKind;
  targetHostId: string;
  targetSessionId: string;
  fallbackHostId?: string;
  fallbackSessionId?: string;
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

  const escalatedSessionId = (input.workRequest?.escalatedSessionId ?? '').trim();
  const mainSessionId = (input.botMainSessionId ?? '').trim();
  const resolvedMainSid = escalatedSessionId.length > 0 ? escalatedSessionId : mainSessionId;
  const homeRaw = (input.botHomeHostId ?? '').trim();
  const resolvedHomeHostId = homeRaw.length > 0 ? homeRaw : input.workHostId;
  const isCrossHostEscalation = escalatedSessionId.length > 0 &&
    resolvedHomeHostId !== input.workHostId &&
    input.botHomeHostOnline;

  if (isCrossHostEscalation) {
    const cross: BotWorkApprovalRoute = {
      kind: 'direct',
      targetHostId: resolvedHomeHostId,
      targetSessionId: escalatedSessionId,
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
  if (isBotFullAccessMode(modeVal)) return 'full';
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
