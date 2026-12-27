// Task deliverables list and `task_delivery` thread entry card,
// ported 1:1 from Kettu for iOS TaskDeliverables.swift and TaskDelivery.swift.

import { currentWorkflowStep } from '@yuyu/kit';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { pasteboard } from '@kit.BasicServicesKit';
import { parseGitHubPrUrl, resolveRelativeMediaPath } from '@yuyu/kit';
import type {
  TaskDeliverable,
  TaskDeliveryEntry,
  TaskSummary,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { backSteps } from '../state/BackSteps';
import { artifactCopy } from '../theme/ArtifactStrings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  formatCompactDuration,
  workflowCopy,
} from '../theme/WorkflowStrings';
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
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onOpenDocument?: (artifactId: string, version: number, title: string) => void;
  onOpenLink?: (url: string) => void;
  @State private preview: DeliveryFile | undefined = undefined;
  @State private showingFile: boolean = false;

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
    return 'external';
  }

  private tintOf(item: TaskDeliverable): string {
    if (item.kind === 'pull_request') return this.palette.ok;
    if (item.kind === 'document') return this.palette.control;
    return this.palette.ink2;
  }

  private titleOf(item: TaskDeliverable): string {
    if (item.kind === 'pull_request') {
      const url = item.url ?? '';
      const parsed = url.length > 0 ? parseGitHubPrUrl(url) : null;
      if (parsed !== null) return `${parsed.repo} #${parsed.number}`;
      return url.length > 0 ? url : (item.title ?? '');
    }
    return item.title ?? item.path ?? item.url ?? '';
  }

  private subtitleOf(item: TaskDeliverable): string {
    const c = workflowCopy(this.lang);
    if (item.kind === 'pull_request') return c.deliverablePullRequest;
    if (item.kind === 'document') return `${c.deliverableDocument} · v${item.version ?? 1}`;
    if (item.kind === 'file') return item.detail ?? item.path ?? '';
    return item.detail ?? item.url ?? '';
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

  build() {
    Column({ space: 0 }) {
      ForEach(
        this.deliverables,
        (item: TaskDeliverable, idx: number) => {
          Column() {
            if (idx > 0) {
              Divider().color(this.palette.lineSubtle).margin({ left: 40 });
            }
            Row({ space: 10 }) {
              YuyuIcon({ icon: this.iconOf(item), iconSize: 16, tint: this.tintOf(item) });
              Column({ space: 2 }) {
                Text(this.titleOf(item))
                  .fontSize(13.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(this.subtitleOf(item))
                  .fontSize(12)
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              if (item.kind === 'file' && this.fileTarget(item.path ?? '') === undefined) {
                Text(artifactCopy(this.lang).copyPath).fontSize(13).fontColor(this.palette.control);
              } else {
                YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
              }
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 10, bottom: 10 })
            .alignItems(VerticalAlign.Center)
            .onClick((): void => this.handleTap(item));
          }
          .width('100%');
        },
        (item: TaskDeliverable, idx: number): string => `${idx}:${JSON.stringify(item)}`,
      );
    }
    .width('100%')
    .borderRadius(12)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.lineSubtle })
    .clip(true)
    .bindSheet($$this.showingFile, this.FileSheet, {
      height: SheetSize.LARGE,
      dragBar: true,
      showClose: false,
      backgroundColor: this.palette.card,
      onWillAppear: (): void => backSteps.notifyCover(),
    });
  }
}

/** Thread entry block rendered inside StoreThreadEntryView for `task_delivery` entries. */
@Component
export struct TaskDeliveryBlock {
  @ObjectLink store: AppStore;
  @Prop entry: TaskDeliveryEntry;
  @Prop hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  onOpenTask?: (hostId: string, taskId: string) => void;
  onOpenDocument?: (hostId: string, artifactId: string, version: number, title: string) => void;
  onOpenLink?: (url: string) => void;
  onSaveWorkflow?: (hostId: string, taskId: string) => void;

  private conclusion(): string {
    if (this.entry.conclusion) return this.entry.conclusion;
    const copy = returnCopy(this.lang);
    if (this.entry.status === 'done') return copy.completed.replace('{1}', String(this.entry.steps));
    const task = this.store.tasks.find((row: TaskSummary): boolean => row.hostId === this.hostId && row.id === this.entry.taskId);
    if (this.entry.status === 'dropped') return copy.ended;
    if ((task?.at ?? 1) === 1 && !this.entry.deliverables.length) return copy.noOutput;
    return copy.stoppedAt.replace('{1}', String(task?.at ?? 1))
      .replace('{2}', task ? currentWorkflowStep(task)?.name ?? this.entry.title : this.entry.title);
  }

  private statusIcon(): string {
    if (this.entry.status === 'done') return 'check-circle';
    if (this.entry.status === 'cancelled') return 'stop-circle';
    return 'minus-circle';
  }

  private statusTint(): string {
    if (this.entry.status === 'done') return this.palette.ok;
    if (this.entry.status === 'cancelled') return this.palette.warning;
    return this.palette.ink3;
  }

  private statusTitle(): string {
    const c = workflowCopy(this.lang);
    if (this.entry.status === 'done') return c.deliveryCompleted;
    if (this.entry.status === 'cancelled') return c.deliveryCancelled;
    return c.deliveryDropped;
  }

  private metaLine(): string {
    const parts: string[] = [];
    if (this.entry.steps > 0) {
      parts.push(this.lang === 'zh-CN' ? `${this.entry.steps} 个步骤` : `${this.entry.steps} steps`);
    }
    if (this.entry.durationMs > 0) {
      parts.push(formatCompactDuration(this.entry.durationMs, this.lang));
    }
    return parts.join(' · ');
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: this.statusIcon(), iconSize: 16, tint: this.statusTint() });
        Column({ space: 1 }) {
          Text(this.entry.title.length > 0 ? this.entry.title : this.statusTitle())
            .fontSize(14)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(this.metaLine().length > 0 ? `${this.statusTitle()} · ${this.metaLine()}` : this.statusTitle())
            .fontSize(12)
            .fontColor(this.palette.ink3);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Text(this.conclusion()).fontSize(14).fontColor(this.palette.ink);
      if (this.entry.heldForUser) {
        Text(returnCopy(this.lang).wait).fontSize(13).fontColor(this.palette.ink2);
      }
      if (this.entry.deliverables.length > 0) {
        TaskDeliverablesList({
          store: this.store,
          hostId: this.hostId,
          taskId: this.entry.taskId,
          deliverables: this.entry.deliverables,
          palette: this.palette,
          lang: this.lang,
          onOpenDocument: (artifactId: string, version: number, title: string): void => {
            if (this.onOpenDocument !== undefined) {
              this.onOpenDocument(this.hostId, artifactId, version, title);
            }
          },
          onOpenLink: this.onOpenLink,
        });
      }

      Row({ space: 8 }) {
        if (this.onOpenTask !== undefined) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'flowchart', iconSize: 13, tint: this.palette.control });
              Text(this.entry.status === 'done' ? returnCopy(this.lang).viewResult : returnCopy(this.lang).record)
                .fontSize(12.5)
                .fontWeight(600)
                .fontColor(this.palette.control);
            }
          }
          .height(34)
          .padding({ left: 12, right: 12 })
          .borderRadius(10)
          .backgroundColor(this.palette.controlTint)
          .onClick((): void => {
            if (this.onOpenTask !== undefined) this.onOpenTask(this.hostId, this.entry.taskId);
          });
        }

        if (this.entry.written !== undefined && this.onSaveWorkflow !== undefined) {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).deliverySaveWorkflow)
              .fontSize(12.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2);
          }
          .height(34)
          .padding({ left: 12, right: 12 })
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => {
            if (this.onSaveWorkflow !== undefined) this.onSaveWorkflow(this.hostId, this.entry.taskId);
          });
        }
      }
      .width('100%');
    }
    .width('100%')
    .padding(14)
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.line })
    .alignItems(HorizontalAlign.Start);
  }
}
