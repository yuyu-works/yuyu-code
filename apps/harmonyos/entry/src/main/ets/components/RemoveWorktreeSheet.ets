// Remove worktree sheet ported 1:1 from Kettu for iOS (SessionMenuParts.swift RemoveWorktreeSheet):
// inspects uncommitted files, unpushed commits, merge status, and shared sessions before removing.

import type { SessionSummary, WorktreeInspection, WorktreeRemoveChoice } from '@yuyu/kit';
import { worktreeRemoveChoice } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import type { GitChangedFile } from '../state/LiveSessions';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { sessionStrings } from '../theme/SessionStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

@Component
export struct RemoveWorktreeSheet {
  @ObjectLink store: AppStore;
  @Prop sessionId: string = '';
  @Prop summary: SessionSummary | undefined = undefined;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @State private inspected: WorktreeInspection | undefined = undefined;
  @State private files: GitChangedFile[] = [];
  @State private readError: string = '';
  @State private failure: string = '';
  @State private conflict: boolean = false;
  @State private stopOthers: boolean = false;
  @State private busy: boolean = false;
  onClose: () => void = () => {};
  onRemoved: (message: string) => void = () => {};

  aboutToAppear(): void {
    void this.inspect();
  }

  private worktreeFolderName(): string {
    const path = this.summary?.worktree?.path ?? '';
    const trimmed = path.replace(/[\\/]+$/, '');
    const parts = trimmed.split(/[\\/]/);
    return parts.length > 0 ? parts[parts.length - 1] : path;
  }

  private choice(): WorktreeRemoveChoice {
    if (this.inspected === undefined) return 'worktree';
    return worktreeRemoveChoice(this.inspected);
  }

  private isReady(): boolean {
    return this.inspected !== undefined && !this.conflict && !this.busy &&
      (this.inspected.others.length === 0 || this.stopOthers);
  }

  private removeButtonLabel(): string {
    const copy = sessionStrings(this.strings.language);
    switch (this.choice()) {
      case 'branch': return copy.removeWorktreeAndBranch;
      case 'worktree': return copy.removeWorktreeKeepBranch;
      default: return copy.removeWorktreeOnly;
    }
  }

  private async inspect(): Promise<void> {
    this.inspected = undefined;
    this.files = [];
    this.readError = '';
    this.failure = '';
    this.conflict = false;
    this.stopOthers = false;
    try {
      const read = await this.store.inspectWorktree(this.sessionId);
      this.inspected = read;
      const wtPath = this.summary?.worktree?.path ?? '';
      const hostId = this.summary?.hostId ?? this.sessionId.split('/')[0];
      if (read.uncommitted > 0 && read.exists && wtPath.length > 0 && hostId.length > 0) {
        try {
          this.files = await this.store.gitChanges(hostId, wtPath);
        } catch { /* Non-fatal: the count is still shown. */ }
      }
    } catch (error) {
      this.readError = error instanceof Error ? error.message : String(error);
    }
  }

  private async performRemove(): Promise<void> {
    const inspected = this.inspected;
    const wt = this.summary?.worktree;
    if (inspected === undefined || wt === undefined) return;
    const deleteBranch = this.choice() === 'branch';
    this.busy = true;
    this.failure = '';
    try {
      const next = await this.store.removeWorktree(this.sessionId, deleteBranch, inspected);
      const copy = sessionStrings(this.strings.language);
      const message = next?.worktree?.state === 'gone'
        ? copy.worktreeRemovedBoth.replace('{branch}', wt.branch)
        : deleteBranch
          ? copy.worktreeRemovedKept.replace('{branch}', wt.branch)
          : copy.worktreeRemovedOnly.replace('{title}', this.summary?.title ?? '');
      this.onClose();
      this.onRemoved(message);
    } catch (error) {
      if (error instanceof HostCallError && error.code === 'conflict') {
        this.conflict = true;
      } else {
        this.failure = error instanceof Error ? error.message : String(error);
      }
    } finally {
      this.busy = false;
    }
  }

  build() {
    Column({ space: 14 }) {
      Text(sessionStrings(this.strings.language).removeWorktreeTitle)
        .fontSize(scaledFont(20, this.store.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink)
        .width('100%')
        .padding({ top: 20 });

      if (this.summary?.worktree !== undefined) {
        Row({ space: 12 }) {
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'folder', iconSize: 14, tint: this.palette.ink3 });
            Text(this.worktreeFolderName())
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .flexShrink(1);
          Row({ space: 5 }) {
            YuyuIcon({ icon: 'branch', iconSize: 14, tint: this.palette.ink3 });
            Text(this.summary.worktree.branch)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .flexShrink(1);
        }
        .width('100%');
      }

      Scroll() {
        Column({ space: 12 }) {
          if (this.readError.length > 0) {
            this.FactRow('alert', this.palette.dangerStrong,
              sessionStrings(this.strings.language).worktreeReadError.replace('{error}', this.readError));
          } else if (this.inspected !== undefined) {
            if (this.inspected.others.length > 0) {
              this.FactRow('users', this.palette.ink2, this.inspected.others.length === 1
                ? sessionStrings(this.strings.language).worktreeOtherOne
                : sessionStrings(this.strings.language).worktreeOtherMany.replace('{count}', `${this.inspected.others.length}`));
              Row({ space: 10 }) {
                Text(this.inspected.others.length === 1
                  ? sessionStrings(this.strings.language).worktreeStopOne
                  : sessionStrings(this.strings.language).worktreeStopMany)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                Toggle({ type: ToggleType.Switch, isOn: this.stopOthers })
                  .selectedColor(this.palette.switchOn)
                  .onChange((isOn: boolean): void => { this.stopOthers = isOn; });
              }
              .width('100%')
              .padding({ left: 28 });
            }

            if (this.choice() === 'atStake') {
              if (this.inspected.uncommitted > 0) {
                this.FactRow('alert', this.palette.dangerStrong, this.inspected.uncommitted === 1
                  ? sessionStrings(this.strings.language).worktreeUncommittedOne
                  : sessionStrings(this.strings.language).worktreeUncommittedMany.replace('{count}', `${this.inspected.uncommitted}`));
                if (this.files.length > 0) {
                  Column({ space: 4 }) {
                    ForEach(this.files.slice(0, 8), (file: GitChangedFile) => {
                      Text(file.path)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink3)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                    }, (file: GitChangedFile): string => file.path);
                    if (this.files.length > 8) {
                      Text(sessionStrings(this.strings.language).worktreeAndMore.replace('{count}', `${this.files.length - 8}`))
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.faint);
                    }
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start)
                  .padding({ left: 28 });
                }
              }
              if (this.inspected.unpushed > 0 && !this.inspected.merged) {
                this.FactRow('upload', this.palette.control, this.inspected.unpushed === 1
                  ? sessionStrings(this.strings.language).worktreeUnpushedOne
                  : sessionStrings(this.strings.language).worktreeUnpushedMany.replace('{count}', `${this.inspected.unpushed}`));
              }
            } else if (this.choice() === 'branch') {
              this.FactRow('check-circle', this.palette.ok,
                sessionStrings(this.strings.language).worktreeAlreadyMerged.replace('{base}', this.summary?.worktree?.base ?? ''));
            } else if (this.inspected.branchExists) {
              this.FactRow('branch', this.palette.ink2,
                sessionStrings(this.strings.language).worktreeNotMerged.replace('{base}', this.summary?.worktree?.base ?? ''));
            }

            if (this.conflict) {
              this.FactRow('alert', this.palette.dangerStrong, sessionStrings(this.strings.language).worktreeConflict);
            } else if (this.failure.length > 0) {
              this.FactRow('alert', this.palette.dangerStrong, this.failure);
            }
          } else {
            Row({ space: 8 }) {
              TurnDots({ phase: 'search', color: this.palette.ink3, dotGridSize: 16 });
              Text(sessionStrings(this.strings.language).checkingWorktree)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .width('100%');
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .scrollBar(BarState.Off)
      .constraintSize({ maxHeight: 280 })
      .width('100%');

      Text(sessionStrings(this.strings.language).removeWorktreeNote)
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.palette.ink3)
        .width('100%');

      Column({ space: 10 }) {
        if (this.conflict || this.readError.length > 0) {
          Button(sessionStrings(this.strings.language).checkAgain)
            .width('100%')
            .height(46)
            .fontSize(scaledFont(15.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.inkFill)
            .borderRadius(14)
            .onClick((): void => { void this.inspect(); });
        } else if (this.inspected !== undefined) {
          Button() {
            Row({ space: 8 }) {
              if (this.busy) { TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 15 }); }
              Text(this.removeButtonLabel())
                .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.onFill);
            }
          }
          .width('100%')
          .height(46)
          .backgroundColor(this.choice() === 'atStake' || this.inspected.others.length > 0
            ? this.palette.dangerStrong
            : this.palette.inkFill)
          .borderRadius(14)
          .enabled(this.isReady())
          .opacity(this.isReady() ? 1 : 0.45)
          .onClick((): void => { void this.performRemove(); });
        }

        Button(sessionStrings(this.strings.language).keepButton)
          .width('100%')
          .height(46)
          .fontSize(scaledFont(15.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(14)
          .enabled(!this.busy)
          .onClick((): void => this.onClose());
      }
      .width('100%')
      .padding({ bottom: 16 });
    }
    .width('100%')
    .padding({ left: 22, right: 22 })
    .backgroundColor(this.palette.card);
  }

  @Builder
  private FactRow(icon: string, tint: string, copy: string) {
    Row({ space: 10 }) {
      YuyuIcon({ icon, iconSize: 18, tint }).margin({ top: 1 });
      Text(copy)
        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top);
  }
}
