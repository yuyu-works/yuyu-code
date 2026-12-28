// What a workflow made, a row each that opens where the thing lives: on the gray ground of a card,
// or one line high on the workflow's own page.

import { pasteboard } from '@kit.BasicServicesKit';
import { parseGitHubPrUrl, resolveRelativeMediaPath } from '@yuyu/kit';
import type { TaskDeliverable, TaskSummary } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { backSteps } from '../state/BackSteps';
import { artifactCopy } from '../theme/ArtifactStrings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { workflowCopy } from '../theme/WorkflowStrings';
import { fill, returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { deliveryPathCopyFailed } from '../yuyu/YuyuWorkflowText';
import { LocalFilePreviewSheet } from './MediaViewerSheet';
import { YuyuIcon } from './YuyuIcon';

interface DeliveryFile {
  hostId: string;
  projectPath: string;
  relativePath: string;
}

@Component
export struct TaskDeliverablesList {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop taskId: string = '';
  @Prop deliverables: TaskDeliverable[] = [];
  /** The branch the changes are on, in a row of its own. */
  @Prop branch: string = '';
  @Prop compact: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onOpenDocument?: (artifactId: string, version: number, title: string) => void;
  onOpenLink?: (url: string) => void;
  @State private preview: DeliveryFile | undefined = undefined;
  @State private showingFile: boolean = false;
  @State private pressed: number = -1;

  private fileTarget(path: string): DeliveryFile | undefined {
    // A delivery in chat may come from a different worktree than the conversation.
    const task = this.store.taskViewFor(this.hostId, this.taskId)?.summary ??
      this.store.tasks.find((row: TaskSummary): boolean => row.hostId === this.hostId && row.id === this.taskId);
    const root = task?.worktreePath ?? task?.projectPath ?? '';
    if (this.hostId.length === 0 || root.trim().length === 0) return undefined;
    const relative = resolveRelativeMediaPath(path, '', root);
    if (relative === null) return undefined;
    return { hostId: this.hostId, projectPath: root, relativePath: relative };
  }

  @Builder
  private FileSheet() {
    if (this.preview !== undefined) {
      LocalFilePreviewSheet({
        store: this.store,
        hostId: this.preview.hostId,
        projectPath: this.preview.projectPath,
        relativePath: this.preview.relativePath,
        zh: this.lang === 'zh-CN',
        palette: this.palette,
        onClose: (): void => { this.showingFile = false; },
      });
    }
  }

  private iconOf(item: TaskDeliverable): string {
    if (item.kind === 'pull_request') return 'pr';
    if (item.kind === 'document') return 'doc';
    if (item.kind === 'file') return 'file';
    return 'link';
  }

  private titleOf(item: TaskDeliverable): string {
    if (item.title) return item.title;
    if (item.kind === 'pull_request') return workflowCopy(this.lang).deliverablePullRequest;
    return item.path ?? item.url ?? workflowCopy(this.lang).deliverableDocument;
  }

  private detailOf(item: TaskDeliverable): string {
    if (item.kind === 'document') return fill(returnCopy(this.lang).version, 'n', String(item.version ?? 1));
    if (item.kind === 'pull_request') {
      const parsed = parseGitHubPrUrl(item.url ?? '');
      return parsed === null ? item.url ?? '' : `${parsed.repo} #${parsed.number}`;
    }
    const detail = item.detail ?? item.path ?? item.url ?? '';
    return detail === this.titleOf(item) ? '' : detail;
  }

  /** A file outside the project cannot be read here; its path can be copied. */
  private copies(item: TaskDeliverable): boolean {
    return item.kind === 'file' && this.fileTarget(item.path ?? '') === undefined;
  }

  private async copyPath(path: string): Promise<void> {
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, path);
      await pasteboard.getSystemPasteboard().setData(data);
    } catch {
      this.store.showToast(deliveryPathCopyFailed(this.lang), '', undefined, 'alert');
      return;
    }
    this.store.showToast(artifactCopy(this.lang).copiedPath);
  }

  private handleTap(item: TaskDeliverable): void {
    if (item.kind === 'document' && this.onOpenDocument !== undefined && item.artifactId !== undefined) {
      this.onOpenDocument(item.artifactId, item.version ?? 1, item.title ?? '');
    } else if ((item.kind === 'pull_request' || item.kind === 'link') && this.onOpenLink !== undefined && item.url !== undefined) {
      this.onOpenLink(item.url);
    } else if (item.kind === 'file' && item.path !== undefined) {
      const target = this.fileTarget(item.path);
      if (target !== undefined) {
        this.preview = target;
        this.showingFile = true;
      } else {
        void this.copyPath(item.path);
      }
    }
  }

  @Builder
  private Words(title: string, detail: string, middle: boolean) {
    Column() {
      Text(title)
        .fontSize(scaledFont(this.compact ? 15 : 15.5, this.store.textSizeIndex))
        .lineHeight(scaledFont(20, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        .ellipsisMode(middle ? EllipsisMode.CENTER : EllipsisMode.END);
      if (detail.length > 0 && !this.compact) {
        Text(detail)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .lineHeight(scaledFont(17, this.store.textSizeIndex))
          .fontColor(this.palette.ink3).fontFeature("'tnum' 1")
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }
    .layoutWeight(1)
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private Mark(icon: string) {
    Stack({ alignContent: Alignment.Center }) {
      YuyuIcon({ icon, iconSize: 18, tint: this.palette.ink2 });
    }
    .width(this.compact ? 18 : 31)
    .height(this.compact ? 18 : 31)
    .borderRadius(9)
    .backgroundColor(this.compact ? Color.Transparent : this.palette.card)
    .border({ width: this.compact ? 0 : 0.5, color: this.palette.line })
    .accessibilityLevel('no');
  }

  @Builder
  private Line() {
    Divider().color(this.palette.line).strokeWidth(0.5).margin({ left: 52 });
  }

  build() {
    Column({ space: this.compact ? 8 : 0 }) {
      ForEach(
        this.deliverables,
        (item: TaskDeliverable, idx: number) => {
          Column() {
            if (idx > 0 && !this.compact) {
              this.Line();
            }
            Row({ space: this.compact ? 9 : 11 }) {
              this.Mark(this.iconOf(item));
              this.Words(this.titleOf(item), this.detailOf(item), false);
              if (this.copies(item)) {
                Text(artifactCopy(this.lang).copyPath)
                  .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.primaryInk);
              } else {
                YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
              }
            }
            .width('100%')
            .constraintSize({ minHeight: this.compact ? 44 : 51 })
            .padding({ left: this.compact ? 13 : 10, right: 13, top: 6, bottom: 6 })
            .alignItems(VerticalAlign.Center)
            .borderRadius(this.compact ? 14 : 0)
            .backgroundColor(this.pressed === idx ? this.palette.selected
              : this.compact ? this.palette.subtle : Color.Transparent)
            .accessibilityGroup(true)
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .onTouch((event: TouchEvent): void => {
              if (event.type === TouchType.Down) this.pressed = idx;
              else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.pressed = -1;
            })
            .onClick((): void => this.handleTap(item));
          }
          .width('100%');
        },
        (item: TaskDeliverable, idx: number): string => `${idx}:${JSON.stringify(item)}`,
      );
      ForEach(this.compact || this.branch.length === 0 ? [] : [this.branch], (branch: string) => {
        Column() {
          if (this.deliverables.length > 0) {
            this.Line();
          }
          Row({ space: 11 }) {
            this.Mark('branch');
            this.Words(branch, returnCopy(this.lang).branch, true);
          }
          .width('100%')
          .constraintSize({ minHeight: 51 })
          .padding({ left: 10, right: 13, top: 6, bottom: 6 })
          .alignItems(VerticalAlign.Center)
          .accessibilityGroup(true);
        }
        .width('100%');
      }, (branch: string): string => branch);
    }
    .width('100%')
    .borderRadius(this.compact ? 0 : 14)
    .backgroundColor(this.compact ? Color.Transparent : this.palette.subtle)
    .clip(!this.compact)
    .bindSheet($$this.showingFile, this.FileSheet, {
      height: SheetSize.LARGE,
      dragBar: true,
      showClose: false,
      backgroundColor: this.palette.card,
      onWillAppear: (): void => backSteps.notifyCover(),
    });
  }
}
