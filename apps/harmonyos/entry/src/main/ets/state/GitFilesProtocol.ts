// Pure TS wire protocol builders & parsers for Pillar 2:
// - All Git read/write/AI-draft RPCs (`git.status`, `git.tools`, `git.currentPullRequest`,
//   `git.commit`, `git.branches`, `git.fetch`, `git.pull`, `git.push`, `git.commitChanges`,
//   `git.discardChanges`, `git.switchBranch`, `git.publishBranch`, `git.publish`,
//   `git.createPullRequest`, `git.commitMessage`, `git.pullRequestDraft`) + `git.pr` event
// - All Files write RPCs (`files.create`, `files.rename`, `files.copy`, `files.delete`).

import type {
  FileWritten,
  GitChangedFileItem,
  GitCheckRun,
  GitCommitDetails,
  GitCommitSummary,
  GitGhState,
  GitHubReference,
  GitHubRepoSlug,
  GitOperationKind,
  GitOperationResult,
  GitOperationState,
  GitPullRequestAuthor,
  GitPullRequestDraft,
  GitPullRequestFull,
  GitPushKind,
  GitPushTarget,
  GitRemoteInfo,
  GitRepoStatus,
  GitToolsInfo,
  GitTrackingInfo,
} from '../../../../../yuyu_kit/src/main/ets/index';

import { parseGitHubReference } from '../../../../../yuyu_kit/src/main/ets/model/GitHubReference';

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

function optNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function parseSlug(v: unknown): GitHubRepoSlug | null {
  const o = obj(v);
  if (o === undefined) return null;
  const owner = str(o.owner);
  const repo = str(o.repo);
  return owner.length > 0 && repo.length > 0 ? { owner, repo } : null;
}

function parseTracking(v: unknown): GitTrackingInfo | null {
  const o = obj(v);
  if (o === undefined) return null;
  const name = str(o.name);
  if (name.length === 0) return null;
  return {
    name,
    ahead: Math.max(0, Math.round(num(o.ahead))),
    behind: Math.max(0, Math.round(num(o.behind))),
  };
}

function parseOperationState(v: unknown): GitOperationState | null {
  const o = obj(v);
  if (o === undefined) return null;
  const rawKind = str(o.kind);
  const kind: GitOperationKind =
    rawKind === 'merge' || rawKind === 'rebase' || rawKind === 'cherry-pick' || rawKind === 'revert'
      ? rawKind
      : 'other';
  const out: GitOperationState = { kind };
  if (Array.isArray(o.step) && o.step.length >= 2) {
    out.stepCurrent = Math.max(0, Math.round(num(o.step[0])));
    out.stepTotal = Math.max(0, Math.round(num(o.step[1])));
  }
  return out;
}

function parsePushTarget(v: unknown): GitPushTarget | null {
  const o = obj(v);
  if (o === undefined) return null;
  const rawKind = str(o.kind);
  const kind: GitPushKind =
    rawKind === 'remote' || rawKind === 'noRemote' || rawKind === 'unknownRemote' ||
    rawKind === 'localUpstream' || rawKind === 'otherName'
      ? rawKind
      : 'noRemote';
  const out: GitPushTarget = { kind };
  const remote = optStr(o.remote);
  if (remote !== undefined) out.remote = remote;
  const branch = optStr(o.branch);
  if (branch !== undefined) out.branch = branch;
  if (typeof o.setUpstream === 'boolean') out.setUpstream = o.setUpstream;
  if (o.github !== undefined) out.github = parseSlug(o.github);
  return out;
}

export function parseGitRepoStatus(raw: unknown): GitRepoStatus | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const projectPath = str(o.projectPath);
  const repoObj = obj(o.repo);
  const repo = repoObj !== undefined && str(repoObj.root).length > 0
    ? { root: str(repoObj.root), gitDir: str(repoObj.gitDir) }
    : null;
  const headObj = obj(o.head);
  const changesObj = obj(o.changes);
  const commits: GitCommitSummary[] = [];
  if (Array.isArray(o.commits)) {
    for (let i = 0; i < o.commits.length; i++) {
      const c = obj(o.commits[i]);
      if (c === undefined) continue;
      const oid = str(c.oid);
      if (oid.length === 0) continue;
      commits.push({
        oid,
        subject: str(c.subject),
        authoredAt: num(c.authoredAt),
        pushed: c.pushed === true,
      });
    }
  }
  const remObj = obj(o.remote);
  const remote: GitRemoteInfo | null = remObj !== undefined && str(remObj.name).length > 0
    ? { name: str(remObj.name), url: str(remObj.url), github: parseSlug(remObj.github) }
    : null;

  return {
    projectPath,
    repo,
    head: {
      branch: typeof headObj?.branch === 'string' && headObj.branch.length > 0 ? headObj.branch : null,
      oid: typeof headObj?.oid === 'string' && headObj.oid.length > 0 ? headObj.oid : null,
      detached: headObj?.detached === true,
    },
    upstream: parseTracking(o.upstream),
    base: parseTracking(o.base),
    changes: {
      staged: Math.max(0, Math.round(num(changesObj?.staged))),
      unstaged: Math.max(0, Math.round(num(changesObj?.unstaged))),
      untracked: Math.max(0, Math.round(num(changesObj?.untracked))),
      conflicted: Math.max(0, Math.round(num(changesObj?.conflicted))),
      insertions: Math.max(0, Math.round(num(changesObj?.insertions))),
      deletions: Math.max(0, Math.round(num(changesObj?.deletions))),
    },
    operation: parseOperationState(o.operation),
    commits,
    remote,
    defaultBranch: typeof o.defaultBranch === 'string' && o.defaultBranch.length > 0 ? o.defaultBranch : null,
    push: parsePushTarget(o.push),
    lastFetchedAt: optNum(o.lastFetchedAt) ?? null,
    updatedAt: num(o.updatedAt, Date.now()),
    stale: o.stale === true,
  };
}

/** Unwraps `{ status: GitStatus, log: string }` returned by mutating git RPCs. */
export function parseGitOperationResult(raw: unknown): GitOperationResult | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const status = parseGitRepoStatus(o.status ?? o);
  if (status === null) return null;
  return { status, log: str(o.log) };
}

export function parseGitToolsInfo(raw: unknown): GitToolsInfo {
  const o = obj(raw);
  const gitObj = obj(o?.git);
  const ghObj = obj(o?.gh);
  const rawGhState = str(ghObj?.state);
  const ghState: GitGhState =
    rawGhState === 'ready' || rawGhState === 'signed-out' || rawGhState === 'not-installed'
      ? rawGhState
      : 'not-installed';
  return {
    gitFound: gitObj?.found === true,
    gitVersion: typeof gitObj?.version === 'string' ? gitObj.version : null,
    ghState,
    ghVersion: typeof ghObj?.version === 'string' ? ghObj.version : null,
    ghAccount: typeof ghObj?.account === 'string' ? ghObj.account : null,
  };
}

export function parseGitChangedFiles(raw: unknown): GitChangedFileItem[] {
  if (!Array.isArray(raw)) return [];
  const out: GitChangedFileItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const f = obj(raw[i]);
    if (f === undefined) continue;
    const path = str(f.path);
    if (path.length === 0) continue;
    out.push({
      path,
      oldPath: optStr(f.oldPath),
      status: str(f.status, 'modified'),
      staged: f.staged === true,
      unstaged: f.unstaged === true,
      insertions: Math.max(0, Math.round(num(f.insertions))),
      deletions: Math.max(0, Math.round(num(f.deletions))),
      binary: f.binary === true,
    });
  }
  return out;
}

export function parseGitCommitDetails(raw: unknown): GitCommitDetails | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const oid = str(o.oid);
  if (oid.length === 0) return null;
  const parents: string[] = [];
  if (Array.isArray(o.parents)) {
    for (let i = 0; i < o.parents.length; i++) {
      if (typeof o.parents[i] === 'string') parents.push(o.parents[i] as string);
    }
  }
  return {
    oid,
    parents,
    subject: str(o.subject),
    body: str(o.body),
    authorName: str(o.authorName),
    authorEmail: str(o.authorEmail),
    authoredAt: num(o.authoredAt),
    files: parseGitChangedFiles(o.files),
  };
}

export function parseGitPullRequestFull(raw: unknown): GitPullRequestFull | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const url = str(o.url);
  const number = Math.round(num(o.number));
  if (url.length === 0 || number <= 0) return null;
  const rawState = str(o.state).toLowerCase();
  const state: 'open' | 'draft' | 'merged' | 'closed' | 'other' =
    rawState === 'open' || rawState === 'draft' || rawState === 'merged' || rawState === 'closed'
      ? rawState
      : 'other';
  const checksObj = obj(o.checks);
  const rawCState = str(checksObj?.state);
  const cState: 'none' | 'pending' | 'passing' | 'failing' =
    rawCState === 'pending' || rawCState === 'passing' || rawCState === 'failing' ? rawCState : 'none';
  const runs: GitCheckRun[] = [];
  if (checksObj !== undefined && Array.isArray(checksObj.runs)) {
    for (let i = 0; i < checksObj.runs.length; i++) {
      const r = obj(checksObj.runs[i]);
      if (r === undefined) continue;
      const name = str(r.name);
      if (name.length === 0) continue;
      const ro = str(r.outcome);
      runs.push({
        name,
        outcome: ro === 'passed' || ro === 'failed' ? ro : 'pending',
        url: typeof r.url === 'string' && r.url.length > 0 ? r.url : null,
        startedAt: optNum(r.startedAt) ?? null,
        completedAt: optNum(r.completedAt) ?? null,
      });
    }
  }
  const rawReview = optStr(o.review);
  const review: 'approved' | 'changes_requested' | 'review_required' | 'other' | null =
    rawReview === undefined
      ? null
      : (rawReview === 'approved' || rawReview === 'changes_requested' || rawReview === 'review_required'
        ? rawReview
        : 'other');
  const rawMergeable = str(o.mergeable);
  const mergeable: 'clean' | 'conflicting' | 'blocked' | 'unknown' =
    rawMergeable === 'clean' || rawMergeable === 'conflicting' || rawMergeable === 'blocked'
      ? rawMergeable
      : 'unknown';
  const author = parseGitAuthor(o);

  const out: GitPullRequestFull = {
    url,
    owner: str(o.owner),
    repo: str(o.repo),
    number,
    title: str(o.title),
    state,
    head: str(o.head),
    base: str(o.base),
    checks: {
      state: cState,
      passed: Math.max(0, Math.round(num(checksObj?.passed))),
      failed: Math.max(0, Math.round(num(checksObj?.failed))),
      pending: Math.max(0, Math.round(num(checksObj?.pending))),
      runs,
    },
    review,
    mergeable,
    updatedAt: num(o.updatedAt),
    author,
    createdAt: num(o.createdAt),
    mergedAt: optNum(o.mergedAt) ?? null,
    closedAt: optNum(o.closedAt) ?? null,
  };
  const add = optNum(o.additions);
  const del = optNum(o.deletions);
  const cf = optNum(o.changedFiles);
  if (add !== undefined) out.additions = Math.max(0, Math.round(add));
  if (del !== undefined) out.deletions = Math.max(0, Math.round(del));
  if (cf !== undefined) out.changedFiles = Math.max(0, Math.round(cf));
  return out;
}

export function parseGitPullRequestDraft(raw: unknown): GitPullRequestDraft | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const title = str(o.title);
  const body = str(o.body);
  return title.length > 0 || body.length > 0 ? { title, body } : null;
}

export interface GitPrEventPayload {
  projectPath: string;
  pr: GitPullRequestFull | null;
}

export function parseGitPrEvent(raw: unknown): GitPrEventPayload | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const projectPath = str(o.projectPath);
  if (projectPath.length === 0) return null;
  const pr = o.pr === null || o.pr === undefined ? null : parseGitPullRequestFull(o.pr);
  return { projectPath, pr };
}

// MARK: - Exact Wire RPC Parameter Builders (Git & Files Write)

export function parseGitCommitMessage(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  const o = obj(raw);
  if (o !== undefined && typeof o.message === 'string') return o.message;
  return null;
}

export function buildGitProjectPathParams(projectPath: string): Object {
  return { projectPath };
}

export function buildGitCommitChangesParams(projectPath: string, message: string, paths: string[]): Object {
  return { projectPath, message, paths };
}

export function buildGitCommitMessageParams(projectPath: string, paths: string[]): Object {
  return { projectPath, paths };
}

export function buildGitCommitDetailsParams(projectPath: string, oid: string): Object {
  return { projectPath, oid };
}

export function buildGitDiscardChangesParams(projectPath: string, paths: string[]): Object {
  return { projectPath, paths };
}

export function buildGitSwitchBranchParams(projectPath: string, branch: string, create: boolean): Object {
  return { projectPath, branch, create };
}

export function buildGitPushParams(projectPath: string, remote: string, branch: string, tags?: string[]): Object {
  const out: WireObject = { projectPath, remote, branch };
  if (tags !== undefined && tags.length > 0) out.tags = tags;
  return out;
}

export function buildGitPublishBranchParams(projectPath: string, remote: string, tags?: string[]): Object {
  const out: WireObject = { projectPath, remote };
  if (tags !== undefined && tags.length > 0) out.tags = tags;
  return out;
}

export function buildGitPublishRepoParams(projectPath: string, name: string, visibility: 'private' | 'public'): Object {
  return { projectPath, name, visibility };
}

export function buildGitCreatePullRequestParams(
  projectPath: string,
  title: string,
  body: string,
  base: string,
  draft: boolean,
): Object {
  return { projectPath, title, body, base, draft };
}

export function buildGitPullRequestDraftParams(projectPath: string, base: string): Object {
  return { projectPath, base };
}

export function buildFilesCreateParams(projectPath: string, path: string, kind: 'file' | 'folder'): Object {
  return { projectPath, path, kind };
}

export function buildFilesRenameParams(projectPath: string, from: string, to: string): Object {
  return { projectPath, from, to };
}

export function buildFilesCopyParams(projectPath: string, paths: string[], folder: string): Object {
  return { projectPath, paths, folder };
}

export function buildFilesDeleteParams(projectPath: string, paths: string[], permanently?: boolean): Object {
  const out: WireObject = { projectPath, paths };
  if (permanently === true) out.permanently = true;
  return out;
}

export function parseFilesCopyResult(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (typeof raw[i] === 'string') out.push(raw[i] as string);
  }
  return out;
}

/** Builds exact wire payload for `files.write` (null version forces overwrite on conflict). */
export function buildFilesWriteParams(
  projectPath: string,
  path: string,
  text: string,
  version: string | null,
): Object {
  return {
    projectPath,
    path,
    text,
    version,
  };
}

/** Parses `{ version, size }` returned by `files.write`. */
export function parseFileWrittenResult(raw: unknown): FileWritten | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const version = str(o.version);
  const size = optNum(o.size);
  if (!version || size === undefined || !Number.isSafeInteger(size) || size < 0) return null;
  return { version, size };
}

/** Returns true when a host error indicates optimistic version or filename conflict (`code === 'conflict'`). */
export function isFileConflictError(err: unknown): boolean {
  if (err === null || err === undefined || typeof err !== 'object') return false;
  const rec = err as Record<string, unknown>;
  return rec['code'] === 'conflict';
}

/** Returns true when `files.delete` failed because the computer has no system Trash (`code === 'unavailable'`). */
export function isTrashUnavailableError(err: unknown): boolean {
  if (err === null || err === undefined || typeof err !== 'object') return false;
  const rec = err as Record<string, unknown>;
  return rec['code'] === 'unavailable';
}

export interface GitHubDetail {
  ref: GitHubReference;
  title: string;
  state: string;
  author: GitPullRequestAuthor | null;
  body: string;
  pr?: GitPullRequestFull;
  labels?: string[];
  comments?: number;
  closedBy?: GitHubReference;
}

function parseGitAuthor(record: WireObject): GitPullRequestAuthor | null {
  const a = obj(record.author);
  if (!a || !str(a.login)) return null;
  return { login: str(a.login), name: optStr(a.name) ?? null, bot: a.bot === true };
}

export function parseGitHubDetail(requested: GitHubReference, raw: Object | null, direct = false): GitHubDetail | undefined {
  const result = obj(raw);
  const pr = direct || result?.kind === 'pull';
  const item = direct ? result : obj(pr ? result?.pullRequest : result?.kind === 'issue' ? result.issue : null);
  if (!item || !str(item.title).trim()) return undefined;
  const ref = parseGitHubReference(str(item.url));
  if (!ref || ref.key !== requested.key || ref.kind !== (pr ? 'pr' : 'issue') ||
    ref.number !== item.number || ref.owner.toLowerCase() !== str(item.owner).toLowerCase() ||
    ref.repo.toLowerCase() !== str(item.repo).toLowerCase()) return undefined;
  const detail: GitHubDetail = {
    ref, title: str(item.title), state: str(item.state), author: parseGitAuthor(item), body: str(item.body),
  };
  if (pr) {
    const value = parseGitPullRequestFull(item);
    if (!value || value.state === 'other') return undefined;
    detail.pr = value;
    detail.state = value.state;
  } else {
    if (!['open', 'completed', 'not_planned'].includes(detail.state)) return undefined;
    const labels: string[] = [];
    if (Array.isArray(item.labels)) {
      for (const label of item.labels.slice(0, 3)) {
        const name = str(obj(label)?.name);
        if (name) labels.push(name);
      }
    }
    detail.labels = labels;
    detail.comments = optNum(item.comments);
    const closedBy = parseGitHubReference(str(obj(item.closedBy)?.url));
    if (closedBy?.kind === 'pr') detail.closedBy = closedBy;
  }
  return detail;
}

export interface GitHubChange {
  url: string;
  detail: GitHubDetail;
}

export function parseGitHubChange(raw: Object): GitHubChange | undefined {
  const event = obj(raw);
  if (event?.type !== 'git.reference') return undefined;
  const ref = parseGitHubReference(str(event.url));
  if (!ref) return undefined;
  const detail = parseGitHubDetail(ref, obj(event.found) ?? null);
  return detail ? { url: ref.url, detail } : undefined;
}

export type GitHubRequest = (method: string, params: Object, onStart?: (cancel: () => void) => void) => Promise<Object | null>;

export async function readGitHubReference(request: GitHubRequest, ref: GitHubReference): Promise<GitHubDetail | undefined> {
  const pr = ref.kind === 'pr';
  const raw = await request(pr ? 'git.pullRequest' : 'git.issue', { url: ref.url });
  return parseGitHubDetail(ref, raw, pr);
}

export async function readGitHubAvatar(request: GitHubRequest, login: string): Promise<string> {
  if (!/^[A-Za-z0-9][\w-]{0,99}(?:\[bot\])?$/.test(login)) return '';
  const url = str(await request('git.avatarUrl', { login }));
  return /^https:\/\/avatars\.githubusercontent\.com\/[^\s\\]+$/.test(url) ? url : '';
}

export async function watchGitHubReferences(request: GitHubRequest, urls: string[], onStart: (cancel: () => void) => void): Promise<void> {
  await request('git.watchReferences', { urls }, onStart);
}
