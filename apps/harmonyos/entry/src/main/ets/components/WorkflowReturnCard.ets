import { activeWorkflow, canStopWorkflowImmediately, currentWorkflowStep } from '@yuyu/kit';
import type { TaskDeliveryEntry, TaskSummary, ThreadEntry } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { workflowCopy } from '../theme/WorkflowStrings';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { TaskDeliveryBlock } from './TaskDeliverables';

@Component
export struct WorkflowReturnCard {
  @ObjectLink store: AppStore;
  @Prop task: TaskSummary;
  @Prop cardId: string;
  @Prop sessionId: string;
  @Prop online: boolean;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage;
  @State busy: boolean = false;
  onOpenTask?: (hostId: string, taskId: string) => void;
  onOpenDocument?: (hostId: string, artifactId: string, version: number, title: string) => void;
  onContinue: () => void = () => {};

  aboutToAppear(): void {
    if (this.online && !this.delivery()) void this.store.loadTaskView(this.task.hostId, this.task.id, this.task.updatedAt);
  }

  private delivery(): TaskDeliveryEntry | undefined {
    const entries: ThreadEntry[] = this.store.activeThread.entries;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i].taskDelivery;
      if (entry?.taskId === this.task.id) return entry;
    }
    return undefined;
  }

  private result(): TaskDeliveryEntry {
    const delivered = this.delivery();
    if (delivered) return delivered;
    const view = this.store.taskViewFor(this.task.hostId, this.task.id);
    return {
      taskId: this.task.id, id: this.cardId, title: this.task.title,
      status: this.task.status === 'done' ? 'done' : this.task.status === 'dropped' ? 'dropped' : 'cancelled',
      steps: this.task.steps.length, durationMs: 0, deliverables: view?.deliverables ?? [],
    };
  }

  private quick(): boolean {
    const view = this.store.taskViewFor(this.task.hostId, this.task.id);
    return canStopWorkflowImmediately(this.task, view?.deliverables?.length);
  }

  private progress(): string {
    const copy = returnCopy(this.lang);
    const label = this.task.needsYou || this.task.error ? copy.needsYou : copy.handed;
    const position = this.task.steps.length ? ' ' + (this.task.at ?? 1) + '/' + this.task.steps.length : '';
    return label + position + ' · ' + (currentWorkflowStep(this.task)?.name ?? this.task.title);
  }

  private async stop(): Promise<void> {
    if (!this.online || this.busy) return;
    this.busy = true;
    const task = this.task;
    try {
      if (this.quick() && await this.store.stopEmptyWorkflow(task.hostId, task.id)) return;
      const copy = returnCopy(this.lang);
      const step = currentWorkflowStep(task)?.name ?? task.title;
      const title = this.store.findSession(this.sessionId)?.title ?? copy.original;
      const choice = await this.getUIContext().getPromptAction().showDialog({
        title: copy.confirm,
        message: copy.kept.replace('{1}', step).replace('{2}', title),
        buttons: [
          { text: workflowCopy(this.lang).cancel, color: this.palette.ink2 },
          { text: copy.back, color: this.palette.control },
          { text: copy.stop, color: this.palette.dangerStrong },
        ],
      });
      if (choice.index === 2 && this.online && this.task.id === task.id && activeWorkflow(this.task)) {
        await this.store.cancelTask(task.hostId, task.id);
      }
    } catch (e) {
      this.store.showToast((e as Error).message);
    } finally {
      this.busy = false;
    }
  }

  private async restart(): Promise<void> {
    if (!this.online || this.busy) return;
    this.busy = true;
    try {
      await this.store.answerWorkflowSuggestion(this.sessionId, this.cardId, 'reconsider');
    } catch (e) {
      this.store.showToast((e as Error).message);
    } finally {
      this.busy = false;
    }
  }

  build() {
    Column({ space: 8 }) {
      if (activeWorkflow(this.task)) {
        Text(this.progress()).fontSize(14).fontColor(this.task.needsYou || this.task.error ? this.palette.att : this.palette.ink);
        Row({ space: 12 }) {
          Text(returnCopy(this.lang).open).fontColor(this.palette.control).padding(6)
            .onClick((): void => { if (this.onOpenTask) this.onOpenTask(this.task.hostId, this.task.id); });
          Text(this.quick() ? returnCopy(this.lang).quick : returnCopy(this.lang).stopMore)
            .fontColor(this.palette.dangerStrong).enabled(this.online && !this.busy).padding(6)
            .onClick((): void => { void this.stop(); });
        }
      } else {
        TaskDeliveryBlock({
          store: this.store, entry: this.result(), hostId: this.task.hostId,
          palette: this.palette, lang: this.lang, onOpenTask: this.onOpenTask,
          onOpenDocument: this.onOpenDocument,
          onSaveWorkflow: (h: string, t: string): void => { if (this.online) void this.store.saveTaskWorkflow(h, t); },
        });
        Text(this.task.status === 'done' ? returnCopy(this.lang).continueChat : returnCopy(this.lang).restart)
          .fontColor(this.palette.control).enabled(this.online && !this.busy).padding(6)
          .onClick((): void => {
            if (this.task.status === 'done') this.onContinue();
            else void this.restart();
          });
      }
    }.alignItems(HorizontalAlign.Start).width('100%').padding(12).backgroundColor(this.palette.subtle).borderRadius(15);
  }
}
