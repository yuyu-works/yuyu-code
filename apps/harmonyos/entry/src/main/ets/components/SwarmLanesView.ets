// Member lanes timeline view for the unified Swarm panel:
// - Responsive layout: <=520 vp avatar-only (48 vp), 521..699 vp name+model without state tag (180 vp),
//   >=700 vp name+state tag+model (200 vp).
// - Exact 48 vp lane rows, rounded-6 work blocks, hidden titles under 64 vp, ellipsis truncation,
//   dashed Bezier handoff curves aligned to lane centers, and interactive block popovers.

import { LengthMetricsUnit } from '@kit.ArkUI';
import type {
  AskedRequest,
  RanModel,
  SwarmLaneAgent,
  SwarmLaneTask,
  SwarmLaneTaskStatus,
  SwarmLanesResult,
} from '@yuyu/kit';
import { AnswerPause, modelLine, SecondTap, swarmLanePopoverKey, textShownWhole, visibleText } from '@yuyu/kit';
import { HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { ownAnswers } from '../state/HostSessions';
import { formatSwarmDuration } from '../state/SwarmProtocol';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import { withAlpha } from '../theme/PullColors';
import type { AppLanguage } from '../theme/Strings';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import type { WorkbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { requestStrings } from '../theme/RequestStrings';
import { ANSWER_WAIT_OPACITY } from './AnswerSwitch';
import { ModelNameLine } from './ComposerParts';
import { ExpandableCode } from './PermissionTargetBox';
import { SwarmMemberMark } from './SwarmMarks';

const LANE_ROW_HEIGHT: number = 48;
const BLOCK_HEIGHT: number = 28;
const BLOCK_TOP: number = 10;
const BLOCK_RADIUS: number = 6;
const MIN_TITLE_BLOCK_WIDTH: number = 64;
const TRACK_PAD_LEFT: number = 4;
const TRACK_PAD_RIGHT: number = 10;

interface PositionedBlock {
  task: SwarmLaneTask;
  laneIndex: number;
  left: number;
  width: number;
  clippedLeft: boolean;
}

interface TimeTick {
  key: string;
  label: string;
  x: number;
}

interface BlockStyle {
  bg: string;
  fg: string;
  edge: string;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function fmtTemplate(template: string, key: string, value: string): string {
  return template.split(`{${key}}`).join(value);
}

@Component
export struct SwarmLanesView {
  @Prop title: string = '';
  @Prop @Watch('onLanesChanged') lanes: SwarmLanesResult;
  /** The members' models by their IDs. */
  @Prop models: Record<string, RanModel> = {};
  @Prop @Watch('scheduleCanvasRedraw') spanMs: number = 12 * 60_000;
  @Prop @Watch('scheduleCanvasRedraw') focusAgent: string | null = null;
  @Prop @Watch('syncShownApproval') openedTaskId: string | null = null;
  @Prop @Watch('syncShownApproval') tapSyncRev: number = 0;
  @Prop decidingTaskId: string = '';
  @State openedAsk: string = '';
  @State answersWait: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
  });
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop @Watch('scheduleCanvasRedraw') isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  onSelectTask: (taskId: string | null) => void = () => {};
  onShowMessages: (agentId: string) => void = () => {};
  onApprove: (task: SwarmLaneTask) => void = () => {};
  onReject: (task: SwarmLaneTask) => void = () => {};
  onFocusAgent: (agentId: string | null) => void = () => {};
  onWidthChange: (widthVp: number) => void = () => {};

  @State private cardWidthVp: number = 360;
  private canvasSettings: RenderingContextSettings = new RenderingContextSettings(true);
  private canvasCtx: CanvasRenderingContext2D = new CanvasRenderingContext2D(this.canvasSettings, LengthMetricsUnit.PX);
  private canvasReady: boolean = false;
  @State private tapCooldownTick: number = 0;
  private cooldownTimer: number = -1;
  secondTap: SecondTap = new SecondTap();

  private copy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.language);
  }

  private modelOf(agent: SwarmLaneAgent): RanModel | undefined {
    return agent.model !== undefined ? this.models[agent.model] : undefined;
  }

  private laneKey(agent: SwarmLaneAgent): string {
    const model = this.modelOf(agent);
    return [agent.id, agent.colorKey, model !== undefined ? modelLine(model.words) : '', model?.effort ?? '',
      this.agentStateKind(agent.id), this.focusAgent === agent.id ? '1' : '0'].join(':');
  }

  private isNarrow(): boolean {
    return this.cardWidthVp <= 520;
  }

  private isWide(): boolean {
    return this.cardWidthVp >= 700;
  }

  private nameColWidth(): number {
    if (this.isNarrow()) return 48;
    if (this.isWide()) return 200;
    return 180;
  }

  private trackWidth(): number {
    return Math.max(120, this.cardWidthVp - this.nameColWidth() - TRACK_PAD_LEFT - TRACK_PAD_RIGHT);
  }

  private lanesTotalHeight(): number {
    return Math.max(LANE_ROW_HEIGHT, this.lanes.agents.length * LANE_ROW_HEIGHT);
  }

  private windowStart(): number {
    return this.lanes.now - Math.max(60_000, this.spanMs);
  }

  private windowEnd(): number {
    return this.lanes.now;
  }

  private timeTicks(): TimeTick[] {
    const spanMin = Math.max(1, Math.round(this.spanMs / 60_000));
    const stepMin = spanMin <= 15 ? 5 : (spanMin <= 45 ? 5 : (spanMin <= 90 ? 10 : 20));
    const startOffsetMin = spanMin <= 15 ? 2 : (spanMin <= 30 ? 3 : (spanMin <= 60 ? 2 : 10));
    const tw = this.trackWidth();
    const out: TimeTick[] = [];
    for (let m = startOffsetMin; m < spanMin; m += stepMin) {
      const frac = 1 - (m * 60_000) / Math.max(60_000, this.spanMs);
      if (frac < 0.08 || frac > 0.92) continue;
      const x = frac * tw;
      // Avoid colliding with the previous tick or the right-edge "now" pill.
      if (tw - x < 34) continue;
      if (out.length > 0 && Math.abs(out[out.length - 1].x - x) < 42) continue;
      out.push({
        key: `tick-${m}`,
        label: `-${m}m`,
        x,
      });
    }
    return out.reverse();
  }

  private laneIndexMap(): Map<string, number> {
    const map = new Map<string, number>();
    for (let i = 0; i < this.lanes.agents.length; i++) {
      map.set(this.lanes.agents[i].id, i);
    }
    return map;
  }

  private positionedBlocks(): PositionedBlock[] {
    const ws = this.windowStart();
    const we = this.windowEnd();
    const span = Math.max(60_000, we - ws);
    const tw = this.trackWidth();
    const laneIdx = this.laneIndexMap();
    const out: PositionedBlock[] = [];
    const waiting = new Map<number, PositionedBlock[]>();

    for (let i = 0; i < this.lanes.tasks.length; i++) {
      const task = this.lanes.tasks[i];
      const row = laneIdx.get(task.agentId);
      if (row === undefined) continue;
      const effectiveEnd = task.end !== undefined ? task.end : we;
      if (effectiveEnd <= ws || (task.start >= we && task.status !== 'waiting')) continue;

      const clippedLeft = task.start < ws;
      const clampedStart = Math.max(ws, task.start);
      const clampedEnd = Math.min(we, effectiveEnd);
      const rawLeft = ((clampedStart - ws) / span) * tw;
      const rawRight = task.end === undefined ? tw : ((clampedEnd - ws) / span) * tw;
      const minW = task.status === 'waiting' ? 44 : 10;
      let width = Math.max(minW, rawRight - rawLeft);
      let left = clamp(rawLeft, 0, Math.max(0, tw - minW));
      if (left + width > tw) {
        if (task.end === undefined) {
          left = Math.max(0, tw - width);
        } else {
          width = Math.max(8, tw - left);
        }
      }
      const block: PositionedBlock = {
        task,
        laneIndex: row,
        left,
        width,
        clippedLeft,
      };
      out.push(block);
      if (task.status === 'waiting') {
        const group = waiting.get(row) ?? [];
        group.push(block);
        waiting.set(row, group);
      }
    }
    // Concurrent requests all end at "now". Share that space so each stays tappable.
    waiting.forEach((group: PositionedBlock[]): void => {
      if (group.length < 2) return;
      const width = Math.min(tw / group.length, Math.max(44, group[0].width / group.length));
      for (let i = 0; i < group.length; i++) {
        group[i].left = tw - (group.length - i) * width;
        group[i].width = width;
      }
    });
    return out;
  }

  private blocksForAgent(agentId: string, allBlocks: PositionedBlock[]): PositionedBlock[] {
    const out: PositionedBlock[] = [];
    for (let i = 0; i < allBlocks.length; i++) {
      if (allBlocks[i].task.agentId === agentId) out.push(allBlocks[i]);
    }
    return out;
  }

  private agentStateKind(agentId: string): 'running' | 'waiting' | 'idle' {
    let hasRunning = false;
    for (let i = 0; i < this.lanes.tasks.length; i++) {
      const t = this.lanes.tasks[i];
      if (t.agentId !== agentId) continue;
      if (t.status === 'waiting') return 'waiting';
      if (t.status === 'running') hasRunning = true;
    }
    return hasRunning ? 'running' : 'idle';
  }

  private blockStyle(status: SwarmLaneTaskStatus): BlockStyle {
    if (this.isDark) {
      switch (status) {
        case 'running':
          return { bg: withAlpha(this.palette.attDot, 0.12), fg: this.palette.att, edge: this.palette.attRing };
        case 'waiting':
          return { bg: withAlpha(this.palette.attDot, 0.24), fg: this.palette.att, edge: this.palette.attRing };
        case 'failed':
          return { bg: '#33FF3523', fg: '#FF8A7A', edge: '#66FF8A7A' };
        case 'done':
        default:
          return { bg: '#14FFFFFF', fg: '#A8FFFFFF', edge: '#20FFFFFF' };
      }
    }
    switch (status) {
      case 'running':
        return { bg: withAlpha(this.palette.attDot, 0.09), fg: this.palette.att, edge: this.palette.attRing };
      case 'waiting':
        return { bg: withAlpha(this.palette.attDot, 0.18), fg: this.palette.att, edge: this.palette.attRing };
      case 'failed':
        return { bg: '#FDE8E6', fg: '#C83226', edge: '#66DC3F3A' };
      case 'done':
      default:
        return { bg: '#F0F0F2', fg: '#4B4B50', edge: '#14000000' };
    }
  }

  private statusLabel(status: SwarmLaneTaskStatus): string {
    const c = this.copy();
    switch (status) {
      case 'running':
        return c.swarmLanesStateRunning;
      case 'waiting':
        return c.swarmLanesStateWaiting;
      case 'failed':
        return c.swarmLanesStateFailed;
      case 'done':
      default:
        return c.swarmLanesStateDone;
    }
  }

  private openedTask(): SwarmLaneTask | null {
    if (this.openedTaskId === null || this.openedTaskId.length === 0) return null;
    for (let i = 0; i < this.lanes.tasks.length; i++) {
      if (this.lanes.tasks[i].id === this.openedTaskId) return this.lanes.tasks[i];
    }
    return null;
  }

  private needsYouSummaryText(): string {
    const c = this.copy();
    const n = this.lanes.needsYouCount;
    return fmtTemplate(n === 1 ? c.swarmLanesNeedsYouOne : c.swarmLanesNeedsYouOther, 'count', String(n));
  }

  aboutToAppear(): void {
    this.pause.setActive(this.hostForeground);
    this.syncPause();
    const id = this.approvalTapId(this.openedTask());
    if (id.length > 0) {
      this.secondTap.show(id, Date.now());
      this.scheduleCooldownRefresh(id);
    }
  }

  aboutToDisappear(): void {
    this.clearCooldownTimer();
    this.pause.dispose();
  }

  private clearCooldownTimer(): void {
    if (this.cooldownTimer !== -1) {
      clearTimeout(this.cooldownTimer);
      this.cooldownTimer = -1;
    }
  }

  private scheduleCooldownRefresh(id: string): void {
    this.clearCooldownTimer();
    const left = this.secondTap.remainingMs(id, Date.now());
    if (left > 0) {
      this.cooldownTimer = setTimeout((): void => {
        this.cooldownTimer = -1;
        this.tapCooldownTick++;
      }, left + 16);
    }
  }

  private isApproveCooling(task: SwarmLaneTask): boolean {
    const _tick = this.tapCooldownTick;
    void _tick;
    if (this.opensSession(task) || !this.askShownWhole(task)) return false;
    const tapId = this.approvalTapId(task);
    return tapId.length > 0 && this.secondTap.isCooling(tapId, Date.now());
  }

  private approvalTapId(task: SwarmLaneTask | null): string {
    const a = task?.approval;
    if (task === null || a === undefined) return '';
    return `${task.id}\u0001${a.sessionId}\u0001${a.entryId}\u0001${a.requestId ?? ''}`;
  }

  private onLanesChanged(): void {
    this.syncShownApproval();
    this.scheduleCanvasRedraw();
  }

  private syncShownApproval(): void {
    this.syncPause();
    const id = this.approvalTapId(this.openedTask());
    if (id.length > 0) {
      this.secondTap.show(id, Date.now());
      const left = this.secondTap.remainingMs(id, Date.now());
      if (left > 0) this.scheduleCooldownRefresh(id);
      else this.clearCooldownTimer();
      this.tapCooldownTick++;
    }
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
  }

  private askedOfTask(task: SwarmLaneTask | null): AskedRequest | undefined {
    if (task === null || task.status !== 'waiting') return undefined;
    const reqId = task.approval?.requestId ?? '';
    return {
      key: `${this.askKey(task)}\n${reqId}`,
      answers: reqId.length > 0 ? [reqId] : [],
    };
  }

  private syncPause(): void {
    this.pause.show(this.askedOfTask(this.openedTask()));
  }

  scheduleCanvasRedraw(): void {
    setTimeout((): void => this.drawTrackBackdrop(), 16);
  }

  private drawTrackBackdrop(): void {
    if (!this.canvasReady) return;
    const ctx = this.canvasCtx;
    const tw = this.trackWidth();
    const th = this.lanesTotalHeight();
    const vp = (v: number): number => this.getUIContext().vp2px(v);
    const wPx = vp(tw);
    const hPx = vp(th);

    ctx.resetTransform();
    ctx.clearRect(0, 0, wPx, hPx);

    // 1. Subtle horizontal row separators
    ctx.strokeStyle = this.isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.055)';
    ctx.lineWidth = vp(0.75);
    ctx.setLineDash([]);
    for (let row = 1; row < this.lanes.agents.length; row++) {
      const y = vp(row * LANE_ROW_HEIGHT);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(wPx, y);
      ctx.stroke();
    }

    // 2. Vertical dashed time tick gridlines
    const ticks = this.timeTicks();
    ctx.strokeStyle = this.isDark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(0, 0, 0, 0.06)';
    ctx.lineWidth = vp(0.75);
    ctx.setLineDash([vp(2.5), vp(3.5)]);
    for (let i = 0; i < ticks.length; i++) {
      const x = vp(ticks[i].x);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, hPx);
      ctx.stroke();
    }

    // 3. Hand-off cubic Bezier curves between blocks
    const blocks = this.positionedBlocks();
    const blockById = new Map<string, PositionedBlock>();
    for (let i = 0; i < blocks.length; i++) {
      blockById.set(blocks[i].task.id, blocks[i]);
    }

    ctx.lineWidth = vp(1.1);
    ctx.setLineDash([vp(3), vp(3)]);
    for (let i = 0; i < blocks.length; i++) {
      const from = blocks[i];
      const rawTargets = from.task.handoffTo;
      if (rawTargets === undefined) continue;
      const targets: string[] = Array.isArray(rawTargets) ? rawTargets : [rawTargets];
      const x1 = vp(from.left + from.width);
      const y1 = vp(from.laneIndex * LANE_ROW_HEIGHT + LANE_ROW_HEIGHT / 2);

      for (let t = 0; t < targets.length; t++) {
        const to = blockById.get(targets[t]);
        if (to === undefined) continue;
        const x2 = vp(to.left);
        const y2 = vp(to.laneIndex * LANE_ROW_HEIGHT + LANE_ROW_HEIGHT / 2);
        const focused = this.focusAgent === null ||
          this.focusAgent === from.task.agentId ||
          this.focusAgent === to.task.agentId;
        ctx.strokeStyle = this.isDark
          ? (focused ? 'rgba(255, 255, 255, 0.24)' : 'rgba(255, 255, 255, 0.07)')
          : (focused ? 'rgba(0, 0, 0, 0.22)' : 'rgba(0, 0, 0, 0.06)');

        const dx = Math.max(vp(14), Math.min(vp(42), Math.abs(x2 - x1) * 0.45 + vp(12)));
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.bezierCurveTo(x1 + dx, y1, x2 - dx, y2, x2, y2);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
  }

  private openedTaskList(): SwarmLaneTask[] {
    const task = this.openedTask();
    return task !== null ? [task] : [];
  }

  @Builder
  private HeaderSummaryBits() {
    Row({ space: 8 }) {
      if (this.lanes.workingCount > 0) {
        Text(fmtTemplate(this.copy().swarmLanesRunning, 'count', String(this.lanes.workingCount)))
          .fontSize(11.5)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.att)
          .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
          .borderRadius(999)
          .backgroundColor(this.palette.attTint)
          .maxLines(1);
      }

      if (this.lanes.needsYouCount > 0) {
        Text(this.needsYouSummaryText())
          .fontSize(11.5)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.att)
          .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
          .borderRadius(999)
          .backgroundColor(this.palette.attTint)
          .maxLines(1);
      }

      if (this.lanes.workingCount === 0 && this.lanes.needsYouCount === 0) {
        Text(this.copy().swarmLanesDone)
          .fontSize(11.5)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ok)
          .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
          .borderRadius(999)
          .backgroundColor(this.palette.successTint)
          .maxLines(1);
      }
    }
    .alignItems(VerticalAlign.Center);
  }

  private askKey(task: SwarmLaneTask): string {
    return JSON.stringify([task.id, this.approvalTapId(task), task.ask ?? '']);
  }

  /** The session has to be opened to answer, because the request cannot be allowed from here. */
  private opensSession(task: SwarmLaneTask): boolean {
    const id = task.approval?.approveOptionId;
    return id === undefined || id === null || id.length === 0;
  }

  private askShownWhole(task: SwarmLaneTask): boolean {
    return textShownWhole(task.ask ?? '', this.openedAsk === this.askKey(task));
  }

  private setAskOpen(task: SwarmLaneTask, open: boolean): void {
    const key = this.askKey(task);
    const wasOpen = this.openedAsk === key;
    this.openedAsk = open ? key : '';
    if (open && !wasOpen) {
      this.pause.reveal();
      const tapId = this.approvalTapId(task);
      if (tapId.length > 0) { this.secondTap.appear(tapId, Date.now()); this.scheduleCooldownRefresh(tapId); this.tapCooldownTick++; }
    }
  }

  private titleRepeatsAsk(task: SwarmLaneTask): boolean {
    const ask = task.approval?.shownAsk ?? task.ask ?? '';
    return ask.length > 0 && (ask === task.title || ask.startsWith(`${task.title}\n`));
  }

  private approveLabel(task: SwarmLaneTask): string {
    if (this.opensSession(task)) return requestStrings(this.language).open;
    return this.askShownWhole(task) ? this.copy().swarmLanesApprove : requestStrings(this.language).targetOpen;
  }

  @Builder
  private BlockPopover(task: SwarmLaneTask) {
    if (task.status === 'waiting') {
      // Approval popover matching the desktop light/dark card with Reject / Approve buttons
      Column({ space: 6 }) {
        Row({ space: 8 }) {
          if (this.titleRepeatsAsk(task)) {
            Text(visibleText(task.approval?.memberName ?? task.agentId))
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor(this.approvalPalette().ink)
              .layoutWeight(1)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          } else {
            // However long a command is, the answers stay below it.
            Scroll() {
              Column({ space: 6 }) {
                Text(visibleText(task.title))
                  .fontSize(13.5)
                  .fontWeight(600)
                  .fontColor(this.approvalPalette().ink)
                  .width('100%');
              }
              .width('100%');
            }
            .layoutWeight(1)
            .constraintSize({ maxHeight: 120 })
            .scrollBar(BarState.On);
          }
          Text('\u00d7')
            .fontSize(16)
            .fontColor(this.approvalPalette().ink3)
            .padding({ left: 6, right: 2 })
            .onClick((): void => this.onSelectTask(null));
        }
        .width('100%')
        .alignItems(VerticalAlign.Top);

        if (task.ask !== undefined && task.ask.length > 0) {
          Scroll() {
            ExpandableCode({
              content: task.ask,
              displayContent: task.approval?.shownAsk ?? '',
              open: this.openedAsk === this.askKey(task),
              palette: this.approvalPalette(),
              lang: this.language,
              onOpenChange: (open: boolean): void => this.setAskOpen(task, open),
            });
          }
          .width('100%')
          .constraintSize({ maxHeight: 220 })
          .align(Alignment.Top)
          .scrollBar(BarState.On);
        }

        Row({ space: 8 }) {
          Blank().layoutWeight(1);

          Text(this.copy().swarmLanesReject)
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().ink)
            .height(30)
            .padding({ left: 12, right: 12 })
            .textAlign(TextAlign.Center)
            .borderRadius(7)
            .backgroundColor(this.approvalPalette().card)
            .border({ width: 0.75, color: this.approvalPalette().line })
            .opacity(this.decidingTaskId === task.id || this.answersWait ? ANSWER_WAIT_OPACITY : 1)
            .enabled(this.decidingTaskId !== task.id && !this.answersWait)
            .onClick((): void => {
              if (this.answersWait) return;
              this.onReject(task);
            });

          Text(this.approveLabel(task))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().onFill)
            .height(30)
            .padding({ left: 14, right: 14 })
            .textAlign(TextAlign.Center)
            .borderRadius(7)
            .backgroundColor(this.approvalPalette().inkFill)
            .opacity(this.decidingTaskId === task.id || this.isApproveCooling(task) || this.answersWait ? ANSWER_WAIT_OPACITY : 1)
            .enabled(this.decidingTaskId !== task.id && !this.isApproveCooling(task) && !this.answersWait)
            .onClick((): void => {
              if (this.answersWait) return;
              if (this.opensSession(task)) {
                this.onApprove(task);
              } else if (this.askShownWhole(task)) {
                const tapId = this.approvalTapId(task);
                if (tapId.length > 0 && this.secondTap.drops(tapId, Date.now())) return;
                this.onApprove(task);
              } else {
                this.setAskOpen(task, true);
              }
            });
        }
        .width('100%')
        .padding({ top: 4 });
      }
      .id(`swarm-approval-popover-${task.agentId}`)
      .width('100%')
      .constraintSize({ maxWidth: 340 })
      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .borderRadius(12)
      .backgroundColor(this.approvalPalette().raised)
      .border({ width: 0.75, color: this.approvalPalette().line })
      .shadow({ radius: 18, color: this.isDark ? '#70000000' : '#26000000', offsetY: 6 })
      .alignItems(HorizontalAlign.Start);
    } else {
      // Dark-in-light / light-in-dark detail tooltip with full title, summary lines, and "Show messages"
      Column({ space: 6 }) {
        Row({ space: 6 }) {
          Text(`${task.agentId} \u00b7 ${this.statusLabel(task.status)} \u00b7 ${formatSwarmDuration((task.end ?? this.lanes.now) - task.start)}`)
            .fontSize(11.5)
            .fontColor(this.isDark ? '#80000000' : '#99FFFFFF')
            .layoutWeight(1);
          Text('\u00d7')
            .fontSize(15)
            .fontColor(this.isDark ? '#80000000' : '#99FFFFFF')
            .padding({ left: 6, right: 2 })
            .onClick((): void => this.onSelectTask(null));
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Text(visibleText(task.title))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .lineHeight(18)
          .fontColor(this.isDark ? '#141416' : '#FFFFFF')
          .width('100%');

        if (task.summary !== undefined && task.summary.length > 0) {
          Column({ space: 3 }) {
            ForEach(task.summary, (line: string, idx: number) => {
              Row({ space: 6 }) {
                Text('\u2022')
                  .fontSize(11.5)
                  .fontColor(this.isDark ? '#70000000' : '#80FFFFFF');
                Text(visibleText(line))
                  .fontSize(12)
                  .lineHeight(16.5)
                  .fontColor(this.isDark ? '#CC000000' : '#D9FFFFFF')
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top);
            }, (line: string, idx: number): string => `${task.id}:s:${idx}`);
          }
          .width('100%');
        }

        Text(this.copy().swarmLanesShowMessages)
          .fontSize(12.5)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.isDark ? '#141416' : '#FFFFFF')
          .decoration({
            type: TextDecorationType.Underline,
            color: this.isDark ? '#50000000' : '#66FFFFFF',
          })
          .padding({ top: 3, bottom: 2 })
          .onClick((): void => this.onShowMessages(task.agentId));
      }
      .id(`swarm-block-popover-${task.id}`)
      .width('100%')
      .constraintSize({ maxWidth: 320 })
      .padding({ left: 13, right: 13, top: 10, bottom: 10 })
      .borderRadius(10)
      .backgroundColor(this.isDark ? '#F2FAFAFA' : '#EE1C1C20')
      .shadow({ radius: 18, color: this.isDark ? '#66000000' : '#2E000000', offsetY: 6 })
      .alignItems(HorizontalAlign.Start);
    }
  }

  build() {
    Column({ space: 0 }) {
      // Card Header: Swarm title + live counts ("N running", "N needs you", or "Done") + "Last Nm"
      if (this.isNarrow()) {
        Column({ space: 5 }) {
          Row({ space: 8 }) {
            Text(visibleText(this.title.length > 0 ? this.title : this.copy().swarmUntitled))
              .fontSize(13.5)
              .fontWeight(600)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);

            Text(fmtTemplate(this.copy().swarmLanesLastWindow, 'window', formatSwarmDuration(this.spanMs)))
              .fontSize(11)
              .fontColor(this.palette.ink3)
              .padding({ left: 7, right: 7, top: 3, bottom: 3 })
              .borderRadius(6)
              .backgroundColor(this.palette.subtle)
              .flexShrink(0);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          this.HeaderSummaryBits();
        }
        .width('100%')
        .padding({ left: 14, right: 12, top: 10, bottom: 9 })
        .alignItems(HorizontalAlign.Start);
      } else {
        Row({ space: 10 }) {
          Text(visibleText(this.title.length > 0 ? this.title : this.copy().swarmUntitled))
            .fontSize(13.5)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1);

          this.HeaderSummaryBits();

          Blank().layoutWeight(1);

          Text(fmtTemplate(this.copy().swarmLanesLastWindow, 'window', formatSwarmDuration(this.spanMs)))
            .fontSize(11)
            .fontColor(this.palette.ink3)
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .borderRadius(6)
            .backgroundColor(this.palette.subtle)
            .flexShrink(0);
        }
        .width('100%')
        .padding({ left: 14, right: 12, top: 11, bottom: 10 })
        .alignItems(VerticalAlign.Center);
      }

      Divider().color(this.palette.lineSubtle);

      // Time Axis Row: ticks + right-edge "now" badge
      Row({ space: 0 }) {
        Blank().width(this.nameColWidth() + TRACK_PAD_LEFT);

        Stack({ alignContent: Alignment.Start }) {
          ForEach(this.timeTicks(), (tick: TimeTick) => {
            Text(tick.label)
              .fontSize(10.5)
              .fontColor(this.palette.faint)
              .position({ x: Math.max(0, tick.x - 14), y: 4 });
          }, (tick: TimeTick): string => `${tick.key}:${Math.round(tick.x)}`);

          Row() {
            Blank().layoutWeight(1);
            Text(this.copy().swarmLanesNow)
              .fontSize(10)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.blockStyle('running').fg)
              .padding({ left: 5, right: 5, top: 1.5, bottom: 1.5 })
              .borderRadius(4)
              .backgroundColor(this.blockStyle('running').bg);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .width(this.trackWidth())
        .height(22);
      }
      .width('100%')
      .padding({ right: TRACK_PAD_RIGHT, top: 3, bottom: 2 });

      // Main Lanes Grid: left member column + right timeline tracks with handoff curves
      Row({ space: 0 }) {
        // Left Column (48 vp phone / 180 vp medium / 200 vp wide)
        Column({ space: 0 }) {
          ForEach(this.lanes.agents, (agent: SwarmLaneAgent) => {
            Row({ space: 9 }) {
              SwarmMemberMark({
                name: agent.name,
                colorKey: agent.colorKey,
                markSize: 24,
                isDark: this.isDark,
              });

              if (!this.isNarrow()) {
                Column({ space: 1 }) {
                  Row({ space: 5 }) {
                    Text(visibleText(agent.name))
                      .fontSize(13)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .flexShrink(1);

                    if (this.isWide()) {
                      if (this.agentStateKind(agent.id) === 'waiting') {
                        Text(this.copy().swarmLanesNeedsYouTag)
                          .fontSize(10)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.blockStyle('waiting').fg)
                          .padding({ left: 5, right: 5, top: 1.5, bottom: 1.5 })
                          .borderRadius(4)
                          .backgroundColor(this.blockStyle('waiting').bg)
                          .flexShrink(0);
                      } else if (this.agentStateKind(agent.id) === 'idle') {
                        Text(this.copy().swarmLanesIdle)
                          .fontSize(10)
                          .fontColor(this.palette.ink3)
                          .padding({ left: 5, right: 5, top: 1.5, bottom: 1.5 })
                          .borderRadius(4)
                          .backgroundColor(this.palette.subtle)
                          .flexShrink(0);
                      }
                    }
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Center);

                  if (this.modelOf(agent) !== undefined) {
                    ModelNameLine({
                      words: this.modelOf(agent)!.words,
                      note: this.modelOf(agent)!.effort,
                      textSize: 11,
                      nameColor: this.palette.ink2,
                      originColor: this.palette.ink3,
                    });
                  }
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
              }
            }
            .width(this.nameColWidth())
            .height(LANE_ROW_HEIGHT)
            .padding({ left: this.isNarrow() ? 12 : 14, right: this.isNarrow() ? 12 : 8 })
            .justifyContent(this.isNarrow() ? FlexAlign.Center : FlexAlign.Start)
            .alignItems(VerticalAlign.Center)
            .opacity(this.focusAgent !== null && this.focusAgent !== agent.id ? 0.32 : 1)
            .onClick((): void => {
              this.onSelectTask(null);
              this.onFocusAgent(this.focusAgent === agent.id ? null : agent.id);
            });
          }, (agent: SwarmLaneAgent): string => this.laneKey(agent));
        }
        .width(this.nameColWidth());

        // Right Timeline Track Stack (gridlines + handoff curves Canvas + interactive 48 vp rows)
        Stack({ alignContent: Alignment.TopStart }) {
          Canvas(this.canvasCtx)
            .width(this.trackWidth())
            .height(this.lanesTotalHeight())
            .hitTestBehavior(HitTestMode.None)
            .onReady((): void => {
              this.canvasReady = true;
              this.drawTrackBackdrop();
            });

          Column({ space: 0 }) {
            ForEach(this.lanes.agents, (agent: SwarmLaneAgent) => {
              Stack({ alignContent: Alignment.TopStart }) {
                ForEach(
                  this.blocksForAgent(agent.id, this.positionedBlocks()),
                  (pb: PositionedBlock) => {
                    Row({ space: 4 }) {
                      if (pb.width >= MIN_TITLE_BLOCK_WIDTH) {
                        Text(visibleText(pb.task.title))
                          .fontSize(11.5)
                          .fontWeight(pb.task.status === 'running' || pb.task.status === 'waiting' ? FontWeight.Medium : FontWeight.Normal)
                          .fontColor(this.blockStyle(pb.task.status).fg)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                          .layoutWeight(1);
                      }

                      if (pb.task.status === 'waiting') {
                        Row({ space: 3 }) {
                          Text('\u25b2')
                            .fontSize(8.5)
                            .fontColor(this.blockStyle('waiting').fg);
                          if (pb.width >= 120) {
                            Text(this.copy().swarmLanesNeedsYouTag)
                              .fontSize(10.5)
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.blockStyle('waiting').fg)
                              .maxLines(1);
                          }
                        }
                        .padding({ left: 5, right: 5, top: 2, bottom: 2 })
                        .borderRadius(4)
                        .backgroundColor(this.isDark ? '#1AFFFFFF' : '#73FFFFFF')
                        .alignItems(VerticalAlign.Center)
                        .flexShrink(0);
                      }
                    }
                    .id(`swarm-block-${pb.task.id}`)
                    .width(pb.width)
                    .height(BLOCK_HEIGHT)
                    .padding({
                      left: pb.width >= MIN_TITLE_BLOCK_WIDTH ? 8 : 4,
                      right: pb.task.status === 'waiting' ? 5 : (pb.width >= MIN_TITLE_BLOCK_WIDTH ? 8 : 4),
                    })
                    .borderRadius(BLOCK_RADIUS)
                    .backgroundColor(this.blockStyle(pb.task.status).bg)
                    .border({
                      width: {
                        left: this.openedTaskId === pb.task.id ? 1 : 0,
                        top: this.openedTaskId === pb.task.id ? 1 : 0,
                        bottom: this.openedTaskId === pb.task.id ? 1 : 0,
                        right: pb.task.status === 'running' ? 2 : (this.openedTaskId === pb.task.id ? 1 : 0),
                      },
                      color: pb.task.status === 'running'
                        ? this.blockStyle('running').edge
                        : (this.openedTaskId === pb.task.id ? this.blockStyle(pb.task.status).fg : Color.Transparent),
                    })
                    .alignItems(VerticalAlign.Center)
                    .opacity(pb.clippedLeft && pb.width < 28 ? 0.72 : 1)
                    .position({ x: pb.left, y: BLOCK_TOP })
                    .onClick((): void => {
                      const nextId = this.openedTaskId === pb.task.id ? null : pb.task.id;
                      if (nextId !== null) {
                        const tapId = this.approvalTapId(pb.task);
                        if (tapId.length > 0) { this.secondTap.choose(tapId); this.clearCooldownTimer(); }
                      }
                      this.onSelectTask(nextId);
                    });
                  },
                  (pb: PositionedBlock): string =>
                    `${pb.task.id}:${pb.task.status}:${Math.round(pb.left)}:${Math.round(pb.width)}:${this.openedTaskId === pb.task.id ? 1 : 0}`,
                );
              }
              .width(this.trackWidth())
              .height(LANE_ROW_HEIGHT)
              .opacity(this.focusAgent !== null && this.focusAgent !== agent.id ? 0.32 : 1);
            }, (a: SwarmLaneAgent): string => `track:${a.id}:${this.focusAgent === a.id ? 1 : 0}:${Math.round(this.trackWidth())}`);
          }
          .width(this.trackWidth())
          .height(this.lanesTotalHeight());
        }
        .width(this.trackWidth())
        .height(this.lanesTotalHeight())
        .margin({ left: TRACK_PAD_LEFT, right: TRACK_PAD_RIGHT });
      }
      .width('100%')
      .padding({ bottom: 4 });

      // Interactive Popover for the selected block (approval decision or detail tooltip)
      if (this.openedTaskList().length > 0) {
        ForEach(this.openedTaskList(), (task: SwarmLaneTask) => {
          Column() {
            this.BlockPopover(task);
          }
          .width('100%')
          .padding({ left: 12, right: 12, top: 2, bottom: 12 })
          .alignItems(task.status === 'waiting' ? HorizontalAlign.End : HorizontalAlign.Center);
        }, (task: SwarmLaneTask): string =>
          swarmLanePopoverKey(task, this.askKey(task), this.decidingTaskId === task.id, this.language ?? ''));
      }
    }
    .id('swarm-lanes-card')
    .width('100%')
    .borderRadius(14)
    .backgroundColor(this.palette.card)
    .border({ width: 0.75, color: this.palette.line })
    .clip(true)
    .onAreaChange((_oldArea: Area, newArea: Area): void => {
      const w = Math.round(Number(newArea.width));
      if (w > 0 && Math.abs(w - this.cardWidthVp) > 1) {
        this.cardWidthVp = w;
        this.onWidthChange(w);
        this.scheduleCanvasRedraw();
      }
    });
  }
}
