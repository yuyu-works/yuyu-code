// Pure ArkTS-compatible helpers for the Session bar menus, ported 1:1 from Kettu for iOS
// (SessionScreen.swift, SessionBar.swift, SessionMenuParts.swift, SessionPanel.swift, SubSessions.swift, FindBar.swift).

import type { HostSignal } from '../protocol/HostLink';
import type {
  ArtifactSummary,
  BackgroundTask,
  SessionPullRequest,
  SessionSummary,
  SessionThread,
  SessionWorktree,
  ThreadEntry,
} from './DomainModels';
import { isWindowsPath, quoteForFolder } from './ShellQuote';
import { isSessionAtWork } from './SessionWork';
import { ReplyCard } from './ReplyCard';
import { isKimiAuto } from './BotModelsV2';
import { YUYU_OWN_TOOLS } from '../yuyu/OwnTools';

export type SessionMenuLanguage = 'en' | 'zh-CN';

export type SessionPanelId =
  | 'files'
  | 'changes'
  | 'artifacts'
  | 'surfaces'
  | 'board'
  | 'subSessions'
  | 'requests';

export interface PanelChangesBadge {
  kind: 'none' | 'diff' | 'text';
  insertions: number;
  deletions: number;
  text: string;
}

export interface PanelSubSessionsBadge {
  waiting: number;
  running: number;
  total: number;
  text: string;
}

export interface PanelArtifactsCount {
  projectCount: number;
  sessionCount: number;
  badge: string;
}

export interface GitHubPrRef {
  owner: string;
  repo: string;
  number: number;
}

/** Working folder for a session: its live worktree path when set, otherwise its project path. */
export function sessionFolderOf(summary?: SessionSummary, thread?: SessionThread): string {
  if (isWorktreeLive(summary?.worktree) && summary?.worktree !== undefined) {
    return summary.worktree.path;
  }
  if (summary?.projectPath && summary.projectPath.length > 0) {
    return summary.projectPath;
  }
  return thread?.projectPath ?? '';
}

/**
 * The command that resumes the session in its harness's own CLI, run from its folder, quoted for
 * the host's shell by the path's form; null for a harness without one, or an added agent (`~`).
 * Mirrors iOS `ResumeCommand.of(_:)`.
 */
export function resumeCommandOf(summary: SessionSummary): string | null {
  const acpId = summary.acpSessionId;
  if (!acpId || acpId.length === 0 || summary.agentId.includes('~')) {
    return null;
  }
  const folder = sessionFolderOf(summary);
  if (folder.length === 0) {
    return null;
  }
  const windows = isWindowsPath(folder);
  const quotedFolder = quoteForFolder(folder, folder);
  const quotedId = quoteForFolder(acpId, folder);
  const cd = `${windows ? 'pushd' : 'cd'} ${quotedFolder} && `;
  if (summary.agentId === 'claude-code') {
    return `${cd}claude --resume ${quotedId}`;
  }
  if (summary.agentId === 'codex') {
    return `${cd}codex resume ${quotedId}`;
  }
  return null;
}

/** Parses `https://github.com/{owner}/{repo}/pull/{number}` links for legacy single-PR summaries. */
export function parseGitHubPrUrl(url: string): GitHubPrRef | null {
  const match = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(url.trim());
  if (match === null) {
    return null;
  }
  const number = Number(match[3]);
  if (!Number.isSafeInteger(number) || number <= 0) {
    return null;
  }
  return { owner: match[1], repo: match[2], number };
}

/** Pull requests listed in the title menu: `summary.prs` when present, else `summary.pr`. */
export function menuPullRequestsOf(summary?: SessionSummary): SessionPullRequest[] {
  if (summary === undefined) {
    return [];
  }
  if (summary.prs !== undefined && summary.prs.length > 0) {
    return summary.prs;
  }
  if (summary.pr !== undefined) {
    const found = parseGitHubPrUrl(summary.pr.url);
    if (found !== null) {
      return [{
        url: summary.pr.url,
        owner: found.owner,
        repo: found.repo,
        number: summary.pr.number,
        state: summary.pr.state,
        failing: false,
      }];
    }
  }
  return [];
}

/** True when a worktree was created by Kettu and is still live on disk (not removed/gone). */
export function isWorktreeLive(worktree?: SessionWorktree): boolean {
  if (worktree === undefined) {
    return false;
  }
  return worktree.path.length > 0 && worktree.state !== 'removed' && worktree.state !== 'gone';
}

/** True when a session's worktree and branch were removed. */
export function isWorktreeGone(worktree?: SessionWorktree): boolean {
  return worktree !== undefined && worktree.state === 'gone';
}

/**
 * True when a gone worktree's stored metadata could not be read (empty path or branch),
 * so the host never recreates the worktree or runs the session again.
 */
export function isWorktreeUnreadable(worktree?: SessionWorktree): boolean {
  return worktree !== undefined &&
    worktree.state === 'gone' &&
    (worktree.path.trim().length === 0 || worktree.branch.trim().length === 0);
}

/**
 * True when a gone worktree takes the composer away. The computer makes a new worktree for the
 * session's next message, but never from an unreadable record, and a Bot's work or a sub-agent
 * takes no messages.
 */
export function goneWorktreeHidesComposer(summary?: SessionSummary): boolean {
  return summary !== undefined &&
    isWorktreeGone(summary.worktree) &&
    (isWorktreeUnreadable(summary.worktree) || summary.origin === 'bot_work' || summary.origin === 'subagent');
}

/** True when the title menu should offer "Remove worktree…". Mirrors iOS `SessionWorktree.canRemove`. */
export function canRemoveWorktree(worktree?: SessionWorktree): boolean {
  if (!isWorktreeLive(worktree) || worktree === undefined) {
    return false;
  }
  return worktree.state === 'ready' || worktree.state === 'setup-failed' || worktree.state === 'missing';
}

/** Raw session ID without `<hostId>/` prefix. */
export function rawSessionIdOf(fullOrRawId: string, hostId?: string): string {
  if (hostId && hostId.length > 0 && fullOrRawId.startsWith(hostId + '/')) {
    return fullOrRawId.substring(hostId.length + 1);
  }
  const slash = fullOrRawId.indexOf('/');
  return slash > 0 ? fullOrRawId.substring(slash + 1) : fullOrRawId;
}

/** True when a session has a turn open, also one that only waits on background tasks; `isSessionAtWork` counts those out. */
export function isSessionRunning(summary: SessionSummary): boolean {
  if (summary.status !== undefined) {
    return summary.status === 'running' || summary.status === 'awaiting_permission' || summary.status === 'starting';
  }
  return summary.phase === 'running' || summary.needsYouReason === 'awaiting_permission';
}

/** True when a session waits for a user approval/answer. */
export function sessionNeedsAnswer(summary: SessionSummary): boolean {
  return summary.attention === 'permission' || summary.pendingRequestCount > 0 || summary.phase === 'needs_you';
}

/** A Bot job can be archived once its turn and outstanding requests have ended. */
export function isActiveBotWork(summary: SessionSummary): boolean {
  return summary.origin === 'bot_work' && (summary.phase === 'running' || summary.phase === 'background' ||
    isSessionRunning(summary) || sessionNeedsAnswer(summary));
}

/** Direct unarchived sub-agents of `sessionId`, oldest first. Mirrors `HostModel.subagents(of:)`. */
export function directSubagentsOf(sessions: ReadonlyArray<SessionSummary>, sessionId: string): SessionSummary[] {
  const rawParent = rawSessionIdOf(sessionId);
  const out: SessionSummary[] = [];
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    if (s.archivedAt !== undefined || s.origin !== 'subagent') {
      continue;
    }
    if (s.parentId !== undefined && rawSessionIdOf(s.parentId, s.hostId) === rawParent) {
      out.push(s);
    }
  }
  out.sort((a: SessionSummary, b: SessionSummary): number => {
    const ca = a.createdAt ?? a.updatedAt;
    const cb = b.createdAt ?? b.updatedAt;
    if (ca !== cb) return ca - cb;
    return a.id.localeCompare(b.id);
  });
  return out;
}

/**
 * Unarchived sessions hanging under `sessionId`: sub-sessions at any depth (including under sub-agents)
 * and direct sub-agents, oldest first. Mirrors iOS `HostModel.subSessionList(of:)`.
 */
export function subSessionListOf(sessions: ReadonlyArray<SessionSummary>, sessionId: string): SessionSummary[] {
  const rootRaw = rawSessionIdOf(sessionId);
  const children = new Map<string, SessionSummary[]>();
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    if (s.archivedAt !== undefined || !s.parentId) {
      continue;
    }
    const pKey = rawSessionIdOf(s.parentId, s.hostId);
    const list = children.get(pKey);
    if (list !== undefined) {
      list.push(s);
    } else {
      children.set(pKey, [s]);
    }
  }
  const seen = new Set<string>([rootRaw]);
  const below = (rawId: string): SessionSummary[] => {
    const kids = children.get(rawId) ?? [];
    const acc: SessionSummary[] = [];
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i];
      const childRaw = rawSessionIdOf(child.id, child.hostId);
      if (seen.has(childRaw)) {
        continue;
      }
      seen.add(childRaw);
      if (child.origin !== 'subagent') {
        acc.push(child);
      }
      const nested = below(childRaw);
      for (let j = 0; j < nested.length; j++) {
        acc.push(nested[j]);
      }
    }
    return acc;
  };
  const result = below(rootRaw);
  const direct = children.get(rootRaw) ?? [];
  for (let i = 0; i < direct.length; i++) {
    if (direct[i].origin === 'subagent') {
      result.push(direct[i]);
    }
  }
  result.sort((a: SessionSummary, b: SessionSummary): number => {
    const ca = a.createdAt ?? a.updatedAt;
    const cb = b.createdAt ?? b.updatedAt;
    if (ca !== cb) return ca - cb;
    return a.id.localeCompare(b.id);
  });
  return result;
}

/** Trailing value for the Changes row in the `...` panel menu. Mirrors iOS `panelValue(.changes)`. */
export function panelChangesDisplay(
  changedFiles: number | null,
  insertions: number,
  deletions: number,
  language: SessionMenuLanguage,
): PanelChangesBadge {
  if (changedFiles === null) {
    return { kind: 'none', insertions: 0, deletions: 0, text: '' };
  }
  if (insertions + deletions > 0) {
    return { kind: 'diff', insertions, deletions, text: `+${insertions} −${deletions}` };
  }
  if (changedFiles === 0) {
    return { kind: 'text', insertions: 0, deletions: 0, text: language === 'zh-CN' ? '没有改动' : 'No changes' };
  }
  return { kind: 'text', insertions: 0, deletions: 0, text: String(changedFiles) };
}

/** Trailing value for the Sub-sessions row in the `...` panel menu. Mirrors iOS `SubSessionsPanelValue`. */
export function panelSubSessionsDisplay(
  subSessions: ReadonlyArray<SessionSummary>,
  language: SessionMenuLanguage,
): PanelSubSessionsBadge {
  let waiting = 0;
  let running = 0;
  for (let i = 0; i < subSessions.length; i++) {
    const s = subSessions[i];
    if (sessionNeedsAnswer(s)) {
      waiting++;
    } else if (isSessionAtWork(s)) {
      running++;
    }
  }
  const total = subSessions.length;
  if (waiting > 0) {
    return {
      waiting,
      running,
      total,
      text: language === 'zh-CN' ? `${waiting} 个等你处理` : waiting === 1 ? '1 needs you' : `${waiting} need you`,
    };
  }
  if (running > 0) {
    return {
      waiting,
      running,
      total,
      text: language === 'zh-CN' ? `${running} 个运行中` : `${running} running`,
    };
  }
  if (total > 0) {
    return {
      waiting,
      running,
      total,
      text: language === 'zh-CN' ? `${total} 个已完成` : `${total} done`,
    };
  }
  return { waiting: 0, running: 0, total: 0, text: '' };
}

/** Artifact counts for the session's project & session itself. Mirrors iOS `PanelSummary.readArtifacts`. */
export function panelArtifactsCount(
  artifacts: ReadonlyArray<ArtifactSummary>,
  hostId: string,
  projectPath: string,
  rawSessionId: string,
): PanelArtifactsCount {
  if (!hostId || !projectPath) {
    return { projectCount: 0, sessionCount: 0, badge: '' };
  }
  let projectCount = 0;
  let sessionCount = 0;
  for (let i = 0; i < artifacts.length; i++) {
    const art = artifacts[i];
    if (art.hostId !== hostId || art.project !== projectPath) {
      continue;
    }
    projectCount++;
    if (art.sessionId === rawSessionId) {
      sessionCount++;
    }
  }
  const shown = sessionCount > 0 ? sessionCount : projectCount;
  return { projectCount, sessionCount, badge: shown > 0 ? String(shown) : '' };
}

// Only the final report counts. The quoted command can itself mention an exit code.
const EXIT_CODE_IN_SUMMARY: RegExp = /(?:\(exit code (-?\d+)\)|(?:^|\s)(?:exit code|exited with code) (-?\d+))\.?\s*$/;

export function exitCodeFromSummary(summary: string | undefined): number | undefined {
  if (!summary) return undefined;
  const match = EXIT_CODE_IN_SUMMARY.exec(summary);
  if (!match) return undefined;
  const code = Number(match[1] ?? match[2]);
  return Number.isSafeInteger(code) ? code : undefined;
}

export function hostFailureReason(task: BackgroundTask): string | undefined {
  if (task.status !== 'failed' || !task.summary?.trim()) return undefined;
  return exitCodeFromSummary(task.summary) === undefined ? task.summary : undefined;
}

export type BoardStatus = 'live' | 'updating' | 'connecting' | 'lost';

export interface BoardSource {
  signal: HostSignal;
  dialing: boolean;
  missed: boolean;
  restarting: boolean;
  closed: boolean;
  refused: boolean;
  summaryMatches: boolean;
  hasClient: boolean;
  listReady: boolean;
  sessionReady: boolean;
  threadMatches: boolean;
}

export function sessionBoardStatus(source: BoardSource): BoardStatus {
  if (source.signal === 'connected') {
    return source.summaryMatches && source.hasClient && source.listReady && source.sessionReady && source.threadMatches
      ? 'live' : 'updating';
  }
  if (source.refused) return 'lost';
  if (source.restarting) return 'connecting';
  if (source.closed || source.missed) return 'lost';
  return source.signal === 'connecting' || source.signal === 'reconnecting' || source.dialing ? 'connecting' : 'lost';
}

export interface SessionBoardWork {
  status: BoardStatus;
  agents: SessionSummary[];
  runningAgents: SessionSummary[];
  tasks: BackgroundTask[];
  runningTasks: BackgroundTask[];
  taskCount: number;
  agentCount: number;
  unnamed: boolean;
  hasWork: boolean;
  live: boolean;
  lastCount: number;
  runningCount: number;
}

export function boardAgentWaiting(child: SessionSummary): boolean {
  return sessionNeedsAnswer(child) || child.status === 'awaiting_permission' || child.needsYouReason === 'awaiting_permission';
}

export function boardAgentRunning(child: SessionSummary): boolean {
  return !boardAgentWaiting(child) && isSessionRunning(child);
}

/** Only follow sub-agent edges on this host. Nested approvals stay on their own parent's board. */
export function sessionBoardWork(
  sessions: ReadonlyArray<SessionSummary>,
  sessionId: string,
  thread: SessionThread | undefined,
  status: BoardStatus,
  hasSwarm: boolean = thread?.hasSwarm === true,
): SessionBoardWork {
  const live = status === 'live';
  const hostId = sessionId.includes('/') ? sessionId.substring(0, sessionId.indexOf('/')) : '';
  const root = rawSessionIdOf(sessionId);
  const latest = new Map<string, SessionSummary>();
  for (const row of sessions) {
    if (hostId.length === 0 || row.hostId === hostId) latest.set(rawSessionIdOf(row.id, hostId), row);
  }
  const children = new Map<string, SessionSummary[]>();
  latest.forEach((row: SessionSummary): void => {
    if (row.origin !== 'subagent' || row.archivedAt !== undefined || row.prepared || !row.parentId) return;
    const parent = rawSessionIdOf(row.parentId, row.hostId);
    const list: SessionSummary[] = children.get(parent) ?? [];
    list.push(row);
    children.set(parent, list);
  });
  const seen = new Set<string>([root]);
  const parents: string[] = [root];
  const agents: SessionSummary[] = [];
  const candidates: SessionSummary[] = [];
  const waiting = new Set<string>();
  for (let i = 0; i < parents.length; i++) {
    const rows: SessionSummary[] = children.get(parents[i]) ?? [];
    for (const child of rows) {
      const id = rawSessionIdOf(child.id, hostId);
      if (seen.has(id)) continue;
      seen.add(id);
      parents.push(id);
      const running = boardAgentRunning(child);
      if (running) {
        candidates.push(child);
      } else {
        if (boardAgentWaiting(child)) waiting.add(id);
        if (i === 0) agents.push(child);
      }
    }
  }
  const byId = new Map<string, BackgroundTask>();
  if (thread?.sessionId === sessionId && thread.background !== undefined) {
    for (const task of thread.background) byId.set(task.id, task);
  }
  // The host reports the larger of two counts. Only the tree includes waiting agents.
  const summary = latest.get(root);
  const still = summary?.stillRunning;
  const reported = still?.subagents ?? 0;
  const workers = thread?.sessionId === sessionId ? thread.workingSwarmSessions ?? [] : [];
  const working = workers.filter((id: string): boolean => !waiting.has(rawSessionIdOf(id, hostId))).length;
  // Hosts omit the field on older versions and do not report totals for sub-agent roots.
  const agentCount = still === undefined || summary?.origin === 'subagent' ? candidates.length :
    Math.max(reported - waiting.size, Math.min(reported, working));
  // When flags outnumber the host's workers, there is no way to identify the stale rows.
  const runningAgents: SessionSummary[] = candidates.length <= agentCount ? candidates : [];
  for (const child of runningAgents) agents.push(child);
  agents.sort((a: SessionSummary, b: SessionSummary): number => (a.createdAt ?? a.updatedAt) - (b.createdAt ?? b.updatedAt));
  const tasks: BackgroundTask[] = [];
  const runningTasks: BackgroundTask[] = [];
  let scheduled = 0;
  let monitors = 0;
  byId.forEach((task: BackgroundTask): void => {
    tasks.push(task);
    if (task.status !== 'running') return;
    if (task.schedule?.mode === 'timer' || task.schedule?.mode === 'cron') scheduled++;
    else if (task.kind === 'monitor') monitors++;
    else if (!task.schedule && (task.daemon || (hasSwarm && agentCount === 0 && task.kind === 'shell'))) return;
    runningTasks.push(task);
  });
  // Older hosts include workflows in commands. Merge each group once, never synthesize actionable rows.
  const commands = runningTasks.length - scheduled - monitors;
  const taskCount = Math.max(commands, (still?.commands ?? 0) + (still?.workflows ?? 0)) +
    Math.max(monitors, still?.monitors ?? 0) + Math.max(scheduled, still?.scheduled ?? 0);
  const lastCount = agentCount + taskCount;
  const unnamed = lastCount === 0 && still?.unnamed === true;
  return {
    agents, runningAgents, tasks, runningTasks, taskCount, agentCount, unnamed, hasWork: lastCount > 0 || unnamed,
    status, live, lastCount, runningCount: live ? lastCount : 0,
  };
}

export function panelBoardRunningCount(
  sessions: ReadonlyArray<SessionSummary>,
  sessionId: string,
  thread?: SessionThread,
  live: boolean = true,
): number {
  return sessionBoardWork(sessions, sessionId, thread, live ? 'live' : 'lost').runningCount;
}

/** True when the last thread entry is an error notice. Mirrors iOS `SessionScreen.endsInError`. */
export function threadEndsInError(entries: ReadonlyArray<ThreadEntry>): boolean {
  if (entries.length === 0) {
    return false;
  }
  const last = entries[entries.length - 1];
  return last.kind === 'notice' && last.severity === 'error';
}

/** True when Retry should be shown in the title menu. Mirrors iOS `SessionScreen.canRetry`. */
export function canRetrySession(thread: SessionThread, connected: boolean, summary?: SessionSummary): boolean {
  if (!connected) {
    return false;
  }
  if (summary !== undefined) {
    if (summary.archivedAt !== undefined || isWorktreeUnreadable(summary.worktree)) {
      return false;
    }
  }
  const origin = thread.origin ?? summary?.origin;
  if (origin === 'subagent') {
    return false;
  }
  const status = thread.status;
  if (status === 'running' || status === 'awaiting_permission') {
    return false;
  }
  return status === 'failed' || (thread.error !== undefined && thread.error.length > 0) || threadEndsInError(thread.entries);
}

/** Local loaded-thread fallback search for Find in session. Mirrors iOS `SessionFinder.loaded`. */
export function findInLoadedEntries(entries: ReadonlyArray<ThreadEntry>, query: string): string[] {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length < 2) {
    return [];
  }
  const words = trimmed.split(/\s+/).filter((w: string): boolean => w.length > 0);
  if (words.length === 0) {
    return [];
  }
  const matches: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.kind !== 'user' && entry.kind !== 'assistant') {
      continue;
    }
    const text = entry.kind === 'assistant' ? ReplyCard.plain(entry.text ?? '') : (entry.text ?? '');
    const lower = text.toLowerCase();
    let allFound = true;
    for (let j = 0; j < words.length; j++) {
      if (!lower.includes(words[j])) {
        allFound = false;
        break;
      }
    }
    if (allFound) {
      matches.push(entry.id);
    }
  }
  return matches;
}

/** GitHub pull request state icon key matching iOS `PullRequestLook.icon`. */
export function pullRequestIcon(state?: string): string {
  switch (state) {
    case 'merged': return 'merge';
    case 'closed': return 'pr-closed';
    case 'draft': return 'pr-draft';
    default: return 'pr';
  }
}

/** GitHub pull request state color matching iOS `Palette.ghOpen/ghMerged/ghClosed/ghDraft`. */
export function pullRequestColor(state: string | undefined, isDark: boolean): string {
  switch (state) {
    case 'merged': return isDark ? '#A371F7' : '#8250DF';
    case 'closed': return isDark ? '#F85149' : '#CF222E';
    case 'draft': return isDark ? '#8B949E' : '#6E7781';
    default: return isDark ? '#3FB950' : '#1A7F37';
  }
}

/** GitHub pull request state display label. */
export function pullRequestStateLabel(state: string | undefined, language: SessionMenuLanguage): string {
  if (language === 'zh-CN') {
    switch (state) {
      case 'merged': return '已合并';
      case 'closed': return '已关闭';
      case 'draft': return '草稿';
      default: return '开放';
    }
  }
  switch (state) {
    case 'merged': return 'merged';
    case 'closed': return 'closed';
    case 'draft': return 'draft';
    default: return 'open';
  }
}

// MARK: Session Sheets Models (Outline, Branches, Export, Delegate, Fork)

export type ForkWorktreeMode = 'new' | 'same';

export interface DetailedOutlineEntry {
  pos: number;
  entryId: string;
  text: string;
  title?: string;
  body?: string;
  at?: number;
}

export interface SessionBranchNode {
  id: string;
  parentId?: string;
  label?: string;
  preview: string;
  previewRole: string;
  timestamp?: number;
  turnCount: number;
  depth: number;
  isLeaf: boolean;
  isCurrent: boolean;
  onActivePath: boolean;
}

export interface SessionBranchesResult {
  activeLeafId?: string;
  branchCount: number;
  hasBranches: boolean;
  nodes: SessionBranchNode[];
}

export interface DelegateModeOption {
  id: string;
  name: string;
  description?: string;
}

export interface DelegateInheritedMode {
  id: string;
  name: string;
}

export interface DelegateTargetAgent {
  id: string;
  name: string;
  harnessId: string;
  harnessName: string;
  isCurrent: boolean;
  status: string;
  modes: DelegateModeOption[];
  inheritedMode?: DelegateInheritedMode;
}

export interface DelegateAgentsResult {
  canDelegate: boolean;
  reason?: string;
  agents: DelegateTargetAgent[];
}

export interface RemoteDelegationRecord {
  sessionId: string;
  delegationId: string;
  phase: string;
  targetHostId?: string;
  targetHostName: string;
  targetHostPlatform?: string;
  targetSessionId: string;
  targetProjectPath?: string;
  targetProjectName?: string;
  targetAgentId: string;
  targetAgentName: string;
  targetTitle: string;
  promptPreview?: string;
  at?: number;
}

/**
 * Short permission chip label for the composer bar (g3-session hi-fi parity):
 * "Ask", "Auto-edit", "Plan", "Auto", "Bypass" (and Chinese equivalents), by the computer's own
 * name. Another mode has the name it is shown with.
 */
export function shortPermissionModeLabel(
  value: string,
  name: string,
  language: SessionMenuLanguage,
  shownName: string = name,
  agentId: string = '',
): string {
  if (isKimiAuto(agentId, value)) return shownName;
  const val = value.trim().toLowerCase();
  const label = name.trim().toLowerCase();
  const zh = language === 'zh-CN';
  // Match canonical mode values first so "default" + "Ask before edits" resolves to Ask, not Auto-edit.
  if (val === 'bypasspermissions' || val === 'full' || val === 'full-access' || val === 'full_access' ||
    val === 'yolo' || val === 'danger' || val === 'dontask') {
    return zh ? '完全权限' : 'Bypass';
  }
  if (val === 'plan' || val === 'read-only' || val === 'read_only' || val === 'readonly') {
    return zh ? '计划' : 'Plan';
  }
  if (val === 'acceptedits' || val === 'accept-edits' || val === 'accept_edits' ||
    val === 'auto-edit' || val === 'auto_edit' || val === 'autoedit') {
    return zh ? '自动编辑' : 'Auto-edit';
  }
  if (val === 'auto' || val === 'automatic') {
    return zh ? '自动' : 'Auto';
  }
  if (val === 'default' || val === 'ask' || val === 'confirm' || val === 'standard') {
    return zh ? '询问' : 'Ask';
  }
  // Fallback heuristics on display label / composite text.
  const text = `${val} ${label}`;
  if (text.includes('bypass') || text.includes('full access') || text.includes('full-access') ||
    text.includes('yolo') || text.includes('danger')) {
    return zh ? '完全权限' : 'Bypass';
  }
  if (text.includes('plan') || text.includes('read-only') || text.includes('read_only') || text.includes('readonly')) {
    return zh ? '计划' : 'Plan';
  }
  if (text.includes('ask') || text.includes('confirm') || text.includes('default')) {
    return zh ? '询问' : 'Ask';
  }
  if (text.includes('accept edit') || text.includes('auto-edit') || text.includes('auto edit') ||
    text.includes('acceptedits') || text.includes('edit')) {
    return zh ? '自动编辑' : 'Auto-edit';
  }
  if (text.includes('auto')) {
    return zh ? '自动' : 'Auto';
  }
  const trimmed = shownName.trim();
  return trimmed.length > 0 ? trimmed : value;
}

// MARK: Tool Short Names & MCP Server Prefix Formatting (g4-thread hi-fi parity)

export interface ToolShortDisplay {
  name: string;
  server?: string;
  icon: string;
  /** Show the name beside any target or summary even when the spelling stays the same. */
  keepName?: boolean;
}

interface YuyuToolSpec {
  en: string;
  zh: string;
  icon: string;
}

function lookupKettuTool(tool: string): YuyuToolSpec | undefined {
  switch (tool) {
    case 'read_kettu_guide': return { en: 'Read Yuyu Code guide', zh: '阅读鱼鱼 Code 指南', icon: 'doc' };
    case 'list_skills': return { en: 'List skills', zh: '查看技能', icon: 'sliders' };
    case 'read_skill': return { en: 'Read skill', zh: '读取技能', icon: 'doc' };
    case 'create_artifact': return { en: 'Create artifact', zh: '创建产物', icon: 'artifacts' };
    case 'read_artifact': return { en: 'Read artifact', zh: '读取产物', icon: 'artifacts' };
    case 'update_artifact': return { en: 'Update artifact', zh: '更新产物', icon: 'artifacts' };
    case 'list_artifacts': return { en: 'List artifacts', zh: '查看产物', icon: 'artifacts' };
    case 'get_session': return { en: 'Read session', zh: '读取会话', icon: 'chat' };
    case 'list_sessions': return { en: 'List sessions', zh: '查看会话', icon: 'chat' };
    case 'start_session': return { en: 'Start session', zh: '启动会话', icon: 'chat' };
    case 'handoff_to_bot': return { en: 'Hand off to Bot', zh: '转交给 Bot', icon: 'bot' };
    case 'send_session': return { en: 'Send to session', zh: '发送到会话', icon: 'chat' };
    case 'browser_navigate': return { en: 'Open page', zh: '打开页面', icon: 'browser' };
    case 'browser_screenshot': return { en: 'Browser screenshot', zh: '网页截图', icon: 'browser' };
    case 'browser_snapshot': return { en: 'Inspect page', zh: '检查页面', icon: 'browser' };
    case 'browser_click': return { en: 'Click page', zh: '点击页面', icon: 'browser' };
    case 'browser_type': return { en: 'Type in page', zh: '在页面输入', icon: 'browser' };
    case 'computer_screenshot': return { en: 'Screen capture', zh: '截取屏幕', icon: 'computer' };
    case 'computer_click': return { en: 'Click desktop', zh: '点击桌面', icon: 'computer' };
    case 'computer_type': return { en: 'Type on desktop', zh: '桌面输入', icon: 'computer' };
    case 'device_list': return { en: 'List devices', zh: '查看设备', icon: 'mobile' };
    case 'device_screenshot': return { en: 'Device screenshot', zh: '设备截图', icon: 'mobile' };
    case 'terminal_run': return { en: 'Run in terminal', zh: '终端执行', icon: 'terminal' };
    case 'terminal_read': return { en: 'Read terminal', zh: '读取终端', icon: 'terminal' };
    case 'remember': return { en: 'Remember fact', zh: '写入记忆', icon: 'memory' };
    case 'read_memory': return { en: 'Read memory', zh: '读取记忆', icon: 'memory' };
    case 'list_memories': return { en: 'List memories', zh: '查看记忆', icon: 'memory' };
    case 'update_memory': return { en: 'Update memory', zh: '更新记忆', icon: 'memory' };
    case 'forget_memory': return { en: 'Forget memory', zh: '遗忘记忆', icon: 'memory' };
    case 'find_settings': return { en: 'Find settings', zh: '查找设置', icon: 'settings' };
    case 'change_settings': return { en: 'Change settings', zh: '修改设置', icon: 'settings' };
    case 'list_workflows': return { en: 'List workflows', zh: '查看工作流', icon: 'flowchart' };
    case 'suggest_workflow': return { en: 'Suggest workflow', zh: '建议工作流', icon: 'flowchart' };
    case 'report_step': return { en: 'Report step', zh: '汇报步骤', icon: 'flowchart' };
    case 'pick_step_agents': return { en: 'Pick step agents', zh: '分配步骤智能体', icon: 'users' };
    case 'request_decision': return { en: 'Ask for decision', zh: '发起方案对比', icon: 'layers' };
    case 'request_file_access': return { en: 'Request file access', zh: '申请文件权限', icon: 'shield' };
    case 'swarm_title': return { en: 'Name Swarm', zh: '命名 Swarm', icon: 'users' };
    case 'swarm_add': return { en: 'Add Swarm member', zh: '添加 Swarm 成员', icon: 'users' };
    case 'swarm_status': return { en: 'Check Swarm status', zh: '查看 Swarm 状态', icon: 'users' };
    case 'swarm_board': return { en: 'Read Swarm board', zh: '读取 Swarm 看板', icon: 'users' };
    case 'swarm_post': return { en: 'Post to Swarm board', zh: '发布到 Swarm 看板', icon: 'users' };
    case 'swarm_wait': return { en: 'Wait for Swarm updates', zh: '等待 Swarm 更新', icon: 'users' };
    case 'swarm_kill': return { en: 'Remove Swarm member', zh: '移除 Swarm 成员', icon: 'users' };
    case 'swarm': return { en: 'Manage Swarm', zh: '管理 Swarm', icon: 'users' };
    case 'call_kettu_tool': return { en: 'Run Yuyu Code tool', zh: '调用鱼鱼 Code 工具', icon: 'tool' };
    case 'ssh_exec': return { en: 'Run SSH command', zh: '执行 SSH 命令', icon: 'server' };
    case 'ssh_request_access': return { en: 'Request SSH access', zh: '申请 SSH 权限', icon: 'server' };
    default: return undefined;
  }
}

export interface ApprovalToolLabel {
  en: string;
  zh: string;
}

/** The rest of the iOS ToolName catalog is for verified calls only. The session menu
 * also looks up bare names, which are not enough to identify a tool on an approval. */
export function approvalToolLabel(tool: string): ApprovalToolLabel | undefined {
  const known = lookupKettuTool(tool);
  if (known !== undefined) return known;
  switch (tool) {
    case 'delete_artifact': return { en: 'Delete artifact', zh: '删除产物' };
    case 'list_artifact_versions': return { en: 'List artifact versions', zh: '列出产物版本' };
    case 'restore_artifact_version': return { en: 'Restore artifact version', zh: '恢复产物版本' };
    case 'list_artifact_types': return { en: 'List artifact types', zh: '列出产物类型' };
    case 'read_artifact_type': return { en: 'Read artifact type', zh: '读取产物类型' };
    case 'create_artifact_from_type': return { en: 'Create artifact from type', zh: '按类型创建产物' };
    case 'read_comments': return { en: 'Read comments', zh: '读取评论' };
    case 'reply_comment': return { en: 'Reply to comment', zh: '回复评论' };
    case 'resolve_comment': return { en: 'Resolve comment', zh: '解决评论' };
    case 'read_artifact_data': return { en: 'Read artifact data', zh: '读取产物数据' };
    case 'write_artifact_data': return { en: 'Write artifact data', zh: '写入产物数据' };
    case 'list_agents': return { en: 'List agents', zh: '列出智能体' };
    case 'rename_session': return { en: 'Rename session', zh: '重命名会话' };
    case 'archive_session': return { en: 'Archive session', zh: '归档会话' };
    case 'read_session_history': return { en: 'Read session history', zh: '读取会话历史' };
    case 'send_message': return { en: 'Send message', zh: '发送消息' };
    case 'set_plan': return { en: 'Update plan', zh: '更新计划' };
    case 'report_problem': return { en: 'Draft problem report', zh: '起草问题报告' };
    case 'browser_navigate_back': return { en: 'Go back', zh: '返回上一页' };
    case 'browser_reload': return { en: 'Reload page', zh: '重新载入网页' };
    case 'browser_press_key': return { en: 'Press key on page', zh: '在网页中按键' };
    case 'browser_scroll': return { en: 'Scroll page', zh: '滚动网页' };
    case 'browser_select_option': return { en: 'Choose option on page', zh: '在网页中选择' };
    case 'browser_take_screenshot': return { en: 'Browser screenshot', zh: '浏览器截图' };
    case 'browser_wait_for': return { en: 'Wait for page', zh: '等待网页' };
    case 'browser_console_messages': return { en: 'Read console', zh: '读取控制台' };
    case 'browser_network_requests': return { en: 'Read network requests', zh: '读取网络请求' };
    case 'browser_evaluate': return { en: 'Run script on page', zh: '在网页中运行脚本' };
    case 'browser_ask_user': return { en: 'Ask for your help', zh: '请你帮忙' };
    case 'browser_tabs': return { en: 'Browser tabs', zh: '浏览器标签页' };
    case 'device_open': return { en: 'Open device', zh: '打开设备' };
    case 'device_close': return { en: 'Close device', zh: '关闭设备' };
    case 'device_snapshot': return { en: 'Read device screen', zh: '读取设备屏幕' };
    case 'device_tap': return { en: 'Tap on device', zh: '在设备上轻点' };
    case 'device_fill': return { en: 'Fill in on device', zh: '在设备上填写' };
    case 'device_type': return { en: 'Type on device', zh: '在设备上输入' };
    case 'device_scroll': return { en: 'Scroll on device', zh: '在设备上滚动' };
    case 'device_swipe': return { en: 'Swipe on device', zh: '在设备上滑动' };
    case 'device_press_button': return { en: 'Press device button', zh: '按设备按键' };
    case 'device_rotate': return { en: 'Rotate device', zh: '旋转设备' };
    case 'device_install_app': return { en: 'Install app', zh: '安装应用' };
    case 'device_launch_app': return { en: 'Launch app', zh: '启动应用' };
    case 'device_terminate_app': return { en: 'Quit app', zh: '退出应用' };
    case 'device_open_url': return { en: 'Open link on device', zh: '在设备上打开链接' };
    case 'device_logs': return { en: 'Read device logs', zh: '读取设备日志' };
    case 'device_set_appearance': return { en: 'Set device appearance', zh: '切换设备外观' };
    case 'device_set_location': return { en: 'Set device location', zh: '设置设备位置' };
    case 'device_set_permission': return { en: 'Set app permission', zh: '设置应用权限' };
    case 'terminal_list': return { en: 'List terminals', zh: '列出终端' };
    case 'terminal_wait': return { en: 'Wait for terminal', zh: '等待终端' };
    case 'terminal_input': return { en: 'Type in terminal', zh: '在终端中输入' };
    case 'terminal_stop': return { en: 'Stop terminal', zh: '停止终端' };
    case 'terminal_rename': return { en: 'Rename terminal', zh: '重命名终端' };
    case 'computer_list_apps': return { en: 'List apps', zh: '列出应用' };
    case 'computer_list_windows': return { en: 'List windows', zh: '列出窗口' };
    case 'computer_get_window_state': return { en: 'Read window', zh: '读取窗口' };
    case 'computer_type_text': return { en: 'Type in app', zh: '在应用中输入' };
    case 'computer_press_key': return { en: 'Press key in app', zh: '在应用中按键' };
    case 'computer_hotkey': return { en: 'Press shortcut', zh: '按快捷键' };
    case 'computer_scroll': return { en: 'Scroll in app', zh: '在应用中滚动' };
    case 'computer_drag': return { en: 'Drag in app', zh: '在应用中拖动' };
    case 'computer_invoke_menu': return { en: 'Choose menu item', zh: '选择菜单项' };
    case 'marketplace_check': return { en: 'Check before publishing', zh: '发布前检查' };
    case 'marketplace_publish': return { en: 'Publish to Marketplace', zh: '发布到市场' };
    case 'marketplace_mine': return { en: 'List published', zh: '列出已发布的' };
    case 'marketplace_unlist': return { en: 'Unlist from Marketplace', zh: '从市场下架' };
    case 'create_workflow': return { en: 'Create workflow', zh: '创建工作流' };
    case 'open_settings': return { en: 'Open settings', zh: '打开设置' };
    case 'ssh_list_servers': return { en: 'List managed SSH servers', zh: '列出托管 SSH 服务器' };
    case 'ssh_read_file': return { en: 'Read remote SSH file', zh: '读取远程 SSH 文件' };
    default: return undefined;
  }
}

function humanizeSnakeCase(raw: string): string {
  const cleaned = raw.replace(/[_-]+/g, ' ').trim();
  if (cleaned.length === 0) return raw;
  return cleaned.charAt(0).toUpperCase() + cleaned.substring(1);
}

const STRICT_KETTU_TOOL_RE: RegExp = /^(?:kettu[:：][ \t]*|mcp__kettu__)([a-z0-9_]+)$/;
const AMBIGUOUS_KETTU_TOOL_RE: RegExp = /^kettu[_./]([a-z0-9_]+)$/;
const EXTERNAL_CLAUDE_MCP_RE: RegExp = /^mcp__(\S+?)__(\S+)$/;
const EXTERNAL_DOTTED_CALL_RE: RegExp = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/;
const JOINED_TOOL_RE: RegExp = /^(?:mcp__?)?kettu_([\w-]+)$/;
// Match isPluginToolName in src/shared/plugins.ts.
const PLUGIN_TOOL_RE: RegExp = /^([a-z0-9_]{1,24})__([a-z][a-z0-9_]{0,23})$/;

/** Only the display of joined names needs the list. Explicit server names stand on their own. */
export function unlistedJoinedTool(name: string): string | undefined {
  if (EXTERNAL_CLAUDE_MCP_RE.test(name)) return undefined;
  const tool = JOINED_TOOL_RE.exec(name)?.[1];
  return tool !== undefined && !YUYU_OWN_TOOLS.has(tool) ? tool : undefined;
}

function isNonCommandJsonInput(rawInput?: string): boolean {
  if (rawInput === undefined) return false;
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const obj = parsed as Record<string, unknown>;
    return !('command' in obj) && !('cmd' in obj);
  } catch {
    return false;
  }
}

function allowsAmbiguousShortTool(toolKind?: string, rawInput?: string): boolean {
  if (toolKind === undefined || toolKind.length === 0 || toolKind === 'other' || toolKind === 'switch_mode') {
    return true;
  }
  if (toolKind === 'execute') {
    return isNonCommandJsonInput(rawInput);
  }
  return false;
}

function matchOwnShortTool(part: string, allowAmbiguous: boolean): string | undefined {
  const strict = STRICT_KETTU_TOOL_RE.exec(part);
  if (strict !== null) return strict[1];
  if (allowAmbiguous) {
    const amb = AMBIGUOUS_KETTU_TOOL_RE.exec(part);
    if (amb !== null) return amb[1];
  }
  return undefined;
}

function builtinFallbackToolName(tool: string): string {
  if (tool === 'read_kettu_guide') return 'read_guide';
  if (tool === 'call_kettu_tool') return 'call_tool';
  return tool;
}

function formatKettuToolDisplay(tool: string, language: SessionMenuLanguage): ToolShortDisplay {
  const zh = language === 'zh-CN';
  const spec = lookupKettuTool(tool);
  if (spec !== undefined) {
    return { name: zh ? spec.zh : spec.en, icon: spec.icon };
  }
  const approval = approvalToolLabel(tool);
  if (approval !== undefined) {
    return { name: zh ? approval.zh : approval.en, icon: 'tool' };
  }
  const brand = zh ? '鱼鱼 Code' : 'Yuyu Code';
  const sep = zh ? '：' : ': ';
  return { name: `${brand}${sep}${builtinFallbackToolName(tool)}`, icon: 'tool' };
}

/**
 * Formats raw tool names (built-ins, `mcp__<server>__<tool>`, `<server>: <tool>`, script lists)
 * into clean human-readable short names matching iOS `ToolName.of` & `g4-thread` hi-fi.
 */
export function formatToolShortName(
  rawTitle: string,
  language: SessionMenuLanguage,
  toolKind?: string,
  rawInput?: string,
): ToolShortDisplay {
  const trimmed = rawTitle.trim();
  if (trimmed.length === 0) return { name: '', icon: 'tool' };
  const allowAmbiguous = allowsAmbiguousShortTool(toolKind, rawInput);
  if (/(?:^|,)\s*mcp__?kettu_(?:[\s,]|$)/.test(trimmed)) {
    return { name: rawTitle, icon: 'tool', keepName: allowAmbiguous };
  }

  // Pattern 0: script call lists and joined plugin names.
  if (trimmed.includes(',') || unlistedJoinedTool(trimmed) !== undefined) {
    const parts = trimmed.split(',').map((part: string): string => part.trim());
    let hasOwn = false;
    let allValid = parts.length > 0;
    const names: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const joined = unlistedJoinedTool(part);
      if (joined !== undefined) {
        const plugin = allowAmbiguous ? PLUGIN_TOOL_RE.exec(joined) : null;
        if (plugin === null) return { name: rawTitle, icon: 'tool', keepName: allowAmbiguous };
        hasOwn = true;
        names.push(`${plugin[1]}: ${plugin[2]}`);
        continue;
      }
      const own = matchOwnShortTool(part, allowAmbiguous);
      if (own !== undefined) {
        hasOwn = true;
        names.push(formatKettuToolDisplay(own, language).name);
        continue;
      }
      const extClaude = EXTERNAL_CLAUDE_MCP_RE.exec(part);
      if (extClaude !== null && extClaude[1] !== 'kettu') {
        names.push(`${extClaude[1]}: ${extClaude[2]}`);
        continue;
      }
      const extDotted = allowAmbiguous ? EXTERNAL_DOTTED_CALL_RE.exec(part) : null;
      if (extDotted !== null && extDotted[1] !== 'kettu') {
        names.push(`${extDotted[1]}: ${extDotted[2]}`);
        continue;
      }
      allValid = false;
    }
    if (hasOwn && allValid) {
      return { name: names.join(', '), icon: 'tool' };
    }
  }

  // Pattern 1: built-in calls (unambiguous always; kettu.x / kettu_x / kettu/x only when toolKind permits)
  const ownTool = matchOwnShortTool(trimmed, allowAmbiguous);
  if (ownTool !== undefined) {
    return formatKettuToolDisplay(ownTool, language);
  }

  // Pattern 2: external mcp__<server>__<tool>
  if (trimmed.startsWith('mcp__')) {
    const rest = trimmed.substring('mcp__'.length);
    const sep = rest.indexOf('__');
    if (sep > 0) {
      const server = rest.substring(0, sep);
      const tool = rest.substring(sep + 2);
      if (server !== 'kettu') {
        return { name: humanizeSnakeCase(tool), server, icon: 'mcp' };
      }
    }
  }

  // Pattern 3: direct bare built-in tool name (ambiguous; only when toolKind permits)
  if (allowAmbiguous) {
    const direct = lookupKettuTool(trimmed);
    if (direct !== undefined) {
      return { name: language === 'zh-CN' ? direct.zh : direct.en, icon: direct.icon };
    }
  }

  // Pattern 4: external `<server>: <tool>` (e.g., Codex MCP naming)
  const colon = trimmed.indexOf(':');
  if (colon > 0 && colon < trimmed.length - 1 && !trimmed.includes('://') && !trimmed.substring(0, colon).includes(' ')) {
    const server = trimmed.substring(0, colon).trim();
    const tool = trimmed.substring(colon + 1).trim();
    if (server.toLowerCase() !== 'kettu') {
      const displayTool = !tool.includes(' ') && tool.includes('_') ? humanizeSnakeCase(tool) : tool;
      return { name: displayTool, server, icon: 'mcp' };
    }
  }

  return { name: trimmed, icon: 'tool' };
}

// MARK: Conversation Export & Delegation Context Builders

export interface ConversationExportPayload {
  filename: string;
  content: string;
  messageCount: number;
  byteLength: number;
}

function sanitizeExportFilename(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .substring(0, 48);
  return slug.length > 0 ? slug : 'conversation';
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function buildConversationExportMarkdown(
  title: string,
  agentName: string,
  hostName: string,
  projectName: string,
  entries: ReadonlyArray<ThreadEntry>,
  language: SessionMenuLanguage,
): ConversationExportPayload {
  const zh = language === 'zh-CN';
  const lines: string[] = [];
  lines.push(`# ${title.trim().length > 0 ? title.trim() : (zh ? '会话记录' : 'Conversation')}`);
  const meta: string[] = [];
  if (agentName.length > 0) meta.push(agentName);
  if (projectName.length > 0) meta.push(projectName);
  if (hostName.length > 0) meta.push(hostName);
  if (meta.length > 0) lines.push(`_${meta.join(' · ')}_`);
  lines.push('');

  let messages = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.kind === 'user' && entry.approval !== true) {
      const body = (entry.text ?? '').trim();
      if (body.length === 0) continue;
      messages++;
      lines.push(`## ${zh ? '你' : 'You'}`);
      lines.push('');
      lines.push(body);
      lines.push('');
    } else if (entry.kind === 'assistant') {
      const body = ReplyCard.plain(entry.text ?? '').trim();
      if (body.length === 0) continue;
      messages++;
      lines.push(`## ${agentName.length > 0 ? agentName : (zh ? '助手' : 'Assistant')}`);
      lines.push('');
      lines.push(body);
      lines.push('');
    }
  }
  const content = lines.join('\n').trim() + '\n';
  return {
    filename: `${sanitizeExportFilename(title)}.md`,
    content,
    messageCount: messages,
    byteLength: utf8ByteLength(content),
  };
}

interface ExportJsonMessage {
  id: string;
  role: string;
  text: string;
  createdAt: number;
}

interface ExportJsonDocument {
  version: number;
  sessionId: string;
  title: string;
  agent: string;
  host: string;
  project: string;
  exportedAt: number;
  messages: ExportJsonMessage[];
}

export function buildConversationExportJson(
  sessionId: string,
  title: string,
  agentName: string,
  hostName: string,
  projectName: string,
  entries: ReadonlyArray<ThreadEntry>,
  exportedAt: number = Date.now(),
): ConversationExportPayload {
  const messages: ExportJsonMessage[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if ((entry.kind === 'user' && entry.approval !== true) || entry.kind === 'assistant') {
      const body = entry.kind === 'assistant' ? (entry.text ?? '') : (entry.text ?? '').trim();
      if (body.trim().length === 0) continue;
      messages.push({
        id: entry.id,
        role: entry.kind,
        text: body,
        createdAt: entry.createdAt,
      });
    }
  }
  const doc: ExportJsonDocument = {
    version: 1,
    sessionId,
    title,
    agent: agentName,
    host: hostName,
    project: projectName,
    exportedAt,
    messages,
  };
  const content = JSON.stringify(doc, null, 2) + '\n';
  return {
    filename: `${sanitizeExportFilename(title)}.json`,
    content,
    messageCount: messages.length,
    byteLength: utf8ByteLength(content),
  };
}

/** Builds a concise carried-context block for cross-computer delegation when the host doesn't return one. */
export function buildDelegateCarriedContext(entries: ReadonlyArray<ThreadEntry>, maxMessages: number = 8): string {
  const kept: string[] = [];
  for (let i = entries.length - 1; i >= 0 && kept.length < maxMessages; i--) {
    const e = entries[i];
    if ((e.kind === 'user' && e.approval !== true) || e.kind === 'assistant') {
      const raw = (e.kind === 'assistant' ? ReplyCard.plain(e.text ?? '') : (e.text ?? '')).trim();
      if (raw.length === 0) continue;
      const clipped = raw.length > 600 ? raw.substring(0, 600) + '…' : raw;
      kept.unshift(`${e.kind === 'user' ? 'User' : 'Assistant'}: ${clipped}`);
    }
  }
  return kept.join('\n\n');
}
