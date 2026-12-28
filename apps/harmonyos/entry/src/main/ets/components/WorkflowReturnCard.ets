import { evaluateAnswerOutcome } from '../state/RequestAnswerFeedback';
// The card a conversation keeps of the workflow it handed work to: at work, stopped with what it
// made, or back with its result. It starts no turn, and the conversation goes on beside it.

import { canStopWorkflowImmediately } from '@yuyu/kit';
import type { TaskDeliverable, TaskDeliveryEntry, TaskSummary, TaskViewSummary, ThreadEntry } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { workflowCopy } from '../theme/WorkflowStrings';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { fill, returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { endedLine, endText, leftNothing, workflowRun } from '../yuyu/YuyuWorkflowRun';
import type { WorkflowRun } from '../yuyu/YuyuWorkflowRun';
import { workflowTook } from '../yuyu/YuyuWorkflowWords';
import { TaskDeliverablesList } from './TaskDeliverables';
import { WorkflowButton, WorkflowCardHead, WorkflowTextButton } from './WorkflowCardParts';
import type { WorkflowLabel } from './WorkflowCardParts';

@Component
export struct WorkflowReturnCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop @Watch('read') taskId: string = '';
  @Prop sessionId: string = '';
  /** The suggestion it started from, to go back to; empty when there is none here. */
  @Prop cardId: string = '';
  /** Says when what the lists hold of it changed. */
  @Prop @Watch('read') stamp: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State private busy: boolean = false;
  @State private now: number = Date.now();
  private clock: number = -1;
  onOpenTask?: (hostId: string, taskId: string) => void;
  onOpenDocument?: (hostId: string, artifactId: string, version: number, title: string) => void;
  onOpenLink?: (url: string) => void;
  onAskStop: (taskId: string) => void = () => {};
  onContinue: () => void = () => {};

  aboutToAppear(): void {
    this.read();
    this.clock = setInterval((): void => { this.now = Date.now(); }, 30_000);
  }

  aboutToDisappear(): void {
    clearInterval(this.clock);
  }

  read(): void {
    const task = this.task();
    if (task !== undefined && this.online() && this.delivery() === undefined) {
      void this.store.loadTaskView(this.hostId, this.taskId, task.updatedAt);
    }
  }

  private task(): TaskSummary | undefined {
    return this.store.tasks.find((task: TaskSummary): boolean => task.hostId === this.hostId && task.id === this.taskId);
  }

  private view(): TaskViewSummary | undefined {
    return this.store.taskViewFor(this.hostId, this.taskId);
  }

  private delivery(): TaskDeliveryEntry | undefined {
    const entries: ThreadEntry[] = this.store.activeThread.entries;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i].taskDelivery;
      if (entry?.taskId === this.taskId) return entry;
    }
    return undefined;
  }

  private run(): WorkflowRun | undefined {
    return workflowRun(this.task(), this.view(), this.delivery(), this.away(), this.lang);
  }

  private online(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private away(): boolean {
    return this.store.isHostCutOff(this.hostId);
  }

  private archived(): boolean {
    return this.store.activeSummary?.archivedAt !== undefined;
  }

  private blocked(): boolean {
    return !this.online() || this.archived() || this.busy;
  }

  /** Nothing was made yet, so it stops without a question. */
  private quick(): boolean {
    const task = this.task();
    const view = this.view();
    return task !== undefined && view !== undefined && this.online() && view.summary.updatedAt === task.updatedAt &&
      canStopWorkflowImmediately(task, view.deliverables?.length, view.needs);
  }

  private async act(work: () => Promise<void>): Promise<void> {
    if (this.blocked()) return;
    this.busy = true;
    try {
      await work();
    } catch (e) {
      this.store.showToast(rpcFailureWords(e as Error, this.lang), '', undefined, 'alert');
    } finally {
      this.busy = false;
    }
  }

  private stop(): void {
    if (!this.quick()) {
      if (!this.blocked()) this.onAskStop(this.taskId);
      return;
    }
    void this.act(async (): Promise<void> => {
      if (!await this.store.stopEmptyWorkflow(this.hostId, this.taskId)) this.onAskStop(this.taskId);
    });
  }

  private restart(): void {
    void this.act(async (): Promise<void> => {
      const outcome = await this.store.answerWorkflowSuggestion(this.sessionId, this.cardId, 'reconsider');
      const decision = evaluateAnswerOutcome(outcome, this.lang);
      if (!decision.leaveRequest) throw new Error(decision.message);
    });
  }

  private open(): void {
    if (this.onOpenTask !== undefined) this.onOpenTask(this.hostId, this.taskId);
  }

  private openResult(): void {
    const document = (this.run()?.outputs ?? []).find((item: TaskDeliverable): boolean =>
      item.kind === 'document' && item.artifactId !== undefined);
    if (document === undefined || this.onOpenDocument === undefined) this.open();
    else this.onOpenDocument(this.hostId, document.artifactId!, document.version ?? 1, document.title ?? '');
  }

  private save(): void {
    void this.act(async (): Promise<void> => {
      await this.store.saveTaskWorkflow(this.hostId, this.taskId);
      this.store.showToast(workflowCopy(this.lang).workflowSaved);
    });
  }

  /** The run by itself in a list, so that the card is drawn anew when anything it says changes. */
  private runs(): WorkflowRun[] {
    const run = this.run();
    return run === undefined ? [] : [run];
  }

  private label(run: WorkflowRun): WorkflowLabel {
    const copy = returnCopy(this.lang);
    const place = `${run.at}/${run.total}`;
    if (this.away()) {
      return { lead: '', place: fill(copy.wasAt, 'at', String(run.at), 'total', String(run.total)), tone: 'plain', dots: false };
    }
    if (run.need === 'wait') return { lead: copy.needsYou, place, tone: 'att', dots: false };
    if (run.need === 'stuck') return { lead: copy.stuck, place, tone: 'danger', dots: false };
    return { lead: run.step, place, tone: 'plain', dots: true };
  }

  @Builder
  private Words(text: string, top: number) {
    Text(text)
      .fontSize(scaledFont(15.5, this.store.textSizeIndex)).lineHeight(scaledFont(23, this.store.textSizeIndex))
      .fontColor(this.palette.ink).maxLines(6).textOverflow({ overflow: TextOverflow.Ellipsis })
      .width('100%').margin({ top });
  }

  @Builder
  private Outputs(run: WorkflowRun) {
    if (run.outputs !== undefined && run.outputs.length > 0) {
      TaskDeliverablesList({
        store: this.store, hostId: this.hostId, taskId: this.taskId, deliverables: run.outputs, branch: run.branch,
        palette: this.palette, lang: this.lang,
        onOpenDocument: (artifactId: string, version: number, title: string): void => {
          if (this.onOpenDocument !== undefined) this.onOpenDocument(this.hostId, artifactId, version, title);
        },
        onOpenLink: this.onOpenLink,
      })
        .margin({ top: 12 });
    }
  }

  @Builder
  private Running(run: WorkflowRun) {
    WorkflowCardHead({
      states: run.states, title: returnCopy(this.lang).handed, detail: run.title, label: this.label(run),
      palette: this.palette, textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
    });
    if (!this.away()) {
      Row({ space: 12 }) {
        if (!this.archived()) {
          WorkflowTextButton({
            label: this.quick() ? returnCopy(this.lang).stopQuick : returnCopy(this.lang).stopAsk, quiet: true,
            usable: !this.blocked(), palette: this.palette, textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.stop(),
          });
        }
        Blank();
        WorkflowTextButton({
          label: returnCopy(this.lang).open, opens: true, palette: this.palette, textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.open(),
        });
      }
      .width('100%')
      .margin({ top: 10, bottom: -8 });
    }
  }

  @Builder
  private Ended(run: WorkflowRun) {
    WorkflowCardHead({
      states: run.states, ended: true,
      title: run.standing === 'dropped' ? returnCopy(this.lang).ended : returnCopy(this.lang).stopped,
      detail: endedLine(run, this.now, this.lang), lines: 2, palette: this.palette,
      textSizeIndex: this.store.textSizeIndex,
    });
    if (leftNothing(run)) {
      if (this.cardId.length > 0) {
        WorkflowTextButton({
          label: returnCopy(this.lang).again, usable: !this.blocked(), palette: this.palette,
          textSizeIndex: this.store.textSizeIndex, onTap: (): void => this.restart(),
        })
          .margin({ top: 10, bottom: -8 });
      }
    } else {
      this.Words(endText(run, this.lang), 11);
      this.Outputs(run);
      Row({ space: 10 }) {
        WorkflowButton({
          label: returnCopy(this.lang).openRecord, palette: this.palette, textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.open(),
        }).layoutWeight(1);
        if (this.cardId.length > 0) {
          WorkflowButton({
            label: returnCopy(this.lang).again, usable: !this.blocked(), palette: this.palette,
            textSizeIndex: this.store.textSizeIndex, onTap: (): void => this.restart(),
          }).layoutWeight(1);
        }
      }
      .width('100%')
      .margin({ top: 14 });
    }
  }

  @Builder
  private Returned(run: WorkflowRun) {
    WorkflowCardHead({
      states: run.states, title: returnCopy(this.lang).back,
      detail: run.took === undefined ? '' : fill(returnCopy(this.lang).took, 'time', workflowTook(run.took, this.lang)),
      palette: this.palette, textSizeIndex: this.store.textSizeIndex,
    });
    Text(run.title)
      .fontSize(scaledFont(16, this.store.textSizeIndex)).lineHeight(scaledFont(22, this.store.textSizeIndex))
      .fontWeight(600).fontColor(this.palette.ink).width('100%').margin({ top: 12 });
    this.Words(endText(run, this.lang), 3);
    this.Outputs(run);
    Row({ space: 10 }) {
      WorkflowButton({
        label: returnCopy(this.lang).keepChatting, usable: !this.archived() && this.online(), palette: this.palette,
        textSizeIndex: this.store.textSizeIndex, onTap: (): void => this.onContinue(),
      }).layoutWeight(1);
      WorkflowButton({
        label: returnCopy(this.lang).viewResult, primary: true, palette: this.palette,
        textSizeIndex: this.store.textSizeIndex, onTap: (): void => this.openResult(),
      }).layoutWeight(1);
    }
    .width('100%')
    .margin({ top: 14 });
    if (run.held) {
      Text(returnCopy(this.lang).held)
        .fontSize(scaledFont(13, this.store.textSizeIndex)).lineHeight(scaledFont(18, this.store.textSizeIndex))
        .fontColor(this.palette.ink3).textAlign(TextAlign.Center).width('100%').margin({ top: 11 });
    }
    if (this.delivery()?.written !== undefined) {
      Row({ space: 10 }) {
        Text(workflowCopy(this.lang).writtenByAgent.replace('{agent}',
          this.store.agentNameForHost(this.hostId, this.delivery()!.written!.agentId)))
          .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink3)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
        WorkflowTextButton({
          label: workflowCopy(this.lang).deliverySaveWorkflow, usable: !this.blocked(), palette: this.palette,
          textSizeIndex: this.store.textSizeIndex, onTap: (): void => this.save(),
        });
      }
      .width('100%')
      .margin({ top: 12, bottom: -8 })
      .padding({ top: 4 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
  }

  build() {
    Column() {
      if (this.run() === undefined) {
        WorkflowCardHead({
          icon: 'flowchart', title: returnCopy(this.lang).workflow, palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
        });
        WorkflowTextButton({
          label: returnCopy(this.lang).open, opens: true, palette: this.palette, textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.open(),
        })
          .margin({ top: 10, bottom: -8 });
      }
      ForEach(this.runs(), (run: WorkflowRun) => {
        Column() {
          if (run.standing === 'running') {
            this.Running(run);
          } else if (run.standing !== 'done') {
            this.Ended(run);
          } else if (this.archived() && !run.delivered) {
            // Its result waits for the conversation to be taken out of the archive.
            WorkflowCardHead({
              states: run.states, title: returnCopy(this.lang).finished, detail: returnCopy(this.lang).restoreToGet,
              lines: 2, palette: this.palette, textSizeIndex: this.store.textSizeIndex,
            });
          } else {
            this.Returned(run);
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }, (run: WorkflowRun): string => JSON.stringify(run));
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 14, right: 14, top: 13, bottom: 14 })
    .borderRadius(18)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line });
  }
}
