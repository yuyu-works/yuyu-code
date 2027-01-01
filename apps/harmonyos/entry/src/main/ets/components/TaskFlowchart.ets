// A workflow's steps as a chart on a dotted card, from the conversation that started it down to
// where its result goes: who does each and how it stands, with the arrows between them, those back
// dashed at the side with how often they may be taken. It is as high as it needs, since the page
// scrolls; one wider than the page moves sideways, and a pinch sizes it. A step opens its session,
// and one that has not started the choice of who does it.

import {
  actionableTaskNeeds, computeTaskFlowLayout, computeTaskStepFacts, modelNameOnly, isNoteOnlyReview, latestWorkflowRound, TASK_FLOW_BACK_LABEL_WIDTH, TASK_FLOW_END_SIZE,
  taskFlowEdgeLabelRect, taskFlowPageMetrics, workflowOutcomeName,
} from '@yuyu/kit';
import type {
  ModelWords, RoundView, TaskEnd, TaskFlowEdge, TaskFlowEndBox, TaskFlowLayoutResult, TaskFlowNodeBox, TaskFlowOut, TaskFlowPoint,
  TaskNeedSummary, TaskViewSummary, WorkflowStep,
} from '@yuyu/kit';
import { SYSTEM_REDUCE_MOTION_KEY } from '../entryability/EntryAbility';
import type { ThemePalette } from '../theme/Palette';
import { withAlpha } from '../theme/PullColors';
import type { AppLanguage } from '../theme/Strings';
import { edgeName, workflowBackWords, workflowStepEnd } from '../yuyu/YuyuWorkflowPage';
import type { WorkflowBackWords, WorkflowStepEnd, WorkflowStepRow } from '../yuyu/YuyuWorkflowPage';
import { returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { workflowSourceIcon, workflowSourceName } from '../yuyu/YuyuWorkflowSource';
import type { WorkflowSource } from '../yuyu/YuyuWorkflowSource';
import { DottedGround } from './DottedGround';
import { TurnDots } from './TurnDots';
import type { AppStore } from '../state/AppStore';
import { ModelNameLine } from './ComposerParts';
import { WorkflowWhoMark } from './WorkflowCardParts';
import { YuyuIcon } from './YuyuIcon';

const NODE_HEIGHT: number = 96;
const CORNER: number = 10;
/** The middle of the pill the chart starts at, and its lower edge. */
const START_Y: number = 38;
const START_FOOT: number = 56;
const PILL_WIDE: number = 262;

@Component
struct FlowNode {
  @Prop row: WorkflowStepRow;
  @Prop model: ModelWords;
  @Prop place: number = 1;
  @Prop now: number = 0;
  @Prop hint: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  onTap: () => void = () => {};

  private ahead(): boolean {
    return this.row.look === 'ahead';
  }

  private current(): boolean {
    return !this.ahead() && this.row.look !== 'done';
  }

  private end(): WorkflowStepEnd {
    return workflowStepEnd(this.row, this.now, this.lang);
  }

  private words(): string {
    return this.ahead() ? returnCopy(this.lang).unstarted : this.end().text;
  }

  private tagInk(): string {
    switch (this.end().tone) {
      case 'ok': return this.palette.success;
      case 'att': return this.palette.att;
      case 'danger': return this.palette.danger;
      default: return this.palette.ink2;
    }
  }

  private tagGround(): string {
    switch (this.end().tone) {
      case 'ok': return this.palette.successTint;
      case 'att': return this.palette.attTint;
      case 'danger': return this.palette.dangerTint;
      default: return this.palette.subtle;
    }
  }

  build() {
    Row({ space: 11 }) {
      Stack({ alignContent: Alignment.Center }) {
        WorkflowWhoMark({
          who: this.row.who, markSize: 15, faded: this.ahead(), palette: this.palette, isDark: this.isDark,
        });
      }
      .width(28)
      .height(28)
      .borderRadius(8)
      .backgroundColor(this.palette.subtle);
      Column() {
        Text(String(this.place).padStart(2, '0') + ' ' + this.row.name)
          .fontSize(15)
          .maxFontScale(1)
          .lineHeight(24)
          .fontWeight(this.ahead() ? FontWeight.Medium : 600)
          .fontColor(this.ahead() ? this.palette.ink3 : this.palette.ink)
          .fontFeature("'tnum' 1")
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.model.name.length > 0) {
          ModelNameLine({
            words: this.model, agentName: this.row.under, textSize: 13,
            nameColor: this.palette.ink3, originColor: this.palette.ink3, dotted: true,
          });
        } else {
          Text(this.row.under)
            .fontSize(13)
            .maxFontScale(1)
            .lineHeight(18)
            .fontColor(this.palette.ink3)
            .fontFeature("'tnum' 1")
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        Row({ space: 4 }) {
          if (this.row.look === 'done') {
            YuyuIcon({ icon: 'check', iconSize: 13, lineWidth: 2.2, tint: this.tagInk() });
          }
          if (this.end().dots) {
            TurnDots({ phase: 'chase', color: this.palette.fox, dotGridSize: 12, reduceMotion: this.reduceMotion });
          }
          if (this.words().length > 0) {
            Text(this.words())
              .fontSize(12)
              .maxFontScale(1)
              .fontWeight(this.ahead() ? FontWeight.Normal : 600)
              .fontColor(this.tagInk())
              .fontFeature("'tnum' 1")
              .maxLines(1);
          }
        }
        .height(22)
        .padding({ left: 8, right: 8 })
        .borderRadius(7)
        .backgroundColor(this.tagGround())
        .margin({ top: 5 });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .height('100%')
    .alignItems(VerticalAlign.Top)
    // The border lies inside, so the words stay where they are as it grows.
    .padding(this.current() ? 10 : 11.5)
    .backgroundColor(this.palette.card)
    .border({ width: this.current() ? 2 : 0.5, color: this.current() ? this.palette.control : this.palette.line })
    .borderRadius(15)
    .enabled(this.hint.length > 0)
    .accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityDescription(this.hint)
    .onClick((): void => this.onTap());
  }
}

/** An end of the chart: the conversation with what it does there, or how the workflow ends. */
@Component
struct FlowPill {
  @Prop icon: string = '';
  @Prop who: string = '';
  @Prop name: string = '';
  @Prop does: string = '';
  @Prop widest: number = PILL_WIDE;
  @Prop opens: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  onTap: () => void = () => {};

  build() {
    Row({ space: 7 }) {
      if (this.icon.length > 0) {
        YuyuIcon({ icon: this.icon, iconSize: 16, tint: this.palette.ink2 });
      } else if (this.who.length > 0) {
        WorkflowWhoMark({ who: this.who, markSize: 16, palette: this.palette, isDark: this.isDark });
      }
      Text(this.name)
        .fontSize(15)
        .maxFontScale(1)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .flexShrink(1);
      if (this.does.length > 0) {
        Text(this.does)
          .fontSize(13.5)
          .maxFontScale(1)
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .flexShrink(0);
      }
    }
    .height(36)
    .constraintSize({ maxWidth: this.widest })
    .padding({ left: 13, right: 15 })
    .borderRadius(18)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .enabled(this.opens)
    .accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .onClick((): void => this.onTap());
  }
}

/** Where a workflow ends that returns to no conversation: a ring with its word under it, filled once it got there. */
@Component
struct FlowEnd {
  @Prop end: string = 'done';
  @Prop reached: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';

  private done(): boolean {
    return this.end === 'done';
  }

  build() {
    Column({ space: 4 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({
          icon: this.done() ? 'check' : 'minus', iconSize: 14, tint: this.reached ? '#FFFFFF' : this.palette.ink3,
        });
      }
      .width(TASK_FLOW_END_SIZE)
      .height(TASK_FLOW_END_SIZE)
      .borderRadius(TASK_FLOW_END_SIZE / 2)
      .backgroundColor(!this.reached ? this.palette.card : this.done() ? this.palette.ok : this.palette.ink3)
      .border({ width: this.reached ? 0 : 0.5, color: this.palette.line });
      Text(this.done() ? returnCopy(this.lang).finishedAll : returnCopy(this.lang).cutShort)
        .fontSize(12)
        .maxFontScale(1)
        .lineHeight(16)
        .fontColor(this.palette.ink3)
        .maxLines(1);
    }
    .width(80)
    .alignItems(HorizontalAlign.Center)
    .accessibilityGroup(true);
  }
}

@Component
export struct TaskFlowchart {
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Link @Watch('draw') taskView: TaskViewSummary | undefined;
  // A detail reply can arrive before the parent's first store notification.
  readView?: () => TaskViewSummary | undefined;
  private snapshot(): TaskViewSummary {
    return (this.taskView ?? this.readView?.())!;
  }
  @Prop rows: WorkflowStepRow[] = [];
  @Prop source: WorkflowSource;
  @Prop now: number = 0;
  @Prop @Watch('draw') palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop reduceMotion: boolean = false;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private still: boolean = false;
  /** By its id on its own computer or in full. */
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenSource: () => void = () => {};
  onPickStep: (step: WorkflowStep) => void = () => {};
  /** Shows what waits for the person on a step, in the dock. */
  onOpenNeed: (need: TaskNeedSummary) => void = () => {};
  @State private wide: number = 0;
  @State private zoom: number = 1;
  private pinchFrom: number = 1;
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;
  private laidOut: TaskFlowLayoutResult | undefined = undefined;
  private laidFor: TaskViewSummary | undefined = undefined;
  private laidEnds: boolean = false;

  /** It starts at a conversation and leads back to it. */
  private ends(): boolean {
    return this.source.kind !== 'none';
  }

  private lost(): boolean {
    return this.source.kind === 'deleted' || this.source.kind === 'missing';
  }

  private layout(): TaskFlowLayoutResult {
    const snapshot = this.snapshot();
    const ends = this.ends();
    if (this.laidOut !== undefined && this.laidFor === snapshot && this.laidEnds === ends) return this.laidOut;
    const workflow = snapshot.fullWorkflow;
    this.laidOut = workflow === undefined || workflow.steps.length === 0
      ? { width: 280, height: 180, nodes: [], ends: [], edges: [], outs: [] }
      : computeTaskFlowLayout(workflow, (): number => NODE_HEIGHT, taskFlowPageMetrics(ends));
    this.laidFor = snapshot;
    this.laidEnds = ends;
    return this.laidOut;
  }

  private ratio(): number {
    const fit = this.wide > 0 ? Math.min(1, Math.max(0.8, this.wide / this.layout().width)) : 1;
    return fit * this.zoom;
  }

  /** The steps stand in the middle, as far as the arrows beside them leave room. */
  private shift(): number {
    const nodes = this.layout().nodes;
    if (nodes.length === 0) return 0;
    const middle = (nodes[0].x + nodes[0].width / 2) * this.ratio();
    return Math.max(0, Math.min(this.wide - this.layout().width * this.ratio(), this.wide / 2 - middle));
  }

  // MARK: Arrows

  private line(points: TaskFlowPoint[]): void {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      const at = points[i];
      if (i === points.length - 1) {
        ctx.lineTo(at.x, at.y);
        continue;
      }
      const before = points[i - 1];
      const next = points[i + 1];
      const into = Math.hypot(at.x - before.x, at.y - before.y);
      const out = Math.hypot(next.x - at.x, next.y - at.y);
      if (into < 0.5 || out < 0.5) continue;
      const round = Math.min(CORNER, into / 2, out / 2);
      ctx.lineTo(at.x - (at.x - before.x) / into * round, at.y - (at.y - before.y) / into * round);
      ctx.quadraticCurveTo(at.x, at.y, at.x + (next.x - at.x) / out * round, at.y + (next.y - at.y) / out * round);
    }
    ctx.stroke();
  }

  private arrow(points: TaskFlowPoint[], back: boolean): void {
    if (points.length < 2) return;
    const last = points[points.length - 1];
    const before = points[points.length - 2];
    const angle = Math.atan2(last.y - before.y, last.x - before.x);
    // The head stops just short of the card it points at.
    const tip: TaskFlowPoint = { x: last.x - Math.cos(angle), y: last.y - Math.sin(angle) };
    this.ctx.setLineDash(back ? [4, 5] : []);
    this.line(points.slice(0, -1).concat([tip]));
    this.ctx.setLineDash([]);
    const side = Math.atan2(4.5, 5.5);
    const reach = Math.hypot(4.5, 5.5);
    this.line([
      { x: tip.x - Math.cos(angle - side) * reach, y: tip.y - Math.sin(angle - side) * reach },
      tip,
      { x: tip.x - Math.cos(angle + side) * reach, y: tip.y - Math.sin(angle + side) * reach },
    ]);
  }

  draw(): void {
    if (!this.ready) return;
    const layout = this.layout();
    this.ctx.clearRect(0, 0, layout.width, layout.height);
    this.ctx.strokeStyle = withAlpha(this.palette.faint, 0.62);
    this.ctx.lineWidth = 1.4;
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    if (this.ends() && layout.nodes.length > 0) {
      const middle = layout.nodes[0].x + layout.nodes[0].width / 2;
      this.arrow([{ x: middle, y: START_FOOT }, { x: middle, y: layout.nodes[0].y }], false);
    }
    for (let i = 0; i < layout.edges.length; i++) this.arrow(layout.edges[i].points, layout.edges[i].back);
    for (let i = 0; i < layout.outs.length; i++) {
      const out = layout.outs[i];
      this.ctx.setLineDash([4, 5]);
      this.line([out.start, { x: out.center.x - TASK_FLOW_END_SIZE / 2, y: out.center.y }]);
      this.ctx.setLineDash([]);
    }
  }

  // MARK: Words

  private back(edge: TaskFlowEdge): WorkflowBackWords {
    return workflowBackWords(this.snapshot(), edge, this.lang);
  }

  private backInk(edge: TaskFlowEdge): string {
    return this.back(edge).usedUp ? this.palette.warning : this.palette.ink2;
  }

  /** Forward arrows say their outcome where a step has more than one way on. */
  private named(): TaskFlowEdge[] {
    const edges = this.layout().edges;
    return edges.filter((edge: TaskFlowEdge): boolean => edge.back ||
      edges.filter((one: TaskFlowEdge): boolean => !one.back && one.from === edge.from).length > 1);
  }

  private outName(out: TaskFlowOut): string {
    return out.outcomes.map((outcome: string): string =>
      workflowOutcomeName(this.snapshot(), out.from, outcome, this.lang)).join(' / ');
  }

  private reached(end: TaskEnd, from: string): boolean {
    const snapshot = this.snapshot();
    if (snapshot.summary.end !== end) return false;
    if (from.length === 0) return true;
    const ended = (snapshot.fullRounds ?? []).filter((round: RoundView): boolean => round.endedAt !== undefined);
    return ended.length > 0 && ended[ended.length - 1].stepId === from;
  }

  // MARK: Steps

  private rowOf(stepId: string): WorkflowStepRow | undefined {
    return this.rows.find((row: WorkflowStepRow): boolean => row.id === stepId);
  }

  private placeOf(stepId: string): number {
    return this.rows.findIndex((row: WorkflowStepRow): boolean => row.id === stepId) + 1;
  }

  /** A review with only a note, or a step the person does: there is nothing else to open for these. */
  private needToAnswer(stepId: string): TaskNeedSummary | undefined {
    const snapshot = this.snapshot();
    const rounds = snapshot.fullRounds ?? [];
    return actionableTaskNeeds(snapshot).find((need: TaskNeedSummary): boolean => need.stepId === stepId &&
      (need.kind === 'person' || (need.kind === 'review' &&
        isNoteOnlyReview(rounds.find((round: RoundView): boolean => round.id === need.roundId)))));
  }

  /** The words for a step's own model, which a narrow box leaves out. */
  private stepModelWords(stepId: string, narrow: boolean): ModelWords {
    const pick = computeTaskStepFacts(this.snapshot(), stepId)?.pick;
    if (narrow || pick === undefined || pick.model === null || pick.model.length === 0) {
      return modelNameOnly('');
    }
    const words = this.store.modelWordsFor(this.hostId, pick.agentId, pick.model);
    const name = this.store.formatModelChoiceLabel(this.hostId, pick.agentId, pick.model, false);
    if (words.source.length === 0 && words.upstream.length === 0 && name !== null) return modelNameOnly(name);
    return words;
  }

  /** What a tap on a step does; nothing while its computer is away. */
  private tapOf(stepId: string): 'need' | 'session' | 'pick' | '' {
    const row = this.rowOf(stepId);
    if (row?.look === 'unseen') return '';
    if (this.needToAnswer(stepId) !== undefined) return 'need';
    if (latestWorkflowRound(this.snapshot(), stepId)?.sessionId) return 'session';
    return row?.tap === 'pick' ? 'pick' : '';
  }

  private hintOf(stepId: string): string {
    switch (this.tapOf(stepId)) {
      case 'need': return returnCopy(this.lang).needsYou;
      case 'session': return returnCopy(this.lang).readStep;
      case 'pick': return returnCopy(this.lang).choose;
      default: return '';
    }
  }

  private openStep(stepId: string): void {
    const step = this.snapshot().fullWorkflow?.steps.find((one: WorkflowStep): boolean => one.id === stepId);
    switch (this.tapOf(stepId)) {
      case 'need': this.onOpenNeed(this.needToAnswer(stepId)!); break;
      case 'session': this.onOpenSession(latestWorkflowRound(this.snapshot(), stepId)!.sessionId!); break;
      case 'pick': if (step !== undefined) this.onPickStep(step); break;
      default: break;
    }
  }

  // MARK: Views

  @Builder
  private BackLabel(edge: TaskFlowEdge) {
    if (edge.laneLabel !== undefined) {
      Column() {
        if (this.back(edge).name.length > 0) {
          Text(this.back(edge).name)
            .fontSize(12).maxFontScale(1).lineHeight(17).fontColor(this.backInk(edge)).textAlign(TextAlign.Center)
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        if (this.back(edge).times.length > 0) {
          Text(this.back(edge).times)
            .fontSize(12).maxFontScale(1).lineHeight(17).fontColor(this.backInk(edge)).textAlign(TextAlign.Center)
            .fontFeature("'tnum' 1").maxLines(2);
        }
      }
      .width(edge.laneLabel)
      .padding({ top: 3, bottom: 3 })
      .borderRadius(7)
      .backgroundColor(this.back(edge).usedUp ? this.palette.warningTint : this.palette.card)
      .position({ x: edge.label.x, y: edge.label.y })
      .markAnchor({ x: '50%', y: '50%' });
    } else {
      Row() {
        Text(edge.labelCompact === true || this.back(edge).times.length === 0 ? this.back(edge).short
          : [this.back(edge).name, this.back(edge).times].filter((part: string): boolean => part.length > 0).join('\n'))
          .fontSize(12)
          .maxFontScale(1)
          .lineHeight(17)
          .fontColor(this.backInk(edge))
          .fontFeature("'tnum' 1")
          .textAlign(edge.rightLane ? TextAlign.Start : TextAlign.End)
          .maxLines(edge.labelCompact === true ? 1 : 2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .width(TASK_FLOW_BACK_LABEL_WIDTH)
      .height(taskFlowEdgeLabelRect(edge).height)
      .justifyContent(edge.rightLane ? FlexAlign.Start : FlexAlign.End)
      .position({ x: taskFlowEdgeLabelRect(edge).x, y: Math.max(4, taskFlowEdgeLabelRect(edge).y) });
    }
  }

  @Builder
  private WayLabel(edge: TaskFlowEdge) {
    Text(edgeName(this.snapshot(), edge, this.lang))
      .fontSize(11)
      .maxFontScale(1)
      .fontWeight(FontWeight.Medium)
      .fontColor(this.palette.ink2)
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .height(19)
      .constraintSize({ maxWidth: TASK_FLOW_BACK_LABEL_WIDTH })
      .padding({ left: 7, right: 7 })
      .borderRadius(9.5)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .position({ x: edge.label.x, y: edge.label.y })
      .markAnchor({ x: '50%', y: '50%' });
  }

  @Builder
  private EarlyEnd(out: TaskFlowOut) {
    Text(this.outName(out))
      .fontSize(12)
      .maxFontScale(1)
      .lineHeight(16)
      .fontColor(this.palette.ink2)
      .maxLines(2)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .width(80)
      .height(34)
      .align(Alignment.BottomStart)
      .position({ x: out.start.x + 7, y: out.start.y - 38 });
    Column() {
      FlowEnd({ end: out.end, reached: this.reached(out.end, out.from), palette: this.palette, lang: this.lang });
    }
    .position({ x: out.center.x - 40, y: out.center.y - TASK_FLOW_END_SIZE / 2 });
  }

  @Builder
  private End(end: TaskFlowEndBox) {
    Row() {
      if (!this.ends()) {
        FlowEnd({ end: end.end, reached: this.reached(end.end, ''), palette: this.palette, lang: this.lang });
      } else if (end.end !== 'done') {
        FlowPill({ icon: 'minus', name: returnCopy(this.lang).cutShort, palette: this.palette, isDark: this.isDark });
      } else if (this.lost()) {
        FlowPill({ icon: 'check', name: returnCopy(this.lang).finishedAll, palette: this.palette, isDark: this.isDark });
      } else {
        FlowPill({
          icon: workflowSourceIcon(this.source.kind), who: this.source.session?.agentId ?? '',
          name: workflowSourceName(this.source, this.lang),
          does: this.snapshot().summary.status === 'done' && this.source.kind === 'here'
            ? returnCopy(this.lang).got : returnCopy(this.lang).takes,
          widest: this.layout().ends.length > 1 ? 232 : PILL_WIDE, opens: this.source.session !== undefined,
          palette: this.palette, isDark: this.isDark, onTap: (): void => this.onOpenSource(),
        });
      }
    }
    .width(PILL_WIDE)
    .justifyContent(FlexAlign.Center)
    .position({ x: end.x - PILL_WIDE / 2, y: end.y - (this.ends() ? 18 : TASK_FLOW_END_SIZE / 2) });
  }

  @Builder
  private Start(node: TaskFlowNodeBox) {
    Row() {
      FlowPill({
        icon: workflowSourceIcon(this.source.kind), who: this.source.session?.agentId ?? '',
        name: this.source.kind === 'missing' ? returnCopy(this.lang).noSource : workflowSourceName(this.source, this.lang),
        does: this.source.kind === 'missing' ? '' : returnCopy(this.lang).starts,
        opens: this.source.session !== undefined, palette: this.palette, isDark: this.isDark,
        onTap: (): void => this.onOpenSource(),
      });
    }
    .width(PILL_WIDE)
    .justifyContent(FlexAlign.Center)
    .position({ x: node.x + node.width / 2 - PILL_WIDE / 2, y: START_Y - 18 });
  }

  private pillKey(): string {
    return JSON.stringify(this.source) + this.snapshot().summary.status + this.lang + this.isDark;
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      DottedGround({ gap: 18, dot: 0.8, palette: this.palette, isDark: this.isDark });
      Scroll() {
        Stack({ alignContent: Alignment.TopStart }) {
          Stack({ alignContent: Alignment.TopStart }) {
            Canvas(this.ctx)
              .width(this.layout().width)
              .height(this.layout().height)
              .accessibilityLevel('no')
              .onReady((): void => {
                this.ready = true;
                this.draw();
              });
            ForEach(this.named(), (edge: TaskFlowEdge) => {
              if (edge.back) {
                this.BackLabel(edge);
              } else {
                this.WayLabel(edge);
              }
            }, (edge: TaskFlowEdge): string => JSON.stringify(edge) + this.lang + this.isDark +
              (edge.back ? JSON.stringify(this.back(edge)) : ''));
            ForEach(this.layout().outs, (out: TaskFlowOut) => {
              this.EarlyEnd(out);
            }, (out: TaskFlowOut): string => JSON.stringify(out) + this.lang + this.isDark +
              this.reached(out.end, out.from));
            ForEach(this.layout().nodes, (node: TaskFlowNodeBox) => {
              Column() {
                if (this.rowOf(node.id) !== undefined) {
                  FlowNode({
                    model: this.stepModelWords(node.id, node.width <= 190),
                    row: this.rowOf(node.id)!, place: this.placeOf(node.id), now: this.now, hint: this.hintOf(node.id),
                    palette: this.palette, lang: this.lang, isDark: this.isDark,
                    reduceMotion: this.reduceMotion || this.still, onTap: (): void => this.openStep(node.id),
                  });
                }
              }
              .width(node.width)
              .height(node.height)
              .position({ x: node.x, y: node.y });
            }, (node: TaskFlowNodeBox): string => JSON.stringify(node));
            ForEach(this.ends() ? this.layout().nodes.slice(0, 1) : [], (node: TaskFlowNodeBox) => {
              this.Start(node);
            }, (node: TaskFlowNodeBox): string => JSON.stringify(node) + this.pillKey());
            ForEach(this.layout().ends, (end: TaskFlowEndBox) => {
              this.End(end);
            }, (end: TaskFlowEndBox): string => JSON.stringify(end) + this.pillKey());
          }
          .width(this.layout().width)
          .height(this.layout().height)
          .scale({ x: this.ratio(), y: this.ratio(), centerX: 0, centerY: 0 });
        }
        .width(this.layout().width * this.ratio())
        .height(this.layout().height * this.ratio())
        .margin({ left: this.shift() });
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: false })
      .width('100%')
      .height('100%')
      .align(Alignment.TopStart);
    }
    .width('100%')
    .height(this.layout().height * this.ratio())
    .borderRadius(20)
    .backgroundColor(this.palette.card)
    .outline({ width: 0.5, color: this.palette.lineSubtle, radius: 20 })
    .clip(true)
    .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
      if (typeof next.width === 'number' && Math.abs(next.width - this.wide) > 0.5) this.wide = next.width;
    })
    .parallelGesture(
      PinchGesture({ fingers: 2 })
        .onActionStart((): void => { this.pinchFrom = this.zoom; })
        .onActionUpdate((event: GestureEvent): void => {
          this.zoom = Math.min(1.5, Math.max(0.45, this.pinchFrom * event.scale));
        })
        .onActionEnd((): void => {
          if (Math.abs(this.zoom - 1) < 0.08) this.zoom = 1;
        }),
    );
  }
}
