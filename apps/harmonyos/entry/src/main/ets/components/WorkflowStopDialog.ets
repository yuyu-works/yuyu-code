// Asks before a workflow stops, saying what stays. One that came from a conversation goes back to
// it, stopped or not.

import { activeWorkflow, workflowSourceId } from '@yuyu/kit';
import type { TaskSummary, TaskViewSummary } from '@yuyu/kit';
import { SYSTEM_REDUCE_MOTION_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import { fill, returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { workflowDoing } from '../yuyu/YuyuWorkflowWords';
import { Scrim } from './Scrim';
import { TurnDots } from './TurnDots';
import { WorkflowTextButton } from './WorkflowCardParts';

@Component
export struct WorkflowStopDialog {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop taskId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private still: boolean = false;
  /** The conversation, once its computer said it is there though none of the lists here hold it. */
  @State private found: string = '';
  @State private stopping: boolean = false;
  private gone: boolean = false;
  private cancelStopWait?: () => void;
  canStop?: (view?: TaskViewSummary) => boolean;
  onClose: () => void = () => {};
  /** Back to the conversation. Asked from there, closing this is all it takes. */
  onReturn: (sourceId: string) => void = () => {};

  aboutToAppear(): void {
    void this.lookUp();
  }

  aboutToDisappear(): void {
    this.gone = true;
    this.cancelStopWait?.();
  }

  private task(): TaskSummary | undefined {
    return this.store.tasks.find((task: TaskSummary): boolean =>
      task.hostId === this.hostId && task.id === this.taskId) ?? this.view()?.summary;
  }

  private view(): TaskViewSummary | undefined {
    return this.store.taskViewFor(this.hostId, this.taskId);
  }

  private async lookUp(): Promise<void> {
    const task = this.task();
    const id = task === undefined ? undefined : workflowSourceId(task);
    if (id === undefined || this.store.findSession(id) !== undefined) return;
    if (await this.store.resolveWorkflowSource(this.hostId, task!.from!.sessionId)) this.found = id;
  }

  /** The conversation to go back to, while it is known to be there. */
  private source(): string {
    const task = this.task();
    const id = task === undefined ? '' : workflowSourceId(task) ?? '';
    return id === this.found || this.store.findSession(id) !== undefined ? id : '';
  }

  private quiet(): boolean {
    return this.store.reduceMotion || this.still;
  }

  private words(): string {
    const task = this.task();
    const copy = returnCopy(this.lang);
    if (task === undefined) return '';
    const bare = this.view()?.deliverables?.length === 0;
    const text = this.source().length === 0 ? (bare ? copy.stopBare : copy.stopKeeps)
      : bare ? copy.stopBareBack : copy.stopKeepsBack;
    return fill(text, 'step', workflowDoing(task, this.view(), this.lang));
  }

  /** Stays open until the computer has stopped it. Closed or left before that, it goes nowhere. */
  private async stop(): Promise<void> {
    const task = this.task();
    if (this.stopping) return;
    if (task === undefined || !activeWorkflow(task) || this.canStop?.() === false) {
      this.onClose();
      return;
    }
    this.stopping = true;
    let timedOut = false;
    let aborted = false;
    const bounded = this.canStop !== undefined;
    const deadline = Date.now() + 15000;
    const remaining = (): number | undefined => bounded ? Math.max(1, deadline - Date.now()) : undefined;
    let timer: number = -1;
    const run = async (): Promise<void> => {
      const guard = this.canStop;
      const allowed = guard ? await this.store.checkStepHold(task.hostId, task.id,
        (view?: TaskViewSummary): boolean => !timedOut && guard(view), remaining()) : undefined;
      if (this.gone || timedOut) return;
      if (allowed && !allowed()) {
        aborted = true;
        this.onClose();
        return;
      }
      await this.store.cancelTask(task.hostId, task.id, (): boolean => {
        const current = this.task();
        return !this.gone && !timedOut && this.stopping && current !== undefined && current.hostId === task.hostId &&
          current.id === task.id && activeWorkflow(current) && allowed?.() !== false;
      }, remaining());
    };
    try {
      if (!bounded) {
        await run();
      } else {
        await new Promise<void>((resolve, reject): void => {
          let settled = false;
          let cancel: () => void = (): void => {};
          const finish = (err?: Error): void => {
            if (settled) return;
            settled = true;
            if (timer !== -1) {
              clearTimeout(timer);
              timer = -1;
            }
            if (this.cancelStopWait === cancel) this.cancelStopWait = undefined;
            if (err !== undefined) reject(err);
            else resolve();
          };
          cancel = (): void => {
            timedOut = true;
            finish();
          };
          this.cancelStopWait = cancel;
          timer = setTimeout((): void => {
            timedOut = true;
            finish(new Error('Request timed out'));
          }, 15000);
          run().then((): void => finish(), (err: Object): void => finish(err as Error));
        });
      }
    } catch (e) {
      if (timer !== -1) clearTimeout(timer);
      this.stopping = false;
      if (!this.gone) this.store.showToast(rpcFailureWords(e as Error, this.lang), '', undefined, 'alert');
      return;
    }
    if (timer !== -1) clearTimeout(timer);
    if (aborted) return;
    if (!this.gone) this.leave();
  }

  private leave(): void {
    const source = this.source();
    const goBack = this.onReturn;
    // This is gone as soon as it closes.
    this.onClose();
    if (source.length > 0) goBack(source);
  }

  @Builder
  private Choice(label: string, stops: boolean) {
    Row({ space: 7 }) {
      if (stops && this.stopping) {
        TurnDots({
          phase: 'chase', color: this.palette.danger, dotGridSize: 14,
          reduceMotion: this.quiet(),
        });
      }
      Text(label)
        .maxFontSize(scaledFont(15.5, this.store.textSizeIndex))
        .minFontSize(12)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .fontWeight(stops ? 600 : FontWeight.Medium)
        .fontColor(stops ? this.palette.danger : this.palette.ink)
        .flexShrink(1);
    }
    .layoutWeight(1)
    .height(42)
    .justifyContent(FlexAlign.Center)
    .padding({ left: 8, right: 8 })
    .borderRadius(21)
    .backgroundColor(stops ? this.palette.dangerTint : this.palette.subtle)
    .opacity(this.stopping && !stops ? 0.45 : 1)
    .enabled(!this.stopping)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityGroup(true)
    .accessibilityText(label)
    .onClick((): void => {
      if (stops) void this.stop();
      else this.onClose();
    });
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => {
        if (!this.stopping || !this.canStop) this.onClose();
      } });
      Scroll() {
        Column() {
          Text(returnCopy(this.lang).stopTitle)
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .lineHeight(scaledFont(23, this.store.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .width('100%');
          Text(this.words())
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .lineHeight(scaledFont(22, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .lineBreakStrategy(LineBreakStrategy.BALANCED)
            .width('100%')
            .margin({ top: 8 });
          Row({ space: 8 }) {
            this.Choice(returnCopy(this.lang).keepGoing, false);
            this.Choice(returnCopy(this.lang).stop, true);
          }
          .width('100%')
          .margin({ top: 18 });
          if (this.source().length > 0) {
            WorkflowTextButton({
              label: returnCopy(this.lang).justGoBack, usable: !this.stopping, palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
              onTap: (): void => this.leave(),
            })
              .margin({ top: 5 });
          }
        }
        .width('100%')
        .padding({ left: 20, right: 20, top: 22, bottom: this.source().length > 0 ? 10 : 20 });
      }
      .width(316)
      .constraintSize({ maxWidth: '88%', maxHeight: '86%' })
      .borderRadius(28)
      .backgroundColor(this.palette.card)
      .scrollBar(BarState.Off)
      .onClick((): void => {});
    }
    .width('100%')
    .height('100%')
    .transition(TransitionEffect.OPACITY.animation({ duration: this.quiet() ? 0 : 160, curve: Curve.EaseOut }));
  }
}
