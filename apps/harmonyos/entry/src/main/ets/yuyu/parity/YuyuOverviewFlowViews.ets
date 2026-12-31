import {
  adaptiveTaskFlowMetrics, computeOverviewFlowSummaryLayout, computeTaskFlowLayout, estimatedOverviewTextWidth, taskFlowEdgeLabelRect,
} from '@yuyu/kit';
import type {
  OverviewFlowEdge, TaskFlowPoint, TaskStepSummary, TaskSummary, TaskViewSummary,
} from '@yuyu/kit';
import type { ThemePalette } from '../../theme/Palette';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { overviewStepName, overviewStepState } from './YuyuOverviewStore';
import { overviewCount, overviewWords } from './YuyuOverviewText';

interface FlowNode {
  id: string;
  step: TaskStepSummary;
  x: number;
  y: number;
  width: number;
  height: number;
  collapsed?: boolean;
}

interface FlowEnd {
  title: string;
  x: number;
  y: number;
}

interface FlowChart {
  width: number;
  height: number;
  nodes: FlowNode[];
  edges: OverviewFlowEdge[];
  ends: FlowEnd[];
}

function stepCaption(step: TaskStepSummary, language: AppLanguage): string {
  const words = overviewWords(language);
  const detail = step.rounds > 1 ? overviewCount(words.round, step.rounds) : step.agentId;
  return [overviewStepState(step, words), detail].filter(s => !!s).join(' · ');
}

function flowChart(task: TaskSummary, detail: TaskViewSummary | undefined, expanded: boolean,
  language: AppLanguage, width: number = 337): FlowChart {
  const words = overviewWords(language);
  const workflow = detail?.fullWorkflow;
  // An older computer can supply a full task without summary edges. Preserve flat progress
  // instead of reconstructing a potentially different graph from its installed workflow.
  if (!task.edges?.length || !workflow?.steps.length || workflow.steps.length > 30 ||
    workflow.steps.some(step => !task.steps.some(s => s.id === step.id))) {
    const layout = computeOverviewFlowSummaryLayout(task, expanded ? 'expanded' : 'compact', width,
      n => overviewCount(words.round, n), words.waiting, step => stepCaption(step, language));
    const summary: FlowNode[] = [];
    for (const node of layout.nodes) {
      summary.push({ id: node.id, step: node.step, x: node.x, y: node.y,
        width: node.width, height: node.height, collapsed: node.compactDot });
    }
    return { width: layout.width, height: layout.height, nodes: summary, edges: layout.edges, ends: [] };
  }
  const label = (from: string, outcomes: string[], back: boolean): string => {
    const names = outcomes.map(outcome => task.edges?.find(a => a.from === from && a.outcome === outcome)?.label || outcome);
    const arrow = back ? detail?.arrows?.find(a => a.from === from && a.taken > 0 && outcomes.includes(a.outcome)) : undefined;
    return names.join(' / ') + (arrow ? ' ' + arrow.taken + (arrow.limit ? '/' + arrow.limit : '') : '');
  };
  const layout = computeTaskFlowLayout(workflow, () => 54, adaptiveTaskFlowMetrics(width, workflow, label), label);
  const nodes: FlowNode[] = [];
  const edges: OverviewFlowEdge[] = [];
  const ends: FlowEnd[] = [];
  for (const node of layout.nodes) {
    const step = task.steps.find(s => s.id === node.id);
    if (step) nodes.push({ id: node.id, step, x: node.x, y: node.y, width: node.width, height: node.height });
  }
  const captions = new Set<string>();
  for (const edge of layout.edges) {
    const taken = detail?.arrows?.find(a => a.from === edge.from && a.taken > 0 &&
      (!edge.outcomes.length || edge.outcomes.includes(a.outcome)) && (a.to.includes(edge.to) || !a.to.length));
    const rect = taskFlowEdgeLabelRect(edge);
    // A fork can share a label and its exact position across several outgoing arrows.
    const caption = label(edge.from, edge.outcomes, edge.back);
    const center: TaskFlowPoint = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const key = JSON.stringify([center.x, center.y, caption]);
    edges.push({
      id: edge.id, from: edge.from, to: edge.to, back: edge.back, went: !!taken, join: edge.join,
      points: edge.points, label: captions.has(key) ? undefined : caption, labelCenter: center,
    });
    captions.add(key);
  }
  for (const end of layout.ends) {
    ends.push({ title: end.end === 'done' ? words.finished : words.dropped, x: end.x, y: end.y });
  }
  for (const out of layout.outs) {
    const tip: TaskFlowPoint = { x: out.center.x - 16, y: out.center.y };
    edges.push({ id: out.id, from: out.from, to: out.end, back: false, went: task.end === out.end,
      join: false, points: [out.start, tip] });
    ends.push({ title: out.end === 'done' ? words.finished : words.dropped, x: out.center.x + 16, y: out.center.y });
  }
  return { width: layout.width, height: layout.height, nodes, edges, ends };
}

@Component
export struct YuyuOverviewFlowViews {
  @Prop @Watch('update') task: TaskSummary;
  @Prop @Watch('update') detail: TaskViewSummary | undefined = undefined;
  @Prop @Watch('update') expanded: boolean = false;
  @Prop @Watch('draw') palette: ThemePalette;
  @Prop @Watch('update') language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop selected: string = '';
  onStep: (id: string) => void = () => {};
  @State private chart: FlowChart = { width: 0, height: 0, nodes: [], edges: [], ends: [] };
  private ctx: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));
  private ready: boolean = false;
  private scroll: Scroller = new Scroller();
  private focused: boolean = false;
  private chartViewport: number = 337;

  aboutToAppear(): void {
    this.update();
  }

  private update(): void {
    if (!this.task.edges?.length) return;
    this.chart = flowChart(this.task, this.detail, this.expanded, this.language, this.chartViewport);
    this.draw();
  }

  private focus(width: number): void {
    if (width > 1 && Math.abs(width - this.chartViewport) >= 1) {
      this.chartViewport = width;
      this.focused = false;
      this.update();
    }
    if (this.focused || !width || width >= this.chart.width) return;
    const node = this.chart.nodes.find(n => n.id === this.selected || n.step.state === 'needs_you') ??
      this.chart.nodes.find(n => n.step.state === 'running') ?? this.chart.nodes[0];
    if (!node) return;
    const x = Math.max(0, Math.min(this.chart.width - width, node.x + (node.width - width) / 2));
    this.scroll.scrollTo({ xOffset: x, yOffset: 0 });
    this.focused = true;
  }

  private line(edge: OverviewFlowEdge): void {
    const points = edge.points;
    if (points.length < 2) return;
    const ctx = this.ctx;
    ctx.strokeStyle = edge.went ? this.palette.ink : this.palette.ink3;
    ctx.lineWidth = edge.went ? 1.8 : 1.2;
    ctx.setLineDash(edge.back ? [4, 3] : []);
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    ctx.stroke();
    ctx.setLineDash([]);
    const tip = points[points.length - 1];
    const before = points[points.length - 2];
    const angle = Math.atan2(tip.y - before.y, tip.x - before.x);
    ctx.beginPath();
    ctx.moveTo(tip.x - 5 * Math.cos(angle - 0.55), tip.y - 5 * Math.sin(angle - 0.55));
    ctx.lineTo(tip.x, tip.y);
    ctx.lineTo(tip.x - 5 * Math.cos(angle + 0.55), tip.y - 5 * Math.sin(angle + 0.55));
    ctx.stroke();
  }

  private draw(): void {
    if (!this.ready) return;
    this.ctx.clearRect(0, 0, this.ctx.width, this.ctx.height);
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    for (const edge of this.chart.edges) if (!edge.went) this.line(edge);
    for (const edge of this.chart.edges) if (edge.went) this.line(edge);
  }

  private fill(step: TaskStepSummary, node: boolean = false): string {
    if (step.state === 'needs_you') return this.palette.attTint;
    if (node && step.state === 'running') return this.palette.card;
    if (step.state === 'error') return this.palette.dangerTint;
    if (step.state === 'done') return this.palette.successTint;
    return this.palette.subtle;
  }

  private numberOnly(node: FlowNode): boolean {
    return !!node.collapsed || this.textSizeIndex > 2 || estimatedOverviewTextWidth(overviewStepName(node.step), 13) > node.width - 8;
  }

  @Builder
  private Node(node: FlowNode) {
    Column({ space: 2 }) {
      Text(this.numberOnly(node) ? String(this.task.steps.findIndex(s => s.id === node.id) + 1) : overviewStepName(node.step))
        .fontColor(this.palette.ink).fontWeight(node.step.state === 'not_reached' ? 400 : 600)
        .fontSize(this.numberOnly(node) ? this.expanded ? 15 : 12 : 13)
        .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      if (this.expanded && !this.numberOnly(node)) {
        Text(overviewStepState(node.step, overviewWords(this.language))).fontColor(this.palette.ink2).fontSize(11)
          .fontWeight(node.step.state === 'running' ? 600 : 400)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }
    .justifyContent(FlexAlign.Center).width(node.width).height(node.height).clip(true)
    .padding({ left: 4, right: 4 }).backgroundColor(this.fill(node.step, true)).borderRadius(this.expanded ? 10 : 7)
    .border({ width: this.selected === node.id ? 1.6 : node.step.state === 'running' ? 1.2 : 0.6,
      color: this.selected === node.id ? this.palette.control :
        node.step.state === 'running' ? this.palette.ink3 : this.palette.lineStrong })
    .position({ x: node.x, y: node.y }).accessibilityGroup(true)
    .accessibilityText(overviewStepName(node.step) + ' ' + stepCaption(node.step, this.language))
    .accessibilityRole(AccessibilityRoleType.BUTTON).onClick(() => this.onStep(node.id));
  }

  @Builder
  private Graph() {
    Scroll(this.scroll) {
      Stack({ alignContent: Alignment.TopStart }) {
        Canvas(this.ctx).width(this.chart.width).height(this.chart.height).accessibilityLevel('no')
          .onReady((): void => { this.ready = true; this.draw(); }).onAreaChange((): void => this.draw());
        ForEach(this.chart.edges, (edge: OverviewFlowEdge) => {
          if (edge.label && edge.labelCenter) {
            Text(edge.label).fontSize(10).fontColor(this.palette.ink2).backgroundColor(this.palette.card)
              .padding({ left: 3, right: 3 }).borderRadius(5).maxLines(1)
              .constraintSize({ maxWidth: 96 }).textOverflow({ overflow: TextOverflow.Ellipsis })
              .position({ x: edge.labelCenter.x, y: edge.labelCenter.y }).markAnchor({ x: '50%', y: '50%' });
          }
        }, (edge: OverviewFlowEdge): string => JSON.stringify(edge));
        ForEach(this.chart.nodes, (node: FlowNode) => {
          this.Node(node);
        }, (node: FlowNode): string => JSON.stringify(node));
        ForEach(this.chart.ends, (end: FlowEnd) => {
          Text(end.title).fontSize(11).fontColor(this.palette.ink).padding(5).borderRadius(8)
            .maxLines(1).constraintSize({ maxWidth: 96 }).textOverflow({ overflow: TextOverflow.Ellipsis })
            .backgroundColor(this.palette.subtle).position({ x: end.x, y: end.y }).markAnchor({ x: '50%', y: '50%' });
        }, (end: FlowEnd): string => JSON.stringify(end));
      }.width(this.chart.width).height(this.chart.height);
    }.width('100%').height(this.chart.height + 4).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
    .onAreaChange((_, area) => this.focus(Number(area.width)));
  }

  private done(): number {
    return this.task.steps.filter(s => s.state === 'done').length;
  }

  @Builder
  private ProgressLine() {
    Row({ space: 10 }) {
      Progress({ value: this.done(), total: this.task.steps.length, type: ProgressType.Linear })
        .color(this.palette.control).backgroundColor(this.palette.line).layoutWeight(1);
      Text(this.done() + '/' + this.task.steps.length).fontColor(this.palette.ink2)
        .fontSize(scaledFont(12, this.textSizeIndex)).fontFeature("'tnum' 1");
    }.width('100%');
  }

  build() {
    Column({ space: 7 }) {
      if (this.task.steps.length) {
        if (this.task.edges?.length && this.chart.nodes.length) {
          this.Graph();
        } else {
          this.ProgressLine();
        }
        if (this.expanded && (!this.task.edges?.length || this.chart.nodes.some(node => this.numberOnly(node)))) {
          ForEach(this.task.steps, (step: TaskStepSummary, index: number) => {
            Row({ space: 8 }) {
              Text((index + 1) + '. ' + overviewStepName(step)).fontColor(this.palette.ink).layoutWeight(1)
                .fontSize(scaledFont(14, this.textSizeIndex));
              Text(overviewStepState(step, overviewWords(this.language))).fontColor(this.palette.ink)
                .fontSize(scaledFont(12, this.textSizeIndex)).backgroundColor(this.fill(step))
                .padding({ left: 7, right: 7, top: 3, bottom: 3 }).borderRadius(7);
            }.width('100%').constraintSize({ minHeight: 48 }).padding({ left: 8, right: 8, top: 8, bottom: 8 }).borderRadius(9)
            .backgroundColor(this.selected === step.id ? this.palette.selected : Color.Transparent)
            .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).onClick(() => this.onStep(step.id));
          }, (step: TaskStepSummary, index: number): string => JSON.stringify([index, step]));
        }
      }
    }.width('100%');
  }
}
