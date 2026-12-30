// Routine detail screen, in-place auto-saving schedule modal, paginated run history,
// live refresh + Reload, delete confirmation with run sessions count, and RoutineRunBanner.
// Ported 1:1 from Kettu for iOS RoutinePage.swift (`g9-pages` hi-fi).

import { showAppAlert } from '../state/AppAlert';
import {
  IOS_PARITY_UI,
  RoutinePromptEdit,
  isRoutineRunActive,
  routineRowStatus,
  scheduleProblem,
} from '@yuyu/kit';
import type {
  PermissionScope,
  Routine,
  RoutineRef,
  RoutineRun,
  RoutineSchedule,
  RoutineUpdatePatch,
} from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { HostWireEvent } from '../state/LiveSessions';
import {
  buildRoutineRunsParams,
  canGrantRoutineAccess,
  executeRoutineFullAccessGrant,
  hasRoutineFullAccess,
  matchesRoutineGrantContext,
  matchesRoutineGrantTarget,
  matchesRoutineScopeTarget,
  parseRoutineRunPage,
  shouldShowRoutineFullAccess,
  standaloneRoutinePermissionMode,
  supportsRoutineFullAccess,
} from '../state/RoutineProtocol';
import type { RoutineFullAccessGrantOutcome } from '../state/RoutineProtocol';
import { securityLock } from '../state/SecurityLockStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  formatRoutineDateTime,
  formatRoutineSchedule,
  routineCopy,
  routineDeleteSessionsNote,
  routineDeleteTitle,
  routineRowStatusLabel,
  routineRunDurationText,
  routineRunStatusLabel,
  routineSkippedRunSummary,
} from '../theme/RoutineStrings';
import { YuyuRoutineRequests } from '../yuyu/parity/YuyuRoutineRequests';
import type { RoutineQuestionDrafts } from '../yuyu/parity/YuyuRoutineRequests';
import { routinePausedRunText, yuyuRoutineText } from '../yuyu/YuyuRoutineText';
import { agentMarkMedia } from '../components/AgentMark';
import { YuyuIcon } from '../components/YuyuIcon';
import { RoutineScopeRows, RoutineTimeLimitRow, RoutineWhereRows } from '../components/RoutineForm';
import type { RoutineWhereSelection } from '../components/RoutineForm';
import { ScheduleEditor } from '../components/ScheduleEditor';
import { TurnDots } from '../components/TurnDots';
import { BackArrow } from '../components/BackStep';
import { Scrim } from '../components/Scrim';
import { minTouchRegion } from '../theme/TouchRegion';

/** Liquid-glass banner shown at the top of SessionDetailPage when viewing a routine run. */
@Component
export struct RoutineRunBanner {
  @Prop routineRef: RoutineRef;
  @Prop routineName: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onOpenRoutine?: () => void;

  private subtitle(): string {
    const c = routineCopy(this.lang);
    const kind = this.routineRef.trigger === 'manual' ? c.runBannerManual : c.runBannerScheduled;
    if (this.routineRef.scheduledFor !== undefined && this.routineRef.scheduledFor > 0) {
      return `${kind} · ${formatRoutineDateTime(this.routineRef.scheduledFor, this.lang)}`;
    }
    return kind;
  }

  build() {
    Row({ space: 10 }) {
      YuyuIcon({ icon: 'routines', iconSize: 16, tint: this.palette.ink2 });
      Column({ space: 1 }) {
        Text(this.routineName.length > 0 ? this.routineName : this.routineRef.routineId)
          .fontSize(13.5)
          .fontWeight(600)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.subtitle())
          .fontSize(11.5)
          .fontColor(this.palette.ink3)
          .maxLines(1);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      if (this.onOpenRoutine !== undefined) {
        Text(routineCopy(this.lang).openRoutine)
          .fontSize(12)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
          .borderRadius(9)
          .backgroundColor(this.palette.controlTint)
          .onClick((): void => {
            if (this.onOpenRoutine !== undefined) this.onOpenRoutine();
          });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: 8 })
    .alignItems(VerticalAlign.Center)
    .borderRadius(14)
    .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
    .clip(true);
  }
}

interface RoutineDetailArgs {
  rt: Routine;
}

@Component
export struct RoutinePage {
  @ObjectLink @Watch('routineListChanged') store: AppStore;
  @Prop hostId: string = '';
  @Prop routineId: string = '';
  @Prop pageVisible: boolean = true;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onBack: () => void = () => {};
  onOpenSession: (sessionId: string) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string, hostId: string) => void;
  onRunSession?: (hostId: string, fullId: string) => void;
  questionDrafts?: RoutineQuestionDrafts;
  onDuplicate: (routine: Routine) => void = () => {};

  @State editingPrompt: string = '';
  @State private promptError: string = '';
  @State private grantRevision: number = 0;
  // Keep the row the user saw while a local edit is waiting for its receipt.
  private promptBase: Routine | undefined = undefined;
  private promptEdited: boolean = false;
  private promptSave: Promise<boolean> | undefined = undefined;
  private routineRows: Routine[] = [];
  @State renaming: boolean = false;
  @State renameInput: string = '';
  @State showScheduleModal: boolean = false;
  @State draftSchedule: RoutineSchedule = { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' };
  @State runs: RoutineRun[] = [];
  @State olderCursor: number | undefined = undefined;
  @State loadingRuns: boolean = false;
  @State loadingEarlierRuns: boolean = false;
  @State refreshing: boolean = false;
  @State runningNow: boolean = false;
  @State cancellingRunId: string = '';
  @State confirmDelete: boolean = false;
  @State deleting: boolean = false;
  @State savingScope: boolean = false;
  @State errorText: string = '';
  private unsubEvents: HostEventUnsubscribe | null = null;
  /** A run changed while the runs were being read, so the answer may be from before it. */
  private runsChanged: boolean = false;
  private renameBase: string = '';

  aboutToAppear(): void {
    this.syncPrompt();
    const rt = this.routine();
    if (rt !== undefined) {
      this.draftSchedule = rt.trigger.schedule;
      if (rt.unseen.failed > 0 || rt.unseen.ended > 0) {
        void this.store.markRoutineSeen(rt.hostId, rt.id).catch((): void => {});
      }
    }
    this.unsubEvents = this.store.onHostEvent((hId: string, ev: HostWireEvent): void => {
      if (hId !== this.hostId) return;
      if (ev.type === 'routine.run') {
        const rawObj = ev.raw as Record<string, Object>;
        const runObj = rawObj['run'] as Record<string, Object> | undefined;
        if (runObj !== undefined && runObj['routineId'] === this.routineId) {
          void this.loadRuns(true);
        }
      } else if (ev.type === 'routine.changed') {
        this.syncPrompt();
      }
    });
    void this.loadRuns(true);
  }

  aboutToDisappear(): void {
    if (this.promptEdited && !this.promptError) void this.flushPromptIfNeeded();
    if (this.unsubEvents !== null) {
      this.unsubEvents();
      this.unsubEvents = null;
    }
  }

  private routine(): Routine | undefined {
    return this.store.routineFor(this.hostId, this.routineId);
  }

  private routineListChanged(): void {
    if (this.routineRows !== this.store.routines) this.syncPrompt();
  }

  private setPromptBase(rt: Routine | undefined): void {
    if (this.promptBase !== rt && (!this.promptBase || !matchesRoutineScopeTarget(this.promptBase, rt))) {
      this.grantRevision++;
    }
    this.promptBase = rt;
  }

  private syncPrompt(): void {
    this.routineRows = this.store.routines;
    const rt = this.routine();
    if (this.promptEdited) {
      if (!this.promptSave && rt && rt.prompt !== this.promptBase?.prompt) {
        this.promptError = yuyuRoutineText(this.lang).promptConflict;
      }
      return;
    }
    this.setPromptBase(rt);
    this.editingPrompt = rt?.prompt ?? '';
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private async reloadAll(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    this.errorText = '';
    try {
      await this.store.refreshRoutines(this.hostId);
      this.syncPrompt();
      await this.loadRuns(true);
    } catch (e) {
      this.errorText = friendlyErrorWords(e, this.lang);
    } finally {
      this.refreshing = false;
    }
  }

  private async loadRuns(reset: boolean): Promise<void> {
    if (!this.hostOnline()) return;
    if (reset) {
      if (this.loadingRuns) {
        this.runsChanged = true;
        return;
      }
      this.runsChanged = false;
      this.loadingRuns = true;
      try {
        const raw = await this.store.requestHost(this.hostId, 'routines.runs', buildRoutineRunsParams(this.routineId));
        const page = parseRoutineRunPage(raw);
        if (this.runs.length === 0) {
          this.runs = page.runs;
          this.olderCursor = page.older;
        } else {
          // Preserve already-loaded earlier runs tail on live refresh/reload (matching iOS RoutinePage.swift)
          const freshIds = new Set<string>(page.runs.map((r: RoutineRun): string => r.id));
          const tail = this.runs.filter((r: RoutineRun): boolean => !freshIds.has(r.id));
          this.runs = page.runs.concat(tail);
          if (tail.length === 0) {
            this.olderCursor = page.older;
          }
        }
      } catch (e) {
        this.errorText = friendlyErrorWords(e, this.lang);
      } finally {
        this.loadingRuns = false;
      }
      if (this.runsChanged) await this.loadRuns(true);
      return;
    }
    if (this.loadingEarlierRuns || this.olderCursor === undefined) return;
    this.loadingEarlierRuns = true;
    this.errorText = '';
    try {
      const raw = await this.store.requestHost(
        this.hostId,
        'routines.runs',
        buildRoutineRunsParams(this.routineId, this.olderCursor),
      );
      const page = parseRoutineRunPage(raw);
      const seen = new Set<string>(this.runs.map((r: RoutineRun): string => r.id));
      const more = page.runs.filter((r: RoutineRun): boolean => !seen.has(r.id));
      if (more.length > 0) {
        this.runs = this.runs.concat(more);
      }
      this.olderCursor = more.length === 0 ? undefined : page.older;
    } catch (e) {
      this.errorText = friendlyErrorWords(e, this.lang);
    } finally {
      this.loadingEarlierRuns = false;
    }
  }

  private supportsFullAccess(rt: Routine): boolean {
    return this.hostOnline() && supportsRoutineFullAccess(rt, this.store.hostWelcomeFeatures(this.hostId));
  }

  private showFullAccess(rt: Routine): boolean {
    return shouldShowRoutineFullAccess(rt, this.hostOnline(), this.store.hostWelcomeFeatures(this.hostId));
  }

  private reviewChanges(): void {
    this.syncPrompt();
    const message = this.promptError || yuyuRoutineText(this.lang).routineChangedReconfirm;
    this.errorText = message;
    this.store.showToast(message, '', undefined, 'alert');
  }

  private async requestFullAccess(revision: number): Promise<void> {
    if (this.unsubEvents === null || this.savingScope) return;
    if (revision !== this.grantRevision) {
      this.reviewChanges();
      return;
    }
    const shown = this.promptBase;
    if (!shown || shown.botFullAccess === true ||
      shown.scope.level !== 'commands' || !this.supportsFullAccess(shown)) return;
    const hostId = this.hostId;
    const generation = this.store.hostConnectionGeneration(hostId);
    if (this.promptError) {
      this.store.showToast(this.promptError, '', undefined, 'alert');
      return;
    }
    if (this.promptEdited || this.promptSave) {
      const prompt = this.editingPrompt;
      this.savingScope = true;
      try {
        if (!await this.flushPromptIfNeeded() || this.unsubEvents === null || this.hostId !== hostId ||
          this.store.hostConnectionGeneration(hostId) !== generation) return;
      } finally {
        this.savingScope = false;
      }
      const saved = this.promptBase;
      if (!saved || saved.prompt !== prompt || !matchesRoutineGrantContext(shown, saved)) {
        this.reviewChanges();
        return;
      }
    }
    const rt = this.routine();
    if (rt === undefined || rt.botFullAccess === true || !this.supportsFullAccess(rt) ||
      rt.scope.level !== 'commands') return;
    if (this.promptEdited || !this.promptBase || this.editingPrompt !== rt.prompt ||
      !matchesRoutineGrantTarget(this.promptBase, rt)) {
      this.reviewChanges();
      return;
    }
    const copy = routineCopy(this.lang);
    const fullCopy = yuyuRoutineText(this.lang);
    const confirmedRevision = this.grantRevision;
    showAppAlert(this.getUIContext(), {
      title: fullCopy.fullAccessQuestion,
      message: fullCopy.fullAccessConfirmMessage,
      primaryButton: { value: copy.cancel, action: (): void => {} },
      secondaryButton: {
        value: fullCopy.allowFullAccess,
        fontColor: this.palette.dangerStrong,
        action: (): void => { void this.saveScope(rt, rt.scope, true, generation); },
      },
    }, (): boolean => this.unsubEvents !== null && this.hostId === hostId && this.routine()?.id === rt.id,
      (): void => { void this.requestFullAccess(confirmedRevision); });
  }

  private changeScope(revision: number, scope: PermissionScope, revoke?: boolean, clearPreset?: boolean): void {
    if (this.unsubEvents === null || this.savingScope) return;
    const shown = this.promptBase;
    if (revision !== this.grantRevision || !shown) {
      this.reviewChanges();
      return;
    }
    void this.saveScope(
      shown, scope, revoke ? false : undefined, this.store.hostConnectionGeneration(shown.hostId), clearPreset === true,
    );
  }

  private async saveScope(
    target: Routine, scope: PermissionScope, full: boolean | undefined, generation: number, clearPreset: boolean = false,
  ): Promise<void> {
    if (this.savingScope || !this.hostOnline() || this.unsubEvents === null) return;
    const revision = this.grantRevision;
    const ready = (): boolean => this.unsubEvents !== null && !this.promptEdited && this.hostOnline() &&
      this.hostId === target.hostId && this.routineId === target.id &&
      this.store.hostConnectionGeneration(this.hostId) === generation;
    const scopeCurrent = (): boolean => ready() && revision === this.grantRevision && !this.promptSave &&
      !this.promptError && this.editingPrompt === target.prompt && matchesRoutineScopeTarget(target, this.routine());
    this.savingScope = true;
    try {
      if (full === true) {
        const fullCopy = yuyuRoutineText(this.lang);
        const current = (): boolean => ready() && this.editingPrompt === target.prompt &&
          canGrantRoutineAccess(target, this.routine(), this.store.hostWelcomeFeatures(this.hostId));
        const outcome: RoutineFullAccessGrantOutcome = await executeRoutineFullAccessGrant(target, {
          isReady: ready,
          currentRoutine: (): Routine | undefined => this.routine(),
          features: (): string[] => this.store.hostWelcomeFeatures(this.hostId),
          verify: async (): Promise<boolean> => await securityLock.confirmRoutineFullAccess(fullCopy.allowFullAccess),
          fetchFresh: (): Promise<Routine | undefined> => this.store.fetchFreshRoutine(target.hostId, target.id, ready),
          submit: async (patch: RoutineUpdatePatch): Promise<void> => {
            this.errorText = '';
            await this.store.updateRoutine(target.hostId, target.id, patch, current);
          },
        });
        if (outcome === 'target_changed') this.reviewChanges();
        return;
      }
      const fresh = scopeCurrent() ? await this.store.fetchFreshRoutine(target.hostId, target.id, scopeCurrent) : undefined;
      if (this.unsubEvents === null) return;
      if (!scopeCurrent() || !matchesRoutineScopeTarget(target, fresh)) {
        this.reviewChanges();
        return;
      }
      const patch: RoutineUpdatePatch = { scope };
      if (full !== undefined && this.supportsFullAccess(target)) patch.botFullAccess = full;
      if (clearPreset && standaloneRoutinePermissionMode(target) !== undefined) patch.clearPermissionMode = true;
      this.errorText = '';
      await this.store.updateRoutine(target.hostId, target.id, patch, scopeCurrent);
    } catch (e) {
      if (full !== true && this.unsubEvents !== null && !scopeCurrent()) this.reviewChanges();
      else this.errorText = (e as Error).message;
    } finally {
      this.savingScope = false;
    }
  }

  private async patchRoutine(patch: RoutineUpdatePatch): Promise<void> {
    if (!this.hostOnline()) {
      this.errorText = routineCopy(this.lang).offlineNote;
      return;
    }
    this.errorText = '';
    try {
      await this.store.updateRoutine(this.hostId, this.routineId, patch);
    } catch (e) {
      this.errorText = friendlyErrorWords(e, this.lang);
    }
  }

  private async flushPromptIfNeeded(): Promise<boolean> {
    if (this.promptSave) return this.promptSave;
    if (!this.promptEdited) return true;
    const rt = this.routine();
    if (!rt || !this.hostOnline()) {
      this.promptError = routineCopy(this.lang).offlineNote;
      return false;
    }
    if (rt.prompt !== this.promptBase?.prompt) {
      this.promptError = yuyuRoutineText(this.lang).promptConflict;
      return false;
    }
    if (!this.editingPrompt.trim()) {
      this.promptError = yuyuRoutineText(this.lang).promptRequired;
      return false;
    }
    this.promptError = '';
    this.promptSave = this.savePrompt(rt, this.editingPrompt);
    try {
      return await this.promptSave;
    } finally {
      this.promptSave = undefined;
    }
  }

  private async savePrompt(base: Routine, prompt: string): Promise<boolean> {
    const generation = this.store.hostConnectionGeneration(base.hostId);
    const current = (): boolean => {
      const rt = this.routine();
      return this.hostId === base.hostId && this.routineId === base.id && this.hostOnline() &&
        this.store.hostConnectionGeneration(base.hostId) === generation &&
        rt?.prompt === base.prompt && rt.updatedAt === base.updatedAt;
    };
    try {
      const saved = await this.store.updateRoutine(base.hostId, base.id, { prompt }, current);
      const latest = this.routine();
      if (!latest || saved.hostId !== base.hostId || saved.id !== base.id || saved.prompt !== prompt ||
        latest.prompt !== prompt || latest.updatedAt !== saved.updatedAt ||
        this.store.hostConnectionGeneration(base.hostId) !== generation) {
        this.promptError = yuyuRoutineText(this.lang).promptConflict;
        return false;
      }
      this.setPromptBase(saved);
      this.promptEdited = this.editingPrompt !== prompt;
      return !this.promptEdited;
    } catch (e) {
      this.promptError = (e as Error).message || yuyuRoutineText(this.lang).promptNotSaved;
      return false;
    }
  }

  private async submitRename(): Promise<void> {
    const rt = this.routine();
    const trimmed = this.renameInput.trim();
    const baseTrimmed = this.renameBase.trim();
    this.renaming = false;
    if (rt === undefined || trimmed.length === 0 || trimmed === baseTrimmed || trimmed === rt.name) return;
    await this.patchRoutine({ name: trimmed });
  }

  private handleScheduleEdit(next: RoutineSchedule): void {
    const rt = this.routine();
    if (rt === undefined) return;
    if (!this.hostOnline()) {
      this.draftSchedule = rt.trigger.schedule;
      this.errorText = routineCopy(this.lang).offlineNote;
      return;
    }
    this.draftSchedule = next;
    if (scheduleProblem(next, Date.now()) !== undefined) return;
    if (JSON.stringify(next) === JSON.stringify(rt.trigger.schedule)) return;
    void this.patchRoutine({ schedule: next });
  }

  private runNowInk(rt: Routine): string {
    return this.hostOnline() && !(rt.activeRun !== undefined && isRoutineRunActive(rt.activeRun.status))
      ? this.palette.onFill : '#FFFFFF';
  }

  private async handleRunNow(): Promise<void> {
    if (this.runningNow || !this.hostOnline()) return;
    this.runningNow = true;
    this.errorText = '';
    try {
      const host = this.hostId;
      const routine = this.routineId;
      const open = this.onRunSession;
      const locks = IOS_PARITY_UI ? securityLock.lockCount : 0;
      const pairing = IOS_PARITY_UI ? this.store.hostPairingKey(host) : '';
      const connection = IOS_PARITY_UI ? this.store.hostConnectionGeneration(host) : 0;
      const run = await this.store.runRoutineNow(host, routine);
      if (run !== undefined) {
        this.runs = [run].concat(this.runs.filter((r: RoutineRun): boolean => r.id !== run.id));
        if (run.sessionId !== undefined && run.sessionId.length > 0) {
          const fullId = run.sessionId.includes('/') ? run.sessionId : `${host}/${run.sessionId}`;
          if (!IOS_PARITY_UI) {
            this.onOpenSession(fullId);
          } else if (this.pageVisible && host === this.hostId && routine === this.routineId && this.hostOnline() &&
            locks === securityLock.lockCount && pairing === this.store.hostPairingKey(host) &&
            connection === this.store.hostConnectionGeneration(host)) {
            open?.(host, fullId);
          }
        }
      }
    } catch (e) {
      this.errorText = friendlyErrorWords(e, this.lang);
    } finally {
      this.runningNow = false;
    }
  }

  private async handleCancelRun(runId: string): Promise<void> {
    if (this.cancellingRunId.length > 0 || !this.hostOnline()) return;
    this.cancellingRunId = runId;
    this.errorText = '';
    try {
      await this.store.cancelRoutineRun(this.hostId, runId);
      await this.loadRuns(true);
    } catch (e) {
      this.errorText = friendlyErrorWords(e, this.lang);
    } finally {
      this.cancellingRunId = '';
    }
  }

  private async handleDelete(): Promise<void> {
    if (this.deleting) return;
    this.deleting = true;
    try {
      await this.store.deleteRoutine(this.hostId, this.routineId);
      this.confirmDelete = false;
      this.onBack();
    } catch (e) {
      this.errorText = friendlyErrorWords(e, this.lang);
      this.deleting = false;
    }
  }

  private runStatusColor(status: string): string {
    if (status === 'running' || status === 'starting' || status === 'queued' || status === 'waiting') {
      return this.palette.fox;
    }
    if (status === 'succeeded' || status === 'done') return this.palette.ok;
    if (status === 'failed' || status === 'timed_out') return this.palette.danger;
    return this.palette.ink3;
  }

  private runStatusIcon(status: string): string {
    if (status === 'waiting') return 'chat-question';
    if (status === 'failed' || status === 'timed_out') return 'alert-circle';
    if (status === 'skipped' || status === 'cancelled' || status === 'interrupted') return 'minus-circle';
    return 'check-circle';
  }

  private isRunSpinnerActive(status: string): boolean {
    return status === 'queued' || status === 'starting' || status === 'running';
  }

  private runSummaryLine(run: RoutineRun): string {
    const c = routineCopy(this.lang);
    if (run.status === 'waiting') return yuyuRoutineText(this.lang).waitingRun;
    if (run.status === 'failed' || run.status === 'timed_out') {
      const why = run.error?.message ?? (run.status === 'timed_out' ? c.runTimedOutReason : '');
      return why.length > 0 ? `${c.runStatusFailed} · ${why}` : c.runStatusFailed;
    }
    if (run.status === 'queued') return c.runStatusQueued;
    if (run.status === 'starting') return c.runStatusStarting;
    if (run.status === 'running') {
      const dur = routineRunDurationText(run, this.lang);
      return dur.length > 0 ? `${c.runStatusRunning} · ${dur}` : c.runStatusRunning;
    }
    if (run.status === 'skipped' && run.reason === 'plan_limit' && run.pausePercent !== undefined) {
      return routinePausedRunText(run.count, run.pausePercent, this.lang);
    }
    if (run.status === 'skipped') return routineSkippedRunSummary(run, this.lang);
    if (run.status === 'cancelled') return c.runStatusCancelled;
    if (run.status === 'interrupted') return c.runStatusInterrupted;
    if (run.output !== undefined && run.output.trim().length > 0) {
      const firstLine = run.output.split(/\r?\n/)[0].trim();
      if (firstLine.length > 0) return firstLine;
    }
    return c.runFinishedNoAnswer;
  }

  private runTriggerTag(run: RoutineRun): string {
    const c = routineCopy(this.lang);
    if (run.trigger === 'catch-up') return c.runTriggerCatchUp;
    if (run.trigger === 'manual') return c.runTriggerManual;
    return '';
  }

  private runTitleTime(run: RoutineRun): string {
    const when = run.trigger === 'catch-up' ? (run.startedAt ?? run.scheduledFor) : (run.scheduledFor ?? run.startedAt);
    if (when !== undefined && when > 0) {
      return formatRoutineDateTime(when, this.lang);
    }
    return routineRunStatusLabel(run.status, this.lang);
  }

  private scheduleInvalidComparedToSaved(rt: Routine): boolean {
    if (scheduleProblem(this.draftSchedule, Date.now()) === undefined) return false;
    return JSON.stringify(this.draftSchedule) !== JSON.stringify(rt.trigger.schedule);
  }

  private async goBack(): Promise<void> {
    if (!this.routine()) {
      this.onBack();
      return;
    }
    if (this.promptError) {
      this.store.showToast(this.promptError, '', undefined, 'alert');
      return;
    }
    if (this.promptEdited && !await this.flushPromptIfNeeded()) return;
    if (this.unsubEvents !== null && !this.promptEdited) this.onBack();
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        // Navigation header with Liquid Glass buttons
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => { void this.goBack(); } });
          }
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
            policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
            colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
            inactiveColor: this.palette.subtle,
          })
          .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.line })
          .clip(true)
          .onClick((): void => { void this.goBack(); });

          Text(this.routine()?.name ?? routineCopy(this.lang).routinesTitle)
            .fontSize(17)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          if (this.routine() !== undefined) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink });
            }
            .width(36)
            .height(36)
            .borderRadius(18)
            .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
              policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
              colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
              inactiveColor: this.palette.subtle,
            })
            .border({ width: 0.5, color: this.isDark ? '#28FFFFFF' : this.palette.line })
            .clip(true)
            .bindMenu(this.OverflowMenu());
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: this.topInset + 8, bottom: 10 })
        .backgroundColor(this.palette.app)
        .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle })
        .alignItems(VerticalAlign.Center);

        if (this.routine() === undefined) {
          Column({ space: 10 }) {
            YuyuIcon({ icon: 'routines', iconSize: 28, tint: this.palette.faint });
            Text(routineCopy(this.lang).rcSettledDeleted)
              .fontSize(14)
              .fontColor(this.palette.ink3);
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center);
        } else {
          this.DetailBody({ rt: this.routine()! });
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);

      // Schedule edit modal overlay (auto-saves valid changes in place)
      if (this.showScheduleModal && this.routine() !== undefined) {
        this.ScheduleModal(this.routine()!);
      }

      // Rename modal
      if (this.renaming) {
        this.RenameModal();
      }

      // Delete confirmation modal
      if (this.confirmDelete && this.routine() !== undefined) {
        this.DeleteConfirmModal(this.routine()!);
      }
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private OverflowMenu() {
    Menu() {
      if (this.hostOnline()) {
        MenuItem({ content: routineCopy(this.lang).reload })
          .onClick((): void => { void this.reloadAll(); });
      }
      if (this.routine() !== undefined && this.hostOnline()) {
        MenuItem({ content: routineCopy(this.lang).renameEllipsis })
          .onClick((): void => {
            const currentName = this.routine()?.name ?? '';
            this.renameInput = currentName;
            this.renameBase = currentName;
            this.renaming = true;
          });
      }
      if (this.routine() !== undefined) {
        MenuItem({ content: routineCopy(this.lang).duplicate })
          .onClick((): void => {
            const rt = this.routine();
            if (rt !== undefined) this.onDuplicate(rt);
          });
      }
      if (this.hostOnline()) {
        MenuItem({ content: routineCopy(this.lang).deleteEllipsis })
          .contentFontColor(this.palette.danger)
          .onClick((): void => {
            this.confirmDelete = true;
          });
      }
    }
  }

  @Builder
  private DetailBody($$: RoutineDetailArgs) {
    Refresh({ refreshing: $$this.refreshing }) {
      Scroll() {
        Column({ space: 16 }) {
          if (!this.hostOnline()) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'wifi-off', iconSize: 15, tint: this.palette.warning });
              Text(routineCopy(this.lang).offlineNote)
                .fontSize(12.5)
                .fontColor(this.palette.warning)
                .layoutWeight(1);
            }
            .width('100%')
            .padding(11)
            .borderRadius(12)
            .backgroundColor(this.palette.warningTint);
          }

          if (this.errorText.length > 0) {
            Text(this.errorText)
              .fontSize(12.5)
              .fontColor(this.palette.danger)
              .padding(10)
              .width('100%')
              .borderRadius(10)
              .backgroundColor(this.palette.dangerTint);
          }

          // Head card: Agent mark bubble + Name + status + Switch + Run now (matching iOS RoutinePage.swift)
          Column({ space: 12 }) {
            Row({ space: 12 }) {
              Stack({ alignContent: Alignment.Center }) {
                if (agentMarkMedia($$.rt.agentId, this.isDark) !== undefined) {
                  Image(agentMarkMedia($$.rt.agentId, this.isDark) as Resource)
                    .width(21)
                    .height(21)
                    .objectFit(ImageFit.Contain);
                } else {
                  YuyuIcon({ icon: 'routines', iconSize: 18, tint: this.palette.ink2 });
                }
              }
              .width(40)
              .height(40)
              .borderRadius(20)
              .backgroundColor(this.palette.subtle);

              Column({ space: 2 }) {
                Text($$.rt.name.length > 0 ? $$.rt.name : $$.rt.id)
                  .fontSize(16.5)
                  .fontWeight(600)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(routineRowStatusLabel($$.rt, this.lang))
                  .fontSize(13)
                  .fontColor(routineRowStatus($$.rt).kind === 'waiting'
                    ? this.palette.fox
                    : (routineRowStatus($$.rt).kind === 'paused' ? this.palette.warning : this.palette.ink3))
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              Toggle({ type: ToggleType.Switch, isOn: $$.rt.enabled })
                .selectedColor(this.palette.switchOn)
                .enabled(this.hostOnline())
                .onChange((isOn: boolean): void => {
                  if (isOn !== $$.rt.enabled) {
                    void this.patchRoutine({ enabled: isOn });
                  }
                });
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            Row({ space: 8 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.runningNow) {
                    TurnDots({ phase: 'chase', color: this.runNowInk($$.rt), dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  } else {
                    YuyuIcon({ icon: 'play', iconSize: 14, tint: this.runNowInk($$.rt) });
                  }
                  Text(this.runningNow ? routineCopy(this.lang).starting : routineCopy(this.lang).runNow)
                    .fontSize(13.5)
                    .fontWeight(600)
                    .fontColor(this.runNowInk($$.rt));
                }
              }
              .height(38)
              .layoutWeight(1)
              .borderRadius(11)
              .backgroundColor((this.hostOnline() && !($$.rt.activeRun !== undefined && isRoutineRunActive($$.rt.activeRun.status)))
                ? this.palette.control
                : this.palette.disabled)
              .enabled(this.hostOnline() && !this.runningNow && !($$.rt.activeRun !== undefined && isRoutineRunActive($$.rt.activeRun.status)))
              .onClick((): void => { void this.handleRunNow(); });

              if ($$.rt.activeRun !== undefined && isRoutineRunActive($$.rt.activeRun.status)) {
                if ($$.rt.activeRun.sessionId !== undefined && $$.rt.activeRun.sessionId.length > 0) {
                  Button({ type: ButtonType.Normal }) {
                    Text(routineCopy(this.lang).openRun)
                      .fontSize(13.5)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.fox);
                  }
                  .constraintSize({ minHeight: 38 })
                  .padding({ left: 14, right: 14, top: 8, bottom: 8 })
                  .responseRegion(minTouchRegion(38))
                  .borderRadius(11)
                  .backgroundColor(this.palette.attTint)
                  .onClick((): void => {
                    const sid = $$.rt.activeRun!.sessionId!;
                    this.onOpenSession(sid.includes('/') ? sid : `${this.hostId}/${sid}`);
                  });
                }

                Button({ type: ButtonType.Normal }) {
                  YuyuIcon({ icon: 'stop', iconSize: 14, tint: this.palette.danger });
                }
                .width(38)
                .height(38)
                .borderRadius(11)
                .backgroundColor(this.palette.dangerTint)
                .responseRegion({ x: -5, y: -5, width: 48, height: 48 })
                .accessibilityText(routineCopy(this.lang).stopRun)
                .enabled(this.hostOnline() && this.cancellingRunId.length === 0)
                .onClick((): void => {
                  if ($$.rt.activeRun !== undefined) {
                    void this.handleCancelRun($$.rt.activeRun.id);
                  }
                });
              }
            }
            .width('100%');
          }
          .width('100%')
          .padding(14)
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.lineSubtle });

          if (IOS_PARITY_UI && this.pageVisible && !this.store.requestSheetOpen &&
            $$.rt.activeRun?.status === 'waiting' && $$.rt.activeRun.sessionId) {
            YuyuRoutineRequests({
              store: this.store, hostId: this.hostId, routineId: this.routineId, palette: this.palette,
              routeDrafts: this.questionDrafts,
              lang: this.lang, isDark: this.isDark, onOpenSession: this.onOpenSession,
              onOpenArtifactLink: this.onOpenArtifactLink,
            });
          }

          // Prompt section (auto-saves on blur, no bottom bar or explicit Save button)
          // Auto-save on blur. Keep recovery actions beside an unsaved prompt.
          Column({ space: 6 }) {
            Text(routineCopy(this.lang).sectionPrompt)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            TextArea({ text: this.editingPrompt, placeholder: routineCopy(this.lang).fieldPromptPlaceholder })
              .fontSize(14.5)
              .lineHeight(21)
              .fontColor(this.palette.prose)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.card)
              .borderRadius(14)
              .border({ width: 0.75, color: this.palette.lineSubtle })
              .enabled(this.hostOnline())
              .constraintSize({ minHeight: 96 })
              .padding({ left: 14, right: 14, top: 12, bottom: 12 })
              .onBlur((): void => {
                if (!this.promptError) void this.flushPromptIfNeeded();
              })
              .onChange((val: string): void => {
                this.editingPrompt = val;
                this.promptEdited = this.promptSave !== undefined || val !== this.promptBase?.prompt;
                if (this.promptError || !this.promptEdited) {
                  this.promptError = '';
                  this.syncPrompt();
                }
              });

            if (this.promptError.length > 0) {
              Text(this.promptError)
                .fontSize(12.5)
                .fontColor(this.palette.danger);
              Row({ space: 16 }) {
                if (this.hostOnline() && this.promptBase?.prompt === this.routine()?.prompt) {
                  Button(routineCopy(this.lang).save)
                    .backgroundColor(this.palette.control)
                    .onClick((): void => { void this.flushPromptIfNeeded(); });
                }
                Button(yuyuRoutineText(this.lang).discardPrompt)
                  .backgroundColor(this.palette.dangerTint)
                  .fontColor(this.palette.danger)
                  .onClick((): void => {
                    this.promptError = '';
                    this.promptEdited = false;
                    this.syncPrompt();
                  });
              }
            }

            Text(routineCopy(this.lang).promptFootnote)
              .fontSize(11.5)
              .fontColor(this.palette.ink3)
              .padding({ left: 4, right: 4 });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          // Schedule row (tap opens auto-saving ScheduleModal)
          Column({ space: 8 }) {
            Text(routineCopy(this.lang).sectionSchedule)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            Row({ space: 10 }) {
              YuyuIcon({ icon: 'calendar', iconSize: 16, tint: this.palette.iconInk });
              Text(formatRoutineSchedule($$.rt.trigger.schedule, this.lang))
                .fontSize(14.5)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .layoutWeight(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 13, bottom: 13 })
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.75, color: this.palette.lineSubtle })
            .onClick((): void => {
              if (!this.hostOnline()) return;
              this.draftSchedule = $$.rt.trigger.schedule;
              this.showScheduleModal = true;
            });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          // Where it runs
          Column({ space: 8 }) {
            Text(routineCopy(this.lang).sectionWhere)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            RoutineWhereRows({
              store: this.store,
              hostId: $$.rt.hostId,
              allowHostChange: false,
              projectPath: $$.rt.projectPath ?? null,
              agentId: $$.rt.agentId,
              options: $$.rt.options,
              disabled: !this.hostOnline(),
              palette: this.palette,
              lang: this.lang,
              onChange: (sel: RoutineWhereSelection): void => {
                void this.patchRoutine({
                  projectPathSet: true,
                  projectPath: sel.projectPath,
                  agentId: sel.agentId,
                  options: sel.options,
                });
              },
            });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          // Permissions
          Column({ space: 8 }) {
            Text(routineCopy(this.lang).sectionPermissions)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            // A refresh can notify the page before ArkUI replaces the visible button.
            ForEach([this.grantRevision], (revision: number) => {
              RoutineScopeRows({
                scope: $$.rt.scope,
                disabled: !this.hostOnline() || this.savingScope,
                showFullAccess: this.showFullAccess($$.rt),
                fullAccess: this.showFullAccess($$.rt) && hasRoutineFullAccess($$.rt),
                permissionMode: standaloneRoutinePermissionMode($$.rt) ?? '',
                onRequestFullAccess: (): void => { void this.requestFullAccess(revision); },
                palette: this.palette,
                lang: this.lang,
                onChange: (nextScope: PermissionScope, revoke?: boolean, clearPreset?: boolean): void => {
                  this.changeScope(revision, nextScope, revoke, clearPreset);
                },
              });
            }, (revision: number): string => revision.toString());
            if (this.showFullAccess($$.rt)) {
              Text(yuyuRoutineText(this.lang).fullAccessLimits)
                .fontSize(12)
                .fontColor(this.palette.ink3)
                .padding({ left: 4, right: 4 });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          // Time limit
          Column({ space: 8 }) {
            Text(routineCopy(this.lang).sectionLimits)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            RoutineTimeLimitRow({
              minutes: $$.rt.timeLimitMinutes,
              disabled: !this.hostOnline(),
              palette: this.palette,
              lang: this.lang,
              onChange: (mins: number): void => {
                void this.patchRoutine({ timeLimitMinutes: mins });
              },
            });
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);

          // Runs history (Next scheduled row + runs + Load earlier runs)
          Column({ space: 8 }) {
            Row() {
              Text(routineCopy(this.lang).sectionRuns)
                .fontSize(12.5)
                .fontWeight(600)
                .fontColor(this.palette.ink3);
              Column().layoutWeight(1);
              if (this.loadingRuns) {
                TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
              }
            }
            .width('100%')
            .padding({ left: 4, right: 4 });

            Column({ space: 0 }) {
              if ($$.rt.enabled && $$.rt.nextRunAt !== undefined && $$.rt.nextRunAt > 0) {
                Row({ space: 10 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    YuyuIcon({ icon: 'clock', iconSize: 17, tint: this.palette.ink2 });
                  }.width(22).height(22);

                  Column({ space: 2 }) {
                    Text(formatRoutineDateTime($$.rt.nextRunAt, this.lang))
                      .fontSize(14).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
                    Text(routineCopy(this.lang).runNextScheduled)
                      .fontSize(12.5).fontColor(this.palette.ink3);
                  }.alignItems(HorizontalAlign.Start).layoutWeight(1);

                  YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint });
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 11, bottom: 11 })
                .alignItems(VerticalAlign.Center)
                .onClick((): void => {
                  if (!this.hostOnline()) return;
                  this.draftSchedule = $$.rt.trigger.schedule;
                  this.showScheduleModal = true;
                });

                if (this.runs.length > 0 || !this.loadingRuns) {
                  Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                }
              }

              if (this.runs.length === 0 && !this.loadingRuns) {
                Text(routineCopy(this.lang).runsEmptyHint)
                  .fontSize(13.5)
                  .fontColor(this.palette.ink3)
                  .padding(14)
                  .width('100%');
              } else {
                ForEach(
                  this.runs,
                  (run: RoutineRun, idx: number) => {
                    Column() {
                      if (idx > 0) {
                        Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                      }
                      Row({ space: 10 }) {
                        Stack({ alignContent: Alignment.Center }) {
                          if (this.isRunSpinnerActive(run.status)) {
                            TurnDots({
                              phase: run.status === 'running' ? 'chase' : 'think',
                              color: this.palette.fox,
                              dotGridSize: 15,
                              reduceMotion: this.store.reduceMotion,
                            });
                          } else {
                            YuyuIcon({
                              icon: this.runStatusIcon(run.status),
                              iconSize: 17,
                              tint: this.runStatusColor(run.status),
                            });
                          }
                        }
                        .width(22)
                        .height(22)
                        .margin({ top: 1 });

                        Column({ space: 2 }) {
                          Row({ space: 6 }) {
                            Text(this.runTitleTime(run))
                              .fontSize(14)
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.ink)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis });
                            if (this.runTriggerTag(run).length > 0) {
                              Text(this.runTriggerTag(run))
                                .fontSize(11)
                                .fontColor(this.palette.ink3)
                                .padding({ left: 6, right: 6, top: 1, bottom: 1 })
                                .borderRadius(6)
                                .backgroundColor(this.palette.subtle);
                            }
                          }
                          .alignItems(VerticalAlign.Center);

                          Text(this.runSummaryLine(run))
                            .fontSize(12.5)
                            .fontColor(run.status === 'failed' || run.status === 'timed_out'
                              ? this.palette.danger
                              : (run.status === 'waiting' ? this.palette.fox : this.palette.ink3))
                            .maxLines(2)
                            .textOverflow({ overflow: TextOverflow.Ellipsis });
                        }
                        .alignItems(HorizontalAlign.Start)
                        .layoutWeight(1);

                        if (!isRoutineRunActive(run.status) && routineRunDurationText(run, this.lang).length > 0) {
                          Text(routineRunDurationText(run, this.lang))
                            .fontSize(12)
                            .fontColor(this.palette.ink3);
                        }

                        if (isRoutineRunActive(run.status) && this.hostOnline()) {
                          Text(routineCopy(this.lang).stopRun)
                            .fontSize(12)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.danger)
                            .padding({ left: 8, right: 8, top: 5, bottom: 5 })
                            .borderRadius(8)
                            .backgroundColor(this.palette.dangerTint)
                            .onClick((): void => { void this.handleCancelRun(run.id); });
                        }

                        if (run.sessionId !== undefined && run.sessionId.length > 0) {
                          YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint });
                        }
                      }
                      .width('100%')
                      .padding({ left: 14, right: 14, top: 11, bottom: 11 })
                      .alignItems(VerticalAlign.Top)
                      .onClick((): void => {
                        if (run.sessionId !== undefined && run.sessionId.length > 0) {
                          const fullId = run.sessionId.includes('/') ? run.sessionId : `${this.hostId}/${run.sessionId}`;
                          this.onOpenSession(fullId);
                        }
                      });
                    }
                    .width('100%');
                  },
                  (run: RoutineRun): string => `${run.id}:${run.status}:${run.endedAt ?? 0}:${run.count}:${run.output ?? ''}`,
                );

                if (this.olderCursor !== undefined) {
                  Divider().color(this.palette.lineSubtle);
                  Row({ space: 8 }) {
                    if (this.loadingEarlierRuns) {
                      TurnDots({ phase: 'read', color: this.palette.control, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                    }
                    Text(this.loadingEarlierRuns
                      ? routineCopy(this.lang).runsLoadingOlder
                      : routineCopy(this.lang).runsLoadOlder)
                      .fontSize(13.5)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.hostOnline() && !this.loadingEarlierRuns ? this.palette.control : this.palette.disabled);
                  }
                  .width('100%')
                  .justifyContent(FlexAlign.Center)
                  .padding({ top: 12, bottom: 12 })
                  .enabled(this.hostOnline() && !this.loadingEarlierRuns)
                  .onClick((): void => { void this.loadRuns(false); });
                }
              }
            }
            .width('100%')
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.75, color: this.palette.lineSubtle })
            .clip(true);
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 14, bottom: this.bottomInset + 32 })
        .alignItems(HorizontalAlign.Start);
      }
      .align(Alignment.Top)
      .width('100%')
      .height('100%')
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);
    }
    .onRefreshing((): void => { void this.reloadAll(); })
    .width('100%')
    .layoutWeight(1);
  }

  @Builder
  private ScheduleModal(rt: Routine) {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.showScheduleModal = false; } });

      Column({ space: 14 }) {
        Row() {
          Text(routineCopy(this.lang).schedEditTitle)
            .fontSize(16.5)
            .fontWeight(600)
            .fontColor(this.palette.ink);
          Column().layoutWeight(1);
          Text(routineCopy(this.lang).done)
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.palette.control)
            .onClick((): void => { this.showScheduleModal = false; });
        }
        .width('100%');

        Scroll() {
          Column({ space: 10 }) {
            ScheduleEditor({
              schedule: this.draftSchedule,
              palette: this.palette,
              lang: this.lang,
              disabled: !this.hostOnline(),
              onChange: (next: RoutineSchedule): void => this.handleScheduleEdit(next),
            });

            if (this.scheduleInvalidComparedToSaved(rt)) {
              Text(`${routineCopy(this.lang).schedNotSavedPrefix} ${formatRoutineSchedule(rt.trigger.schedule, this.lang)}`)
                .fontSize(12)
                .fontColor(this.palette.danger)
                .padding({ left: 4, right: 4 })
                .width('100%');
            }
          }.width('100%');
        }
        .constraintSize({ maxHeight: 460 })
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
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.renaming = false; } });

      Column({ space: 14 }) {
        Text(routineCopy(this.lang).renameRoutineTitle)
          .fontSize(16.5)
          .fontWeight(600)
          .fontColor(this.palette.ink);
        TextInput({ text: this.renameInput, placeholder: routineCopy(this.lang).fieldNamePlaceholder })
          .fontSize(15)
          .fontColor(this.palette.ink)
          .placeholderColor(this.palette.faint)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .padding({ left: 12, right: 12, top: 10, bottom: 10 })
          .onChange((val: string): void => { this.renameInput = val; });
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text(routineCopy(this.lang).cancel)
              .fontSize(14)
              .fontColor(this.palette.ink);
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.renaming = false; });

          Button({ type: ButtonType.Normal }) {
            Text(routineCopy(this.lang).rename)
              .fontSize(14)
              .fontWeight(600)
              .fontColor(this.hostOnline() && this.renameInput.trim().length > 0 ? this.palette.onFill : '#FFFFFF');
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.hostOnline() && this.renameInput.trim().length > 0 ? this.palette.control : this.palette.disabled)
          .enabled(this.hostOnline() && this.renameInput.trim().length > 0)
          .onClick((): void => { void this.submitRename(); });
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
  private DeleteConfirmModal(rt: Routine) {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.confirmDelete = false; } });

      Column({ space: 12 }) {
        Text(routineDeleteTitle(rt.name, this.lang))
          .fontSize(16.5)
          .fontWeight(600)
          .fontColor(this.palette.ink);
        Text(routineDeleteSessionsNote(rt.sessions, this.lang))
          .fontSize(13.5)
          .lineHeight(19)
          .fontColor(this.palette.ink2);
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text(routineCopy(this.lang).cancel)
              .fontSize(14)
              .fontColor(this.palette.ink);
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.confirmDelete = false; });

          Button({ type: ButtonType.Normal }) {
            Text(this.deleting ? routineCopy(this.lang).deleting : routineCopy(this.lang).delete)
              .fontSize(14)
              .fontWeight(600)
              .fontColor('#FFFFFF');
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.danger)
          .enabled(!this.deleting)
          .onClick((): void => { void this.handleDelete(); });
        }
        .width('100%')
        .margin({ top: 4 });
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
