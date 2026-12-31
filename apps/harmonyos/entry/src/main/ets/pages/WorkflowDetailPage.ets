// Workflow detail screen with iOS PR #88 Approved Snapshot Unified Diff &
// tap-to-toggle relative/exact approval & change timestamps.
// Ported 1:1 from Kettu for iOS WorkflowPage.swift & WorkflowParts.swift.

import {
  diffPlanLines,
  displayWorkflowUsedTool,
  planDiffStats,
  wordedText,
  workflowAwaitsApproval,
  workflowEntryShownDescription,
  workflowEntryShownName,
  workflowStepDisplayName,
  workflowUsedToolKey,
  workflowUsedTools,
} from '@yuyu/kit';
import type {
  PlanDiffLine,
  PlanDiffStats,
  StepPick,
  WorkflowEntry,
  WorkflowFile,
  WorkflowProblem,
  WorkflowStep,
  WorkflowUsedTool,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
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
  brokenWorkflowRemoveUnconfirmedText,
  brokenWorkflowTargetFromEntry,
  canRemoveBrokenWorkflowEntry,
  isBrokenWorkflowEntry,
  removeBrokenWorkflowFile,
  unreadableWorkflowText,
  workflowLimitsText,
  workflowStepReviewText,
} from '../yuyu/YuyuWorkflowText';
import type { BrokenWorkflowTarget } from '../yuyu/YuyuWorkflowText';
import { YuyuIcon } from '../components/YuyuIcon';
import { StepPickSheet } from '../components/StepPickSheet';
import { TurnDots } from '../components/TurnDots';
import { marketplaceStrings } from '../theme/MarketplaceStrings';
import { BackArrow } from '../components/BackStep';
import { Scrim } from '../components/Scrim';

type YamlViewMode = 'changes' | 'full';

@Component
export struct WorkflowDetailPage {
  @ObjectLink @Watch('checkRemoveTarget') store: AppStore;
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
  @State yamlTab: YamlViewMode = 'full';
  @State pickingStep: WorkflowStep | undefined = undefined;
  @State approving: boolean = false;
  @State refreshingSource: boolean = false;
  @State confirmRemove: boolean = false;
  @State removing: boolean = false;
  @State removeUnsupported: boolean = false;
  @State togglingEnabled: boolean = false;
  @State errorText: string = '';
  private closed: boolean = false;
  private removeGuard?: () => boolean;
  private pendingBrokenTarget?: BrokenWorkflowTarget;

  aboutToAppear(): void {
    void this.loadFile();
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.cancelRemove();
  }

  private entry(): WorkflowEntry | undefined {
    if (this.wfFile !== undefined) return this.wfFile.entry;
    return this.store.workflowFor(this.hostId, this.workflowId);
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private async loadFile(): Promise<void> {
    this.loadingFile = true;
    this.errorText = '';
    try {
      const file = await this.store.readWorkflowFile(this.hostId, this.workflowId);
      if (file !== undefined) {
        this.wfFile = file;
        // PR #88: Changed workflows open directly on the unified diff against the approved snapshot!
        this.yamlTab = this.hasApprovedDiff() ? 'changes' : 'full';
      }
    } catch (e) {
      this.errorText = friendlyErrorWords(e, this.lang);
    } finally {
      this.loadingFile = false;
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

  private problemText(problem: WorkflowProblem): string {
    const text = wordedText(problem.hostMessage, problem.message, this.lang);
    return problem.at.length > 0 ? `${problem.at}: ${text}` : text;
  }

  private formatStamp(ms: number): string {
    return this.showExactTimes
      ? formatExactTimestamp(ms, this.lang)
      : formatRelativeTimestamp(ms, this.lang);
  }

  private canRemove(): boolean {
    const e = this.entry();
    if (this.closed || e === undefined || !this.hostOnline()) return false;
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

  private openRemoveConfirm(): void {
    const e = this.entry();
    if (this.removing || e === undefined || !this.canRemove()) return;
    if (!isBrokenWorkflowEntry(e)) {
      this.removeGuard = undefined;
      this.pendingBrokenTarget = undefined;
      this.confirmRemove = true;
      return;
    }
    const target = brokenWorkflowTargetFromEntry(e);
    if (target === undefined) return;
    const host = this.hostId;
    const pairing = this.store.hostPairingKey(host);
    let guard: () => boolean;
    try {
      guard = this.store.hostWriteGuard(host);
    } catch {
      return;
    }
    this.removeGuard = (): boolean => this.hostId === host && this.entry() === e && this.canRemove() &&
      guard() && this.store.hostPairingKey(host) === pairing;
    if (!this.removeGuard()) {
      this.cancelRemove();
      return;
    }
    this.pendingBrokenTarget = target;
    this.errorText = '';
    this.confirmRemove = true;
  }

  private canCheckUpdate(): boolean {
    const e = this.entry();
    return e !== undefined && e.origin?.kind === 'github' && this.hostOnline();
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
    if (e === undefined || this.approving || !this.hostOnline()) return;
    this.approving = true;
    this.errorText = '';
    try {
      const updated = await this.store.approveWorkflow(this.hostId, e.id, e.hash);
      if (this.wfFile !== undefined) {
        this.wfFile = { entry: updated, text: this.wfFile.text };
      }
      this.showFileModal = false;
    } catch (err) {
      this.errorText = friendlyErrorWords(err, this.lang);
    } finally {
      this.approving = false;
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

  private async handleRemove(): Promise<void> {
    const e = this.entry();
    if (e === undefined || this.removing || !this.canRemove()) {
      this.cancelRemove();
      return;
    }
    if (isBrokenWorkflowEntry(e)) {
      const current = this.removeGuard;
      const target = this.pendingBrokenTarget;
      if (!this.confirmRemove || current === undefined || target === undefined || !current()) {
        this.cancelRemove();
        return;
      }
      this.confirmRemove = false;
      this.removing = true;
      this.errorText = '';
      try {
        const result = await removeBrokenWorkflowFile(
          () => this.store.requireHostClient(this.hostId),
          target,
          current,
          (): string | undefined => this.store.hostById(this.hostId)?.version,
          (): void => { void this.store.refreshWorkflows(this.hostId); },
        );
        if (this.closed) return;
        if (result.outcome === 'removed') {
          this.onBack();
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
          this.errorText = brokenWorkflowRemoveUnconfirmedText(this.lang);
        } else if (result.outcome === 'failed') {
          this.errorText = brokenWorkflowRemoveUnconfirmedText(this.lang);
        }
      } finally {
        this.removeGuard = undefined;
        this.pendingBrokenTarget = undefined;
        this.removing = false;
      }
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
          .width(36)
          .height(36)
          .borderRadius(18)
          .backgroundColor(this.palette.subtle)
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
                YuyuIcon({ icon: 'more', iconSize: 18, tint: this.palette.ink });
              }
            }
            .width(36)
            .height(36)
            .backgroundColor(this.palette.subtle)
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
          this.DetailContent(this.entry()!);
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk);

      // Liquid-glass bottom bar (Approve / Remove / Start task)
      if (this.entry() !== undefined) {
        this.BottomBar(this.entry()!);
      }

      // Full-screen / sheet YAML & Unified Diff viewer
      if (this.showFileModal && this.wfFile !== undefined) {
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
            void this.store.pinWorkflowStep(this.hostId, e.id, target.id, pick)
              .then((updated: WorkflowEntry): void => {
                if (this.wfFile !== undefined) {
                  this.wfFile = { entry: updated, text: this.wfFile.text, approved: this.wfFile.approved };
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

  private async handleToggleEnabled(e: WorkflowEntry, nextOn: boolean): Promise<void> {
    if (this.togglingEnabled) return;
    this.togglingEnabled = true;
    this.errorText = '';
    try {
      await this.store.setWorkflowEnabled(this.hostId, e.id, nextOn);
      if (this.wfFile !== undefined) {
        const updatedEntry: WorkflowEntry = {
          id: e.id,
          hostId: e.hostId,
          source: e.source,
          workflow: e.workflow,
          name: e.name,
          problems: e.problems,
          approval: e.approval,
          hash: e.hash,
          origin: e.origin,
          file: e.file,
          addedAt: e.addedAt,
          approvedAt: e.approvedAt,
          changedAt: e.changedAt,
          enabled: nextOn,
          pins: e.pins,
        };
        this.wfFile = { entry: updatedEntry, text: this.wfFile.text, approved: this.wfFile.approved };
      }
    } catch (err) {
      this.errorText = friendlyErrorWords(err, this.lang);
    } finally {
      this.togglingEnabled = false;
    }
  }

  @Builder
  private DetailContent(e: WorkflowEntry) {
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

        // Head summary card
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            Text(workflowSourceLabel(e.source, this.lang))
              .fontSize(11.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .padding({ left: 8, right: 8, top: 3, bottom: 3 })
              .borderRadius(8)
              .backgroundColor(this.palette.subtle);

            Text(workflowApprovalLabel(e.approval, this.lang))
              .fontSize(11.5)
              .fontWeight(600)
              .fontColor(workflowAwaitsApproval(e) ? this.palette.att : this.palette.ok)
              .padding({ left: 8, right: 8, top: 3, bottom: 3 })
              .borderRadius(8)
              .backgroundColor(workflowAwaitsApproval(e) ? this.palette.attTint : this.palette.successTint);
          }
          .alignItems(VerticalAlign.Center);

          if ((workflowEntryShownDescription(e, this.lang) ?? '').length > 0) {
            Text(workflowEntryShownDescription(e, this.lang) ?? '')
              .fontSize(14)
              .lineHeight(20)
              .fontColor(this.palette.prose);
          }

          if (e.workflow !== undefined && workflowLimitsText(e.workflow, this.lang).length > 0) {
            Text(workflowLimitsText(e.workflow, this.lang))
              .fontSize(13)
              .fontColor(this.palette.ink2);
          }

          // Tap-to-toggle relative / exact approval & change timestamps (PR #88)
          if (e.approvedAt !== undefined || e.changedAt !== undefined) {
            Column({ space: 3 }) {
              if (e.approvedAt !== undefined) {
                Text(`${workflowCopy(this.lang).workflowApprovedLabel} ${this.formatStamp(e.approvedAt)}`)
                  .fontSize(12)
                  .fontColor(this.palette.ink3);
              }
              if (e.changedAt !== undefined) {
                Text(`${workflowCopy(this.lang).workflowChangedLabel} ${this.formatStamp(e.changedAt)}`)
                  .fontSize(12)
                  .fontWeight(e.approval === 'changed' ? FontWeight.Medium : FontWeight.Normal)
                  .fontColor(e.approval === 'changed' ? this.palette.warning : this.palette.ink3);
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

        // Turned on switch card (Kettu blue Toggle via workflows.setEnabled)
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

          Toggle({ type: ToggleType.Switch, isOn: e.enabled !== false })
            .selectedColor(this.palette.switchOn)
            .enabled(this.hostOnline() && !this.togglingEnabled)
            .onChange((isOn: boolean): void => {
              const cur = e.enabled !== false;
              if (isOn !== cur) {
                void this.handleToggleEnabled(e, isOn);
              }
            });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 12, bottom: 12 })
        .borderRadius(20)
        .backgroundColor(this.palette.card)
        .alignItems(VerticalAlign.Center);

        // Approval / Changed warning banner with direct "View changes" unified diff button (PR #88)
        if (workflowAwaitsApproval(e)) {
          Column({ space: 8 }) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'alert-circle', iconSize: 16, tint: this.palette.att });
              Text(e.approval === 'changed'
                ? workflowCopy(this.lang).approvalChangedBannerTitle
                : workflowCopy(this.lang).approvalNewBannerTitle)
                .fontSize(14)
                .fontWeight(600)
                .fontColor(this.palette.att)
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            Text(e.approval === 'changed'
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
                      .fontSize(13)
                      .fontWeight(600)
                      .fontColor(this.palette.control);
                    if (this.hasApprovedDiff()) {
                      Text(`+${this.diffStats().added} -${this.diffStats().removed}`)
                        .fontSize(11.5)
                        .fontColor(this.palette.ink3);
                    }
                  }
                }
                .height(34)
                .padding({ left: 12, right: 12 })
                .borderRadius(10)
                .backgroundColor(this.palette.card)
                .onClick((): void => {
                  this.yamlTab = this.hasApprovedDiff() ? 'changes' : 'full';
                  this.showFileModal = true;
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
            this.yamlTab = 'full';
            this.showFileModal = true;
          });
        }

        // Problems section if any
        if (e.problems.length > 0 || isBrokenWorkflowEntry(e)) {
          Column({ space: 6 }) {
            Text(workflowCopy(this.lang).workflowProblemsSection)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.danger)
              .padding({ left: 4 });

            if (isBrokenWorkflowEntry(e)) {
              Text(unreadableWorkflowText(this.lang))
                .fontSize(12.5)
                .fontColor(this.palette.danger)
                .padding({ left: 4 });
            }

            ForEach(
              e.problems,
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
        if (e.workflow !== undefined && e.workflow.steps.length > 0) {
          Column({ space: 8 }) {
            Text(workflowCopy(this.lang).workflowStepsSection)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            Column({ space: 0 }) {
              ForEach(
                e.workflow.steps,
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
                        Text(workflowStepDisplayName(e.workflow!, step.id, this.lang))
                          .fontSize(14)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink);
                        Text(this.pinLabelFor(step))
                          .fontSize(12)
                          .fontColor(e.pins[step.id] !== undefined ? this.palette.control : this.palette.ink3);
                        if (workflowStepReviewText(e, step, this.lang).length > 0) {
                          Text(workflowStepReviewText(e, step, this.lang))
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
                (step: WorkflowStep): string => `${e.hash}:${e.approval}:${step.id}:${e.pins[step.id]?.agentId ?? ''}:${e.pins[step.id]?.model ?? ''}`,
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
        if (e.workflow !== undefined && workflowUsedTools(e.workflow).length > 0) {
          Column({ space: 8 }) {
            Text(workflowCopy(this.lang).workflowToolsSection)
              .fontSize(12.5)
              .fontWeight(600)
              .fontColor(this.palette.ink3)
              .padding({ left: 4 });

            Flex({ wrap: FlexWrap.Wrap }) {
              ForEach(
                workflowUsedTools(e.workflow),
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
      .padding({ left: 16, right: 16, top: 14, bottom: this.bottomInset + 96 })
      .alignItems(HorizontalAlign.Start);
    }
    .align(Alignment.Top)
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring);
  }

  @Builder
  private BottomBar(e: WorkflowEntry) {
    Column() {
      Row({ space: 8 }) {
        if (this.canRemove()) {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).workflowDelete)
              .fontSize(14)
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.danger);
          }
          .height(40)
          .padding({ left: 16, right: 16 })
          .borderRadius(12)
          .backgroundColor(this.palette.dangerTint)
          .onClick((): void => { this.openRemoveConfirm(); });
        }

        if (workflowAwaitsApproval(e)) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.approving) {
                TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 12 });
              } else {
                YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.onFill });
              }
              Text(this.approving ? workflowCopy(this.lang).workflowApproving : workflowCopy(this.lang).workflowApprove)
                .fontSize(14)
                .fontWeight(600)
                .fontColor(this.palette.onFill);
            }
          }
          .height(40)
          .layoutWeight(1)
          .borderRadius(12)
          .backgroundColor(this.palette.control)
          .enabled(this.hostOnline() && !this.approving)
          .onClick((): void => { void this.handleApprove(); });
        } else if (this.onStartTask !== undefined && e.problems.length === 0) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'play', iconSize: 14, tint: this.hostOnline() ? this.palette.onFill : '#FFFFFF' });
              Text(workflowCopy(this.lang).workflowRunNow)
                .fontSize(14)
                .fontWeight(600)
                .fontColor(this.hostOnline() ? this.palette.onFill : '#FFFFFF');
            }
          }
          .height(40)
          .layoutWeight(1)
          .borderRadius(12)
          .backgroundColor(this.hostOnline() ? this.palette.control : this.palette.disabled)
          .enabled(this.hostOnline())
          .onClick((): void => {
            if (this.onStartTask !== undefined) this.onStartTask(this.hostId, e.id);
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
    .padding({ left: 14, right: 14, bottom: this.bottomInset + 10 });
  }

  /** Modal showing Unified Diff against Approved Snapshot (`Changes`) + `Full file` toggle (iOS PR #88). */
  @Builder
  private YamlDiffModal() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: this.palette.scrim, onBack: (): void => { this.showFileModal = false; } });

      Column({ space: 12 }) {
        Row({ space: 8 }) {
          Text(this.wfFile?.entry.file ?? this.workflowId)
            .fontSize(15)
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);

          Text(workflowCopy(this.lang).close)
            .fontSize(14.5)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .onClick((): void => { this.showFileModal = false; });
        }
        .width('100%');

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
                  (line: PlanDiffLine, idx: number): string => `${idx}:${line.kind}:${line.text.slice(0, 20)}`,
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
        .borderRadius(12)
        .backgroundColor(this.palette.codeBlock)
        .border({ width: 0.75, color: this.palette.lineSubtle })
        .scrollBar(BarState.Auto);

        if (this.entry() !== undefined && workflowAwaitsApproval(this.entry()!)) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              if (this.approving) {
                TurnDots({ phase: 'chase', color: this.palette.onFill, dotGridSize: 12 });
              } else {
                YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.onFill });
              }
              Text(this.approving ? workflowCopy(this.lang).workflowApproving : workflowCopy(this.lang).workflowApprove)
                .fontSize(14)
                .fontWeight(600)
                .fontColor(this.palette.onFill);
            }
          }
          .height(40)
          .width('100%')
          .borderRadius(12)
          .backgroundColor(this.palette.control)
          .enabled(this.hostOnline() && !this.approving)
          .onClick((): void => { void this.handleApprove(); });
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

      Column({ space: 12 }) {
        Text(workflowCopy(this.lang).workflowDelete)
          .fontSize(16)
          .fontWeight(600)
          .fontColor(this.palette.ink);
        Text(workflowCopy(this.lang).workflowDeleteConfirm)
          .fontSize(13.5)
          .lineHeight(19)
          .fontColor(this.palette.ink2);
        Row({ space: 10 }) {
          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).cancel).fontSize(14).fontColor(this.palette.ink);
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.cancelRemove(); });

          Button({ type: ButtonType.Normal }) {
            Text(workflowCopy(this.lang).workflowDelete).fontSize(14).fontWeight(600).fontColor('#FFFFFF');
          }
          .height(38)
          .layoutWeight(1)
          .borderRadius(10)
          .backgroundColor(this.palette.danger)
          .enabled(!this.removing)
          .onClick((): void => { void this.handleRemove(); });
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
