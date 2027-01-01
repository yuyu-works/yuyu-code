// Expandable workflow task and session tree rows, ported 1:1 from Kettu for iOS
// TaskRows.swift, TreeRows.swift, and HomeRows.swift.

import { pasteboard } from '@kit.BasicServicesKit';
import { common } from '@kit.AbilityKit';
import {
  computeStepDurationMs,
  effectiveSessionPinScope,
  latestStepNeed,
  latestStepRound,
  rawSessionIdOf,
  resumeCommandOf,
  startedTaskSteps,
  stepSessionKey,
  waitingOnBackgroundText,
  workflowLocaleName,
  workflowSourceId,
  workflowStepAt,
  workflowStepName,
} from '@yuyu/kit';
import type {
  HomeChild,
  HomeNode,
  PullRequestRef,
  RunningWork,
  SessionSummary,
  TaskStepSummary,
  TaskSummary,
  TaskViewSummary,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import type { SwarmSidebarMember } from '../state/SwarmProtocol';
import { relativeTimeText } from '../theme/BotV2Strings';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { sessionReasonText } from './RequestCopy';
import { BackgroundWait } from './BackgroundWait';
import type { ThemePalette } from '../theme/Palette';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { YuyuType, MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { fill, returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import { asksToStart } from '../yuyu/YuyuWorkflowSuggestion';
import { sourceRowLine, workflowNeed, workflowRingStates, workflowRowLine } from '../yuyu/YuyuWorkflowWords';
import type { WorkflowLine } from '../yuyu/YuyuWorkflowWords';
import { AgentBubble } from './AgentMark';
import { YuyuIcon } from './YuyuIcon';
import { ProjectIconMark } from './ProjectIconMark';
import { archiveSessionWithPinUndo } from './PinPlaceSheet';
import { SubagentCountBadge } from './SubagentRows';
import { SwarmSidebarMemberRows } from './SwarmMarks';
import { TaskMark } from './TaskRing';
import { TurnDots } from './TurnDots';
import { WorkflowLineText, WorkflowUnfold } from './WorkflowCardParts';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from './Scrim';

// Tree layout metrics (vp) aligned with iOS TreeMetrics and HarmonyOS row padding.
const PARENT_LEAD_PAD: number = 22;
const PARENT_TOP_PAD: number = 11;
const PARENT_BUBBLE_SIZE: number = 34;
const PARENT_TITLE_GAP: number = 12;
const RAIL_X: number = PARENT_LEAD_PAD + PARENT_BUBBLE_SIZE / 2; // 39vp
const PARENT_MARK_BOTTOM: number = PARENT_TOP_PAD + PARENT_BUBBLE_SIZE; // 45vp
const CHILD_INDENT: number = PARENT_LEAD_PAD + PARENT_BUBBLE_SIZE + PARENT_TITLE_GAP; // 68vp
const CHILD_STEP: number = 31;
const CHILD_MARK_SIZE: number = 24;
const CHILD_PAD_V: number = 6;
const CHILD_ARM_Y: number = CHILD_PAD_V + CHILD_MARK_SIZE / 2; // 18vp

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function fmt(template: string, n: number): string {
  return template.replace('%d', `${n}`);
}

export function formatClockTime(epochMs: number, strings: YuyuStrings): string {
  if (epochMs <= 0) return '';
  const date = new Date(epochMs);
  const now = new Date();
  if (date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()) {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()) {
    return strings.homeYesterday;
  }
  if (strings.localeCode.startsWith('zh')) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export function formatElapsedUnits(seconds: number, localeCode: string): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (localeCode.startsWith('zh')) {
    if (h > 0) return m > 0 ? `${h}小时${m}分钟` : `${h}小时`;
    if (m > 0) return s > 0 ? `${m}分钟${s}秒` : `${m}分钟`;
    return `${s}秒`;
  }
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  return `${s}s`;
}

function formatShortRelative(epochMs: number, nowMs: number, strings: YuyuStrings): string {
  const diffSec = Math.max(0, Math.floor((nowMs - epochMs) / 1000));
  if (diffSec < 60) return strings.homeNow;
  if (diffSec < 3600) return fmt(strings.homeMinutes, Math.floor(diffSec / 60));
  if (diffSec < 86400) return fmt(strings.homeHoursAgo, Math.floor(diffSec / 3600));
  return fmt(strings.homeDays, Math.floor(diffSec / 86400));
}

function prColor(pr: PullRequestRef, palette: ThemePalette): string {
  if (pr.state === 'merged') return palette.violet;
  if (pr.state === 'closed') return palette.dangerStrong;
  if (pr.state === 'draft') return palette.ink3;
  return palette.ok;
}

function stepStatesKey(steps: TaskStepSummary[]): string {
  const parts: string[] = [];
  for (let i = 0; i < steps.length; i++) {
    parts.push(steps[i].heldByUser !== undefined ? 'waiting' : steps[i].state);
  }
  return parts.join(',');
}

/** Compact fingerprint of a HomeNode so ForEach refreshes when host data updates while keeping fold state stable. */
export function homeNodeKey(node: HomeNode, view?: TaskViewSummary): string {
  const childParts: string[] = [];
  for (let i = 0; i < node.children.length; i++) {
    const c = node.children[i];
    const stepState = c.step !== undefined ? `${c.step.state}:${c.step.heldByUser ?? ''}:${c.step.rounds}:${c.step.endedAt ?? 0}` : '';
    const sessState = c.session !== undefined ? `${c.session.phase}:${c.session.updatedAt}:${c.session.pendingRequestCount}` : '';
    childParts.push(`${c.id}=${stepState}/${sessState}/${c.placeLast ? 1 : 0}`);
  }
  if (node.kind === 'task' && node.task !== undefined) {
    const t = node.task;
    const viewSig = view !== undefined ? `${view.rounds.length}:${view.needs.length}:${view.workflow !== undefined ? 1 : 0}` : '';
    return `${node.id}|${t.updatedAt}|${t.status}|${t.unread ? 1 : 0}|${t.pinnedAt ?? 0}|${t.pinScope ?? ''}|${stepStatesKey(t.steps)}|${viewSig}|${childParts.join(',')}`;
  }
  const s = node.session;
  const subSig = node.subagents.map((sa: SessionSummary): string =>
    `${sa.id}:${sa.status ?? ''}:${sa.phase}:${sa.pendingRequestCount}`).join(',');
  return `${node.id}|${s?.updatedAt ?? 0}|${s?.phase ?? ''}|${s?.unread ? 1 : 0}|${s?.pinnedAt ?? 0}|${s?.pinScope ?? ''}|${s?.lastTurnReason ?? ''}|${s?.stillRunningSubagents ?? 0}|${subSig}|${childParts.join(',')}`;
}

/** How long ago a computer went out of reach, while it is. */
export function homeAway(store: AppStore, hostId: string, nowMs: number, language: AppLanguage): string | undefined {
  return store.isHostCutOff(hostId) ? relativeTimeText(store.hostOfflineSince[hostId], language, nowMs) : undefined;
}

/** What a row says of workflows: how its own goes, or what became of the one its conversation started. */
export function homeWorkflowLine(
  store: AppStore,
  node: HomeNode,
  nowMs: number,
  language: AppLanguage,
): WorkflowLine | undefined {
  const when = (at: number): string => relativeTimeText(store.onPhoneClock(node.hostId, at), language, nowMs);
  const task = node.task;
  if (task !== undefined) {
    // One that no conversation started shows what it changed once it is done.
    if (task.status === 'done' && workflowSourceId(task) === undefined) return undefined;
    return workflowRowLine(task, homeAway(store, node.hostId, nowMs, language), when(task.endedAt ?? task.updatedAt),
      language, store.taskViews[`${node.hostId}/${task.id}`]);
  }
  const session = node.session;
  if (session === undefined) return undefined;
  const asks = node.needsYou && asksToStart(store.pendingAsksBySession[session.id]?.requests);
  return sourceRowLine(session, store.tasks, asks ? 'asks' : node.needsYou || node.running ? 'busy' : 'quiet', when, language);
}

interface ChildRenderState {
  kind: 'asks' | 'running' | 'background' | 'done' | 'failed' | 'waiting' | 'needs_you' | 'stopped';
  since?: number;
  tookMs?: number;
  needLabel?: string;
}

function resolveChildState(
  child: HomeChild,
  node: HomeNode,
  view: TaskViewSummary | undefined,
  strings: YuyuStrings
): ChildRenderState {
  if (child.kind === 'session' && child.session !== undefined) {
    const s = child.session;
    if (s.phase === 'needs_you' || s.pendingRequestCount > 0) {
      return { kind: 'asks', since: s.updatedAt };
    }
    if (s.phase === 'error') {
      return { kind: 'failed' };
    }
    if (s.phase === 'running') {
      return { kind: 'running', since: s.startedAt ?? (s.origin === 'subagent' ? s.createdAt : undefined) };
    }
    if (s.phase === 'background') {
      return { kind: 'background' };
    }
    const took = s.createdAt !== undefined && s.updatedAt >= s.createdAt ? s.updatedAt - s.createdAt : undefined;
    return { kind: 'done', tookMs: took };
  }
  if (child.kind === 'step' && child.step !== undefined) {
    const step = child.step;
    if (node.task?.status === 'cancelled') {
      if (step.state === 'done') {
        return { kind: 'done', tookMs: computeStepDurationMs(step, view) };
      }
      return { kind: 'stopped' };
    }
    if (step.heldByUser !== undefined) {
      return { kind: 'waiting' };
    }
    const latest = latestStepRound(step.id, view);
    if ((child.session !== undefined && (child.session.phase === 'needs_you' || child.session.pendingRequestCount > 0)) ||
      latest?.asking === true) {
      return { kind: 'asks', since: child.session?.updatedAt ?? node.updatedAt };
    }
    if (step.state === 'running') {
      return { kind: 'running', since: latest?.startedAt ?? step.startedAt };
    }
    if (step.state === 'done') {
      return { kind: 'done', tookMs: computeStepDurationMs(step, view) };
    }
    if (step.state === 'error') {
      return { kind: 'failed' };
    }
    if (step.state === 'needs_you') {
      const need = latestStepNeed(step.id, view);
      let label = strings.taskNeedsYou;
      if (need !== undefined) {
        if (need.kind === 'review') label = strings.taskYourReview;
        else if (need.kind === 'person') label = strings.taskYourTurn;
        else if (need.kind === 'blocked') label = strings.taskCantStart;
      }
      return { kind: 'needs_you', needLabel: label };
    }
    return { kind: 'waiting' };
  }
  return { kind: 'waiting' };
}

@Component
export struct HomeTreeChildRow {
  @ObjectLink store: AppStore;
  @Prop node: HomeNode;
  @Prop child: HomeChild;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop hostOffline: boolean = false;
  @Prop nowMs: number = 0;
  onSelectSession: (sessionId: string) => void = () => {};
  @State rowHeight: number = CHILD_MARK_SIZE + CHILD_PAD_V * 2;

  private taskView(): TaskViewSummary | undefined {
    if (this.node.kind !== 'task' || this.node.task === undefined) return undefined;
    return this.store.taskViews[`${this.node.hostId}/${this.node.task.id}`];
  }

  private lead(): number {
    return CHILD_INDENT + (this.child.level - 1) * CHILD_STEP;
  }

  private runningSubagentCount(): number {
    let count = 0;
    for (let i = 0; i < this.child.subagents.length; i++) {
      if (this.child.subagents[i].phase === 'running') count += 1;
    }
    return count;
  }

  private childTitle(view: TaskViewSummary | undefined): string {
    if (this.child.kind === 'session' && this.child.session !== undefined) {
      return this.child.session.title;
    }
    if (this.child.kind === 'step' && this.child.step !== undefined) {
      return workflowStepName(view, this.child.step, this.strings.localeCode);
    }
    return '';
  }

  private stateColor(state: ChildRenderState): string {
    if (state.kind === 'asks') return this.palette.att;
    if (state.kind === 'needs_you') return this.palette.att;
    if (state.kind === 'done') return this.palette.success;
    if (state.kind === 'failed') return this.palette.dangerStrong;
    return this.palette.ink3;
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      // Tree connector lines (level 1 from parent rail, level 2 from first-level child mark).
      if (this.child.level === 1) {
        Column()
          .width(1)
          .height(this.child.placeLast ? CHILD_ARM_Y : this.rowHeight)
          .backgroundColor(this.palette.lineStrong)
          .position({ x: RAIL_X - 0.5, y: 0 })
          .hitTestBehavior(HitTestMode.None);
        Row()
          .width(Math.max(4, this.lead() - 6 - (RAIL_X - 0.5)))
          .height(1)
          .backgroundColor(this.palette.lineStrong)
          .position({ x: RAIL_X - 0.5, y: CHILD_ARM_Y - 0.5 })
          .hitTestBehavior(HitTestMode.None);
      } else {
        if (!this.child.placeOuterLast) {
          Column()
            .width(1)
            .height(this.rowHeight)
            .backgroundColor(this.palette.lineStrong)
            .position({ x: RAIL_X - 0.5, y: 0 })
            .hitTestBehavior(HitTestMode.None);
        }
        Column()
          .width(1)
          .height((this.child.placeLast ? CHILD_ARM_Y : this.rowHeight) + (this.child.placeFirst ? CHILD_PAD_V : 0))
          .backgroundColor(this.palette.lineStrong)
          .position({ x: CHILD_INDENT + CHILD_MARK_SIZE / 2 - 0.5, y: this.child.placeFirst ? -CHILD_PAD_V : 0 })
          .hitTestBehavior(HitTestMode.None);
        Row()
          .width(Math.max(4, this.lead() - 6 - (CHILD_INDENT + CHILD_MARK_SIZE / 2 - 0.5)))
          .height(1)
          .backgroundColor(this.palette.lineStrong)
          .position({ x: CHILD_INDENT + CHILD_MARK_SIZE / 2 - 0.5, y: CHILD_ARM_Y - 0.5 })
          .hitTestBehavior(HitTestMode.None);
      }

      // Row foreground content
      this.ChildContent();
    }
    .width('100%')
    .opacity(this.hostOffline ? 0.45 : 1)
    .backgroundColor(
      this.child.sessionId !== undefined && this.store.activeSessionId === this.child.sessionId
        ? this.palette.selected
        : Color.Transparent
    )
    .stateStyles({
      pressed: {
        .backgroundColor(this.palette.hover)
      },
    })
    .onClick(() => {
      if (this.child.sessionId !== undefined && this.child.sessionId.length > 0) {
        this.onSelectSession(this.child.sessionId);
      }
    });
  }

  @Builder
  private ChildContent() {
    Row({ space: 9 }) {
      // Child leading bubble mark (24vp)
      Stack({ alignContent: Alignment.Center }) {
        if (this.child.agentId !== undefined && this.child.agentId.length > 0) {
          AgentBubble({
            agentId: this.child.agentId,
            agentName: this.child.session?.agentName ?? this.child.agentId,
            isDark: this.isDark,
            bubbleColor: this.palette.subtle,
            ink: this.palette.ink,
            bubbleSize: CHILD_MARK_SIZE,
          });
        } else {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'user', iconSize: 13, tint: this.palette.ink2 });
          }
          .width(CHILD_MARK_SIZE)
          .height(CHILD_MARK_SIZE)
          .borderRadius(CHILD_MARK_SIZE / 2)
          .backgroundColor(this.palette.subtle);
        }

        if (this.child.waits || resolveChildState(this.child, this.node, this.taskView(), this.strings).kind === 'needs_you') {
          Column()
            .width(8)
            .height(8)
            .borderRadius(4)
            .backgroundColor(this.palette.attDot)
            .border({ width: 1.5, color: this.palette.app })
            .position({ x: CHILD_MARK_SIZE - 6, y: -2 });
        } else if (resolveChildState(this.child, this.node, this.taskView(), this.strings).kind === 'running') {
          Row() {
            TurnDots({
              phase: 'chase',
              color: this.palette.fox,
              dotGridSize: 8,
              reduceMotion: this.store.reduceMotion,
            });
          }
          .padding({ left: 3, right: 3, top: 2, bottom: 2 })
          .borderRadius(999)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .position({ x: CHILD_MARK_SIZE - 12, y: CHILD_MARK_SIZE - 9 });
        }
      }
      .width(CHILD_MARK_SIZE)
      .height(CHILD_MARK_SIZE);

      // Title + optional round label + optional subagent count + trailing status
      Row({ space: 6 }) {
        Row({ space: 6 }) {
          Text(this.childTitle(this.taskView()))
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(this.child.running || this.child.waits ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.palette.ink)
            .opacity(this.child.running || this.child.waits ? 1 : 0.88)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1);

          if (this.child.kind === 'step' && this.child.step !== undefined && this.child.step.rounds > 1) {
            Text(fmt(this.strings.taskRound, this.child.step.rounds))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.faint)
              .maxLines(1)
              .flexShrink(0);
          }

          if (this.child.sessionId !== undefined && this.child.sessionId.length > 0) {
            SubagentCountBadge({
              store: this.store,
              sessionId: this.child.sessionId,
              palette: this.palette,
              strings: this.strings,
              compact: true,
            });
          } else if (this.runningSubagentCount() > 0) {
            Row({ space: 3 }) {
              YuyuIcon({ icon: 'subagent', iconSize: 12, tint: this.palette.ink3 });
              Text(`${this.runningSubagentCount()}`)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2);
            }
            .padding({ left: 5, right: 6, top: 1, bottom: 1 })
            .height(18)
            .borderRadius(9)
            .backgroundColor(this.palette.subtle)
            .flexShrink(0);
          }
        }
        .layoutWeight(1)
        .alignItems(VerticalAlign.Center);

        this.TrailingState();
      }
      .layoutWeight(1)
      .constraintSize({ minHeight: CHILD_MARK_SIZE })
      .alignItems(VerticalAlign.Center);
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ left: this.lead(), right: 20, top: CHILD_PAD_V, bottom: CHILD_PAD_V })
    .onAreaChange((_oldArea: Area, newArea: Area) => {
      const h = Number(newArea.height);
      if (h > 0 && Math.abs(h - this.rowHeight) > 0.5) {
        this.rowHeight = h;
      }
    });
  }

  @Builder
  private TrailingState() {
    Row({ space: 5 }) {
      if (resolveChildState(this.child, this.node, this.taskView(), this.strings).kind === 'asks') {
        Text(this.strings.taskWaiting)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.att)
          .maxLines(1);
      } else if (resolveChildState(this.child, this.node, this.taskView(), this.strings).kind === 'running') {
        if (resolveChildState(this.child, this.node, this.taskView(), this.strings).since !== undefined) {
          Text(formatElapsedUnits(
            Math.max(0, (this.nowMs - this.store.onPhoneClock(this.node.hostId, resolveChildState(this.child, this.node, this.taskView(), this.strings).since ?? this.nowMs)) / 1000),
            this.strings.localeCode
          ))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1);
        }
      } else if (resolveChildState(this.child, this.node, this.taskView(), this.strings).kind === 'background') {
        BackgroundWait({
          palette: this.palette,
          language: this.strings.language,
          textSize: scaledFont(13, this.store.textSizeIndex),
          brief: true,
        });
      } else if (resolveChildState(this.child, this.node, this.taskView(), this.strings).kind === 'done') {
        YuyuIcon({ icon: 'check', iconSize: 12.5, tint: this.palette.success });
        if (resolveChildState(this.child, this.node, this.taskView(), this.strings).tookMs !== undefined) {
          Text(formatElapsedUnits(
            (resolveChildState(this.child, this.node, this.taskView(), this.strings).tookMs ?? 0) / 1000,
            this.strings.localeCode
          ))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.success)
            .maxLines(1);
        }
      } else if (resolveChildState(this.child, this.node, this.taskView(), this.strings).kind === 'failed') {
        YuyuIcon({ icon: 'alert-circle', iconSize: 13.5, tint: this.palette.dangerStrong });
        Text(this.strings.taskFailed)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.dangerStrong)
          .maxLines(1);
      } else if (resolveChildState(this.child, this.node, this.taskView(), this.strings).kind === 'needs_you') {
        Text(resolveChildState(this.child, this.node, this.taskView(), this.strings).needLabel ?? this.strings.taskNeedsYou)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.att)
          .maxLines(1);
      } else if (resolveChildState(this.child, this.node, this.taskView(), this.strings).kind === 'stopped') {
        YuyuIcon({ icon: 'stop-circle', iconSize: 13, tint: this.palette.faint });
        Text(returnCopy(this.strings.language).stopped)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1);
      } else {
        YuyuIcon({ icon: 'timer', iconSize: 13, tint: this.palette.faint });
        Text(this.strings.taskWaiting)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1);
      }
    }
    .alignItems(VerticalAlign.Center)
    .flexShrink(0);
  }
}

@Component
export struct HomeTaskNodeCard {
  @ObjectLink store: AppStore;
  @Prop node: HomeNode;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop nowMs: number = 0;
  onSelectSession: (sessionId: string) => void = () => {};
  onOpenTask?: (hostId: string, taskId: string) => void;
  @State parentRowHeight: number = 64;

  private task(): TaskSummary {
    return this.node.task!;
  }

  private taskView(): TaskViewSummary | undefined {
    return this.store.taskViews[`${this.node.hostId}/${this.task().id}`];
  }

  private isAway(): boolean {
    return this.store.isHostCutOff(this.node.hostId);
  }

  /** Once it ended, or while nobody knows how far it is, its steps are on its own page. */
  private unfolds(): boolean {
    return this.task().status === 'running' && !this.isAway() && this.node.children.length > 0;
  }

  private isOpen(): boolean {
    return this.unfolds() && (this.store.homeFolds[this.node.id] ?? this.node.opensByItself);
  }

  private line(): WorkflowLine | undefined {
    return homeWorkflowLine(this.store, this.node, this.nowMs, this.strings.language);
  }

  private isHostConnected(): boolean {
    return this.store.isHostConnected(this.node.hostId);
  }

  private childAsks(): boolean {
    const cancelled = this.task().status === 'cancelled';
    for (let i = 0; i < this.node.children.length; i++) {
      const c = this.node.children[i];
      if (cancelled && c.kind === 'step') continue;
      if (c.kind === 'step' && c.step !== undefined && c.step.state === 'needs_you' && c.step.heldByUser === undefined) return true;
      if (c.waits) return true;
    }
    return false;
  }

  private placeLabel(): string {
    return fill(returnCopy(this.strings.language).stepOf, 'at', String(workflowStepAt(this.task())),
      'total', String(this.task().steps.length));
  }

  private endedPullRequest(): PullRequestRef | undefined {
    const started = startedTaskSteps(this.task());
    for (let i = started.length - 1; i >= 0; i--) {
      const sid = started[i].sessionId;
      if (sid === undefined || sid.length === 0) continue;
      const summary = this.store.findSession(stepSessionKey(this.node.hostId, sid));
      if (summary?.pr !== undefined) return summary.pr;
    }
    return undefined;
  }

  private trailingTime(): string {
    const task = this.task();
    if (task.status !== 'running') {
      return formatClockTime(this.store.onPhoneClock(this.node.hostId, task.updatedAt), this.strings);
    }
    if (!this.isHostConnected()) return '';
    if (this.node.group === 'needs_you') {
      return formatShortRelative(this.store.onPhoneClock(this.node.hostId, task.updatedAt), this.nowMs, this.strings);
    }
    const seconds = Math.max(0, Math.floor((this.nowMs - this.store.onPhoneClock(this.node.hostId, task.createdAt)) / 1000));
    return seconds < 60
      ? fmt(this.strings.ovSecondsShort, seconds)
      : fmt(this.strings.homeMinutes, Math.floor(seconds / 60));
  }

  private toggleFold(): void {
    if (!this.unfolds()) return;
    if (this.store.reduceMotion) {
      this.store.toggleHomeNodeFold(this.node.id, this.node.opensByItself);
    } else {
      this.getUIContext().animateTo({ duration: 240, curve: Curve.EaseOut }, () => {
        this.store.toggleHomeNodeFold(this.node.id, this.node.opensByItself);
      });
    }
  }

  @Builder
  private Facts() {
    Row({ space: 10 }) {
      Row({ space: 4 }) {
        ProjectIconMark({
          icon: this.task().projectPath !== undefined
            ? this.store.projectIconFor(this.task().hostId, this.task().projectPath!) : undefined,
          markSize: 13,
          fallbackKind: this.task().projectName.length > 0 ? 'line' : 'dashed',
          repo: this.task().projectPath !== undefined
            ? this.store.projectIsRepo(this.task().hostId, this.task().projectPath!) : false,
          defaultIconTint: this.palette.ink3,
          palette: this.palette,
        });
        Text(this.task().projectName.length > 0 ? this.task().projectName : this.strings.homeNoProject)
          .fontSize(scaledFont(YuyuType.facts.size + 0.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1);
      }
      .flexShrink(1);

      if (this.endedPullRequest() !== undefined) {
        Row({ space: 3 }) {
          YuyuIcon({
            icon: this.endedPullRequest()!.state === 'merged' ? 'merge' : 'pr',
            iconSize: 13,
            tint: prColor(this.endedPullRequest()!, this.palette),
          });
          Text(`#${this.endedPullRequest()?.number ?? ''}`)
            .fontSize(scaledFont(YuyuType.facts.size + 0.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .maxLines(1);
        }
        .flexShrink(0);
      } else if (workflowLocaleName(this.taskView(), this.task(), this.strings.localeCode).length > 0) {
        Row({ space: 4 }) {
          YuyuIcon({ icon: 'flowchart', iconSize: 13, tint: this.palette.ink3 });
          Text(workflowLocaleName(this.taskView(), this.task(), this.strings.localeCode))
            .fontSize(scaledFont(YuyuType.facts.size + 0.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1);
        }
        .flexShrink(1);
      }
    }
    .layoutWeight(1)
    .alignItems(VerticalAlign.Center);
  }

  build() {
    Column() {
      // Parent workflow task row with a downward tree stub when expanded
      Stack({ alignContent: Alignment.TopStart }) {
        if (this.isOpen() && this.parentRowHeight > PARENT_MARK_BOTTOM + 2) {
          Column()
            .width(1)
            .height(this.parentRowHeight - (PARENT_MARK_BOTTOM + 2))
            .backgroundColor(this.palette.lineStrong)
            .position({ x: RAIL_X - 0.5, y: PARENT_MARK_BOTTOM + 2 })
            .hitTestBehavior(HitTestMode.None);
        }

        Row() {
          // Segmented progress ring mark with optional orange AskDot
          Stack({ alignContent: Alignment.TopEnd }) {
            TaskMark({
              statesKey: workflowRingStates(this.task(), this.isAway()),
              ended: this.task().status === 'dropped' || this.task().status === 'cancelled',
              bubbleSize: PARENT_BUBBLE_SIZE,
              bubbleColor: this.palette.subtle,
              okColor: this.palette.ok,
              foxColor: this.palette.fox,
              waitsColor: this.palette.attDot,
              dangerColor: this.palette.dangerStrong,
              trackColor: this.palette.ringTrack,
              offColor: this.palette.ringTrack,
              reduceMotion: this.store.reduceMotion,
            });
            if (this.node.needsYou && !this.isAway() && !(this.isOpen() && this.childAsks())) {
              Column()
                .width(10)
                .height(10)
                .borderRadius(5)
                .backgroundColor(this.palette.attDot)
                .border({ width: 2, color: this.palette.app })
                .offset({ x: 2, y: -2 });
            }
          }
          .width(PARENT_BUBBLE_SIZE)
          .height(PARENT_BUBBLE_SIZE);

          Column({ space: 4 }) {
            // Title line
            Row({ space: 6 }) {
              Text(this.task().title)
                .fontSize(scaledFont(16.5, this.store.textSizeIndex))
                .fontWeight(this.task().unread ? FontWeight.Bold : FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .wordBreak(WordBreak.BREAK_ALL)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              if (effectiveSessionPinScope(this.task().pinnedAt, this.task().pinScope) === 'project') {
                YuyuIcon({ icon: 'pin', iconSize: 12, tint: this.palette.faint });
              }
              if (this.task().unread) {
                Column().width(7).height(7).borderRadius(3.5).backgroundColor(this.palette.control);
              }
              if (this.trailingTime().length > 0) {
                Text(this.trailingTime())
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1);
              }
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            // How it goes, or what it was about once it is done, + optional host
            Row({ space: 8 }) {
              if (this.line() !== undefined) {
                Row() {
                  WorkflowLineText({
                    line: this.line()!, placed: !this.unfolds(), palette: this.palette,
                    textSizeIndex: this.store.textSizeIndex,
                  }).flexShrink(1);
                  if (this.unfolds()) {
                    WorkflowUnfold({
                      place: this.line()?.place ?? '', open: this.isOpen(), label: this.placeLabel(),
                      palette: this.palette, textSizeIndex: this.store.textSizeIndex,
                      onTap: (): void => this.toggleFold(),
                    });
                  }
                }
                .layoutWeight(1)
                .alignItems(VerticalAlign.Center);
                if (this.task().status === 'running' && !this.isAway() && workflowNeed(this.task()) === undefined) {
                  TurnDots({
                    phase: 'chase', color: this.palette.fox, dotGridSize: 12, reduceMotion: this.store.reduceMotion,
                  });
                }
              } else {
                this.Facts();
              }

              if (this.store.hosts.length > 1 && this.store.selectedHostId === null) {
                Text(this.node.hostName)
                  .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .constraintSize({ maxWidth: 112 })
                  .flexShrink(0);
              }
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          .margin({ left: PARENT_TITLE_GAP });
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        .padding({ left: PARENT_LEAD_PAD, right: 20, top: PARENT_TOP_PAD, bottom: 11 })
        .onAreaChange((_oldArea: Area, newArea: Area) => {
          const h = Number(newArea.height);
          if (h > 0 && Math.abs(h - this.parentRowHeight) > 0.5) {
            this.parentRowHeight = h;
          }
        });
      }
      .width('100%')
      .opacity(this.isHostConnected() ? 1 : 0.45)
      .backgroundColor(this.palette.app)
      .stateStyles({
        pressed: {
          .backgroundColor(this.palette.hover)
        },
      })
      .onClick(() => {
        if (this.onOpenTask !== undefined) {
          this.onOpenTask(this.node.hostId, this.task().id);
        } else {
          this.toggleFold();
        }
      });

      // Expanded workflow conversation group children
      if (this.isOpen()) {
        Column() {
          ForEach(this.node.children, (child: HomeChild) => {
            HomeTreeChildRow({
              store: this.store,
              node: this.node,
              child,
              palette: this.palette,
              strings: this.strings,
              isDark: this.isDark,
              hostOffline: !this.isHostConnected(),
              nowMs: this.nowMs,
              onSelectSession: this.onSelectSession,
            });
          }, (child: HomeChild) => `${child.id}:${child.step?.state ?? ''}:${child.step?.heldByUser ?? ''}:${child.step?.rounds ?? 0}:${child.step?.endedAt ?? 0}:${child.session?.phase ?? ''}:${child.session?.updatedAt ?? 0}:${child.placeLast ? 1 : 0}`);
        }
        .width('100%')
        .padding({ bottom: 6 });
      }
    }
    .width('100%');
  }
}

@Component
export struct HomeSessionNodeCard {
  @ObjectLink store: AppStore;
  @Prop node: HomeNode;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop nowMs: number = 0;
  onSelectSession: (sessionId: string) => void = () => {};
  onOpenTask?: (hostId: string, taskId: string) => void;
  @State parentRowHeight: number = 64;

  private session(): SessionSummary {
    return this.node.session!;
  }

  private isOpen(): boolean {
    const choice = this.store.homeFolds[this.node.id];
    return choice !== undefined ? choice : this.node.opensByItself;
  }

  private isHostConnected(): boolean {
    return this.store.isHostConnected(this.node.hostId);
  }

  private hasChildren(): boolean {
    return this.node.children.length > 0;
  }

  private line(): WorkflowLine | undefined {
    return homeWorkflowLine(this.store, this.node, this.nowMs, this.strings.language);
  }

  private activeSubagentCount(): number {
    const stats = this.store.subSessionStats(this.session().id);
    return stats !== undefined ? stats.running + stats.waiting : 0;
  }

  private swarmMembers(): SwarmSidebarMember[] {
    if (this.store.swarmRevision < 0) return [];
    return this.store.swarmSidebarMembersFor(this.session().id);
  }

  private openSwarmMember(member: SwarmSidebarMember): void {
    if (member.sessionId !== null && member.sessionId.indexOf('/') > 0) {
      this.onSelectSession(member.sessionId);
      return;
    }
    this.store.setSwarmFocus(this.session().id, member.name);
    this.onSelectSession(this.session().id);
  }

  private toggleFold(): void {
    if (!this.hasChildren()) return;
    if (this.store.reduceMotion) {
      this.store.toggleHomeNodeFold(this.node.id, this.node.opensByItself);
    } else {
      this.getUIContext().animateTo({ duration: 240, curve: Curve.EaseOut }, () => {
        this.store.toggleHomeNodeFold(this.node.id, this.node.opensByItself);
      });
    }
  }

  build() {
    Column() {
      Stack({ alignContent: Alignment.TopStart }) {
        if (this.hasChildren() && this.isOpen() && this.parentRowHeight > PARENT_MARK_BOTTOM + 2) {
          Column()
            .width(1)
            .height(this.parentRowHeight - (PARENT_MARK_BOTTOM + 2))
            .backgroundColor(this.palette.lineStrong)
            .position({ x: RAIL_X - 0.5, y: PARENT_MARK_BOTTOM + 2 })
            .hitTestBehavior(HitTestMode.None);
        }

        Row() {
          // Leading agent mark
          Stack({ alignContent: Alignment.BottomEnd }) {
            if (this.session().phase === 'error') {
              Stack() {
                YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.dangerStrong });
              }
              .width(PARENT_BUBBLE_SIZE)
              .height(PARENT_BUBBLE_SIZE)
              .borderRadius(PARENT_BUBBLE_SIZE / 2)
              .backgroundColor(this.palette.dangerTint);
            } else {
              AgentBubble({
                agentId: this.session().agentId,
                agentName: this.session().agentName,
                isDark: this.isDark,
                bubbleColor: this.palette.subtle,
                ink: this.palette.ink,
                bubbleSize: PARENT_BUBBLE_SIZE,
                accountColor: (this.node.needsYou && !this.isOpen()) || this.node.running
                  ? ''
                  : this.store.agentDotColor(this.session().hostId, this.session().agentId),
                dotRingColor: this.palette.app,
              });
            }
            if (this.node.needsYou && !this.isOpen()) {
              Column()
                .width(10)
                .height(10)
                .borderRadius(5)
                .backgroundColor(this.palette.attDot)
                .border({ width: 2, color: this.palette.app })
                .offset({ x: 2, y: 2 });
            } else if (this.node.running) {
              Row() {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.fox,
                  dotGridSize: 9,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              .padding({ left: 3.5, right: 3.5, top: 2.5, bottom: 2.5 })
              .borderRadius(999)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .offset({ x: 5, y: 3 });
            }
          }
          .width(PARENT_BUBBLE_SIZE)
          .height(PARENT_BUBBLE_SIZE);

          Column({ space: 4 }) {
            Row({ space: 6 }) {
              Text(this.session().title)
                .fontSize(scaledFont(16.5, this.store.textSizeIndex))
                .fontWeight(this.session().unread ? FontWeight.Bold : FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .wordBreak(WordBreak.BREAK_ALL)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              SubagentCountBadge({
                store: this.store,
                sessionId: this.session().id,
                palette: this.palette,
                strings: this.strings,
              });
              if (this.session().worktree !== undefined) {
                YuyuIcon({ icon: 'git-fork', iconSize: 12.5, tint: this.palette.faint });
              }
              if (this.store.isSessionMuted(this.session().id)) {
                YuyuIcon({ icon: 'bell-off', iconSize: 12.5, tint: this.palette.faint });
              }
              if (effectiveSessionPinScope(this.session().pinnedAt, this.session().pinScope) === 'project') {
                YuyuIcon({ icon: 'pin', iconSize: 12, tint: this.palette.faint });
              }
              if (this.session().unread) {
                Column().width(7).height(7).borderRadius(3.5).backgroundColor(this.palette.control);
              }
              Text(formatClockTime(this.store.onPhoneClock(this.node.hostId, this.session().updatedAt), this.strings))
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            if (this.line() !== undefined) {
              WorkflowLineText({
                line: this.line()!, palette: this.palette, textSizeIndex: this.store.textSizeIndex,
              });
            } else if (this.session().needsYouReason !== undefined && this.session().needsYouReason!.length > 0) {
              Text(sessionReasonText(this.session().needsYouReason!, this.strings.language))
                .fontSize(scaledFont(YuyuType.facts.size + 0.5, this.store.textSizeIndex))
                .fontColor(this.palette.att)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            } else {
              Row({ space: 8 }) {
                Row({ space: 10 }) {
                  Row({ space: 4 }) {
                    ProjectIconMark({
                      icon: this.session().scratch === true ? undefined
                        : this.store.projectIconFor(this.session().hostId, this.session().projectPath),
                      markSize: 13,
                      fallbackKind: this.session().projectName.length > 0 && this.session().scratch !== true ? 'line' : 'dashed',
                      repo: this.store.projectIsRepo(this.session().hostId, this.session().projectPath),
                      defaultIconTint: this.palette.ink3,
                      palette: this.palette,
                    });
                    Text(this.session().projectName.length > 0 && this.session().scratch !== true
                      ? this.session().projectName
                      : this.strings.homeNoProject)
                      .fontSize(scaledFont(YuyuType.facts.size + 0.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .flexShrink(1);
                  }
                  .flexShrink(1);

                  if (this.hasChildren() && !this.isOpen()) {
                    Row({ space: 3 }) {
                      YuyuIcon({ icon: 'subsession', iconSize: 13, tint: this.palette.faint });
                      Text(`${this.node.children.length}`)
                        .fontSize(scaledFont(YuyuType.facts.size + 0.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(1);
                    }
                    .flexShrink(0);
                  } else if (this.session().lastTurnReason === 'cancelled') {
                    Text(this.strings.taskCancelled)
                      .fontSize(scaledFont(YuyuType.facts.size + 0.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .flexShrink(0);
                  } else if (this.session().phase === 'background') {
                    BackgroundWait({
                      palette: this.palette,
                      language: this.strings.language,
                      textSize: scaledFont(YuyuType.facts.size + 0.5, this.store.textSizeIndex),
                    })
                      .flexShrink(0);
                  } else if (this.session().branch !== undefined && this.session().branch!.length > 0) {
                    Row({ space: 3 }) {
                      YuyuIcon({ icon: 'branch', iconSize: 13, tint: this.palette.ink3 });
                      Text(this.session().branch!)
                        .fontSize(scaledFont(YuyuType.facts.size + 0.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .flexShrink(1);
                    }
                    .flexShrink(1);
                  }

                  if (this.session().diffStat !== undefined) {
                    Row({ space: 3 }) {
                      Text(`+${this.session().diffStat?.added ?? 0}`)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.added);
                      Text(`-${this.session().diffStat?.removed ?? 0}`)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.removed);
                    }
                    .flexShrink(0);
                  }
                }
                .layoutWeight(1)
                .alignItems(VerticalAlign.Center);

                if (this.store.hosts.length > 1 && this.store.selectedHostId === null) {
                  Text(this.node.hostName)
                    .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .constraintSize({ maxWidth: 112 })
                    .flexShrink(0);
                }
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          .margin({ left: PARENT_TITLE_GAP });
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        .padding({ left: PARENT_LEAD_PAD, right: 20, top: PARENT_TOP_PAD, bottom: 11 })
        .onAreaChange((_oldArea: Area, newArea: Area) => {
          const h = Number(newArea.height);
          if (h > 0 && Math.abs(h - this.parentRowHeight) > 0.5) {
            this.parentRowHeight = h;
          }
        });

        // Fold chevron overlay when the session has sub-sessions; taps here fold/unfold without opening
        if (this.hasChildren()) {
          Stack({ alignContent: Alignment.TopStart }) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.faint });
            }
            .width(16)
            .height(PARENT_BUBBLE_SIZE)
            .margin({ left: 3, top: PARENT_TOP_PAD })
            .rotate({ angle: this.isOpen() ? 90 : 0 })
            .animation({ duration: this.store.reduceMotion ? 0 : 240, curve: Curve.EaseOut });
          }
          .width(56)
          .height(52)
          .accessibilityText(this.isOpen() ? this.strings.taskCollapse : this.strings.taskExpand)
          .onClick(() => {
            this.toggleFold();
          });
        }
      }
      .width('100%')
      .opacity(this.isHostConnected() ? 1 : 0.45)
      .backgroundColor(this.store.activeSessionId === this.session().id ? this.palette.selected : this.palette.app)
      .stateStyles({
        pressed: {
          .backgroundColor(this.palette.hover)
        },
      })
      .onClick(() => {
        this.onSelectSession(this.session().id);
      });

      // Indented Swarm member rows under Coordinator sessions
      if (this.swarmMembers().length > 0) {
        SwarmSidebarMemberRows({
          members: this.swarmMembers(),
          indentLeft: CHILD_INDENT,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          isDark: this.isDark,
          reduceMotion: !this.isHostConnected() || this.store.reduceMotion,
          activeSessionId: this.store.activeSessionId ?? '',
          onTapMember: (member: SwarmSidebarMember): void => {
            this.openSwarmMember(member);
          },
        });
      }

      // Expanded sub-sessions under this session
      if (this.hasChildren() && this.isOpen()) {
        Column() {
          ForEach(this.node.children, (child: HomeChild) => {
            HomeTreeChildRow({
              store: this.store,
              node: this.node,
              child,
              palette: this.palette,
              strings: this.strings,
              isDark: this.isDark,
              hostOffline: !this.isHostConnected(),
              nowMs: this.nowMs,
              onSelectSession: this.onSelectSession,
            });
          }, (child: HomeChild) => `${child.id}:${child.session?.phase ?? ''}:${child.session?.updatedAt ?? 0}:${child.sessionId !== undefined ? this.store.runningSubagentCount(child.sessionId) : 0}:${this.store.showFinishedSubagents ? 1 : 0}:${child.placeLast ? 1 : 0}`);
        }
        .width('100%')
        .padding({ bottom: 6 });
      }
    }
    .width('100%');
  }
}

// MARK: - Shared Session Actions, Rename Modal & Archive-with-Children Sheet (1:1 with iOS HomeMenu.swift)

/** Copies a session's CLI resume command to the system clipboard and shows a subtle toast. */
export function copyResumeCommandToClipboard(
  summary: SessionSummary,
  store: AppStore,
  lang: AppLanguage,
): void {
  const cmd = resumeCommandOf(summary);
  if (cmd === null || cmd.length === 0) return;
  try {
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, cmd);
    void pasteboard.getSystemPasteboard().setData(data);
    store.showToast(homeNewSessionStrings(lang).copiedResumeToast, '', undefined, 'check-circle');
  } catch {
    // Ignore pasteboard permission failures.
  }
}

/** Opens a pull request URL in the system browser if allowed by the active instance policy. */
export function openPullRequestLink(
  hostContext: common.UIAbilityContext | undefined,
  url: string,
  language?: string,
): void {
  if (url.length === 0) return;
  openGuardedExternalLink(hostContext, url, language, { appLinkingOnly: false });
}

/** Returns primary pull request URL and number for a session, if any. */
export function primaryPullRequestOf(summary: SessionSummary): PullRequestRef | undefined {
  if (summary.pr !== undefined && summary.pr.url.length > 0) {
    return summary.pr;
  }
  if (summary.prs !== undefined && summary.prs.length > 0 && summary.prs[0].url.length > 0) {
    const p = summary.prs[0];
    return {
      url: p.url,
      number: p.number,
      state: p.state,
    };
  }
  return undefined;
}

/**
 * Collects unarchived user-started sub-sessions descending from `parentFullId` (oldest first),
 * matching iOS `HostModel.subSessions(of:)`.
 */
export function userSubSessionsOf(store: AppStore, parentFullId: string): SessionSummary[] {
  const rawParent = rawSessionIdOf(parentFullId);
  const hostId = parentFullId.includes('/') ? parentFullId.slice(0, parentFullId.indexOf('/')) : '';
  const all = store.sessions.concat(store.subSessions);
  const out: SessionSummary[] = [];
  const queue: string[] = [rawParent];
  const seen = new Set<string>([rawParent]);
  while (queue.length > 0) {
    const current = queue.shift() as string;
    const kids: SessionSummary[] = [];
    for (let i = 0; i < all.length; i++) {
      const s = all[i];
      if (s.archivedAt !== undefined) continue;
      if (hostId.length > 0 && s.hostId !== hostId) continue;
      if (s.parentId !== undefined && rawSessionIdOf(s.parentId) === current) {
        kids.push(s);
      }
    }
    kids.sort((a: SessionSummary, b: SessionSummary): number => {
      const ca = a.createdAt ?? a.updatedAt;
      const cb = b.createdAt ?? b.updatedAt;
      if (ca !== cb) return ca - cb;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    for (let i = 0; i < kids.length; i++) {
      const kid = kids[i];
      const kidRaw = rawSessionIdOf(kid.id);
      if (seen.has(kidRaw)) continue;
      seen.add(kidRaw);
      if (kid.origin === undefined || kid.origin === 'user') {
        out.push(kid);
      }
      queue.push(kidRaw);
    }
  }
  return out;
}

/** Archives only this session while leaving sub-sessions in the list (`sessions.archive` with `subSessions: false`). */
export async function archiveSessionOnly(store: AppStore, fullSessionId: string): Promise<boolean> {
  return store.archiveSession(fullSessionId, false);
}

export interface ArchiveChildrenAsk {
  hostId: string;
  summary: SessionSummary;
  kids: SessionSummary[];
}

/** Reusable modal dialog for renaming a session. */
@Component
export struct RenameSessionModal {
  @ObjectLink store: AppStore;
  @Prop summary: SessionSummary;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  canSubmit?: () => boolean;
  onDismiss: () => void = () => {};

  @State private titleDraft: string = '';
  @State private saving: boolean = false;

  aboutToAppear(): void {
    this.titleDraft = this.summary.rawTitle ?? this.summary.title;
  }

  private async submit(): Promise<void> {
    if (this.saving) return;
    if (this.canSubmit && !this.canSubmit()) {
      this.onDismiss();
      return;
    }
    this.saving = true;
    const trimmed = this.titleDraft.trim();
    try {
      await this.store.renameSession(this.summary.id, trimmed);
    } finally {
      this.saving = false;
      this.onDismiss();
    }
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: '#55000000', onBack: (): void => {
          if (!this.saving) this.onDismiss();
        } });

      Column({ space: 12 }) {
        Text(homeNewSessionStrings(this.lang).renameSessionTitle)
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');

        TextInput({
          text: this.titleDraft,
          placeholder: homeNewSessionStrings(this.lang).renamePlaceholder,
        })
          .fontSize(scaledFont(15, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .height(42)
          .padding({ left: 12, right: 12 })
          .onChange((val: string): void => { this.titleDraft = val; })
          .onSubmit((): void => { void this.submit(); });

        Row({ space: 10 }) {
          Button(projectStrings(this.lang).cancel, { type: ButtonType.Normal })
            .fontSize(scaledFont(14.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(12)
            .height(42)
            .layoutWeight(1)
            .enabled(!this.saving)
            .onClick((): void => this.onDismiss());

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.saving) {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.onFill,
                  dotGridSize: 11,
                  reduceMotion: this.store.reduceMotion,
                });
              }
              Text(homeNewSessionStrings(this.lang).renameAction)
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.onFill);
            }
          }
          .backgroundColor(this.palette.control)
          .borderRadius(12)
          .height(42)
          .layoutWeight(1)
          .enabled(!this.saving)
          .onClick((): void => { void this.submit(); });
        }
        .width('100%');
      }
      .width('86%')
      .padding(18)
      .borderRadius(20)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 24, color: '#44000000', offsetY: 6 });
    }
    .width('100%')
    .height('100%');
  }
}

/**
 * Confirmation sheet before archiving a session whose sub-sessions are running,
 * ported 1:1 from Kettu for iOS ArchiveSheet in HomeMenu.swift.
 */
@Component
export struct ArchiveWithChildrenSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop ask: ArchiveChildrenAsk;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  canSubmit?: () => boolean;
  onArchive?: (includeChildren: boolean) => Promise<void>;
  onDismiss: () => void = () => {};

  @State private workByRawId: Record<string, RunningWork> = {};
  @State private busy: boolean = false;

  aboutToAppear(): void {
    void this.loadRunningWork();
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private async archive(includeChildren: boolean): Promise<void> {
    if (this.canSubmit && (this.busy || !this.canSubmit())) return;
    if (this.onArchive && this.busy) return;
    this.busy = true;
    try {
      if (this.onArchive) await this.onArchive(includeChildren);
      else await archiveSessionWithPinUndo(this.store, this.ask.summary.id, this.lang(), includeChildren);
    } finally {
      this.busy = false;
      this.onDismiss();
    }
  }

  private async loadRunningWork(): Promise<void> {
    const ids = this.ask.kids.map((k: SessionSummary): string => k.id);
    if (ids.length === 0) return;
    const found = await this.store.fetchRunningWork(this.ask.hostId, ids);
    const next: Record<string, RunningWork> = {};
    for (let i = 0; i < found.length; i++) {
      next[rawSessionIdOf(found[i].sessionId)] = found[i];
    }
    this.workByRawId = next;
  }

  private kidStatusText(kid: SessionSummary): string {
    const hs = homeNewSessionStrings(this.lang());
    const w = this.workByRawId[rawSessionIdOf(kid.id)];
    if (w !== undefined && w.commands.length > 0) {
      return hs.runningCommandPrefix.replace('{cmd}', w.commands[0]);
    }
    if (kid.phase === 'running' || (w !== undefined && w.turn)) {
      return hs.runningSimple;
    }
    if (kid.phase === 'background') {
      return waitingOnBackgroundText(this.lang());
    }
    if (Date.now() - kid.updatedAt < 60000) {
      return hs.idleSimple;
    }
    return hs.idleFinishedAgo.replace('{ago}', formatShortRelative(this.store.onPhoneClock(kid.hostId, kid.updatedAt), Date.now(), this.strings));
  }

  private kidHasCommand(kid: SessionSummary): boolean {
    const w = this.workByRawId[rawSessionIdOf(kid.id)];
    return w !== undefined && w.commands.length > 0;
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => {
          if (!this.busy) this.onDismiss();
        } });

      Column({ space: 0 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10, bottom: 14 });

        Text(homeNewSessionStrings(this.lang()).archiveConfirmTitle.replace('{title}', this.ask.summary.title))
          .fontSize(scaledFont(19, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .padding({ left: 20, right: 20 });

        Text(this.ask.kids.length === 1
          ? homeNewSessionStrings(this.lang()).archiveHasSubSessionsOne
          : homeNewSessionStrings(this.lang()).archiveHasSubSessionsMany.replace('{n}', String(this.ask.kids.length)))
          .fontSize(scaledFont(14.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%')
          .padding({ left: 20, right: 20, top: 10, bottom: 8 });

        Scroll() {
          Column({ space: 0 }) {
            ForEach(this.ask.kids, (kid: SessionSummary, idx: number) => {
              Column() {
                if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 36 });
                Row({ space: 10 }) {
                  Stack({ alignContent: Alignment.BottomEnd }) {
                    AgentBubble({
                      agentId: kid.agentId,
                      agentName: kid.agentName,
                      isDark: this.isDark,
                      bubbleColor: this.palette.card,
                      ink: this.palette.ink,
                      bubbleSize: 26,
                    });
                    if (kid.phase === 'running') {
                      Row() {
                        TurnDots({
                          phase: 'chase',
                          color: this.palette.fox,
                          dotGridSize: 8,
                          reduceMotion: this.store.reduceMotion,
                        });
                      }
                      .padding({ left: 2.5, right: 2.5, top: 2, bottom: 2 })
                      .borderRadius(999)
                      .backgroundColor(this.palette.card)
                      .border({ width: 0.5, color: this.palette.line })
                      .offset({ x: 5, y: 3 });
                    }
                  }
                  .width(26)
                  .height(26);

                  Column({ space: 2 }) {
                    Text(kid.title)
                      .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    Text(this.kidStatusText(kid))
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontFamily(this.kidHasCommand(kid) ? MONO_FONT_FAMILY : '')
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);
                }
                .width('100%')
                .constraintSize({ minHeight: 50 })
                .padding({ left: 12, right: 12, top: 6, bottom: 6 });
              }
              .width('100%');
            }, (kid: SessionSummary): string => `${kid.id}:${kid.phase}:${kid.updatedAt}`);
          }
          .width('100%')
          .borderRadius(14)
          .backgroundColor(this.palette.subtle)
          .clip(true);
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 200 })
        .padding({ left: 20, right: 20 });

        // Warning banner
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.warning });
          Text(homeNewSessionStrings(this.lang()).archiveStopsSubSessionsWarn)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .lineHeight(18)
            .fontColor(this.palette.ink2)
            .layoutWeight(1);
        }
        .width('100%')
        .padding(12)
        .borderRadius(12)
        .backgroundColor(this.palette.warningTint)
        .margin({ left: 20, right: 20, top: 12 });

        // Action buttons: Archive only this | Stop and archive all | Cancel
        Column({ space: 8 }) {
          Button(homeNewSessionStrings(this.lang()).archiveOnlyThisShort, { type: ButtonType.Normal })
            .width('100%')
            .height(44)
            .borderRadius(13)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .enabled(!this.busy)
            .onClick((): void => { void this.archive(false); });

          Button(homeNewSessionStrings(this.lang()).stopAndArchiveAll, { type: ButtonType.Normal })
            .width('100%')
            .height(44)
            .borderRadius(13)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor('#FFFFFF')
            .backgroundColor(this.palette.dangerStrong)
            .enabled(!this.busy)
            .onClick((): void => { void this.archive(true); });

          Button(projectStrings(this.lang()).cancel, { type: ButtonType.Normal })
            .width('100%')
            .height(42)
            .borderRadius(13)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .backgroundColor(Color.Transparent)
            .enabled(!this.busy)
            .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 18, right: 18, top: 14, bottom: 20 + this.bottomInset });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line })
      .shadow({ radius: 28, color: '#33000000', offsetY: -6 })
      .onClick((): void => {});
    }
    .width('100%')
    .height('100%');
  }
}
