// Workflow detail screen with approved snapshot unified diff, pending version comparison,
// and tap-to-toggle relative/exact approval & change timestamps.
// Ported 1:1 from Kettu for iOS WorkflowPage.swift & WorkflowParts.swift.

import {
  AnswerPause,
  computeWorkflowVersionDiff,
  currentWorkflowApprovalHash,
  diffPlanLines,
  displayWorkflowUsedTool,
  evaluateWorkflowVersionReview,
  phoneStepPick,
  planDiffStats,
  verifyBeforeApprovePendingWorkflow,
  wordedText,
  workflowAwaitsApproval,
  workflowEntryShownDescription,
  workflowEntryShownName,
  workflowStepDisplayName,
  workflowStepDisplayTools,
  workflowUsedToolKey,
  workflowUsedTools,
} from '@yuyu/kit';
import type {
  PendingWorkflowRead,
  PlanDiffLine,
  PlanDiffStats,
  StepPick,
  WorkflowAddedStep,
  WorkflowEntry,
  WorkflowFile,
  WorkflowModifiedStep,
  WorkflowProblem,
  WorkflowRemovedStep,
  WorkflowStep,
  WorkflowUsedTool,
  WorkflowVersionDecision,
  WorkflowVersionDiff,
} from '@yuyu/kit';
import { HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { accountSession } from '../state/AccountState';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import { HostCallError, ownAnswers } from '../state/HostSessions';
import type { ThemePalette } from '../theme/Palette';
import { scaledFont } from '../theme/Typography';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage } from '../theme/Strings';
import {
  formatExactTimestamp,
  formatRelativeTimestamp,
  workflowApprovalLabel,
  workflowCopy,
  workflowSourceLabel,
} from '../theme/WorkflowStrings';
import {
  brokenWorkflowChangedText,
  brokenWorkflowFileGone,
  brokenWorkflowOnComputerText,
  hasBrokenWorkflowIdentity,
  hostRemovesBrokenWorkflowFileSafely,
  brokenWorkflowRemoveConfirmText,
  brokenWorkflowRemoveUnconfirmedText,
  brokenWorkflowTargetFromEntry,
  canRemoveBrokenWorkflowEntry,
  isBrokenWorkflowEntry,
  removeBrokenWorkflowFile,
  unreadableWorkflowText,
  workflowLimitsText,
  workflowPendingBannerBody,
  workflowPendingBannerTitle,
  workflowStepChangeSummary,
  workflowStepReviewText,
  workflowVersionAddedTools,
  workflowVersionApprovedToast,
  workflowVersionCopy,
  workflowVersionEditNoteText,
  workflowVersionInUseLabel,
  workflowVersionNewLabel,
  workflowVersionStepCountsText,
  workflowVersionStepReviewLines,
  withWorkflowEnabled,
} from '../yuyu/YuyuWorkflowText';
import type { BrokenWorkflowRemovalResult, BrokenWorkflowTarget } from '../yuyu/YuyuWorkflowText';
import { ANSWER_WAIT_OPACITY } from '../components/AnswerSwitch';
import { YuyuIcon } from '../components/YuyuIcon';
import { StepPickSheet } from '../components/StepPickSheet';
import { TurnDots } from '../components/TurnDots';
import { marketplaceStrings } from '../theme/MarketplaceStrings';
import { BackArrow } from '../components/BackStep';
import { Scrim } from '../components/Scrim';

type YamlViewMode = 'changes' | 'full';
type WorkflowModalMode = 'current' | 'version';

@Component
export struct WorkflowDetailPage {
  @ObjectLink @Watch('onStoreChanged') store: AppStore;
  @Prop hostId: string = '';
  @Prop workflowId: string = '';
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onBack: () => void = () => {};
  onStartTask?: (hostId: string, workflowId: string) => void;

  @State wfFile: WorkflowFile | undefined = undefined;
  @State loadingFile: boolean = true;
  @State showExactTimes: boolean = false;
  @State showFileModal: boolean = false;
  @State modalMode: WorkflowModalMode = 'current';
  @State expectedPendingHash: string = '';
  @State versionNotice: string = '';
  @State yamlTab: YamlViewMode = 'full';
  @State pickingStep: WorkflowStep | undefined = undefined;
  @State approving: boolean = false;
  @State refreshingSource: boolean = false;
  @State barHeight: number = 0;
  @State confirmRemove: boolean = false;
  @State removing: boolean = false;
  @State removeUnsupported: boolean = false;
  @State togglingEnabled: boolean = false;
  @State errorText: string = '';
  @State answersWait: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
  });
  private closed: boolean = false;
  private loadSeq: number = 0;
  private loadInFlight: boolean = false;
  private removeGuard?: () => boolean;
  private brokenOwner?: () => boolean;
  private pendingRemoval?: () => void;
  private pendingBrokenTarget?: BrokenWorkflowTarget;

  aboutToAppear(): void {
    this.pause.setActive(this.hostForeground);
    void this.loadFile();
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.pause.dispose();
    this.pendingRemoval = undefined;
    this.cancelRemove();
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
    this.reconcileBrokenFile();
  }

  onStoreChanged(): void {
    this.checkRemoveTarget();
    this.reconcileBrokenFile();
    this.syncEnabled();
    if (this.showFileModal && this.modalMode === 'version' && !this.loadingFile && !this.approving) {
      const livePending = this.store.workflowFor(this.hostId, this.workflowId)?.pending;
      if (livePending !== undefined && this.expectedPendingHash.length > 0 && livePending.hash !== this.expectedPendingHash) {
        this.versionNotice = workflowVersionCopy(this.lang).conflictNotice;
        this.pause.reveal();
        void this.loadFile(true);
      }
    }
  }

  private syncEnabled(): void {
    const file = this.wfFile;
    if (file === undefined || this.loadingFile || this.togglingEnabled ||
      !this.store.workflowsLoadedByHost[this.hostId]) return;
    const live = this.store.workflowFor(this.hostId, this.workflowId);
    if (live === undefined || live.file !== file.entry.file || live.hash !== file.entry.hash ||
      (live.enabled !== false) === (file.entry.enabled !== false)) return;
    this.wfFile = withWorkflowEnabled(file, live.enabled !== false);
  }

  private entry(): WorkflowEntry | undefined {
    if (this.wfFile !== undefined) return this.wfFile.entry;
    return this.store.workflowFor(this.hostId, this.workflowId);
  }

  private liveEntry(): WorkflowEntry | undefined {
    return this.store.workflowFor(this.hostId, this.workflowId) ?? this.wfFile?.entry;
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private canReviewVersion(file: WorkflowFile | undefined, errorText: string): boolean {
    if (file === undefined || errorText.length > 0) return false;
    const decision = evaluateWorkflowVersionReview(
      this.expectedPendingHash,
      file,
      true,
      false,
      false,
      '',
    );
    return decision.canApprove;
  }

  private async loadFile(preserveNotice: boolean = false): Promise<void> {
    const seq = ++this.loadSeq;
    this.loadInFlight = true;
    this.loadingFile = true;
    this.errorText = '';
    if (!preserveNotice) {
      this.versionNotice = '';
    }
    try {
      const file = await this.store.readWorkflowFile(this.hostId, this.workflowId);
      if (this.closed || seq !== this.loadSeq) return;
      if (file !== undefined) {
        this.wfFile = file;
        this.brokenOwner = isBrokenWorkflowEntry(file.entry) ? this.fileOwner(file.entry) : undefined;
        if (this.showFileModal && this.modalMode === 'version') {
          const nextHash = file.pending?.hash ?? '';
          const hashChanged = nextHash.length > 0 &&
            this.expectedPendingHash.length > 0 &&
            nextHash !== this.expectedPendingHash;
          if (hashChanged) {
            this.expectedPendingHash = nextHash;
            this.versionNotice = workflowVersionCopy(this.lang).conflictNotice;
          } else if (nextHash.length > 0 && this.expectedPendingHash.length === 0) {
            this.expectedPendingHash = nextHash;
          } else if (nextHash.length === 0) {
            this.expectedPendingHash = '';
          }
          if (hashChanged || this.canReviewVersion(file, '')) {
            this.pause.reveal();
          }
        } else {
          // Changed workflows open directly on the unified diff against the approved snapshot.
          this.yamlTab = this.hasApprovedDiff() ? 'changes' : 'full';
        }
      }
    } catch (e) {
      if (!this.closed && seq === this.loadSeq) {
        this.errorText = friendlyErrorWords(e, this.lang);
      }
    } finally {
      if (!this.closed && seq === this.loadSeq) {
        this.loadInFlight = false;
        this.loadingFile = false;
      }
    }
  }

  private hasApprovedDiff(): boolean {
    const e = this.entry();
    return e !== undefined &&
      e.approval === 'changed' &&
      this.wfFile?.approved?.text !== undefined &&
      this.wfFile?.text !== undefined;
  }

  private diffLines(): PlanDiffLine[] {
    const prev = this.wfFile?.approved?.text;
    const curr = this.wfFile?.text;
    if (prev === undefined || curr === undefined) return [];
    return diffPlanLines(prev, curr);
  }

  private diffStats(): PlanDiffStats {
    return planDiffStats(this.diffLines());
  }

  private versionDecision(): WorkflowVersionDecision {
    return evaluateWorkflowVersionReview(
      this.expectedPendingHash,
      this.wfFile,
      this.hostOnline(),
      this.approving || this.loadingFile,
      this.answersWait,
      this.errorText,
    );
  }

  private versionMatchedPending(): PendingWorkflowRead | undefined {
    return this.versionDecision().matchedPending;
  }

  private versionDiff(): WorkflowVersionDiff | undefined {
    const pending = this.versionMatchedPending();
    if (pending === undefined || pending.workflow === undefined) return undefined;
    return computeWorkflowVersionDiff(
      this.wfFile?.entry.workflow,
      pending.workflow,
      this.wfFile?.entry.pins ?? {},
    );
  }

  private versionDiffPairKey(): string {
    const currentHash = this.wfFile?.entry.hash ?? '';
    const pendingHash = this.versionMatchedPending()?.hash ?? '';
    return `${currentHash}:${pendingHash}`;
  }

  private versionDiffLines(): PlanDiffLine[] {
    const pending = this.versionMatchedPending();
    const currentText = this.wfFile?.text;
    if (pending === undefined || currentText === undefined) return [];
    return diffPlanLines(currentText, pending.text);
  }

  private versionDiffStats(): PlanDiffStats {
    return planDiffStats(this.versionDiffLines());
  }

  private versionAddedTools(): string[] {
    const diff = this.versionDiff();
    if (diff === undefined) return [];
    return workflowVersionAddedTools(diff, this.lang);
  }

  private versionConfirmationNames(): string[] {
    const pending = this.versionMatchedPending();
    const diff = this.versionDiff();
    if (pending?.workflow === undefined || diff === undefined) return [];
    const out: string[] = [];
    for (let i = 0; i < diff.confirmationStepIds.length; i++) {
      out.push(workflowStepDisplayName(pending.workflow, diff.confirmationStepIds[i], this.lang));
    }
    return out;
  }

  private versionEditNote(): string {
    const pending = this.versionMatchedPending();
    if (pending === undefined) return '';
    // HarmonyOS omits Keep mine / Undo until AppStore exposes keepMine and undoApprove,
    // so never claim the replacement can be undone here.
    return workflowVersionEditNoteText(pending, this.lang, false);
  }

  private versionModalTitle(): string {
    const pending = this.versionMatchedPending() ?? this.entry()?.pending;
    if (pending !== undefined) {
      return workflowPendingBannerTitle(pending, this.lang);
    }
    return this.wfFile?.entry.file ?? this.workflowId;
  }

  private versionModalSubtitle(): string {
    const e = this.entry();
    const pending = this.versionMatchedPending() ?? e?.pending;
    if (e === undefined || pending === undefined) return '';
    const decision = this.versionDecision();
    const left = workflowVersionInUseLabel(e, decision.choosesVersion, this.lang);
    const right = workflowVersionNewLabel(pending, this.lang);
    return `${left} → ${right}`;
  }

  private versionHasStructuredItems(): boolean {
    const diff = this.versionDiff();
    if (diff === undefined) return false;
    return diff.stepsAdded.length > 0 ||
      diff.stepsRemoved.length > 0 ||
      diff.stepsModified.length > 0 ||
      diff.metaChanged.length > 0 ||
      diff.toolsAddedMcp.length > 0 ||
      diff.toolsAddedSkills.length > 0 ||
      diff.promptChanged ||
      diff.reviewGateRemoved ||
      diff.remoteHostChanged;
  }

  private openCurrentModal(tab: YamlViewMode): void {
    this.modalMode = 'current';
    this.expectedPendingHash = '';
    this.versionNotice = '';
    this.yamlTab = tab;
    this.showFileModal = true;
  }

  private openVersionCompare(): void {
    const pending = this.entry()?.pending;
    if (pending === undefined) return;
    this.modalMode = 'version';
    this.expectedPendingHash = pending.hash;
    this.versionNotice = '';
    this.yamlTab = 'changes';
    this.showFileModal = true;
    this.pause.reveal();
    if (
      this.wfFile === undefined ||
      this.wfFile.pending === undefined ||
      this.wfFile.pending.hash !== pending.hash ||
      this.wfFile.entry.pending?.hash !== pending.hash ||
      !this.canReviewVersion(this.wfFile, this.errorText)
    ) {
      if (this.hostOnline() && !this.loadInFlight) {
        void this.loadFile(true);
      }
    }
  }

  private closeFileModal(): void {
    this.showFileModal = false;
    this.modalMode = 'current';
    this.expectedPendingHash = '';
    this.versionNotice = '';
    this.pause.leave();
  }

  private problemText(problem: WorkflowProblem): string {
    const text = wordedText(problem.hostMessage, problem.message, this.lang);
    return problem.at.length > 0 ? `${problem.at}: ${text}` : text;
  }

  private formatStamp(ms: number): string {
    return this.showExactTimes
      ? formatExactTimestamp(ms, this.lang)
      : formatRelativeTimestamp(ms, this.lang);
  }

  private needsComputer(e: WorkflowEntry): boolean {
    return e.source !== 'official' && e.source !== 'unknown' && e.origin?.kind !== 'unknown' &&
      !brokenWorkflowFileGone(e.problems) &&
      (!hasBrokenWorkflowIdentity(e.file, e.hash) ||
        !hostRemovesBrokenWorkflowFileSafely(this.store.hostById(this.hostId)?.version));
  }

  private canRemove(): boolean {
    const e = this.entry();
    if (this.closed || e === undefined || !this.hostOnline() || e.hostId !== this.hostId || e.id !== this.workflowId ||
      e.source === 'unknown' || e.origin?.kind === 'unknown') return false;
    if (isBrokenWorkflowEntry(e)) {
      return !this.removeUnsupported &&
        canRemoveBrokenWorkflowEntry(e, this.store.hostById(this.hostId)?.version) &&
        this.store.workflowFor(this.hostId, e.id)?.workflow === undefined;
    }
    return e.source !== 'official';
  }

  private cancelRemove(): void {
    this.removeGuard = undefined;
    this.pendingBrokenTarget = undefined;
    this.confirmRemove = false;
  }

  checkRemoveTarget(): void {
    if (this.confirmRemove && this.removeGuard !== undefined && !this.removeGuard()) {
      this.cancelRemove();
    }
  }

  // A reply can outlive the sending connection and a short trip to the background.
  private fileOwner(entry: WorkflowEntry): () => boolean {
    const host = entry.hostId;
    const id = entry.id;
    const scope = this.store.hostViewScope;
    const account = accountSession.sessionGeneration;
    const pairing = this.store.hostPairingKey(host);
    return (): boolean => !this.closed && this.hostId === host && this.workflowId === id &&
      this.store.hostViewScope === scope && accountSession.sessionGeneration === account &&
      this.store.hostById(host) !== undefined && this.store.hostPairingKey(host) === pairing;
  }

  private reconcileBrokenFile(): void {
    if (this.closed || !this.hostForeground || !this.store.inForeground) return;
    const pending = this.pendingRemoval;
    if (pending !== undefined) {
      this.pendingRemoval = undefined;
      this.removing = false;
      pending();
      return;
    }
    if (!this.removing) this.reloadSurvivingCopy();
  }

  private reloadSurvivingCopy(): boolean {
    if (this.loadingFile || !this.brokenOwner?.() || !isBrokenWorkflowEntry(this.wfFile?.entry) ||
      this.store.workflowFor(this.hostId, this.workflowId)?.workflow === undefined) return false;
    this.cancelRemove();
    this.wfFile = undefined;
    void this.loadFile();
    return true;
  }

  private openRemoveConfirm(): void {
    const e = this.entry();
    if (this.removing || e === undefined || !this.canRemove()) return;
    if (!isBrokenWorkflowEntry(e)) {
      this.cancelRemove();
      this.confirmRemove = true;
      return;
    }
    const target = brokenWorkflowTargetFromEntry(e);
    if (target === undefined) return;
    const host = this.hostId;
    const owner = this.brokenOwner ?? this.fileOwner(e);
    let guard: () => boolean;
    try {
      guard = this.store.hostWriteGuard(host);
    } catch {
      return;
    }
    this.brokenOwner = owner;
    this.removeGuard = (): boolean => owner() && guard() && this.entry() === e && this.canRemove();
    if (!this.removeGuard()) {
      this.cancelRemove();
      return;
    }
    this.pendingBrokenTarget = target;
    this.errorText = '';
    this.confirmRemove = true;
  }

  private pinLabelFor(step: WorkflowStep): string {
    const e = this.entry();
    if (step.by === 'you') return this.lang === 'zh-CN' ? '由你处理' : 'You';
    const pick = e?.pins[step.id];
    if (pick === undefined) return workflowCopy(this.lang).taskStepsAuto;
    const agName = this.store.agentDisplayName(this.hostId, pick.agentId);
    const parts: string[] = [agName];
    if (pick.model !== null && pick.model.length > 0) {
      parts.push(this.store.modelLineFor(this.hostId, pick.agentId, pick.model));
    }
    const effortLabel = this.store.formatEffortChoiceLabel(this.hostId, pick.agentId, pick.model, pick.effort);
    if (effortLabel !== null) parts.push(effortLabel);
    return parts.join(' · ');
  }

  private async handleApprove(): Promise<void> {
    const e = this.entry();
    const hash = currentWorkflowApprovalHash(e);
    if (e === undefined || hash === undefined || this.approving || !this.hostOnline()) return;
    this.approving = true;
    this.errorText = '';
    try {
      const updated = await this.store.approveWorkflow(this.hostId, e.id, hash);
      if (this.closed) return;
      if (this.wfFile !== undefined) {
        const keepPending = updated.pending !== undefined &&
          this.wfFile.pending !== undefined &&
          updated.pending.hash === this.wfFile.pending.hash
          ? this.wfFile.pending
          : undefined;
        this.wfFile = {
          entry: updated,
          text: this.wfFile.text,
          pending: keepPending,
        };
      }
      if (this.modalMode === 'current') {
        this.closeFileModal();
      }
    } catch (err) {
      if (this.closed) return;
      if (err instanceof HostCallError && err.code === 'conflict') {
        this.errorText = workflowVersionCopy(this.lang).conflictNotice;
        void this.loadFile(true);
      } else {
        this.errorText = friendlyErrorWords(err, this.lang);
      }
    } finally {
      if (!this.closed) {
        this.approving = false;
      }
    }
  }

  private async handleApproveVersion(): Promise<void> {
    if (this.approving || this.answersWait || !this.hostOnline()) return;
    const decision = this.versionDecision();
    const shownHash = decision.approveHash;
    const matched = decision.matchedPending;
    if (!decision.canApprove || shownHash === undefined || matched === undefined || this.wfFile === undefined) {
      return;
    }
    if (!verifyBeforeApprovePendingWorkflow(shownHash, this.liveEntry(), this.wfFile, this.hostOnline())) {
      this.versionNotice = workflowVersionCopy(this.lang).conflictNotice;
      this.pause.reveal();
      void this.loadFile(true);
      return;
    }
    const e = this.wfFile.entry;
    const approvedText = matched.text;
    this.approving = true;
    this.errorText = '';
    this.versionNotice = '';
    try {
      const updated = await this.store.approveWorkflow(this.hostId, e.id, shownHash);
      if (this.closed) return;
      this.wfFile = { entry: updated, text: approvedText };
      this.closeFileModal();
      this.store.showToast(
        workflowVersionApprovedToast(workflowEntryShownName(updated, this.lang), this.lang),
        '',
        undefined,
        'check',
      );
      if (updated.pending !== undefined) {
        void this.loadFile(true);
      }
    } catch (err) {
      if (this.closed) return;
      if (err instanceof HostCallError && err.code === 'conflict') {
        this.versionNotice = workflowVersionCopy(this.lang).conflictNotice;
        this.pause.reveal();
        void this.loadFile(true);
      } else {
        this.errorText = friendlyErrorWords(err, this.lang);
      }
    } finally {
      if (!this.closed) {
        this.approving = false;
      }
    }
  }

  private async handleCheckUpdate(): Promise<void> {
    const e = this.entry();
    if (e === undefined || this.refreshingSource || !this.hostOnline()) return;
    this.refreshingSource = true;
    this.errorText = '';
    const ms = marketplaceStrings(this.lang);
    try {
      if (e.origin?.kind === 'github') {
        const res = await this.store.refreshWorkflowEntry(this.hostId, e.id);
        if (res !== undefined && res.changed) {
          this.store.showToast(workflowCopy(this.lang).workflowUpdated, '', undefined, 'check');
          await this.loadFile();
        } else {
          this.store.showToast(ms.installedUpToDateToast, '', undefined, 'check');
        }
      } else if (e.origin?.listingId !== undefined && e.origin.listingId.length > 0) {
        const detail = await this.store.fetchCommunityListing(this.hostId, e.origin.listingId);
        await this.store.refreshWorkflows(this.hostId);
        await this.loadFile();
        const latest = detail?.version ?? '';
        const currentVer = e.origin.version ?? '';
        if (latest.length > 0 && currentVer.length > 0 && latest !== currentVer) {
          this.store.showToast(
            ms.installedUpdateFoundToast.replace('{version}', latest),
            '',
            undefined,
            'sparkles',
          );
        } else {
          this.store.showToast(ms.installedUpToDateToast, '', undefined, 'check');
        }
      } else {
        await this.store.refreshWorkflows(this.hostId);
        await this.loadFile();
        this.store.showToast(ms.installedUpToDateToast, '', undefined, 'check');
      }
    } catch (err) {
      this.errorText = friendlyErrorWords(err, this.lang);
      this.store.showToast(ms.installedUpdateCheckFailedToast, '', undefined, 'alert');
    } finally {
      this.refreshingSource = false;
    }
  }

  @Builder
  private OverflowMenu() {
    Menu() {
      MenuItem({
        content: this.refreshingSource
          ? marketplaceStrings(this.lang).installedCheckingUpdates
          : marketplaceStrings(this.lang).installedCheckUpdates,
      })
        .onClick((): void => {
          void this.handleCheckUpdate();
        });
    }
  }

  private applyRemoval(result: BrokenWorkflowRemovalResult): void {
    if (result.outcome === 'removed') {
      this.brokenOwner = undefined;
      this.onBack();
    } else if (result.outcome === 'remaining') {
      this.wfFile = undefined;
      void this.loadFile();
    } else if (this.reloadSurvivingCopy()) {
      return;
    } else if (result.outcome === 'changed') {
      if (result.latestFile !== undefined) {
        this.wfFile = result.latestFile;
        this.yamlTab = this.hasApprovedDiff() ? 'changes' : 'full';
      }
      const message = brokenWorkflowChangedText(this.lang);
      this.errorText = message;
      this.store.showToast(message, '', undefined, 'alert');
    } else if (result.outcome === 'unsupported') {
      this.removeUnsupported = true;
      this.errorText = brokenWorkflowOnComputerText(this.lang);
    } else if (result.outcome === 'failed') {
      this.errorText = brokenWorkflowRemoveUnconfirmedText(this.lang);
    }
  }

  private async handleRemove(): Promise<void> {
    const e = this.entry();
    if (!this.confirmRemove || e === undefined || this.removing || !this.canRemove()) {
      this.cancelRemove();
      return;
    }
    if (this.pendingBrokenTarget !== undefined || isBrokenWorkflowEntry(e)) {
      const current = this.removeGuard;
      const owner = this.brokenOwner;
      const target = this.pendingBrokenTarget;
      if (!owner || !current || !target || !current()) {
        this.cancelRemove();
        return;
      }
      this.confirmRemove = false;
      this.removing = true;
      this.errorText = '';
      let refresh = false;
      let result: BrokenWorkflowRemovalResult;
      try {
        result = await removeBrokenWorkflowFile(
          () => this.store.requireHostClient(this.hostId),
          target,
          current,
          (): string | undefined => this.store.hostById(this.hostId)?.version,
          (): void => { refresh = true; },
        );
      } catch {
        result = { outcome: 'failed' };
      }
      this.cancelRemove();
      if (this.closed) return;
      this.pendingRemoval = (): void => {
        if (!owner()) return;
        if (refresh) void this.store.refreshWorkflows(target.hostId);
        this.applyRemoval(result);
      };
      this.reconcileBrokenFile();
      return;
    }
    this.removing = true;
    try {
      await this.store.removeWorkflow(this.hostId, e.id);
      this.cancelRemove();
      this.onBack();
    } catch (err) {
      this.errorText = friendlyErrorWords(err, this.lang);
    } finally {
      this.removing = false;
    }
  }

  @Builder
  private RetryFile() {
    if (this.hostOnline() && !this.loadingFile) {
      Button(workflowCopy(this.lang).retry)
        .fontColor(this.palette.control)
        .backgroundColor(this.palette.controlTint)
        .onClick((): void => { if (this.hostOnline() && !this.loadingFile) void this.loadFile(); });
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        // Header bar
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
          }
          .width(40)
          .height(40)
          .borderRadius(20)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -4, y: -4, width: 48, height: 48 })
          .accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(stringsFor(this.lang).back)
          .onClick((): void => this.onBack());

          Text(this.entry() !== undefined
            ? workflowEntryShownName(this.entry()!, this.lang)
            : this.workflowId)
            .fontSize(17)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          if (this.entry() !== undefined && this.hostOnline()) {
            Button({ type: ButtonType.Circle }) {
              if (this.refreshingSource) {
                TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12 });
              } else {
                YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink })
                  .accessibilityLevel('no-hide-descendants');
              }
            }
            .width(40)
            .height(40)
            .backgroundColor(this.palette.subtle)
            .responseRegion({ x: -4, y: -4, width: 48, height: 48 })
            .accessibilityText(marketplaceStrings(this.lang).installedMoreActions)
            .bindMenu(this.OverflowMenu);
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: this.topInset + 8, bottom: 10 })
        .backgroundColor(this.palette.app)
        .border({ width: { bottom: 0.5 }, color: this.palette.lineSubtle })
        .alignItems(VerticalAlign.Center);

        if (this.entry() === undefined) {
          Column({ space: 12 }) {
            if (this.hostOnline() && this.loadingFile) {
              TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
            } else {
              Text(this.hostOnline() ? this.errorText : workflowCopy(this.lang).offline)
                .fontSize(14)
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center);
              this.RetryFile();
            }
          }
          .padding(16)
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center);
        } else {
          this.DetailContent();
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);

      // Liquid-glass bottom bar (Approve current / Remove / Start task)
      if (this.entry() !== undefined) {
        this.BottomBar();
      }

      // Full-screen / sheet YAML & Unified Diff viewer (current file or staged version comparison)
      if (this.showFileModal && (this.modalMode === 'version' || this.wfFile !== undefined)) {
        this.YamlDiffModal();
      }

      // Step pin sheet
      if (this.pickingStep !== undefined) {
        StepPickSheet({
          store: this.store,
          hostId: this.hostId,
          stepTitle: this.entry()?.workflow !== undefined
            ? workflowStepDisplayName(this.entry()!.workflow!, this.pickingStep.id, this.lang)
            : this.pickingStep.name,
          currentPick: this.entry()?.pins[this.pickingStep.id],
          avoidAgentId: this.pickingStep.reviewOf.length > 0
            ? (this.entry()?.pins[this.pickingStep.reviewOf[0]]?.agentId ?? '')
            : '',
          allowPinEveryTask: false,
          bottomInset: this.bottomInset,
          palette: this.palette,
          lang: this.lang,
          onClose: (): void => { this.pickingStep = undefined; },
          onConfirm: (pick: StepPick | null): void => {
            const target = this.pickingStep;
            const e = this.entry();
            this.pickingStep = undefined;
            if (target === undefined || e === undefined) return;
            const sent = phoneStepPick(pick, e.pins[target.id]);
            void this.store.pinWorkflowStep(this.hostId, e.id, target.id, sent)
              .then((updated: WorkflowEntry): void => {
                if (this.wfFile !== undefined) {
                  this.wfFile = {
                    entry: updated,
                    text: this.wfFile.text,
                    approved: this.wfFile.approved,
                    pending: this.wfFile.pending,
                  };
                }
              })
              .catch((err: Error): void => {
                this.store.showToast(err.message, '', undefined, 'alert');
              });
          },
        });
      }

      // Delete confirm modal
      if (this.confirmRemove) {
        this.RemoveConfirmModal();
      }
    }
    .width('100%')
    .height('100%');
  }

  private async handleToggleEnabled(target: WorkflowEntry, nextOn: boolean): Promise<void> {
    if (this.togglingEnabled) return;
    const owner = this.fileOwner(target);
    const current = (): boolean => {
      if (!owner()) return false;
      const entry = this.entry();
      return entry !== undefined && entry.hostId === target.hostId && entry.id === target.id &&
        entry.file === target.file && entry.hash === target.hash &&
        isBrokenWorkflowEntry(entry) === isBrokenWorkflowEntry(target);
    };
    if (!current()) return;
    this.togglingEnabled = true;
    this.errorText = '';
    try {
      await this.store.setWorkflowEnabled(target.hostId, target.id, nextOn);
      // A replacement gets its switch value from its own list entry.
      if (current() && this.wfFile !== undefined) {
        this.wfFile = withWorkflowEnabled(this.wfFile, nextOn);
      }
    } catch (err) {
      if (current()) this.errorText = friendlyErrorWords(err, this.lang);
    } finally {
      this.togglingEnabled = false;
    }
  }

  @Builder
  private PendingVersionCard() {
    if (this.entry() !== undefined && this.entry()!.pending !== undefined) {
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'git-compare', iconSize: 16, tint: this.palette.att });
          Text(workflowPendingBannerTitle(this.entry()!.pending!, this.lang))
            .fontSize(14)
            .fontWeight(600)
            .fontColor(this.palette.att)
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Text(workflowPendingBannerBody(this.entry()!, this.entry()!.pending!, this.lang))
          .fontSize(12.5)
          .lineHeight(18)
          .fontColor(this.palette.ink2);

        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'git-compare', iconSize: 14, tint: this.palette.control });
              Text(workflowVersionCopy(this.lang).compareNewVersion)
                .flexShrink(1)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.control);
            }
          }
          .constraintSize({ minHeight: 34 })
          .padding({ left: 12, right: 12, top: 8, bottom: 8 })
          .borderRadius(10)
          .backgroundColor(this.palette.card)
          .onClick((): void => {
            this.openVersionCompare();
          });
        }
      }
      .width('100%')
      .padding(14)
      .borderRadius(14)
      .backgroundColor(this.palette.attTint)
      .border({ width: 0.75, color: this.palette.attRing })
      .alignItems(HorizontalAlign.Start);
    }
  }

  @Builder
  private DetailContent() {
    if (this.entry() !== undefined) {
      Scroll() {
        Column({ space: 14 }) {
          if (this.errorText.length > 0) {
            Text(this.errorText)
              .fontSize(12.5)
              .fontColor(this.palette.danger)
              .padding(10)
              .width('100%')
              .borderRadius(10)
              .backgroundColor(this.palette.dangerTint);
            if (this.wfFile === undefined) {
              this.RetryFile();
            }
          }

          // Top staged-version notice card (never approves directly from banner)
          this.PendingVersionCard();

          // Head summary card
          Column({ space: 8 }) {
            Row({ space: 8 }) {
              Text(workflowSourceLabel(this.entry()!.source, this.lang))
                .fontSize(11.5)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2)
                .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                .borderRadius(8)
                .backgroundColor(this.palette.subtle);

              Text(workflowApprovalLabel(this.entry()!.approval, this.lang))
                .fontSize(11.5)
                .fontWeight(600)
                .fontColor(workflowAwaitsApproval(this.entry()!) ? this.palette.att : this.palette.ok)
                .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                .borderRadius(8)
                .backgroundColor(workflowAwaitsApproval(this.entry()!) ? this.palette.attTint : this.palette.successTint);
            }
            .alignItems(VerticalAlign.Center);

            if ((workflowEntryShownDescription(this.entry()!, this.lang) ?? '').length > 0) {
              Text(workflowEntryShownDescription(this.entry()!, this.lang) ?? '')
                .fontSize(14)
                .lineHeight(20)
                .fontColor(this.palette.prose);
            }

            if (this.entry()!.workflow !== undefined && workflowLimitsText(this.entry()!.workflow!, this.lang).length > 0) {
              Text(workflowLimitsText(this.entry()!.workflow!, this.lang))
                .fontSize(13)
                .fontColor(this.palette.ink2);
            }

            // Tap-to-toggle relative / exact approval & change timestamps
            if (this.entry()!.approvedAt !== undefined || this.entry()!.changedAt !== undefined) {
              Column({ space: 3 }) {
                if (this.entry()!.approvedAt !== undefined) {
                  Text(`${workflowCopy(this.lang).workflowApprovedLabel} ${this.formatStamp(this.entry()!.approvedAt!)}`)
                    .fontSize(12)
                    .fontColor(this.palette.ink3);
                }
                if (this.entry()!.changedAt !== undefined) {
                  Text(`${workflowCopy(this.lang).workflowChangedLabel} ${this.formatStamp(this.entry()!.changedAt!)}`)
                    .fontSize(12)
                    .fontWeight(this.entry()!.approval === 'changed' ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.entry()!.approval === 'changed' ? this.palette.warning : this.palette.ink3);
                }
              }
              .alignItems(HorizontalAlign.Start)
              .padding({ top: 2 })
              .onClick((): void => { this.showExactTimes = !this.showExactTimes; });
            }
          }
          .width('100%')
          .padding(14)
          .borderRadius(14)
          .backgroundColor(this.palette.card)
          .border({ width: 0.75, color: this.palette.lineSubtle })
          .alignItems(HorizontalAlign.Start);

          // Turned on switch card (via workflows.setEnabled)
          Row({ space: 12 }) {
            Column({ space: 2 }) {
              Text(marketplaceStrings(this.lang).workflowEnabledLabel)
                .fontSize(15)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(marketplaceStrings(this.lang).workflowEnabledSub)
                .fontSize(12)
                .fontColor(this.palette.ink3);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

            Toggle({ type: ToggleType.Switch, isOn: this.entry()!.enabled !== false })
              .selectedColor(this.palette.switchOn)
              .enabled(this.hostOnline() && !this.togglingEnabled)
              .onChange((isOn: boolean): void => {
                const curEntry = this.entry();
                if (curEntry === undefined) return;
                const cur = curEntry.enabled !== false;
                if (isOn !== cur) {
                  void this.handleToggleEnabled(curEntry, isOn);
                }
              });
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 12, bottom: 12 })
          .borderRadius(20)
          .backgroundColor(this.palette.card)
          .alignItems(VerticalAlign.Center);

          // Approval / Changed warning banner for the active version
          if (workflowAwaitsApproval(this.entry()!)) {
            Column({ space: 8 }) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'alert-circle', iconSize: 16, tint: this.palette.att });
                Text(this.entry()!.approval === 'changed'
                  ? workflowCopy(this.lang).approvalChangedBannerTitle
                  : workflowCopy(this.lang).approvalNewBannerTitle)
                  .fontSize(14)
                  .fontWeight(600)
                  .fontColor(this.palette.att)
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);

              Text(this.entry()!.approval === 'changed'
                ? workflowCopy(this.lang).approvalChangedBannerBody
                : workflowCopy(this.lang).approvalNewBannerBody)
                .fontSize(12.5)
                .lineHeight(18)
                .fontColor(this.palette.ink2);

              if (this.wfFile?.text !== undefined) {
                Row({ space: 8 }) {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 6 }) {
                      YuyuIcon({ icon: this.hasApprovedDiff() ? 'git-compare' : 'doc', iconSize: 14, tint: this.palette.control });
                      Text(this.hasApprovedDiff()
                        ? workflowCopy(this.lang).workflowViewChanges
                        : workflowCopy(this.lang).workflowViewFile)
                        .flexShrink(1)
                        .fontSize(scaledFont(13, this.store.textSizeIndex))
                        .fontWeight(600)
                        .fontColor(this.palette.control);
                      if (this.hasApprovedDiff()) {
                        Text(`+${this.diffStats().added} -${this.diffStats().removed}`)
                          .flexShrink(1)
                          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                          .fontColor(this.palette.ink3);
                      }
                    }
                  }
                  .constraintSize({ minHeight: 34 })
                  .padding({ left: 12, right: 12, top: 8, bottom: 8 })
                  .borderRadius(10)
                  .backgroundColor(this.palette.card)
                  .onClick((): void => {
                    this.openCurrentModal(this.hasApprovedDiff() ? 'changes' : 'full');
                  });
                }
              }
            }
            .width('100%')
            .padding(14)
            .borderRadius(14)
            .backgroundColor(this.palette.attTint)
            .border({ width: 0.75, color: this.palette.attRing })
            .alignItems(HorizontalAlign.Start);
          } else if (this.wfFile?.text !== undefined) {
            Row({ space: 10 }) {
              YuyuIcon({ icon: 'doc', iconSize: 16, tint: this.palette.ink2 });
              Text(workflowCopy(this.lang).workflowViewFile)
                .fontSize(14)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .layoutWeight(1);
              YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint });
            }
            .width('100%')
            .padding(14)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.75, color: this.palette.lineSubtle })
            .onClick((): void => {
              this.openCurrentModal('full');
            });
          }

          // Problems section if any
          if (this.entry()!.problems.length > 0 || isBrokenWorkflowEntry(this.entry()!)) {
            Column({ space: 6 }) {
              Text(workflowCopy(this.lang).workflowProblemsSection)
                .fontSize(12.5)
                .fontWeight(600)
                .fontColor(this.palette.danger)
                .padding({ left: 4 });

              if (isBrokenWorkflowEntry(this.entry()!)) {
                Text(unreadableWorkflowText(this.lang))
                  .fontSize(12.5)
                  .fontColor(this.palette.danger)
                  .padding({ left: 4 });
                if (this.needsComputer(this.entry()!)) {
                  Text(brokenWorkflowOnComputerText(this.lang)).fontSize(13).fontColor(this.palette.ink2);
                }
              }

              ForEach(
                this.entry()!.problems,
                (prob: WorkflowProblem, idx: number) => {
                  Row({ space: 8 }) {
                    YuyuIcon({ icon: 'alert-circle', iconSize: 14, tint: this.palette.danger });
                    Text(this.problemText(prob))
                      .fontSize(12.5)
                      .fontColor(this.palette.danger)
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .padding(10)
                  .borderRadius(10)
                  .backgroundColor(this.palette.dangerTint);
                },
                (prob: WorkflowProblem, idx: number): string => `${idx}:${prob.message}`,
              );
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          // Steps section (tap any agent step to pin via StepPickSheet)
          if (this.entry()!.workflow !== undefined && this.entry()!.workflow!.steps.length > 0) {
            Column({ space: 8 }) {
              Text(workflowCopy(this.lang).workflowStepsSection)
                .fontSize(12.5)
                .fontWeight(600)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });

              Column({ space: 0 }) {
                ForEach(
                  this.entry()!.workflow!.steps,
                  (step: WorkflowStep, idx: number) => {
                    Column() {
                      if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 40 });
                      Row({ space: 10 }) {
                        Stack({ alignContent: Alignment.Center }) {
                          Text(String(idx + 1))
                            .fontSize(11.5)
                            .fontWeight(600)
                            .fontColor(this.palette.ink3);
                        }
                        .width(22)
                        .height(22)
                        .borderRadius(11)
                        .backgroundColor(this.palette.subtle);

                        Column({ space: 2 }) {
                          Text(workflowStepDisplayName(this.entry()!.workflow!, step.id, this.lang))
                            .fontSize(14)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.palette.ink);
                          Text(this.pinLabelFor(step))
                            .fontSize(12)
                            .fontColor(this.entry()!.pins[step.id] !== undefined ? this.palette.control : this.palette.ink3);
                          if (workflowStepReviewText(this.entry()!, step, this.lang).length > 0) {
                            Text(workflowStepReviewText(this.entry()!, step, this.lang))
                              .fontSize(12.5)
                              .fontColor(this.palette.ink2);
                          }
                        }
                        .alignItems(HorizontalAlign.Start)
                        .layoutWeight(1);

                        if (step.by !== 'you' && this.hostOnline()) {
                          YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint });
                        }
                      }
                      .width('100%')
                      .padding({ left: 12, right: 12, top: 11, bottom: 11 })
                      .alignItems(VerticalAlign.Center)
                      .onClick((): void => {
                        if (step.by !== 'you' && this.hostOnline()) {
                          this.pickingStep = step;
                        }
                      });
                    }
                    .width('100%');
                  },
                  (step: WorkflowStep): string => `${this.entry()!.hash}:${this.entry()!.approval}:${step.id}:${this.entry()!.pins[step.id]?.agentId ?? ''}:${this.entry()!.pins[step.id]?.model ?? ''}`,
                );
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

          // Tools used section
          if (this.entry()!.workflow !== undefined && workflowUsedTools(this.entry()!.workflow!).length > 0) {
            Column({ space: 8 }) {
              Text(workflowCopy(this.lang).workflowToolsSection)
                .fontSize(12.5)
                .fontWeight(600)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 });

              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(
                  workflowUsedTools(this.entry()!.workflow!),
                  (tool: WorkflowUsedTool) => {
                    Text(displayWorkflowUsedTool(tool, this.lang === 'zh-CN'))
                      .fontSize(12)
                      .fontFamily('monospace')
                      .fontColor(this.palette.ink2)
                      .padding({ left: 9, right: 9, top: 5, bottom: 5 })
                      .margin({ right: 6, bottom: 6 })
                      .borderRadius(8)
                      .backgroundColor(this.palette.card)
                      .border({ width: 0.75, color: this.palette.lineSubtle });
                  },
                  (tool: WorkflowUsedTool): string => workflowUsedToolKey(tool, this.lang),
                );
              }
              .width('100%');
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 14, bottom: Math.max(this.bottomInset + 96, this.barHeight + 12) })
        .alignItems(HorizontalAlign.Start);
      }
      .align(Alignment.Top)
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);
    }
  }

  @Builder
  private BottomBar() {
    if (this.entry() !== undefined) {
      Column() {
        Row({ space: 8 }) {
          if (this.canRemove()) {
            Button({ type: ButtonType.Normal }) {
              Text(workflowCopy(this.lang).workflowDelete)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.danger);
            }
            .constraintSize({ minHeight: 40, maxWidth: '42%' })
            .padding({ left: 16, right: 16, top: 8, bottom: 8 })
            .borderRadius(12)
            .backgroundColor(this.palette.dangerTint)
            .onClick((): void => { this.openRemoveConfirm(); });
          }

          if (currentWorkflowApprovalHash(this.entry()) !== undefined) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.approving) {
                  TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 12 });
                } else {
                  YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.onFill });
                }
                Text(this.approving ? workflowCopy(this.lang).workflowApproving : workflowCopy(this.lang).workflowApprove)
                  .flexShrink(1)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.onFill);
              }
            }
            .constraintSize({ minHeight: 40 })
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .layoutWeight(1)
            .borderRadius(12)
            .backgroundColor(this.hostOnline() ? this.palette.control : this.palette.disabled)
            .enabled(this.hostOnline() && !this.approving)
            .onClick((): void => { void this.handleApprove(); });
          } else if (this.onStartTask !== undefined && !isBrokenWorkflowEntry(this.entry()!) &&
            this.entry()!.problems.length === 0 && !workflowAwaitsApproval(this.entry()!)) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'play', iconSize: 14, tint: this.hostOnline() ? this.palette.onFill : '#FFFFFF' });
                Text(workflowCopy(this.lang).workflowRunNow)
                  .flexShrink(1)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.hostOnline() ? this.palette.onFill : '#FFFFFF');
              }
            }
            .constraintSize({ minHeight: 40 })
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .layoutWeight(1)
            .borderRadius(12)
            .backgroundColor(this.hostOnline() ? this.palette.control : this.palette.disabled)
            .enabled(this.hostOnline())
            .onClick((): void => {
              const e = this.entry();
              if (this.onStartTask !== undefined && e !== undefined) this.onStartTask(this.hostId, e.id);
            });
          }
        }
        .width('100%')
        .padding(10)
        .borderRadius(18)
        .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.card,
        })
        .border({ width: 0.5, color: this.isDark ? '#30FFFFFF' : this.palette.line })
        .shadow({ radius: 12, color: this.isDark ? '#40000000' : '#16000000', offsetY: 3 })
        .clip(true);
      }
      .width('100%')
      .padding({ left: 14, right: 14, bottom: this.bottomInset + 10 })
      .onAreaChange((_old: Area, area: Area): void => { this.barHeight = Number(area.height); });
    }
  }

  @Builder
  private VersionDiffSummary() {
    if (this.versionDiff() !== undefined) {
      Column({ space: 8 }) {
        Text(workflowVersionCopy(this.lang).whatChanged)
          .fontSize(12.5)
          .fontWeight(600)
          .fontColor(this.palette.ink3);

        if (workflowVersionStepCountsText(this.versionDiff()!, this.lang).length > 0) {
          Text(workflowVersionStepCountsText(this.versionDiff()!, this.lang))
            .fontSize(13)
            .fontWeight(600)
            .fontColor(this.palette.ink);
        } else if (!this.versionHasStructuredItems()) {
          Text(workflowVersionCopy(this.lang).noStructuredChanges)
            .fontSize(12.5)
            .fontColor(this.palette.ink2);
        } else if (this.versionDiff()!.metaChanged.length > 0) {
          Text(workflowVersionCopy(this.lang).workflowDetailsChanged)
            .fontSize(12.5)
            .fontColor(this.palette.ink2);
        }

        if (this.versionDiff()!.promptChanged || this.versionDiff()!.reviewGateRemoved || this.versionDiff()!.remoteHostChanged) {
          Flex({ wrap: FlexWrap.Wrap }) {
            if (this.versionDiff()!.promptChanged) {
              Text(workflowVersionCopy(this.lang).promptChanged)
                .fontSize(11.5)
                .fontWeight(600)
                .fontColor(this.palette.warning)
                .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                .margin({ right: 6, bottom: 6 })
                .borderRadius(8)
                .backgroundColor(this.palette.warningTint);
            }
            if (this.versionDiff()!.reviewGateRemoved) {
              Text(workflowVersionCopy(this.lang).reviewGateRemoved)
                .fontSize(11.5)
                .fontWeight(600)
                .fontColor(this.palette.danger)
                .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                .margin({ right: 6, bottom: 6 })
                .borderRadius(8)
                .backgroundColor(this.palette.dangerTint);
            }
            if (this.versionDiff()!.remoteHostChanged) {
              Text(workflowVersionCopy(this.lang).remoteHostChanged)
                .fontSize(11.5)
                .fontWeight(600)
                .fontColor(this.palette.att)
                .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                .margin({ right: 6, bottom: 6 })
                .borderRadius(8)
                .backgroundColor(this.palette.attTint);
            }
          }
          .width('100%');
        }

        if (this.versionDiff()!.stepsAdded.length > 0) {
          ForEach(
            this.versionDiff()!.stepsAdded,
            (step: WorkflowAddedStep) => {
              Row({ space: 6 }) {
                Text(workflowVersionCopy(this.lang).addedStepBadge)
                  .fontSize(11)
                  .fontWeight(600)
                  .fontColor(this.palette.added)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .borderRadius(6)
                  .backgroundColor(this.palette.diffAdd);
                Text(step.name)
                  .fontSize(12.5)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            },
            (step: WorkflowAddedStep): string => `add:${this.versionDiffPairKey()}:${step.id}:${step.name}`,
          );
        }

        if (this.versionDiff()!.stepsRemoved.length > 0) {
          ForEach(
            this.versionDiff()!.stepsRemoved,
            (step: WorkflowRemovedStep) => {
              Row({ space: 6 }) {
                Text(workflowVersionCopy(this.lang).removedStepBadge)
                  .fontSize(11)
                  .fontWeight(600)
                  .fontColor(this.palette.removed)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .borderRadius(6)
                  .backgroundColor(this.palette.diffDel);
                Text(step.name)
                  .fontSize(12.5)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            },
            (step: WorkflowRemovedStep): string => `rem:${this.versionDiffPairKey()}:${step.id}:${step.name}`,
          );
        }

        if (this.versionDiff()!.stepsModified.length > 0) {
          ForEach(
            this.versionDiff()!.stepsModified,
            (step: WorkflowModifiedStep) => {
              Row({ space: 6 }) {
                Text(workflowVersionCopy(this.lang).modifiedStepBadge)
                  .fontSize(11)
                  .fontWeight(600)
                  .fontColor(this.palette.warning)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .borderRadius(6)
                  .backgroundColor(this.palette.warningTint);
                Text(`${step.name} · ${workflowStepChangeSummary(step, this.lang)}`)
                  .fontSize(12.5)
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            },
            (step: WorkflowModifiedStep): string => `mod:${this.versionDiffPairKey()}:${step.id}:${step.name}:${step.changes.join(',')}`,
          );
        }

        if (this.versionAddedTools().length > 0) {
          Column({ space: 4 }) {
            Text(workflowVersionCopy(this.lang).newToolsLabel)
              .fontSize(12)
              .fontWeight(600)
              .fontColor(this.palette.ink3);
            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(
                this.versionAddedTools(),
                (toolName: string) => {
                  Text(toolName)
                    .fontSize(11.5)
                    .fontFamily('monospace')
                    .fontColor(this.palette.att)
                    .padding({ left: 8, right: 8, top: 3, bottom: 3 })
                    .margin({ right: 6, bottom: 4 })
                    .borderRadius(6)
                    .backgroundColor(this.palette.attTint);
                },
                (toolName: string): string => `newtool:${this.versionDiffPairKey()}:${toolName}`,
              );
            }
            .width('100%');
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start);
        }

        Column({ space: 4 }) {
          Text(workflowVersionCopy(this.lang).confirmationStepsLabel)
            .fontSize(12)
            .fontWeight(600)
            .fontColor(this.palette.ink3);
          if (this.versionConfirmationNames().length > 0) {
            Text(this.versionConfirmationNames().join(this.lang === 'zh-CN' ? '、' : ', '))
              .fontSize(12.5)
              .fontColor(this.palette.ink);
          } else {
            Text(workflowVersionCopy(this.lang).noConfirmationSteps)
              .fontSize(12.5)
              .fontColor(this.palette.warning);
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);

        if (this.versionDiff()!.pinsDropped.length > 0) {
          Text(`${workflowVersionCopy(this.lang).pinsDroppedLabel}: ${this.versionDiff()!.pinsDropped.join(', ')}`)
            .fontSize(12)
            .fontColor(this.palette.ink2);
        }
      }
      .width('100%')
      .padding(12)
      .borderRadius(12)
      .backgroundColor(this.palette.card)
      .border({ width: 0.75, color: this.palette.lineSubtle })
      .alignItems(HorizontalAlign.Start);
    }
  }

  @Builder
  private VersionStepsSection() {
    if (this.versionMatchedPending()?.workflow !== undefined && this.versionMatchedPending()!.workflow!.steps.length > 0) {
      Column({ space: 8 }) {
        Text(workflowVersionCopy(this.lang).newVersionSteps)
          .fontSize(12.5)
          .fontWeight(600)
          .fontColor(this.palette.ink3)
          .padding({ left: 4 });

        Column({ space: 0 }) {
          ForEach(
            this.versionMatchedPending()!.workflow!.steps,
            (step: WorkflowStep, idx: number) => {
              Column() {
                if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 40 });
                Row({ space: 10 }) {
                  Stack({ alignContent: Alignment.Center }) {
                    Text(String(idx + 1))
                      .fontSize(11.5)
                      .fontWeight(600)
                      .fontColor(this.palette.ink3);
                  }
                  .width(22)
                  .height(22)
                  .borderRadius(11)
                  .backgroundColor(this.palette.subtle);

                  Column({ space: 4 }) {
                    Row({ space: 6 }) {
                      Text(workflowStepDisplayName(this.versionMatchedPending()!.workflow!, step.id, this.lang))
                        .fontSize(13.5)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink);
                      if (step.by === 'you') {
                        Text(workflowVersionCopy(this.lang).youStepTag)
                          .fontSize(11)
                          .fontWeight(600)
                          .fontColor(this.palette.ok)
                          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                          .borderRadius(6)
                          .backgroundColor(this.palette.successTint);
                      } else if (step.youReview) {
                        Text(workflowVersionCopy(this.lang).youReviewTag)
                          .fontSize(11)
                          .fontWeight(600)
                          .fontColor(this.palette.ok)
                          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                          .borderRadius(6)
                          .backgroundColor(this.palette.successTint);
                      }
                    }
                    .alignItems(VerticalAlign.Center);

                    if (workflowVersionStepReviewLines(this.versionMatchedPending()!.workflow!, step, this.lang).length > 0) {
                      Text(workflowVersionStepReviewLines(this.versionMatchedPending()!.workflow!, step, this.lang))
                        .fontSize(12)
                        .lineHeight(17)
                        .fontColor(this.palette.ink2);
                    }

                    if (workflowStepDisplayTools(step, this.lang === 'zh-CN').length > 0) {
                      Flex({ wrap: FlexWrap.Wrap }) {
                        ForEach(
                          workflowStepDisplayTools(step, this.lang === 'zh-CN'),
                          (toolLabel: string) => {
                            Text(toolLabel)
                              .fontSize(11)
                              .fontFamily('monospace')
                              .fontColor(this.palette.ink2)
                              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                              .margin({ right: 5, bottom: 4 })
                              .borderRadius(6)
                              .backgroundColor(this.palette.subtle);
                          },
                          (toolLabel: string): string => `${this.versionDiffPairKey()}:${step.id}:tool:${toolLabel}`,
                        );
                      }
                      .width('100%');
                    }
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);
                }
                .width('100%')
                .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                .alignItems(VerticalAlign.Top);
              }
              .width('100%');
            },
            (step: WorkflowStep, idx: number): string => `${this.versionDiffPairKey()}:${idx}:${step.id}:${step.prompt.length}`,
          );
        }
        .width('100%')
        .borderRadius(12)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.lineSubtle })
        .clip(true);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }

  @Builder
  private VersionLineDiff() {
    if (this.versionMatchedPending() !== undefined && this.wfFile?.text !== undefined) {
      Column({ space: 6 }) {
        Row({ space: 8 }) {
          Text(workflowVersionCopy(this.lang).fileChanges)
            .fontSize(12.5)
            .fontWeight(600)
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
          Text(`+${this.versionDiffStats().added}`)
            .fontSize(11.5)
            .fontWeight(600)
            .fontColor(this.palette.added);
          Text(`-${this.versionDiffStats().removed}`)
            .fontSize(11.5)
            .fontWeight(600)
            .fontColor(this.palette.removed);
        }
        .width('100%')
        .padding({ left: 4, right: 4 });

        Column({ space: 0 }) {
          if (this.versionDiffStats().added === 0 && this.versionDiffStats().removed === 0) {
            Text(workflowVersionCopy(this.lang).noDiff)
              .fontSize(12.5)
              .fontColor(this.palette.ink3)
              .padding(12);
          } else {
            ForEach(
              this.versionDiffLines(),
              (line: PlanDiffLine, idx: number) => {
                Row({ space: 6 }) {
                  Text(line.kind === 'added' ? '+' : (line.kind === 'removed' ? '-' : ' '))
                    .fontSize(11.5)
                    .fontFamily('monospace')
                    .fontColor(line.kind === 'added'
                      ? this.palette.added
                      : (line.kind === 'removed' ? this.palette.removed : this.palette.faint))
                    .width(12);
                  Text(line.text.length > 0 ? line.text : ' ')
                    .fontSize(11.5)
                    .lineHeight(17)
                    .fontFamily('monospace')
                    .fontColor(line.kind === 'added'
                      ? this.palette.added
                      : (line.kind === 'removed' ? this.palette.removed : this.palette.prose))
                    .layoutWeight(1);
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 2, bottom: 2 })
                .backgroundColor(line.kind === 'added'
                  ? this.palette.diffAdd
                  : (line.kind === 'removed' ? this.palette.diffDel : Color.Transparent))
                .alignItems(VerticalAlign.Top);
              },
              (line: PlanDiffLine, idx: number): string => `vdiff:${this.versionDiffPairKey()}:${idx}:${line.kind}:${line.text.slice(0, 20)}`,
            );
          }
        }
        .width('100%')
        .padding({ top: 6, bottom: 6 })
        .borderRadius(12)
        .backgroundColor(this.palette.codeBlock)
        .border({ width: 0.75, color: this.palette.lineSubtle });
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }

  /** Modal showing either current YAML / Approved Snapshot Diff OR staged new-version comparison. */
  @Builder
  private YamlDiffModal() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.closeFileModal(); } });

      Column({ space: 12 }) {
        Row({ space: 8 }) {
          Column({ space: 2 }) {
            Text(this.modalMode === 'version'
              ? this.versionModalTitle()
              : (this.wfFile?.entry.file ?? this.workflowId))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(this.palette.ink)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.modalMode === 'version' && this.versionModalSubtitle().length > 0) {
              Text(this.versionModalSubtitle())
                .fontSize(12)
                .fontColor(this.palette.ink3);
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          Text(workflowCopy(this.lang).close)
            .fontSize(14.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .onClick((): void => { this.closeFileModal(); });
        }
        .width('100%')
        .alignItems(VerticalAlign.Top);

        if (this.modalMode === 'version') {
          if (this.versionMatchedPending() !== undefined) {
            Row({ space: 8 }) {
              Row({ space: 3 }) {
                Text(workflowVersionCopy(this.lang).tabChanges)
                  .fontSize(12.5)
                  .fontWeight(this.yamlTab === 'changes' ? 600 : 500)
                  .fontColor(this.yamlTab === 'changes' ? this.palette.ink : this.palette.ink3)
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                  .borderRadius(8)
                  .backgroundColor(this.yamlTab === 'changes' ? this.palette.card : Color.Transparent)
                  .onClick((): void => { this.yamlTab = 'changes'; });

                Text(workflowVersionCopy(this.lang).tabFullNew)
                  .fontSize(12.5)
                  .fontWeight(this.yamlTab === 'full' ? 600 : 500)
                  .fontColor(this.yamlTab === 'full' ? this.palette.ink : this.palette.ink3)
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                  .borderRadius(8)
                  .backgroundColor(this.yamlTab === 'full' ? this.palette.card : Color.Transparent)
                  .onClick((): void => { this.yamlTab = 'full'; });
              }
              .padding(3)
              .borderRadius(11)
              .backgroundColor(this.palette.subtle);

              Column().layoutWeight(1);

              if (this.wfFile?.text !== undefined) {
                Text(`+${this.versionDiffStats().added}`)
                  .fontSize(12)
                  .fontWeight(600)
                  .fontColor(this.palette.added);
                Text(`-${this.versionDiffStats().removed}`)
                  .fontSize(12)
                  .fontWeight(600)
                  .fontColor(this.palette.removed);
              }
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);
          }

          Scroll() {
            Column({ space: 12 }) {
              if (this.versionNotice.length > 0) {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'alert-circle', iconSize: 15, tint: this.palette.warning });
                  Text(this.versionNotice)
                    .fontSize(12.5)
                    .lineHeight(18)
                    .fontColor(this.palette.warning)
                    .layoutWeight(1);
                }
                .width('100%')
                .padding(10)
                .borderRadius(10)
                .backgroundColor(this.palette.warningTint);
              }

              if (this.errorText.length > 0) {
                Column({ space: 8 }) {
                  Text(this.errorText)
                    .fontSize(12.5)
                    .fontColor(this.palette.danger)
                    .width('100%');
                  this.RetryFile();
                }
                .width('100%')
                .padding(10)
                .borderRadius(10)
                .backgroundColor(this.palette.dangerTint)
                .alignItems(HorizontalAlign.Start);
              }

              if (this.loadingFile && this.versionMatchedPending() === undefined) {
                Column() {
                  TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
                }
                .width('100%')
                .padding(24)
                .alignItems(HorizontalAlign.Center);
              } else {
                if (this.versionDecision().problems.length > 0) {
                  Column({ space: 6 }) {
                    Text(workflowCopy(this.lang).workflowProblemsSection)
                      .fontSize(12.5)
                      .fontWeight(600)
                      .fontColor(this.palette.danger);
                    ForEach(
                      this.versionDecision().problems,
                      (prob: WorkflowProblem, idx: number) => {
                        Row({ space: 8 }) {
                          YuyuIcon({ icon: 'alert-circle', iconSize: 14, tint: this.palette.danger });
                          Text(this.problemText(prob))
                            .fontSize(12.5)
                            .fontColor(this.palette.danger)
                            .layoutWeight(1);
                        }
                        .width('100%')
                        .padding(10)
                        .borderRadius(10)
                        .backgroundColor(this.palette.dangerTint);
                      },
                      (prob: WorkflowProblem, idx: number): string => `vprob:${this.versionDiffPairKey()}:${idx}:${prob.at}:${prob.message}`,
                    );
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                }

                if (this.versionDecision().unreadable) {
                  Column({ space: 8 }) {
                    Row({ space: 8 }) {
                      YuyuIcon({ icon: 'alert-circle', iconSize: 15, tint: this.palette.danger });
                      Text(this.versionDecision().incomplete
                        ? workflowVersionCopy(this.lang).incomplete
                        : workflowVersionCopy(this.lang).unreadable)
                        .fontSize(12.5)
                        .lineHeight(18)
                        .fontColor(this.palette.danger)
                        .layoutWeight(1);
                    }
                    .width('100%');
                    this.RetryFile();
                  }
                  .width('100%')
                  .padding(12)
                  .borderRadius(12)
                  .backgroundColor(this.palette.dangerTint)
                  .alignItems(HorizontalAlign.Start);
                }

                if (this.versionMatchedPending() !== undefined) {
                  if (this.yamlTab === 'changes') {
                    if (!this.versionDecision().unreadable) {
                      if (this.entry() !== undefined) {
                        Text(workflowPendingBannerBody(this.entry()!, this.versionMatchedPending()!, this.lang))
                          .fontSize(12.5)
                          .lineHeight(18)
                          .fontColor(this.palette.ink2)
                          .width('100%');
                      }
                      this.VersionDiffSummary();
                      this.VersionStepsSection();
                      this.VersionLineDiff();
                    }
                  } else {
                    Text(this.versionMatchedPending()!.text)
                      .fontSize(12)
                      .lineHeight(18)
                      .fontFamily('monospace')
                      .fontColor(this.palette.prose)
                      .width('100%')
                      .padding(12)
                      .borderRadius(12)
                      .backgroundColor(this.palette.codeBlock)
                      .border({ width: 0.75, color: this.palette.lineSubtle });
                  }
                }
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }
          .width('100%')
          .constraintSize({ maxHeight: 460 })
          .flexShrink(1)
          .scrollBar(BarState.Auto);

          if (this.versionEditNote().length > 0) {
            Text(this.versionEditNote())
              .fontSize(12)
              .lineHeight(17)
              .fontColor(this.palette.ink2)
              .width('100%');
          }

          Row({ space: 10 }) {
            Button({ type: ButtonType.Normal }) {
              Text(workflowVersionCopy(this.lang).later)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
            .constraintSize({ minHeight: 40, maxWidth: '42%' })
            .padding({ left: 16, right: 16, top: 8, bottom: 8 })
            .borderRadius(12)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => { this.closeFileModal(); });

            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.approving) {
                  TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 12 });
                } else {
                  YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.onFill });
                }
                Text(this.approving
                  ? workflowCopy(this.lang).workflowApproving
                  : (this.versionDecision().choosesVersion
                    ? workflowVersionCopy(this.lang).useNew
                    : workflowVersionCopy(this.lang).approveNew))
                  .flexShrink(1)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.onFill);
              }
            }
            .constraintSize({ minHeight: 40 })
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .layoutWeight(1)
            .borderRadius(12)
            .backgroundColor(this.versionDecision().canApprove ? this.palette.control : this.palette.disabled)
            .enabled(this.versionDecision().canApprove)
            .onClick((): void => { void this.handleApproveVersion(); });
          }
          .width('100%')
          .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1);
        } else {
          if (this.hasApprovedDiff()) {
            Row({ space: 8 }) {
              Row({ space: 3 }) {
                Text(workflowCopy(this.lang).workflowTabChanges)
                  .fontSize(12.5)
                  .fontWeight(this.yamlTab === 'changes' ? 600 : 500)
                  .fontColor(this.yamlTab === 'changes' ? this.palette.ink : this.palette.ink3)
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                  .borderRadius(8)
                  .backgroundColor(this.yamlTab === 'changes' ? this.palette.card : Color.Transparent)
                  .onClick((): void => { this.yamlTab = 'changes'; });

                Text(workflowCopy(this.lang).workflowTabFullFile)
                  .fontSize(12.5)
                  .fontWeight(this.yamlTab === 'full' ? 600 : 500)
                  .fontColor(this.yamlTab === 'full' ? this.palette.ink : this.palette.ink3)
                  .padding({ left: 12, right: 12, top: 6, bottom: 6 })
                  .borderRadius(8)
                  .backgroundColor(this.yamlTab === 'full' ? this.palette.card : Color.Transparent)
                  .onClick((): void => { this.yamlTab = 'full'; });
              }
              .padding(3)
              .borderRadius(11)
              .backgroundColor(this.palette.subtle);

              Column().layoutWeight(1);

              Text(`+${this.diffStats().added}`)
                .fontSize(12)
                .fontWeight(600)
                .fontColor(this.palette.added);
              Text(`-${this.diffStats().removed}`)
                .fontSize(12)
                .fontWeight(600)
                .fontColor(this.palette.removed);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);
          }

          Scroll() {
            if (this.yamlTab === 'changes' && this.hasApprovedDiff()) {
              if (this.diffStats().added === 0 && this.diffStats().removed === 0) {
                Text(workflowCopy(this.lang).workflowNoDiff)
                  .fontSize(13)
                  .fontColor(this.palette.ink3)
                  .padding(14);
              } else {
                Column({ space: 0 }) {
                  ForEach(
                    this.diffLines(),
                    (line: PlanDiffLine, idx: number) => {
                      Row({ space: 6 }) {
                        Text(line.kind === 'added' ? '+' : (line.kind === 'removed' ? '-' : ' '))
                          .fontSize(11.5)
                          .fontFamily('monospace')
                          .fontColor(line.kind === 'added'
                            ? this.palette.added
                            : (line.kind === 'removed' ? this.palette.removed : this.palette.faint))
                          .width(12);
                        Text(line.text.length > 0 ? line.text : ' ')
                          .fontSize(11.5)
                          .lineHeight(17)
                          .fontFamily('monospace')
                          .fontColor(line.kind === 'added'
                            ? this.palette.added
                            : (line.kind === 'removed' ? this.palette.removed : this.palette.prose))
                          .layoutWeight(1);
                      }
                      .width('100%')
                      .padding({ left: 10, right: 10, top: 2, bottom: 2 })
                      .backgroundColor(line.kind === 'added'
                        ? this.palette.diffAdd
                        : (line.kind === 'removed' ? this.palette.diffDel : Color.Transparent))
                      .alignItems(VerticalAlign.Top);
                    },
                    (line: PlanDiffLine, idx: number): string => `${this.wfFile?.approved?.hash ?? ''}:${this.wfFile?.entry.hash ?? ''}:${idx}:${line.kind}:${line.text.slice(0, 20)}`,
                  );
                }
                .width('100%')
                .padding({ top: 8, bottom: 8 });
              }
            } else {
              Text(this.wfFile?.text ?? '')
                .fontSize(12)
                .lineHeight(18)
                .fontFamily('monospace')
                .fontColor(this.palette.prose)
                .width('100%')
                .padding(12);
            }
          }
          .width('100%')
          .constraintSize({ maxHeight: 440 })
          .flexShrink(1)
          .borderRadius(12)
          .backgroundColor(this.palette.codeBlock)
          .border({ width: 0.75, color: this.palette.lineSubtle })
          .scrollBar(BarState.Auto);

          if (currentWorkflowApprovalHash(this.entry()) !== undefined) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                if (this.approving) {
                  TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 12 });
                } else {
                  YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.onFill });
                }
                Text(this.approving ? workflowCopy(this.lang).workflowApproving : workflowCopy(this.lang).workflowApprove)
                  .flexShrink(1)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.onFill);
              }
            }
            .constraintSize({ minHeight: 40 })
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .width('100%')
            .borderRadius(12)
            .backgroundColor(this.hostOnline() ? this.palette.control : this.palette.disabled)
            .enabled(this.hostOnline() && !this.approving)
            .onClick((): void => { void this.handleApprove(); });
          }
        }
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
  private RemoveConfirmModal() {
    Stack({ alignContent: Alignment.Center }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.cancelRemove(); } });

      Scroll() {
        Column({ space: 12 }) {
          Text(workflowCopy(this.lang).workflowDelete)
            .fontSize(scaledFont(16, this.store.textSizeIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink);
          Text(this.pendingBrokenTarget !== undefined
            ? brokenWorkflowRemoveConfirmText(this.lang)
            : workflowCopy(this.lang).workflowDeleteConfirm)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .lineHeight(scaledFont(19, this.store.textSizeIndex))
            .fontColor(this.palette.ink2);
          Row({ space: 10 }) {
            Button({ type: ButtonType.Normal }) {
              Text(workflowCopy(this.lang).cancel).fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink);
            }
            .constraintSize({ minHeight: 38 })
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .layoutWeight(1)
            .borderRadius(10)
            .backgroundColor(this.palette.subtle)
            .onClick((): void => { this.cancelRemove(); });

            Button({ type: ButtonType.Normal }) {
              Text(workflowCopy(this.lang).workflowDelete).fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600).fontColor('#FFFFFF');
            }
            .constraintSize({ minHeight: 38 })
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .layoutWeight(1)
            .borderRadius(10)
            .backgroundColor(this.palette.danger)
            .enabled(!this.removing)
            .onClick((): void => { void this.handleRemove(); });
          }
          .width('100%');
        }
        .width('100%')
        .padding(18)
        .alignItems(HorizontalAlign.Start);
      }
      .width('86%')
      .constraintSize({ maxHeight: '85%' })
      .borderRadius(16)
      .backgroundColor(this.palette.card);
    }
    .width('100%')
    .height('100%');
  }
}
