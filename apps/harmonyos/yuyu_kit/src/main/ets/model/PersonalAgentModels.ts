// Pure ArkTS-strict domain models and helpers for Personal Agent (#408).
// Mirrors src/shared/bots.ts and the personal-agent-v1 contract.

import { botChatForSessionId, defaultBotChat } from './BotModels';
import type { BotAvatar, BotRequest, BotView } from './BotModels';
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
 * Effective auto-route toggle for a Bot: private Bots default to false when `routing` is omitted,
 * while others default to true.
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

// MARK: - Deliverables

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

/** Words in a result that the user can pass on as they are, as the computer set them apart. */
export interface HandoffReply {
  label: string;
  text: string;
  /** The result without them. */
  rest: string;
}

/** What came back from a job handed to a Bot, on the message its computer adds to the chat. */
export interface FromHandoff {
  /** The hand-off's id. */
  id: string;
  botId: string;
  name: string;
  avatar?: BotAvatar;
  title: string;
  failed: boolean;
  /** The Bot's answer, or the sentence the computer closed the job with. */
  result: string;
  reply?: HandoffReply;
  tookMs: number;
  deliverables: BotDeliverable[];
}

// MARK: - Local Completion Notification Fields

/** The first of a finished job's results, which its notification names. */
export interface PrimaryDeliverable {
  kind: 'artifact' | 'file';
  title: string;
  artifactId?: string;
  artifactType?: BotDeliverableArtifactType;
  version?: number;
  hostId?: string | null;
}

export interface BotCompletionNotificationInput {
  /** Session host ID (where the session ran; used for session-fallback links). */
  hostId: string;
  /**
   * Owning Bot's paired home host ID for Bot/artifact deep links.
   * `undefined` falls back to `hostId` (same-host / legacy callers); `null` explicitly marks an
   * unpaired cross-host Bot so links fall back to opening the session on `hostId`.
   */
  botHomeHostId?: string | null;
  hostName: string;
  sessionId: string;
  sessionTitle: string;
  /** The Bot whose chat the result comes back to, and that chat. */
  botId?: string;
  chatId?: string;
  /** Who did the job. */
  botName?: string;
  requestId?: string;
  summaryText: string;
  isError: boolean;
  deliverableCount?: number;
  primaryDeliverable?: PrimaryDeliverable;
  supportsPersonalAgent: boolean;
}

export interface PersonalAgentNotificationSpec {
  title: string;
  body: string;
  meta: string;
  /** Where a tap leads. */
  primaryLink: NotificationDeepLinkParams;
  artifactLink?: NotificationDeepLinkParams;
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

/**
 * Who else can take a job over: the Bots that would accept it and the one that has it, which is
 * shown as such; paused ones come last.
 */
export function reassignCandidates(
  bots: ReadonlyArray<BotView>,
  hostId: string,
  originBotId: string,
  currentBotId: string,
): BotView[] {
  const open = bots.filter((bot: BotView): boolean =>
    bot.hostId === hostId && bot.id !== originBotId &&
    (bot.id === currentBotId || acceptsWorkFrom(bot, originBotId)));
  return open.filter((bot: BotView): boolean => !bot.paused)
    .concat(open.filter((bot: BotView): boolean => bot.paused));
}

// MARK: - Deliverable & Notification Helpers

/**
 * The other computer a deliverable is on, or null on the Bot's own. A computer refuses to be asked
 * to go through itself.
 */
export function otherSourceHostId(sourceHostId: string | null | undefined, homeHostId: string): string | null {
  return sourceHostId === undefined || sourceHostId === null || sourceHostId.length === 0 ||
    sourceHostId === homeHostId ? null : sourceHostId;
}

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

/** A free `@handle` for the assistant the user sets up in one tap. */
export function pickPersonalHandle(existing: ReadonlyArray<string>): string {
  const taken = existing.map((handle: string): string => handle.trim().toLowerCase());
  if (!taken.includes('me')) return 'me';
  if (!taken.includes('assistant')) return 'assistant';
  let n = 2;
  while (taken.includes(`me-${n}`)) n++;
  return `me-${n}`;
}

/** Where the result of a job comes back to; no Bot when a session of the user's own handed it over. */
export interface BotReportPlace {
  botId: string;
  chatId: string;
  sessionId: string;
}

/** The computer reports a finished request to the chat it was asked for in, a handed-off one to the Bot that gave it away. */
export function botReportPlace(request: BotRequest, bots: ReadonlyArray<BotView>): BotReportPlace {
  const handoffId = request.source.handoffId ?? '';
  let botId = request.botId;
  let sessionId = request.source.kind === 'main' ? (request.source.sessionId ?? '') : '';
  for (let i = 0; i < bots.length && handoffId.length > 0; i++) {
    if (bots[i].hostId !== request.hostId) continue;
    const handoff = bots[i].handoffs?.find((view: BotHandoffView): boolean => view.id === handoffId);
    if (handoff === undefined) continue;
    botId = handoff.fromBotId ?? '';
    sessionId = handoff.fromSessionId;
    break;
  }
  const bot = bots.find((item: BotView): boolean => item.hostId === request.hostId && item.id === botId);
  if (bot === undefined) return { botId, chatId: '', sessionId };
  const asked = botChatForSessionId(bot, sessionId);
  const chat = asked !== undefined && !asked.archived ? asked : defaultBotChat(bot);
  return { botId, chatId: chat?.id ?? 'main', sessionId: chat?.sessionId ?? bot.mainSessionId ?? sessionId };
}

/**
 * Picks the deliverable-bearing BotRequest belonging strictly to the current turn completion:
 * - If the session is bound to an explicit `sessionRequestId`, matches ONLY that request.
 * - Otherwise (a Bot's chat), matches ONLY a delivered request that comes back to this chat, whose
 *   completion/update occurred during this turn (`>= prevTurnUpdatedAt`) and has not already been
 *   notified.
 * Prevents stale historical requests from leaking onto unrelated follow-up turns.
 */
export function selectTurnCompletionRequest(
  chatSessionId: string,
  sessionRequestId: string | undefined,
  requests: ReadonlyArray<BotRequest>,
  bots: ReadonlyArray<BotView>,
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
  if (prevTurnUpdatedAt === undefined || prevTurnUpdatedAt <= 0) return undefined;
  let best: BotRequest | undefined;
  let bestAt = -1;
  for (let i = 0; i < requests.length; i++) {
    const r = requests[i];
    if (r.hostId !== hostId || r.status !== 'delivered') continue;
    if (alreadyNotifiedRequestIds.has(r.id)) continue;
    if (deliverablesOfRequest(r).length === 0) continue;
    const deliveredAt = r.endedAt ?? r.updatedAt;
    if (deliveredAt <= prevTurnUpdatedAt || botReportPlace(r, bots).sessionId !== chatSessionId) continue;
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

  const otherHostId = otherSourceHostId(resolvedSourceHostId, homeHostId);
  const isRemoteDeliverable = otherHostId !== null;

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

  const sourceHostName = hostNameFor(otherHostId ?? homeHostId);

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

export function primaryDeliverableOf(deliverables: ReadonlyArray<BotDeliverable>): PrimaryDeliverable | undefined {
  const artifact = primaryArtifactDeliverable(deliverables);
  if (artifact !== undefined) {
    return {
      kind: 'artifact',
      title: artifact.title,
      artifactId: artifact.artifactId,
      artifactType: artifact.artifactType,
      version: artifact.version,
      hostId: artifact.hostId,
    };
  }
  const file = primaryFileDeliverable(deliverables);
  return file !== undefined ? { kind: 'file', title: file.name, hostId: file.hostId } : undefined;
}

/** What can be sent on as a file. */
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
 * Builds the text and links of the notification for a job a Bot finished. A tap opens the chat at
 * the result; an artifact it handed back has a link of its own. `showDetails` off keeps names and
 * content out of the text.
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

  const botLinkHostId: string | null = input.botHomeHostId === undefined
    ? input.hostId
    : (input.botHomeHostId !== null && input.botHomeHostId.length > 0 ? input.botHomeHostId : null);
  const canLinkBot = input.botId !== undefined && input.botId.length > 0 && botLinkHostId !== null;
  const primaryLink: NotificationDeepLinkParams =
    canLinkBot && botLinkHostId !== null
      ? {
        kind: 'bot',
        hostId: botLinkHostId,
        botId: input.botId,
        chatId: input.chatId,
        requestId: input.requestId,
        notificationId,
      }
      : {
        kind: 'session',
        hostId: input.hostId,
        sessionId: input.sessionId,
        notificationId,
      };

  let artifactLink: NotificationDeepLinkParams | undefined;
  if (
    input.supportsPersonalAgent &&
    !input.isError &&
    botLinkHostId !== null &&
    primary !== undefined &&
    primary.kind === 'artifact' &&
    primary.artifactId !== undefined &&
    primary.artifactId.length > 0
  ) {
    artifactLink = {
      kind: 'artifact',
      hostId: botLinkHostId,
      artifactId: primary.artifactId,
      artifactVersion: primary.version,
      artifactType: primary.artifactType,
      artifactTitle: primary.title,
      // Undefined when the computer did not say which one the artifact is on.
      deliverableSourceHostId: primary.hostId,
      botId: canLinkBot ? input.botId : undefined,
      requestId: input.requestId,
      sessionId: input.sessionId.length > 0 ? input.sessionId : undefined,
      notificationId,
    };
  }

  return { title, body, meta, primaryLink, artifactLink };
}
