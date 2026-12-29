// Wire parsers, approval extraction, sidebar member derivation, and coordinator prompt helpers
// for Swarm collaboration, built on the shared pure models in `@yuyu/kit`.

import {
  DEFAULT_SWARM_CHANNEL,
  agentWordsText,
  asksForAccess,
  botWorkRequestTitle,
  displayYuyuToolTitle,
  externalApprovalTitle,
  isDestructivePermission,
  isPlanApproval,
  permissionArrivedWhole,
  permissionFitsLine,
  permissionNotes,
  permissionTarget,
  permissionTargetText,
  visibleText,
  yuyuActivityTitle,
  assignSwarmMemberColors,
  computeSwarmTimelineSpan,
  countSwarmActivity,
  deriveSwarmBadgeSummary,
  deriveSwarmBoardMessages,
  deriveSwarmLanes,
  deriveSwarmOverview,
  deriveSwarmStatus,
  formatSwarmPostPreview,
  inferSwarmMemberRole,
  inferSwarmPostKind,
  inferSwarmWorkerRole,
  isSessionRunning,
  isSwarmMemberInfo,
  isSwarmSnapshot,
  normalizeSwarmWorkspaceMode,
  parseSwarmMentions,
  parseSwarmRefs,
  parseSwarmTimestamp,
  permissionTitle,
  rawSessionIdOf,
  stripSwarmPostTitle,
  swarmMemberColorOf,
  swarmMemberInitial,
} from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  OpenRequest,
  PermissionOption,
  SessionSummary,
  SwarmActivityCounts,
  SwarmBadgeLatestPost,
  SwarmBadgeSummary,
  SwarmBoardMessage,
  SwarmBoardMessageKind,
  SwarmColorMemberInput,
  SwarmLaneAgent,
  SwarmLaneTask,
  SwarmLaneTaskStatus,
  SwarmLanesOptions,
  SwarmLanesResult,
  SwarmMember,
  SwarmMemberColorKey,
  SwarmMemberInfo,
  SwarmMemberRole,
  SwarmMemberState,
  SwarmOverview,
  SwarmPendingApproval,
  SwarmPost,
  SwarmPostKind,
  SwarmSnapshot,
  SwarmSource,
  SwarmStatus,
  SwarmWorkerRole,
  SwarmWorkspaceMode,
  SwarmWorkstream,
  SwarmWorkstreamStatus,
} from '../../../../../yuyu_kit/src/main/ets/index';

export {
  DEFAULT_SWARM_CHANNEL,
  assignSwarmMemberColors,
  computeSwarmTimelineSpan,
  countSwarmActivity,
  deriveSwarmBadgeSummary,
  deriveSwarmBoardMessages,
  deriveSwarmLanes,
  deriveSwarmOverview,
  deriveSwarmStatus,
  formatSwarmPostPreview,
  inferSwarmMemberRole,
  inferSwarmPostKind,
  inferSwarmWorkerRole,
  isSwarmMemberInfo,
  isSwarmSnapshot,
  normalizeSwarmWorkspaceMode,
  parseSwarmMentions,
  parseSwarmRefs,
  parseSwarmTimestamp,
  stripSwarmPostTitle,
  swarmMemberColorOf,
  swarmMemberInitial,
};
export type {
  SwarmActivityCounts,
  SwarmBadgeLatestPost,
  SwarmBadgeSummary,
  SwarmBoardMessage,
  SwarmBoardMessageKind,
  SwarmColorMemberInput,
  SwarmLaneAgent,
  SwarmLaneTask,
  SwarmLaneTaskStatus,
  SwarmLanesOptions,
  SwarmLanesResult,
  SwarmMember,
  SwarmMemberColorKey,
  SwarmMemberInfo,
  SwarmMemberRole,
  SwarmMemberState,
  SwarmOverview,
  SwarmPendingApproval,
  SwarmPost,
  SwarmPostKind,
  SwarmSnapshot,
  SwarmSource,
  SwarmStatus,
  SwarmWorkerRole,
  SwarmWorkspaceMode,
  SwarmWorkstream,
  SwarmWorkstreamStatus,
};

type WireObject = Record<string, unknown>;

function obj(v: unknown): WireObject | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireObject) : undefined;
}

function str(v: unknown, fallback: string = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function num(v: unknown, fallback: number = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] === 'string') out.push(v[i] as string);
  }
  return out;
}

function numArray(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  const out: number[] = [];
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] === 'number' && Number.isFinite(v[i])) out.push(Math.round(v[i] as number));
  }
  return out;
}

export interface SessionSwarmState {
  snapshot: SwarmSnapshot | null;
  memberInfo: SwarmMemberInfo | null;
  coordinatorSessionId: string | null;
}

export interface SwarmSidebarMember {
  name: string;
  colorKey: SwarmMemberColorKey;
  sessionId: string | null;
  summary: SessionSummary | null;
  working: boolean;
  needsYou: boolean;
}

export interface SwarmApprovalOpenTarget {
  swarmId: string;
  sessionId: string;
  entryId: string;
  memberName: string;
}

// MARK: - In-Memory Full Snapshot & Badge Cache (shared by header, thread, session list, and panel)

const fullSnapshotCache: Map<string, SwarmSnapshot> = new Map();
const badgeSummaryCache: Map<string, SwarmBadgeSummary> = new Map();
const memberInfoCache: Map<string, SwarmMemberInfo> = new Map();
const SWARM_CACHE_MAX: number = 128;

function boundedCacheSet<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > SWARM_CACHE_MAX) {
    const first = map.keys().next();
    if (!first.done && first.value !== undefined) {
      map.delete(first.value);
    }
  }
}

export function registerSwarmFullSnapshot(sessionId: string, snapshot: SwarmSnapshot | null): void {
  if (sessionId.length === 0) return;
  if (snapshot === null) {
    fullSnapshotCache.delete(sessionId);
  } else {
    boundedCacheSet(fullSnapshotCache, sessionId, snapshot);
    boundedCacheSet(badgeSummaryCache, sessionId, deriveSwarmBadgeSummary(snapshot));
  }
}

export function swarmFullSnapshotOf(sessionId: string): SwarmSnapshot | undefined {
  if (sessionId.length === 0) return undefined;
  return fullSnapshotCache.get(sessionId) ?? fullSnapshotCache.get(rawSessionIdOf(sessionId));
}

export function registerSwarmBadgeSummary(sessionId: string, badge: SwarmBadgeSummary | null): void {
  if (sessionId.length === 0) return;
  if (badge === null) {
    badgeSummaryCache.delete(sessionId);
  } else {
    boundedCacheSet(badgeSummaryCache, sessionId, badge);
  }
}

export function swarmBadgeSummaryOf(sessionId: string): SwarmBadgeSummary | undefined {
  if (sessionId.length === 0) return undefined;
  return badgeSummaryCache.get(sessionId) ?? badgeSummaryCache.get(rawSessionIdOf(sessionId));
}

export function registerSwarmMemberInfo(sessionId: string, info: SwarmMemberInfo | null): void {
  if (sessionId.length === 0) return;
  if (info === null) {
    memberInfoCache.delete(sessionId);
  } else {
    boundedCacheSet(memberInfoCache, sessionId, info);
  }
}

export function swarmMemberInfoOf(sessionId: string): SwarmMemberInfo | undefined {
  if (sessionId.length === 0) return undefined;
  return memberInfoCache.get(sessionId) ?? memberInfoCache.get(rawSessionIdOf(sessionId));
}

export function clearSwarmProtocolCaches(): void {
  fullSnapshotCache.clear();
  badgeSummaryCache.clear();
  memberInfoCache.clear();
}

// MARK: - Wire Parsers

function parseState(raw: unknown): SwarmMemberState {
  if (raw === 'working' || raw === 'stopped' || raw === 'killed') return raw;
  return 'waiting';
}

function parseStatus(raw: unknown): SwarmStatus {
  if (raw === 'active' || raw === 'done') return raw;
  return 'idle';
}

function parseWorkstreamStatus(raw: unknown): SwarmWorkstreamStatus {
  if (raw === 'active' || raw === 'done') return raw;
  return 'pending';
}

export function parseSwarmMember(raw: unknown): SwarmMember | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const name = str(o.name);
  if (name.length === 0) return null;
  const model = optStr(o.model) ?? null;
  const member: SwarmMember = {
    name,
    conversationId: str(o.conversationId),
    role: inferSwarmMemberRole(name, optStr(o.role)),
    state: parseState(o.state),
    model,
    workspaceMode: normalizeSwarmWorkspaceMode(o.workspaceMode ?? o.workspace),
    channels: strArray(o.channels),
    lastReadSeq: Math.max(0, Math.round(num(o.lastReadSeq))),
    lastPostSeq: Math.max(0, Math.round(num(o.lastPostSeq))),
  };
  const sid = optStr(o.sessionId);
  if (sid !== undefined) member.sessionId = sid;
  if (typeof o.quotaPaused === 'boolean') member.quotaPaused = o.quotaPaused;
  const summary = optStr(o.summary);
  if (summary !== undefined) member.summary = summary;
  return member;
}

export function parseSwarmPost(raw: unknown): SwarmPost | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const seq = Math.round(num(o.seq, -1));
  if (seq < 0) return null;
  const text = str(o.text);
  const mentions = Array.isArray(o.mentions) ? strArray(o.mentions) : parseSwarmMentions(text);
  const refs = Array.isArray(o.refs) ? numArray(o.refs) : parseSwarmRefs(text);
  return {
    seq,
    agent: str(o.agent),
    text,
    time: str(o.time),
    kind: inferSwarmPostKind(text, optStr(o.kind)),
    channel: str(o.channel, DEFAULT_SWARM_CHANNEL),
    mentions,
    refs,
  };
}

export function parseSwarmSnapshot(raw: unknown): SwarmSnapshot | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const swarmId = str(o.swarmId) || str(o.id);
  const title = str(o.title);
  if (swarmId.length === 0 && title.length === 0 && !Array.isArray(o.members)) return null;
  if (!Array.isArray(o.members) && !Array.isArray(o.posts)) return null;

  const members: SwarmMember[] = [];
  if (Array.isArray(o.members)) {
    for (let i = 0; i < o.members.length; i++) {
      const m = parseSwarmMember(o.members[i]);
      if (m !== null) members.push(m);
    }
  }
  const posts: SwarmPost[] = [];
  if (Array.isArray(o.posts)) {
    for (let i = 0; i < o.posts.length; i++) {
      const p = parseSwarmPost(o.posts[i]);
      if (p !== null) posts.push(p);
    }
  }
  const ovObj = obj(o.overview);
  let overview: SwarmOverview;
  if (ovObj !== undefined) {
    const rawStreams = ovObj.streams ?? ovObj.workstreams;
    const streams: SwarmWorkstream[] = [];
    if (Array.isArray(rawStreams)) {
      for (let i = 0; i < rawStreams.length; i++) {
        const s = obj(rawStreams[i]);
        if (s === undefined) continue;
        const id = str(s.id);
        if (id.length === 0) continue;
        const ws: SwarmWorkstream = {
          id,
          title: str(s.title),
          members: strArray(s.members),
          doneCount: Math.max(0, Math.round(num(s.doneCount))),
          totalCount: Math.max(0, Math.round(num(s.totalCount))),
          status: parseWorkstreamStatus(s.status),
        };
        const goal = optStr(s.goal);
        if (goal !== undefined) ws.goal = goal;
        streams.push(ws);
      }
    }
    overview = {
      doneCount: Math.max(0, Math.round(num(ovObj.doneCount))),
      totalCount: Math.max(0, Math.round(num(ovObj.totalCount))),
      streams,
    };
    const goal = optStr(ovObj.goal);
    if (goal !== undefined) overview.goal = goal;
  } else {
    overview = deriveSwarmOverview(members, posts);
  }
  const channels = strArray(o.channels);
  return {
    swarmId,
    title,
    status: parseStatus(o.status),
    createdAt: optStr(o.createdAt) ?? null,
    source: o.source === 'acp_fallback' ? 'acp_fallback' : 'disk',
    members,
    posts,
    channels: channels.length > 0 ? channels : [DEFAULT_SWARM_CHANNEL],
    overview,
  };
}

export function parseSwarmBadgeSummaryWire(raw: unknown): SwarmBadgeSummary | null {
  const o = obj(raw);
  if (o === undefined) return null;
  if (Array.isArray(o.members)) {
    const full = parseSwarmSnapshot(o);
    if (full !== null) return deriveSwarmBadgeSummary(full, num(o.waitingApprovalCount));
  }
  const title = str(o.title);
  const hasCount = typeof o.activeCount === 'number' || typeof o.totalCount === 'number' || typeof o.postCount === 'number';
  if (title.length === 0 && !hasCount) return null;
  const badge: SwarmBadgeSummary = {
    title,
    activeCount: Math.max(0, Math.round(num(o.activeCount))),
    totalCount: Math.max(0, Math.round(num(o.totalCount))),
    postCount: Math.max(0, Math.round(num(o.postCount))),
    waitingApprovalCount: Math.max(0, Math.round(num(o.waitingApprovalCount))),
  };
  const latest = obj(o.latestPost);
  if (latest !== undefined) {
    badge.latestPost = {
      seq: Math.max(0, Math.round(num(latest.seq))),
      agent: str(latest.agent),
      preview: str(latest.preview),
    };
  }
  return badge;
}

export function parseSwarmMemberInfo(raw: unknown): SwarmMemberInfo | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const coordinatorSessionId = str(o.coordinatorSessionId);
  const name = str(o.name);
  if (coordinatorSessionId.length === 0 || name.length === 0) return null;
  return {
    coordinatorSessionId,
    name,
    role: inferSwarmWorkerRole(name, optStr(o.role)),
    model: optStr(o.model) ?? null,
    workspaceMode: normalizeSwarmWorkspaceMode(o.workspaceMode ?? o.workspace),
    killed: o.killed === true,
    directPromptable: o.directPromptable !== false,
  };
}

/** Parses `sessions.snapshot` raw response for both Coordinator and Worker sessions. */
export function parseSwarmFromSessionSnapshot(raw: unknown, rawSessionId: string = ''): SessionSwarmState {
  const root = obj(raw);
  const session = obj(root?.session ?? raw);
  if (session === undefined) {
    return { snapshot: null, memberInfo: null, coordinatorSessionId: null };
  }
  const snapshot = parseSwarmSnapshot(session.swarm);
  const subagent = obj(session.subagent);
  const memberInfo = parseSwarmMemberInfo(subagent?.swarmMember ?? session.swarmMember);
  const coordinatorSessionId = memberInfo?.coordinatorSessionId ??
    (snapshot !== null && rawSessionId.length > 0 ? rawSessionId : null);
  return { snapshot, memberInfo, coordinatorSessionId };
}

export function swarmEventSessionId(eventType: string, raw: unknown): string {
  const event = obj(raw);
  return str(eventType === 'session.patches' ? obj(event?.batch)?.sessionId : event?.sessionId);
}

/** Read both batched session changes and the older individual events. */
export function extractSwarmFromHostEvent(
  eventType: string,
  raw: unknown,
  watchRawSessionId: string,
): SwarmSnapshot | null {
  const o = eventType === 'session.patches' ? obj(obj(raw)?.batch) : obj(raw);
  if (o === undefined) return null;
  if (eventType === 'session.patches' || eventType === 'session.patch') {
    if (str(o.sessionId) !== watchRawSessionId) return null;
    if (!Array.isArray(o.patches)) return null;
    for (let i = o.patches.length - 1; i >= 0; i--) {
      const patch = obj(o.patches[i]);
      if (patch === undefined) continue;
      if (patch.op === 'session.update') {
        const changes = obj(patch.changes);
        if (changes === undefined || changes.swarm === undefined || changes.swarm === null) continue;
        const decoded = parseSwarmSnapshot(changes.swarm);
        if (decoded !== null) return decoded;
      } else if (patch.op === 'session') {
        const sess = obj(patch.session);
        if (sess === undefined || sess.swarm === undefined || sess.swarm === null) continue;
        const decoded = parseSwarmSnapshot(sess.swarm);
        if (decoded !== null) return decoded;
      }
    }
    return null;
  }
  if (eventType === 'swarm.changed' || eventType === 'swarm.snapshot') {
    const sid = str(o.sessionId);
    if (sid.length > 0 && sid !== watchRawSessionId) return null;
    return parseSwarmSnapshot(o.swarm ?? o.snapshot ?? o);
  }
  return null;
}

// MARK: - Member Session Resolution, Sidebar Rows & Pending Approval Extraction

function qualifyFullSessionId(hostId: string, rawOrFullId: string): string {
  if (rawOrFullId.length === 0) return '';
  if (hostId.length === 0 || rawOrFullId.startsWith(`${hostId}/`)) return rawOrFullId;
  return `${hostId}/${rawOrFullId}`;
}

function normalizeMemberTitleKey(raw: string | undefined): string {
  return (raw ?? '').trim().replace(/^@+/, '').toLowerCase();
}

/** Resolves a Swarm member's full Kettu session ID (`hostId/rawId`) across loaded host sessions. */
export function resolveSwarmMemberSessionId(
  member: SwarmMember,
  hostId: string,
  coordinatorFullSessionId: string,
  hostSessions: ReadonlyArray<SessionSummary>,
): string | null {
  if (member.role === 'coordinator') return coordinatorFullSessionId;
  const byId = new Map<string, SessionSummary>();
  for (let i = 0; i < hostSessions.length; i++) {
    byId.set(hostSessions[i].id, hostSessions[i]);
  }
  if (member.sessionId !== undefined && member.sessionId.length > 0) {
    const full = qualifyFullSessionId(hostId, member.sessionId);
    if (byId.has(full)) return full;
  }
  if (member.conversationId.length > 0) {
    for (let i = 0; i < hostSessions.length; i++) {
      const s = hostSessions[i];
      if (s.acpSessionId !== undefined && s.acpSessionId === member.conversationId) {
        return s.id;
      }
    }
  }
  const coordRawId = rawSessionIdOf(coordinatorFullSessionId);
  const normalizedName = member.name.trim().toLowerCase();
  for (let i = 0; i < hostSessions.length; i++) {
    const s = hostSessions[i];
    if (s.origin !== 'subagent') continue;
    const pRaw = s.parentId !== undefined ? rawSessionIdOf(s.parentId) : '';
    if (pRaw !== coordRawId) continue;
    if (normalizeMemberTitleKey(s.title) === normalizedName) {
      return s.id;
    }
  }
  if (member.sessionId !== undefined && member.sessionId.length > 0) {
    return qualifyFullSessionId(hostId, member.sessionId);
  }
  return null;
}

/**
 * Derives Swarm member rows shown underneath a Coordinator row in the session list.
 * Matches desktop `useSwarmSidebarMembers` color, working spinner, and amber needs-you semantics.
 */
export function deriveSwarmSidebarMembers(
  hasSwarm: boolean,
  snapshot: SwarmSnapshot | null,
  subagents: ReadonlyArray<SessionSummary>,
): SwarmSidebarMember[] {
  if (!hasSwarm) return [];

  const bySessionId = new Map<string, SessionSummary>();
  const byRawSessionId = new Map<string, SessionSummary>();
  const byConversationId = new Map<string, SessionSummary>();
  const byNormalizedName = new Map<string, SessionSummary>();
  for (let i = 0; i < subagents.length; i++) {
    const sub = subagents[i];
    bySessionId.set(sub.id, sub);
    byRawSessionId.set(rawSessionIdOf(sub.id), sub);
    if (sub.acpSessionId !== undefined && sub.acpSessionId.length > 0) {
      byConversationId.set(sub.acpSessionId, sub);
    }
    const norm = normalizeMemberTitleKey(sub.title);
    if (norm.length > 0 && !byNormalizedName.has(norm)) {
      byNormalizedName.set(norm, sub);
    }
  }

  if (snapshot !== null) {
    const liveMembers: SwarmMember[] = [];
    for (let i = 0; i < snapshot.members.length; i++) {
      if (snapshot.members[i].state !== 'killed') liveMembers.push(snapshot.members[i]);
    }
    const colors = assignSwarmMemberColors(liveMembers);
    const out: SwarmSidebarMember[] = [];
    for (let i = 0; i < liveMembers.length; i++) {
      const member = liveMembers[i];
      if (member.role === 'coordinator') continue;
      let matched: SessionSummary | undefined = undefined;
      if (member.sessionId !== undefined && member.sessionId.length > 0) {
        matched = bySessionId.get(member.sessionId) ?? byRawSessionId.get(rawSessionIdOf(member.sessionId));
      }
      if (matched === undefined && member.conversationId.length > 0) {
        matched = byConversationId.get(member.conversationId);
      }
      if (matched === undefined) {
        matched = byNormalizedName.get(normalizeMemberTitleKey(member.name));
      }
      const needsYou = matched !== undefined && (matched.pendingRequestCount > 0 || matched.phase === 'needs_you');
      const working = !needsYou && (member.state === 'working' || (matched !== undefined && isSessionRunning(matched)));
      out.push({
        name: member.name,
        colorKey: swarmMemberColorOf(colors, member.name),
        sessionId: matched?.id ?? member.sessionId ?? null,
        summary: matched ?? null,
        working,
        needsYou,
      });
    }
    return out;
  }

  const prefixed: SessionSummary[] = [];
  for (let i = 0; i < subagents.length; i++) {
    if (subagents[i].title.trim().startsWith('@')) prefixed.push(subagents[i]);
  }
  const candidates = prefixed.length > 0 ? prefixed : subagents;
  if (candidates.length === 0) return [];

  const colorInputs: SwarmColorMemberInput[] = [{ name: 'coordinator', role: 'coordinator' }];
  const names: string[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const cleaned = candidates[i].title.trim().replace(/^@+/, '');
    const name = cleaned.length > 0 ? cleaned : rawSessionIdOf(candidates[i].id);
    names.push(name);
    colorInputs.push({ name, role: 'worker' });
  }
  const colors = assignSwarmMemberColors(colorInputs);
  const out: SwarmSidebarMember[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const sub = candidates[i];
    const name = names[i];
    const needsYou = sub.pendingRequestCount > 0 || sub.phase === 'needs_you';
    out.push({
      name,
      colorKey: swarmMemberColorOf(colors, name),
      sessionId: sub.id,
      summary: sub,
      working: !needsYou && isSessionRunning(sub),
      needsYou,
    });
  }
  return out;
}

function pickAllowOptionId(options: ReadonlyArray<PermissionOption>): string | null {
  for (let i = 0; i < options.length; i++) {
    if (options[i].kind === 'allow_once' && options[i].takesNote !== true) return options[i].optionId;
  }
  return null;
}

function pickRejectOptionId(options: ReadonlyArray<PermissionOption>): string | null {
  for (let i = 0; i < options.length; i++) {
    if (options[i].kind === 'reject_once') return options[i].optionId;
  }
  for (let i = 0; i < options.length; i++) {
    if (options[i].kind === 'reject_always') return options[i].optionId;
  }
  return null;
}

/** Input binding pairing a Swarm member with its loaded session summary and pending open requests. */
export interface SwarmMemberApprovalSource {
  memberName: string;
  sessionId: string;
  summary: SessionSummary;
  requests: ReadonlyArray<OpenRequest>;
  askedAtByEntry?: Record<string, number>;
}

/**
 * Extracts `SwarmPendingApproval[]` from existing Kettu `OpenRequest` entries for Swarm member sessions.
 * Only members with an unanswered permission/request appear; `state: 'waiting'` never produces an approval.
 */
export function extractSwarmPendingApprovals(
  sources: ReadonlyArray<SwarmMemberApprovalSource>,
  fallbackTitle: string,
  shown: string = 'en',
): SwarmPendingApproval[] {
  const language = shown;
  const zh = shown.toLowerCase().startsWith('zh');
  const out: SwarmPendingApproval[] = [];
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    const hasPending = src.summary.pendingRequestCount > 0 || src.summary.phase === 'needs_you' || src.requests.length > 0;
    if (!hasPending) continue;

    let added = 0;
    for (let j = 0; j < src.requests.length; j++) {
      const req = src.requests[j];
      const entry = req.entry;
      const askedAt = (src.askedAtByEntry !== undefined ? src.askedAtByEntry[req.entryId] : undefined) ??
        entry?.createdAt ?? src.summary.updatedAt;
      if (req.kind === 'permission' && entry?.permission !== undefined) {
        const perm = entry.permission;
        const target = permissionTarget(perm);
        const rawToolName = entry.tool?.name?.trim() ?? '';
        const title = (externalApprovalTitle(perm) ?? permissionTitle(perm, language)).trim() ||
          (rawToolName.length > 0 ? displayYuyuToolTitle(rawToolName, zh, entry.tool?.category, entry.tool?.rawInput) : '') ||
          (entry.tool?.summary?.trim() ?? '') ||
          fallbackTitle;
        const notes = permissionNotes(perm, target);
        const noteLines = [notes.reason,
          notes.agentWords.length > 0 ? agentWordsText(notes.agentWords, zh) : '']
          .filter((part: string): boolean => part.length > 0);
        const rawDetail = [permissionTargetText(target, zh), ...noteLines].join('\n');
        const hasDiff = perm.diff !== undefined || (perm.diffs !== undefined && perm.diffs.length > 0);
        const rawTitle = perm.title.trim().length > 0 ? perm.title : (rawToolName || (entry.tool?.summary?.trim() ?? ''));
        const approval: SwarmPendingApproval = {
          memberName: src.memberName,
          sessionId: src.sessionId,
          entryId: req.entryId,
          requestId: perm.requestId,
          title,
          rawTitle,
          requestedAt: askedAt,
          // Without the whole request, when asked access or diffs are not shown here, on plans, or on
          // destructive commands, the button opens the session instead of approving in one tap.
          approveOptionId: perm.commandInput === undefined && !asksForAccess(perm) && !isDestructivePermission(perm) &&
            !isPlanApproval(perm) && perm.elicitation === undefined && !hasDiff && permissionArrivedWhole(perm)
            ? pickAllowOptionId(perm.options)
            : null,
          rejectOptionId: pickRejectOptionId(perm.options),
        };
        // A translated heading cannot stand in for a command that matched the original title.
        const repeatsTitle = rawDetail === perm.title && rawDetail === title && visibleText(perm.title) === perm.title;
        if (rawDetail.length > 0 && (!repeatsTitle || !permissionFitsLine(perm))) {
          approval.ask = rawDetail;
          if (target.toolLabel !== undefined) {
            approval.shownAsk = [permissionTargetText(target, zh, 'display'), ...noteLines].join('\n');
          }
        }
        out.push(approval);
        added++;
      } else {
        const rawFallbackTool = entry?.tool?.name?.trim() ?? '';
        const title = (entry?.permission !== undefined ? permissionTitle(entry.permission, language).trim() : '') ||
          (entry?.botWorkRequest !== undefined ? botWorkRequestTitle(entry.botWorkRequest, language).trim() : '') ||
          (rawFallbackTool.length > 0 ? displayYuyuToolTitle(rawFallbackTool, zh, entry?.tool?.category, entry?.tool?.rawInput) : '') ||
          entry?.tool?.summary?.trim() ||
          entry?.text?.trim() ||
          fallbackTitle;
        const rawTitle =
          (entry?.permission !== undefined && entry.permission.title.trim().length > 0 ? entry.permission.title : '') ||
          (entry?.botWorkRequest !== undefined && entry.botWorkRequest.toolTitle.trim().length > 0 ? entry.botWorkRequest.toolTitle : '') ||
          rawFallbackTool ||
          (entry?.tool?.summary?.trim() ?? '') ||
          (entry?.text?.trim() ?? '');
        out.push({
          memberName: src.memberName,
          sessionId: src.sessionId,
          entryId: req.entryId,
          requestId: null,
          title,
          rawTitle,
          requestedAt: askedAt,
          approveOptionId: null,
          rejectOptionId: null,
        });
        added++;
      }
    }
    if (added === 0) {
      const actDetail = src.summary.activity?.detail?.trim() ?? '';
      const rawTitle = actDetail.length > 0 ? actDetail : (src.summary.activity?.title ?? '');
      out.push({
        memberName: src.memberName,
        sessionId: src.sessionId,
        entryId: 'pending',
        requestId: null,
        title: yuyuActivityTitle(src.summary.activity, zh).trim() || fallbackTitle,
        rawTitle,
        requestedAt: src.summary.updatedAt,
        approveOptionId: null,
        rejectOptionId: null,
      });
    }
  }
  return out;
}

// MARK: - Board Focus Filter & Duration Formatting

/** Returns true when a board message involves the focused member (sender, recipient, or broadcast). */
export function swarmBoardMessageMatchesFocus(
  message: SwarmBoardMessage,
  focusAgent: string | null,
): boolean {
  if (focusAgent === null || focusAgent.length === 0) return true;
  if (message.from === focusAgent) return true;
  if (Array.isArray(message.to)) {
    return message.to.includes(focusAgent) || (message.to.includes('all') && message.from !== focusAgent);
  }
  return message.to === focusAgent || (message.to === 'all' && message.from !== focusAgent);
}

/** Formats a duration in ms compactly (`<1m`, `3m`, `1h 5m`, `2h`). */
export function formatSwarmDuration(durationMs: number): string {
  const safe = Math.max(0, durationMs);
  const mins = Math.round(safe / 60_000);
  if (mins <= 0) return '<1m';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
}

// MARK: - Coordinator Composer Prefills & Direct Message Wire Params

export function swarmSwitchModelPrompt(memberName: string, language: string = 'en'): string {
  if (language.toLowerCase().startsWith('zh')) {
    return `请把 @${memberName} 切换到其他模型，并告诉我目前有哪些可用模型。`;
  }
  return `Switch @${memberName} to another model and let me know which models are available.`;
}

export function swarmRemoveMemberPrompt(memberName: string, language: string = 'en'): string {
  if (language.toLowerCase().startsWith('zh')) {
    return `请把 @${memberName} 未完成的工作收尾后将其移出协作群，并清理它的工作区。`;
  }
  return `Remove @${memberName} from the swarm once any unfinished work is landed, and clean up its workspace.`;
}

export function buildSessionsSnapshotParams(rawSessionId: string): Object {
  return { sessionId: rawSessionId };
}

export function buildSwarmDirectMessageParams(rawMemberSessionId: string, text: string, requestId: string): Object {
  return {
    sessionId: rawMemberSessionId,
    content: [{ type: 'text', text: text.trim() }],
    requestId,
  };
}
