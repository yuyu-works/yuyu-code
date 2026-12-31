// Worktree selection & creation sheet for NewSession, ported 1:1 from Kettu for iOS
// WorktreeChoice.swift & WorktreeSheet.swift.
// Supports Local folder vs New worktree, Based-on branch picker (local & remote refs
// from git.branches), custom branch name input with live Git ref validation, and
// uncommitted-changes guidance.

import {
  isValidBranchName,
  shortGitOid,
} from '@yuyu/kit';
import type {
  BranchInfo,
  BranchList,
  NewWorktree,
  RemoteBranchInfo,
  TaskStartWorktree,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { workflowCopy } from '../theme/WorkflowStrings';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { Scrim } from './Scrim';

export type WorktreeMode = 'local' | 'worktree';

export interface WorktreeDraftChoice {
  mode: WorktreeMode;
  base: string;
  branch: string;
}

export function resolveNewWorktree(choice: WorktreeDraftChoice): NewWorktree | undefined {
  if (choice.mode !== 'worktree') return undefined;
  const base = choice.base.trim();
  if (base.length === 0) return undefined;
  const branch = choice.branch.trim();
  if (branch.length > 0) {
    if (!isValidBranchName(branch)) return undefined;
    return { base, branch };
  }
  return { base };
}

export function resolveTaskWorktree(
  choice: WorktreeDraftChoice | undefined,
): TaskStartWorktree | false | undefined {
  if (choice === undefined) return undefined;
  if (choice.mode === 'local') return false;
  return resolveNewWorktree(choice);
}

@Component
export struct WorktreeSheet {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop projectPath: string = '';
  @Prop initialChoice: WorktreeDraftChoice = { mode: 'local', base: '', branch: '' };
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onClose: () => void = () => {};
  onConfirm: (choice: WorktreeDraftChoice) => void = () => {};

  @State mode: WorktreeMode = 'local';
  @State baseRef: string = '';
  @State branchName: string = '';
  @State loading: boolean = false;
  @State branchList: BranchList = { branches: [], remoteBranches: [], remotes: [] };
  @State loadError: string = '';

  aboutToAppear(): void {
    this.mode = this.initialChoice.mode;
    this.baseRef = this.initialChoice.base;
    this.branchName = this.initialChoice.branch;
    void this.loadBranches();
  }

  private async loadBranches(): Promise<void> {
    if (this.hostId.length === 0 || this.projectPath.length === 0) return;
    this.loading = true;
    this.loadError = '';
    try {
      const list = await this.store.fetchGitBranches(this.hostId, this.projectPath);
      this.branchList = list;
      if (this.baseRef.length === 0) {
        const cur = list.branches.find((b: BranchInfo): boolean => b.current);
        if (cur !== undefined) {
          this.baseRef = cur.name;
        } else if (list.branches.length > 0) {
          this.baseRef = list.branches[0].name;
        } else if (list.remoteBranches.length > 0) {
          this.baseRef = list.remoteBranches[0].name;
        }
      }
    } catch (e) {
      this.loadError = (e as Error).message;
    } finally {
      this.loading = false;
    }
  }

  private branchError(): string {
    const trimmed = this.branchName.trim();
    if (trimmed.length === 0) return '';
    if (isValidBranchName(trimmed)) return '';
    return this.lang === 'zh-CN' ? '分支名不符合 Git 规范（不能包含空格、.. 或非法字符）。' : 'Not a valid Git branch name.';
  }

  private canDone(): boolean {
    if (this.mode === 'local') return true;
    if (this.baseRef.trim().length === 0) return false;
    return this.branchError().length === 0;
  }

  private commit(): void {
    if (!this.canDone()) return;
    this.onConfirm({
      mode: this.mode,
      base: this.baseRef.trim(),
      branch: this.branchName.trim(),
    });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => this.onClose() });

      Column({ space: 14 }) {
        // Header
        Row() {
          Text(workflowCopy(this.lang).cancel)
            .fontSize(14.5)
            .fontColor(this.palette.ink2)
            .onClick((): void => this.onClose());
          Column().layoutWeight(1);
          Text(workflowCopy(this.lang).worktreeTitle)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(this.palette.ink);
          Column().layoutWeight(1);
          Text(workflowCopy(this.lang).done)
            .fontSize(14.5)
            .fontWeight(600)
            .fontColor(this.canDone() ? this.palette.control : this.palette.disabled)
            .onClick((): void => this.commit());
        }
        .width('100%');

        // Local vs New worktree segmented switch
        Row({ space: 4 }) {
          Text(workflowCopy(this.lang).worktreeLocal)
            .fontSize(13.5)
            .fontWeight(this.mode === 'local' ? 600 : 500)
            .fontColor(this.mode === 'local' ? this.palette.ink : this.palette.ink3)
            .textAlign(TextAlign.Center)
            .padding({ top: 8, bottom: 8 })
            .borderRadius(9)
            .backgroundColor(this.mode === 'local' ? this.palette.card : Color.Transparent)
            .layoutWeight(1)
            .onClick((): void => { this.mode = 'local'; });

          Text(workflowCopy(this.lang).worktreeNew)
            .fontSize(13.5)
            .fontWeight(this.mode === 'worktree' ? 600 : 500)
            .fontColor(this.mode === 'worktree' ? this.palette.ink : this.palette.ink3)
            .textAlign(TextAlign.Center)
            .padding({ top: 8, bottom: 8 })
            .borderRadius(9)
            .backgroundColor(this.mode === 'worktree' ? this.palette.card : Color.Transparent)
            .layoutWeight(1)
            .onClick((): void => { this.mode = 'worktree'; });
        }
        .width('100%')
        .padding(3)
        .borderRadius(12)
        .backgroundColor(this.palette.subtle);

        if (this.mode === 'local') {
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'folder', iconSize: 18, tint: this.palette.iconInk });
            Text(workflowCopy(this.lang).worktreeLocalDetail)
              .fontSize(13.5)
              .lineHeight(19)
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
          }
          .width('100%')
          .padding(14)
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.lineSubtle });
        } else {
          Scroll() {
            Column({ space: 12 }) {
              // Branch name input
              Column({ space: 6 }) {
                Text(workflowCopy(this.lang).worktreeBranchName)
                  .fontSize(12.5)
                  .fontWeight(600)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                TextInput({
                  text: this.branchName,
                  placeholder: workflowCopy(this.lang).worktreeBranchAutoPlaceholder,
                })
                  .fontSize(14)
                  .fontFamily('monospace')
                  .fontColor(this.palette.ink)
                  .placeholderColor(this.palette.faint)
                  .backgroundColor(this.palette.card)
                  .borderRadius(12)
                  .border({ width: 0.75, color: this.branchError().length > 0 ? this.palette.danger : this.palette.lineSubtle })
                  .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                  .onChange((val: string): void => { this.branchName = val; });

                if (this.branchError().length > 0) {
                  Text(this.branchError())
                    .fontSize(12)
                    .fontColor(this.palette.danger)
                    .padding({ left: 4 });
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);

              // Based on branch picker
              Column({ space: 6 }) {
                Row() {
                  Text(workflowCopy(this.lang).worktreeBasedOn)
                    .fontSize(12.5)
                    .fontWeight(600)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 4 });
                  Column().layoutWeight(1);
                  if (this.loading) {
                    TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 12 });
                  }
                }
                .width('100%');

                if (this.loadError.length > 0) {
                  Text(this.loadError)
                    .fontSize(12.5)
                    .fontColor(this.palette.danger);
                } else if (this.branchList.branches.length === 0 && this.branchList.remoteBranches.length === 0 && !this.loading) {
                  Text(workflowCopy(this.lang).worktreeNoBranches)
                    .fontSize(13)
                    .fontColor(this.palette.ink3)
                    .padding(12)
                    .width('100%')
                    .borderRadius(12)
                    .backgroundColor(this.palette.card);
                } else {
                  Column({ space: 0 }) {
                    ForEach(
                      this.branchList.branches,
                      (br: BranchInfo, idx: number) => {
                        Column() {
                          if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 38 });
                          Row({ space: 10 }) {
                            YuyuIcon({ icon: 'branch', iconSize: 14, tint: br.current ? this.palette.control : this.palette.ink3 });
                            Text(br.name)
                              .fontSize(13.5)
                              .fontFamily('monospace')
                              .fontWeight(this.baseRef === br.name ? 600 : 400)
                              .fontColor(this.baseRef === br.name ? this.palette.control : this.palette.ink)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis })
                              .layoutWeight(1);
                            if (br.oid !== undefined && br.oid.length > 0) {
                              Text(shortGitOid(br.oid))
                                .fontSize(11)
                                .fontFamily('monospace')
                                .fontColor(this.palette.faint);
                            }
                            if (this.baseRef === br.name) {
                              YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.control });
                            }
                          }
                          .width('100%')
                          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                          .onClick((): void => { this.baseRef = br.name; });
                        }
                        .width('100%');
                      },
                      (br: BranchInfo): string => `loc:${br.name}`,
                    );

                    ForEach(
                      this.branchList.remoteBranches,
                      (rb: RemoteBranchInfo) => {
                        Column() {
                          Divider().color(this.palette.lineSubtle).margin({ left: 38 });
                          Row({ space: 10 }) {
                            YuyuIcon({ icon: 'globe', iconSize: 14, tint: this.palette.ink3 });
                            Text(rb.name)
                              .fontSize(13.5)
                              .fontFamily('monospace')
                              .fontWeight(this.baseRef === rb.name ? 600 : 400)
                              .fontColor(this.baseRef === rb.name ? this.palette.control : this.palette.ink2)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis })
                              .layoutWeight(1);
                            if (rb.oid.length > 0) {
                              Text(shortGitOid(rb.oid))
                                .fontSize(11)
                                .fontFamily('monospace')
                                .fontColor(this.palette.faint);
                            }
                            if (this.baseRef === rb.name) {
                              YuyuIcon({ icon: 'check', iconSize: 14, tint: this.palette.control });
                            }
                          }
                          .width('100%')
                          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                          .onClick((): void => { this.baseRef = rb.name; });
                        }
                        .width('100%');
                      },
                      (rb: RemoteBranchInfo): string => `rem:${rb.name}`,
                    );
                  }
                  .width('100%')
                  .borderRadius(12)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.75, color: this.palette.lineSubtle })
                  .clip(true);
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start);

              // Uncommitted changes note
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'info', iconSize: 14, tint: this.palette.ink3 });
                Text(workflowCopy(this.lang).worktreeDirtyWarning)
                  .fontSize(12)
                  .lineHeight(17)
                  .fontColor(this.palette.ink3)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(10)
              .borderRadius(10)
              .backgroundColor(this.palette.subtle);
            }
            .width('100%');
          }
          .constraintSize({ maxHeight: 380 })
          .scrollBar(BarState.Off);
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 16, bottom: this.bottomInset + 16 })
      .borderRadius({ topLeft: 22, topRight: 22 })
      .backgroundColor(this.palette.desk);
    }
    .width('100%')
    .height('100%');
  }
}
