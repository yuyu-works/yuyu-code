// Git write sheets matching Kettu for iOS GitSheets.swift & PullRequestSheet.swift:
// - CommitSheet (AI commit message via git.commitMessage, ticked file list, Commit / Commit & Push)
// - CreatePullRequestSheet (AI PR draft via git.pullRequestDraft, base picker via git.branches, draft toggle, push-first)
// - BranchSheet (search/create branch, session/recent sections, worktree dimming, git.switchBranch)
// - PublishRepoSheet (GitHub repo name + Private/Public -> git.publish)
// - FullPullRequestSheet (PR status, checks list, review, mergeable, copy ref, open on GitHub)

import { pasteboard } from '@kit.BasicServicesKit';
import {
  formatCommitMessage,
  isValidBranchName,
  isValidGitHubRepoName,
  markdownPlainText,
  parseGitHubReference,
  pullRequestStateLabel,
  splitCommitMessage,
  suggestPullRequestDraft,
} from '@yuyu/kit';
import type {
  BranchInfo,
  BranchList,
  GitChangedFileItem,
  GitCheckRun,
  GitCommitSummary,
  GitPullRequestAuthor,
  GitPullRequestFull,
  GitRepoStatus,
} from '@yuyu/kit';
import type { GitHubReferences, ReferenceStatus } from '../state/GitHubReferences';
import type { GitHubDetail } from '../state/GitFilesProtocol';
import { instanceStore } from '../state/InstanceStore';
import { formatFileCount, yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { referenceStateLabel } from './GitHubReferenceChip';
import { gitFilesCopy } from '../theme/GitFilesStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { askLinkConfirmation } from './LinkConfirmationSheet';
import { TurnDots } from './TurnDots';

// Replace the entry on each edit so a pending draft or receipt can recognize newer text.
// An empty string is an intentional deletion.
export interface GitSheetText {
  title?: string;
  body?: string;
}

// MARK: - CommitSheet

@Component
export struct CommitSheet {
  @ObjectLink store: AppStore;
  current: (result?: GitRepoStatus) => boolean = (): boolean => true;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop status: GitRepoStatus;
  @Prop files: GitChangedFileItem[] = [];
  @Prop initialSelectedPaths: string[] = [];
  @Prop preferPush: boolean = false;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @State private selectedPaths: string[] = [];
  @State private summary: string = '';
  @State private description: string = '';
  @State private drafting: boolean = false;
  @State private aiDraftedSummary: string = '';
  beginDraft?: () => Map<string, GitSheetText>;
  private edits: Map<string, GitSheetText> = new Map();
  @State private submitting: boolean = false;
  @State private errorText: string = '';
  onDone: (nextStatus: GitRepoStatus) => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    this.selectedPaths = this.initialSelectedPaths.length > 0
      ? this.initialSelectedPaths.slice()
      : this.files.map((f: GitChangedFileItem): string => f.path);
    if (!this.current()) return;
    if (this.beginDraft) this.edits = this.beginDraft();
    const text = this.edits.get('commit');
    if (text) {
      this.summary = text.title ?? '';
      this.description = text.body ?? '';
    } else {
      void this.draftMessageWithAi();
    }
  }

  private copy() {
    return gitFilesCopy(this.language);
  }

  private canPush(): boolean {
    return this.status.push !== null && this.status.push.kind === 'remote' && (this.status.upstream?.behind ?? 0) === 0;
  }

  private togglePath(path: string): void {
    if (this.selectedPaths.includes(path)) {
      this.selectedPaths = this.selectedPaths.filter((p: string): boolean => p !== path);
    } else {
      this.selectedPaths = this.selectedPaths.concat([path]);
    }
  }

  private async draftMessageWithAi(): Promise<void> {
    if (this.selectedPaths.length === 0 || this.drafting || !this.current()) return;
    const previous = this.edits.get('commit');
    this.drafting = true;
    try {
      const drafted = await this.store.gitDraftCommitMessage(this.hostId, this.projectPath, this.selectedPaths);
      if (this.current() && previous === this.edits.get('commit') && drafted !== null && drafted.trim().length > 0) {
        const parts = splitCommitMessage(drafted);
        this.summary = parts.summary;
        this.description = parts.description;
        this.aiDraftedSummary = parts.summary;
        this.edits.delete('commit');
      }
    } catch {
      // Hosts < 0.1.10 or missing light agent fail silently per iOS spec.
    } finally {
      this.drafting = false;
    }
  }

  private async submit(andPush: boolean): Promise<void> {
    const current = this.current;
    if (!current()) return;
    const msg = formatCommitMessage(this.summary, this.description);
    if (msg.length === 0 || this.selectedPaths.length === 0 || this.submitting) return;
    this.submitting = true;
    this.errorText = '';
    const host = this.hostId;
    const path = this.projectPath;
    let committed: GitRepoStatus | undefined;
    const submitted = this.edits.get('commit');
    try {
      committed = (await this.store.gitCommitChanges(host, path, msg, this.selectedPaths, current)).status;
      if (!current(committed)) return;
      if (submitted === this.edits.get('commit')) this.edits.delete('commit');
      let finalStatus = committed;
      if (andPush && this.canPush() && this.status.push !== null) {
        const remote = this.status.push.remote ?? this.status.remote?.name ?? 'origin';
        const branch = this.status.push.branch ?? this.status.head.branch ?? '';
        if (this.status.push.setUpstream === true || this.status.upstream === null) {
          const pub = await this.store.gitPublishBranch(host, path, remote, undefined, current);
          finalStatus = pub.status;
        } else if (branch.length > 0) {
          const pushed = await this.store.gitPush(host, path, remote, branch, undefined, current);
          finalStatus = pushed.status;
        }
      }
      if (!current(finalStatus)) return;
      this.store.showToast(this.language === 'zh-CN'
        ? (andPush ? '已提交并推送' : '已提交更改')
        : (andPush ? 'Committed and pushed' : 'Changes committed'));
      this.onDone(finalStatus);
    } catch (err) {
      if (current(committed)) this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      this.submitting = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Text(this.language === 'zh-CN'
          ? `提交到 ${this.status.head.branch ?? 'HEAD'}`
          : `Commit to ${this.status.head.branch ?? 'HEAD'}`)
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        Row() {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
        .justifyContent(FlexAlign.Center)
        .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.language === 'zh-CN' ? '关闭' : 'Close')
        .enabled(!this.submitting)
        .onClick((): void => this.onClose());
      }
      .width('100%').padding({ left: 18, right: 14, top: 16, bottom: 12 });

      Divider().color(this.palette.lineSubtle);

      Scroll() {
        Column({ space: 14 }) {
          // Unified message box with AI regenerate icon
          Column({ space: 6 }) {
            Row({ space: 8 }) {
              TextInput({ text: this.summary, placeholder: this.copy().summaryPlaceholder })
                .placeholderColor(this.palette.faint)
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .backgroundColor(Color.Transparent)
                .layoutWeight(1)
                .onChange((val: string): void => {
                  if (val === this.summary || !this.current()) return;
                  this.summary = val;
                  this.edits.set('commit', { title: val, body: this.edits.get('commit')?.body });
                });
              Row() {
                if (this.drafting) {
                  TurnDots({ phase: 'read', color: this.palette.control, dotGridSize: 14 });
                } else {
                  YuyuIcon({ icon: 'sparkles', iconSize: 16, tint: this.palette.control });
                }
              }
              .width(32).height(32).borderRadius(10).backgroundColor(this.palette.controlTint)
              .justifyContent(FlexAlign.Center)
              .accessibilityText(this.copy().draftAgain)
              .onClick((): void => { void this.draftMessageWithAi(); });
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            Divider().color(this.palette.lineSubtle);

            TextArea({ text: this.description, placeholder: this.copy().descriptionPlaceholder })
              .placeholderColor(this.palette.faint)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .backgroundColor(Color.Transparent)
              .height(84)
              .width('100%')
              .onChange((val: string): void => {
                if (val === this.description || !this.current()) return;
                this.description = val;
                this.edits.set('commit', { title: this.edits.get('commit')?.title, body: val });
              });
          }
          .width('100%')
          .padding(12)
          .borderRadius(14)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.6, color: this.palette.line });

          if (this.drafting || (this.aiDraftedSummary.length > 0 && this.summary === this.aiDraftedSummary)) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'sparkles', iconSize: 12, tint: this.palette.control });
              Text(this.drafting ? this.copy().drafting : this.copy().draftedFromFiles)
                .fontSize(12)
                .fontColor(this.palette.ink3);
            }
            .alignItems(VerticalAlign.Center);
          }

          if (this.errorText.length > 0) {
            Text(this.errorText)
              .fontSize(13)
              .fontColor(this.palette.danger)
              .width('100%');
          }

          // Ticked files list
          Column({ space: 6 }) {
            Text(this.language === 'zh-CN'
              ? `已选 ${this.selectedPaths.length} / ${this.files.length} 个文件`
              : `${this.selectedPaths.length} of ${this.files.length} ${this.files.length === 1 ? 'file' : 'files'}`)
              .fontSize(12.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);

            ForEach(this.files, (file: GitChangedFileItem) => {
              Row({ space: 10 }) {
                Stack({ alignContent: Alignment.Center }) {
                  if (this.selectedPaths.includes(file.path)) {
                    YuyuIcon({ icon: 'check', iconSize: 11, tint: this.palette.onFill });
                  }
                }
                .width(18).height(18).borderRadius(5)
                .backgroundColor(this.selectedPaths.includes(file.path) ? this.palette.control : this.palette.card)
                .border(this.selectedPaths.includes(file.path) ? { width: 0 } : { width: 1.5, color: this.palette.lineStrong });

                Text(file.path)
                  .fontSize(13)
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
                if (file.insertions > 0 || file.deletions > 0) {
                  Text(`+${file.insertions} -${file.deletions}`)
                    .fontSize(11.5)
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3);
                }
              }
              .width('100%')
              .padding({ left: 10, right: 10, top: 8, bottom: 8 })
              .borderRadius(10)
              .backgroundColor(this.palette.subtle)
              .onClick((): void => this.togglePath(file.path));
            }, (file: GitChangedFileItem): string => file.path);
          }
          .alignItems(HorizontalAlign.Start)
          .width('100%');
        }
        .padding(16)
        .alignItems(HorizontalAlign.Start);
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%');

      Divider().color(this.palette.lineSubtle);

      Row({ space: 10 }) {
        if (this.canPush()) {
          Button(this.status.upstream === null ? this.copy().commitAndPublishBranch : this.copy().commitAndPush)
            .height(42)
            .layoutWeight(1)
            .fontSize(14)
            .fontWeight(600)
            .fontColor(this.preferPush ? this.palette.onFill : this.palette.ink)
            .backgroundColor(this.preferPush ? this.palette.control : this.palette.subtle)
            .borderRadius(12)
            .enabled(!this.submitting && this.summary.trim().length > 0 && this.selectedPaths.length > 0)
            .onClick((): void => { void this.submit(true); });
        }
        Button(this.copy().commit)
          .height(42)
          .layoutWeight(1)
          .fontSize(14)
          .fontWeight(600)
          .fontColor(this.preferPush && this.canPush() ? this.palette.ink : this.palette.onFill)
          .backgroundColor(this.preferPush && this.canPush() ? this.palette.subtle : this.palette.control)
          .borderRadius(12)
          .enabled(!this.submitting && this.summary.trim().length > 0 && this.selectedPaths.length > 0)
          .onClick((): void => { void this.submit(false); });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 18 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);
  }
}

// MARK: - CreatePullRequestSheet

@Component
export struct CreatePullRequestSheet {
  @ObjectLink store: AppStore;
  current: (result?: GitRepoStatus) => boolean = (): boolean => true;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop status: GitRepoStatus;
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @State private title: string = '';
  @State private body: string = '';
  @State private baseBranch: string = '';
  @State private draft: boolean = false;
  @State private baseOptions: string[] = [];
  @State private drafting: boolean = false;
  beginDraft?: () => Map<string, GitSheetText>;
  private edits: Map<string, GitSheetText> = new Map();
  @State private aiDrafted: boolean = false;
  @State private submitting: boolean = false;
  @State private errorText: string = '';
  onCreated: (pr: GitPullRequestFull) => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    if (!this.current()) return;
    if (this.beginDraft) this.edits = this.beginDraft();
    this.baseBranch = this.status.defaultBranch ?? 'main';
    this.restoreEdits();
    void this.loadBranchesAndDraft();
  }

  private restoreEdits(): void {
    const branch = this.status.head.branch ?? '';
    const subjects = this.status.commits.map((c: GitCommitSummary): string => c.subject);
    const suggested = suggestPullRequestDraft(branch, subjects);
    const text = this.edits.get(this.baseBranch);
    this.title = text?.title ?? suggested.title;
    this.body = text?.body ?? suggested.body;
    this.aiDrafted = false;
  }

  private copy() {
    return gitFilesCopy(this.language);
  }

  private async loadBranchesAndDraft(): Promise<void> {
    if (!this.current()) return;
    try {
      const list: BranchList = await this.store.listGitBranches(this.hostId, this.projectPath);
      if (!this.current()) return;
      const current = this.status.head.branch ?? '';
      const opts = list.branches
        .map((b: BranchInfo): string => b.name)
        .filter((name: string): boolean => name.length > 0 && name !== current);
      if (this.baseBranch.length > 0 && !opts.includes(this.baseBranch) && this.baseBranch !== current) {
        opts.unshift(this.baseBranch);
      }
      this.baseOptions = opts;
      if (this.baseBranch.length === 0 && opts.length > 0) {
        this.baseBranch = opts[0];
        this.restoreEdits();
      }
    } catch { /* fallback to defaultBranch */ }
    await this.requestAiDraft();
  }

  private async requestAiDraft(): Promise<void> {
    const base = this.baseBranch;
    if (base.length === 0 || this.edits.has(base) || !this.current()) return;
    this.drafting = true;
    try {
      const res = await this.store.gitPullRequestDraft(this.hostId, this.projectPath, base);
      if (this.current() && res !== null && this.baseBranch === base && !this.edits.has(base)) {
        if (res.title.length > 0) this.title = res.title;
        if (res.body.length > 0) this.body = res.body;
        this.aiDrafted = true;
      }
    } catch {
      // Hosts <= 0.1.16 fail silently per iOS spec.
    } finally {
      this.drafting = false;
    }
  }

  private async submit(): Promise<void> {
    const current = this.current;
    if (!current()) return;
    const cleanTitle = this.title.trim();
    if (cleanTitle.length === 0 || this.baseBranch.length === 0 || this.submitting) return;
    this.submitting = true;
    this.errorText = '';
    const host = this.hostId;
    const path = this.projectPath;
    let pushed: GitRepoStatus | undefined;
    try {
      const unpushed = this.status.upstream?.ahead ?? (this.status.upstream === null ? this.status.commits.length : 0);
      if (unpushed > 0 && this.status.push !== null && this.status.push.kind === 'remote') {
        const remote = this.status.push.remote ?? this.status.remote?.name ?? 'origin';
        const branch = this.status.push.branch ?? this.status.head.branch ?? '';
        if (this.status.push.setUpstream === true || this.status.upstream === null) {
          pushed = (await this.store.gitPublishBranch(host, path, remote, undefined, current)).status;
        } else if (branch.length > 0) {
          pushed = (await this.store.gitPush(host, path, remote, branch, undefined, current)).status;
        }
      }
      if (!current(pushed)) return;
      const base = this.baseBranch;
      const submitted = this.edits.get(base);
      const created = await this.store.gitCreatePullRequest(
        host,
        path,
        cleanTitle,
        this.body,
        base,
        this.draft,
        current,
      );
      if (!current(pushed)) return;
      if (submitted === this.edits.get(base)) this.edits.delete(base);
      this.store.showToast(this.language === 'zh-CN' ? `已创建 PR #${created.number}` : `Created PR #${created.number}`);
      this.onCreated(created);
    } catch (err) {
      if (current(pushed)) this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      this.submitting = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Text(this.copy().createPr)
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Row() {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
        .justifyContent(FlexAlign.Center)
        .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.language === 'zh-CN' ? '关闭' : 'Close')
        .enabled(!this.submitting)
        .onClick((): void => this.onClose());
      }
      .width('100%').padding({ left: 18, right: 14, top: 16, bottom: 12 });

      Divider().color(this.palette.lineSubtle);

      Scroll() {
        Column({ space: 14 }) {
          Column({ space: 6 }) {
            Text(this.copy().prTitleLabel).fontSize(12.5).fontColor(this.palette.ink3);
            TextInput({ text: this.title, placeholder: this.copy().prTitleLabel })
              .placeholderColor(this.palette.faint)
              .fontSize(15).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
              .borderRadius(12).padding(12)
              .onChange((val: string): void => {
                if (val === this.title || !this.current()) return;
                this.title = val;
                this.edits.set(this.baseBranch, { title: val, body: this.edits.get(this.baseBranch)?.body });
              });
          }.alignItems(HorizontalAlign.Start).width('100%');

          Column({ space: 6 }) {
            Text(this.copy().descriptionPlaceholder).fontSize(12.5).fontColor(this.palette.ink3);
            TextArea({ text: this.body, placeholder: this.copy().descriptionPlaceholder })
              .placeholderColor(this.palette.faint)
              .fontSize(14).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
              .borderRadius(12).padding(12).height(128).width('100%')
              .onChange((val: string): void => {
                if (val === this.body || !this.current()) return;
                this.body = val;
                this.edits.set(this.baseBranch, { title: this.edits.get(this.baseBranch)?.title, body: val });
              });
          }.alignItems(HorizontalAlign.Start).width('100%');

          if (this.drafting || this.aiDrafted) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'sparkles', iconSize: 12, tint: this.palette.control });
              Text(this.drafting ? this.copy().drafting : this.copy().draftedFromCommits)
                .fontSize(12).fontColor(this.palette.ink3);
            }.alignItems(VerticalAlign.Center);
          }

          // Base branch picker chips
          Column({ space: 6 }) {
            Text(this.copy().prBaseLabel).fontSize(12.5).fontColor(this.palette.ink3);
            Scroll() {
              Row({ space: 8 }) {
                ForEach(this.baseOptions.length > 0 ? this.baseOptions : [this.baseBranch], (b: string) => {
                  Text(b)
                    .fontSize(13)
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.baseBranch === b ? this.palette.onFill : this.palette.ink)
                    .padding({ left: 10, right: 10, top: 6, bottom: 6 })
                    .borderRadius(10)
                    .backgroundColor(this.baseBranch === b ? this.palette.control : this.palette.subtle)
                    .onClick((): void => {
                      if (this.baseBranch !== b) {
                        this.baseBranch = b;
                        this.restoreEdits();
                        void this.requestAiDraft();
                      }
                    });
                }, (b: string): string => b);
              }
            }
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .width('100%');
          }.alignItems(HorizontalAlign.Start).width('100%');

          Row() {
            Text(this.copy().openAsDraft).fontSize(14.5).fontColor(this.palette.ink).layoutWeight(1);
            Toggle({ type: ToggleType.Switch, isOn: this.draft })
              .selectedColor(this.palette.switchOn)
              .onChange((on: boolean): void => { this.draft = on; });
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 8, bottom: 8 })
          .borderRadius(12)
          .backgroundColor(this.palette.subtle);

          if (this.errorText.length > 0) {
            Text(this.errorText).fontSize(13).fontColor(this.palette.danger).width('100%');
          }
        }
        .padding(16)
        .alignItems(HorizontalAlign.Start);
      }
      .align(Alignment.Top)
      .layoutWeight(1).width('100%');

      Divider().color(this.palette.lineSubtle);

      Row() {
        Button(this.copy().createPr)
          .height(44)
          .width('100%')
          .fontSize(15)
          .fontWeight(600)
          .fontColor(this.palette.onFill)
          .backgroundColor(this.palette.control)
          .borderRadius(12)
          .enabled(!this.submitting && this.title.trim().length > 0 && this.baseBranch.length > 0)
          .onClick((): void => { void this.submit(); });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 12, bottom: 18 });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);
  }
}

// MARK: - BranchSheet (switch or create branch)

@Component
export struct BranchSheet {
  @ObjectLink store: AppStore;
  current: () => boolean = (): boolean => true;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop currentBranch: string = '';
  @Prop defaultBranch: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @State private query: string = '';
  @State private branches: BranchInfo[] = [];
  @State private loading: boolean = true;
  @State private switching: boolean = false;
  @State private errorText: string = '';
  onSwitched: (nextStatus: GitRepoStatus) => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    void this.loadBranches();
  }

  private copy() {
    return gitFilesCopy(this.language);
  }

  private async loadBranches(): Promise<void> {
    this.loading = true;
    this.errorText = '';
    try {
      const list = await this.store.listGitBranches(this.hostId, this.projectPath);
      this.branches = list.branches;
    } catch (err) {
      this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      this.loading = false;
    }
  }

  private filtered(): BranchInfo[] {
    const q = this.query.trim().toLowerCase();
    if (q.length === 0) return this.branches;
    return this.branches.filter((b: BranchInfo): boolean => b.name.toLowerCase().includes(q));
  }

  private canCreateTyped(): boolean {
    const typed = this.query.trim();
    if (typed.length === 0 || !isValidBranchName(typed)) return false;
    return !this.branches.some((b: BranchInfo): boolean => b.name === typed);
  }

  private async pickBranch(name: string, create: boolean): Promise<void> {
    if (!this.current()) return;
    if (this.switching) return;
    this.switching = true;
    this.errorText = '';
    try {
      const res = await this.store.gitSwitchBranch(this.hostId, this.projectPath, name, create, this.current);
      if (!this.current()) return;
      this.store.showToast(this.language === 'zh-CN' ? `已切换到 ${name}` : `Switched to ${name}`);
      this.onSwitched(res.status);
    } catch (err) {
      this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      this.switching = false;
    }
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Text(this.copy().switchBranch)
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Row() {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
        .justifyContent(FlexAlign.Center)
        .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.language === 'zh-CN' ? '关闭' : 'Close')
        .onClick((): void => this.onClose());
      }
      .width('100%').padding({ left: 18, right: 14, top: 16, bottom: 12 });

      TextInput({ text: this.query, placeholder: this.copy().findOrCreateBranch })
        .placeholderColor(this.palette.faint)
        .fontSize(14).fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
        .borderRadius(12).padding({ left: 12, right: 12, top: 9, bottom: 9 })
        .margin({ left: 16, right: 16, bottom: 10 })
        .onChange((v: string): void => { this.query = v; });

      if (this.errorText.length > 0) {
        Text(this.errorText).fontSize(12.5).fontColor(this.palette.danger)
          .padding({ left: 16, right: 16, bottom: 8 }).width('100%');
      }

      if (this.loading) {
        Column() { TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 }); }
          .layoutWeight(1).width('100%').justifyContent(FlexAlign.Center);
      } else {
        Scroll() {
          Column({ space: 6 }) {
            if (this.canCreateTyped()) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette.control });
                Text(this.language === 'zh-CN'
                  ? `从此处新建 ${this.query.trim()}`
                  : `Create ${this.query.trim()} from here`)
                  .fontSize(14).fontWeight(600).fontColor(this.palette.control)
                  .layoutWeight(1);
              }
              .width('100%').padding(12).borderRadius(12).backgroundColor(this.palette.controlTint)
              .enabled(!this.switching)
              .onClick((): void => { void this.pickBranch(this.query.trim(), true); });
            }

            ForEach(this.filtered(), (branch: BranchInfo) => {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'branch', iconSize: 15, tint: branch.current ? this.palette.control : this.palette.ink3 });
                Column({ space: 2 }) {
                  Row({ space: 6 }) {
                    Text(branch.name)
                      .fontSize(14)
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontWeight(branch.current ? 600 : FontWeight.Normal)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    if (branch.name === this.defaultBranch) {
                      Text(this.copy().defaultTag)
                        .fontSize(10.5).fontColor(this.palette.ink3)
                        .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                        .borderRadius(5).backgroundColor(this.palette.card);
                    }
                    if (branch.worktree !== undefined && branch.worktree.length > 0 && !branch.current) {
                      Text(this.copy().inWorktreeTag)
                        .fontSize(10.5).fontColor(this.palette.ink2)
                        .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                        .borderRadius(5).backgroundColor(this.palette.subtle);
                    }
                  }
                }
                .alignItems(HorizontalAlign.Start)
                .layoutWeight(1);

                if (branch.current) {
                  YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.control });
                }
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 10, bottom: 10 })
              .borderRadius(12)
              .backgroundColor(branch.current ? this.palette.controlTint : this.palette.subtle)
              .opacity(branch.worktree !== undefined && branch.worktree.length > 0 && !branch.current ? 0.45 : 1)
              .enabled(!this.switching && !branch.current && !(branch.worktree !== undefined && branch.worktree.length > 0))
              .onClick((): void => { void this.pickBranch(branch.name, false); });
            }, (b: BranchInfo): string => b.name);
          }
          .padding({ left: 16, right: 16, bottom: 24 });
        }
        .align(Alignment.Top)
        .layoutWeight(1).width('100%');
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.card);
  }
}

// MARK: - PublishRepoSheet (publish new GitHub repo)

@Component
export struct PublishRepoSheet {
  @ObjectLink store: AppStore;
  current: () => boolean = (): boolean => true;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop initialName: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @State private repoName: string = '';
  @State private submitting: boolean = false;
  @State private errorText: string = '';
  onPublished: (status: GitRepoStatus) => void = () => {};
  onClose: () => void = () => {};

  aboutToAppear(): void {
    this.repoName = this.initialName;
  }

  private copy() {
    return gitFilesCopy(this.language);
  }

  private async publish(visibility: 'private' | 'public'): Promise<void> {
    if (!this.current()) return;
    if (!isValidGitHubRepoName(this.repoName) || this.submitting) return;
    this.submitting = true;
    this.errorText = '';
    try {
      const res = await this.store.gitPublishRepo(this.hostId, this.projectPath, this.repoName.trim(), visibility, this.current);
      if (!this.current()) return;
      this.store.showToast(this.language === 'zh-CN' ? '已发布到 GitHub' : 'Published to GitHub');
      this.onPublished(res.status);
    } catch (err) {
      this.errorText = friendlyErrorWords(err, this.language);
    } finally {
      this.submitting = false;
    }
  }

  build() {
    Column({ space: 14 }) {
      Row() {
        Text(this.copy().publishToGitHub).fontSize(17).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
        Text(this.copy().cancel).fontSize(14).fontColor(this.palette.control).onClick((): void => this.onClose());
      }.width('100%');

      Text(this.copy().publishRepoHint).fontSize(13).fontColor(this.palette.ink3).width('100%');

      TextInput({ text: this.repoName, placeholder: this.copy().repoNameLabel })
        .placeholderColor(this.palette.faint)
        .fontSize(14.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink)
        .backgroundColor(this.palette.subtle).borderRadius(12).padding(12)
        .onChange((v: string): void => { this.repoName = v; });

      if (this.errorText.length > 0) {
        Text(this.errorText).fontSize(12.5).fontColor(this.palette.danger).width('100%');
      }

      Row({ space: 10 }) {
        Button(this.copy().privateLabel)
          .height(42).layoutWeight(1).fontSize(14).fontWeight(600)
          .fontColor(this.palette.onFill).backgroundColor(this.palette.control).borderRadius(12)
          .enabled(!this.submitting && isValidGitHubRepoName(this.repoName))
          .onClick((): void => { void this.publish('private'); });
        Button(this.copy().publicLabel)
          .height(42).layoutWeight(1).fontSize(14).fontWeight(600)
          .fontColor(this.palette.ink).backgroundColor(this.palette.subtle).borderRadius(12)
          .enabled(!this.submitting && isValidGitHubRepoName(this.repoName))
          .onClick((): void => { void this.publish('public'); });
      }.width('100%');
    }
    .width('100%')
    .padding(20)
    .backgroundColor(this.palette.card);
  }
}

// MARK: - FullPullRequestSheet (detailed PR inspector with checks & actions)

@Component
export struct FullPullRequestSheet {
  @Prop pr: GitPullRequestFull;
  @Prop referenceUrl: string | null = null;
  @Prop avatar: string = '';
  @Prop body: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  onClose: () => void = () => {};

  private copy() {
    return gitFilesCopy(this.language);
  }

  private reviewLabel(): string {
    const copy = yuyuUiCopy(this.language);
    switch (this.pr.review) {
      case 'approved': return copy.prApproved;
      case 'review_required': return copy.prReviewRequired;
      case 'changes_requested': return copy.prChangesRequested;
      default: return '';
    }
  }

  private blocker(): string {
    if (this.pr.state !== 'open' && this.pr.state !== 'draft') return '';
    const copy = yuyuUiCopy(this.language);
    if (this.pr.mergeable === 'conflicting') return copy.prConflict.replace('{base}', this.pr.base);
    if (this.pr.review === 'changes_requested') return copy.prChangesRequested;
    if (this.pr.review === 'review_required') return copy.prWaiting;
    if (this.pr.checks.state === 'failing') return copy.prChecksFailing;
    return this.pr.mergeable === 'blocked' ? copy.prBlocked : '';
  }

  private openUrl(): string {
    // Only message references are GitHub-specific. Changes also shows GitLab merge requests.
    if (this.referenceUrl === null) return this.pr.url;
    const ref = parseGitHubReference(this.referenceUrl);
    return ref && ref.key === parseGitHubReference(this.pr.url)?.key ? ref.href : '';
  }

  private copyRef(): void {
    const ref = `${this.pr.owner}/${this.pr.repo}#${this.pr.number}`;
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, ref);
    void pasteboard.getSystemPasteboard().setData(data);
  }

  build() {
    Column({ space: 0 }) {
      Row({ space: 10 }) {
        Text('PR ' + this.pr.owner + '/' + this.pr.repo + '#' + this.pr.number)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          .fontSize(17).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1);
        Row() {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
        .justifyContent(FlexAlign.Center)
        .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.language === 'zh-CN' ? '关闭' : 'Close')
        .onClick((): void => this.onClose());
      }
      .width('100%').padding({ left: 18, right: 14, top: 16, bottom: 12 });

      Divider().color(this.palette.lineSubtle);

      Scroll() {
        Column({ space: 12 }) {
          Text(this.pr.title).fontSize(16).fontWeight(600).fontColor(this.palette.ink).width('100%');
          Text(`${this.pr.head} → ${this.pr.base}`)
            .fontSize(12.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3).width('100%');

          Row({ space: 8 }) {
            Text(pullRequestStateLabel(this.pr.state, this.language))
              .fontSize(11).fontWeight(600)
              .fontColor(this.pr.state === 'merged' ? this.palette.violet : this.pr.state === 'closed' ? this.palette.danger :
                this.pr.state === 'draft' ? this.palette.ink2 : this.palette.success)
              .padding({ left: 8, right: 8, top: 3, bottom: 3 })
              .borderRadius(8)
              .backgroundColor(this.palette.subtle);
            if (this.reviewLabel() && (!this.blocker() || this.pr.review === 'approved')) {
              Text(this.reviewLabel())
                .fontSize(11).fontColor(this.palette.ink2)
                .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                .borderRadius(8).backgroundColor(this.palette.subtle);
            }
            if (this.pr.additions !== undefined || this.pr.deletions !== undefined) {
              Text(`+${this.pr.additions ?? 0} -${this.pr.deletions ?? 0}`)
                .fontSize(11.5).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
            }
          }

          if (this.blocker()) {
            Text(this.blocker()).fontSize(13).fontColor(this.palette.ink)
              .padding(10).borderRadius(10).backgroundColor(this.palette.subtle).width('100%');
          }
          if (this.pr.changedFiles !== undefined) {
            Text(formatFileCount(this.pr.changedFiles, this.language))
              .fontSize(12).fontColor(this.palette.ink3);
          }
          ReferenceDescription({
            author: this.pr.author, avatar: this.avatar, body: this.body, palette: this.palette,
          });
          if (this.pr.checks.state !== 'none' || this.pr.checks.runs.length > 0) {
            Column({ space: 6 }) {
              Text(yuyuUiCopy(this.language).prChecksSummary
                .replace('{passed}', String(this.pr.checks.passed))
                .replace('{failed}', String(this.pr.checks.failed))
                .replace('{pending}', String(this.pr.checks.pending)))
                .fontSize(12.5).fontWeight(FontWeight.Medium).fontColor(this.palette.ink3);

              ForEach(this.pr.checks.runs, (run: GitCheckRun) => {
                Row({ space: 8 }) {
                  YuyuIcon({
                    icon: run.outcome === 'passed' ? 'check-circle' : run.outcome === 'failed' ? 'alert' : 'timer',
                    iconSize: 14,
                    tint: run.outcome === 'passed' ? this.palette.ok : run.outcome === 'failed' ? this.palette.danger : this.palette.ink3,
                  });
                  Text(run.name).fontSize(13).fontColor(this.palette.ink).layoutWeight(1)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .width('100%').padding(10).borderRadius(10).backgroundColor(this.palette.subtle)
                .onClick((): void => {
                  if (run.url && (this.referenceUrl === null || /^https:\/\/(?:www\.)?github\.com\//.test(run.url))) {
                    askLinkConfirmation(run.url);
                  }
                });
              }, (run: GitCheckRun, idx: number): string =>
                JSON.stringify([String(idx), run.name, run.outcome, run.url ?? '']));
            }.alignItems(HorizontalAlign.Start).width('100%');
          }

          Row({ space: 10 }) {
            Button(this.language === 'zh-CN' ? '复制引用' : 'Copy reference')
              .height(38).layoutWeight(1).fontSize(13.5).fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle).borderRadius(12)
              .onClick((): void => this.copyRef());
            Button(this.copy().openOnGitHub)
              .height(38).layoutWeight(1).fontSize(13.5).fontWeight(600).fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control).borderRadius(12)
              .enabled(this.openUrl().length > 0)
              .onClick((): void => {
                const url = this.openUrl();
                if (url) askLinkConfirmation(url);
              });
          }.width('100%').margin({ top: 6 });
        }
        .padding(16).alignItems(HorizontalAlign.Start);
      }
      .align(Alignment.Top)
      .layoutWeight(1).width('100%');
    }
    .width('100%').height('100%').backgroundColor(this.palette.card);
  }
}

@Component
struct ReferenceDescription {
  @Prop author: GitPullRequestAuthor | null = null;
  @Prop avatar: string = '';
  @Prop body: string = '';
  @Prop palette: ThemePalette;

  build() {
    Column({ space: 10 }) {
      if (this.author) {
        Row({ space: 8 }) {
          if (this.avatar && instanceStore.isUrlAllowed(this.avatar, 'avatar')) {
            Image(this.avatar).width(24).height(24).borderRadius(12);
          } else {
            Text(this.author.login.slice(0, 1).toUpperCase())
              .width(24).height(24).fontSize(13).fontColor(this.palette.ink2).textAlign(TextAlign.Center)
              .backgroundColor(this.palette.subtle).borderRadius(12);
          }
          Text(this.author.name || this.author.login).fontSize(14).fontWeight(500).fontColor(this.palette.ink)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
          if (this.author.name && this.author.name !== this.author.login) {
            Text(this.author.login).fontSize(13).fontColor(this.palette.ink3)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1);
          }
        }
      }
      if (this.body.length > 0) {
        Text(markdownPlainText(this.body)).fontSize(14).fontColor(this.palette.ink2).width('100%')
          .copyOption(CopyOptions.LocalDevice);
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}

@Component
export struct GitHubReferenceSheet {
  references?: GitHubReferences;
  @Prop @Watch('follow') url: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  onClose: () => void = () => {};
  @State private detail: GitHubDetail | undefined = undefined;
  @State private status: ReferenceStatus = 'loading';
  @State private avatar: string = '';
  private generation: number = 0;
  private changed = (): void => {
    const ref = parseGitHubReference(this.url);
    const previous = this.detail?.author?.login;
    this.detail = ref ? this.references?.lookup(ref) : undefined;
    this.status = ref && this.references ? this.references.status(ref) : 'unsupported';
    const login = this.detail?.author?.login;
    if (previous === login && this.avatar) return;
    this.avatar = '';
    const generation = ++this.generation;
    if (!login || !this.references) return;
    void this.references.avatar(login).then((url: string): void => {
      if (this.generation === generation) this.avatar = url;
    });
  };

  aboutToAppear(): void {
    this.follow();
  }

  private follow(): void {
    this.references?.hide(this.changed);
    this.avatar = '';
    const ref = parseGitHubReference(this.url);
    if (ref) this.references?.show([ref], this.changed);
    this.changed();
  }

  aboutToDisappear(): void {
    this.generation++;
    this.references?.hide(this.changed);
  }

  build() {
    if (this.detail?.pr) {
      FullPullRequestSheet({
        pr: this.detail.pr, referenceUrl: this.url, avatar: this.avatar, body: this.detail.body,
        palette: this.palette, language: this.language, onClose: this.onClose,
      });
    } else {
      Column({ space: 12 }) {
        Row({ space: 10 }) {
          Text(this.detail ? yuyuUiCopy(this.language).githubIssue + ' ' + this.detail.ref.label : this.url)
            .fontSize(17).fontWeight(600).fontColor(this.palette.ink).layoutWeight(1)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          Button() {
            YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink3 })
              .accessibilityLevel('no-hide-descendants');
          }.width(32).height(32).borderRadius(16).backgroundColor(this.palette.subtle)
            .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.language === 'zh-CN' ? '关闭' : 'Close')
            .onClick((): void => this.onClose());
        }.width('100%');
        Divider().color(this.palette.lineSubtle);
        Scroll() {
          Column({ space: 12 }) {
            if (this.detail) {
              Text(referenceStateLabel(this.detail.state, this.language))
                .fontSize(12).fontWeight(600)
                .fontColor(this.detail.state === 'open' ? this.palette.success :
                  this.detail.state === 'completed' ? this.palette.violet : this.palette.ink2)
                .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                .borderRadius(8).backgroundColor(this.palette.subtle);
              Text(this.detail.title).fontSize(16).fontWeight(600).fontColor(this.palette.ink);
              if (this.detail.closedBy) {
                Text(yuyuUiCopy(this.language).githubClosedBy + ' ' + this.detail.closedBy.label)
                  .fontSize(14).fontColor(this.palette.control)
                  .onClick((): void => {
                    const pr = this.detail?.closedBy;
                    if (pr) this.references?.onOpen(pr.href);
                  });
              }
              if (this.detail.labels?.length) {
                Text(this.detail.labels.join(' · ')).fontSize(13).fontColor(this.palette.ink2);
              }
              ReferenceDescription({
                author: this.detail.author, avatar: this.avatar, body: this.detail.body, palette: this.palette,
              });
              if (this.detail.comments !== undefined) {
                Row({ space: 6 }) {
                  YuyuIcon({ icon: 'chat', iconSize: 14, tint: this.palette.ink3 });
                  Text(String(this.detail.comments)).fontSize(13).fontColor(this.palette.ink3);
                }
              }
            } else if (this.status === 'failed') {
              Text(yuyuUiCopy(this.language).githubFailed).fontSize(14).fontColor(this.palette.ink2);
              Button(yuyuUiCopy(this.language).githubRetry).onClick((): void => {
                const ref = parseGitHubReference(this.url);
                if (ref) this.references?.retry(ref);
              });
            } else {
              Text(this.status === 'loading' ? yuyuUiCopy(this.language).githubLoading :
                this.status === 'offline' ? yuyuUiCopy(this.language).githubOffline :
                  yuyuUiCopy(this.language).githubUnsupported).fontSize(14).fontColor(this.palette.ink2);
            }
            Button(gitFilesCopy(this.language).openOnGitHub)
              .height(38).width('100%').fontSize(14).fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control).borderRadius(12)
              .onClick((): void => {
                const ref = parseGitHubReference(this.url);
                if (ref) askLinkConfirmation(ref.href);
              });
          }.width('100%').alignItems(HorizontalAlign.Start);
        }.layoutWeight(1).align(Alignment.Top).width('100%');
      }.padding(16).width('100%').height('100%').backgroundColor(this.palette.card);
    }
  }
}
