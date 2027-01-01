// A step of a workflow on its page: who does it and how it stands, what it said in a line and what
// it made. A tap unfolds what it did; one that has not started is a line, and a tap there chooses
// who does it.

import { stepSessionHost } from '@yuyu/kit';
import type { SessionSummary, TaskSummary, TaskViewSummary, ToolKind } from '@yuyu/kit';
import { SYSTEM_REDUCE_MOTION_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { workCount } from '../theme/SessionStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { workflowCopy } from '../theme/WorkflowStrings';
import {
  workflowPastRounds, workflowStepEnd, workflowStepSaid, workflowStepSession, workflowStepWork, workflowTyped,
} from '../yuyu/YuyuWorkflowPage';
import type {
  WorkflowOutput, WorkflowPastRound, WorkflowStepEnd, WorkflowStepRow, WorkflowWork,
} from '../yuyu/YuyuWorkflowPage';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { TurnDots } from './TurnDots';
import { WorkflowTextButton, WorkflowWhoMark } from './WorkflowCardParts';
import { YuyuIcon } from './YuyuIcon';

/** A step at work writes all the time; its session is read again no sooner than this. */
const READ_AGAIN: number = 4000;

function workIcon(kind: ToolKind): string {
  switch (kind) {
    case 'execute': return 'terminal';
    case 'read': return 'doc';
    case 'edit': return 'edit';
    case 'search': return 'search';
    default: return 'globe';
  }
}

/** What a step did, read from its session while this is on the page. */
@Component
export struct WorkflowStepDetails {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop taskId: string = '';
  @Prop stepId: string = '';
  /** Which session it is and when that last moved. */
  @Prop @Watch('follow') stamp: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State private work: WorkflowWork[] = [];
  @State private typed: string[] = [];
  private readingId: string = '';
  private behind: boolean = false;
  private timer: number = -1;
  private left: boolean = false;
  onOpenSession: (sessionId: string) => void = () => {};

  aboutToAppear(): void {
    this.follow();
  }

  aboutToDisappear(): void {
    this.left = true;
    clearTimeout(this.timer);
  }

  private view(): TaskViewSummary | undefined {
    return this.store.taskViewFor(this.hostId, this.taskId);
  }

  private task(): TaskSummary | undefined {
    return this.view()?.summary;
  }

  private sessionId(): string {
    const task = this.task();
    return task === undefined ? '' : workflowStepSession(task, this.view(), this.stepId);
  }

  private pastRounds(): WorkflowPastRound[] {
    const task = this.task();
    return task === undefined ? [] : workflowPastRounds(task, this.view(), this.stepId, this.lang);
  }

  follow(): void {
    if (this.readingId.length > 0) {
      this.behind = true;
      return;
    }
    void this.read();
  }

  private async read(): Promise<void> {
    const id = this.sessionId();
    if (id.length === 0) return;
    clearTimeout(this.timer);
    this.readingId = id;
    const thread = await this.store.readStepThread(this.hostId, id);
    this.readingId = '';
    if (this.left) return;
    const same = id === this.sessionId();
    if (same && thread !== undefined) {
      this.work = workflowStepWork(thread);
      this.typed = workflowTyped(thread);
    }
    if (this.behind || !same) {
      this.behind = false;
      this.timer = setTimeout((): void => this.follow(), same ? READ_AGAIN : 0);
    }
  }

  @Builder
  private Work(work: WorkflowWork) {
    Row({ space: 9 }) {
      YuyuIcon({ icon: workIcon(work.kind), iconSize: 16, tint: this.palette.ink3 });
      Text(workCount(work.kind, work.count, this.lang))
        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink2)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .flexShrink(1);
      if (work.added + work.removed > 0) {
        Row({ space: 8 }) {
          Text('+' + work.added).fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.added);
          Text('−' + work.removed).fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.removed);
        }
        .flexShrink(0);
      }
    }
    .constraintSize({ minHeight: 28 })
    .accessibilityGroup(true);
  }

  @Builder
  private PastRound(round: WorkflowPastRound) {
    Row({ space: 9 }) {
      YuyuIcon({ icon: 'history', iconSize: 16, tint: this.palette.ink3 });
      Text(round.text)
        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink2)
        .fontFeature("'tnum' 1")
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .flexShrink(1);
      if (round.sessionId.length > 0) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
      }
    }
    .constraintSize({ minHeight: 28 })
    .enabled(round.sessionId.length > 0)
    .responseRegion({ x: 0, y: -4, width: '100%', height: 36 })
    .accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .onClick((): void => this.onOpenSession(round.sessionId));
  }

  build() {
    Column() {
      if (this.work.length > 0 || this.pastRounds().length > 0) {
        Column({ space: 2 }) {
          ForEach(this.work, (work: WorkflowWork) => {
            this.Work(work);
          }, (work: WorkflowWork): string => JSON.stringify(work) + this.lang);
          ForEach(this.pastRounds(), (round: WorkflowPastRound) => {
            this.PastRound(round);
          }, (round: WorkflowPastRound): string => JSON.stringify(round));
        }
        .alignItems(HorizontalAlign.Start)
        .margin({ top: 9 });
      }
      ForEach(workflowStepSaid(this.view(), this.stepId, this.typed), (words: string) => {
        Row() {
          Text(words)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .lineHeight(scaledFont(22, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .copyOption(CopyOptions.LocalDevice)
            .padding({ left: 13, right: 13, top: 7, bottom: 7 })
            .borderRadius(16)
            .backgroundColor(this.palette.subtle);
        }
        .width('100%')
        .padding({ left: 40 })
        .justifyContent(FlexAlign.End)
        .margin({ top: 9 });
      }, (words: string, index: number): string => index + words);
      if (this.sessionId().length > 0) {
        WorkflowTextButton({
          label: returnCopy(this.lang).readStep, opens: true, palette: this.palette,
          textSizeIndex: this.store.textSizeIndex, onTap: (): void => this.onOpenSession(this.sessionId()),
        })
          .margin({ top: 4, bottom: -6 });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}

@Component
export struct WorkflowStepCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop taskId: string = '';
  @Prop row: WorkflowStepRow;
  @Prop unfolded: boolean = false;
  @Prop now: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private still: boolean = false;
  @State private pressed: boolean = false;
  onTap: () => void = () => {};
  onOpenOutput: (output: WorkflowOutput) => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};

  private ahead(): boolean {
    return this.row.look === 'ahead';
  }

  private end(): WorkflowStepEnd {
    return workflowStepEnd(this.row, this.now, this.lang);
  }

  private endInk(): string {
    switch (this.end().tone) {
      case 'ink': return this.palette.ink;
      case 'att': return this.palette.att;
      case 'danger': return this.palette.danger;
      default: return this.palette.ink3;
    }
  }

  private hint(): string {
    if (this.row.tap === 'pick') return returnCopy(this.lang).choose;
    if (this.row.tap === '') return '';
    return this.unfolded ? workflowCopy(this.lang).showLess : returnCopy(this.lang).unfold;
  }

  /** The step's session and when it last moved, which is when there is more to read. */
  private stamp(): string {
    const view = this.store.taskViewFor(this.hostId, this.taskId);
    const id = view === undefined ? '' : workflowStepSession(view.summary, view, this.row.id);
    const session: SessionSummary | undefined = id.length > 0 ? this.store.findSession(id) : undefined;
    const sessionHost = id.length > 0 ? stepSessionHost(this.hostId, id) : this.hostId;
    return [id, String(session?.updatedAt ?? view?.summary.updatedAt ?? 0),
      String(this.store.isHostConnected(sessionHost))].join(' ');
  }

  @Builder
  private Title() {
    Row({ space: 8 }) {
      WorkflowWhoMark({
        who: this.row.who, markSize: 17, faded: this.ahead(), palette: this.palette, isDark: this.isDark,
      });
      Text(this.row.name)
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .lineHeight(scaledFont(21, this.store.textSizeIndex))
        .fontWeight(this.ahead() ? FontWeight.Medium : 600)
        .fontColor(this.ahead() ? this.palette.ink3 : this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: '75%' });
      if (this.row.under.length > 0) {
        Text(this.row.under)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .fontFeature("'tnum' 1")
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1);
      }
    }
    .layoutWeight(1)
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private Output(output: WorkflowOutput) {
    Row({ space: 9 }) {
      YuyuIcon({ icon: output.kind === 'document' ? 'doc' : 'code', iconSize: 18, tint: this.palette.ink2 });
      Text(output.title)
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
    }
    .width('100%')
    .constraintSize({ minHeight: 44 })
    .padding({ left: 13, right: 13 })
    .borderRadius(14)
    .backgroundColor(this.pressed ? this.palette.selected : this.palette.subtle)
    .margin({ top: 12 })
    .accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .onTouch((event: TouchEvent): void => {
      if (event.type === TouchType.Down) this.pressed = true;
      else if (event.type === TouchType.Up || event.type === TouchType.Cancel) this.pressed = false;
    })
    .onClick((): void => this.onOpenOutput(output));
  }

  build() {
    Column() {
      Column({ space: 5 }) {
        Row({ space: 8 }) {
          this.Title();
          Row({ space: 7 }) {
            if (this.end().dots) {
              TurnDots({
                phase: 'chase', color: this.palette.fox, dotGridSize: 13,
                reduceMotion: this.store.reduceMotion || this.still,
              });
            }
            Text(this.end().text)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.endInk())
              .fontFeature("'tnum' 1")
              .maxLines(1);
          }
          .flexShrink(0);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
        if (this.row.line.length > 0) {
          Text(this.row.line)
            .fontSize(scaledFont(15.5, this.store.textSizeIndex))
            .lineHeight(scaledFont(23, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .maxLines(this.unfolded ? 40 : 4)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .enabled(this.row.tap !== '')
      .accessibilityGroup(true)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityDescription(this.hint())
      .onClick((): void => this.onTap());
      if (this.unfolded && !this.ahead()) {
        WorkflowStepDetails({
          store: this.store, hostId: this.hostId, taskId: this.taskId, stepId: this.row.id, stamp: this.stamp(),
          palette: this.palette, lang: this.lang,
          onOpenSession: (sessionId: string): void => this.onOpenSession(sessionId),
        })
          .transition(TransitionEffect.OPACITY);
      }
      ForEach(this.row.output === undefined ? [] : [this.row.output!], (output: WorkflowOutput) => {
        this.Output(output);
      }, (output: WorkflowOutput): string => JSON.stringify(output));
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: this.ahead() ? 12 : 13, bottom: this.ahead() ? 12 : 14 })
    .borderRadius(20)
    .backgroundColor(this.palette.card)
    .outline({ width: 0.5, color: this.palette.lineSubtle, radius: 20 })
    .clip(true);
  }
}
