// Unified Swarm panel: member lanes timeline on top, shared collaboration board below,
// sharing one focused member between both sections.

import { AnswerNotShown, SecondTap } from '@yuyu/kit';
import type {
  AnswerCheck,
  RanModel,
  SwarmBoardMessage,
  SwarmLaneAgent,
  SwarmLaneTask,
  SwarmLanesResult,
  SwarmPendingApproval,
  SwarmSnapshot,
} from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import type { HostWireEvent } from '../state/LiveSessions';
import {
  computeSwarmTimelineSpan,
  deriveSwarmBoardMessages,
  deriveSwarmLanes,
  extractSwarmFromHostEvent,
  registerSwarmFullSnapshot,
  swarmEventSessionId,
} from '../state/SwarmProtocol';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { overviewStrings } from '../theme/OverviewStrings';
import { workbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import type { WorkbenchSwarmCopy } from '../theme/WorkbenchSwarmStrings';
import { YuyuIcon } from '../components/YuyuIcon';
import { SwarmBoardView } from '../components/SwarmBoardView';
import { SwarmLanesView } from '../components/SwarmLanesView';
import { TurnDots } from '../components/TurnDots';
import { BackArrow } from '../components/BackStep';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';

const DONE_FREEZE_GRACE_MS: number = 2 * 60_000;
const LIVE_TICK_MS: number = 1_000;
let swarmPanelSeq: number = 0;

function splitFullSession(fullId: string): [string, string] {
  const idx = fullId.indexOf('/');
  if (idx <= 0) return ['', fullId];
  return [fullId.slice(0, idx), fullId.slice(idx + 1)];
}

@Component
export struct SwarmPanelPage {
  @ObjectLink store: AppStore;
  @Prop @Watch('onSessionChanged') sessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop language: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop embedded: boolean = false;
  onClose?: () => void;
  onOpenMemberSession?: (fullSessionId: string) => void;
  onPrefillCoordinator?: (prompt: string) => void;

  @State private loading: boolean = false;
  @State private openedTaskId: string | null = null;
  @State private decidingTaskId: string = '';
  @State private clockMs: number = Date.now();
  @State private panelWidthVp: number = 360;
  @State private tapSyncRev: number = 0;
  private tickTimer: number = -1;
  private followToken: string = '';
  private unsub: HostEventUnsubscribe | null = null;
  private secondTap: SecondTap = new SecondTap();

  aboutToAppear(): void {
    this.unsub = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      const parts = splitFullSession(this.sessionId);
      if (parts[0].length === 0 || hId !== parts[0]) return;
      const coordFull = this.store.swarmCoordinatorIdFor(this.sessionId) ?? this.sessionId;
      const coordRaw = splitFullSession(coordFull)[1];
      const extracted = extractSwarmFromHostEvent(ev.type, ev.raw, coordRaw);
      if (extracted !== null) {
        // The store handles addressed events. Older hosts may omit the session ID.
        if (swarmEventSessionId(ev.type, ev.raw).length === 0) {
          registerSwarmFullSnapshot(coordRaw, extracted);
          registerSwarmFullSnapshot(coordFull, extracted);
          this.store.swarmRevision++;
        }
        this.clockMs = this.hostClock();
        this.syncLiveTicker();
      }
    });
    this.consumePendingApprovalOpen();
    this.clockMs = this.hostClock();
    void this.reloadSwarm();
    this.syncLiveTicker();
  }

  aboutToDisappear(): void {
    this.store.unfollowSwarm(this.followToken);
    this.followToken = '';
    clearInterval(this.tickTimer);
    this.tickTimer = -1;
    if (this.unsub !== null) {
      this.unsub();
      this.unsub = null;
    }
  }

  onSessionChanged(): void {
    this.openedTaskId = null;
    this.decidingTaskId = '';
    this.clockMs = this.hostClock();
    void this.reloadSwarm();
    this.syncLiveTicker();
  }

  /** The computer's own clock: every time in a swarm is written with it. */
  private hostClock(): number {
    return this.store.hostClockNow(splitFullSession(this.sessionId)[0]);
  }

  private copy(): WorkbenchSwarmCopy {
    return workbenchSwarmCopy(this.language);
  }

  private async reloadSwarm(): Promise<void> {
    this.store.unfollowSwarm(this.followToken);
    this.followToken = '';
    if (this.sessionId.length === 0 || this.unsub === null) {
      this.loading = false;
      return;
    }
    const token = `swarm-panel-${++swarmPanelSeq}`;
    this.followToken = token;
    this.loading = this.store.swarmSnapshotFor(this.sessionId) === null;
    try {
      await this.store.followSwarm(token, this.sessionId);
      if (token !== this.followToken) return;
      this.store.refreshSwarmMemberAsks(this.sessionId);
      this.clockMs = this.hostClock();
      this.consumePendingApprovalOpen();
      this.syncLiveTicker();
    } finally {
      if (token === this.followToken) this.loading = false;
    }
  }

  private snapshot(): SwarmSnapshot | null {
    // Touch store.swarmRevision so ArkUI V1 observes live Swarm updates.
    const rev = this.store.swarmRevision;
    if (rev < 0) return null;
    return this.store.swarmSnapshotFor(this.sessionId);
  }

  private swarmKey(snap: SwarmSnapshot | null): string {
    return snap?.swarmId ?? this.store.swarmCoordinatorIdFor(this.sessionId) ?? this.sessionId;
  }

  private approvals(): SwarmPendingApproval[] {
    const rev = this.store.swarmRevision;
    if (rev < 0) return [];
    return this.store.swarmApprovalsFor(this.sessionId, this.copy().swarmApprovalFallbackTitle, this.language);
  }

  private derivedLanes(snap: SwarmSnapshot, pending: SwarmPendingApproval[]): SwarmLanesResult {
    const turnStartedAt = this.store.swarmMemberTurnStartedAtFor(this.sessionId);
    const target = this.store.pendingSwarmApprovalOpen;
    const preferredApprovalId = target && (!target.swarmId || target.swarmId === this.swarmKey(snap)) &&
      target.entryId && target.entryId !== 'pending'
      ? `ask-${target.sessionId}-${target.entryId}` : this.openedTaskId ?? undefined;
    const base = deriveSwarmLanes(snap, pending, this.clockMs, { memberTurnStartedAt: turnStartedAt, preferredApprovalId });
    const hasOpenBlock = base.workingCount > 0 || base.needsYouCount > 0 ||
      base.tasks.some((t: SwarmLaneTask): boolean => t.end === undefined);
    if (hasOpenBlock) return base;
    const freezeAt = base.latestActivityAt + DONE_FREEZE_GRACE_MS;
    const effectiveNow = this.clockMs > freezeAt ? freezeAt : this.clockMs;
    if (effectiveNow === base.now) return base;
    return {
      agents: base.agents,
      tasks: base.tasks,
      workingCount: base.workingCount,
      needsYouCount: base.needsYouCount,
      startedAt: base.startedAt,
      latestActivityAt: base.latestActivityAt,
      now: effectiveNow,
    };
  }

  private derivedMessages(snap: SwarmSnapshot, pending: SwarmPendingApproval[]): SwarmBoardMessage[] {
    return deriveSwarmBoardMessages(snap, pending);
  }

  private syncLiveTicker(): void {
    const snap = this.snapshot();
    if (snap === null) {
      clearInterval(this.tickTimer);
      this.tickTimer = -1;
      return;
    }
    const pending = this.approvals();
    const lanes = this.derivedLanes(snap, pending);
    const hasOpenBlock = lanes.workingCount > 0 || lanes.needsYouCount > 0 ||
      lanes.tasks.some((t: SwarmLaneTask): boolean => t.end === undefined);
    if (hasOpenBlock) {
      if (this.tickTimer === -1) {
        this.tickTimer = setInterval((): void => {
          this.clockMs = this.hostClock();
        }, LIVE_TICK_MS);
      }
    } else if (this.tickTimer !== -1) {
      clearInterval(this.tickTimer);
      this.tickTimer = -1;
    }
  }

  private resolveRequestedApprovalTaskId(snap: SwarmSnapshot, lanes: SwarmLanesResult): string | null {
    const req = this.store.pendingSwarmApprovalOpen;
    if (req === null) return null;
    const key = this.swarmKey(snap);
    if (req.swarmId.length > 0 && req.swarmId !== key) return null;
    for (let i = 0; i < lanes.tasks.length; i++) {
      const t = lanes.tasks[i];
      if (t.status === 'waiting' && t.approval !== undefined &&
        t.approval.sessionId === req.sessionId &&
        (req.entryId.length === 0 || req.entryId === 'pending' || t.approval.entryId === req.entryId)) {
        return t.id;
      }
    }
    return null;
  }

  private consumePendingApprovalOpen(): void {
    const snap = this.snapshot();
    if (snap === null || this.store.pendingSwarmApprovalOpen === null) return;
    const lanes = this.derivedLanes(snap, this.approvals());
    const matched = this.resolveRequestedApprovalTaskId(snap, lanes);
    if (matched !== null) {
      this.openedTaskId = matched;
      const shown = this.findTaskById(lanes, matched);
      const tapId = this.approvalIdentityOf(shown);
      if (tapId.length > 0) {
        this.secondTap.appear(tapId, Date.now());
        this.tapSyncRev++;
      }
    }
    this.store.clearOpenSwarmApproval();
  }

  private effectiveOpenedTaskId(snap: SwarmSnapshot, lanes: SwarmLanesResult): string | null {
    const requested = this.resolveRequestedApprovalTaskId(snap, lanes);
    if (requested !== null) return requested;
    if (this.openedTaskId !== null) {
      for (let i = 0; i < lanes.tasks.length; i++) {
        if (lanes.tasks[i].id === this.openedTaskId) return this.openedTaskId;
      }
    }
    return null;
  }

  private focusAgent(snap: SwarmSnapshot | null): string | null {
    return this.store.swarmFocusFor(this.swarmKey(snap));
  }

  private setFocus(snap: SwarmSnapshot | null, agentId: string | null): void {
    this.store.setSwarmFocus(this.swarmKey(snap), agentId);
  }

  private findTaskById(lanes: SwarmLanesResult, taskId: string | null): SwarmLaneTask | null {
    if (taskId === null || taskId.length === 0) return null;
    for (let i = 0; i < lanes.tasks.length; i++) {
      if (lanes.tasks[i].id === taskId) return lanes.tasks[i];
    }
    return null;
  }

  private approvalIdentityOf(task: SwarmLaneTask | null): string {
    const approval = task?.approval;
    if (task === null || approval === undefined) return '';
    return `${task.id}\u0001${approval.sessionId}\u0001${approval.entryId}\u0001${approval.requestId ?? ''}`;
  }

  private currentOpenedTask(): SwarmLaneTask | null {
    const snap = this.snapshot();
    if (snap === null) return null;
    const lanes = this.derivedLanes(snap, this.approvals());
    return this.findTaskById(lanes, this.effectiveOpenedTaskId(snap, lanes));
  }

  private checkFor(task: SwarmLaneTask, approve: boolean): AnswerCheck {
    const expectedId = this.approvalIdentityOf(task);
    const expectedRequestId = task.approval?.requestId ?? '';
    return (sentTo: string): void => {
      const shown = this.currentOpenedTask();
      if (shown !== null &&
        this.approvalIdentityOf(shown) === expectedId &&
        expectedRequestId.length > 0 &&
        sentTo === expectedRequestId) {
        if (approve && this.secondTap.drops(expectedId, Date.now())) {
          throw new AnswerNotShown('');
        }
        return;
      }
      const text = overviewStrings(this.language).detailItemChanged;
      this.store.showToast(text, '', undefined, 'alert');
      throw new AnswerNotShown(text);
    };
  }

  private async handleDecide(task: SwarmLaneTask, approve: boolean): Promise<void> {
    const approval = task.approval;
    if (approval === undefined) return;
    const optionId = approve ? (approval.approveOptionId ?? null) : (approval.rejectOptionId ?? null);
    if (approval.requestId === null || approval.requestId.length === 0 || optionId === null || optionId.length === 0) {
      this.openedTaskId = null;
      this.store.clearOpenSwarmApproval();
      this.onOpenMemberSession?.(approval.sessionId);
      return;
    }
    this.decidingTaskId = task.id;
    try {
      const err = await this.store.resolvePermissionWithReason(
        approval.sessionId,
        approval.requestId,
        optionId,
        undefined,
        this.checkFor(task, approve),
      );
      if (err !== undefined && err.length > 0) {
        this.store.showToast(pendingErrorMessage(new Error(err), false, this.language));
      } else {
        this.openedTaskId = null;
        this.store.clearOpenSwarmApproval();
        await this.store.ensureSwarmSnapshot(this.sessionId, true);
        this.store.refreshSwarmMemberAsks(this.sessionId);
        this.clockMs = this.hostClock();
        this.syncLiveTicker();
      }
    } catch (err) {
      if (!(err instanceof AnswerNotShown)) throw err as Error;
    } finally {
      this.decidingTaskId = '';
    }
  }

  build() {
    Column({ space: 0 }) {
      // Standalone header (omitted when embedded inside Workbench Sheet / Tablet Pane)
      if (!this.embedded) {
        Row({ space: 10 }) {
          if (this.onClose !== undefined) {
            Row() { BackArrow({ iconSize: 17, tint: this.palette.ink, onBack: (): void => { this.onClose?.(); } }); }
              .width(34)
              .height(34)
              .borderRadius(17)
              .backgroundColor(this.palette.subtle)
              .justifyContent(FlexAlign.Center)
              .onClick((): void => { this.onClose?.(); });
          }

          Text(this.copy().swarmTitle)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .backgroundColor(this.palette.app)
        .alignItems(VerticalAlign.Center);

        Divider().color(this.palette.lineSubtle);
      }

      if (this.loading && this.snapshot() === null) {
        Column() {
          TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 22, reduceMotion: this.store.reduceMotion });
        }
        .layoutWeight(1)
        .width('100%')
        .justifyContent(FlexAlign.Center);
      } else if (this.snapshot() === null) {
        Column({ space: 10 }) {
          YuyuIcon({ icon: 'swarm', iconSize: 30, tint: this.palette.faint });
          Text(this.copy().swarmEmptyTitle)
            .fontSize(15.5)
            .fontWeight(600)
            .fontColor(this.palette.ink);
          Text(this.copy().swarmEmptyDetail)
            .fontSize(13)
            .lineHeight(19)
            .fontColor(this.palette.ink3)
            .textAlign(TextAlign.Center);
        }
        .layoutWeight(1)
        .width('100%')
        .padding(28)
        .justifyContent(FlexAlign.Center);
      } else {
        this.UnifiedLanesAndBoard();
      }
    }
    .id('swarm-panel-page')
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk)
    .onAreaChange((_oldArea: Area, newArea: Area): void => {
      const w = Math.round(Number(newArea.width));
      if (w > 0 && Math.abs(w - this.panelWidthVp) > 1) {
        this.panelWidthVp = w;
      }
    });
  }

  private liveTitle(): string {
    const snap = this.snapshot();
    if (snap === null || snap.title.length === 0) return this.copy().swarmUntitled;
    return snap.title;
  }

  private liveLanes(): SwarmLanesResult {
    const snap = this.snapshot();
    if (snap === null) {
      return { agents: [], tasks: [], workingCount: 0, needsYouCount: 0, startedAt: this.clockMs, latestActivityAt: this.clockMs, now: this.clockMs };
    }
    return this.derivedLanes(snap, this.approvals());
  }

  private liveMessages(): SwarmBoardMessage[] {
    const snap = this.snapshot();
    if (snap === null) return [];
    return this.derivedMessages(snap, this.approvals());
  }

  /** The members' models by their IDs, as the coordinator's menus name them. */
  private memberModels(): Record<string, RanModel> {
    const coordinatorId = this.store.swarmCoordinatorIdFor(this.sessionId) ?? this.sessionId;
    const named: Record<string, RanModel> = {};
    this.liveLanes().agents.forEach((agent: SwarmLaneAgent): void => {
      if (agent.model !== undefined && agent.model.length > 0) {
        named[agent.model] = this.store.ranModelOf(coordinatorId, agent.model);
      }
    });
    return named;
  }

  @Builder
  private UnifiedLanesAndBoard() {
    Column({ space: 12 }) {
      // Top: Member Lanes Timeline
      SwarmLanesView({
        title: this.liveTitle(),
        lanes: this.liveLanes(),
        models: this.memberModels(),
        spanMs: computeSwarmTimelineSpan(
          this.liveLanes(),
          this.panelWidthVp >= 700,
        ),
        focusAgent: this.focusAgent(this.snapshot()),
        openedTaskId: this.snapshot() !== null
          ? this.effectiveOpenedTaskId(this.snapshot()!, this.liveLanes())
          : null,
        tapSyncRev: this.tapSyncRev,
        secondTap: this.secondTap,
        decidingTaskId: this.decidingTaskId,
        palette: this.palette,
        language: this.language,
        isDark: this.isDark,
        onSelectTask: (taskId: string | null): void => {
          this.store.clearOpenSwarmApproval();
          this.openedTaskId = taskId;
          const picked = this.findTaskById(this.liveLanes(), taskId);
          const tapId = this.approvalIdentityOf(picked);
          if (tapId.length > 0) {
            this.secondTap.choose(tapId);
            this.tapSyncRev++;
          }
        },
        onShowMessages: (agentId: string): void => {
          this.store.clearOpenSwarmApproval();
          this.openedTaskId = null;
          this.setFocus(this.snapshot(), agentId);
        },
        onApprove: (task: SwarmLaneTask): void => {
          void this.handleDecide(task, true);
        },
        onReject: (task: SwarmLaneTask): void => {
          void this.handleDecide(task, false);
        },
        onFocusAgent: (agentId: string | null): void => {
          this.setFocus(this.snapshot(), agentId);
        },
      });

      // Bottom: Shared Message Board (centered up to 880 vp on wide screens)
      Column() {
        SwarmBoardView({
          agents: this.liveLanes().agents,
          models: this.memberModels(),
          messages: this.liveMessages(),
          focusAgent: this.focusAgent(this.snapshot()),
          live: this.liveLanes().workingCount > 0 || this.liveLanes().needsYouCount > 0,
          wide: this.panelWidthVp >= 700,
          palette: this.palette,
          language: this.language,
          isDark: this.isDark,
          onFocusAgent: (agentId: string | null): void => {
            this.setFocus(this.snapshot(), agentId);
          },
        });
      }
      .width('100%')
      .layoutWeight(1);
    }
    .width('100%')
    .layoutWeight(1)
    .padding({
      left: this.panelWidthVp >= 700 ? 18 : 12,
      right: this.panelWidthVp >= 700 ? 18 : 12,
      top: 10,
      bottom: 8,
    });
  }
}
