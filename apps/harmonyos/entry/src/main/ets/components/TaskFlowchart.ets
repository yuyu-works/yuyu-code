// Interactive pan/zoom DAG flowchart for Workflow Tasks, ported 1:1 from
// Kettu for iOS TaskFlowchart.swift.
// Uses computeTaskFlowLayout & computeTaskStepFacts from @yuyu/kit to draw
// dotted grid, rounded orthogonal arrows, dashed back-loop arrows, join dots,
// early-end stubs, end caps, positioned step cards with halos & TurnDots,
// and liquid-glass zoom/fit controls.

import {
  computeTaskFlowLayout,
  computeTaskStepFacts,
  isNoteOnlyReview,
  TASK_FLOW_BACK_LABEL_GAP,
  TASK_FLOW_BACK_LABEL_WIDTH,
  modelNameOnly,
  TASK_FLOW_END_SIZE,
  taskFlowBackLabelHeight,
  workflowOutcomeDisplayName,
  workflowOutcomeName,
  workflowStepDisplayName,
} from '@yuyu/kit';
import type {
  ArrowView,
  RoundView,
  ModelWords,
  TaskEnd,
  TaskFlowEdge,
  TaskFlowEndBox,
  TaskFlowLayoutResult,
  TaskFlowNodeBox,
  TaskFlowOut,
  TaskFlowPoint,
  TaskNeedSummary,
  TaskStepFacts,
  TaskViewSummary,
  WorkflowStep,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  formatCompactDuration,
  workflowCopy,
} from '../theme/WorkflowStrings';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';
import { ModelNameLine } from './ComposerParts';

const MIN_SCALE: number = 0.45;
const MAX_SCALE: number = 1.65;
const CORNER_RADIUS: number = 8;

function drawRoundedPolyline(ctx: CanvasRenderingContext2D, pts: TaskFlowPoint[]): void {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 0.5 || len2 < 0.5) {
      ctx.lineTo(curr.x, curr.y);
      continue;
    }
    const r = Math.min(CORNER_RADIUS, len1 / 2, len2 / 2);
    const p1x = curr.x - (dx1 / len1) * r;
    const p1y = curr.y - (dy1 / len1) * r;
    const p2x = curr.x + (dx2 / len2) * r;
    const p2y = curr.y + (dy2 / len2) * r;
    ctx.lineTo(p1x, p1y);
    ctx.quadraticCurveTo(curr.x, curr.y, p2x, p2y);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

function drawArrowHead(ctx: CanvasRenderingContext2D, from: TaskFlowPoint, tip: TaskFlowPoint, color: string): void {
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const size = 6;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(tip.x, tip.y);
  ctx.lineTo(tip.x - size * Math.cos(angle - Math.PI / 6), tip.y - size * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(tip.x - size * Math.cos(angle + Math.PI / 6), tip.y - size * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fill();
}

@Component
export struct TaskFlowchart {
  @ObjectLink store: AppStore;
  @Prop @Watch('onTaskChanged') taskView: TaskViewSummary;
  @Prop hostId: string = '';
  @Prop hostOnline: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop bottomInset: number = 0;
  onOpenSession?: (sessionId: string) => void;
  onPickStep?: (step: WorkflowStep) => void;
  /** Shows what waits for the person on a step, in the dock. */
  onOpenNeed?: (need: TaskNeedSummary) => void;

  @State scaleVal: number = 1;
  @State panX: number = 0;
  @State panY: number = 0;
  @State viewportW: number = 360;
  @State viewportH: number = 480;

  private dragStartX: number = 0;
  private dragStartY: number = 0;
  private pinchStartScale: number = 1;
  private hasAutoFit: boolean = false;
  private canvasCtx: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private canvasReady: boolean = false;

  onTaskChanged(): void {
    this.redrawCanvas();
  }

  private layout(): TaskFlowLayoutResult {
    const wf = this.taskView.fullWorkflow;
    if (wf === undefined || wf.steps.length === 0) {
      return { width: 280, height: 180, nodes: [], ends: [], edges: [], outs: [] };
    }
    return computeTaskFlowLayout(wf, (stepId: string): number => {
      const f = computeTaskStepFacts(this.taskView, stepId);
      return f !== undefined ? f.height : 64;
    });
  }

  private fitToViewport(): void {
    const lay = this.layout();
    if (lay.width <= 0 || lay.height <= 0 || this.viewportW <= 0 || this.viewportH <= 0) return;
    const availW = Math.max(120, this.viewportW - 24);
    const availH = Math.max(120, this.viewportH - 40);
    const sx = availW / lay.width;
    const sy = availH / lay.height;
    const nextScale = Math.max(MIN_SCALE, Math.min(1.0, Math.min(sx, sy)));
    this.scaleVal = nextScale;
    this.panX = Math.round((this.viewportW - lay.width * nextScale) / 2);
    this.panY = 16;
  }

  private zoomBy(factor: number): void {
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.scaleVal * factor));
    const cx = this.viewportW / 2;
    const cy = this.viewportH / 2;
    const ratio = next / this.scaleVal;
    this.panX = cx - (cx - this.panX) * ratio;
    this.panY = cy - (cy - this.panY) * ratio;
    this.scaleVal = next;
  }

  private isEdgeTaken(edge: TaskFlowEdge): boolean {
    const arrows = this.taskView.arrows ?? [];
    for (let i = 0; i < arrows.length; i++) {
      const a: ArrowView = arrows[i];
      if (a.from === edge.from && a.taken > 0 && edge.outcomes.includes(a.outcome)) {
        return true;
      }
    }
    return false;
  }

  private redrawCanvas(): void {
    if (!this.canvasReady) return;
    const lay = this.layout();
    const ctx = this.canvasCtx;
    const w = Math.max(1, lay.width);
    const h = Math.max(1, lay.height);
    ctx.clearRect(0, 0, w, h);

    // Subtle dotted grid
    ctx.fillStyle = this.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
    for (let gx = 16; gx < w; gx += 20) {
      for (let gy = 16; gy < h; gy += 20) {
        ctx.beginPath();
        ctx.arc(gx, gy, 1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Draw edges (orthogonal rounded polylines + dashed back arrows + join dots)
    for (let i = 0; i < lay.edges.length; i++) {
      const edge = lay.edges[i];
      const taken = this.isEdgeTaken(edge);
      const stroke = taken
        ? (edge.back ? this.palette.fox : this.palette.control)
        : (this.isDark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.20)');
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = taken ? 2 : 1.35;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (edge.back) {
        ctx.setLineDash([4, 4]);
      } else {
        ctx.setLineDash([]);
      }
      drawRoundedPolyline(ctx, edge.points);
      ctx.setLineDash([]);
      if (edge.points.length >= 2) {
        const pPrev = edge.points[edge.points.length - 2];
        const pTip = edge.points[edge.points.length - 1];
        drawArrowHead(ctx, pPrev, pTip, stroke);
      }
      if (edge.join && edge.points.length >= 1) {
        const startPt = edge.points[0];
        ctx.fillStyle = stroke;
        ctx.beginPath();
        ctx.arc(startPt.x, startPt.y, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Draw early-end stubs
    for (let i = 0; i < lay.outs.length; i++) {
      const out: TaskFlowOut = lay.outs[i];
      const stroke = this.isDark ? 'rgba(255,255,255,0.24)' : 'rgba(0,0,0,0.22)';
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.35;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(out.start.x, out.start.y);
      ctx.lineTo(out.center.x - 10, out.center.y);
      ctx.stroke();
      ctx.restore();
    }
  }

  private cardBorderColor(facts: TaskStepFacts | undefined): string {
    if (facts === undefined) return this.palette.line;
    if (facts.waiting !== undefined || facts.live || facts.state === 'running' || facts.state === 'waiting' || facts.state === 'needs_you') {
      return this.palette.fox;
    }
    if (facts.state === 'done') return this.palette.successEdge;
    if (facts.state === 'error') return this.palette.dangerBorder;
    return this.palette.line;
  }

  private cardBgColor(facts: TaskStepFacts | undefined): string {
    if (facts === undefined) return this.palette.card;
    if (facts.waiting !== undefined || facts.state === 'needs_you') return this.isDark ? '#2B1F19' : '#FFF7F2';
    if (facts.state === 'error') return this.palette.dangerTint;
    return this.palette.card;
  }

  private edgeOutcomeLabel(edge: TaskFlowEdge): string {
    if (edge.outcomes.length === 0) return '';
    const wf = this.taskView.fullWorkflow;
    // Omit boilerplate single default outcome labels unless it's a back-loop or branch decision.
    if (!edge.back && edge.outcomes.length === 1 && edge.outcomes[0].toLowerCase() === 'done') {
      if (wf !== undefined) {
        const src = wf.steps.find((s: WorkflowStep): boolean => s.id === edge.from);
        if (src !== undefined && src.outcomes.length <= 1) return '';
      }
    }
    return edge.outcomes
      .map((o: string): string => wf !== undefined ? workflowOutcomeDisplayName(wf, edge.from, o, this.lang) : o)
      .join(' / ');
  }

  private stepActorText(facts: TaskStepFacts): string {
    if (facts.step.by === 'you') {
      return this.lang === 'zh-CN' ? '由你处理' : 'You';
    }
    if (facts.pick !== undefined) return this.store.agentDisplayName(this.hostId, facts.pick.agentId);
    return workflowCopy(this.lang).taskStepsAuto;
  }

  /** A review with only a note, or a step the person does: there is nothing else to open for these. */
  private needToAnswer(stepId: string): TaskNeedSummary | undefined {
    const rounds = this.taskView.fullRounds ?? [];
    return this.taskView.needs.find((need: TaskNeedSummary): boolean => need.stepId === stepId &&
      (need.kind === 'person' || (need.kind === 'review' &&
        isNoteOnlyReview(rounds.find((round: RoundView): boolean => round.id === need.roundId)))));
  }

  /** The words for a step's own model, which a narrow box leaves out. */
  private stepModelWords(stepId: string, narrow: boolean): ModelWords {
    const pick = computeTaskStepFacts(this.taskView, stepId)?.pick;
    if (narrow || pick === undefined || pick.model === null || pick.model.length === 0) {
      return modelNameOnly('');
    }
    const words = this.store.modelWordsFor(this.hostId, pick.agentId, pick.model);
    const name = this.store.formatModelChoiceLabel(this.hostId, pick.agentId, pick.model, false);
    if (words.source.length === 0 && words.upstream.length === 0 && name !== null) return modelNameOnly(name);
    return words;
  }

  private handleStepTap(node: TaskFlowNodeBox): void {
    const facts = computeTaskStepFacts(this.taskView, node.id);
    if (facts === undefined) return;
    const need = this.needToAnswer(node.id);
    if (need !== undefined && this.onOpenNeed !== undefined) {
      this.onOpenNeed(need);
      return;
    }
    const sid = facts.round?.sessionId;
    if (sid !== undefined && sid.length > 0 && this.onOpenSession !== undefined) {
      const fullId = sid.includes('/') ? sid : `${this.hostId}/${sid}`;
      this.onOpenSession(fullId);
      return;
    }
    if (facts.step.by !== 'you' && this.hostOnline && this.onPickStep !== undefined) {
      this.onPickStep(facts.step);
    }
  }

  private endIcon(end: TaskEnd): string {
    if (end === 'done') return 'check';
    if (end === 'dropped') return 'stop';
    return 'minus';
  }

  private endTint(end: TaskEnd): string {
    if (end === 'done') return this.palette.ok;
    if (end === 'dropped') return this.palette.warning;
    return this.palette.ink3;
  }

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      // Interactive pan/zoom canvas surface
      Stack({ alignContent: Alignment.TopStart }) {
        Stack({ alignContent: Alignment.TopStart }) {
          // Underlying Canvas for grid & edges
          Canvas(this.canvasCtx)
            .width(this.layout().width)
            .height(this.layout().height)
            .onReady((): void => {
              this.canvasReady = true;
              this.redrawCanvas();
            });

          // Outcome labels positioned along branch / back-loop arrows
          ForEach(
            this.layout().edges.filter((e: TaskFlowEdge): boolean => this.edgeOutcomeLabel(e).length > 0),
            (edge: TaskFlowEdge) => {
              if (edge.back) {
                Row() {
                  Text(this.edgeOutcomeLabel(edge))
                    .fontSize(10.5)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.isEdgeTaken(edge) ? this.palette.fox : this.palette.ink3)
                    .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                    .borderRadius(5)
                    .backgroundColor(this.palette.desk)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .constraintSize({ maxWidth: TASK_FLOW_BACK_LABEL_WIDTH });
                }
                .width(TASK_FLOW_BACK_LABEL_WIDTH)
                .height(taskFlowBackLabelHeight(edge.labelLines ?? 1))
                .justifyContent(edge.rightLane ? FlexAlign.Start : FlexAlign.End)
                .alignItems(VerticalAlign.Center)
                .position({
                  x: edge.rightLane
                    ? edge.label.x + TASK_FLOW_BACK_LABEL_GAP
                    : edge.label.x - TASK_FLOW_BACK_LABEL_GAP - TASK_FLOW_BACK_LABEL_WIDTH,
                  y: Math.max(4, edge.label.y - taskFlowBackLabelHeight(edge.labelLines ?? 1) / 2),
                });
              } else {
                Text(this.edgeOutcomeLabel(edge))
                  .fontSize(10.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.isEdgeTaken(edge) ? this.palette.control : this.palette.ink3)
                  .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                  .borderRadius(5)
                  .backgroundColor(this.palette.desk)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .constraintSize({ maxWidth: TASK_FLOW_BACK_LABEL_WIDTH })
                  .position({ x: Math.max(4, edge.label.x - 28), y: Math.max(4, edge.label.y - 9) });
              }
            },
            (edge: TaskFlowEdge): string => `lbl:${edge.id}:${edge.label.x}:${edge.label.y}:${edge.labelLines ?? 1}:${this.edgeOutcomeLabel(edge)}`,
          );

          // Positioned step cards
          ForEach(
            this.layout().nodes,
            (node: TaskFlowNodeBox) => {
              this.StepCard(node);
            },
            (node: TaskFlowNodeBox): string => `${node.id}:${node.x}:${node.y}:${node.height}`,
          );

          // Early-end stub badges
          ForEach(
            this.layout().outs,
            (out: TaskFlowOut) => {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: this.endIcon(out.end), iconSize: 12, tint: this.endTint(out.end) });
              }
              .width(22)
              .height(22)
              .borderRadius(11)
              .backgroundColor(this.palette.card)
              .border({ width: 1, color: this.endTint(out.end) })
              .position({ x: out.center.x - 11, y: out.center.y - 11 });
            },
            (out: TaskFlowOut): string => out.id,
          );

          // Terminal end nodes
          ForEach(
            this.layout().ends,
            (eb: TaskFlowEndBox) => {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: this.endIcon(eb.end), iconSize: 14, tint: this.endTint(eb.end) });
              }
              .width(TASK_FLOW_END_SIZE)
              .height(TASK_FLOW_END_SIZE)
              .borderRadius(TASK_FLOW_END_SIZE / 2)
              .backgroundColor(this.palette.card)
              .border({ width: 1.5, color: this.endTint(eb.end) })
              .position({ x: eb.x - TASK_FLOW_END_SIZE / 2, y: eb.y - TASK_FLOW_END_SIZE / 2 });
            },
            (eb: TaskFlowEndBox): string => eb.end,
          );
        }
        .width(this.layout().width)
        .height(this.layout().height)
        .scale({ x: this.scaleVal, y: this.scaleVal, centerX: 0, centerY: 0 })
        .translate({ x: this.panX, y: this.panY });
      }
      .width('100%')
      .height('100%')
      .clip(true)
      .onAreaChange((_oldArea: Area, newArea: Area): void => {
        const w = Number(newArea.width);
        const h = Number(newArea.height);
        if (w > 0 && h > 0) {
          this.viewportW = w;
          this.viewportH = h;
          if (!this.hasAutoFit) {
            this.hasAutoFit = true;
            this.fitToViewport();
          }
        }
      })
      .gesture(
        GestureGroup(
          GestureMode.Parallel,
          PanGesture({ distance: 4 })
            .onActionStart((): void => {
              this.dragStartX = this.panX;
              this.dragStartY = this.panY;
            })
            .onActionUpdate((ev: GestureEvent): void => {
              this.panX = this.dragStartX + ev.offsetX;
              this.panY = this.dragStartY + ev.offsetY;
            }),
          PinchGesture()
            .onActionStart((): void => {
              this.pinchStartScale = this.scaleVal;
            })
            .onActionUpdate((ev: GestureEvent): void => {
              this.scaleVal = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.pinchStartScale * ev.scale));
            }),
        ),
      );

      // Liquid-glass Zoom Out / Zoom In / Fit controls
      Stack({ alignContent: Alignment.Center }) {
        Column()
          .width('100%')
          .height('100%')
          .borderRadius(18)
          .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.card,
          });

        Row({ space: 2 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'minus', iconSize: 15, tint: this.palette.ink2 });
          }
          .width(34)
          .height(34)
          .onClick((): void => this.zoomBy(0.84));

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette.ink2 });
          }
          .width(34)
          .height(34)
          .onClick((): void => this.zoomBy(1.18));

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'fit', iconSize: 15, tint: this.palette.ink2 });
          }
          .width(34)
          .height(34)
          .onClick((): void => this.fitToViewport());
        }
        .padding({ left: 4, right: 4 });
      }
      .width(114)
      .height(36)
      .borderRadius(18)
      .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
      .shadow({ radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 })
      .margin({ right: 14, bottom: 14 + this.bottomInset })
      .clip(true);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private StepCard(node: TaskFlowNodeBox) {
    Column({ space: 4 }) {
      Row({ space: 7 }) {
        this.StepStateIcon(node.id);
        Text(this.stepTitleOf(node.id))
          .fontSize(13.5)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);

        if (this.roundCountOf(node.id) > 1) {
          Text(`×${this.roundCountOf(node.id)}`)
            .fontSize(10.5)
            .fontWeight(600)
            .fontColor(this.palette.ink3)
            .padding({ left: 5, right: 5, top: 1, bottom: 1 })
            .borderRadius(6)
            .backgroundColor(this.palette.subtle);
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Row({ space: 6 }) {
        Row() {
          ModelNameLine({
            words: this.stepModelWords(node.id, node.width <= 190),
            agentName: this.actorOf(node.id),
            textSize: 11.5,
            nameColor: this.palette.ink3,
            originColor: this.palette.ink3,
            dotted: true,
          });
        }
        .layoutWeight(1);

        if (this.durationOf(node.id).length > 0) {
          Text(this.durationOf(node.id))
            .fontSize(11)
            .fontColor(this.palette.faint);
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.footerTagOf(node.id).length > 0) {
        Text(this.footerTagOf(node.id))
          .fontSize(10.5)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.fox)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }
    .width(node.width)
    .height(node.height)
    .padding({ left: 11, right: 11, top: 9, bottom: 9 })
    .borderRadius(13)
    .backgroundColor(this.cardBgColor(computeTaskStepFacts(this.taskView, node.id)))
    .border({
      width: this.isHighlightedStep(node.id) ? 1.5 : 0.85,
      color: this.cardBorderColor(computeTaskStepFacts(this.taskView, node.id)),
    })
    .shadow({
      radius: this.isHighlightedStep(node.id) ? 10 : 4,
      color: this.isHighlightedStep(node.id)
        ? (this.isDark ? '#44F2581B' : '#26F2581B')
        : (this.isDark ? '#24000000' : '#0E000000'),
      offsetY: 2,
    })
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Start)
    .position({ x: node.x, y: node.y })
    .onClick((): void => this.handleStepTap(node));
  }

  @Builder
  private StepStateIcon(stepId: string) {
    if (this.isStepRunning(stepId)) {
      TurnDots({
        phase: 'chase',
        color: this.palette.fox,
        dotGridSize: 13,
        reduceMotion: this.store.reduceMotion,
      });
    } else if (this.isStepWaiting(stepId)) {
      Column()
        .width(9)
        .height(9)
        .borderRadius(4.5)
        .backgroundColor(this.palette.fox);
    } else if (this.stepStateOf(stepId) === 'done') {
      YuyuIcon({ icon: 'check-circle', iconSize: 14, tint: this.palette.ok });
    } else if (this.stepStateOf(stepId) === 'error') {
      YuyuIcon({ icon: 'x-circle', iconSize: 14, tint: this.palette.danger });
    } else {
      Column()
        .width(8)
        .height(8)
        .borderRadius(4)
        .border({ width: 1.5, color: this.palette.faint });
    }
  }

  private stepTitleOf(stepId: string): string {
    if (this.taskView.fullWorkflow !== undefined) {
      return workflowStepDisplayName(this.taskView.fullWorkflow, stepId, this.lang);
    }
    return stepId;
  }

  private stepStateOf(stepId: string): string {
    const f = computeTaskStepFacts(this.taskView, stepId);
    return f !== undefined ? f.state : 'not_reached';
  }

  private isStepRunning(stepId: string): boolean {
    const f = computeTaskStepFacts(this.taskView, stepId);
    return f !== undefined && (f.live || f.state === 'running');
  }

  private isStepWaiting(stepId: string): boolean {
    const f = computeTaskStepFacts(this.taskView, stepId);
    return f !== undefined && (f.waiting !== undefined || f.state === 'waiting' || f.state === 'needs_you');
  }

  private isHighlightedStep(stepId: string): boolean {
    return this.isStepRunning(stepId) || this.isStepWaiting(stepId);
  }

  private roundCountOf(stepId: string): number {
    const f = computeTaskStepFacts(this.taskView, stepId);
    return f?.round?.n ?? 0;
  }

  private actorOf(stepId: string): string {
    const f = computeTaskStepFacts(this.taskView, stepId);
    return f !== undefined ? this.stepActorText(f) : '';
  }

  private durationOf(stepId: string): string {
    const f = computeTaskStepFacts(this.taskView, stepId);
    if (f?.round === undefined) return '';
    if (f.round.startedAt !== undefined && f.round.endedAt !== undefined && f.round.endedAt > f.round.startedAt) {
      return formatCompactDuration(f.round.endedAt - f.round.startedAt, this.lang);
    }
    return '';
  }

  private footerTagOf(stepId: string): string {
    const f = computeTaskStepFacts(this.taskView, stepId);
    if (f === undefined) return '';
    if (f.sees) return this.lang === 'zh-CN' ? '需你审阅' : 'Review gate';
    if (f.reportedBack !== undefined) return `↩ ${workflowOutcomeName(this.taskView, stepId, f.reportedBack, this.lang)}`;
    return '';
  }
}
