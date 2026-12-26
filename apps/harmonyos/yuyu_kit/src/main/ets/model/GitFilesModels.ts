// 1:1 port of Kettu for iOS GitTypes.swift + GitSteps.swift + FileTypes.swift / desktop files tree helpers.

import type { HighlightSpan } from './ArchivedSessionsModel';

export interface GitHubRepoSlug {
  owner: string;
  repo: string;
}

export interface GitRepoRef {
  root: string;
  gitDir: string;
}

export interface GitHeadInfo {
  branch: string | null;
  oid: string | null;
  detached: boolean;
}

export interface GitTrackingInfo {
  name: string;
  ahead: number;
  behind: number;
}

export interface GitRepoChangesCount {
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  insertions: number;
  deletions: number;
}

export type GitOperationKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'other';

export interface GitOperationState {
  kind: GitOperationKind;
  stepCurrent?: number;
  stepTotal?: number;
}

export interface GitCommitSummary {
  oid: string;
  subject: string;
  authoredAt: number;
  pushed: boolean;
}

export interface GitRemoteInfo {
  name: string;
  url: string;
  github: GitHubRepoSlug | null;
}

export type GitPushKind = 'remote' | 'noRemote' | 'unknownRemote' | 'localUpstream' | 'otherName';

export interface GitPushTarget {
  kind: GitPushKind;
  remote?: string;
  branch?: string;
  setUpstream?: boolean;
  github?: GitHubRepoSlug | null;
}

export interface GitRepoStatus {
  projectPath: string;
  repo: GitRepoRef | null;
  head: GitHeadInfo;
  upstream: GitTrackingInfo | null;
  base: GitTrackingInfo | null;
  changes: GitRepoChangesCount;
  operation: GitOperationState | null;
  commits: GitCommitSummary[];
  remote: GitRemoteInfo | null;
  defaultBranch: string | null;
  push: GitPushTarget | null;
  lastFetchedAt: number | null;
  updatedAt: number;
  stale: boolean;
}

export interface GitOperationResult {
  status: GitRepoStatus;
  log: string;
}

export interface GitChangedFileItem {
  path: string;
  oldPath?: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
  insertions: number;
  deletions: number;
  binary: boolean;
}

export interface GitCommitDetails {
  oid: string;
  parents: string[];
  subject: string;
  body: string;
  authorName: string;
  authorEmail: string;
  authoredAt: number;
  files: GitChangedFileItem[];
}

export type GitGhState = 'not-installed' | 'signed-out' | 'ready';

export interface GitToolsInfo {
  gitFound: boolean;
  gitVersion: string | null;
  ghState: GitGhState;
  ghVersion: string | null;
  ghAccount: string | null;
}

export interface GitCheckRun {
  name: string;
  outcome: 'passed' | 'failed' | 'pending';
  url: string | null;
  startedAt: number | null;
  completedAt: number | null;
}

export interface GitPullRequestChecks {
  state: 'none' | 'pending' | 'passing' | 'failing';
  passed: number;
  failed: number;
  pending: number;
  runs: GitCheckRun[];
}

export interface GitPullRequestAuthor {
  login: string;
  name: string | null;
  bot: boolean;
}

export interface GitPullRequestFull {
  url: string;
  owner: string;
  repo: string;
  number: number;
  title: string;
  state: 'open' | 'draft' | 'merged' | 'closed' | 'other';
  head: string;
  base: string;
  checks: GitPullRequestChecks;
  review: 'approved' | 'changes_requested' | 'review_required' | 'other' | null;
  mergeable: 'clean' | 'conflicting' | 'blocked' | 'unknown';
  updatedAt: number;
  author: GitPullRequestAuthor | null;
  createdAt: number;
  mergedAt: number | null;
  closedAt: number | null;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
}

export interface GitPullRequestDraft {
  title: string;
  body: string;
}

export type GitJourneyStepId = 'uncommitted' | 'local' | 'pushed' | 'pr' | 'merge';
export type GitJourneyState = 'done' | 'active' | 'warn' | 'idle';

export interface GitJourneyStep {
  id: GitJourneyStepId;
  state: GitJourneyState;
  count?: number;
  note?: string;
}

export type GitNextStepKind =
  | 'conflicts'
  | 'continue'
  | 'commit'
  | 'noBranch'
  | 'publishRepo'
  | 'diverged'
  | 'pull'
  | 'blocked'
  | 'publishBranch'
  | 'push'
  | 'prMerged'
  | 'prClosed'
  | 'prFailing'
  | 'prReady'
  | 'prWaiting'
  | 'createPr'
  | 'upToDate';

export interface GitNextStep {
  kind: GitNextStepKind;
  ahead: number;
  behind: number;
  dirtyCount: number;
  conflictCount: number;
  canPush: boolean;
  setUpstream: boolean;
  continueCommand?: string;
  branch?: string;
  defaultBranch?: string;
  compareUrl?: string;
  handoffPrompt?: string;
}

export function gitDirtyCount(status: GitRepoStatus): number {
  return status.changes.staged + status.changes.unstaged + status.changes.untracked + status.changes.conflicted;
}

export function gitContinueCommand(operation: GitOperationState | null): string | undefined {
  if (operation === null) return undefined;
  if (operation.kind === 'merge') return 'git merge --continue';
  if (operation.kind === 'rebase') return 'git rebase --continue';
  if (operation.kind === 'cherry-pick') return 'git cherry-pick --continue';
  if (operation.kind === 'revert') return 'git revert --continue';
  return undefined;
}

export function gitUnpushedCount(status: GitRepoStatus): number {
  if (status.upstream !== null) return status.upstream.ahead;
  let count = 0;
  for (let i = 0; i < status.commits.length; i++) {
    if (!status.commits[i].pushed) count++;
  }
  return count;
}

export function gitBehindCount(status: GitRepoStatus): number {
  return status.upstream?.behind ?? 0;
}

export function gitPushesToDefault(status: GitRepoStatus): boolean {
  if (status.push === null || status.push.kind !== 'remote') return false;
  const targetBranch = status.push.branch ?? status.head.branch;
  return targetBranch !== null && targetBranch !== undefined &&
    status.defaultBranch !== null && targetBranch === status.defaultBranch;
}

export function gitCompareUrl(status: GitRepoStatus): string | undefined {
  const gh = status.push?.github ?? status.remote?.github ?? null;
  const head = status.head.branch;
  const base = status.defaultBranch;
  if (gh === null || head === null || head.length === 0 || base === null || base === head) return undefined;
  return `https://github.com/${gh.owner}/${gh.repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?expand=1`;
}

export function gitPrReadyToMerge(pr: GitPullRequestFull): boolean {
  return pr.state === 'open' &&
    pr.mergeable === 'clean' &&
    pr.checks.state !== 'failing' &&
    pr.checks.state !== 'pending' &&
    pr.review !== 'changes_requested' &&
    pr.review !== 'review_required';
}

/** Computes the 5-step progress journey (`Changes -> Not pushed -> Pushed -> PR -> Merge`). */
export function computeGitJourney(
  status: GitRepoStatus,
  pr: GitPullRequestFull | null,
  ghState: GitGhState,
): GitJourneyStep[] {
  const dirty = gitDirtyCount(status);
  const unpushed = gitUnpushedCount(status);
  const behind = gitBehindCount(status);
  const hasRemote = status.remote !== null;

  const step1: GitJourneyStep = {
    id: 'uncommitted',
    state: status.changes.conflicted > 0 ? 'warn' : (dirty > 0 ? 'active' : 'done'),
    count: status.changes.conflicted > 0 ? status.changes.conflicted : dirty,
  };
  const step2: GitJourneyStep = {
    id: 'local',
    state: unpushed > 0 ? 'active' : (status.commits.length > 0 ? 'done' : 'idle'),
    count: unpushed,
  };
  const step3: GitJourneyStep = {
    id: 'pushed',
    state: behind > 0 ? 'warn' : (hasRemote && status.upstream !== null ? 'done' : 'idle'),
    count: behind > 0 ? behind : undefined,
    note: !hasRemote ? 'noRemote' : (behind > 0 ? 'behind' : (status.upstream !== null ? 'published' : 'unpublished')),
  };
  const step4: GitJourneyStep = {
    id: 'pr',
    state: pr !== null
      ? (pr.checks.state === 'failing' ? 'warn' : (pr.state === 'merged' || pr.checks.state === 'passing' ? 'done' : 'active'))
      : (ghState !== 'ready' ? 'idle' : 'idle'),
    count: pr?.number,
    note: pr !== null ? pr.state : (ghState === 'not-installed' ? 'noGh' : (ghState === 'signed-out' ? 'signIn' : undefined)),
  };
  const step5: GitJourneyStep = {
    id: 'merge',
    state: pr?.state === 'merged' ? 'done' : (pr !== null && gitPrReadyToMerge(pr) ? 'active' : 'idle'),
    note: pr?.state === 'merged' ? 'merged' : (pr !== null && gitPrReadyToMerge(pr) ? 'ready' : undefined),
  };
  return [step1, step2, step3, step4, step5];
}

/** Exact priority table from iOS `GitSteps.nextStep`. */
export function computeGitNextStep(
  status: GitRepoStatus,
  pr: GitPullRequestFull | null,
  ghState: GitGhState,
): GitNextStep {
  const dirty = gitDirtyCount(status);
  const ahead = gitUnpushedCount(status);
  const behind = gitBehindCount(status);
  const pushable = status.push !== null && status.push.kind === 'remote';
  const setUpstream = status.push?.setUpstream === true;
  const continueCmd = gitContinueCommand(status.operation);
  const branch = status.head.branch ?? undefined;
  const defaultBranch = status.defaultBranch ?? undefined;
  const compareUrl = gitCompareUrl(status);

  if (status.changes.conflicted > 0) {
    return {
      kind: 'conflicts',
      ahead,
      behind,
      dirtyCount: dirty,
      conflictCount: status.changes.conflicted,
      canPush: false,
      setUpstream,
      continueCommand: continueCmd,
      branch,
      defaultBranch,
      handoffPrompt: 'Please inspect and resolve the current Git merge conflicts, then verify everything builds.',
    };
  }
  if (status.operation !== null) {
    return {
      kind: 'continue',
      ahead,
      behind,
      dirtyCount: dirty,
      conflictCount: 0,
      canPush: false,
      setUpstream,
      continueCommand: continueCmd,
      branch,
      defaultBranch,
    };
  }
  if (dirty > 0) {
    return {
      kind: 'commit',
      ahead,
      behind,
      dirtyCount: dirty,
      conflictCount: 0,
      canPush: pushable && behind === 0,
      setUpstream,
      branch,
      defaultBranch,
    };
  }
  if (status.head.detached || status.head.branch === null || status.push === null) {
    return {
      kind: 'noBranch',
      ahead,
      behind,
      dirtyCount: 0,
      conflictCount: 0,
      canPush: false,
      setUpstream: false,
      branch,
      defaultBranch,
    };
  }
  if (status.push.kind === 'noRemote') {
    return {
      kind: 'publishRepo',
      ahead,
      behind,
      dirtyCount: 0,
      conflictCount: 0,
      canPush: ghState === 'ready',
      setUpstream: true,
      branch,
      defaultBranch,
    };
  }
  if (ahead > 0 && behind > 0) {
    return {
      kind: 'diverged',
      ahead,
      behind,
      dirtyCount: 0,
      conflictCount: 0,
      canPush: false,
      setUpstream,
      branch,
      defaultBranch,
      handoffPrompt: `Please rebase ${branch ?? 'this branch'} onto its upstream and resolve any conflicts.`,
    };
  }
  if (behind > 0) {
    return {
      kind: 'pull',
      ahead,
      behind,
      dirtyCount: 0,
      conflictCount: 0,
      canPush: false,
      setUpstream,
      branch,
      defaultBranch,
    };
  }
  if (status.push.kind !== 'remote') {
    return {
      kind: 'blocked',
      ahead,
      behind,
      dirtyCount: 0,
      conflictCount: 0,
      canPush: false,
      setUpstream: false,
      branch,
      defaultBranch,
    };
  }
  if (setUpstream && status.commits.length > 0) {
    return {
      kind: 'publishBranch',
      ahead,
      behind: 0,
      dirtyCount: 0,
      conflictCount: 0,
      canPush: true,
      setUpstream: true,
      branch,
      defaultBranch,
    };
  }
  if (ahead > 0) {
    return {
      kind: 'push',
      ahead,
      behind: 0,
      dirtyCount: 0,
      conflictCount: 0,
      canPush: true,
      setUpstream: false,
      branch,
      defaultBranch,
      compareUrl,
    };
  }
  if (pr !== null) {
    if (pr.state === 'merged') {
      return { kind: 'prMerged', ahead: 0, behind: 0, dirtyCount: 0, conflictCount: 0, canPush: false, setUpstream: false, branch, defaultBranch };
    }
    if (pr.state === 'closed') {
      return { kind: 'prClosed', ahead: 0, behind: 0, dirtyCount: 0, conflictCount: 0, canPush: false, setUpstream: false, branch, defaultBranch };
    }
    if (pr.checks.state === 'failing') {
      return {
        kind: 'prFailing',
        ahead: 0,
        behind: 0,
        dirtyCount: 0,
        conflictCount: 0,
        canPush: false,
        setUpstream: false,
        branch,
        defaultBranch,
        handoffPrompt: `Please check the failing CI checks on PR #${pr.number} (${pr.url}) and fix them.`,
      };
    }
    if (gitPrReadyToMerge(pr)) {
      return { kind: 'prReady', ahead: 0, behind: 0, dirtyCount: 0, conflictCount: 0, canPush: false, setUpstream: false, branch, defaultBranch };
    }
    return { kind: 'prWaiting', ahead: 0, behind: 0, dirtyCount: 0, conflictCount: 0, canPush: false, setUpstream: false, branch, defaultBranch };
  }
  if (compareUrl !== undefined && ghState === 'ready') {
    return { kind: 'createPr', ahead: 0, behind: 0, dirtyCount: 0, conflictCount: 0, canPush: false, setUpstream: false, branch, defaultBranch, compareUrl };
  }
  return { kind: 'upToDate', ahead: 0, behind: 0, dirtyCount: 0, conflictCount: 0, canPush: false, setUpstream: false, branch, defaultBranch, compareUrl };
}

/** Suggests initial PR title & body from branch name and unmerged commit subjects. */
export function suggestPullRequestDraft(branch: string, commitSubjects: string[]): GitPullRequestDraft {
  if (commitSubjects.length === 1) {
    return { title: commitSubjects[0].trim(), body: '' };
  }
  const slash = branch.lastIndexOf('/');
  const leaf = slash >= 0 ? branch.slice(slash + 1) : branch;
  const cleaned = leaf.replace(/[-_]+/g, ' ').trim();
  const title = cleaned.length > 0 ? cleaned[0].toUpperCase() + cleaned.slice(1) : branch;
  const bodyLines: string[] = [];
  for (let i = commitSubjects.length - 1; i >= 0; i--) {
    const s = commitSubjects[i].trim();
    if (s.length > 0) bodyLines.push(`- ${s}`);
  }
  return { title, body: bodyLines.join('\n') };
}

/** Combines commit summary + optional body matching iOS `CommitSheet`. */
export function formatCommitMessage(summary: string, description: string): string {
  const head = summary.trim();
  const body = description.trim();
  if (body.length === 0) return head;
  return `${head}\n\n${body}`;
}

export function splitCommitMessage(full: string): { summary: string; description: string } {
  const normalized = full.replace(/\r\n?/g, '\n').trim();
  const nl = normalized.indexOf('\n');
  if (nl < 0) return { summary: normalized, description: '' };
  return {
    summary: normalized.slice(0, nl).trim(),
    description: normalized.slice(nl + 1).trim(),
  };
}

export function isValidGitHubRepoName(name: string): boolean {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 100 || trimmed === '.' || trimmed === '..') return false;
  return /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/.test(trimmed);
}

// MARK: - Files Tree & Path Validation Helpers

export interface ProjectFolderList {
  files: string[];
  folders: string[];
  truncated: boolean;
}

export interface IgnoredFileTree {
  files: string[];
  folders: string[];
  reads: Map<string, ProjectFolderList>;
}

/** Only a listed root or a child still reachable through fresh parent listings can be read. */
export function isLazyIgnoredFolder(
  path: string,
  roots: Set<string>,
  reads: Map<string, ProjectFolderList>,
): boolean {
  let folder = path;
  while (folder.length > 0) {
    if (roots.has(folder)) return true;
    const parent = parentFolderOf(folder);
    if (!reads.get(parent)?.folders.includes(folder)) return false;
    folder = parent;
  }
  return false;
}

export interface FileTreeRow {
  ignored?: boolean;
  matchRanges?: EditorFindMatch[];
  path: string;
  name: string;
  folder: boolean;
  depth: number;
  expanded: boolean;
  hidden: boolean;
  changed: boolean;
  gitStatus?: string;
}

/** Returns parent folder of a project-relative path (`""` for root-level entries). */
export function parentFolderOf(relPath: string): string {
  const clean = relPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const slash = clean.lastIndexOf('/');
  return slash > 0 ? clean.slice(0, slash) : '';
}

/** Returns all ancestor folder paths above a relative file/folder path. */
export function foldersAbove(relPath: string): string[] {
  const parts = relPath.replace(/\\/g, '/').split('/').filter((s: string): boolean => s.length > 0);
  const out: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    out.push(parts.slice(0, i + 1).join('/'));
  }
  return out;
}

/** Validates a relative file/folder path for `files.create` / `files.rename`. */
export function isValidProjectRelativePath(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.includes('\0')) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return false;
  const parts = trimmed.replace(/\\/g, '/').split('/');
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (seg.length === 0 || seg === '.' || seg === '..' || seg === '.git') return false;
  }
  return true;
}

/**
 * Deduplicates nested paths so copying/deleting both `dir` and `dir/child.ts` only sends `dir`,
 * matching desktop `outermost()`.
 */
export function outermostPaths(paths: string[]): string[] {
  const normalized = Array.from(new Set(paths.map((p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, ''))))
    .filter((p: string): boolean => p.length > 0)
    .sort((a: string, b: string): number => a.length - b.length);
  const out: string[] = [];
  for (let i = 0; i < normalized.length; i++) {
    const candidate = normalized[i];
    let covered = false;
    for (let j = 0; j < out.length; j++) {
      if (candidate === out[j] || candidate.startsWith(out[j] + '/')) {
        covered = true;
        break;
      }
    }
    if (!covered) out.push(candidate);
  }
  return out;
}

function isHiddenPath(relPath: string): boolean {
  const parts = relPath.split('/');
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith('.')) return true;
  }
  return false;
}

interface RankedPath {
  path: string;
  score: number;
  positions: number[];
}

// U+0130 lowercases to two code units. Keep offsets in the original UTF-16 text.
function foldPath(text: string): string {
  return text.replace(/İ/g, 'I').toLowerCase().replace(/ς/g, 'σ');
}

// Like the iPhone path filter, scan forward to the first complete match and
// backward to tighten it. Keep only the best rows while scanning large trees.
function rankFilePaths(paths: string[], query: string, limit: number): RankedPath[] {
  const letters = Array.from(foldPath(query.replace(/\s+/g, '')));
  const positions = new Array<number>(letters.length);
  const best: RankedPath[] = [];
  for (const path of paths) {
    const lower = foldPath(path);
    let at = 0;
    for (const letter of letters) {
      at = lower.indexOf(letter, at);
      if (at < 0) break;
      at += letter.length;
    }
    if (at < 0) continue;
    const nameStart = path.lastIndexOf('/') + 1;
    let score = -path.length / 1000;
    for (let i = letters.length - 1; i >= 0; i--) {
      const end = at;
      at = lower.lastIndexOf(letters[i], at - letters[i].length);
      positions[i] = at;
      score += 1;
      if (i + 1 < letters.length && at + letters[i].length === end) score += 5;
      if (at === 0 || '/-_. '.includes(path[at - 1])) score += 4;
      if (at >= nameStart) score += 2;
    }
    let low = 0;
    let high = best.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const other = best[mid];
      if (score > other.score || (score === other.score && path < other.path)) high = mid;
      else low = mid + 1;
    }
    if (low >= limit) continue;
    best.splice(low, 0, { path, score, positions: positions.slice() });
    if (best.length > limit) best.pop();
  }
  return best;
}

/** Split a whole search line or a displayed part of a path at its match boundaries. */
export function fileMatchSpans(text: string, matches: EditorFindMatch[], offset: number = 0): HighlightSpan[] {
  const spans: HighlightSpan[] = [];
  let cursor = 0;
  for (const range of matches) {
    const start = range.start - offset;
    if (start < 0 || start >= text.length) continue;
    if (start > cursor) spans.push({ text: text.slice(cursor, start), matched: false });
    cursor = start + range.length;
    const last = spans[spans.length - 1];
    if (last?.matched) last.text += text.slice(start, cursor);
    else spans.push({ text: text.slice(start, cursor), matched: true });
  }
  if (cursor < text.length) spans.push({ text: text.slice(cursor), matched: false });
  return spans;
}

/**
 * Builds a flat visible folder-first tree of project files respecting expanded folders,
 * hidden-file filter, changes-only filter, and optional fuzzy name query.
 */
export function buildFileTreeRows(
  paths: string[],
  expandedFolders: Set<string>,
  showHidden: boolean,
  changesByPath: Map<string, string>,
  changesOnly: boolean,
  filterQuery: string,
  folders: string[] = [],
  ignored?: IgnoredFileTree,
): FileTreeRow[] {
  if (ignored !== undefined && !changesOnly) {
    const roots = new Set<string>(ignored.folders);
    const files = new Set<string>(paths);
    const allFolders = folders.concat(ignored.folders);
    const normal = new Set<string>();
    for (const path of paths.concat(folders)) {
      if (!showHidden && isHiddenPath(path)) continue;
      normal.add(path);
      let parent = parentFolderOf(path);
      while (parent.length > 0 && !normal.has(parent)) {
        normal.add(parent);
        parent = parentFolderOf(parent);
      }
    }
    for (const file of ignored.files) files.add(file);
    ignored.reads.forEach((list: ProjectFolderList, path: string): void => {
      if (!isLazyIgnoredFolder(path, roots, ignored.reads)) return;
      for (const file of list.files) files.add(file);
      for (const folder of list.folders) allFolders.push(folder);
    });
    const rows = buildFileTreeRows(Array.from(files), expandedFolders, showHidden, changesByPath,
      false, filterQuery, allFolders);
    for (const row of rows) row.ignored = !normal.has(row.path);
    return rows;
  }
  const q = filterQuery.trim();
  const filtered: string[] = [];
  for (let i = 0; i < paths.length; i++) {
    const p = paths[i].replace(/\\/g, '/');
    if (!showHidden && isHiddenPath(p)) continue;
    if (changesOnly && !changesByPath.has(p)) continue;
    filtered.push(p);
  }
  if (q.length > 0) {
    // Flat match list when searching
    return rankFilePaths(filtered, q, 250).map((match: RankedPath): FileTreeRow => {
      const p = match.path;
      const slash = p.lastIndexOf('/');
      return {
        path: p,
        matchRanges: match.positions.map((start: number): EditorFindMatch =>
          ({ start, length: (p.codePointAt(start) ?? 0) > 0xffff ? 2 : 1 })),
        name: slash >= 0 ? p.slice(slash + 1) : p,
        folder: false,
        depth: 0,
        expanded: false,
        hidden: isHiddenPath(p),
        changed: changesByPath.has(p),
        gitStatus: changesByPath.get(p),
      };
    });
  }

  const folderSet = new Set<string>();
  const changedFolders = new Set<string>();
  const childrenByParent = new Map<string, { folders: string[]; files: string[] }>();

  const ensureBucket = (parent: string): { folders: string[]; files: string[] } => {
    let b = childrenByParent.get(parent);
    if (b === undefined) {
      b = { folders: [], files: [] };
      childrenByParent.set(parent, b);
    }
    return b;
  };

  for (let i = 0; i < filtered.length; i++) {
    const p = filtered[i];
    const isChanged = changesByPath.has(p);
    const ancestors = foldersAbove(p);
    for (let a = 0; a < ancestors.length; a++) {
      const dir = ancestors[a];
      if (!folderSet.has(dir)) {
        folderSet.add(dir);
        ensureBucket(parentFolderOf(dir)).folders.push(dir);
      }
      if (isChanged) changedFolders.add(dir);
    }
    ensureBucket(parentFolderOf(p)).files.push(p);
  }

  if (!changesOnly) {
    for (const folder of folders) {
      if (!showHidden && isHiddenPath(folder)) continue;
      for (const dir of foldersAbove(folder).concat([folder])) {
        if (folderSet.has(dir)) continue;
        folderSet.add(dir);
        ensureBucket(parentFolderOf(dir)).folders.push(dir);
      }
    }
  }

  const rows: FileTreeRow[] = [];
  const walk = (parent: string, depth: number): void => {
    const bucket = childrenByParent.get(parent);
    if (bucket === undefined) return;
    bucket.folders.sort((a: string, b: string): number => a.localeCompare(b));
    bucket.files.sort((a: string, b: string): number => a.localeCompare(b));
    for (let i = 0; i < bucket.folders.length; i++) {
      const dir = bucket.folders[i];
      const slash = dir.lastIndexOf('/');
      const isExpanded = expandedFolders.has(dir) || changesOnly;
      rows.push({
        path: dir,
        name: slash >= 0 ? dir.slice(slash + 1) : dir,
        folder: true,
        depth,
        expanded: isExpanded,
        hidden: isHiddenPath(dir),
        changed: changedFolders.has(dir),
      });
      if (isExpanded) walk(dir, depth + 1);
    }
    for (let i = 0; i < bucket.files.length; i++) {
      const file = bucket.files[i];
      const slash = file.lastIndexOf('/');
      rows.push({
        path: file,
        name: slash >= 0 ? file.slice(slash + 1) : file,
        folder: false,
        depth,
        expanded: false,
        hidden: isHiddenPath(file),
        changed: changesByPath.has(file),
        gitStatus: changesByPath.get(file),
      });
    }
  };
  walk('', 0);
  return rows;
}

// MARK: - File Write Limits, UTF-8 Sizing, Find & Replace, Indent, and Git Gutter Changes (D3)

export const FILE_WRITE_TEXT_BYTES: number = 1024 * 1024;
export const FILE_WRITE_HTML_BYTES: number = 10_000_000;

export interface FileWritten {
  version: string;
  size: number;
}

export function fileWriteLimitFor(path: string): number {
  const lower = path.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    return FILE_WRITE_HTML_BYTES;
  }
  return FILE_WRITE_TEXT_BYTES;
}

/** Pure UTF-8 byte length calculation without Node.js or DOM globals. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xDC00 && next <= 0xDFFF) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export interface EditorFindOptions {
  matchCase: boolean;
  wholeWord: boolean;
  useRegex: boolean;
}

export interface EditorFindMatch {
  start: number;
  length: number;
}

function escapeRegExpLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// A word edge must not split adjacent letters, numbers, combining marks or underscores.
const EDITOR_WORD_EDGE = '(?:(?<![\\p{L}\\p{N}\\p{M}_])|(?![\\p{L}\\p{N}\\p{M}_]))';

/** Pure search engine matching iOS `EditorFindEngine.findMatches` (matchCase, wholeWord, regex). */
export function findEditorMatches(
  text: string,
  query: string,
  options: EditorFindOptions,
): EditorFindMatch[] {
  if (query.length === 0 || text.length === 0) return [];
  const base = options.useRegex ? query : escapeRegExpLiteral(query);
  const pattern = options.wholeWord ? `${EDITOR_WORD_EDGE}(?:${base})${EDITOR_WORD_EDGE}` : base;
  const flags = (options.matchCase ? 'gm' : 'gim') + (options.wholeWord ? 'u' : '');
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, flags);
  } catch {
    return [];
  }
  const matches: EditorFindMatch[] = [];
  let match: RegExpExecArray | null = regex.exec(text);
  while (match !== null) {
    if (match[0].length > 0) {
      matches.push({ start: match.index, length: match[0].length });
      if (matches.length >= 10000) break;
    } else {
      // In Unicode mode starting halfway through a surrogate pair would repeat the same match.
      const point = text.codePointAt(regex.lastIndex);
      regex.lastIndex += options.wholeWord && point !== undefined && point > 0xffff ? 2 : 1;
    }
    match = regex.exec(text);
  }
  return matches;
}

/** Replaces a single match range in `text` with `replacement`. */
export function replaceEditorMatch(
  text: string,
  match: EditorFindMatch,
  replacement: string,
): string {
  if (match.start < 0 || match.start + match.length > text.length) return text;
  return text.slice(0, match.start) + replacement + text.slice(match.start + match.length);
}

/** Replaces every match in `text` from back to front matching iOS `EditorFindEngine.replaceAll`. */
export function replaceAllEditorMatches(
  text: string,
  query: string,
  replacement: string,
  options: EditorFindOptions,
): string {
  const matches = findEditorMatches(text, query, options);
  if (matches.length === 0) return text;
  let out = text;
  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i];
    out = out.slice(0, m.start) + replacement + out.slice(m.start + m.length);
  }
  return out;
}

export interface EditorIndentResult {
  text: string;
  start: number;
  end: number;
}

/** Indents or outdents the lines spanning `[selectionStart, selectionEnd]` by 2 spaces. */
export function adjustEditorIndent(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  outdent: boolean,
): EditorIndentResult {
  const clampedStart = Math.max(0, Math.min(text.length, selectionStart));
  const clampedEnd = Math.max(clampedStart, Math.min(text.length, selectionEnd));
  const lineStart = text.lastIndexOf('\n', Math.max(0, clampedStart - 1)) + 1;
  const nextNl = text.indexOf('\n', clampedEnd);
  const lineEnd = nextNl >= 0 ? nextNl : text.length;
  const segment = text.slice(lineStart, lineEnd);
  const lines = segment.split('\n');
  let deltaFirst = 0;
  let deltaTotal = 0;
  const updated: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (outdent) {
      if (line.startsWith('  ')) {
        updated.push(line.slice(2));
        if (i === 0) deltaFirst = -2;
        deltaTotal -= 2;
      } else if (line.startsWith('\t') || line.startsWith(' ')) {
        updated.push(line.slice(1));
        if (i === 0) deltaFirst = -1;
        deltaTotal -= 1;
      } else {
        updated.push(line);
      }
    } else {
      updated.push('  ' + line);
      if (i === 0) deltaFirst = 2;
      deltaTotal += 2;
    }
  }
  const nextText = text.slice(0, lineStart) + updated.join('\n') + text.slice(lineEnd);
  return {
    text: nextText,
    start: Math.max(lineStart, clampedStart + deltaFirst),
    end: Math.max(lineStart, clampedEnd + deltaTotal),
  };
}

export interface EditorLineChanges {
  changedLines: number[];
  removedBeforeLines: number[];
}

/**
 * Computes 1-based changed lines (green bar) and deletion notches (red caret before line)
 * by comparing `oldText` vs `newText` using prefix/suffix trimming and LCS on the changed slice.
 */
export function computeEditorLineChanges(
  oldText: string | undefined,
  newText: string,
  isNewFile: boolean,
): EditorLineChanges {
  const newLines = newText.length === 0 ? [] : newText.split('\n');
  if (isNewFile || oldText === undefined) {
    if (!isNewFile) return { changedLines: [], removedBeforeLines: [] };
    const all: number[] = [];
    for (let i = 0; i < newLines.length; i++) all.push(i + 1);
    return { changedLines: all, removedBeforeLines: [] };
  }
  const oldLines = oldText.length === 0 ? [] : oldText.split('\n');
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  const newMid = newLines.slice(prefix, newLines.length - suffix);
  if (oldMid.length === 0 && newMid.length === 0) {
    return { changedLines: [], removedBeforeLines: [] };
  }
  const changed: number[] = [];
  const removedBefore: number[] = [];

  if (oldMid.length === 0) {
    for (let i = 0; i < newMid.length; i++) changed.push(prefix + i + 1);
    return { changedLines: changed, removedBeforeLines: removedBefore };
  }
  if (newMid.length === 0) {
    removedBefore.push(Math.min(newLines.length + 1, prefix + 1));
    return { changedLines: changed, removedBeforeLines: removedBefore };
  }
  // Bounded LCS for crisp per-line git gutter markers; falls back to whole-mid block for huge files
  if (oldMid.length * newMid.length > 250_000) {
    for (let i = 0; i < newMid.length; i++) changed.push(prefix + i + 1);
    return { changedLines: changed, removedBeforeLines: removedBefore };
  }
  const m = oldMid.length;
  const n = newMid.length;
  const dp: number[][] = [];
  for (let i = 0; i <= m; i++) {
    const row: number[] = [];
    for (let j = 0; j <= n; j++) row.push(0);
    dp.push(row);
  }
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldMid[i] === newMid[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }
  let i = 0;
  let j = 0;
  let pendingDeletion = false;
  while (i < m || j < n) {
    if (i < m && j < n && oldMid[i] === newMid[j]) {
      if (pendingDeletion) {
        removedBefore.push(prefix + j + 1);
        pendingDeletion = false;
      }
      i++;
      j++;
    } else if (j < n && (i === m || dp[i][j + 1] >= dp[i + 1][j])) {
      changed.push(prefix + j + 1);
      pendingDeletion = false;
      j++;
    } else {
      pendingDeletion = true;
      i++;
    }
  }
  if (pendingDeletion) {
    removedBefore.push(prefix + j + 1);
  }
  return { changedLines: changed, removedBeforeLines: removedBefore };
}
