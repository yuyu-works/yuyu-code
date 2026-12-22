// Pure ArkTS-strict domain models and helpers for Personal Agent (#408).
// Mirrors src/shared/bots.ts (PR #600) and the personal-agent-v1 contract.
// Pure ArkTS-strict TypeScript (no any/unknown, no object spread, no dynamic indexing).

import type { BotHandoffEntry, BotRequest, BotView } from './BotModels';
import type { BotHandoffView } from './BotModelsV2';
import type { ArtifactSummary } from './DomainModels';
import type { ExternalDeepLink, NotificationDeepLinkParams } from './ExternalNavigationPlan';

/** Capability flag advertised in welcome.features when the host supports Personal Agent v1. */
export const PERSONAL_AGENT_V1_FEATURE: string = 'personal-agent-v1';

/** Canonical Bot ID pattern (`bot-` followed by 6 to 24 lowercase alphanumeric chars). */
export const BOT_ID_RE: RegExp = /^bot-[a-z0-9]{6,24}$/;

export const BOT_ROUTING_MAX_SPECIALTIES: number = 8;
export const BOT_ROUTING_SPECIALTY_CHARS: number = 40;
export const BOT_ROUTING_MAX_EXAMPLES: number = 5;
export const BOT_ROUTING_EXAMPLE_CHARS: number = 160;
export const BOT_ROUTING_PATH_CHARS: number = 4096;
export const BOT_ROUTING_REASON_CHARS: number = 200;
export const BOT_REASSIGN_RULE_NOTE_CHARS: number = 200;
export const BOT_REASSIGN_PROMPT_CHARS: number = 12000;
/** Maximum deliverables retained per Bot work request or handoff (#607). */
export const BOT_MAX_DELIVERABLES: number = 32;

export type BotRoutingMode = 'auto' | 'confirm';

export function isBotId(value: string | null | undefined): boolean {
  return value !== null && value !== undefined && BOT_ID_RE.test(value);
}

export function isBotRoutingMode(value: string | null | undefined): value is BotRoutingMode {
  return value === 'auto' || value === 'confirm';
}

export interface BotRoutingTarget {
  hostId: string | null;
  projectPath: string;
}

export interface BotRoutingProfile {
  acceptAutoRoute: boolean;
  specialties: string[];
  examples: string[];
  defaultTarget: BotRoutingTarget | null;
}

export function standardBotRoutingProfile(): BotRoutingProfile {
  return {
    acceptAutoRoute: true,
    specialties: [],
    examples: [],
    defaultTarget: null,
  };
}

export function isDefaultBotRoutingProfile(profile: BotRoutingProfile): boolean {
  return profile.acceptAutoRoute &&
    profile.specialties.length === 0 &&
    profile.examples.length === 0 &&
    profile.defaultTarget === null;
}

/**
 * Effective auto-route toggle for a Bot: per §4.1, private Bots default to false when `routing`
 * is omitted, while non-private Bots default to true.
 */
export function effectiveAcceptAutoRoute(bot: BotView): boolean {
  if (bot.routing !== undefined) {
    return bot.routing.acceptAutoRoute;
  }
  return bot.collab?.isPrivate !== true;
}

/**
 * Builds the next BotRoutingProfile when saving specialty tags so that a private Bot with
 * `routing: undefined` preserves `acceptAutoRoute: false` instead of flipping it to `true`.
 */
export function buildRoutingProfileForSpecialtiesSave(
  bot: BotView,
  specialties: ReadonlyArray<string>,
): BotRoutingProfile {
  return {
    acceptAutoRoute: effectiveAcceptAutoRoute(bot),
    specialties: specialties.slice(),
    examples: bot.routing !== undefined ? bot.routing.examples.slice() : [],
    defaultTarget: bot.routing !== undefined ? bot.routing.defaultTarget : null,
  };
}

/** Builds the next BotRoutingProfile when explicitly toggling `acceptAutoRoute`. */
export function buildRoutingProfileForAutoRouteToggle(
  bot: BotView,
  enable: boolean,
): BotRoutingProfile {
  return {
    acceptAutoRoute: enable,
    specialties: bot.routing !== undefined ? bot.routing.specialties.slice() : [],
    examples: bot.routing !== undefined ? bot.routing.examples.slice() : [],
    defaultTarget: bot.routing !== undefined ? bot.routing.defaultTarget : null,
  };
}

/** True when a newly created Bot from onboarding should be promoted to Personal Agent. */
export function shouldSetCreatedBotAsPersonal(
  setAsPersonal: boolean | undefined,
  hostSupportsPersonalAgent: boolean,
): boolean {
  return setAsPersonal === true && hostSupportsPersonalAgent;
}

/** True when a host RPC error code indicates a proxied remote source computer is offline (#607). */
export function isHostOfflineErrorCode(code: string | undefined): boolean {
  return code === 'host_offline';
}

export interface BotPersonalState {
  personalBotId: string | null;
  routingMode: BotRoutingMode;
}

export interface BotReassignBotTarget {
  kind: 'bot';
  botId: string;
}

export interface BotReassignSelfTarget {
  kind: 'self';
  hostId?: string | null;
  projectPath?: string | null;
}

export type BotReassignTarget = BotReassignBotTarget | BotReassignSelfTarget;

export interface BotReassignRef {
  kind: 'bot' | 'self';
  botId: string;
  botName?: string;
  requestId?: string;
  handoffId?: string;
  at: number;
}

export interface BotReassignParams {
  requestId?: string;
  handoffId?: string;
  target: BotReassignTarget;
  /** Optional replacement prompt when reassigning an ended handoff after a host restart. */
  prompt?: string;
  rememberRule?: boolean;
  ruleNote?: string;
}

export interface BotReassignResult {
  previousRequestId?: string;
  previousHandoffId?: string;
  request?: BotRequest;
  handoff?: BotHandoffView;
  originalPromptUnavailable?: boolean;
  rememberedMemoryId: string | null;
}

// MARK: - Deliverables & Routing Metadata

export type BotDeliverableArtifactType = 'page' | 'document' | 'sheet' | 'slides' | 'canvas';

export function isBotDeliverableArtifactType(value: string): value is BotDeliverableArtifactType {
  return value === 'page' || value === 'document' || value === 'sheet' ||
    value === 'slides' || value === 'canvas';
}

export interface BotDeliverableArtifact {
  kind: 'artifact';
  artifactId: string;
  version: number;
  title: string;
  artifactType: BotDeliverableArtifactType;
  hostId: string | null;
  projectPath: string;
  bytes?: number;
  summary?: string;
}

export interface BotDeliverableFile {
  kind: 'file';
  name: string;
  relativePath: string;
  bytes: number;
  mimeType?: string | null;
  hostId: string | null;
  botId?: string;
}

export interface BotDeliverableCodeChange {
  kind: 'code_change';
  requestId: string;
}

export type BotDeliverable = BotDeliverableArtifact | BotDeliverableFile | BotDeliverableCodeChange;

export interface BotRoutingMeta {
  reason?: string;
  matchedBy?: string;
  hostName?: string;
  projectName?: string;
  visibleScope?: string;
  suggestedReply?: string;
  replyTo?: string;
  tookMs?: number;
}

// MARK: - Push / Local Completion Notification Fields

export interface PushPrimaryDeliverable {
  kind: 'artifact' | 'file';
  title: string;
  artifactId?: string;
  artifactType?: BotDeliverableArtifactType;
  version?: number;
  relativePath?: string;
  mimeType?: string | null;
  hostId?: string | null;
  projectPath?: string;
}

export interface BotCompletionNotificationInput {
  hostId: string;
  hostName: string;
  sessionId: string;
  sessionTitle: string;
  botId?: string;
  botName?: string;
  requestId?: string;
  summaryText: string;
  isError: boolean;
  deliverableCount?: number;
  primaryDeliverable?: PushPrimaryDeliverable;
  supportsPersonalAgent: boolean;
}

export interface PersonalAgentNotificationSpec {
  title: string;
  body: string;
  meta: string;
  primaryLink: NotificationDeepLinkParams;
  artifactLink?: NotificationDeepLinkParams;
  botChatLink?: NotificationDeepLinkParams;
}

// MARK: - Feature Flag & Bot Ordering Helpers

export function hostHasPersonalAgentFeature(features: ReadonlyArray<string> | undefined): boolean {
  if (features === undefined) return false;
  for (let i = 0; i < features.length; i++) {
    if (features[i] === PERSONAL_AGENT_V1_FEATURE) return true;
  }
  return false;
}

export function isBotPersonalAgent(
  bot: BotView,
  personalBotId: string | null | undefined,
  hostSupportsPersonalAgent: boolean,
): boolean {
  if (!hostSupportsPersonalAgent) return false;
  if (personalBotId === null || personalBotId === undefined || personalBotId.length === 0) return false;
  return bot.id === personalBotId;
}

/**
 * Places each host's designated Personal Agent Bot first in list order while keeping all other
 * Bots in their existing relative order. Hosts without `personal-agent-v1` are untouched.
 */
export function orderBotsWithPersonalFirst(
  bots: ReadonlyArray<BotView>,
  personalBotByHost: Map<string, string | null>,
  supportedHosts: Set<string>,
): BotView[] {
  const personal: BotView[] = [];
  const rest: BotView[] = [];
  for (let i = 0; i < bots.length; i++) {
    const bot = bots[i];
    const pid = personalBotByHost.get(bot.hostId) ?? null;
    if (supportedHosts.has(bot.hostId) && pid !== null && bot.id === pid) {
      personal.push(bot);
    } else {
      rest.push(bot);
    }
  }
  return personal.concat(rest);
}

/** The check the host makes for another Bot's work: a private Bot names the ones it takes it from. */
export function acceptsWorkFrom(bot: BotView, originBotId: string): boolean {
  if (bot.collab?.isPrivate === true) {
    return bot.collab.exceptions !== undefined && bot.collab.exceptions.includes(originBotId);
  }
  return bot.collab?.acceptHandoffs !== false;
}

/** Bots on the same computer that a Bot may hand work to without asking. */
export function routableBots(bots: ReadonlyArray<BotView>, hostId: string, originBotId: string): BotView[] {
  return bots.filter((bot: BotView): boolean =>
    bot.hostId === hostId && bot.id !== originBotId && !bot.paused &&
    acceptsWorkFrom(bot, originBotId) && effectiveAcceptAutoRoute(bot));
}

// MARK: - Reassignment Options

export interface ReassignBotOption {
  kind: 'bot' | 'self';
  botId: string;
  name: string;
  description: string;
  bot?: BotView;
  isCurrent: boolean;
  isPaused: boolean;
  disabledReason?: string;
}

/**
 * Computes candidate destinations for the Reassign bottom sheet:
 * - Other non-private Bots on the same host (or private Bots whose collab.exceptions includes the originating Bot),
 * - Followed by the originating / Personal Agent Bot as `kind: 'self'`.
 */
export function eligibleReassignTargets(
  bots: ReadonlyArray<BotView>,
  hostId: string,
  originBotId: string,
  currentTargetBotId: string | null,
  isSelfAssigned: boolean,
  isZh: boolean,
): ReassignBotOption[] {
  const options: ReassignBotOption[] = [];
  let originBot: BotView | undefined;
  for (let i = 0; i < bots.length; i++) {
    const b = bots[i];
    if (b.hostId !== hostId) continue;
    if (b.id === originBotId) {
      originBot = b;
      continue;
    }
    const isPrivate = b.collab?.isPrivate === true;
    const allowedByException = b.collab?.exceptions !== undefined && b.collab.exceptions.includes(originBotId);
    if (isPrivate && !allowedByException) {
      continue;
    }
    const isCurrent = !isSelfAssigned && currentTargetBotId === b.id;
    const specialties = b.routing?.specialties ?? [];
    let desc = b.description.trim();
    if (desc.length === 0 && specialties.length > 0) {
      desc = specialties.join(isZh ? '、' : ', ');
    }
    let disabledReason: string | undefined;
    if (b.paused) {
      disabledReason = isZh ? '已暂停' : 'Paused';
    } else if (b.collab?.acceptHandoffs === false) {
      disabledReason = isZh ? '暂不接收转交' : 'Not accepting hand-offs';
    }
    options.push({
      kind: 'bot',
      botId: b.id,
      name: b.name,
      description: desc,
      bot: b,
      isCurrent,
      isPaused: b.paused,
      disabledReason,
    });
  }
  const selfName = originBot !== undefined
    ? (isZh ? `${originBot.name}自己做` : `${originBot.name} handles it`)
    : (isZh ? '我的助理自己做' : 'Assistant handles it');
  const selfDesc = isSelfAssigned
    ? (isZh ? '现在是它' : 'Assigned now')
    : (isZh ? '开一个独立会话，干完把结果带回来' : 'Run in a fresh session and bring the result back');
  options.push({
    kind: 'self',
    botId: originBotId,
    name: selfName,
    description: selfDesc,
    bot: originBot,
    isCurrent: isSelfAssigned,
    isPaused: originBot?.paused === true,
    disabledReason: originBot?.paused === true ? (isZh ? '已暂停' : 'Paused') : undefined,
  });
  return options;
}

// MARK: - Deliverable & Notification Helpers

/**
 * Resolves live vs. snapshot deliverables while honoring an explicit empty `deliverables: []`
 * update from #607 (never falling back to stale snapshot deliverables once live is defined).
 */
export function resolveEffectiveDeliverables(
  live: ReadonlyArray<BotDeliverable> | undefined,
  snapshot: ReadonlyArray<BotDeliverable> | undefined,
): BotDeliverable[] {
  if (live !== undefined) return live.slice();
  if (snapshot !== undefined) return snapshot.slice();
  return [];
}

/** Stable render key covering deliverable identities, versions, paths, and byte sizes. */
export function deliverablesRenderKey(deliverables: ReadonlyArray<BotDeliverable>): string {
  if (deliverables.length === 0) return '0';
  const parts: string[] = [];
  for (let i = 0; i < deliverables.length; i++) {
    const item = deliverables[i];
    if (item.kind === 'artifact') {
      parts.push(`a:${item.artifactId}:${item.version}:${item.hostId ?? ''}`);
    } else if (item.kind === 'file') {
      parts.push(`f:${item.relativePath}:${item.bytes}:${item.hostId ?? ''}`);
    } else {
      parts.push(`c:${item.requestId}`);
    }
  }
  return parts.join('|');
}

export interface ResolvedHandoffRowState {
  handoffId: string;
  originBotId: string;
  reassignedTo?: BotReassignRef;
  routingReason: string;
  targetHostName: string;
  projectName: string;
  workspace: boolean;
  originalPromptUnavailable: boolean;
  deliverables: BotDeliverable[];
}

/**
 * Correlates a thread `BotHandoffEntry` with live `BotHandoffView`s and `BotRequest`s so:
 * - Ended handoffs reassigned via #620 pick up `reassignedTo` from `bot.handoffs`
 * - Missing `handoffId` never falls back to thread `entry.id`
 * - `originBotId` never falls back to target `entry.botId`
 * - Top-level #620 fields (`routingReason`, `targetHostName`, `projectName`, `workspace`,
 *   `originalPromptUnavailable`) populate receipt details and reassign prompt recovery
 * - Explicit `deliverables: []` clears stale deliverables.
 */
export function resolveHandoffRowState(
  entry: BotHandoffEntry,
  bots: ReadonlyArray<BotView>,
  requests: ReadonlyArray<BotRequest>,
  hostId: string,
  parentSessionBotId: string | undefined,
  personalBotId: string | null | undefined,
): ResolvedHandoffRowState {
  let matchedView: BotHandoffView | undefined;
  for (let i = 0; i < bots.length; i++) {
    const bot = bots[i];
    if (bot.hostId !== hostId || bot.handoffs === undefined) continue;
    for (let j = 0; j < bot.handoffs.length; j++) {
      const hv = bot.handoffs[j];
      if (entry.handoffId !== undefined && entry.handoffId.length > 0 && hv.id === entry.handoffId) {
        matchedView = hv;
        break;
      }
      if (matchedView === undefined && hv.entryId !== undefined && hv.entryId.length > 0 && hv.entryId === entry.id) {
        matchedView = hv;
      }
    }
    if (matchedView !== undefined && entry.handoffId !== undefined && matchedView.id === entry.handoffId) {
      break;
    }
  }

  const firstDispatch = entry.dispatches !== undefined && entry.dispatches.length > 0
    ? entry.dispatches[0]
    : undefined;
  let linkedReq: BotRequest | undefined;
  if (firstDispatch !== undefined) {
    for (let i = 0; i < requests.length; i++) {
      const r = requests[i];
      if (r.hostId === hostId && r.id === firstDispatch.requestId) {
        linkedReq = r;
        break;
      }
    }
  }

  const handoffId = (entry.handoffId !== undefined && entry.handoffId.length > 0)
    ? entry.handoffId
    : (matchedView !== undefined ? matchedView.id : '');

  let originBotId = '';
  if (matchedView?.fromBotId !== undefined && matchedView.fromBotId.length > 0) {
    originBotId = matchedView.fromBotId;
  } else if (parentSessionBotId !== undefined && parentSessionBotId.length > 0 && parentSessionBotId !== entry.botId) {
    originBotId = parentSessionBotId;
  } else if (personalBotId !== undefined && personalBotId !== null && personalBotId.length > 0 &&
    personalBotId !== entry.botId) {
    originBotId = personalBotId;
  }

  const reassignedTo = matchedView?.reassignedTo ?? entry.reassignedTo ?? linkedReq?.reassignedTo;

  const routingReason = (entry.routingReason ?? '').trim() ||
    (matchedView?.routingReason ?? '').trim() ||
    (linkedReq?.routingReason ?? '').trim() ||
    (entry.routingMeta?.reason ?? '').trim();

  const targetHostName = (entry.targetHostName ?? '').trim() ||
    (matchedView?.targetHostName ?? '').trim() ||
    (firstDispatch?.targetHostName ?? '').trim() ||
    (linkedReq?.targetHostName ?? '').trim() ||
    (entry.routingMeta?.hostName ?? '').trim();

  const projectName = (entry.projectName ?? '').trim() ||
    (matchedView?.projectName ?? '').trim() ||
    (firstDispatch?.projectName ?? '').trim() ||
    (linkedReq?.projectName ?? '').trim() ||
    (entry.routingMeta?.projectName ?? '').trim();

  const workspace = entry.workspace !== undefined
    ? entry.workspace
    : (matchedView?.workspace === true || linkedReq?.workspace === true);

  const originalPromptUnavailable = matchedView?.originalPromptUnavailable === true;

  let deliverables: BotDeliverable[];
  if (matchedView !== undefined && matchedView.deliverables !== undefined) {
    deliverables = matchedView.deliverables.slice();
  } else if (entry.deliverables !== undefined) {
    deliverables = entry.deliverables.slice();
  } else {
    deliverables = resolveEffectiveDeliverables(linkedReq?.deliverables, undefined);
  }

  return {
    handoffId,
    originBotId,
    reassignedTo,
    routingReason,
    targetHostName,
    projectName,
    workspace,
    originalPromptUnavailable,
    deliverables,
  };
}

/**
 * True when exporting an artifact as PDF should go through `artifacts.export` (which supports
 * typed artifacts and cross-host `{ hostId, sessionId }` proxying) instead of local-only
 * `artifacts.printPdf`.
 */
export function shouldUseArtifactExportRpcForPdf(
  kind: 'page' | 'document' | 'slides' | 'sheet' | 'canvas',
): boolean {
  return kind === 'document' || kind === 'slides' || kind === 'sheet';
}

/**
 * Picks the deliverable-bearing BotRequest belonging strictly to the current turn completion:
 * - If the session is bound to an explicit `sessionRequestId`, matches ONLY that request.
 * - Otherwise (e.g. `bot_main`), matches ONLY a delivered request whose completion/update
 *   occurred during this turn (`>= prevTurnUpdatedAt`) and has not already been notified.
 * Prevents stale historical requests from leaking onto unrelated follow-up turns.
 */
export function selectTurnCompletionRequest(
  botId: string | undefined,
  sessionRequestId: string | undefined,
  requests: ReadonlyArray<BotRequest>,
  hostId: string,
  prevTurnUpdatedAt: number | undefined,
  alreadyNotifiedRequestIds: ReadonlySet<string>,
): BotRequest | undefined {
  if (sessionRequestId !== undefined && sessionRequestId.length > 0) {
    for (let i = 0; i < requests.length; i++) {
      const r = requests[i];
      if (r.hostId === hostId && r.id === sessionRequestId && r.status === 'delivered') {
        return deliverablesOfRequest(r).length > 0 ? r : undefined;
      }
    }
    return undefined;
  }
  if (botId === undefined || botId.length === 0) return undefined;
  if (prevTurnUpdatedAt === undefined || prevTurnUpdatedAt <= 0) return undefined;
  let best: BotRequest | undefined;
  let bestAt = -1;
  for (let i = 0; i < requests.length; i++) {
    const r = requests[i];
    if (r.hostId !== hostId || r.botId !== botId) continue;
    if (r.status !== 'delivered') continue;
    if (alreadyNotifiedRequestIds.has(r.id)) continue;
    if (deliverablesOfRequest(r).length === 0) continue;
    const deliveredAt = r.endedAt ?? r.updatedAt;
    if (deliveredAt <= prevTurnUpdatedAt) continue;
    if (deliveredAt > bestAt) {
      bestAt = deliveredAt;
      best = r;
    }
  }
  return best;
}

export interface ResolvedArtifactDeepLink {
  summary: ArtifactSummary;
  openLatest: boolean;
  foundDeliverableMetadata: boolean;
}

/**
 * Resolves an artifact notification/deep-link into an `ArtifactSummary` + `openLatest` flag:
 * - Looks up matching deliverable metadata in `botRequests` (by `requestId` first, then `artifactId`)
 *   and `bots[].handoffs` to recover the true source `hostId` (remote or home `null`) and type.
 * - Leaves `deliverableSourceHostId` undefined when unknown (never forcing `null` on a #620 push
 *   that omitted `hostId`).
 * - Sets `openLatest: true` when `link.artifactVersion` is absent so push links open the latest
 *   version instead of stale `v1`.
 */
export function resolveArtifactDeepLinkTarget(
  link: ExternalDeepLink,
  storeArtifacts: ReadonlyArray<ArtifactSummary>,
  botRequests: ReadonlyArray<BotRequest>,
  bots: ReadonlyArray<BotView>,
  hostNameFor: (hostId: string) => string,
): ResolvedArtifactDeepLink | null {
  if (link.kind !== 'artifact' || link.hostId === undefined || link.artifactId === undefined) {
    return null;
  }
  const homeHostId = link.hostId;
  const targetArtifactId = link.artifactId;

  let matchedDeliverable: BotDeliverableArtifact | undefined;
  // 1. Prefer exact requestId match
  if (link.requestId !== undefined && link.requestId.length > 0) {
    for (let i = 0; i < botRequests.length; i++) {
      const req = botRequests[i];
      if (req.hostId !== homeHostId || req.id !== link.requestId) continue;
      const list = req.deliverables ?? [];
      for (let j = 0; j < list.length; j++) {
        const d = list[j];
        if (d.kind === 'artifact' && d.artifactId === targetArtifactId) {
          matchedDeliverable = d;
          break;
        }
      }
      if (matchedDeliverable !== undefined) break;
    }
  }
  // 2. Fallback: scan requests on homeHostId for matching artifactId (newest first)
  if (matchedDeliverable === undefined) {
    for (let i = 0; i < botRequests.length; i++) {
      const req = botRequests[i];
      if (req.hostId !== homeHostId) continue;
      const list = req.deliverables ?? [];
      for (let j = 0; j < list.length; j++) {
        const d = list[j];
        if (d.kind === 'artifact' && d.artifactId === targetArtifactId) {
          matchedDeliverable = d;
          break;
        }
      }
      if (matchedDeliverable !== undefined) break;
    }
  }
  // 3. Fallback: scan bot handoff views on homeHostId
  if (matchedDeliverable === undefined) {
    for (let i = 0; i < bots.length; i++) {
      const b = bots[i];
      if (b.hostId !== homeHostId || b.handoffs === undefined) continue;
      for (let j = 0; j < b.handoffs.length; j++) {
        const list = b.handoffs[j].deliverables ?? [];
        for (let k = 0; k < list.length; k++) {
          const d = list[k];
          if (d.kind === 'artifact' && d.artifactId === targetArtifactId) {
            matchedDeliverable = d;
            break;
          }
        }
        if (matchedDeliverable !== undefined) break;
      }
      if (matchedDeliverable !== undefined) break;
    }
  }

  const resolvedSourceHostId: string | null | undefined =
    link.deliverableSourceHostId !== undefined
      ? link.deliverableSourceHostId
      : (matchedDeliverable !== undefined ? matchedDeliverable.hostId : undefined);

  const isRemoteDeliverable =
    resolvedSourceHostId !== undefined &&
    resolvedSourceHostId !== null &&
    resolvedSourceHostId.length > 0 &&
    resolvedSourceHostId !== homeHostId;

  let existing: ArtifactSummary | undefined;
  if (!isRemoteDeliverable) {
    for (let i = 0; i < storeArtifacts.length; i++) {
      const a = storeArtifacts[i];
      if (a.hostId === homeHostId && a.id === targetArtifactId) {
        existing = a;
        break;
      }
    }
  }

  const openLatest = link.artifactVersion === undefined || link.artifactVersion <= 0;
  const rawType = link.artifactType ?? matchedDeliverable?.artifactType ?? '';
  const artKind: 'page' | 'document' | 'slides' | 'sheet' | 'canvas' =
    rawType === 'document' || rawType === 'slides' || rawType === 'sheet' || rawType === 'canvas'
      ? rawType
      : (existing !== undefined ? existing.kind : 'page');

  const sourceHostName = isRemoteDeliverable
    ? hostNameFor(resolvedSourceHostId!)
    : hostNameFor(homeHostId);

  const resolvedVersion = !openLatest
    ? link.artifactVersion!
    : (matchedDeliverable !== undefined
      ? matchedDeliverable.version
      : (existing !== undefined ? existing.version : 0));

  const summary: ArtifactSummary = existing !== undefined
    ? {
      id: existing.id,
      title: existing.title,
      hostId: existing.hostId,
      hostName: existing.hostName,
      kind: existing.kind,
      version: resolvedVersion,
      project: existing.project,
      sessionId: existing.sessionId,
      writing: existing.writing,
      updatedAt: existing.updatedAt,
      deliverableSourceHostId: resolvedSourceHostId,
      deliverableSessionId: link.sessionId,
    }
    : {
      id: targetArtifactId,
      title: (link.artifactTitle ?? '').length > 0
        ? link.artifactTitle!
        : (matchedDeliverable !== undefined ? matchedDeliverable.title : targetArtifactId),
      hostId: homeHostId,
      hostName: sourceHostName,
      kind: artKind,
      version: resolvedVersion,
      project: matchedDeliverable?.projectPath ?? '',
      sessionId: link.sessionId ?? '',
      writing: false,
      updatedAt: Date.now(),
      deliverableSourceHostId: resolvedSourceHostId,
      deliverableSessionId: link.sessionId,
    };

  return {
    summary,
    openLatest,
    foundDeliverableMetadata: matchedDeliverable !== undefined,
  };
}

export function deliverablesOfRequest(req: BotRequest | undefined): BotDeliverable[] {
  if (req === undefined || req.deliverables === undefined) return [];
  return req.deliverables;
}

export function deliverablesOfHandoff(
  entry: BotHandoffEntry | undefined,
  req?: BotRequest,
): BotDeliverable[] {
  // Honor explicit empty array (`deliverables: []`) from #607 when the last deliverable was deleted.
  if (entry !== undefined && entry.deliverables !== undefined) {
    return entry.deliverables;
  }
  return deliverablesOfRequest(req);
}

export function primaryArtifactDeliverable(
  deliverables: ReadonlyArray<BotDeliverable>,
): BotDeliverableArtifact | undefined {
  for (let i = 0; i < deliverables.length; i++) {
    const item = deliverables[i];
    if (item.kind === 'artifact') return item;
  }
  return undefined;
}

export function primaryFileDeliverable(
  deliverables: ReadonlyArray<BotDeliverable>,
): BotDeliverableFile | undefined {
  for (let i = 0; i < deliverables.length; i++) {
    const item = deliverables[i];
    if (item.kind === 'file') return item;
  }
  return undefined;
}

export function previewableDeliverables(
  deliverables: ReadonlyArray<BotDeliverable>,
): BotDeliverable[] {
  const out: BotDeliverable[] = [];
  for (let i = 0; i < deliverables.length; i++) {
    const item = deliverables[i];
    if (item.kind === 'artifact' || item.kind === 'file') {
      out.push(item);
    }
  }
  return out;
}

export function defaultArtifactExportFormat(
  artifactType: BotDeliverableArtifactType,
): 'docx' | 'xlsx' | 'pptx' | 'pdf' {
  switch (artifactType) {
    case 'document':
      return 'docx';
    case 'sheet':
      return 'xlsx';
    case 'slides':
      return 'pptx';
    default:
      return 'pdf';
  }
}

export function formatDeliverableSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : Math.round(kb * 10) / 10} KB`;
  const mb = kb / 1024;
  return `${mb >= 100 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`;
}

export function formatDurationShort(ms: number | undefined, isZh: boolean): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return '';
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) {
    return isZh ? `${totalSec} 秒` : `${totalSec}s`;
  }
  const mins = Math.floor(totalSec / 60);
  if (mins < 60) {
    return isZh ? `${mins} 分` : `${mins}m`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (remMins === 0) {
    return isZh ? `${hours} 小时` : `${hours}h`;
  }
  return isZh ? `${hours} 小时 ${remMins} 分` : `${hours}h ${remMins}m`;
}

export function buildRevisionPromptForDeliverable(title: string, isZh: boolean): string {
  const clean = title.trim();
  if (clean.length === 0) {
    return isZh ? '把刚才这份结果再改一下：' : 'Please revise the latest result: ';
  }
  return isZh
    ? `基于「${clean}」继续修改：`
    : `Revise "${clean}": `;
}

/**
 * Suppresses noisy background completion alerts for `bot_work` child sessions when the host
 * supports personal-agent aggregated completion notifications (errors are still surfaced).
 */
export function shouldSuppressBotWorkCompletionNotification(
  sessionOrigin: string | undefined,
  hostSupportsPersonalAgent: boolean,
  isError: boolean,
): boolean {
  if (isError) return false;
  return hostSupportsPersonalAgent && sessionOrigin === 'bot_work';
}

/**
 * Builds notification text and deep links for Personal Agent / Bot completion notifications.
 * Respects `showDetails` privacy redaction and routes directly to artifact preview when a
 * primary artifact deliverable is present on a `personal-agent-v1` host.
 */
export function buildPersonalAgentNotificationSpec(
  input: BotCompletionNotificationInput,
  showDetails: boolean,
  isZh: boolean,
  notificationId?: number,
): PersonalAgentNotificationSpec {
  const who = (input.botName ?? '').trim().length > 0
    ? input.botName!.trim()
    : (isZh ? '我的助理' : 'Assistant');
  const primary = input.primaryDeliverable;
  const count = input.deliverableCount ?? (primary !== undefined ? 1 : 0);

  let title: string;
  let body: string;
  let meta: string;

  if (!showDetails) {
    title = input.hostName;
    body = isZh ? '打开鱼鱼 Code 查看详情' : 'Open Yuyu Code to view details';
    meta = input.hostName;
  } else if (input.isError) {
    title = isZh ? `${who} 没做成` : `${who} couldn't finish`;
    const detail = input.summaryText.trim().length > 0 ? input.summaryText.trim() : input.sessionTitle.trim();
    body = detail.length > 0 ? detail : (isZh ? '点开查看原因' : 'Tap to see what went wrong');
    meta = `${who} · ${input.hostName}`;
  } else {
    title = isZh ? `${who} 交回了` : `${who} returned a result`;
    if (primary !== undefined && primary.title.trim().length > 0) {
      const pTitle = primary.title.trim();
      const summary = input.summaryText.trim();
      if (summary.length > 0 && summary !== pTitle) {
        body = isZh ? `${pTitle}：${summary}` : `${pTitle}: ${summary}`;
      } else if (count > 1) {
        body = isZh
          ? `产出 ${count} 份文件：《${pTitle}》等 · 点开查看`
          : `${count} deliverables including "${pTitle}" · Tap to view`;
      } else {
        body = isZh
          ? `《${pTitle}》· 点开查看和发回去`
          : `"${pTitle}" · Tap to preview or share`;
      }
    } else if (input.summaryText.trim().length > 0) {
      body = input.summaryText.trim();
    } else if (input.sessionTitle.trim().length > 0) {
      body = isZh ? `${input.sessionTitle.trim()} · 点开发回去` : `${input.sessionTitle.trim()} · Tap to view`;
    } else {
      body = isZh ? '任务已完成，点开查看结果' : 'Task finished. Tap to view results.';
    }
    meta = `${who} · ${input.hostName}`;
  }

  const botChatLink: NotificationDeepLinkParams | undefined =
    input.botId !== undefined && input.botId.length > 0
      ? {
        kind: 'bot',
        hostId: input.hostId,
        botId: input.botId,
        requestId: input.requestId,
        notificationId,
      }
      : undefined;

  let artifactLink: NotificationDeepLinkParams | undefined;
  if (
    input.supportsPersonalAgent &&
    !input.isError &&
    primary !== undefined &&
    primary.kind === 'artifact' &&
    primary.artifactId !== undefined &&
    primary.artifactId.length > 0
  ) {
    // Preserve `undefined` when #620 push omits `hostId` instead of forcing local `null`.
    let sourceHostId: string | null | undefined;
    if (primary.hostId === null) {
      sourceHostId = null;
    } else if (primary.hostId !== undefined && primary.hostId.length > 0) {
      sourceHostId = primary.hostId;
    }
    artifactLink = {
      kind: 'artifact',
      hostId: input.hostId,
      artifactId: primary.artifactId,
      artifactVersion: primary.version,
      artifactType: primary.artifactType,
      artifactTitle: primary.title,
      deliverableSourceHostId: sourceHostId,
      botId: input.botId,
      requestId: input.requestId,
      sessionId: input.sessionId.length > 0 ? input.sessionId : undefined,
      notificationId,
    };
  }

  const fallbackLink: NotificationDeepLinkParams = botChatLink ?? {
    kind: 'session',
    hostId: input.hostId,
    sessionId: input.sessionId,
    notificationId,
  };

  return {
    title,
    body,
    meta,
    primaryLink: artifactLink ?? fallbackLink,
    artifactLink,
    botChatLink,
  };
}
