// Harness-agnostic Swarm collaboration data model and pure derivation helpers.
// Strict ArkTS-compatible TypeScript with zero Node.js or DOM globals.

/** Default shared message board channel name. */
export const DEFAULT_SWARM_CHANNEL: string = 'general';

/** Semantic role of a Swarm member. */
export type SwarmMemberRole = 'coordinator' | 'worker' | 'verifier' | 'monitor';

/** Semantic role of a non-coordinator Swarm worker. */
export type SwarmWorkerRole = 'worker' | 'verifier' | 'monitor';

/** Current runtime state of a Swarm member. */
export type SwarmMemberState = 'working' | 'waiting' | 'stopped' | 'killed';

/** Workspace isolation mode for a Swarm member. */
export type SwarmWorkspaceMode = 'inherit' | 'share' | 'branch';

/** Semantic kind of a shared board post. */
export type SwarmPostKind = 'brief' | 'done' | 'stall' | 'normal';

/** Overall Swarm status. */
export type SwarmStatus = 'active' | 'idle' | 'done';

/** Source of a Swarm snapshot: read-only disk watcher or ACP tool fallback. */
export type SwarmSource = 'disk' | 'acp_fallback';

/** Status of a Swarm workstream group. */
export type SwarmWorkstreamStatus = 'pending' | 'active' | 'done';

/** Semantic palette key for a Swarm member mark across lanes, board, and session list. */
export type SwarmMemberColorKey = 'blue' | 'purple' | 'green' | 'cyan' | 'pink';

/** Join-order color cycle for non-coordinator members (coordinator is fixed blue). */
export const SWARM_WORKER_COLOR_KEYS: ReadonlyArray<SwarmMemberColorKey> = [
  'purple',
  'green',
  'cyan',
  'pink',
];

/** Structured state of a single Swarm member. */
export interface SwarmMember {
  name: string;
  conversationId: string;
  sessionId?: string;
  role: SwarmMemberRole;
  state: SwarmMemberState;
  quotaPaused?: boolean;
  model: string | null;
  workspaceMode: SwarmWorkspaceMode;
  channels: string[];
  lastReadSeq: number;
  lastPostSeq: number;
  summary?: string;
}

/** Single post on the shared message board. */
export interface SwarmPost {
  seq: number;
  agent: string;
  text: string;
  time: string;
  kind: SwarmPostKind;
  channel: string;
  mentions: string[];
  refs: number[];
}

/** Workstream group inside a Swarm overview. */
export interface SwarmWorkstream {
  id: string;
  title: string;
  goal?: string;
  members: string[];
  doneCount: number;
  totalCount: number;
  status: SwarmWorkstreamStatus;
}

/** Top-level Swarm progress overview. */
export interface SwarmOverview {
  goal?: string;
  doneCount: number;
  totalCount: number;
  streams: SwarmWorkstream[];
}

/** Complete Swarm snapshot attached to the root coordinator session. */
export interface SwarmSnapshot {
  swarmId: string;
  title: string;
  status: SwarmStatus;
  createdAt: string | null;
  source: SwarmSource;
  members: SwarmMember[];
  posts: SwarmPost[];
  channels: string[];
  overview: SwarmOverview;
}

/** Latest post preview carried on a lightweight Swarm badge summary. */
export interface SwarmBadgeLatestPost {
  seq: number;
  agent: string;
  preview: string;
}

/** Lightweight Swarm badge summary carried on session summaries. */
export interface SwarmBadgeSummary {
  title: string;
  activeCount: number;
  totalCount: number;
  postCount: number;
  waitingApprovalCount: number;
  latestPost?: SwarmBadgeLatestPost;
}

/** Swarm membership metadata attached to a worker subagent session. */
export interface SwarmMemberInfo {
  coordinatorSessionId: string;
  name: string;
  role: SwarmWorkerRole;
  model: string | null;
  workspaceMode: SwarmWorkspaceMode;
  killed: boolean;
  directPromptable: boolean;
}

/** Goal object format supported by explicit overview files. */
export interface SwarmExplicitGoalObject {
  title?: string;
  line?: string;
}

/** Explicit workstream definition supported by plan/overview files. */
export interface SwarmExplicitGroup {
  id?: string;
  title?: string;
  goal?: string;
  tasks?: ReadonlyArray<string>;
  members?: ReadonlyArray<string>;
}

/** Optional explicit overview input from plan/overview/pane files. */
export interface SwarmExplicitOverview {
  goal?: string | SwarmExplicitGoalObject | null;
  tasks?: Record<string, string> | null;
  threads?: ReadonlyArray<SwarmExplicitGroup> | null;
  streams?: ReadonlyArray<SwarmExplicitGroup> | null;
}

/** Pending approval request owned by a Swarm member's session. */
export interface SwarmPendingApproval {
  memberName: string;
  sessionId: string;
  entryId: string;
  requestId: string | null;
  title: string;
  /** Unbranded original title or activity text used for list keys; never drawn. */
  rawTitle?: string;
  /** Raw text binds the expanded state and decides whether the whole request fits. */
  ask?: string;
  shownAsk?: string;
  requestedAt: number;
  approveOptionId?: string | null;
  rejectOptionId?: string | null;
}

/** Block status on the Swarm member lanes timeline. */
export type SwarmLaneTaskStatus = 'done' | 'running' | 'waiting' | 'failed';

/** Member lane descriptor with deterministic color key. */
export interface SwarmLaneAgent {
  id: string;
  name: string;
  role: SwarmMemberRole;
  model?: string;
  colorKey: SwarmMemberColorKey;
}

/** Single work stretch block derived for a member's lane. */
export interface SwarmLaneTask {
  id: string;
  agentId: string;
  title: string;
  /** Unbranded original title or activity text used for list keys; never drawn. */
  rawTitle?: string;
  status: SwarmLaneTaskStatus;
  start: number;
  end?: number;
  handoffTo?: string | string[];
  ask?: string;
  summary?: string[];
  postSeq?: number;
  approval?: SwarmPendingApproval;
}

/** Complete derived lanes model shared by the Swarm panel and top-bar counts. */
export interface SwarmLanesResult {
  agents: SwarmLaneAgent[];
  tasks: SwarmLaneTask[];
  workingCount: number;
  needsYouCount: number;
  startedAt: number;
  latestActivityAt: number;
  now: number;
}

/** Shared working and needs-you activity counts. */
export interface SwarmActivityCounts {
  workingCount: number;
  needsYouCount: number;
}

/** Optional per-member timing hints for `deriveSwarmLanes`. */
export interface SwarmLanesOptions {
  memberTurnStartedAt?: Record<string, number>;
}

/** Minimal member identity needed to assign deterministic palette colors. */
export interface SwarmColorMemberInput {
  name: string;
  role: SwarmMemberRole;
}

/** Minimal timeline bounds needed to compute the lanes window span. */
export interface SwarmTimelineBounds {
  startedAt: number;
  now: number;
}

/** Board message semantic kind. */
export type SwarmBoardMessageKind = 'ask' | 'reply' | 'handoff' | 'share' | 'question' | 'spawn';

/** Derived board message entry. */
export interface SwarmBoardMessage {
  id: string;
  seq: number;
  channel: string;
  from: string;
  to: string | string[];
  kind: SwarmBoardMessageKind;
  text: string;
  at?: string;
  replyTo?: string;
}

const PREVIEW_MAX_CHARS: number = 120;
const MINUTE_MS: number = 60_000;
export const SWARM_PANEL_SPAN_MS: number = 12 * MINUTE_MS;
export const SWARM_MAX_MIN_SPAN_MS: number = 10 * MINUTE_MS;
export const SWARM_MAX_MAX_SPAN_MS: number = 120 * MINUTE_MS;
const UNPROMPTED_FALLBACK_MS: number = MINUTE_MS;
const HANDOFF_CLOCK_SLACK_MS: number = 1_000;
const MAX_TOOLTIP_SUMMARY_LINES: number = 3;

const DONE_TAG_RE: RegExp = /\[done\]/i;
const STALL_TAG_RE: RegExp = /\[stall(?:ed)?\]/i;
const SHARD_NAME_RE: RegExp = /^(.+)-([1-9]\d*)$/;

interface FenceState {
  char: '`' | '~';
  length: number;
}

interface ShardGroupBucket {
  title: string;
  members: string[];
}

interface TimedPost {
  post: SwarmPost;
  agentKey: string;
  ts: number;
}

interface InternalTask {
  id: string;
  agentId: string;
  agentKey: string;
  title: string;
  rawTitle?: string;
  status: SwarmLaneTaskStatus;
  start: number;
  end?: number;
  handoffTo?: string | string[];
  ask?: string;
  summary?: string[];
  postSeq?: number;
  approval?: SwarmPendingApproval;
  endPost?: TimedPost;
}

interface OpenStallState {
  tp: TimedPost;
  task: InternalTask;
}

function isAlphaNumCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
}

function isIdentCharCode(code: number): boolean {
  return isAlphaNumCode(code) || code === 95 || code === 45; // _ -
}

function isWordCharCode(code: number): boolean {
  return isAlphaNumCode(code) || code === 95; // \w
}

function isMentionPrefixBlockedCode(code: number): boolean {
  return isAlphaNumCode(code) || code === 46 || code === 95 || code === 37 || code === 43 || code === 45; // . _ % + -
}

function isRefPrefixBlockedCode(code: number): boolean {
  return isAlphaNumCode(code) || code === 95 || code === 38 || code === 35 || code === 47 || code === 64; // _ & # / @
}

function isSpaceCharCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

function findClosingTicks(line: string, from: number, count: number): number {
  let i = from;
  while (i < line.length) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    let len = 1;
    while (i + len < line.length && line[i + len] === '`') len++;
    if (len === count) return i;
    i += len;
  }
  return -1;
}

function stripInlineCode(line: string): string {
  if (!line.includes('`')) return line;
  let result = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '`') {
      result += line[i];
      i++;
      continue;
    }
    let ticks = 1;
    while (i + ticks < line.length && line[i + ticks] === '`') ticks++;
    const close = findClosingTicks(line, i + ticks, ticks);
    if (close === -1) {
      result += line.slice(i, i + ticks);
      i += ticks;
    } else {
      result += ' ';
      i = close + ticks;
    }
  }
  return result;
}

function stripMarkdownCode(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let fence: FenceState | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence === null) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (open !== null) {
        const marker = open[1];
        const info = open[2] ?? '';
        if (!(marker[0] === '`' && info.includes('`'))) {
          fence = { char: marker[0] === '~' ? '~' : '`', length: marker.length };
          out.push('');
          continue;
        }
      }
      out.push(stripInlineCode(line));
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close !== null && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null;
      }
      out.push('');
    }
  }
  return out.join('\n');
}

/** Normalizes a workspace mode string, falling back to `'inherit'`. */
export function normalizeSwarmWorkspaceMode(value: unknown): SwarmWorkspaceMode {
  if (typeof value !== 'string') return 'inherit';
  const normalized = value.trim().toLowerCase();
  if (normalized === 'share' || normalized === 'branch') return normalized;
  return 'inherit';
}

/** Infers a Swarm member's semantic role from its name and optional explicit role. */
export function inferSwarmMemberRole(name: string, explicitRole?: string | null): SwarmMemberRole {
  const rawRole = typeof explicitRole === 'string' ? explicitRole.trim().toLowerCase() : '';
  if (rawRole === 'coordinator') return 'coordinator';
  if (rawRole === 'verifier') return 'verifier';
  if (rawRole === 'monitor') return 'monitor';

  const normalized = name.trim().toLowerCase();
  if (normalized === 'coordinator' || /^coordinator(?:[-_]\d+)?$/.test(normalized)) {
    return 'coordinator';
  }
  if (normalized === 'verifier' || /(?:^|[-_])verifier(?:[-_]\d+)?$/.test(normalized)) {
    return 'verifier';
  }
  if (
    normalized === 'monitor' ||
    /^monitor(?:[-_].+)$/.test(normalized) ||
    /(?:^|[-_])monitor(?:[-_]\d+)?$/.test(normalized)
  ) {
    return 'monitor';
  }
  return 'worker';
}

/** Infers a non-coordinator worker role, never returning `'coordinator'`. */
export function inferSwarmWorkerRole(name: string, explicitRole?: string | null): SwarmWorkerRole {
  const role = inferSwarmMemberRole(name, explicitRole);
  return role === 'coordinator' ? 'worker' : role;
}

/**
 * Extracts `@mention` targets outside fenced and inline code, ignoring emails and scoped packages.
 * Returns lowercased targets (`all`, member name, or `#channel`) deduplicated in appearance order.
 */
export function parseSwarmMentions(text: string): string[] {
  if (!text.includes('@')) return [];
  const cleaned = stripMarkdownCode(text);
  const seen = new Set<string>();
  const out: string[] = [];

  let i = 0;
  while (i < cleaned.length) {
    if (cleaned.charCodeAt(i) !== 64) { // '@'
      i++;
      continue;
    }
    if (i > 0 && isMentionPrefixBlockedCode(cleaned.charCodeAt(i - 1))) {
      i++;
      continue;
    }
    let j = i + 1;
    const hasHash = j < cleaned.length && cleaned.charCodeAt(j) === 35; // '#'
    if (hasHash) j++;
    if (j >= cleaned.length || !isAlphaNumCode(cleaned.charCodeAt(j))) {
      i++;
      continue;
    }
    const nameStart = j;
    j++;
    const maxEnd = Math.min(cleaned.length, nameStart + 64);
    while (j < maxEnd && isIdentCharCode(cleaned.charCodeAt(j))) {
      j++;
    }
    if (j < cleaned.length) {
      const nextCode = cleaned.charCodeAt(j);
      if (isIdentCharCode(nextCode) || nextCode === 47) { // '/'
        i = j;
        continue;
      }
    }
    const target = cleaned.slice(i + 1, j).toLowerCase();
    if (!seen.has(target)) {
      seen.add(target);
      out.push(target);
    }
    i = j;
  }
  return out;
}

/**
 * Extracts positive integer `#seq` post references outside fenced and inline code,
 * ignoring hex colors, HTML entities, URL anchors, and `@#channel` mentions.
 */
export function parseSwarmRefs(text: string): number[] {
  if (!text.includes('#')) return [];
  const cleaned = stripMarkdownCode(text);
  const seen = new Set<number>();
  const out: number[] = [];

  let i = 0;
  while (i < cleaned.length) {
    if (cleaned.charCodeAt(i) !== 35) { // '#'
      i++;
      continue;
    }
    if (i > 0 && isRefPrefixBlockedCode(cleaned.charCodeAt(i - 1))) {
      i++;
      continue;
    }
    let j = i + 1;
    if (j >= cleaned.length) break;
    const firstDigit = cleaned.charCodeAt(j);
    if (firstDigit < 49 || firstDigit > 57) { // '1'..'9'
      i++;
      continue;
    }
    const numStart = j;
    j++;
    const maxEnd = Math.min(cleaned.length, numStart + 7);
    while (j < maxEnd) {
      const code = cleaned.charCodeAt(j);
      if (code < 48 || code > 57) break;
      j++;
    }
    if (j < cleaned.length && isWordCharCode(cleaned.charCodeAt(j))) {
      i = j;
      continue;
    }
    const seq = Number.parseInt(cleaned.slice(numStart, j), 10);
    if (Number.isSafeInteger(seq) && seq > 0 && !seen.has(seq)) {
      seen.add(seq);
      out.push(seq);
    }
    i = j;
  }
  return out;
}

/** Infers post kind from explicit kind or non-code `[done]` / `[stall]` tags. */
export function inferSwarmPostKind(text: string, explicitKind?: string | null): SwarmPostKind {
  const normalized = typeof explicitKind === 'string' ? explicitKind.trim().toLowerCase() : '';
  if (normalized === 'brief' || normalized === 'done' || normalized === 'stall') {
    return normalized;
  }
  const cleaned = stripMarkdownCode(text);
  const doneMatch = DONE_TAG_RE.exec(cleaned);
  const stallMatch = STALL_TAG_RE.exec(cleaned);
  if (doneMatch !== null && stallMatch !== null) {
    return doneMatch.index <= stallMatch.index ? 'done' : 'stall';
  }
  if (doneMatch !== null) return 'done';
  if (stallMatch !== null) return 'stall';
  return 'normal';
}

function formatExplicitGoal(goal: string | SwarmExplicitGoalObject | null | undefined): string | undefined {
  if (goal === undefined || goal === null) return undefined;
  if (typeof goal === 'string') {
    const trimmed = goal.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  const title = typeof goal.title === 'string' ? goal.title.trim() : '';
  const line = typeof goal.line === 'string' ? goal.line.trim() : '';
  if (title.length > 0 && line.length > 0) return `${title} \u2014 ${line}`;
  if (title.length > 0) return title;
  if (line.length > 0) return line;
  return undefined;
}

function buildDoneMemberSet(
  members: ReadonlyArray<SwarmMember>,
  posts: ReadonlyArray<SwarmPost>,
): Set<string> {
  const memberByName = new Map<string, SwarmMember>();
  for (let i = 0; i < members.length; i++) {
    memberByName.set(members[i].name, members[i]);
  }
  const latestSignal = new Map<string, SwarmPostKind>();
  const sorted = posts.slice().sort((a: SwarmPost, b: SwarmPost): number => a.seq - b.seq);
  for (let i = 0; i < sorted.length; i++) {
    const post = sorted[i];
    if (post.kind === 'done' || post.kind === 'stall') {
      latestSignal.set(post.agent, post.kind);
    }
  }
  const done = new Set<string>();
  latestSignal.forEach((kind: SwarmPostKind, name: string): void => {
    if (kind !== 'done') return;
    const member = memberByName.get(name);
    if (member !== undefined && member.state === 'working') return;
    done.add(name);
  });
  return done;
}

function buildWorkstream(
  id: string,
  title: string,
  memberNames: ReadonlyArray<string>,
  memberByName: Map<string, SwarmMember>,
  doneSet: Set<string>,
  goal?: string,
): SwarmWorkstream {
  const uniqueMembers: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < memberNames.length; i++) {
    const name = memberNames[i].trim();
    if (name.length === 0 || seen.has(name)) continue;
    seen.add(name);
    uniqueMembers.push(name);
  }
  let doneCount = 0;
  let anyWorking = false;
  let anyPosted = false;
  for (let i = 0; i < uniqueMembers.length; i++) {
    const name = uniqueMembers[i];
    if (doneSet.has(name)) doneCount++;
    const member = memberByName.get(name);
    if (member !== undefined && member.state === 'working') anyWorking = true;
    if (member !== undefined && member.lastPostSeq > 0) anyPosted = true;
  }
  const totalCount = uniqueMembers.length;
  const status: SwarmWorkstreamStatus =
    totalCount > 0 && doneCount >= totalCount
      ? 'done'
      : (anyWorking || doneCount > 0 || anyPosted ? 'active' : 'pending');
  const out: SwarmWorkstream = {
    id,
    title,
    members: uniqueMembers,
    doneCount,
    totalCount,
    status,
  };
  if (goal !== undefined && goal.length > 0) {
    out.goal = goal;
  }
  return out;
}

/** Derives `SwarmOverview` from members, board posts, and optional explicit overview metadata. */
export function deriveSwarmOverview(
  members: ReadonlyArray<SwarmMember>,
  posts: ReadonlyArray<SwarmPost>,
  explicit?: SwarmExplicitOverview | null,
): SwarmOverview {
  const memberByName = new Map<string, SwarmMember>();
  for (let i = 0; i < members.length; i++) {
    memberByName.set(members[i].name, members[i]);
  }
  const doneSet = buildDoneMemberSet(members, posts);
  const workers: SwarmMember[] = [];
  for (let i = 0; i < members.length; i++) {
    if (members[i].role !== 'coordinator') workers.push(members[i]);
  }
  const countedWorkers: SwarmMember[] = [];
  for (let i = 0; i < workers.length; i++) {
    if (workers[i].state !== 'killed' || doneSet.has(workers[i].name)) {
      countedWorkers.push(workers[i]);
    }
  }
  const effectiveWorkers = countedWorkers.length > 0 ? countedWorkers : workers;

  const goal = formatExplicitGoal(explicit !== undefined && explicit !== null ? explicit.goal : undefined);
  const rawGroups: ReadonlyArray<SwarmExplicitGroup> | null =
    explicit !== undefined && explicit !== null && explicit.streams !== undefined && explicit.streams !== null && explicit.streams.length > 0
      ? explicit.streams
      : (explicit !== undefined && explicit !== null && explicit.threads !== undefined && explicit.threads !== null && explicit.threads.length > 0
        ? explicit.threads
        : null);

  const streams: SwarmWorkstream[] = [];
  if (rawGroups !== null && rawGroups.length > 0) {
    const covered = new Set<string>();
    for (let index = 0; index < rawGroups.length; index++) {
      const group = rawGroups[index];
      const sourceNames = group.members ?? group.tasks ?? [];
      const groupMembers: string[] = [];
      for (let j = 0; j < sourceNames.length; j++) {
        const rawName = sourceNames[j];
        if (typeof rawName === 'string' && rawName.trim().length > 0) {
          groupMembers.push(rawName);
          covered.add(rawName);
        }
      }
      const id = typeof group.id === 'string' && group.id.trim().length > 0
        ? group.id.trim()
        : `stream-${index + 1}`;
      const title = typeof group.title === 'string' && group.title.trim().length > 0
        ? group.title.trim()
        : id;
      const streamGoal = typeof group.goal === 'string' && group.goal.trim().length > 0
        ? group.goal.trim()
        : undefined;
      streams.push(buildWorkstream(id, title, groupMembers, memberByName, doneSet, streamGoal));
    }
    const extras: string[] = [];
    for (let i = 0; i < effectiveWorkers.length; i++) {
      if (!covered.has(effectiveWorkers[i].name)) extras.push(effectiveWorkers[i].name);
    }
    if (extras.length > 0) {
      streams.push(buildWorkstream('other', 'Other', extras, memberByName, doneSet));
    }
  } else {
    const groups = new Map<string, ShardGroupBucket>();
    const shardBuckets = new Map<string, string[]>();
    for (let i = 0; i < effectiveWorkers.length; i++) {
      const worker = effectiveWorkers[i];
      const match = SHARD_NAME_RE.exec(worker.name);
      if (match === null) continue;
      const base = match[1];
      const list = shardBuckets.get(base) ?? [];
      list.push(worker.name);
      shardBuckets.set(base, list);
    }
    const explicitTasks = explicit !== undefined && explicit !== null ? explicit.tasks : undefined;
    for (let i = 0; i < effectiveWorkers.length; i++) {
      const worker = effectiveWorkers[i];
      const match = SHARD_NAME_RE.exec(worker.name);
      const baseBucket = match !== null ? shardBuckets.get(match[1]) : undefined;
      const base = match !== null && baseBucket !== undefined && baseBucket.length > 1 ? match[1] : null;
      const key = base ?? worker.name;
      const rawTaskTitle = explicitTasks !== undefined && explicitTasks !== null ? explicitTasks[worker.name] : undefined;
      const taskTitle = typeof rawTaskTitle === 'string' && rawTaskTitle.trim().length > 0 ? rawTaskTitle.trim() : undefined;
      const existing = groups.get(key);
      if (existing !== undefined) {
        existing.members.push(worker.name);
      } else {
        const summaryTitle = worker.summary !== undefined && worker.summary.trim().length > 0
          ? worker.summary.trim()
          : undefined;
        groups.set(key, {
          title: base ?? taskTitle ?? summaryTitle ?? worker.name,
          members: [worker.name],
        });
      }
    }
    groups.forEach((group: ShardGroupBucket, id: string): void => {
      streams.push(buildWorkstream(id, group.title, group.members, memberByName, doneSet));
    });
  }

  const trackedNames = new Set<string>();
  for (let i = 0; i < streams.length; i++) {
    const sm = streams[i].members;
    for (let j = 0; j < sm.length; j++) trackedNames.add(sm[j]);
  }
  if (trackedNames.size === 0) {
    for (let i = 0; i < effectiveWorkers.length; i++) trackedNames.add(effectiveWorkers[i].name);
  }
  let doneCount = 0;
  trackedNames.forEach((name: string): void => {
    if (doneSet.has(name)) doneCount++;
  });

  const result: SwarmOverview = {
    doneCount,
    totalCount: trackedNames.size,
    streams,
  };
  if (goal !== undefined) {
    result.goal = goal;
  }
  return result;
}

/** Derives overall Swarm status from member states and overview counts. */
export function deriveSwarmStatus(
  members: ReadonlyArray<SwarmMember>,
  overview: SwarmOverview,
  postCount: number = 0,
): SwarmStatus {
  for (let i = 0; i < members.length; i++) {
    if (members[i].state === 'working') return 'active';
  }
  if (overview.totalCount > 0 && overview.doneCount >= overview.totalCount) return 'done';
  let workerCount = 0;
  let allKilled = true;
  for (let i = 0; i < members.length; i++) {
    if (members[i].role === 'coordinator') continue;
    workerCount++;
    if (members[i].state !== 'killed') allKilled = false;
  }
  if (workerCount > 0 && allKilled) return 'done';
  if (members.length === 0 && postCount === 0) return 'idle';
  return 'idle';
}

/** Formats a single-line post preview clamped to 120 Unicode code points. */
export function formatSwarmPostPreview(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(collapsed);
  if (chars.length <= PREVIEW_MAX_CHARS) return collapsed;
  return chars.slice(0, PREVIEW_MAX_CHARS).join('').trimEnd() + '\u2026';
}

/** Derives a lightweight badge summary from a complete `SwarmSnapshot`. */
export function deriveSwarmBadgeSummary(
  snapshot: SwarmSnapshot,
  waitingApprovalCount: number = 0,
): SwarmBadgeSummary {
  let activeCount = 0;
  let totalCount = 0;
  for (let i = 0; i < snapshot.members.length; i++) {
    const member = snapshot.members[i];
    if (member.state === 'killed') continue;
    totalCount++;
    if (member.state === 'working') activeCount++;
  }
  let latest: SwarmPost | undefined = undefined;
  for (let i = 0; i < snapshot.posts.length; i++) {
    const post = snapshot.posts[i];
    if (latest === undefined || post.seq >= latest.seq) {
      latest = post;
    }
  }
  const summary: SwarmBadgeSummary = {
    title: snapshot.title,
    activeCount,
    totalCount,
    postCount: snapshot.posts.length,
    waitingApprovalCount:
      Number.isFinite(waitingApprovalCount) && waitingApprovalCount > 0
        ? Math.floor(waitingApprovalCount)
        : 0,
  };
  if (latest !== undefined) {
    summary.latestPost = {
      seq: latest.seq,
      agent: latest.agent,
      preview: formatSwarmPostPreview(latest.text),
    };
  }
  return summary;
}

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as RawRecord;
  }
  return null;
}

function isMemberRole(value: unknown): boolean {
  return value === 'coordinator' || value === 'worker' || value === 'verifier' || value === 'monitor';
}

function isWorkerRole(value: unknown): boolean {
  return value === 'worker' || value === 'verifier' || value === 'monitor';
}

function isMemberState(value: unknown): boolean {
  return value === 'working' || value === 'waiting' || value === 'stopped' || value === 'killed';
}

function isWorkspaceMode(value: unknown): boolean {
  return value === 'inherit' || value === 'share' || value === 'branch';
}

function isPostKind(value: unknown): boolean {
  return value === 'brief' || value === 'done' || value === 'stall' || value === 'normal';
}

function isStringArray(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== 'string') return false;
  }
  return true;
}

function isPositiveIntArray(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item <= 0) return false;
  }
  return true;
}

/** Validates a wire or persisted `SwarmMemberInfo` payload. */
export function isSwarmMemberInfo(value: unknown): boolean {
  const o = asRecord(value);
  if (o === null) return false;
  return (
    typeof o['coordinatorSessionId'] === 'string' &&
    (o['coordinatorSessionId'] as string).length > 0 &&
    typeof o['name'] === 'string' &&
    (o['name'] as string).length > 0 &&
    isWorkerRole(o['role']) &&
    (o['model'] === null || typeof o['model'] === 'string') &&
    isWorkspaceMode(o['workspaceMode']) &&
    typeof o['killed'] === 'boolean' &&
    typeof o['directPromptable'] === 'boolean'
  );
}

function isSwarmMember(value: unknown): boolean {
  const o = asRecord(value);
  if (o === null) return false;
  return (
    typeof o['name'] === 'string' &&
    (o['name'] as string).length > 0 &&
    typeof o['conversationId'] === 'string' &&
    (o['sessionId'] === undefined || typeof o['sessionId'] === 'string') &&
    isMemberRole(o['role']) &&
    isMemberState(o['state']) &&
    (o['quotaPaused'] === undefined || typeof o['quotaPaused'] === 'boolean') &&
    (o['model'] === null || typeof o['model'] === 'string') &&
    isWorkspaceMode(o['workspaceMode']) &&
    isStringArray(o['channels']) &&
    typeof o['lastReadSeq'] === 'number' &&
    Number.isFinite(o['lastReadSeq'] as number) &&
    typeof o['lastPostSeq'] === 'number' &&
    Number.isFinite(o['lastPostSeq'] as number) &&
    (o['summary'] === undefined || typeof o['summary'] === 'string')
  );
}

function isSwarmPost(value: unknown): boolean {
  const o = asRecord(value);
  if (o === null) return false;
  return (
    typeof o['seq'] === 'number' &&
    Number.isSafeInteger(o['seq'] as number) &&
    (o['seq'] as number) > 0 &&
    typeof o['agent'] === 'string' &&
    typeof o['text'] === 'string' &&
    typeof o['time'] === 'string' &&
    isPostKind(o['kind']) &&
    typeof o['channel'] === 'string' &&
    isStringArray(o['mentions']) &&
    isPositiveIntArray(o['refs'])
  );
}

function isSwarmWorkstream(value: unknown): boolean {
  const o = asRecord(value);
  if (o === null) return false;
  const st = o['status'];
  return (
    typeof o['id'] === 'string' &&
    typeof o['title'] === 'string' &&
    (o['goal'] === undefined || typeof o['goal'] === 'string') &&
    isStringArray(o['members']) &&
    typeof o['doneCount'] === 'number' &&
    Number.isFinite(o['doneCount'] as number) &&
    typeof o['totalCount'] === 'number' &&
    Number.isFinite(o['totalCount'] as number) &&
    (st === 'pending' || st === 'active' || st === 'done')
  );
}

/** Validates a persisted or wire `SwarmSnapshot` payload. */
export function isSwarmSnapshot(value: unknown): boolean {
  const o = asRecord(value);
  if (o === null) return false;
  const overview = asRecord(o['overview']);
  if (overview === null) return false;
  const status = o['status'];
  const source = o['source'];
  const members = o['members'];
  const posts = o['posts'];
  const streams = overview['streams'];
  if (!Array.isArray(members) || !Array.isArray(posts) || !Array.isArray(streams)) return false;
  for (let i = 0; i < members.length; i++) {
    if (!isSwarmMember(members[i])) return false;
  }
  for (let i = 0; i < posts.length; i++) {
    if (!isSwarmPost(posts[i])) return false;
  }
  for (let i = 0; i < streams.length; i++) {
    if (!isSwarmWorkstream(streams[i])) return false;
  }
  return (
    typeof o['swarmId'] === 'string' &&
    (o['swarmId'] as string).length > 0 &&
    typeof o['title'] === 'string' &&
    (status === 'active' || status === 'idle' || status === 'done') &&
    (o['createdAt'] === null || typeof o['createdAt'] === 'string') &&
    (source === 'disk' || source === 'acp_fallback') &&
    isStringArray(o['channels']) &&
    (overview['goal'] === undefined || typeof overview['goal'] === 'string') &&
    typeof overview['doneCount'] === 'number' &&
    Number.isFinite(overview['doneCount'] as number) &&
    typeof overview['totalCount'] === 'number' &&
    Number.isFinite(overview['totalCount'] as number)
  );
}

/* ==================== Member Palette, Lanes & Board Derivation ==================== */

/**
 * Assigns each member a stable color key keyed by lowercased member name:
 * coordinator is fixed blue; other members cycle purple -> green -> cyan -> pink in join order.
 */
export function assignSwarmMemberColors(
  members: ReadonlyArray<SwarmColorMemberInput>,
): Record<string, SwarmMemberColorKey> {
  const colors: Record<string, SwarmMemberColorKey> = {};
  let workerIndex = 0;
  for (let i = 0; i < members.length; i++) {
    const member = members[i];
    const key = member.name.trim().toLowerCase();
    if (key.length === 0 || colors[key] !== undefined) continue;
    if (member.role === 'coordinator') {
      colors[key] = 'blue';
    } else {
      colors[key] = SWARM_WORKER_COLOR_KEYS[workerIndex % SWARM_WORKER_COLOR_KEYS.length];
      workerIndex++;
    }
  }
  return colors;
}

/** Looks up a member's color key from an assignment map, falling back to purple. */
export function swarmMemberColorOf(
  colors: Record<string, SwarmMemberColorKey>,
  name: string,
): SwarmMemberColorKey {
  const found = colors[name.trim().toLowerCase()];
  return found !== undefined ? found : 'purple';
}

/** Returns the first letter or digit of a member name (ignoring leading `@`), uppercased. */
export function swarmMemberInitial(name: string): string {
  const cleaned = name.trim().replace(/^@+/, '');
  const chars = Array.from(cleaned);
  for (let i = 0; i < chars.length; i++) {
    if (/[\p{L}\p{N}]/u.test(chars[i])) {
      return chars[i].toUpperCase();
    }
  }
  return (chars.length > 0 ? chars[0] : '?').toUpperCase();
}

/**
 * Parses a Swarm timestamp (ISO-8601, `YYYY-MM-DD HH:MM:SS`, or local `HH:MM[:SS]`) into epoch ms.
 * Returns null when the input cannot be parsed.
 */
export function parseSwarmTimestamp(
  raw: string | null | undefined,
  referenceMs: number,
): number | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  const shortTime = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (shortTime !== null) {
    const hh = Number.parseInt(shortTime[1], 10);
    const mm = Number.parseInt(shortTime[2], 10);
    const ss = shortTime[3] !== undefined ? Number.parseInt(shortTime[3], 10) : 0;
    if (hh > 23 || mm > 59 || ss > 59) return null;
    const ref = new Date(referenceMs);
    const candidate = new Date(
      ref.getFullYear(),
      ref.getMonth(),
      ref.getDate(),
      hh,
      mm,
      ss,
    ).getTime();
    return candidate - referenceMs > 12 * 60 * MINUTE_MS
      ? candidate - 24 * 60 * MINUTE_MS
      : candidate;
  }

  let parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(trimmed)) {
    parsed = Date.parse(trimmed.replace(' ', 'T'));
  }
  return Number.isFinite(parsed) ? parsed : null;
}

function unwrapSingleEmphasis(line: string): string {
  let out = '';
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch !== '*' && ch !== '_') {
      out += ch;
      i++;
      continue;
    }
    const prevOk = i === 0 || !isWordCharCode(line.charCodeAt(i - 1));
    const nextOk = i + 1 < line.length && !isSpaceCharCode(line.charCodeAt(i + 1));
    if (!prevOk || !nextOk) {
      out += ch;
      i++;
      continue;
    }
    let close = -1;
    for (let j = i + 2; j < line.length; j++) {
      if (line[j] !== ch) continue;
      if (isSpaceCharCode(line.charCodeAt(j - 1))) continue;
      if (j + 1 < line.length && isWordCharCode(line.charCodeAt(j + 1))) continue;
      close = j;
      break;
    }
    if (close === -1) {
      out += ch;
      i++;
      continue;
    }
    out += line.slice(i + 1, close);
    i = close + 1;
  }
  return out;
}

function cleanMarkdownLine(rawLine: string): string {
  let line = rawLine.trim();
  if (line.length === 0) return '';
  if (/^(?:`{3,}|~{3,})/.test(line)) return '';
  line = line.replace(/^(?:>\s*)+/, '');
  line = line.replace(/^#{1,6}\s+/, '');
  line = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '');
  line = line.replace(/\[(?:done|stall(?:ed)?)\]/gi, ' ');
  line = line.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  line = line.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  line = line.replace(/`+([^`]+)`+/g, '$1');
  line = line.replace(/(\*\*|__|~~)(.*?)\1/g, '$2');
  line = unwrapSingleEmphasis(line);
  line = line.replace(/\s+/g, ' ').trim();
  line = line.replace(/^[:\-\u2014\u2013\u00b7]+\s*/, '').trim();
  return line;
}

/**
 * Extracts a block's title from a post or summary: the first non-empty line stripped of Markdown
 * syntax and `[done]` / `[stall]` tags.
 */
export function stripSwarmPostTitle(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const cleaned = cleanMarkdownLine(lines[i]);
    if (cleaned.length > 0) return cleaned;
  }
  return '';
}

function extractSwarmPostSummary(text: string): string[] | undefined {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let skippedTitle = false;
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cleaned = cleanMarkdownLine(lines[i]);
    if (cleaned.length === 0) continue;
    if (!skippedTitle) {
      skippedTitle = true;
      continue;
    }
    out.push(cleaned);
    if (out.length >= MAX_TOOLTIP_SUMMARY_LINES) break;
  }
  return out.length > 0 ? out : undefined;
}

function postTargetsMember(
  post: SwarmPost,
  memberKey: string,
  postBySeq: Map<number, SwarmPost>,
): boolean {
  if (post.agent.trim().toLowerCase() === memberKey) return false;
  for (let i = 0; i < post.mentions.length; i++) {
    const target = post.mentions[i].trim().toLowerCase();
    if (target === memberKey || target === 'all') return true;
  }
  for (let i = 0; i < post.refs.length; i++) {
    const refPost = postBySeq.get(post.refs[i]);
    if (refPost !== undefined && refPost.agent.trim().toLowerCase() === memberKey) return true;
  }
  return false;
}

/**
 * Counts active working members and pending approval ("needs you") members with the exact same
 * semantics used by the lanes header and the top-bar chip.
 * Members currently blocked on a pending approval count under `needsYouCount`, not `workingCount`.
 * A member's `state: 'waiting'` (idle on the board) never counts as `needsYouCount`.
 */
export function countSwarmActivity(
  snapshot: SwarmSnapshot | null,
  pendingApprovals: ReadonlyArray<SwarmPendingApproval>,
  badge?: SwarmBadgeSummary | null,
): SwarmActivityCounts {
  if (snapshot === null) {
    const needsYouCount = Math.max(pendingApprovals.length, badge?.waitingApprovalCount ?? 0);
    const rawActive = badge?.activeCount ?? 0;
    return {
      workingCount: Math.max(0, rawActive - needsYouCount),
      needsYouCount,
    };
  }

  const approvalMembers = new Set<string>();
  for (let i = 0; i < pendingApprovals.length; i++) {
    const key = pendingApprovals[i].memberName.trim().toLowerCase();
    if (key.length > 0) approvalMembers.add(key);
  }

  let workingCount = 0;
  let matchedApprovals = 0;
  for (let i = 0; i < snapshot.members.length; i++) {
    const member = snapshot.members[i];
    const key = member.name.trim().toLowerCase();
    if (approvalMembers.has(key)) {
      matchedApprovals++;
      continue;
    }
    if (member.state === 'working') {
      workingCount++;
    }
  }
  const unmatchedApprovals = Math.max(0, approvalMembers.size - matchedApprovals);
  return {
    workingCount,
    needsYouCount: matchedApprovals + unmatchedApprovals,
  };
}

/**
 * Computes the lanes time window span:
 * - Compact / side panel: fixed 12 minutes;
 * - Wide / maximized: covers runtime from `startedAt` to `now`, clamped to 10 minutes .. 2 hours.
 */
export function computeSwarmTimelineSpan(
  lanes: SwarmTimelineBounds,
  maximized: boolean,
): number {
  if (!maximized) return SWARM_PANEL_SPAN_MS;
  const runtime = Math.max(0, lanes.now - lanes.startedAt);
  const rounded = Math.ceil(runtime / MINUTE_MS) * MINUTE_MS;
  return Math.max(SWARM_MAX_MIN_SPAN_MS, Math.min(SWARM_MAX_MAX_SPAN_MS, rounded));
}

/**
 * Derives the Swarm member lanes timeline (agents, work blocks, handoff curves, and counts)
 * purely from `SwarmSnapshot`, per-member pending approval requests, and `now`.
 */
export function deriveSwarmLanes(
  snapshot: SwarmSnapshot,
  pendingApprovals: ReadonlyArray<SwarmPendingApproval>,
  now: number,
  options?: SwarmLanesOptions,
): SwarmLanesResult {
  const sortedPosts = snapshot.posts.slice().sort((a: SwarmPost, b: SwarmPost): number => a.seq - b.seq);
  const postBySeq = new Map<number, SwarmPost>();
  for (let i = 0; i < sortedPosts.length; i++) {
    postBySeq.set(sortedPosts[i].seq, sortedPosts[i]);
  }
  const createdAtMs = parseSwarmTimestamp(snapshot.createdAt, now);

  const timedPosts: TimedPost[] = [];
  let prevParsedTs: number | null = createdAtMs;
  for (let i = 0; i < sortedPosts.length; i++) {
    const post = sortedPosts[i];
    const parsed = parseSwarmTimestamp(post.time, now);
    const ts = parsed !== null ? parsed : (prevParsedTs !== null ? prevParsedTs : now - UNPROMPTED_FALLBACK_MS);
    prevParsedTs = ts;
    timedPosts.push({
      post,
      agentKey: post.agent.trim().toLowerCase(),
      ts,
    });
  }

  const approvalsByMember = new Map<string, SwarmPendingApproval[]>();
  for (let i = 0; i < pendingApprovals.length; i++) {
    const approval = pendingApprovals[i];
    const key = approval.memberName.trim().toLowerCase();
    if (key.length === 0) continue;
    const list = approvalsByMember.get(key) ?? [];
    list.push(approval);
    approvalsByMember.set(key, list);
  }
  approvalsByMember.forEach((list: SwarmPendingApproval[]): void => {
    list.sort((a: SwarmPendingApproval, b: SwarmPendingApproval): number => a.requestedAt - b.requestedAt);
  });

  const speakers = new Set<string>();
  for (let i = 0; i < timedPosts.length; i++) {
    speakers.add(timedPosts[i].agentKey);
  }
  const visibleMembers: SwarmMember[] = [];
  const seenKeys = new Set<string>();
  for (let i = 0; i < snapshot.members.length; i++) {
    const member = snapshot.members[i];
    const key = member.name.trim().toLowerCase();
    if (key.length === 0 || seenKeys.has(key)) continue;
    if (member.state === 'killed' && !speakers.has(key) && !approvalsByMember.has(key)) {
      continue;
    }
    seenKeys.add(key);
    visibleMembers.push(member);
  }
  approvalsByMember.forEach((list: SwarmPendingApproval[], key: string): void => {
    if (seenKeys.has(key) || list.length === 0) return;
    seenKeys.add(key);
    const first = list[0];
    visibleMembers.push({
      name: first.memberName,
      conversationId: '',
      sessionId: first.sessionId,
      role: inferSwarmMemberRole(first.memberName),
      state: 'working',
      model: null,
      workspaceMode: 'inherit',
      channels: [DEFAULT_SWARM_CHANNEL],
      lastReadSeq: 0,
      lastPostSeq: 0,
    });
  });

  const colorMap = assignSwarmMemberColors(visibleMembers);
  const agents: SwarmLaneAgent[] = [];
  const canonicalNameByKey = new Map<string, string>();
  for (let i = 0; i < visibleMembers.length; i++) {
    const member = visibleMembers[i];
    const laneAgent: SwarmLaneAgent = {
      id: member.name,
      name: member.name,
      role: member.role,
      colorKey: swarmMemberColorOf(colorMap, member.name),
    };
    if (member.model !== null && member.model.length > 0) {
      laneAgent.model = member.model;
    }
    agents.push(laneAgent);
    canonicalNameByKey.set(laneAgent.id.toLowerCase(), laneAgent.id);
  }

  const tasks: InternalTask[] = [];
  let workingCount = 0;
  let needsYouCount = 0;

  for (let mIdx = 0; mIdx < visibleMembers.length; mIdx++) {
    const member = visibleMembers[mIdx];
    const memberKey = member.name.trim().toLowerCase();
    const ownPosts: TimedPost[] = [];
    for (let i = 0; i < timedPosts.length; i++) {
      if (timedPosts[i].agentKey === memberKey) ownPosts.push(timedPosts[i]);
    }
    const turnStartedAt = options?.memberTurnStartedAt !== undefined
      ? options.memberTurnStartedAt[memberKey]
      : undefined;

    let prevOwnSeq = 0;
    let prevOwnTs: number | null = null;
    let lastBlockEnd: number | null = null;
    let openStall: OpenStallState | null = null;

    const findTrigger = (afterSeq: number, beforeSeq: number | null): TimedPost | undefined => {
      for (let i = 0; i < timedPosts.length; i++) {
        const tp = timedPosts[i];
        if (tp.post.seq <= afterSeq) continue;
        if (beforeSeq !== null && tp.post.seq >= beforeSeq) break;
        if (postTargetsMember(tp.post, memberKey, postBySeq)) return tp;
      }
      return undefined;
    };

    for (let pIdx = 0; pIdx < ownPosts.length; pIdx++) {
      const tp = ownPosts[pIdx];
      const post = tp.post;
      const ts = tp.ts;

      if (openStall !== null) {
        const interveningTrigger = findTrigger(openStall.tp.post.seq, post.seq);
        if (
          post.kind !== 'stall' &&
          interveningTrigger !== undefined &&
          interveningTrigger.ts > openStall.tp.ts &&
          interveningTrigger.ts < ts
        ) {
          openStall.task.end = interveningTrigger.ts;
          lastBlockEnd = interveningTrigger.ts;
          openStall = null;
        } else {
          const stallEnd = Math.max(openStall.task.start, ts);
          openStall.task.end = stallEnd;
          lastBlockEnd = stallEnd;
          if (post.kind !== 'stall') {
            openStall.task.endPost = tp;
            openStall = null;
            prevOwnSeq = post.seq;
            prevOwnTs = ts;
            continue;
          }
          openStall = null;
        }
      }

      if (post.kind === 'stall') {
        const start = lastBlockEnd !== null ? Math.max(lastBlockEnd, ts) : ts;
        const stallTitle = stripSwarmPostTitle(post.text);
        const stallTask: InternalTask = {
          id: `stall-${post.seq}`,
          agentId: member.name,
          agentKey: memberKey,
          title: stallTitle.length > 0 ? stallTitle : member.name,
          status: 'failed',
          start,
          summary: extractSwarmPostSummary(post.text),
          postSeq: post.seq,
        };
        tasks.push(stallTask);
        openStall = { tp, task: stallTask };
        prevOwnSeq = post.seq;
        prevOwnTs = ts;
        continue;
      }

      const trigger = findTrigger(prevOwnSeq, post.seq);
      let rawStart: number;
      if (trigger !== undefined) {
        rawStart = trigger.ts;
      } else if (prevOwnTs !== null) {
        rawStart = Math.max(prevOwnTs, ts - UNPROMPTED_FALLBACK_MS);
      } else {
        rawStart = ts - UNPROMPTED_FALLBACK_MS;
      }
      let start = lastBlockEnd !== null ? Math.max(lastBlockEnd, rawStart) : rawStart;
      if (start > ts) start = ts;
      const end = Math.max(start, ts);

      const postTitle = stripSwarmPostTitle(post.text);
      tasks.push({
        id: `p-${post.seq}`,
        agentId: member.name,
        agentKey: memberKey,
        title: postTitle.length > 0 ? postTitle : member.name,
        status: 'done',
        start,
        end,
        summary: extractSwarmPostSummary(post.text),
        postSeq: post.seq,
        endPost: tp,
      });

      lastBlockEnd = end;
      prevOwnSeq = post.seq;
      prevOwnTs = ts;
    }

    const memberApprovals = approvalsByMember.get(memberKey) ?? [];
    for (const activeApproval of memberApprovals) {
      const requestedAt = Number.isFinite(activeApproval.requestedAt)
        ? activeApproval.requestedAt
        : now - UNPROMPTED_FALLBACK_MS;
      if (openStall !== null) {
        const stallEnd = Math.max(openStall.task.start, Math.min(now, requestedAt));
        openStall.task.end = stallEnd;
        lastBlockEnd = stallEnd;
        openStall = null;
      }
      const rawStart = lastBlockEnd !== null ? Math.max(lastBlockEnd, requestedAt) : requestedAt;
      const start = Math.min(now, rawStart);
      const waitTask: InternalTask = {
        id: `ask-${swarmApprovalId(activeApproval)}`,
        agentId: member.name,
        agentKey: memberKey,
        title: activeApproval.title.length > 0 ? activeApproval.title : member.name,
        rawTitle: activeApproval.rawTitle,
        status: 'waiting',
        start,
        approval: activeApproval,
      };
      if (activeApproval.ask !== undefined && activeApproval.ask.length > 0) {
        waitTask.ask = activeApproval.ask;
      }
      tasks.push(waitTask);
    }
    if (memberApprovals.length > 0) {
      needsYouCount++;
    } else if (member.state === 'working') {
      const trigger = findTrigger(prevOwnSeq, null);
      if (openStall !== null) {
        const resumeAt = trigger !== undefined
          ? Math.max(openStall.task.start, trigger.ts)
          : (turnStartedAt !== undefined && turnStartedAt > openStall.task.start
            ? Math.min(now, turnStartedAt)
            : openStall.task.start);
        openStall.task.end = resumeAt;
        lastBlockEnd = resumeAt;
      }
      let rawStart: number;
      if (trigger !== undefined) {
        rawStart = trigger.ts;
      } else if (prevOwnTs !== null) {
        rawStart = turnStartedAt !== undefined && turnStartedAt > prevOwnTs ? turnStartedAt : prevOwnTs;
      } else {
        rawStart = turnStartedAt ?? createdAtMs ?? (now - UNPROMPTED_FALLBACK_MS);
      }
      const start = Math.min(
        now,
        lastBlockEnd !== null ? Math.max(lastBlockEnd, rawStart) : rawStart,
      );
      const cleanedSummary = member.summary !== undefined ? stripSwarmPostTitle(member.summary) : '';
      tasks.push({
        id: `run-${member.name}`,
        agentId: member.name,
        agentKey: memberKey,
        title: cleanedSummary.length > 0 ? cleanedSummary : member.name,
        status: 'running',
        start,
      });
      workingCount++;
    }
  }

  const tasksByAgent = new Map<string, InternalTask[]>();
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    const list = tasksByAgent.get(task.agentKey) ?? [];
    list.push(task);
    tasksByAgent.set(task.agentKey, list);
  }
  tasksByAgent.forEach((list: InternalTask[]): void => {
    list.sort((a: InternalTask, b: InternalTask): number => {
      if (a.start !== b.start) return a.start - b.start;
      const sa = a.postSeq ?? Number.POSITIVE_INFINITY;
      const sb = b.postSeq ?? Number.POSITIVE_INFINITY;
      return sa - sb;
    });
  });

  const allCanonicalKeys = Array.from(canonicalNameByKey.keys());
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (task.status !== 'done' || task.endPost === undefined) continue;
    const endPost = task.endPost;
    const targetKeys: string[] = [];
    const seenTargets = new Set<string>();
    const addTarget = (rawKey: string): void => {
      const key = rawKey.trim().toLowerCase();
      if (key.length === 0 || key === task.agentKey || seenTargets.has(key)) return;
      if (!canonicalNameByKey.has(key)) return;
      seenTargets.add(key);
      targetKeys.push(key);
    };

    for (let m = 0; m < endPost.post.mentions.length; m++) {
      const normalized = endPost.post.mentions[m].trim().toLowerCase();
      if (normalized === 'all') {
        for (let k = 0; k < allCanonicalKeys.length; k++) addTarget(allCanonicalKeys[k]);
      } else if (!normalized.startsWith('#')) {
        addTarget(normalized);
      }
    }
    for (let r = 0; r < endPost.post.refs.length; r++) {
      const refPost = postBySeq.get(endPost.post.refs[r]);
      if (refPost !== undefined) addTarget(refPost.agent);
    }

    const handoffIds: string[] = [];
    for (let t = 0; t < targetKeys.length; t++) {
      const candidateTasks = tasksByAgent.get(targetKeys[t]);
      if (candidateTasks === undefined) continue;
      let next: InternalTask | undefined = undefined;
      for (let c = 0; c < candidateTasks.length; c++) {
        const candidate = candidateTasks[c];
        if (candidate.postSeq !== undefined && candidate.postSeq <= endPost.post.seq) continue;
        if (candidate.start >= endPost.ts - HANDOFF_CLOCK_SLACK_MS) {
          next = candidate;
          break;
        }
      }
      if (next !== undefined && !handoffIds.includes(next.id)) {
        handoffIds.push(next.id);
      }
    }
    if (handoffIds.length === 1) {
      task.handoffTo = handoffIds[0];
    } else if (handoffIds.length > 1) {
      task.handoffTo = handoffIds;
    }
  }

  let startedAt = createdAtMs !== null ? createdAtMs : Number.POSITIVE_INFINITY;
  let latestActivityAt = createdAtMs !== null ? createdAtMs : 0;
  for (let i = 0; i < timedPosts.length; i++) {
    const tp = timedPosts[i];
    if (tp.ts < startedAt) startedAt = tp.ts;
    if (tp.ts > latestActivityAt) latestActivityAt = tp.ts;
  }
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    if (task.start < startedAt) startedAt = task.start;
    const endTs = task.end !== undefined ? task.end : now;
    if (endTs > latestActivityAt) latestActivityAt = endTs;
  }
  if (!Number.isFinite(startedAt)) {
    startedAt = now - SWARM_PANEL_SPAN_MS;
  }
  if (latestActivityAt <= 0) {
    latestActivityAt = now;
  }

  const publicTasks: SwarmLaneTask[] = [];
  for (let i = 0; i < tasks.length; i++) {
    const internal = tasks[i];
    const out: SwarmLaneTask = {
      id: internal.id,
      agentId: internal.agentId,
      title: internal.title,
      status: internal.status,
      start: internal.start,
    };
    if (internal.rawTitle !== undefined) out.rawTitle = internal.rawTitle;
    if (internal.end !== undefined) out.end = internal.end;
    if (internal.handoffTo !== undefined) out.handoffTo = internal.handoffTo;
    if (internal.ask !== undefined) out.ask = internal.ask;
    if (internal.summary !== undefined) out.summary = internal.summary;
    if (internal.postSeq !== undefined) out.postSeq = internal.postSeq;
    if (internal.approval !== undefined) out.approval = internal.approval;
    publicTasks.push(out);
  }

  return {
    agents,
    tasks: publicTasks,
    workingCount,
    needsYouCount,
    startedAt,
    latestActivityAt,
    now,
  };
}

function pad2Clock(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function formatBoardClock(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(trimmed)) return trimmed.slice(0, 5);
  let parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed) && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(trimmed)) {
    parsed = Date.parse(trimmed.replace(' ', 'T'));
  }
  if (!Number.isFinite(parsed)) return trimmed;
  const date = new Date(parsed);
  return `${pad2Clock(date.getHours())}:${pad2Clock(date.getMinutes())}`;
}

/**
 * Derives board messages from `SwarmSnapshot.posts`.
 * A question addressed to `you` carries `kind: 'question'` (showing the amber "Needs you" badge)
 * ONLY while the sender has an unanswered pending approval request; once settled, it becomes `'ask'`.
 */
export function deriveSwarmBoardMessages(
  snapshot: SwarmSnapshot,
  pendingApprovals: ReadonlyArray<SwarmPendingApproval>,
): SwarmBoardMessage[] {
  const sortedPosts = snapshot.posts.slice().sort((a: SwarmPost, b: SwarmPost): number => a.seq - b.seq);
  const postBySeq = new Map<number, SwarmPost>();
  for (let i = 0; i < sortedPosts.length; i++) {
    postBySeq.set(sortedPosts[i].seq, sortedPosts[i]);
  }
  const canonicalByKey = new Map<string, string>();
  let coordinatorName: string | null = null;
  for (let i = 0; i < snapshot.members.length; i++) {
    const m = snapshot.members[i];
    canonicalByKey.set(m.name.trim().toLowerCase(), m.name);
    if (coordinatorName === null && m.role === 'coordinator') {
      coordinatorName = m.name;
    }
  }
  const pendingMembers = new Set<string>();
  for (let i = 0; i < pendingApprovals.length; i++) {
    const key = pendingApprovals[i].memberName.trim().toLowerCase();
    if (key.length > 0) pendingMembers.add(key);
  }

  const resolveName = (raw: string): string => {
    const key = raw.trim().toLowerCase();
    if (key === 'you' || key === 'user') return 'you';
    if (key === 'all') return 'all';
    return canonicalByKey.get(key) ?? raw.trim();
  };

  const out: SwarmBoardMessage[] = [];
  for (let i = 0; i < sortedPosts.length; i++) {
    const post = sortedPosts[i];
    const from = resolveName(post.agent);
    const fromKey = from.toLowerCase();

    const recipients: string[] = [];
    let broadcast = false;
    for (let m = 0; m < post.mentions.length; m++) {
      const mKey = post.mentions[m].trim().toLowerCase();
      if (mKey.length === 0 || mKey.startsWith('#')) continue;
      if (mKey === 'all') {
        broadcast = true;
        break;
      }
      const resolved = resolveName(post.mentions[m]);
      if (resolved.toLowerCase() === fromKey) continue;
      if (!recipients.includes(resolved)) recipients.push(resolved);
    }

    let firstValidRef: number | undefined = undefined;
    for (let r = 0; r < post.refs.length; r++) {
      if (postBySeq.has(post.refs[r])) {
        firstValidRef = post.refs[r];
        break;
      }
    }
    const refPost = firstValidRef !== undefined ? postBySeq.get(firstValidRef) : undefined;
    const refAuthor = refPost !== undefined ? resolveName(refPost.agent) : null;

    let to: string | string[];
    if (broadcast) {
      to = 'all';
    } else if (recipients.length === 1) {
      to = recipients[0];
    } else if (recipients.length > 1) {
      to = recipients;
    } else if (refAuthor !== null && refAuthor.toLowerCase() !== fromKey) {
      to = refAuthor;
    } else if (coordinatorName !== null && fromKey !== coordinatorName.toLowerCase() && fromKey !== 'you') {
      to = coordinatorName;
    } else {
      to = 'all';
    }

    const addressedToYou = Array.isArray(to) ? to.includes('you') : to === 'you';

    let kind: SwarmBoardMessageKind;
    if (addressedToYou) {
      kind = pendingMembers.has(fromKey) ? 'question' : 'ask';
    } else if (post.kind === 'brief') {
      kind = 'handoff';
    } else if (post.kind === 'done') {
      kind = 'share';
    } else if (post.kind === 'stall') {
      kind = 'ask';
    } else if (firstValidRef !== undefined) {
      kind = 'reply';
    } else if (post.text.trim().endsWith('?')) {
      kind = 'ask';
    } else {
      kind = 'reply';
    }

    const at = formatBoardClock(post.time);
    const msg: SwarmBoardMessage = {
      id: String(post.seq),
      seq: post.seq,
      channel: post.channel,
      from,
      to,
      kind,
      text: post.text,
    };
    if (at !== undefined) msg.at = at;
    if (firstValidRef !== undefined) msg.replyTo = String(firstValidRef);
    out.push(msg);
  }
  return out;
}

/** A member can have several requests, and session and entry IDs can both contain hyphens. */
export function swarmApprovalId(approval: SwarmPendingApproval): string {
  return JSON.stringify([approval.sessionId, approval.entryId, approval.requestId]);
}

/** List key for a Swarm pending approval row using raw title and UI language. */
export function swarmApprovalRowKey(approval: SwarmPendingApproval, language: string): string {
  const rawTitle = approval.rawTitle ?? approval.title;
  return JSON.stringify([approval.sessionId, approval.entryId, approval.requestId ?? '', rawTitle, language]);
}

/** List key for the opened Swarm lane popover using raw title and UI language. */
export function swarmLanePopoverKey(
  task: SwarmLaneTask,
  askKey: string,
  deciding: boolean,
  language: string,
): string {
  const rawTitle = task.rawTitle ?? task.approval?.rawTitle ?? task.title;
  return JSON.stringify([
    askKey,
    task.approval?.sessionId ?? '',
    task.approval?.entryId ?? '',
    task.approval?.requestId ?? '',
    task.status,
    rawTitle,
    deciding ? 1 : 0,
    language,
  ]);
}
