// A workflow's own page: the switch to the conversation it came from, how it stands, its steps as
// cards or as a chart, and over them what waits for the user or a line to the step at work.

import {
  actionableTaskNeeds, taskRetryIdentity, archivedRoot, currentWorkflowStep, phoneStepPick, saveStepNote, stepNoteKey, stepNoteSent, stepSessionHost, stepSessionKey, workflowLocaleName,
  workflowNoteSession, workflowSourceId, workflowStepDisplayName, DockPlace, effectiveSessionPinScope,
} from '@yuyu/kit';
import type {
  HostSummary,
  RoundView,
  SessionSummary,
  StepPick,
  TaskDeliverable,
  TaskExtendLimit,
  TaskKeptWorktree,
  TaskNeedSummary,
  TaskStepSummary,
  TaskSummary,
  TaskViewSummary,
  WorkflowStep,
} from '@yuyu/kit';
import { SYSTEM_REDUCE_MOTION_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import type { TaskUpdatePatch } from '../state/LiveSessions';
import { mayHaveArrived } from '../state/PendingSend';
import { WorkflowStepOver } from '../state/WorkflowNote';
import type { WorkflowNote } from '../state/WorkflowNote';
import {
  missingTargetComputerKind, targetComputerNotPairedText, taskReadFailed, taskStepChangedText, taskStepMoved,
} from '../yuyu/YuyuWorkflowText';
import { taskWorktreeQuestion } from '../state/WorktreeQuestions';
import { BarSize, Motion } from '../theme/Metrics';
import type { ThemePalette } from '../theme/Palette';
import type { PopAnchor } from '../theme/PopPlace';
import { withAlpha } from '../theme/PullColors';
import { stringsFor } from '../theme/Strings';
import { damagedPairingsStrings } from '../theme/DamagedPairingsStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { taskStatusLabel, workflowCopy } from '../theme/WorkflowStrings';
import { BackStep } from '../components/BackStep';
import { YuyuSegmented } from '../components/ComposerParts';
import { GlassButton } from '../components/GlassParts';
import { KeptWorktrees } from '../components/KeptWorktrees';
import { PopEntry, PopMenu, popSections } from '../components/PopMenu';
import { pinStrings } from '../theme/PinStrings';
import { YuyuIcon } from '../components/YuyuIcon';
import { PinPlaceSheet, archiveTaskWithPinUndo } from '../components/PinPlaceSheet';
import type { PinTarget } from '../components/PinPlaceSheet';
import { StepPickSheet } from '../components/StepPickSheet';
import { TaskDeliverablesList } from '../components/TaskDeliverables';
import { TaskDock, taskNeedKey } from '../components/TaskDock';
import { TaskFlowchart } from '../components/TaskFlowchart';
import { toastFailure } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import { WorkflowRing } from '../components/WorkflowCardParts';
import { WorkflowNoteBar } from '../components/WorkflowNoteBar';
import { WorkflowPageHead, WorkflowRequest, WorkflowStatus } from '../components/WorkflowPageParts';
import { WorkflowLostSource, WorkflowSourceNotice } from '../components/WorkflowSourceNotice';
import { WorkflowStepCard } from '../components/WorkflowStepCard';
import { WorkflowStopDialog } from '../components/WorkflowStopDialog';
import { WorkflowTabs } from '../components/WorkflowTabs';
import { askWorktreeRemoval } from '../components/WorktreeRemovalSheet';
import { Scrim } from '../components/Scrim';
import { partsWords } from '../yuyu/YuyuParityText';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';
import {
  workflowLeftOutputs, workflowOrigin, workflowStand, workflowStepRow, workflowStepSession,
} from '../yuyu/YuyuWorkflowPage';
import type { WorkflowOutput, WorkflowStepRow } from '../yuyu/YuyuWorkflowPage';
import { fill, returnCopy } from '../yuyu/YuyuWorkflowReturnText';
import {
  carriedDraft, workflowLack, workflowSource, workflowSourceIcon, workflowSourceName,
} from '../yuyu/YuyuWorkflowSource';
import type { WorkflowLack, WorkflowSource, WorkflowSourceAnswer } from '../yuyu/YuyuWorkflowSource';
import { workflowPlace, workflowRingStates, workflowTabSpoken, workflowTabText } from '../yuyu/YuyuWorkflowWords';
import { minTouchRegion } from '../theme/TouchRegion';

type TaskViewTab = 'flowchart' | 'timeline';

/** The page as a whole, its title and its button at the end: menus open from the last two. */
const PAGE: string = 'workflow-page';
const TITLE: string = 'workflow-title';
const MORE: string = 'workflow-more';

interface TaskDocRow {
  artifactId: string;
  version: number;
  title: string;
  stepName: string;
  reviewRoundId?: string;
}

@Component
export struct TaskScreen {
  @ObjectLink @Watch('follow') store: AppStore;
  @Prop hostId: string = '';
  @Prop taskId: string = '';
  @Prop @Watch('showInitialActions') initialActions: number = 0;
  takeActions: (host: string, task: string, request: number) => boolean = () => false;
  private showInitialActions(): void {
    if (!this.initialActions || !this.summary() || this.showsLost()) return;
    if (this.takeActions(this.hostId, this.taskId, this.initialActions)) this.openMenu(MORE);
  }
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @StorageProp(SYSTEM_REDUCE_MOTION_KEY) private still: boolean = false;
  onBack: () => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  /** Back to the conversation it came from. */
  onReturn: (sessionId: string) => void = () => {};
  onOpenDocument: (hostId: string, taskId: string, artifactId: string, version: number, title: string, reviewRoundId: string) => void = () => {};
  onOpenLink?: (url: string) => void;
  onRepairPairing?: () => void;
  /** The files it works on, or the changes in them. */
  onOpenFolder: (hostId: string, path: string, panel: 'files' | 'changes') => void = () => {};
  /** A new conversation in its project, with what it made. */
  onCarry: (hostId: string, path: string, text: string, documents: TaskDeliverable[]) => void = () => {};
  onNewSession: (hostId: string, path: string) => void = () => {};
  /** The page of a conversation that is gone came up, or went. It has the ground of a conversation. */
  onLost: (shown: boolean) => void = () => {};
  /** The conversation as its computer knows it, when the lists here do not hold it. */
  @State remoteSource: SessionSummary | undefined = undefined;
  @State answer: WorkflowSourceAnswer = '';
  @State activeTab: TaskViewTab = 'timeline';
  @State unfolded: string = '';
  /** The page of a conversation that is gone is open in this one. */
  @State lost: boolean = false;
  @State loading: boolean = false;
  @State mending: boolean = false;
  @State actionBusy: boolean = false;
  @State draftRevision: number = 0;
  // Share the same snapshot with the dock and chart without copying the workflow and its rounds.
  @State displayedView: TaskViewSummary | undefined = undefined;
  private noteTouched: boolean = false;
  @State dockNeed: string = '';
  @State pickingStep: WorkflowStep | undefined = undefined;
  @State showDocsSheet: boolean = false;
  @State showRenameModal: boolean = false;
  @State renameDraft: string = '';
  @State pinTarget: PinTarget | null = null;
  private dockPlace: DockPlace = new DockPlace();
  private writing: boolean = false;

  @State deleting: boolean = false;
  @State stopping: boolean = false;
  @State now: number = Date.now();
  @State private barHeight: number = 0;
  @State private menuOpen: boolean = false;
  /** Its place from the start: a menu without one is drawn as part of the page. */
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  private menuAt: string = MORE;
  private clock: number = -1;
  private online: boolean = false;
  private markedRead: boolean = false;
  private lostTold: boolean = false;
  private hadTask: boolean = false;
  /** The lists here hold the conversation it came from. */
  private listed: boolean = false;
  private watched: string = '';
  /** The line without an answer its computer is asked about, by the id of its send. */
  private asking: string = '';

  private syncDockPlace(): void {
    const view = this.taskView();
    if (view !== undefined && view !== this.displayedView) this.displayedView = view;
    this.dockPlace.update(this.needs().length > 0, view !== undefined, this.writing);
  }

  aboutToAppear(): void {
    this.hadTask = this.summary() !== undefined;
    this.dockPlace.open();
    this.syncDockPlace();
    this.online = this.hostOnline();
    this.listed = this.isListed();
    this.clock = setInterval((): void => { this.now = Date.now(); }, 30000);
    this.watchFolder();
    this.askAboutNote();
    void this.loadTask();
  }

  aboutToDisappear(): void {
    clearInterval(this.clock);
    // A split-view overview can stay mounted behind this task while typing.
    if (this.noteTouched) {
      this.noteTouched = false;
      this.store.workflowNoteRevision++;
    }
    this.asking = '';
    if (this.lostTold) this.onLost(false);
    if (this.watched.length > 0) this.store.unwatchPanelGit(this.hostId, this.watched);
    this.watched = '';
  }

  /** What was read before its computer went away may be old, and what was not can be read now. */
  follow(): void {
    const hasTask = this.summary() !== undefined;
    if (this.hadTask && !hasTask && this.hostOnline()) {
      this.hadTask = false;
      this.onBack();
      return;
    }
    this.hadTask = hasTask;
    this.syncDockPlace();
    this.showInitialActions();
    this.watchFolder();
    this.tellLost();
    const online = this.hostOnline();
    const listed = this.isListed();
    const left = this.listed && !listed;
    this.listed = listed;
    const back = online && !this.online;
    this.online = online;
    this.askAboutNote();
    if (back) void this.loadTask();
    // Deleted while this is open, or only out of the lists: its computer knows which.
    else if (left) void this.askForSource();
  }

  /** The changes in a worktree of its own are its work; those in the project's folder may be anybody's. */
  private watchFolder(): void {
    const folder = this.summary()?.worktreePath ?? '';
    if (folder === this.watched) return;
    if (this.watched.length > 0) this.store.unwatchPanelGit(this.hostId, this.watched);
    this.watched = folder;
    if (folder.length > 0) void this.store.watchPanelGit(this.hostId, folder);
  }

  private async loadTask(): Promise<void> {
    this.loading = true;
    try {
      await this.store.loadTaskView(this.hostId, this.taskId);
      await this.askForSource();
    } finally {
      this.loading = false;
    }
    // Shown, it counts as read. Marked unread here, it stays so.
    if (this.markedRead || !this.hostOnline() || this.summary()?.unread !== true) return;
    this.markedRead = true;
    void this.store.updateTask(this.hostId, this.taskId, { unread: false });
  }

  private isListed(): boolean {
    return this.store.findSession(this.sourceId()) !== undefined;
  }

  /** Only its computer can say that a conversation is gone; no answer says nothing about it. */
  private async askForSource(): Promise<void> {
    const id = this.sourceId();
    if (id.length === 0 || !this.hostOnline() || this.store.findSession(id) !== undefined) return;
    const found = await this.store.resolveWorkflowSource(this.hostId, this.summary()!.from!.sessionId);
    if (id !== this.sourceId() || (found === undefined && !this.hostOnline())) return;
    this.remoteSource = found ?? undefined;
    this.answer = found === null ? 'gone' : found === undefined ? 'failed' : '';
    this.tellLost();
  }

  // MARK: The workflow

  private taskView(): TaskViewSummary | undefined {
    return this.store.taskViewFor(this.hostId, this.taskId);
  }

  private summary(): TaskSummary | undefined {
    const view = this.taskView();
    if (view !== undefined) return view.summary;
    return this.store.tasks.find((t: TaskSummary): boolean => t.hostId === this.hostId && t.id === this.taskId);
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  /** What is shown is how it was when its computer went away. */
  private away(): boolean {
    return this.store.isHostCutOff(this.hostId);
  }

  private quiet(): boolean {
    return this.store.reduceMotion || this.still;
  }

  private isTaskActive(): boolean {
    return this.summary()?.status === 'running';
  }

  private endedEarly(): boolean {
    const status = this.summary()?.status;
    return status === 'cancelled' || status === 'dropped';
  }

  private taskTitle(): string {
    const sum = this.summary();
    if (sum === undefined) return this.taskId;
    if (sum.title.trim().length > 0) return sum.title.trim();
    return workflowLocaleName(this.taskView(), sum, this.lang);
  }

  private taskSubtitle(): string {
    const sum = this.summary();
    if (sum === undefined) return '';
    return [workflowLocaleName(this.taskView(), sum, this.lang),
      this.isTaskActive() ? workflowPlace(sum) : taskStatusLabel(sum.status, this.lang)]
      .filter((part: string): boolean => part.length > 0).join(' · ');
  }

  private ringStates(): string {
    const task = this.summary();
    return task === undefined ? '' : workflowRingStates(task, this.away());
  }

  private stepIds(): string[] {
    return (this.summary()?.steps ?? []).map((step: TaskStepSummary): string => step.id);
  }

  private row(id: string): WorkflowStepRow {
    const task = this.summary();
    const step = task?.steps.find((one: TaskStepSummary): boolean => one.id === id);
    if (task === undefined || step === undefined) {
      return { id, name: '', who: '', look: 'ahead', under: '', line: '', tap: '' };
    }
    const view = this.taskView();
    const session = workflowStepSession(task, view, id);
    const row = workflowStepRow(step, task, view, this.away(), this.changedFiles() > 0,
      (agentId: string): string => this.store.agentDisplayName(this.hostId, agentId),
      session.length > 0 ? this.store.findSession(session) : undefined, this.lang);
    if (task.status === 'running' && step.heldByUser !== undefined && step.state !== 'done') {
      row.look = step.heldByUser === 'stopped' ? 'cut' : 'wait';
      row.line = '';
    }
    return row;
  }

  private rows(): WorkflowStepRow[] {
    return this.stepIds().map((id: string): WorkflowStepRow => this.row(id));
  }

  private changedFiles(): number {
    const folder = this.summary()?.worktreePath ?? '';
    return folder.length === 0 ? 0 : this.store.gitStatusByKey[this.hostId + '\n' + folder]?.changeCount ?? 0;
  }

  /** What waits for the user. Nothing can be answered while its computer is away. */
  private needs(): TaskNeedSummary[] {
    const view = this.taskView();
    return this.away() || view === undefined ? [] : actionableTaskNeeds(view, true);
  }

  /** The step at work can be told something. */
  private talks(): boolean {
    return this.isTaskActive() && this.hostOnline() && this.taskView() !== undefined;
  }

  private stoppable(): boolean {
    return this.isTaskActive() && this.hostOnline();
  }

  private documentsInTask(): TaskDocRow[] {
    const view = this.taskView();
    if (view === undefined) return [];
    const seen = new Map<string, TaskDocRow>();
    const rounds: RoundView[] = view.fullRounds ?? [];
    for (let i = 0; i < rounds.length; i++) {
      const r = rounds[i];
      if (r.document === undefined) continue;
      seen.set(r.document.artifactId, {
        artifactId: r.document.artifactId,
        version: r.document.version,
        title: r.document.title,
        stepName: view.fullWorkflow === undefined
          ? '' : workflowStepDisplayName(view.fullWorkflow, r.stepId, this.lang),
        reviewRoundId: this.reviewOf(r.id),
      });
    }
    const delivs: TaskDeliverable[] = view.deliverables ?? [];
    for (let i = 0; i < delivs.length; i++) {
      const d = delivs[i];
      if (d.kind === 'document' && d.artifactId !== undefined && d.artifactId.length > 0 && !seen.has(d.artifactId)) {
        seen.set(d.artifactId, {
          artifactId: d.artifactId,
          version: d.version ?? 1,
          title: d.title ?? '',
          stepName: '',
        });
      }
    }
    return Array.from(seen.values());
  }

  /** The round, when what it handed in still waits for the user's word. */
  private reviewOf(roundId: string): string | undefined {
    return this.needs().find((need: TaskNeedSummary): boolean =>
      need.kind === 'review' && need.roundId === roundId)?.roundId;
  }

  private pickFor(stepId: string): StepPick | undefined {
    const pins = this.taskView()?.pins;
    return pins !== undefined ? pins[stepId] : undefined;
  }

  private avoidAgentFor(step: WorkflowStep): string {
    const view = this.taskView();
    if (view === undefined || step.reviewOf.length === 0) return '';
    const reviewed = step.reviewOf[0];
    const pin = view.pins !== undefined ? view.pins[reviewed] : undefined;
    if (pin !== undefined) return pin.agentId;
    const rounds = view.fullRounds ?? [];
    for (let i = rounds.length - 1; i >= 0; i--) {
      if (rounds[i].stepId === reviewed && rounds[i].by !== undefined) {
        return rounds[i].by!.agentId;
      }
    }
    return '';
  }

  private guardNeed(stepId?: string, retry?: string): () => boolean {
    const host = this.hostId;
    const task = this.taskId;
    const key = this.dockNeed;
    // The store may already hold the next request while the dock is still showing its predecessor.
    const shown = this.displayedView ?? this.taskView();
    if (shown === undefined || shown.summary.id !== task || shown.summary.hostId !== host) return (): boolean => false;
    const target = actionableTaskNeeds(shown, true).find((need: TaskNeedSummary): boolean => {
      if (key.length > 0 && taskNeedKey(need) !== key) return false;
      if (stepId === undefined) return need.kind === 'circuit_breaker';
      return need.stepId === stepId && (need.kind === 'blocked' || need.kind === 'stuck');
    });
    const stamp = JSON.stringify(target);
    if (retry !== undefined && (target === undefined || shown.summary.archivedAt !== undefined ||
      taskRetryIdentity(shown, target) !== retry)) return (): boolean => false;
    return (): boolean => {
      if (target === undefined || this.hostId !== host || this.taskId !== task || !this.actionBusy ||
        (this.dockNeed.length > 0 && this.dockNeed !== taskNeedKey(target))) return false;
      const live = this.taskView();
      return live !== undefined && live.summary.id === task && live.summary.hostId === host &&
        live.summary.createdAt === shown.summary.createdAt && live.workflowHash === shown.workflowHash &&
        (retry === undefined || (live.summary.archivedAt === undefined && live.summary.status === 'running' &&
          taskRetryIdentity(live, target) === retry)) &&
        this.needs().some((need: TaskNeedSummary): boolean => JSON.stringify(need) === stamp);
    };
  }

  private shownNeedOf(kind: 'review' | 'person' | 'retry' | 'circuit_breaker', stepId?: string,
    roundId?: string): TaskNeedSummary | undefined {
    const shown = this.displayedView ?? this.taskView();
    if (shown === undefined || shown.summary.id !== this.taskId ||
      (shown.summary.hostId !== undefined && shown.summary.hostId !== this.hostId)) {
      return undefined;
    }
    const key = this.dockNeed;
    return actionableTaskNeeds(shown, true).find((need: TaskNeedSummary): boolean => {
      if (kind === 'review') return need.kind === 'review' && need.roundId === roundId;
      if (kind === 'person') return need.kind === 'person' && need.roundId === roundId;
      if (key.length > 0 && taskNeedKey(need) !== key) return false;
      if (kind === 'circuit_breaker') return need.kind === 'circuit_breaker';
      return need.stepId === stepId && (need.kind === 'blocked' || need.kind === 'stuck');
    });
  }

  private async runAction(
    work: () => Promise<void>,
    need?: TaskNeedSummary,
    blockedByGuard?: () => boolean,
  ): Promise<boolean> {
    if (this.actionBusy || !this.hostOnline()) return false;
    this.actionBusy = true;
    const host = this.hostId;
    const task = this.taskId;
    try {
      await work();
      return true;
    } catch (e) {
      const error = e as Error;
      const blocked = blockedByGuard !== undefined && blockedByGuard();
      const moved = (need !== undefined || blocked) && await taskStepMoved({
        error,
        need,
        blockedByGuard: blocked,
        hostOnline: this.hostId === host && this.taskId === task && this.hostOnline() && !this.away(),
        current: (): TaskViewSummary | undefined =>
          this.hostId === host && this.taskId === task ? this.taskView() : undefined,
        reread: async (): Promise<TaskViewSummary | undefined> => {
          if (this.hostId !== host || this.taskId !== task) return undefined;
          await this.store.loadTaskView(host, task);
          return this.hostId === host && this.taskId === task ? this.taskView() : undefined;
        },
      });
      if (this.hostId === host && this.taskId === task) {
        this.store.showToast(moved ? taskStepChangedText(this.lang) : error.message, '', undefined, 'alert');
      }
      return false;
    } finally {
      this.actionBusy = false;
    }
  }

  // MARK: The conversation it came from

  /** By its full id; empty when it came from none or that was not kept. */
  private sourceId(): string {
    const run = this.summary();
    return run ? workflowSourceId(run) ?? '' : '';
  }

  private source(): WorkflowSource {
    const task = this.summary();
    if (task === undefined) return { kind: 'checking', tied: false };
    const id = this.sourceId();
    const session = id.length > 0 ? this.store.findSession(id) ?? this.remoteSource : undefined;
    const archived = session !== undefined && (session.archivedAt !== undefined || this.archivedRootId().length > 0);
    return workflowSource(task, this.taskView(), session, archived, this.answer, !this.away());
  }

  /** What to take out of the archive to have the conversation back. */
  private archivedRootId(): string {
    return archivedRoot(this.sourceId(), (id: string): SessionSummary | undefined =>
      this.store.findSession(id) ?? (id === this.sourceId() ? this.remoteSource : undefined))?.id ?? '';
  }

  private isLost(): boolean {
    const kind = this.source().kind;
    return kind === 'deleted' || kind === 'missing';
  }

  private showsLost(): boolean {
    return this.lost && this.isLost();
  }

  private tellLost(): void {
    const shown = this.showsLost();
    if (shown === this.lostTold) return;
    this.lostTold = shown;
    this.onLost(shown);
  }

  /** The switch stands in the bar, unless it came from no conversation or that is not known yet. */
  private switches(): boolean {
    const kind = this.source().kind;
    return this.summary() !== undefined && kind !== 'none' && (kind !== 'checking' || this.sourceId().length > 0) &&
      (kind !== 'away' || this.source().tied);
  }

  private lack(): WorkflowLack | undefined {
    const task = this.summary();
    if (task === undefined) return undefined;
    return workflowLack(this.source(), task, this.taskView()?.deliverables?.length ?? 0,
      this.store.hostById(this.hostId)?.name ?? task.hostName, this.lang);
  }

  /** The one thing to do about it is being done. */
  private isMending(): boolean {
    const signal = this.store.hostSignal(this.store.hostById(this.hostId));
    return this.mending || (this.away() && (signal === 'connecting' || signal === 'reconnecting'));
  }

  private goAcross(): void {
    const source = this.source();
    if (this.showsLost()) this.showLost(false);
    else if (source.session !== undefined) this.onReturn(this.sourceId());
    else if (this.isLost()) this.showLost(true);
    else if (source.kind === 'unknown') void this.checkAgain();
  }

  private showLost(lost: boolean): void {
    this.getUIContext().animateTo({ duration: this.quiet() ? 0 : 180, curve: Curve.EaseOut },
      (): void => { this.lost = lost; });
    this.tellLost();
  }

  private async checkAgain(): Promise<void> {
    if (this.mending) return;
    this.mending = true;
    try {
      await this.askForSource();
    } finally {
      this.mending = false;
    }
  }

  private async restore(): Promise<void> {
    const root = this.archivedRootId();
    if (this.mending || root.length === 0) return;
    let restored = false;
    this.mending = true;
    try {
      restored = await this.store.unarchiveSession(root);
    } catch {
      // Said below, as any other failure.
    } finally {
      this.mending = false;
    }
    if (restored) this.onReturn(this.sourceId());
    else this.store.showToast(pendingErrorMessage(undefined, false, this.lang), '', undefined, 'alert');
  }

  private mend(): void {
    const task = this.summary();
    const lack = this.lack();
    if (task === undefined || lack === undefined) return;
    switch (lack.remedy) {
      case 'restore': void this.restore(); break;
      case 'reconnect': toastFailure(this.store.tryHostAgain(this.hostId), this.lang); break;
      case 'carry': this.carry(task); break;
      case 'start': this.onNewSession(this.hostId, task.projectPath); break;
      case 'retry': void this.checkAgain(); break;
      default: break;
    }
  }

  private carry(task: TaskSummary): void {
    const outputs = this.taskView()?.deliverables ?? [];
    this.onCarry(this.hostId, task.projectPath, carriedDraft(this.taskTitle(), outputs, this.lang),
      outputs.filter((output: TaskDeliverable): boolean => output.kind === 'document'));
  }

  private showMissingTargetComputerToast(targetHost: string): void {
    const kind = missingTargetComputerKind(targetHost, this.store.hostsUnread, this.store.unreadableHostIds);
    if (kind === 'unpaired') {
      this.store.showToast(targetComputerNotPairedText(this.lang), '', undefined, 'alert');
      return;
    }
    const damaged = damagedPairingsStrings(this.lang);
    const message = kind === 'unread' ? damaged.closedTitle : damaged.oneDamaged;
    const repair = this.onRepairPairing;
    if (repair !== undefined) {
      this.store.showToast(message, stringsFor(this.lang).hostsTitle, repair, 'alert', 6);
    } else {
      this.store.showToast(message, '', undefined, 'alert');
    }
  }

  private openSession(id: string): void {
    if (id.length === 0) return;
    const full = stepSessionKey(this.hostId, id);
    if (full === this.sourceId()) {
      this.goAcross();
      return;
    }
    const targetHost = stepSessionHost(this.hostId, full);
    if (!this.store.hosts.some((host: HostSummary): boolean => host.id === targetHost)) {
      this.showMissingTargetComputerToast(targetHost);
      return;
    }
    this.onOpenSession(full);
  }

  private openDocument(artifactId: string, version: number, title: string, reviewRoundId: string = ''): void {
    this.onOpenDocument(this.hostId, this.taskId, artifactId, version, title, reviewRoundId);
  }

  private openOutput(output: WorkflowOutput): void {
    if (output.kind === 'changes') this.openFolder('changes');
    else this.openDocument(output.artifactId, output.version, output.title, this.reviewOf(output.roundId) ?? '');
  }

  private openFolder(panel: 'files' | 'changes'): void {
    const task = this.summary();
    if (task !== undefined) this.onOpenFolder(this.hostId, task.worktreePath ?? task.projectPath, panel);
  }

  // MARK: A line to the step at work

  /** The session it goes to, by its id on its own computer. Empty while the workflow itself keeps it. */
  private stepId(): string {
    const run = this.summary();
    return run === undefined ? '' : workflowNoteSession(run) ?? '';
  }

  /** One for the whole workflow, so that what is half typed stays when the step moves on. */
  private note(): WorkflowNote {
    return this.store.workflowNote(this.hostId, this.taskId);
  }

  private draft(): string {
    const revision = this.draftRevision + this.store.workflowNoteRevision;
    return this.note().text();
  }

  private editDraft(text: string): void {
    if (text === this.note().text()) return;
    this.note().write(text);
    this.noteTouched = true;
    this.draftRevision++;
  }

  /** Asks whether a line whose answer never came arrived, while its computer and this page are there. */
  private askAboutNote(): void {
    const note = this.note();
    const unanswered = note.unanswered();
    const scopeHost = unanswered !== undefined && unanswered.scope !== this.taskId
      ? stepSessionHost(this.hostId, unanswered.scope) : this.hostId;
    const targetOnline = scopeHost === this.hostId ? this.online : this.store.isHostConnected(scopeHost);
    const id = targetOnline && !note.isSending() ? unanswered?.requestId ?? '' : '';
    if (id === this.asking) return;
    this.asking = id;
    if (id.length > 0) void note.confirm((): boolean => this.asking === id);
  }

  private stepName(): string {
    const run = this.summary();
    const step = run === undefined ? undefined : currentWorkflowStep(run);
    return step === undefined ? this.taskTitle() : this.row(step.id).name;
  }

  private async sendNote(): Promise<void> {
    const session = this.stepId();
    const run = this.summary();
    const step = run === undefined ? undefined : currentWorkflowStep(run);
    if (this.actionBusy || !this.hostOnline()) return;
    try {
      const went = await this.store.sendWorkflowNote(this.hostId, this.taskId, session);
      // Its card shows what was just said to it.
      if (step !== undefined && went === (session.length > 0 ? session : this.taskId)) {
        this.activeTab = 'timeline';
        this.unfolded = step.id;
      }
    } catch (e) {
      this.store.showToast(this.whyNotSent(e as Error), '', undefined, 'alert');
    }
  }

  private whyNotSent(error: Error): string {
    if (error instanceof WorkflowStepOver) return returnCopy(this.lang).stepMovedOn;
    // The link can be lost before it goes too, and then it is not kept as one that went.
    const unanswered = this.note().unanswered();
    const went = mayHaveArrived(error) && unanswered !== undefined;
    const targetHost = unanswered !== undefined && unanswered.scope !== this.taskId
      ? stepSessionHost(this.hostId, unanswered.scope) : this.hostId;
    return went ? this.store.sendFailureWords(targetHost, error, this.lang) : rpcFailureWords(error, this.lang);
  }

  // MARK: Actions

  private pickAgent(id: string): void {
    this.pickingStep = this.taskView()?.fullWorkflow?.steps.find((one: WorkflowStep): boolean => one.id === id);
  }

  private tapStep(id: string): void {
    const row = this.row(id);
    if (row.tap === 'pick') {
      this.pickAgent(id);
      return;
    }
    if (row.tap !== 'unfold') return;
    this.getUIContext().animateTo({ duration: this.quiet() ? 0 : Motion.fold, curve: Curve.EaseOut },
      (): void => { this.unfolded = this.unfolded === id ? '' : id; });
  }

  private update(patch: TaskUpdatePatch): void {
    void this.runAction(async (): Promise<void> => {
      if (await this.store.updateTask(this.hostId, this.taskId, patch)) return;
      this.store.showToast(pendingErrorMessage(undefined, false, this.lang), '', undefined, 'alert');
    });
  }

  private archive(): void {
    const store = this.store;
    const hostId = this.hostId;
    const taskId = this.taskId;
    void this.runAction(async (): Promise<void> => {
      if (!await archiveTaskWithPinUndo(store, hostId, taskId, this.lang)) {
        store.showToast(pendingErrorMessage(undefined, false, this.lang), '', undefined, 'alert');
        return;
      }
      this.onBack();
    });
  }

  private askRemoveWorktree(kept: TaskKeptWorktree): void {
    const question = taskWorktreeQuestion(this.store, this.hostId, this.taskId, kept,
      this.summary()?.branch ?? '', this.lang);
    question.onRemoved = (text: string): void => {
      if (text.length > 0) this.store.showToast(text);
    };
    askWorktreeRemoval(question);
  }

  private taskEntries(): PopEntry[][] {
    const task = this.summary();
    if (task === undefined) return [];
    const words = workflowCopy(this.lang);
    const usable = this.hostOnline() && !this.actionBusy;
    const archived = task.archivedAt !== undefined;
    return [[
      PopEntry.row(pinStrings(this.lang).pinAction, 'pin', (): void => {
        this.pinTarget = {
          kind: 'task', hostId: this.hostId, hostName: this.store.hostById(this.hostId)?.name ?? task.hostName,
          title: task.title, taskId: this.taskId, currentScope: effectiveSessionPinScope(task.pinnedAt, task.pinScope),
          outOfView: true,
        };
      }).enabled(usable),
      PopEntry.row(task.unread ? words.markRead : words.markUnread, 'circle',
        (): void => this.update({ unread: !task.unread })).enabled(usable),
      PopEntry.row(words.renameTask, 'edit', (): void => {
        this.renameDraft = this.taskTitle();
        this.showRenameModal = true;
      }).enabled(usable),
    ], [
      PopEntry.row(archived ? words.unarchiveTask : words.archiveTask, 'archive',
        (): void => { if (archived) this.update({ archived: false }); else this.archive(); }).enabled(usable),
      this.isTaskActive()
        ? PopEntry.row(returnCopy(this.lang).stopWorkflow, 'stop-circle', (): void => { this.stopping = true; })
          .dangerous().enabled(usable)
        : PopEntry.row(words.deleteTask, 'trash', (): void => { this.deleting = true; }).dangerous().enabled(usable),
    ]];
  }

  private panelEntries(): PopEntry[] {
    const words = workflowCopy(this.lang);
    const documents = this.documentsInTask().length;
    const changed = this.changedFiles();
    return [
      PopEntry.row(words.panelFiles, 'folder', (): void => this.openFolder('files')).enabled(this.hostOnline()),
      PopEntry.row(words.panelChanges, 'git-compare', (): void => this.openFolder('changes'))
        .says(changed > 0 ? String(changed) : '').enabled(this.hostOnline()),
      PopEntry.row(words.panelDocuments, 'doc', (): void => { this.showDocsSheet = true; })
        .says(documents > 0 ? String(documents) : '')
        .enabled(documents > 0 || (this.taskView()?.deliverables?.length ?? 0) > 0),
    ];
  }

  private menuEntries(): PopEntry[] {
    const task = this.taskEntries();
    return popSections(this.menuAt === MORE ? [this.panelEntries()].concat(task) : task);
  }

  private openMenu(at: string): void {
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const page = utils.getRectangleById(PAGE);
    const button = utils.getRectangleById(at);
    if (!page.size.width || !page.size.height || !button.size.width || !button.size.height) return;
    this.getUIContext().getFocusController().clearFocus();
    this.menuAt = at;
    this.anchor = {
      id: at,
      x: ui.px2vp(button.windowOffset.x - page.windowOffset.x),
      y: ui.px2vp(button.windowOffset.y - page.windowOffset.y),
      width: ui.px2vp(button.size.width), height: ui.px2vp(button.size.height),
      hostWidth: ui.px2vp(page.size.width), hostHeight: ui.px2vp(page.size.height), prefer: 'down', end: true,
    };
    this.menuOpen = true;
  }

  // MARK: The bar

  @Builder
  private Bar() {
    Row({ space: BarSize.gap }) {
      GlassButton({
        icon: 'back', label: stringsFor(this.lang).back, buttonSize: BarSize.button, iconSize: 22,
        palette: this.palette, isDark: this.isDark, onTap: (): void => this.onBack(),
      });
      Column() {
        if (this.switches()) {
          WorkflowTabs({
            at: this.showsLost() ? 'source' : 'workflow',
            name: workflowSourceName(this.source(), this.lang),
            agentId: this.source().session?.agentId ?? '',
            icon: workflowSourceIcon(this.source().kind),
            states: this.ringStates(),
            ended: this.endedEarly(),
            label: workflowTabText(this.summary()!, this.lang),
            spoken: workflowTabSpoken(this.summary()!, this.away(), this.lang),
            palette: this.palette,
            language: this.lang,
            isDark: this.isDark,
            textSizeIndex: this.store.textSizeIndex,
            reduceMotion: this.store.reduceMotion,
            onGo: (): void => this.goAcross(),
            onMenu: (): void => { if (!this.showsLost()) this.openMenu(TITLE); },
          });
        } else if (this.summary() !== undefined) {
          this.OwnTitle();
        }
      }
      .id(TITLE)
      .layoutWeight(1)
      .clip(true)
      .justifyContent(FlexAlign.Center);
      if (this.summary() !== undefined) {
        Column() {
          GlassButton({
            icon: 'more', label: returnCopy(this.lang).more, buttonSize: BarSize.button, iconSize: 20,
            palette: this.palette, isDark: this.isDark, onTap: (): void => this.openMenu(MORE),
          });
        }
        .id(MORE);
      } else {
        Blank().width(BarSize.button);
      }
    }
    .width('100%')
    .height(BarSize.top)
    .padding({ left: BarSize.edge, right: BarSize.edge })
    .alignItems(VerticalAlign.Center);
  }

  /** A workflow that came from no conversation has its own name where the switch would be. */
  @Builder
  private OwnTitle() {
    Column({ space: 1 }) {
      Row({ space: 7 }) {
        WorkflowRing({
          states: this.ringStates(), ended: this.endedEarly(), box: 16, palette: this.palette,
          reduceMotion: this.store.reduceMotion,
        }).flexShrink(0);
        Text(this.taskTitle())
          .fontSize(scaledFont(16, this.store.textSizeIndex))
          .maxFontScale(1.2)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1);
        YuyuIcon({ icon: 'chevron-down', iconSize: 11, tint: this.palette.ink3 }).flexShrink(0);
      }
      .constraintSize({ maxWidth: '100%' })
      .justifyContent(FlexAlign.Center);
      Text(this.taskSubtitle())
        .fontSize(scaledFont(12, this.store.textSizeIndex))
        .maxFontScale(1.2)
        .fontColor(this.palette.ink3)
        .fontFeature("'tnum' 1")
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .constraintSize({ maxWidth: '100%' });
    }
    .constraintSize({ maxWidth: '100%', minHeight: BarSize.button })
    .justifyContent(FlexAlign.Center)
    .accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityDescription(returnCopy(this.lang).taskMenu)
    .onClick((): void => this.openMenu(TITLE));
  }

  // MARK: The page

  @Builder
  private Waiting(tall: number) {
    Column() {
      TurnDots({ phase: 'think', color: this.palette.ink3, dotGridSize: 20, reduceMotion: this.quiet() });
    }
    .width('100%')
    .height(tall > 0 ? tall : '100%')
    .justifyContent(FlexAlign.Center);
  }

  @Builder
  private Unreadable() {
    Column({ space: 12 }) {
      Text(this.hostOnline() ? taskReadFailed(this.lang) : workflowCopy(this.lang).offline)
        .fontSize(scaledFont(15, this.store.textSizeIndex))
        .fontColor(this.palette.ink2)
        .textAlign(TextAlign.Center);
      if (this.hostOnline()) {
        Button(workflowCopy(this.lang).retry)
          .fontColor(this.palette.control)
          .backgroundColor(this.palette.controlTint)
          .onClick((): void => { if (!this.loading && this.hostOnline()) void this.loadTask(); });
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 24, right: 24 })
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center);
  }

  @Builder
  private Steps() {
    Column({ space: 8 }) {
      ForEach(this.stepIds(), (id: string) => {
        WorkflowStepCard({
          store: this.store, hostId: this.hostId, taskId: this.taskId, row: this.row(id),
          unfolded: this.unfolded === id, now: this.now, palette: this.palette, lang: this.lang, isDark: this.isDark,
          onTap: (): void => this.tapStep(id),
          onOpenOutput: (output: WorkflowOutput): void => this.openOutput(output),
          onOpenSession: (sessionId: string): void => this.openSession(sessionId),
        });
      }, (id: string): string => id);
    }
    .width('100%')
    .padding({ left: 12, right: 12 })
    .margin({ top: 16 });
  }

  @Builder
  private Chart() {
    if (this.taskView() === undefined) {
      this.Waiting(220);
    } else {
      TaskFlowchart({
        store: this.store, hostId: this.hostId,
        taskView: this.displayedView, readView: (): TaskViewSummary | undefined => this.taskView(),
        rows: this.rows(),
        source: this.source(),
        now: this.now,
        palette: this.palette,
        lang: this.lang,
        isDark: this.isDark,
        reduceMotion: this.store.reduceMotion,
        onOpenSession: (sessionId: string): void => this.openSession(sessionId),
        onOpenSource: (): void => this.goAcross(),
        onPickStep: (step: WorkflowStep): void => { this.pickingStep = step; },
        onOpenNeed: (need: TaskNeedSummary): void => { this.dockNeed = taskNeedKey(need); },
      })
        .margin({ left: 12, right: 12, top: 16 });
    }
  }

  /** What belongs to no step: what else it made, and the worktrees it left on the computer. */
  @Builder
  private Left() {
    if (workflowLeftOutputs(this.taskView()).length > 0) {
      Column({ space: 8 }) {
        Text(returnCopy(this.lang).made)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding({ left: 16 });
        TaskDeliverablesList({
          store: this.store,
          hostId: this.hostId,
          taskId: this.taskId,
          deliverables: workflowLeftOutputs(this.taskView()),
          branch: this.isTaskActive() ? '' : this.summary()?.branch ?? '',
          palette: this.palette,
          lang: this.lang,
          onOpenDocument: (artifactId: string, version: number, title: string): void =>
            this.openDocument(artifactId, version, title),
          onOpenLink: this.onOpenLink,
        });
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 12, right: 12 })
      .margin({ top: 22 });
    }
    if (!this.isTaskActive() && (this.taskView()?.keptWorktrees?.length ?? 0) > 0) {
      KeptWorktrees({
        kept: this.taskView()?.keptWorktrees ?? [], online: this.hostOnline(), palette: this.palette, lang: this.lang,
        textSizeIndex: this.store.textSizeIndex,
        onRemove: (kept: TaskKeptWorktree): void => this.askRemoveWorktree(kept),
      })
        .padding({ left: 12, right: 12 })
        .margin({ top: 22 });
    }
  }

  @Builder
  private Page(task: TaskSummary) {
    Scroll() {
      Column() {
        WorkflowPageHead({
          title: this.taskTitle(),
          origin: workflowOrigin(this.source(), this.summary() ?? task, this.taskView(), this.now, this.lang),
          states: this.ringStates(), ended: this.endedEarly(), palette: this.palette, isDark: this.isDark,
          textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
        });
        if (this.source().kind === 'none' && (this.taskView()?.text ?? '').trim().length > 0) {
          WorkflowRequest({
            store: this.store, hostId: this.hostId, text: this.taskView()?.text ?? '', pace: this.taskView()?.pace,
            palette: this.palette, lang: this.lang, isDark: this.isDark,
          })
            .margin({ left: 12, right: 12, bottom: 10 });
        }
        if (this.lack() !== undefined) {
          WorkflowSourceNotice({
            lack: this.lack()!, busy: this.isMending(), palette: this.palette, lang: this.lang,
            textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
            onTap: (): void => this.mend(),
          })
            .margin({ left: 12, right: 12, bottom: 10 });
        }
        WorkflowStatus({
          stand: workflowStand(
            this.summary() ?? task, this.taskView(), this.source().kind, this.away(), this.now, this.lang),
          stoppable: this.stoppable(), palette: this.palette, lang: this.lang, textSizeIndex: this.store.textSizeIndex,
          onStop: (): void => { this.stopping = true; },
        })
          .margin({ left: 12, right: 12 });
        if (this.taskView() !== undefined || this.hostOnline()) {
          Column() {
            YuyuSegmented({
              options: ['timeline', 'flowchart'],
              names: [workflowCopy(this.lang).viewTimeline, workflowCopy(this.lang).viewFlowchart],
              selection: this.activeTab, round: true, textSizeIndex: this.store.textSizeIndex, palette: this.palette,
              onPick: (value: string): void => { this.activeTab = value === 'flowchart' ? 'flowchart' : 'timeline'; },
            });
          }
          .width('100%')
          .padding({ left: 12, right: 12 })
          .margin({ top: 18 });
        }
        if (this.activeTab === 'flowchart') {
          this.Chart();
        } else {
          this.Steps();
        }
        this.Left();
      }
      .width('100%')
      .constraintSize({ maxWidth: 720 })
      .padding({ top: 12, bottom: this.barHeight > 0 ? this.barHeight : this.bottomInset + 24 });
    }
    .width('100%')
    .height('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
    .onScrollStart((): void => { this.getUIContext().getFocusController().clearFocus(); });
  }

  private stepNoteKeyFor(need: string): string {
    const scope = this.store.overviewResolutionScope(this.hostId);
    if (scope.length === 0 || need.length === 0) return '';
    return stepNoteKey(this.hostId, scope, this.taskId, this.summary()?.createdAt, need);
  }

  /** Over the page: what waits for the user, or a line to the step at work. */
  @Builder
  private Bottom() {
    Column() {
      if (this.needs().length > 0) {
        Column() {
          TaskDock({
            taskView: this.displayedView, readView: (): TaskViewSummary | undefined => this.taskView(),
            shownNeed: this.dockNeed,
            hostId: this.hostId,
            hostVersion: this.store.hostById(this.hostId)?.version ?? '',
            hostOnline: this.hostOnline(),
            busy: this.actionBusy,
            palette: this.palette,
            lang: this.lang,
            isDark: this.isDark,
            notesRevision: this.store.workflowNoteRevision,
            arrival: this.dockPlace.entry,
            readDraft: (need: string): string => {
              const key = this.stepNoteKeyFor(need);
              return key.length > 0 ? (this.store.inboxNotes.get(key)?.text ?? '') : '';
            },
            onDraftChange: (need: string, text: string): void => {
              saveStepNote(this.store.inboxNotes, this.stepNoteKeyFor(need), text);
            },
            onNoteGoes: (need: string, text: string): (() => void) => {
              const key = this.stepNoteKeyFor(need);
              return (): void => stepNoteSent(this.store.inboxNotes, key, text);
            },
            agentNameOf: (id: string): string => this.store.agentDisplayName(this.hostId, id),
            onReview: (roundId: string, approve: boolean, note?: string): Promise<boolean> => {
              const need = this.shownNeedOf('review', undefined, roundId);
              return this.runAction(async (): Promise<void> => {
                await this.store.reviewTaskRound(this.hostId, this.taskId, roundId, approve, note);
              }, need);
            },
            onAnswer: (roundId: string, outcome: string, note?: string): Promise<boolean> => {
              const need = this.shownNeedOf('person', undefined, roundId);
              return this.runAction(async (): Promise<void> => {
                await this.store.answerTaskStep(this.hostId, this.taskId, roundId, outcome, note);
              }, need);
            },
            onRetryStep: (stepId: string, identity: string, note?: string): Promise<boolean> => {
              const host = this.hostId;
              const task = this.taskId;
              const need = this.shownNeedOf('retry', stepId);
              const guard = this.guardNeed(stepId, identity);
              let blocked = false;
              return this.runAction(async (): Promise<void> => {
                await this.store.retryTaskStep(this.hostId, this.taskId, stepId, note, (): boolean => {
                  const ok = guard();
                  if (!ok && this.hostId === host && this.taskId === task) blocked = true;
                  return ok;
                });
              }, need, (): boolean => blocked);
            },
            onExtend: (by: TaskExtendLimit, note?: string): Promise<boolean> => {
              const host = this.hostId;
              const task = this.taskId;
              const need = this.shownNeedOf('circuit_breaker');
              const guard = this.guardNeed();
              let blocked = false;
              return this.runAction(async (): Promise<void> => {
                await this.store.extendTaskLimit(this.hostId, this.taskId, by, note, (): boolean => {
                  const ok = guard();
                  if (!ok && this.hostId === host && this.taskId === task) blocked = true;
                  return ok;
                });
              }, need, (): boolean => blocked);
            },
            onPickAgent: (stepId: string): void => this.pickAgent(stepId),
            onCancelTask: (): void => { this.stopping = true; },
            onOpenSession: (sessionId: string): void => this.openSession(sessionId),
            onOpenDocument: (artifactId: string, version: number, title: string, reviewRoundId?: string): void =>
              this.openDocument(artifactId, version, title, reviewRoundId ?? ''),
            onStepMoved: (): void => {
              if (this.summary() !== undefined) {
                this.store.showToast(taskStepChangedText(this.lang), '', undefined, 'alert');
              }
            },
          });
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 12, bottom: this.bottomInset + 10 });
      } else if (this.talks()) {
        WorkflowNoteBar({
          text: this.draft(),
          placeholder: this.stepId().length === 0 ? returnCopy(this.lang).addNoteOn
            : fill(returnCopy(this.lang).addNote, 'step', this.stepName()),
          hint: this.stepId().length === 0 ? returnCopy(this.lang).noteKept
            : fill(returnCopy(this.lang).noteOnly, 'step', this.stepName()),
          busy: this.actionBusy || this.note().isSending(),
          returnToSend: this.store.returnToSend,
          bottomInset: this.bottomInset,
          palette: this.palette,
          lang: this.lang,
          isDark: this.isDark,
          textSizeIndex: this.store.textSizeIndex,
          onWriting: (focused: boolean): void => { this.writing = focused; },
          onEdit: (text: string): void => this.editDraft(text),
          onSend: (): void => { void this.sendNote(); },
        });
      }
    }
    .width('100%')
    .constraintSize({ maxWidth: 744 })
    // The page ends behind it, so nothing shows again below.
    .linearGradient({
      direction: GradientDirection.Bottom,
      colors: [[withAlpha(this.palette.desk, 0), 0], [this.palette.desk, 0.62], [this.palette.desk, 1]],
    })
    .hitTestBehavior(HitTestMode.Transparent)
    .onSizeChange((_old: SizeOptions, next: SizeOptions): void => {
      if (typeof next.height === 'number') this.barHeight = next.height;
    });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        BackStep({ over: false, covers: false, onBack: (): void => this.onBack() });
        this.Bar();
        Column() {
          if (this.showsLost()) {
            WorkflowLostSource({
              lack: this.lack()!, busy: this.isMending(), palette: this.palette, lang: this.lang,
              textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
              onTap: (): void => this.mend(),
            });
          } else if (this.loading && this.summary() === undefined) {
            this.Waiting(0);
          } else if (this.summary() === undefined || (this.taskView() === undefined && this.hostOnline() && !this.loading)) {
            this.Unreadable();
          } else {
            this.Page(this.summary()!);
          }
        }
        .width('100%')
        .layoutWeight(1);
      }
      .width('100%')
      .height('100%')
      .padding({ top: this.topInset });

      if (this.summary() !== undefined && !this.showsLost()) {
        this.Bottom();
      }

      // Step pick sheet modal
      if (this.pinTarget !== null) {
        PinPlaceSheet({
          store: this.store,
          target: this.pinTarget,
          palette: this.palette,
          lang: this.lang,
          isDark: this.isDark,
          onDismiss: (): void => { this.pinTarget = null; },
        });
      }

      if (this.pickingStep !== undefined) {
        StepPickSheet({
          store: this.store,
          hostId: this.hostId,
          stepTitle: this.taskView()?.fullWorkflow !== undefined
            ? workflowStepDisplayName(this.taskView()!.fullWorkflow!, this.pickingStep.id, this.lang)
            : this.pickingStep.name,
          currentPick: this.pickFor(this.pickingStep.id),
          avoidAgentId: this.avoidAgentFor(this.pickingStep),
          allowPinEveryTask: (this.summary()?.workflowId?.length ?? 0) > 0,
          bottomInset: this.bottomInset,
          palette: this.palette,
          lang: this.lang,
          onClose: (): void => { this.pickingStep = undefined; },
          onConfirm: (pick: StepPick | null, pinForEveryTask: boolean): void => {
            const targetStep = this.pickingStep;
            const wfId = this.summary()?.workflowId ?? '';
            const ownTaskPin = targetStep !== undefined ? this.pickFor(targetStep.id) : undefined;
            const wfPin = targetStep !== undefined && wfId.length > 0
              ? this.store.workflowFor(this.hostId, wfId)?.pins[targetStep.id]
              : undefined;
            this.pickingStep = undefined;
            if (targetStep === undefined) return;
            const taskPick = phoneStepPick(pick, ownTaskPin, wfPin);
            const workflowPick = pinForEveryTask && wfId.length > 0 ? phoneStepPick(pick, wfPin) : null;
            void this.runAction(async (): Promise<void> => {
              await this.store.pinTaskStep(this.hostId, this.taskId, targetStep.id, taskPick);
              if (pinForEveryTask && wfId.length > 0) {
                await this.store.pinWorkflowStep(this.hostId, wfId, targetStep.id, workflowPick);
              }
            });
          },
        });
      }

      // Documents & deliverables sheet
      if (this.showDocsSheet) {
        this.DocumentsSheet();
      }

      // Rename modal
      if (this.showRenameModal) {
        this.RenameModal();
      }

      if (this.deleting) {
        this.DeleteModal();
      }

      if (this.stopping) {
        WorkflowStopDialog({
          store: this.store, hostId: this.hostId, taskId: this.taskId, palette: this.palette, lang: this.lang,
          onClose: (): void => { this.stopping = false; },
          onReturn: (sourceId: string): void => this.onReturn(sourceId),
        });
      }

      PopMenu({
        anchor: this.anchor, entries: (): PopEntry[] => this.menuEntries(), palette: this.palette, isDark: this.isDark,
        textSizeIndex: this.store.textSizeIndex, closeLabel: partsWords(this.lang).closeMenu,
        reduceMotion: this.store.reduceMotion, open: this.menuOpen,
        onClose: (): void => { this.menuOpen = false; },
      });
    }
    .id(PAGE)
    .width('100%')
    .height('100%')
    .backgroundColor(this.showsLost() ? this.palette.app : this.palette.desk)
    .onSizeChange((): void => { if (this.menuOpen) this.openMenu(this.menuAt); else this.showInitialActions(); });
  }

  @Builder
  private DocumentsSheet() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.showDocsSheet = false; } });

      Column({ space: 12 }) {
        Row() {
          Text(workflowCopy(this.lang).panelDocuments)
            .fontSize(16)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Text(workflowCopy(this.lang).close)
            .fontSize(14.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .onClick((): void => { this.showDocsSheet = false; });
        }
        .width('100%');

        Scroll() {
          Column({ space: 12 }) {
            if (this.documentsInTask().length > 0) {
              Column({ space: 0 }) {
                ForEach(
                  this.documentsInTask(),
                  (doc: TaskDocRow, idx: number) => {
                    Column() {
                      if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 40 });
                      Row({ space: 10 }) {
                        YuyuIcon({ icon: 'doc', iconSize: 16, tint: this.palette.iconInk });
                        Column({ space: 2 }) {
                          Text(doc.title)
                            .fontSize(14)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.ink)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis });
                          Text(`v${doc.version}${doc.stepName.length > 0 ? ` · ${doc.stepName}` : ''}`)
                            .fontSize(12)
                            .fontColor(this.palette.ink3);
                        }
                        .alignItems(HorizontalAlign.Start)
                        .layoutWeight(1);
                        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
                      }
                      .width('100%')
                      .padding(12)
                      .onClick((): void => {
                        this.showDocsSheet = false;
                        this.openDocument(doc.artifactId, doc.version, doc.title, doc.reviewRoundId ?? '');
                      });
                    }
                    .width('100%');
                  },
                  (doc: TaskDocRow): string => `${doc.artifactId}:${doc.version}`,
                );
              }
              .width('100%')
              .borderRadius(12)
              .backgroundColor(this.palette.card)
              .border({ width: 0.75, color: this.palette.lineSubtle });
            }

            if ((this.taskView()?.deliverables?.length ?? 0) > 0) {
              TaskDeliverablesList({
                store: this.store,
                hostId: this.hostId,
                taskId: this.taskId,
                deliverables: this.taskView()!.deliverables!,
                palette: this.palette,
                lang: this.lang,
                onOpenDocument: (artifactId: string, version: number, title: string): void => {
                  this.showDocsSheet = false;
                  this.openDocument(artifactId, version, title);
                },
                onOpenLink: this.onOpenLink,
              });
            }
          }
          .width('100%');
        }
        .constraintSize({ maxHeight: 400 })
        .scrollBar(BarState.Off);
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 16, bottom: this.bottomInset + 16 })
      .borderRadius({ topLeft: 22, topRight: 22 })
      .backgroundColor(this.palette.desk);
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private RenameModal() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.showRenameModal = false; } });

      Column({ space: 12 }) {
        Text(workflowCopy(this.lang).renameTask)
          .fontSize(16)
          .fontWeight(600)
          .fontColor(this.palette.ink);
        TextInput({ text: this.renameDraft })
          .fontSize(14.5)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .padding({ left: 12, right: 12, top: 9, bottom: 9 })
          .onChange((val: string): void => { this.renameDraft = val; });
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).cancel).fontSize(14).fontColor(this.palette.ink);
          }
          .constraintSize({ minHeight: 44 })
          .padding({ top: 8, bottom: 8 })
          .responseRegion(minTouchRegion(44))
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.showRenameModal = false; });

          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).save).fontSize(14).fontWeight(600).fontColor(this.palette.onFill);
          }
          .constraintSize({ minHeight: 44 })
          .padding({ top: 8, bottom: 8 })
          .responseRegion(minTouchRegion(44))
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.control)
          .onClick((): void => {
            const next = this.renameDraft.trim();
            this.showRenameModal = false;
            if (next.length > 0) {
              this.update({ title: next });
            }
          });
        }
        .width('100%');
      }
      .width('86%')
      .padding(18)
      .borderRadius(16)
      .backgroundColor(this.palette.card)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private DeleteModal() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.deleting = false; } });

      Column({ space: 12 }) {
        Text(workflowCopy(this.lang).deleteTask)
          .fontSize(16)
          .fontWeight(600)
          .fontColor(this.palette.ink);
        Text(workflowCopy(this.lang).deleteTaskConfirm)
          .fontSize(13.5)
          .lineHeight(19)
          .fontColor(this.palette.ink2);
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).cancel).fontSize(14).fontColor(this.palette.ink);
          }
          .constraintSize({ minHeight: 44 })
          .padding({ top: 8, bottom: 8 })
          .responseRegion(minTouchRegion(44))
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.deleting = false; });

          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).deleteTask)
              .fontSize(14)
              .fontWeight(600)
              .fontColor('#FFFFFF');
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.danger)
          .onClick((): void => {
            this.deleting = false;
            void this.runAction(async (): Promise<void> => {
              if (await this.store.deleteTask(this.hostId, this.taskId)) this.onBack();
              else this.store.showToast(pendingErrorMessage(undefined, false, this.lang), '', undefined, 'alert');
            });
          });
        }
        .width('100%');
      }
      .width('86%')
      .padding(18)
      .borderRadius(16)
      .backgroundColor(this.palette.card)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .height('100%');
  }
}
