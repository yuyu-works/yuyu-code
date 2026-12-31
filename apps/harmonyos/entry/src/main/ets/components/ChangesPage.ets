// Complete 1:1 iOS-parity Git Changes view (`ChangesPage.swift`):
// BranchCard + 5-step ProgressLine + BranchSheet trigger + Fetch,
// tri-state Select All + per-file checkboxes + Discard confirmation,
// BranchPullRequest card + PullRequestSheet, BranchTree commits + CommitDetails diff,
// and sticky NextStepDock (Commit, Commit & Push, Pull, Push, Publish branch/repo, Create PR, Composer hand-off).

import { backSteps } from '../state/BackSteps';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  computeGitJourney,
  computeGitNextStep,
  gitDirtyCount,
  gitPushesToDefault,
  gitUnpushedCount,
  pullRequestStateLabel,
  resolveGitFileDiffView,
} from '@yuyu/kit';
import type {
  DiffFile,
  GitFileDiffView,
  GitChangedFileItem,
  GitCommitDetails,
  GitCommitSummary,
  GitJourneyStep,
  GitNextStep,
  GitPullRequestFull,
  GitRepoStatus,
  GitToolsInfo,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { GitFileDiffResult } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { gitFilesCopy } from '../theme/GitFilesStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { DiffBlock, GitDiffRows } from './DiffBlock';
import type { GitSheetText } from './GitSheets';
import {
  BranchSheet,
  CommitSheet,
  CreatePullRequestSheet,
  FullPullRequestSheet,
  PublishRepoSheet,
} from './GitSheets';
import { YuyuIcon } from './YuyuIcon';
import { askLinkConfirmation } from './LinkConfirmationSheet';
import { TurnDots } from './TurnDots';
import { formatFileCount, gitFileDiffNoticeText, yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { BackArrow } from './BackStep';
import { minTouchRegion } from '../theme/TouchRegion';

interface CommitRead {
  commit: GitCommitSummary;
  owner: string;
  repo: string;
}

interface BranchRow {
  kind: 'commit' | 'incoming' | 'moreLocal' | 'morePushed' | 'push' | 'base';
  text: string;
  commit?: GitCommitSummary;
  first?: boolean;
  last?: boolean;
}

interface GitDraft {
  kind: 'commit' | 'pr';
  target: string;
  messages: Map<string, GitSheetText>;
}

const INITIAL_LOCAL = 3;
const INITIAL_PUSHED = 1;
const COMMIT_BATCH = 5;

@Component
export struct ChangesPage {
  @ObjectLink @Watch('checkConnection') store: AppStore;
  @Prop @Watch('targetChanged') hostId: string = '';
  @Prop @Watch('targetChanged') projectPath: string = '';
  @State private version: number = 0;
  private target: string = '';
  private connection?: () => boolean;
  private editing?: GitDraft;
  private interrupted?: GitDraft;
  private discardVersion: number = -1;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @State private loading: boolean = true;
  @State private busy: boolean = false;
  @State private errorText: string = '';
  @State private status: GitRepoStatus | null = null;
  @State private tools: GitToolsInfo | null = null;
  @State private pr: GitPullRequestFull | null = null;
  @State private files: GitChangedFileItem[] = [];
  @State private unticked: string[] = [];
  @State private selectedDiff: GitFileDiffResult | null = null;
  private detailRead?: () => boolean;
  @State private selectedDiffView: GitFileDiffView | null = null;
  private diffRows?: GitDiffRows;
  private revealedLines: Map<string, number> = new Map();
  @State private selectedDiffIndex: number = -1;
  @State private selectedDiffList: GitChangedFileItem[] = [];
  @State private selectedDiffRef: string | null = null;
  @State private selectedCommit: GitCommitDetails | null = null;
  @State private commitRead: CommitRead | null = null;
  private resumeCommit: CommitRead | null = null;
  @State private localLimit: number = INITIAL_LOCAL;
  @State private pushedLimit: number = INITIAL_PUSHED;
  @State private expandedCommitOids: string[] = [];
  @State private commitDetailsByOid: Record<string, GitCommitDetails> = {};
  @State private loadingCommitOid: string = '';
  @State private commitSheetOpen: boolean = false;
  @State private commitPreferPush: boolean = false;
  @State private prSheetOpen: boolean = false;
  @State private prInspectOpen: boolean = false;
  @State private branchSheetOpen: boolean = false;
  @State private publishRepoOpen: boolean = false;
  @State private discardTargets: string[] = [];
  @State private discardConfirmOpen: boolean = false;
  onHandoffToComposer?: (prompt: string) => void;

  private openedScope?: string;

  private sameServer(): boolean {
    return this.openedScope === this.store.hostViewScope;
  }

  aboutToAppear(): void {
    this.openedScope = this.store.hostViewScope;
    this.targetChanged();
  }

  aboutToDisappear(): void {
    this.resumeCommit = null;
    this.commitRead = null;
    this.target = '';
    this.connection = undefined;
    this.editing = undefined;
    this.interrupted = undefined;
  }

  private targetChanged(): void {
    const target = JSON.stringify([this.hostId, this.projectPath]);
    if (this.target === target) return;
    this.target = target;
    this.resumeCommit = null;
    this.interrupted = undefined;
    this.clearTarget();
    void this.reloadAll();
  }

  private clearTarget(): void {
    this.commitRead = null;
    this.connection = undefined;
    this.detailRead = undefined;
    this.busy = false;
    this.status = null;
    this.tools = null;
    this.pr = null;
    this.files = [];
    this.unticked = [];
    this.setSelectedDiff(null);
    this.selectedDiffIndex = -1;
    this.selectedDiffList = [];
    this.selectedDiffRef = null;
    this.revealedLines.clear();
    this.selectedCommit = null;
    this.localLimit = INITIAL_LOCAL;
    this.pushedLimit = INITIAL_PUSHED;
    this.expandedCommitOids = [];
    this.commitDetailsByOid = {};
    this.loadingCommitOid = '';
    this.commitPreferPush = false;
  }

  private draftTarget(status: GitRepoStatus): string {
    const repo = status.repo;
    const head = status.head;
    const owner = this.store.gitDraftOwner(this.hostId);
    if (!owner || !repo?.root || !repo.gitDir || status.stale || !this.tools ||
      (this.tools.ghState === 'ready' && !this.tools.ghAccount) || !(head.detached ? head.oid : head.branch)) return '';
    const remote = status.remote;
    const push = status.push;
    return JSON.stringify([this.target, owner, repo.root, repo.gitDir,
      head.detached, head.detached ? head.oid : head.branch,
      remote?.name, remote?.url, remote?.github?.owner, remote?.github?.repo,
      push?.remote, push?.branch, push?.github?.owner, push?.github?.repo,
      this.tools.ghState, this.tools.ghAccount]);
  }

  private beginDraft(kind: 'commit' | 'pr'): Map<string, GitSheetText> {
    const target = this.status ? this.draftTarget(this.status) : '';
    const saved = this.interrupted;
    if (saved && saved.kind === kind && saved.target === target && target.length > 0) {
      this.interrupted = undefined;
      this.editing = saved;
      return saved.messages;
    }
    const messages = new Map<string, GitSheetText>();
    this.editing = { kind, target, messages };
    return messages;
  }

  private requireRefresh(completed: string = ''): void {
    const draft = this.editing;
    if (draft && draft.target && draft.messages.size > 0 &&
      (draft.kind === 'commit' ? this.commitSheetOpen : this.prSheetOpen)) {
      // The old sheet can receive a reply before the user reopens it. Edits replace entire entries.
      this.interrupted = { kind: draft.kind, target: draft.target, messages: new Map(draft.messages) };
    }
    this.clearTarget();
    this.closeSheets();
    this.loading = false;
    const words = yuyuUiCopy(this.language);
    this.errorText = (completed ? completed + ' ' : '') +
      (this.store.hostOnline(this.hostId) ? words.gitRefreshRequired : words.githubOffline);
  }

  private checkConnection(): void {
    if (this.connection && !this.connection()) {
      this.resumeCommit = this.commitRead;
      this.requireRefresh();
    }
    if (!this.resumeCommit || this.loading || !this.sameServer() || !this.store.hostOnline(this.hostId)) return;
    if (!this.resumeCommit.owner || this.resumeCommit.owner !== this.commitOwner()) {
      this.resumeCommit = null;
      return;
    }
    void this.reloadAll();
  }

  private commitOwner(): string {
    const owner = this.store.gitDraftOwner(this.hostId);
    return owner ? JSON.stringify([this.target, owner, this.store.hostPairingKey(this.hostId)]) : '';
  }

  private commitRepo(): string {
    const repo = this.status?.repo;
    return repo && !this.status?.stale ? JSON.stringify([repo.root, repo.gitDir]) : '';
  }

  private owns(version: number): boolean {
    return version === this.version && this.target === JSON.stringify([this.hostId, this.projectPath]);
  }

  private ready(version: number): boolean {
    if (!this.owns(version)) return false;
    this.checkConnection();
    return this.connection !== undefined && !this.loading && this.status !== null && this.status.repo !== null &&
      (!this.status.projectPath || this.status.projectPath === this.projectPath);
  }

  private listGuard(completed: string = ''): (result?: GitRepoStatus) => boolean {
    const version = this.version;
    return (result?: GitRepoStatus): boolean => {
      if (!result) return this.ready(version);
      if (!this.owns(version)) return false;
      // A successful first step is not permission to continue in a different worktree.
      const repo = this.status?.repo;
      if (this.connection?.() && repo && (!result.projectPath || result.projectPath === this.projectPath) &&
        result.repo?.root === repo.root && result.repo?.gitDir === repo.gitDir) return true;
      this.requireRefresh(completed);
      return false;
    };
  }

  private copy() {
    return gitFilesCopy(this.language);
  }

  private zh(): boolean {
    return this.language === 'zh-CN';
  }

  private tickedPaths(): string[] {
    return this.files
      .map((f: GitChangedFileItem): string => f.path)
      .filter((p: string): boolean => !this.unticked.includes(p));
  }

  private toggleFileTick(path: string): void {
    if (this.unticked.includes(path)) {
      this.unticked = this.unticked.filter((p: string): boolean => p !== path);
    } else {
      this.unticked = this.unticked.concat([path]);
    }
  }

  private toggleAllTicks(): void {
    if (this.unticked.length === 0) {
      this.unticked = this.files.map((f: GitChangedFileItem): string => f.path);
    } else {
      this.unticked = [];
    }
  }

  private loadFailed(): void {
    const words = yuyuUiCopy(this.language);
    this.status = null;
    this.files = [];
    this.pr = null;
    this.errorText = this.store.hostOnline(this.hostId) ? words.gitLoadFailed : words.githubOffline;
  }

  private closeSheets(): void {
    this.editing = undefined;
    this.commitSheetOpen = false;
    this.prSheetOpen = false;
    this.prInspectOpen = false;
    this.branchSheetOpen = false;
    this.publishRepoOpen = false;
    this.discardConfirmOpen = false;
    this.discardTargets = [];
  }

  async reloadAll(): Promise<void> {
    if (!this.sameServer() || this.busy) return;
    const version = ++this.version;
    const resume = this.resumeCommit;
    this.resumeCommit = null;
    this.commitRead = null;
    this.loadingCommitOid = '';
    this.closeSheets();
    this.connection = undefined;
    this.tools = null;
    this.errorText = '';
    if (this.hostId.length === 0 || this.projectPath.length === 0) {
      this.loading = false;
      return;
    }
    this.loading = true;
    // The split pane can update the two props separately in the same render.
    await Promise.resolve();
    if (!this.owns(version)) return;
    try {
      // Pin the connection that supplied the list, before any of its reads start.
      const host = this.hostId;
      const store = this.store;
      const pairing = store.hostPairingKey(host);
      const allowed = store.hostWriteGuard(host);
      this.connection = (): boolean => this.store === store && allowed() && store.hostPairingKey(host) === pairing;
      this.checkConnection();
      if (!this.connection) return;
      const results = await Promise.all([
        this.store.gitFullStatus(this.hostId, this.projectPath).catch((): GitRepoStatus | null => null),
        this.store.gitTools(this.hostId).catch((): GitToolsInfo | null => null),
        this.store.gitChangesDetailed(this.hostId, this.projectPath).catch((): GitChangedFileItem[] | null => null),
        this.store.gitCurrentPullRequest(this.hostId, this.projectPath).catch((): GitPullRequestFull | null => null),
      ]);
      if (!this.owns(version)) return;
      this.checkConnection();
      if (!this.connection) return;
      this.tools = results[1];
      const status = results[0];
      if (!status || (status.projectPath && status.projectPath !== this.projectPath) ||
        (status.repo !== null && results[2] === null)) {
        this.loadFailed();
        return;
      }
      if (this.interrupted && !status.stale) {
        const target = this.draftTarget(status);
        if (!status.repo || (target && target !== this.interrupted.target)) this.interrupted = undefined;
      }
      this.status = status;
      this.files = results[2] ?? [];
      this.pr = results[3];
      // Drop unticked paths that no longer exist
      const present = new Set<string>(this.files.map((f: GitChangedFileItem): string => f.path));
      this.unticked = this.unticked.filter((p: string): boolean => present.has(p));
    } catch {
      if (this.owns(version)) this.loadFailed();
    } finally {
      if (this.owns(version)) this.loading = false;
    }
    // Only repeat a read for the same repository. Never replay a Git action.
    if (resume && this.owns(version) && this.sameServer() && resume.owner && resume.owner === this.commitOwner() &&
      resume.repo && resume.repo === this.commitRepo()) {
      await this.openCommit(resume.commit);
    }
  }

  private async runGitAction(task: (current: () => boolean) => Promise<GitRepoStatus>,
    successMsg: string, version: number = this.version): Promise<void> {
    if (!this.sameServer() || this.busy || !this.ready(version)) return;
    const current = this.listGuard();
    this.commitRead = null;
    this.busy = true;
    this.errorText = '';
    try {
      const status = await task(current);
      if (!current()) return;
      const files = await this.store.gitChangesDetailed(this.hostId, this.projectPath)
        .catch((): GitChangedFileItem[] | null => null);
      if (!current()) return;
      if (files === null || (status.projectPath && status.projectPath !== this.projectPath)) {
        // The write finished. A retry must only re-read the status and file list.
        this.store.showToast(successMsg);
        this.loadFailed();
        return;
      }
      const pr = await this.store.gitCurrentPullRequest(this.hostId, this.projectPath).catch((): GitPullRequestFull | null => this.pr);
      if (!current()) return;
      this.status = status;
      this.files = files;
      this.pr = pr;
      this.busy = false;
      this.loadingCommitOid = '';
      this.version++;
      this.store.showToast(successMsg);
    } catch (err) {
      if (current()) this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      if (this.owns(version)) this.busy = false;
    }
  }

  // Files and commits share one detail pane. A later selection or Back supersedes the read.
  private beginDetail(): (() => boolean) | undefined {
    const current = this.listGuard();
    if (!current() || (this.busy && !this.detailRead)) return undefined;
    this.errorText = '';
    this.busy = true;
    this.detailRead = current;
    return current;
  }

  private finishDetail(current: () => boolean): void {
    if (this.detailRead !== current) return;
    this.detailRead = undefined;
    if (current()) this.busy = false;
  }

  private leaveDetail(diff: boolean): void {
    if (this.detailRead) this.finishDetail(this.detailRead);
    this.errorText = '';
    if (diff) this.setSelectedDiff(null);
    else {
      this.commitRead = null;
      this.selectedCommit = null;
    }
  }

  private async openDiffAt(index: number, ref: string | null = null, listOverride?: GitChangedFileItem[]): Promise<void> {
    const list = listOverride !== undefined
      ? listOverride
      : (this.selectedCommit !== null ? this.selectedCommit.files : this.files);
    if (index < 0 || index >= list.length) return;
    const f = list[index];
    const current = this.beginDetail();
    if (!current) return;
    if (!this.selectedCommit) this.commitRead = null;
    try {
      const diff = await this.store.gitFileDiff(this.hostId, this.projectPath, f.path, f.oldPath ?? null, ref);
      if (!current() || this.detailRead !== current) return;
      this.setSelectedDiff(diff, ref);
      this.selectedDiffIndex = index;
      this.selectedDiffList = list;
      this.selectedDiffRef = ref;
    } catch {
      if (current() && this.detailRead === current) this.errorText = yuyuUiCopy(this.language).gitLoadFailed;
    } finally {
      this.finishDetail(current);
    }
  }

  private async openCommit(commit: GitCommitSummary): Promise<void> {
    const current = this.beginDetail();
    if (!current) return;
    this.commitRead = { commit, owner: this.commitOwner(), repo: this.commitRepo() };
    try {
      const cached = this.commitDetailsByOid[commit.oid];
      const details = cached ?? await this.store.gitCommitDetails(this.hostId, this.projectPath, commit.oid);
      if (!current() || this.detailRead !== current) return;
      if (details === null || details.oid !== commit.oid) {
        this.errorText = yuyuUiCopy(this.language).gitLoadFailed;
        return;
      }
      if (!cached) this.putCommitDetails(commit.oid, details);
      this.selectedCommit = details;
    } catch {
      if (current() && this.detailRead === current) this.errorText = yuyuUiCopy(this.language).gitLoadFailed;
    } finally {
      this.finishDetail(current);
    }
  }

  private putCommitDetails(oid: string, details: GitCommitDetails): void {
    const next: Record<string, GitCommitDetails> = {};
    const keys = Object.keys(this.commitDetailsByOid);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      next[k] = this.commitDetailsByOid[k];
    }
    next[oid] = details;
    this.commitDetailsByOid = next;
  }

  private async toggleCommitExpanded(commit: GitCommitSummary): Promise<void> {
    const current = this.listGuard();
    if (!current()) return;
    if (this.expandedCommitOids.includes(commit.oid)) {
      this.expandedCommitOids = this.expandedCommitOids.filter((id: string): boolean => id !== commit.oid);
      return;
    }
    this.expandedCommitOids = this.expandedCommitOids.concat([commit.oid]);
    if (this.commitDetailsByOid[commit.oid] !== undefined) return;
    this.loadingCommitOid = commit.oid;
    try {
      const details = await this.store.gitCommitDetails(this.hostId, this.projectPath, commit.oid);
      if (current() && details !== null) {
        this.putCommitDetails(commit.oid, details);
      }
    } catch (err) {
      if (current()) this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      if (current() && this.loadingCommitOid === commit.oid) {
        this.loadingCommitOid = '';
      }
    }
  }

  private confirmDiscard(paths: string[], version: number = this.version): void {
    if (!this.ready(version) || this.busy || !paths.length || this.status?.operation) return;
    const listed = new Set<string>(this.files.map(file => file.path));
    if (!paths.every(path => listed.has(path))) return;
    this.discardVersion = version;
    this.discardTargets = paths.slice();
    this.discardConfirmOpen = true;
  }

  private async executeDiscard(version: number = this.discardVersion): Promise<void> {
    if (!this.discardConfirmOpen || version !== this.discardVersion || !this.ready(version)) return;
    const paths = this.discardTargets.slice();
    this.discardConfirmOpen = false;
    this.discardTargets = [];
    await this.runGitAction(
      async (current: () => boolean): Promise<GitRepoStatus> =>
        (await this.store.gitDiscardChanges(this.hostId, this.projectPath, paths, current)).status,
      this.zh() ? '已放弃更改' : 'Changes discarded', version,
    );
  }

  private statusLetter(status: string): string {
    if (status === 'added') return 'A';
    if (status === 'untracked') return 'U';
    if (status === 'deleted') return 'D';
    if (status === 'renamed') return 'R';
    if (status === 'copied') return 'C';
    if (status === 'conflicted') return '!';
    return 'M';
  }

  private statusColor(status: string): string {
    if (status === 'added' || status === 'untracked' || status === 'copied') return this.palette.added;
    if (status === 'deleted' || status === 'conflicted') return this.palette.removed;
    return this.palette.warning;
  }

  private journeyLabel(step: GitJourneyStep): string {
    if (step.id === 'uncommitted') return this.zh() ? '更改' : 'Changes';
    if (step.id === 'local') return this.zh() ? '本地' : 'Local';
    if (step.id === 'pushed') return this.zh() ? '远程' : 'Remote';
    if (step.id === 'pr') return step.count !== undefined ? `PR #${step.count}` : 'PR';
    return this.zh() ? '合并' : 'Merge';
  }

  @Builder
  private CommitSheetBuilder() {
    if (this.status !== null) {
      CommitSheet({
        beginDraft: (): Map<string, GitSheetText> => this.beginDraft('commit'),
        current: this.listGuard(yuyuUiCopy(this.language).gitCommitted),
        store: this.store,
        hostId: this.hostId,
        projectPath: this.projectPath,
        status: this.status,
        files: this.files,
        initialSelectedPaths: this.tickedPaths(),
        preferPush: this.commitPreferPush,
        palette: this.palette,
        language: this.language,
        onDone: (next: GitRepoStatus): void => {
          this.status = next;
          this.commitSheetOpen = false;
          void this.reloadAll();
        },
        onClose: (): void => { this.commitSheetOpen = false; },
      });
    }
  }

  @Builder
  private CreatePrSheetBuilder() {
    if (this.status !== null) {
      CreatePullRequestSheet({
        beginDraft: (): Map<string, GitSheetText> => this.beginDraft('pr'),
        current: this.listGuard(yuyuUiCopy(this.language).gitPushed),
        store: this.store,
        hostId: this.hostId,
        projectPath: this.projectPath,
        status: this.status,
        palette: this.palette,
        language: this.language,
        onCreated: (created: GitPullRequestFull): void => {
          this.pr = created;
          this.prSheetOpen = false;
          void this.reloadAll();
        },
        onClose: (): void => { this.prSheetOpen = false; },
      });
    }
  }

  @Builder
  private PrInspectSheetBuilder() {
    if (this.pr !== null) {
      FullPullRequestSheet({
        pr: this.pr,
        palette: this.palette,
        language: this.language,
        onClose: (): void => { this.prInspectOpen = false; },
      });
    }
  }

  @Builder
  private BranchSheetBuilder() {
    BranchSheet({
      current: this.listGuard(),
      store: this.store,
      hostId: this.hostId,
      projectPath: this.projectPath,
      currentBranch: this.status?.head.branch ?? '',
      defaultBranch: this.status?.defaultBranch ?? '',
      palette: this.palette,
      language: this.language,
      onSwitched: (next: GitRepoStatus): void => {
        this.status = next;
        this.localLimit = INITIAL_LOCAL;
        this.pushedLimit = INITIAL_PUSHED;
        this.branchSheetOpen = false;
        void this.reloadAll();
      },
      onClose: (): void => { this.branchSheetOpen = false; },
    });
  }

  @Builder
  private PublishRepoSheetBuilder() {
    PublishRepoSheet({
      current: this.listGuard(),
      store: this.store,
      hostId: this.hostId,
      projectPath: this.projectPath,
      initialName: this.status?.repo?.root.split(/[\\/]/).pop() ?? '',
      palette: this.palette,
      language: this.language,
      onPublished: (next: GitRepoStatus): void => {
        this.status = next;
        this.publishRepoOpen = false;
        void this.reloadAll();
      },
      onClose: (): void => { this.publishRepoOpen = false; },
    });
  }

  @Builder
  private DiscardConfirmSheet() {
    this.DiscardPrompt(this.discardVersion);
  }

  @Builder
  private DiscardPrompt(version: number) {
    Column({ space: 14 }) {
      Text(this.discardTargets.length === 1
        ? (this.zh() ? `放弃 ${this.discardTargets[0]} 的更改？` : `Discard the changes to ${this.discardTargets[0]}?`)
        : (this.zh() ? `放弃 ${this.discardTargets.length} 个文件的更改？` : `Discard the changes to ${this.discardTargets.length} files?`))
        .fontSize(17).fontWeight(600).fontColor(this.palette.ink).width('100%');
      Text(this.copy().discardWarning).fontSize(13.5).fontColor(this.palette.ink2).width('100%');
      Row({ space: 10 }) {
        Button(this.copy().cancel)
          .height(42).layoutWeight(1).fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(12)
          .onClick((): void => { this.discardConfirmOpen = false; });
        Button(this.copy().discard)
          .height(42).layoutWeight(1).fontWeight(600).fontColor('#FFFFFF').backgroundColor(this.palette.dangerStrong).borderRadius(12)
          .onClick((): void => { void this.executeDiscard(version); });
      }.width('100%');
    }
    .padding(20).width('100%').backgroundColor(this.palette.card);
  }

  @Builder
  private NextStepDock(version: number, st: GitRepoStatus) {
    Column({ space: 6 }) {
      this.NextStepButtons(version, st, computeGitNextStep(st, this.pr, this.tools?.ghState ?? 'not-installed'));
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 10, bottom: 16 })
    .backgroundColor(this.palette.card)
    .border({ width: { top: 0.5 }, color: this.palette.lineSubtle });
  }

  @Builder
  private NextStepButtons(version: number, st: GitRepoStatus, step: GitNextStep) {
    if (step.kind === 'commit') {
      Row({ space: 10 }) {
        Button(this.copy().commitEllipsis)
          .height(42).layoutWeight(1).fontSize(14).fontWeight(600)
          .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
          .enabled(!this.busy && this.tickedPaths().length > 0)
          .onClick((): void => {
            if (!this.ready(version)) return;
            this.commitPreferPush = false;
            this.commitSheetOpen = true;
          });
        if (step.canPush) {
          Button(step.setUpstream ? this.copy().commitAndPublishBranch : this.copy().commitAndPush)
            .height(42).layoutWeight(1).fontSize(13.5).fontWeight(600)
            .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(12)
            .enabled(!this.busy && this.tickedPaths().length > 0)
            .onClick((): void => {
              if (!this.ready(version)) return;
              this.commitPreferPush = true;
              this.commitSheetOpen = true;
            });
        }
      }.width('100%');
    } else if (step.kind === 'pull') {
      Button(this.zh() ? `拉取 ${step.behind} 个提交` : `Pull ${step.behind}`)
        .height(42).width('100%').fontSize(14).fontWeight(600)
        .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
        .enabled(!this.busy)
        .onClick((): void => {
          void this.runGitAction(
            async (current: () => boolean): Promise<GitRepoStatus> =>
              (await this.store.gitPull(this.hostId, this.projectPath, current)).status,
            this.zh() ? '已拉取最新提交' : 'Pulled latest commits', version,
          );
        });
    } else if (step.kind === 'publishBranch') {
      Button(this.copy().publishBranch)
        .height(42).width('100%').fontSize(14).fontWeight(600)
        .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
        .enabled(!this.busy)
        .onClick((): void => {
          const remote = st.push?.remote ?? st.remote?.name ?? 'origin';
          void this.runGitAction(
            async (current: () => boolean): Promise<GitRepoStatus> =>
              (await this.store.gitPublishBranch(this.hostId, this.projectPath, remote, undefined, current)).status,
            this.zh() ? '已推送并跟踪分支' : 'Branch published', version,
          );
        });
    } else if (step.kind === 'push') {
      Row({ space: 10 }) {
        Button(this.zh() ? `推送 ${step.ahead} 个提交` : `Push ${step.ahead} ${step.ahead === 1 ? 'commit' : 'commits'}`)
          .height(42).layoutWeight(1).fontSize(14).fontWeight(600)
          .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
          .enabled(!this.busy)
          .onClick((): void => {
            const remote = st.push?.remote ?? st.remote?.name ?? 'origin';
            const branch = st.push?.branch ?? st.head.branch ?? '';
            if (branch.length > 0) {
              void this.runGitAction(
                async (current: () => boolean): Promise<GitRepoStatus> =>
                  (await this.store.gitPush(this.hostId, this.projectPath, remote, branch, undefined, current)).status,
                this.zh() ? '推送完成' : 'Pushed', version,
              );
            }
          });
      }.width('100%');
    } else if (step.kind === 'publishRepo') {
      Button(this.copy().publishToGitHub)
        .height(42).width('100%').fontSize(14).fontWeight(600)
        .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
        .enabled(!this.busy && step.canPush)
        .onClick((): void => { if (this.ready(version)) this.publishRepoOpen = true; });
    } else if (step.kind === 'createPr') {
      Row({ space: 10 }) {
        Button(this.copy().createPrEllipsis)
          .height(42).layoutWeight(1).fontSize(14).fontWeight(600)
          .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
          .onClick((): void => { if (this.ready(version)) this.prSheetOpen = true; });
        if (step.compareUrl !== undefined) {
          Button(this.copy().openOnGitHub)
            .height(42).fontSize(13.5).fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle).borderRadius(12)
            .onClick((): void => { if (step.compareUrl !== undefined) askLinkConfirmation(step.compareUrl); });
        }
      }.width('100%');
    } else if (step.kind === 'conflicts' || step.kind === 'diverged' || step.kind === 'prFailing') {
      Column({ space: 4 }) {
        Button(step.kind === 'conflicts' ? this.copy().askResolve : step.kind === 'diverged' ? this.copy().askRebase : this.copy().askFix)
          .height(42).width('100%').fontSize(14).fontWeight(600)
          .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
          .onClick((): void => {
            if (step.handoffPrompt !== undefined) {
              if (this.onHandoffToComposer !== undefined) {
                this.onHandoffToComposer(step.handoffPrompt);
              } else {
                const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, step.handoffPrompt);
                void pasteboard.getSystemPasteboard().setData(data);
                this.store.showToast(this.zh() ? '已复制提示语' : 'Prompt copied');
              }
            }
          });
        Text(this.copy().handoffFootnote).fontSize(11.5).fontColor(this.palette.ink3);
      }.width('100%').alignItems(HorizontalAlign.Center);
    } else if (step.kind === 'continue' && step.continueCommand !== undefined) {
      Button(this.zh() ? `复制 ${step.continueCommand}` : `Copy ${step.continueCommand}`)
        .height(42).width('100%').fontSize(13.5).fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
        .onClick((): void => {
          const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, step.continueCommand ?? '');
          void pasteboard.getSystemPasteboard().setData(data);
          this.store.showToast(this.zh() ? '已复制命令' : 'Command copied');
        });
    } else if (this.pr !== null && (step.kind === 'prReady' || step.kind === 'prWaiting' || step.kind === 'prClosed' || step.kind === 'prMerged')) {
      Row({ space: 10 }) {
        if (step.kind === 'prMerged' && st.defaultBranch !== null && st.head.branch !== st.defaultBranch) {
          Button(this.zh() ? `切换到 ${st.defaultBranch}` : `Switch to ${st.defaultBranch}`)
            .height(42).layoutWeight(1).fontSize(14).fontWeight(600)
            .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
            .onClick((): void => {
              const target = st.defaultBranch ?? '';
              if (target.length > 0) {
                void this.runGitAction(
                  async (current: () => boolean): Promise<GitRepoStatus> =>
                    (await this.store.gitSwitchBranch(this.hostId, this.projectPath, target, false, current)).status,
                  this.zh() ? `已切换到 ${target}` : `Switched to ${target}`, version,
                );
              }
            });
        }
        Button(step.kind === 'prReady' ? this.copy().mergeOnGitHub : this.copy().openOnGitHub)
          .height(42).layoutWeight(1).fontSize(14).fontWeight(600)
          .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
          .onClick((): void => { if (this.pr !== null) askLinkConfirmation(this.pr.url); });
      }.width('100%');
    } else {
      Row({ space: 6 }) {
        YuyuIcon({ icon: 'check-circle', iconSize: 15, tint: this.palette.ok });
        Text(this.copy().allUpToDate).fontSize(13.5).fontColor(this.palette.ink3);
      }
      .width('100%').justifyContent(FlexAlign.Center).padding({ top: 4, bottom: 4 });
    }
  }

  private appendCommits(rows: BranchRow[], commits: GitCommitSummary[], pushed: boolean): void {
    const shown = Math.min(commits.length, pushed ? this.pushedLimit : this.localLimit);
    for (let i = 0; i < shown; i++) {
      rows.push({ kind: 'commit', commit: commits[i], text: commits[i].subject });
    }
    const remaining = commits.length - shown;
    if (remaining === 0) return;
    const words = yuyuUiCopy(this.language);
    const label = pushed ? (remaining === 1 ? words.gitMorePushedOne : words.gitMorePushed)
      : (remaining === 1 ? words.gitMoreLocalOne : words.gitMoreLocal);
    rows.push({ kind: pushed ? 'morePushed' : 'moreLocal', text: label.replace('{n}', String(remaining)) });
  }

  private pushLabel(status: GitRepoStatus, remote: string): string {
    const words = yuyuUiCopy(this.language);
    if (status.push?.kind === 'noRemote' || !remote) return this.copy().noRemoteYet;
    if (!status.upstream) return words.gitNotPublished.replace('{remote}', remote);
    const ahead = gitUnpushedCount(status);
    const behind = status.upstream.behind;
    const detail = ahead > 0 ? words.gitOnlyLocal.replace('{n}', String(ahead))
      : behind > 0 ? words.gitBehind.replace('{n}', String(behind)) : this.copy().inSync;
    return `${remote} · ${detail}`;
  }

  private branchRows(): BranchRow[] {
    const status = this.status;
    if (!status) return [];
    const rows: BranchRow[] = [];
    const words = yuyuUiCopy(this.language);
    const remote = status.push?.remote ?? status.remote?.name ?? status.upstream?.name ?? '';
    const behind = status.upstream?.behind ?? 0;
    if (behind > 0) {
      const incoming = behind === 1 ? words.gitIncomingOne : words.gitIncoming;
      rows.push({ kind: 'incoming', text: incoming.replace('{n}', String(behind)).replace('{remote}', remote) });
    }
    this.appendCommits(rows, status.commits.filter((c: GitCommitSummary): boolean => !c.pushed), false);
    if (!status.operation) {
      rows.push({ kind: 'push', text: this.pushLabel(status, remote) });
    }
    this.appendCommits(rows, status.commits.filter((c: GitCommitSummary): boolean => c.pushed), true);
    if (status.defaultBranch && status.head.branch !== status.defaultBranch) {
      rows.push({ kind: 'base', text: words.gitFromBranch.replace('{branch}', status.defaultBranch) });
    }
    if (rows.length > 0) {
      rows[0].first = true;
      rows[rows.length - 1].last = true;
    }
    return rows;
  }

  private branchKey(row: BranchRow): string {
    const oid = row.commit?.oid ?? '';
    const expanded = this.expandedCommitOids.includes(oid);
    const loaded = this.commitDetailsByOid[oid] !== undefined;
    return `${row.kind}:${row.first}:${row.last}:${oid}:${row.commit?.pushed}:${expanded}:${loaded}:${row.text}`;
  }

  @Builder
  private BranchRail(row: BranchRow) {
    Stack() {
      Column() {
        Column().width(1.5).layoutWeight(1).backgroundColor(row.first ? Color.Transparent : this.palette.lineStrong);
        Column().width(1.5).layoutWeight(1).backgroundColor(row.last ? Color.Transparent : this.palette.lineStrong);
      }.height('100%');
      if (row.commit !== undefined) {
        Column().width(12).height(12).borderRadius(6)
          .backgroundColor(row.commit.pushed ? this.palette.ink3 : this.palette.card)
          .border({ width: 2, color: row.commit.pushed ? this.palette.ink3 : this.palette.control });
      } else if (row.kind === 'base') {
        Column().width(12).height(12).borderRadius(3).backgroundColor(this.palette.subtle)
          .border({ width: 1.5, color: this.palette.faint });
      }
    }.width(20).height('100%');
  }

  @Builder
  private CommitTitle(commit: GitCommitSummary) {
    Row({ space: 8 }) {
      Row() {
        YuyuIcon({
          icon: this.expandedCommitOids.includes(commit.oid) ? 'chevron-down' : 'chevron-right',
          iconSize: 12,
          tint: this.palette.ink3,
        });
      }
      .width(24).height(24).borderRadius(6)
      .justifyContent(FlexAlign.Center)
      .onClick((): void => { void this.toggleCommitExpanded(commit); });

      Text(commit.oid.slice(0, 7))
        .fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
      Text(commit.subject)
        .fontSize(13).fontColor(this.palette.ink)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        .onClick((): void => { void this.openCommit(commit); });
    }.layoutWeight(1).height('100%');
  }

  @Builder
  private CommitFiles(commit: GitCommitSummary) {
    if (this.loadingCommitOid === commit.oid && this.commitDetailsByOid[commit.oid] === undefined) {
      Row({ space: 6 }) {
        TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 14 });
      }
      .width('100%').padding({ left: 32, top: 4, bottom: 4 });
    } else if (this.commitDetailsByOid[commit.oid] !== undefined) {
      Column({ space: 4 }) {
        if (this.commitDetailsByOid[commit.oid].files.length === 0) {
          Text(yuyuUiCopy(this.language).gitEmptyCommit)
            .fontSize(13).fontColor(this.palette.ink2).width('100%');
        }
        ForEach(
          this.commitDetailsByOid[commit.oid].files,
          (cFile: GitChangedFileItem, cIdx: number) => {
            Row({ space: 8 }) {
              Text(this.statusLetter(cFile.status))
                .fontSize(11).fontFamily(MONO_FONT_FAMILY).fontWeight(600)
                .fontColor(this.statusColor(cFile.status)).width(14);
              Text(cFile.path)
                .fontSize(12.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
              if (cFile.insertions > 0 || cFile.deletions > 0) {
                Text(`+${cFile.insertions} -${cFile.deletions}`)
                  .fontSize(11).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.faint);
              }
            }
            .width('100%')
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .borderRadius(8)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.lineSubtle })
            .onClick((): void => {
              const details = this.commitDetailsByOid[commit.oid];
              if (details !== undefined) {
                void this.openDiffAt(cIdx, commit.oid, details.files);
              }
            });
          },
          (cFile: GitChangedFileItem): string => `${commit.oid}:${cFile.path}`,
        );
      }
      .width('100%')
      .padding({ left: 20, top: 2, bottom: 4 });
    }
  }

  @Builder
  private BranchTree() {
    Column() {
      Row() {
        Text(this.copy().onThisBranch).fontSize(13).fontWeight(600).fontColor(this.palette.ink2).layoutWeight(1);
        Text(this.copy().newestFirst).fontSize(11.5).fontColor(this.palette.ink3);
      }.width('100%').padding({ bottom: 6 });

      ForEach(this.branchRows(), (row: BranchRow) => {
        Column() {
          Row({ space: 8 }) {
            this.BranchRail(row);
            if (row.commit !== undefined) {
              this.CommitTitle(row.commit);
            } else if (row.kind === 'moreLocal' || row.kind === 'morePushed') {
              Text(row.text).fontSize(13).fontColor(this.palette.control).layoutWeight(1).height('100%')
                .onClick((): void => {
                  if (row.kind === 'moreLocal') this.localLimit += COMMIT_BATCH;
                  else this.pushedLimit += COMMIT_BATCH;
                });
            } else if (row.kind === 'push') {
              Text(row.text).fontSize(12.5).fontColor(this.palette.ink2)
                .padding({ left: 10, right: 10, top: 5, bottom: 5 }).borderRadius(14)
                .backgroundColor(this.palette.subtle).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
              Divider().color(this.palette.lineStrong).layoutWeight(1);
            } else {
              Text(row.text).fontSize(13).fontColor(this.palette.ink3).layoutWeight(1)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
              if (row.kind === 'incoming') {
                Text(this.copy().notPulledYet).fontSize(12).fontColor(this.palette.ink3);
              }
            }
          }.width('100%').height(40);
          if (row.commit !== undefined && this.expandedCommitOids.includes(row.commit.oid)) {
            Column() {
              this.CommitFiles(row.commit);
            }.margin({ left: 9.25 })
            .border({ width: { left: 1.5 }, color: row.last ? Color.Transparent : this.palette.lineStrong });
          }
        }.width('100%').alignItems(HorizontalAlign.Start);
      }, (row: BranchRow): string => this.branchKey(row));
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  private setSelectedDiff(diff: GitFileDiffResult | null, ref: string | null = null): void {
    const view = diff !== null ? resolveGitFileDiffView(diff, true) : null;
    if (view?.kind === 'patch' || view?.kind === 'full') {
      if (!this.diffRows) this.diffRows = new GitDiffRows(this.revealedLines);
      const file = JSON.stringify([this.hostId, this.projectPath, ref, view.diff.path]);
      this.diffRows.replace(file, view.diff.lines);
    } else {
      this.diffRows = undefined;
    }
    this.selectedDiffView = view;
    this.selectedDiff = diff;
  }

  private selectedDiffKind(): string {
    return this.selectedDiffView !== null ? this.selectedDiffView.kind : '';
  }

  // Only the header crosses the @Prop boundary. The list reads the original lines on demand.
  private selectedDiffHeader(): DiffFile {
    const view = this.selectedDiffView;
    if (view !== null && (view.kind === 'patch' || view.kind === 'full')) {
      return { path: view.diff.path, added: view.diff.added, removed: view.diff.removed, lines: [] };
    }
    return { path: this.selectedDiff?.path ?? '', added: 0, removed: 0, lines: [] };
  }

  private selectedDiffNotice(): string {
    const view = this.selectedDiffView;
    return view !== null ? gitFileDiffNoticeText(view, this.language) : '';
  }

  build() {
    Column() {
      // Rebuild even identically named rows and sheets with the new list's callbacks.
      ForEach([this.version], (version: number) => {
        this.Contents(version);
      }, (version: number): string => String(version));
    }.width('100%').height('100%');
  }

  @Builder
  private Contents(version: number) {
    Column({ space: 0 }) {
      if (!this.sameServer()) {
        Text(yuyuUiCopy(this.language).githubOffline).fontSize(14).fontColor(this.palette.ink2);
      } else if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else if (this.selectedDiff !== null) {
        Column({ space: 0 }) {
          Row({ space: 8 }) {
            Row() { BackArrow({ iconSize: 16, tint: this.palette.ink, onBack: (): void => this.leaveDetail(true) }); }
              .width(30).height(30).borderRadius(15).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .onClick((): void => this.leaveDetail(true));
            Text(this.selectedDiff.path)
              .fontSize(13.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
            if (this.selectedDiffIndex > 0) {
              Text('‹').fontSize(18).fontColor(this.palette.control).padding(6)
                .onClick((): void => {
                  void this.openDiffAt(this.selectedDiffIndex - 1, this.selectedDiffRef, this.selectedDiffList);
                });
            }
            if (this.selectedDiffIndex >= 0 && this.selectedDiffIndex < this.selectedDiffList.length - 1) {
              Text('›').fontSize(18).fontColor(this.palette.control).padding(6)
                .onClick((): void => {
                  void this.openDiffAt(this.selectedDiffIndex + 1, this.selectedDiffRef, this.selectedDiffList);
                });
            }
          }
          .width('100%').padding({ left: 14, right: 14, top: 8, bottom: 8 });
          if (this.errorText) {
            Text(this.errorText).fontSize(13).fontColor(this.palette.danger).padding(8);
          }
          if (this.selectedDiffKind() === 'patch' || this.selectedDiffKind() === 'full') {
            if (this.selectedDiffKind() === 'patch') {
              Text(yuyuUiCopy(this.language).diffPartialPatchNotice)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 12, right: 12, top: 8, bottom: 8 })
                .backgroundColor(this.palette.subtle);
            }
            DiffBlock({
              diff: this.selectedDiffHeader(),
              gitRows: this.diffRows,
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
              language: this.language,
            }).layoutWeight(1).width('100%').padding(12);
          } else {
            Text(this.selectedDiffNotice())
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%').padding(12);
          }
        }.layoutWeight(1).width('100%');
      } else if (this.selectedCommit !== null) {
        Column({ space: 0 }) {
          Row({ space: 8 }) {
            Row() { BackArrow({ iconSize: 16, tint: this.palette.ink, onBack: (): void => this.leaveDetail(false) }); }
              .width(30).height(30).borderRadius(15).backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .onClick((): void => this.leaveDetail(false));
            Column({ space: 2 }) {
              Text(this.selectedCommit.subject).fontSize(14.5).fontWeight(600).fontColor(this.palette.ink)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(`${this.selectedCommit.oid.slice(0, 7)} · ${this.selectedCommit.authorName}`)
                .fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          }
          .width('100%').padding({ left: 14, right: 14, top: 8, bottom: 8 });
          if (this.errorText) {
            Text(this.errorText).fontSize(13).fontColor(this.palette.danger).padding(8);
          }
          Scroll() {
            Column({ space: 6 }) {
              if (this.selectedCommit.body.trim().length > 0) {
                Text(this.selectedCommit.body).fontSize(13).fontColor(this.palette.ink2).width('100%').padding({ bottom: 6 });
              }
              if (this.selectedCommit.files.length === 0) {
                Text(yuyuUiCopy(this.language).gitEmptyCommit).fontSize(14).fontColor(this.palette.ink2)
                  .width('100%').padding({ top: 12, bottom: 12 });
              }
              ForEach(this.selectedCommit.files, (file: GitChangedFileItem, idx: number) => {
                Row({ space: 8 }) {
                  Text(this.statusLetter(file.status))
                    .fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontWeight(600)
                    .fontColor(this.statusColor(file.status)).width(16);
                  Text(file.path).fontSize(13).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
                  Text(`+${file.insertions} -${file.deletions}`)
                    .fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
                }
                .width('100%').padding(10).borderRadius(10).backgroundColor(this.palette.subtle)
                .onClick((): void => { void this.openDiffAt(idx, this.selectedCommit?.oid ?? null); });
              }, (f: GitChangedFileItem): string => f.path);
            }.padding(14);
          }.align(Alignment.Top).layoutWeight(1).width('100%');
        }.layoutWeight(1).width('100%');
      } else if (this.status === null && this.errorText && this.tools?.gitFound !== false) {
        Column({ space: 12 }) {
          Text(this.errorText).fontSize(14).fontColor(this.palette.ink2).textAlign(TextAlign.Center);
          Button(yuyuUiCopy(this.language).githubRetry)
            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
            .onClick((): void => { void this.reloadAll(); });
        }.layoutWeight(1).width('100%').padding(28).justifyContent(FlexAlign.Center);
      } else if (this.status === null || this.status.repo === null) {
        Column({ space: 8 }) {
          YuyuIcon({ icon: 'branch', iconSize: 28, tint: this.palette.faint });
          Text(this.tools?.gitFound === false ? this.copy().gitMissing : this.copy().notGitRepo)
            .fontSize(15).fontWeight(600).fontColor(this.palette.ink);
          if (this.tools?.gitFound === true && this.status?.repo === null) {
            Text(this.copy().notGitRepoHint).fontSize(13).fontColor(this.palette.ink3).textAlign(TextAlign.Center);
          }
        }
        .layoutWeight(1).width('100%').padding(28).justifyContent(FlexAlign.Center);
      } else {
        Scroll() {
          Column({ space: 14 }) {
            if (this.errorText.length > 0) {
              Text(this.errorText).fontSize(13).fontColor(this.palette.danger)
                .padding(10).borderRadius(10).backgroundColor(this.palette.dangerTint).width('100%');
            }

            if (this.commitRead && this.errorText && !this.busy) {
              Button(yuyuUiCopy(this.language).githubRetry)
                .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                .onClick((): void => {
                  if (this.ready(version) && this.commitRead && !this.busy) void this.openCommit(this.commitRead.commit);
                });
            }

            // Branch Card + 5-step ProgressLine
            Column({ space: 12 }) {
              Row({ space: 10 }) {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'branch', iconSize: 16, tint: this.palette.iconInk });
                  Column({ space: 2 }) {
                    Text(this.status.head.branch ?? (this.status.head.oid ? `Detached ${this.status.head.oid.slice(0, 7)}` : 'HEAD'))
                      .fontSize(15).fontWeight(600).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                    Text(this.status.remote !== null
                      ? `${this.status.remote.name} · ${this.status.defaultBranch ?? ''}`
                      : this.copy().noRemoteYet)
                      .fontSize(11.5).fontColor(this.palette.ink3);
                  }.alignItems(HorizontalAlign.Start);
                }
                .layoutWeight(1)
                .onClick((): void => { if (this.ready(version)) this.branchSheetOpen = true; });

                Row() {
                  YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.control });
                }
                .width(40).height(40).justifyContent(FlexAlign.Center).enabled(!this.busy)
                .responseRegion({ x: -4, y: -4, width: 48, height: 48 })
                .accessibilityRole(AccessibilityRoleType.BUTTON)
                .accessibilityText(yuyuUiCopy(this.language).gitRefresh)
                .onClick((): void => { void this.reloadAll(); });

                Button(this.copy().fetch)
                  .constraintSize({ minHeight: 34 }).padding({ left: 10, right: 10, top: 6, bottom: 6 })
                  .responseRegion(minTouchRegion(34))
                  .fontSize(12.5).fontColor(this.palette.control)
                  .backgroundColor(this.palette.controlTint).borderRadius(10)
                  .enabled(!this.busy && this.status.remote !== null)
                  .onClick((): void => {
                    void this.runGitAction(
                      async (current: () => boolean): Promise<GitRepoStatus> =>
                        (await this.store.gitFetch(this.hostId, this.projectPath, current)).status,
                      this.zh() ? '获取完成' : 'Fetched', version,
                    );
                  });
              }.width('100%').alignItems(VerticalAlign.Center);

              Row({ space: 4 }) {
                ForEach(computeGitJourney(this.status, this.pr, this.tools?.ghState ?? 'not-installed'), (step: GitJourneyStep) => {
                  Column({ space: 3 }) {
                    Row()
                      .width(8).height(8).borderRadius(4)
                      .backgroundColor(step.state === 'done' ? this.palette.ok : step.state === 'warn' ? this.palette.warning : step.state === 'active' ? this.palette.control : this.palette.lineStrong);
                    Text(this.journeyLabel(step))
                      .fontSize(10.5)
                      .fontColor(step.state === 'idle' ? this.palette.faint : this.palette.ink2)
                      .maxLines(1);
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Center);
                }, (step: GitJourneyStep): string => step.id);
              }.width('100%');
            }
            .width('100%').padding(12).borderRadius(14).backgroundColor(this.palette.subtle)
            .border({ width: 0.5, color: this.palette.line });

            // Uncommitted files section
            if (this.files.length === 0) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'check-circle', iconSize: 16, tint: this.palette.ok });
                Text(this.copy().noUncommitted).fontSize(14).fontColor(this.palette.ink3);
              }.padding(8);
            } else {
              Column({ space: 8 }) {
                Row({ space: 10 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    if (this.unticked.length === 0) {
                      YuyuIcon({ icon: 'check', iconSize: 11, tint: this.palette.onFill });
                    } else if (this.unticked.length < this.files.length) {
                      Column().width(8).height(2).backgroundColor(this.palette.onFill);
                    }
                  }
                  .width(18).height(18).borderRadius(5)
                  .backgroundColor(this.unticked.length < this.files.length ? this.palette.control : this.palette.card)
                  .border(this.unticked.length < this.files.length ? { width: 0 } : { width: 1.5, color: this.palette.lineStrong })
                  .onClick((): void => { if (this.ready(version)) this.toggleAllTicks(); });

                  Text(formatFileCount(this.files.length, this.language))
                    .fontSize(13.5).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);

                  Text(`+${this.status.changes.insertions} -${this.status.changes.deletions}`)
                    .fontSize(12).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);

                  Button(this.copy().discardEllipsis)
                    .constraintSize({ minHeight: 34 }).padding({ left: 10, right: 10, top: 6, bottom: 6 })
                    .responseRegion(minTouchRegion(34))
                    .fontSize(12).fontColor(this.palette.danger)
                    .backgroundColor(this.palette.dangerTint).borderRadius(8)
                    .enabled(!this.busy && this.tickedPaths().length > 0 && this.status.operation === null)
                    .onClick((): void => this.confirmDiscard(this.tickedPaths(), version));
                }.width('100%').alignItems(VerticalAlign.Center);

                ForEach(this.files, (file: GitChangedFileItem, idx: number) => {
                  Row({ space: 8 }) {
                    Stack({ alignContent: Alignment.Center }) {
                      if (!this.unticked.includes(file.path)) {
                        YuyuIcon({ icon: 'check', iconSize: 11, tint: this.palette.onFill });
                      }
                    }
                    .width(18).height(18).borderRadius(5)
                    .backgroundColor(!this.unticked.includes(file.path) ? this.palette.control : this.palette.card)
                    .border(!this.unticked.includes(file.path) ? { width: 0 } : { width: 1.5, color: this.palette.lineStrong })
                    .onClick((): void => { if (this.ready(version)) this.toggleFileTick(file.path); });

                    Text(this.statusLetter(file.status))
                      .fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontWeight(600)
                      .fontColor(this.statusColor(file.status)).width(16);

                    Text(file.path)
                      .fontSize(13).fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink)
                      .decoration({ type: file.status === 'deleted' ? TextDecorationType.LineThrough : TextDecorationType.None })
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1)
                      .onClick((): void => { void this.openDiffAt(idx, null); });

                    if (file.insertions > 0 || file.deletions > 0) {
                      Text(`+${file.insertions} -${file.deletions}`)
                        .fontSize(11).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
                    }
                    YuyuIcon({ icon: 'trash', iconSize: 13, tint: this.palette.faint })
                      .onClick((): void => this.confirmDiscard([file.path], version));
                  }
                  .width('100%').padding({ left: 10, right: 10, top: 8, bottom: 8 })
                  .borderRadius(10).backgroundColor(this.palette.subtle)
                  .alignItems(VerticalAlign.Center);
                }, (f: GitChangedFileItem): string => f.path);
              }.width('100%');
            }

            // Branch Pull Request card
            if (this.pr !== null) {
              Column({ space: 6 }) {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'pr', iconSize: 15, tint: this.pr.state === 'merged' ? this.palette.violet : this.palette.success });
                  Text(`#${this.pr.number} · ${this.pr.title}`)
                    .fontSize(14).fontWeight(600).fontColor(this.palette.ink)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
                }.width('100%').alignItems(VerticalAlign.Center);
                Text(`${pullRequestStateLabel(this.pr.state, this.language)} · ${yuyuUiCopy(this.language).prChecksCompact
                  .replace('{passed}', String(this.pr.checks.passed))
                  .replace('{failed}', String(this.pr.checks.failed))}`)
                  .fontSize(12).fontColor(this.palette.ink3);
              }
              .width('100%').padding(12).borderRadius(12).backgroundColor(this.palette.subtle)
              .border({ width: 0.5, color: this.palette.line })
              .alignItems(HorizontalAlign.Start)
              .onClick((): void => { this.prInspectOpen = true; });
            }

            if (this.status.commits.length > 0 || (this.status.upstream?.behind ?? 0) > 0) {
              this.BranchTree();
            }
          }
          .padding(14)
          .alignItems(HorizontalAlign.Start);
        }
        .align(Alignment.Top)
        .layoutWeight(1).width('100%');

        // Sticky NextStepDock
        this.NextStepDock(version, this.status);
      }
      if (this.sameServer()) {
        Column().width(0).height(0).bindSheet($$this.commitSheetOpen, this.CommitSheetBuilder, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.LARGE, showClose: false,
        });
        Column().width(0).height(0).bindSheet($$this.prSheetOpen, this.CreatePrSheetBuilder, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.LARGE, showClose: false,
        });
        Column().width(0).height(0).bindSheet($$this.prInspectOpen, this.PrInspectSheetBuilder, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.LARGE, showClose: false,
        });
        Column().width(0).height(0).bindSheet($$this.branchSheetOpen, this.BranchSheetBuilder, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.LARGE, showClose: false,
        });
        Column().width(0).height(0).bindSheet($$this.publishRepoOpen, this.PublishRepoSheetBuilder, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.MEDIUM, showClose: false,
        });
        Column().width(0).height(0).bindSheet($$this.discardConfirmOpen, this.DiscardConfirmSheet, {
          onWillAppear: (): void => backSteps.notifyCover(),
          height: SheetSize.FIT_CONTENT, showClose: false,
        });
      }
    }
    .width('100%').height('100%');
  }
}
