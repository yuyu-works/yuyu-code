
import {
  AnswerPause,
  sshAccessHasProduction,
  sshExecCountNodes,
  sshExecNodePreview,
  sshExecRemainingCount,
  sshLeaseIsActive,
  SIGHT_STEPS,
  targetInSight,
  TargetSight,
  targetSightKey,
  foldedAllowStep,
  listHasHidden,
  textAllowStep,
  textShownWhole,
  visibleInlineText,
  visibleText,
} from '@yuyu/kit';
import type {
  AllowStep,
  SshAccessDecision,
  SshAccessEntry,
  SshAccessLease,
  SshAlertEntry,
  SshEntryTarget,
  SshExecDecision,
  SshExecEntry,
  SshExecNodeCounts,
  SshExecNodeOutcome,
  SshHighRiskMatch,
  SshLeaseDurationMinutes,
  SshRolloutDecision,
  ThreadEntry,
} from '@yuyu/kit';
import { HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import { resolveProtectedPalette } from '../theme/Palette';
import { ownAnswers } from '../state/HostSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import {
  sshAccessSubtitle,
  sshCanaryAbortText,
  sshCanaryContinueText,
  sshDurationLabel,
  sshExecHeading,
  sshLevelLabel,
  sshSessionStrings,
  sshShowMoreTargetsText,
} from '../theme/SshSessionStrings';
import { requestStrings } from '../theme/RequestStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { ANSWER_WAIT_OPACITY } from './AnswerSwitch';
import { copyPlainText } from './BotV2Parts';
import { YuyuIcon } from './YuyuIcon';
import { ExpandableCode } from './PermissionTargetBox';
import { RequestWaitingFooter } from './RequestCardParts';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';

const ACCESS_COLLAPSED_TARGETS: number = 5;
const EXEC_COLLAPSED_TARGETS: number = 6;
const LEASE_DURATIONS: SshLeaseDurationMinutes[] = [15, 30, 0];

function joinHighRiskLabels(matches: SshHighRiskMatch[]): string {
  const parts: string[] = [];
  for (let i = 0; i < matches.length; i++) {
    if (matches[i].label.length > 0) parts.push(matches[i].label);
  }
  return parts.join(' · ');
}

function formatAccessSettledSummary(entry: SshAccessEntry, lang: AppLanguage): string {
  const s = sshSessionStrings(lang);
  const count = entry.targets.length;
  const out = entry.outcome;
  if (out === null) return '';
  if (out.kind === 'granted') {
    if (out.revoked === true) {
      const tpl = count === 1 ? s.accessSettledRevokedOne : s.accessSettledRevokedMany;
      return tpl.replace('{count}', String(count));
    }
    const level = sshLevelLabel(out.level ?? entry.requestedLevel, lang);
    const duration = sshDurationLabel(out.durationMinutes ?? entry.defaultDurationMinutes, lang);
    const tpl = count === 1 ? s.accessSettledGrantedOne : s.accessSettledGrantedMany;
    return tpl
      .replace('{count}', String(count))
      .replace('{level}', level)
      .replace('{duration}', duration);
  }
  if (out.kind === 'denied') {
    const tpl = count === 1 ? s.accessSettledDeniedOne : s.accessSettledDeniedMany;
    return tpl.replace('{count}', String(count));
  }
  if (out.kind === 'expired') return s.accessSettledTimeout;
  return s.accessSettledCancelled;
}

function formatExecPrimaryLabel(
  entry: SshExecEntry,
  useCanary: boolean,
  canaryAlias: string,
  lang: AppLanguage,
): string {
  const s = sshSessionStrings(lang);
  if (entry.targets.length >= 2 && useCanary) {
    const alias = canaryAlias.length > 0 ? canaryAlias : (entry.targets[0]?.alias ?? '');
    return s.execRunCanary.replace('{alias}', alias);
  }
  if (entry.targets.length > 1) {
    return s.execRunAll.replace('{count}', String(entry.targets.length));
  }
  return s.execRunOne;
}

function formatExecSettledSummary(entry: SshExecEntry, counts: SshExecNodeCounts, lang: AppLanguage): string {
  const s = sshSessionStrings(lang);
  const out = entry.outcome;
  if (out === null) return s.execSettledCancelled;
  if (out.kind === 'done') {
    if (counts.failed === 0) {
      const tpl = counts.succeeded === 1 ? s.execSettledOkOne : s.execSettledOkMany;
      return tpl.replace('{count}', String(counts.succeeded));
    }
    return s.execSettledPartial
      .replace('{succeeded}', String(counts.succeeded))
      .replace('{failed}', String(counts.failed));
  }
  if (out.kind === 'stopped_on_error') {
    return s.execSettledCircuitBroken
      .replace('{succeeded}', String(counts.succeeded))
      .replace('{failed}', String(counts.failed))
      .replace('{skipped}', String(counts.skipped));
  }
  if (out.kind === 'canary_stopped') return s.execSettledAbortedCanary;
  if (out.kind === 'denied') return s.execSettledDenied;
  if (out.kind === 'expired') return s.execSettledTimeout;
  return s.execSettledCancelled;
}

function initialCanaryAlias(entry: SshExecEntry): string {
  if (entry.canaryTargetAlias.length > 0) return entry.canaryTargetAlias;
  return entry.targets.length > 0 ? entry.targets[0].alias : '';
}

// ============================================================================
// ============================================================================

@Component
struct SshTargetChip {
  @Prop target: SshEntryTarget;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private isProd(): boolean {
    return this.target.tier === 'production';
  }

  build() {
    Row({ space: 4 }) {
      Text(visibleText(this.target.alias))
        .fontSize(scaledFont(11.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink)
        .maxLines(1);

      if (this.isProd()) {
        Text(sshSessionStrings(this.lang).prodBadge)
          .fontSize(scaledFont(9.5, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.dangerStrong)
          .padding({ left: 4, right: 4, top: 1, bottom: 1 })
          .borderRadius(4)
          .backgroundColor(this.palette.dangerTint);
      }

      if (this.target.endpoint.length > 0) {
        Text(visibleText(this.target.endpoint))
          .fontSize(scaledFont(11, this.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }

      if (this.target.jumpAlias !== undefined && this.target.jumpAlias.length > 0) {
        Text(sshSessionStrings(this.lang).viaJump.replace('{jump}', visibleText(this.target.jumpAlias)))
          .fontSize(scaledFont(10.5, this.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1);
      }
    }
    .padding({ left: 8, right: 8, top: 4, bottom: 4 })
    .margin({ right: 6, bottom: 6 })
    .borderRadius(8)
    .backgroundColor(this.isProd() ? this.palette.dangerTint : this.palette.subtle)
    .border({
      width: 0.75,
      color: this.isProd() ? this.palette.dangerBorder : this.palette.lineSubtle,
    })
    .alignItems(VerticalAlign.Center);
  }
}

/** Names the command of an SSH request for the buttons at the bottom of its session. */
function sshSightKey(entry: SshExecEntry): string {
  const row: ThreadEntry = { id: entry.id, kind: 'ssh_exec', createdAt: 0, sshExec: entry };
  return targetSightKey(row);
}

/** What Run does at the bottom of a session: it always stands there, and a tap opens a cut command first. */
function sshDockStep(entry: SshExecEntry, open: boolean, inSheet: boolean): AllowStep {
  return textAllowStep(entry.command, open, !inSheet && targetInSight(sshSightKey(entry)));
}

@Component
struct SshCommandBox {
  @Prop @Watch('syncSight') command: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop compact: boolean = false;
  @Prop @Watch('syncSight') open: boolean = false;
  /** Set by the card in the thread, which the buttons at the bottom need to know in sight. */
  @Prop @Watch('syncSight') sightKey: string = '';
  private sight: TargetSight = new TargetSight();
  onOpenChange: (open: boolean) => void = () => {};

  aboutToDisappear(): void {
    this.sight.forget();
  }

  syncSight(): void {
    if (this.sightKey.length > 0) {
      this.sight.sync(this.sightKey, textShownWhole(this.command, this.open));
    } else {
      this.sight.forget();
    }
  }

  private copy(): void {
    copyPlainText(this.command, sshSessionStrings(this.lang).execCopied);
  }

  build() {
    Row({ space: 8 }) {
      Scroll() {
        ExpandableCode({
          content: this.command,
          open: this.open,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.textSizeIndex,
          onOpenChange: (open: boolean): void => this.onOpenChange(open),
        });
      }
      .align(Alignment.Top)
      .scrollable(ScrollDirection.Vertical)
      .scrollBar(BarState.Auto)
      .constraintSize({ maxHeight: this.compact ? 150 : 240 })
      .layoutWeight(1);

      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'copy', iconSize: 14, tint: this.palette.ink3 });
      }
      .width(26)
      .height(26)
      .borderRadius(7)
      .backgroundColor(this.palette.subtle)
      .accessibilityText(sshSessionStrings(this.lang).execCopyCommand)
      .onClick((): void => { this.copy(); });
    }
    .width('100%')
    .padding({ left: 10, right: 8, top: 8, bottom: 8 })
    .borderRadius(10)
    .backgroundColor(this.palette.codeBlock)
    .border({ width: 0.5, color: this.palette.lineSubtle })
    .alignItems(VerticalAlign.Top)
    .onAreaChange((_old: Area, next: Area): void => {
      if (this.sightKey.length > 0) this.sight.setCardHeight(Number(next.height));
    })
    .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => {
      if (this.sightKey.length > 0) this.sight.report(this.sightKey, part, textShownWhole(this.command, this.open));
    });
  }
}

@Component
struct SshExecNodeRow {
  @Prop item: SshExecNodeOutcome;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private isOk(): boolean {
    return this.item.status === 'ok';
  }

  private isSkipped(): boolean {
    return this.item.status === 'skipped' || this.item.status === 'cancelled';
  }

  private badgeText(): string {
    const s = sshSessionStrings(this.lang);
    if (this.isOk()) {
      return s.nodeStatusOk.replace('{code}', String(this.item.exitCode ?? 0));
    }
    if (this.isSkipped()) {
      return s.nodeStatusSkipped;
    }
    const codeText = this.item.exitCode !== null ? String(this.item.exitCode) : 'err';
    return s.nodeStatusFailed.replace('{code}', codeText);
  }

  private previewText(): string {
    return sshExecNodePreview(this.item);
  }

  build() {
    Column({ space: 6 }) {
      Row({ space: 6 }) {
        Text(this.item.alias)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        Text(this.badgeText())
          .fontSize(scaledFont(10.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.isOk() ? this.palette.ok
            : (this.isSkipped() ? this.palette.ink3 : this.palette.dangerStrong))
          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
          .borderRadius(5)
          .backgroundColor(this.isOk() ? this.palette.successTint
            : (this.isSkipped() ? this.palette.subtle : this.palette.dangerTint));

        Blank();

        Text(`${this.item.durationMs} ms`)
          .fontSize(scaledFont(11, this.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink3);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.previewText().length > 0) {
        Scroll() {
          Text(this.previewText())
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink2)
            .lineHeight(scaledFont(16.5, this.textSizeIndex))
            .width('100%');
        }
        .scrollable(ScrollDirection.Vertical)
        .scrollBar(BarState.Auto)
        .constraintSize({ maxHeight: 112 })
        .width('100%')
        .padding(8)
        .borderRadius(8)
        .backgroundColor(this.palette.codeBlock);
      }
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
    .borderRadius(10)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.lineSubtle })
    .alignItems(HorizontalAlign.Start);
  }
}

// ============================================================================
// ============================================================================

@Component
export struct SshAccessCard {
  @ObjectLink store: AppStore;
  @Prop fullSessionId: string = '';
  @Prop hostId: string = '';
  @Prop hostName: string = '';
  @Prop agentName: string = '';
  @Prop @Watch('onEntryChanged') entry: SshAccessEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  @State selectedDuration: SshLeaseDurationMinutes = 30;
  @State targetsExpanded: boolean = false;
  @State settledExpanded: boolean = false;
  @State busy: boolean = false;
  @State revoking: boolean = false;
  @State actionError: string = '';
  private lastEntryId: string = '';

  aboutToAppear(): void {
    this.syncFromEntry();
  }

  onEntryChanged(): void {
    this.syncFromEntry();
  }

  private syncFromEntry(): void {
    if (this.entry.id !== this.lastEntryId) {
      this.lastEntryId = this.entry.id;
      this.selectedDuration = this.entry.defaultDurationMinutes;
      this.targetsExpanded = false;
      this.settledExpanded = false;
      this.actionError = '';
      this.busy = false;
      this.revoking = false;
    }
    if (this.entry.outcome !== null && this.entry.outcome.kind === 'granted' && this.entry.outcome.revoked !== true) {
      this.store.ensureSshLeasesLoaded(this.hostId);
    }
  }

  private hasProduction(): boolean {
    return sshAccessHasProduction(this.entry);
  }

  private shownTargets(): SshEntryTarget[] {
    if (this.targetsExpanded || this.entry.targets.length <= ACCESS_COLLAPSED_TARGETS) {
      return this.entry.targets;
    }
    return this.entry.targets.slice(0, ACCESS_COLLAPSED_TARGETS);
  }

  private hiddenTargetCount(): number {
    return Math.max(0, this.entry.targets.length - this.shownTargets().length);
  }

  private allowStep(): AllowStep {
    return foldedAllowStep('now', listHasHidden(this.entry.targets.length, ACCESS_COLLAPSED_TARGETS, this.targetsExpanded));
  }

  private activeLeaseId(): string | undefined {
    const out = this.entry.outcome;
    if (out === null || out.kind !== 'granted' || out.revoked === true) return undefined;
    return out.leaseId;
  }

  private isLeaseStillActive(): boolean {
    const leaseId = this.activeLeaseId();
    if (leaseId === undefined || leaseId.length === 0) return false;
    const leases: SshAccessLease[] = this.store.sshLeasesByHost[this.hostId] ?? [];
    return sshLeaseIsActive(leases, leaseId);
  }

  private async submit(decision: SshAccessDecision): Promise<void> {
    if (this.busy || !this.online) return;
    this.busy = true;
    this.actionError = '';
    try {
      await this.store.answerSshAccess(
        this.fullSessionId,
        this.entry.id,
        decision,
        decision === 'deny' ? undefined : this.selectedDuration,
      );
    } catch (error) {
      this.actionError = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async handleRevoke(): Promise<void> {
    const leaseId = this.activeLeaseId();
    if (leaseId === undefined || this.revoking || !this.online) return;
    this.revoking = true;
    try {
      await this.store.revokeSshLease(this.hostId, leaseId);
      showAppToast(sshSessionStrings(this.lang).accessRevokedToast, '', undefined, 'shield-check', 2.5);
    } catch (error) {
      showAppToast((error as Error).message, '', undefined, 'alert-circle', 3.0);
    } finally {
      this.revoking = false;
    }
  }

  private settledOk(): boolean {
    const out = this.entry.outcome;
    return out !== null && out.kind === 'granted' && out.revoked !== true;
  }

  build() {
    if (this.entry.outcome !== null) {
      Column({ space: 6 }) {
        Row({ space: 7 }) {
          YuyuIcon({
            icon: this.settledOk() ? 'check-circle' : 'x-circle',
            iconSize: 14,
            tint: this.settledOk() ? this.palette.ok : this.palette.threadFaint,
          });

          Row({ space: 4 }) {
            Text(formatAccessSettledSummary(this.entry, this.lang))
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontColor(this.palette.threadMuted)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);

            if (this.entry.device !== undefined && this.entry.device.name.length > 0) {
              Text(`· ${sshSessionStrings(this.lang).approvedFrom.replace('{device}', this.entry.device.name)}`)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.palette.threadFaint)
                .maxLines(1);
            }
          }
          .layoutWeight(1)
          .alignItems(VerticalAlign.Center);

          if (this.entry.targets.length > 0) {
            YuyuIcon({
              icon: this.settledExpanded ? 'chevron-down' : 'chevron-right',
              iconSize: 12,
              tint: this.palette.threadFaint,
            });
          }

          if (this.isLeaseStillActive()) {
            Text(sshSessionStrings(this.lang).accessRevoke)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong)
              .opacity(this.revoking || !this.online ? 0.45 : 1)
              .padding({ left: 8, right: 8, top: 4, bottom: 4 })
              .borderRadius(8)
              .backgroundColor(this.palette.dangerTint)
              .onClick((): void => { void this.handleRevoke(); });
          }
        }
        .width('100%')
        .constraintSize({ minHeight: 28 })
        .alignItems(VerticalAlign.Center)
        .onClick((): void => {
          if (this.entry.targets.length > 0) {
            this.settledExpanded = !this.settledExpanded;
          }
        });

        if (this.settledExpanded && this.entry.targets.length > 0) {
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(this.entry.targets, (target: SshEntryTarget) => {
              Text(visibleText(target.endpoint.length > 0 ? `${target.alias} (${target.endpoint})` : target.alias))
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2)
                .padding({ left: 7, right: 7, top: 3, bottom: 3 })
                .margin({ right: 6, bottom: 6 })
                .borderRadius(6)
                .backgroundColor(this.palette.subtle);
            }, (target: SshEntryTarget): string => target.id);
          }
          .width('100%')
          .padding({ left: 20 });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    } else {
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: 'server',
              iconSize: 15,
              tint: this.hasProduction() ? this.approvalPalette().dangerStrong : this.approvalPalette().ink,
            });
          }
          .width(30)
          .height(30)
          .borderRadius(9)
          .backgroundColor(this.hasProduction() ? this.approvalPalette().dangerTint : this.approvalPalette().subtle);

          Column({ space: 3 }) {
            Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
              Text(sshSessionStrings(this.lang).accessTitle.replace('{agent}', this.agentName.length > 0 ? this.agentName : 'Agent'))
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink)
                .margin({ right: 6, bottom: 2 });

              Text(sshLevelLabel(this.entry.requestedLevel, this.lang))
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.entry.requestedLevel === 'exec' ? this.approvalPalette().warning : this.approvalPalette().ink2)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .margin({ right: 6, bottom: 2 })
                .borderRadius(6)
                .backgroundColor(this.entry.requestedLevel === 'exec' ? this.approvalPalette().warningTint : this.approvalPalette().subtle);

              if (this.entry.groupLabel !== undefined && this.entry.groupLabel.length > 0) {
                Text(visibleText(this.entry.groupLabel))
                  .fontSize(scaledFont(11, this.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.approvalPalette().ink2)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .margin({ bottom: 2 })
                  .borderRadius(6)
                  .backgroundColor(this.approvalPalette().subtle);
              }
            }
            .width('100%');

            Text(sshAccessSubtitle(this.entry.targets.length, this.hostName, this.lang))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 12, bottom: 10 })
        .alignItems(VerticalAlign.Top);

        Divider().strokeWidth(0.5).color(this.approvalPalette().lineSubtle);

        Column({ space: 10 }) {
          if (this.entry.targets.length > 0) {
            Column({ space: 4 }) {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(this.shownTargets(), (target: SshEntryTarget) => {
                  SshTargetChip({
                    target,
                    palette: this.approvalPalette(),
                    lang: this.lang,
                    textSizeIndex: this.textSizeIndex,
                  });
                }, (target: SshEntryTarget): string => target.id);
              }
              .width('100%');

              if (this.entry.targets.length > ACCESS_COLLAPSED_TARGETS) {
                Row({ space: 4 }) {
                  YuyuIcon({
                    icon: this.targetsExpanded ? 'chevron-up' : 'chevron-down',
                    iconSize: 12,
                    tint: this.approvalPalette().control,
                  });
                  Text(this.targetsExpanded
                    ? sshSessionStrings(this.lang).collapseTargets
                    : sshShowMoreTargetsText(this.hiddenTargetCount(), this.lang))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.approvalPalette().control);
                }
                .padding({ top: 2, bottom: 2 })
                .onClick((): void => { this.targetsExpanded = !this.targetsExpanded; });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          if (this.entry.reason.length > 0) {
            Row({ space: 8 }) {
              Column()
                .width(2)
                .constraintSize({ minHeight: 16 })
                .backgroundColor(this.approvalPalette().lineStrong)
                .borderRadius(1);
              Text(visibleText(this.entry.reason))
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontColor(this.approvalPalette().ink2)
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Top);
          }

          if (this.hasProduction()) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'shield', iconSize: 15, tint: this.approvalPalette().dangerStrong });
              Text(sshSessionStrings(this.lang).accessProdNotice)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.approvalPalette().dangerStrong)
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .borderRadius(10)
            .backgroundColor(this.approvalPalette().dangerTint)
            .border({ width: 0.75, color: this.approvalPalette().dangerBorder })
            .alignItems(VerticalAlign.Top);
          }

          if (this.actionError.length > 0) {
            Text(this.actionError)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.approvalPalette().danger)
              .width('100%');
          }

          if (!this.answersInDock) {
            Column({ space: 6 }) {
              Text(sshSessionStrings(this.lang).accessDurationLabel)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.approvalPalette().ink3);

              Row({ space: 4 }) {
                ForEach(LEASE_DURATIONS, (dur: SshLeaseDurationMinutes) => {
                  Text(sshDurationLabel(dur, this.lang))
                    .layoutWeight(1)
                    .textAlign(TextAlign.Center)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontWeight(this.selectedDuration === dur ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.selectedDuration === dur ? this.approvalPalette().ink : this.approvalPalette().ink3)
                    .padding({ top: 6, bottom: 6 })
                    .borderRadius(8)
                    .backgroundColor(this.selectedDuration === dur ? this.approvalPalette().card : Color.Transparent)
                    .onClick((): void => { this.selectedDuration = dur; });
                }, (dur: SshLeaseDurationMinutes): string => String(dur));
              }
              .width('100%')
              .padding(3)
              .borderRadius(10)
              .backgroundColor(this.approvalPalette().subtle);
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);

            Column({ space: 7 }) {
              Button(this.allowStep() === 'now'
                ? sshSessionStrings(this.lang).accessAllow
                : requestStrings(this.lang).targetOpen)
                .width('100%')
                .height(40)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().primaryInk)
                .backgroundColor(this.approvalPalette().primaryBg)
                .borderRadius(11)
                .enabled(this.online && !this.busy)
                .onClick((): void => {
                  if (this.allowStep() !== 'now') {
                    this.targetsExpanded = true;
                    return;
                  }
                  void this.submit('allow');
                });

              Row({ space: 8 }) {
                if (this.entry.requestedLevel === 'exec' && this.allowStep() === 'now') {
                  Button() {
                    Row({ space: 5 }) {
                      YuyuIcon({ icon: 'eye', iconSize: 14, tint: this.approvalPalette().ink });
                      Text(sshSessionStrings(this.lang).accessAllowReadOnly)
                        .fontSize(scaledFont(13, this.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.approvalPalette().ink)
                        .maxLines(1);
                    }
                  }
                    .layoutWeight(1)
                    .height(36)
                    .backgroundColor(this.approvalPalette().subtle)
                    .border({ width: 0.5, color: this.approvalPalette().line })
                    .borderRadius(10)
                    .enabled(this.online && !this.busy)
                    .onClick((): void => {
                      if (this.allowStep() !== 'now') {
                        this.targetsExpanded = true;
                        return;
                      }
                      void this.submit('allow_readonly');
                    });
                }

                Button(sshSessionStrings(this.lang).accessDeny)
                  .layoutWeight(1)
                  .height(36)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().dangerStrong)
                  .backgroundColor(this.approvalPalette().card)
                  .border({ width: 0.5, color: this.approvalPalette().line })
                  .borderRadius(10)
                  .enabled(this.online && !this.busy)
                  .onClick((): void => { void this.submit('deny'); });
              }
              .width('100%');
            }
            .width('100%');
          }
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 10, bottom: this.answersInDock ? 4 : 12 })
        .alignItems(HorizontalAlign.Start);

        if (this.answersInDock) {
          RequestWaitingFooter({
            expiresAt: this.entry.expiresAt,
            clockOffset: this.store.onPhoneClock(this.hostId, 0),
            closes: true,
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .borderRadius(16)
      .backgroundColor(this.approvalPalette().card)
      .border({
        width: 1,
        color: this.hasProduction() ? this.approvalPalette().dangerBorder : this.approvalPalette().attRing,
      });
    }
  }
}

// ============================================================================
// ============================================================================

@Component
export struct SshExecCard {
  @ObjectLink store: AppStore;
  @Prop fullSessionId: string = '';
  @Prop hostName: string = '';
  @Prop agentName: string = '';
  @Prop @Watch('onEntryChanged') entry: SshExecEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop clockOffset: number = 0;

  @State useCanary: boolean = false;
  @State canaryAlias: string = '';
  @State targetsExpanded: boolean = false;
  @State settledExpanded: boolean = false;
  @State openedCommand: string = '';
  @State busy: boolean = false;
  @State actionError: string = '';
  @State answersWait: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  private lastEntryKey: string = '';
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
  });

  aboutToAppear(): void {
    this.pause.setActive(this.hostForeground);
    this.syncFromEntry();
  }

  aboutToDisappear(): void {
    this.pause.dispose();
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
  }

  onEntryChanged(): void {
    this.syncFromEntry();
  }

  private syncFromEntry(): void {
    const key = `${this.entry.id}:${this.entry.phase}`;
    if (key !== this.lastEntryKey) {
      const sameEntry = this.lastEntryKey.startsWith(`${this.entry.id}:`);
      this.lastEntryKey = key;
      this.busy = false;
      this.actionError = '';
      if (!sameEntry) {
        this.useCanary = this.entry.targets.length >= 2 && this.entry.defaultCanary;
        this.canaryAlias = initialCanaryAlias(this.entry);
        this.targetsExpanded = false;
        this.settledExpanded = false;
      }
    }
  }

  private commandOpen(): boolean {
    return this.openedCommand.length > 0 && this.openedCommand === this.entry.command;
  }

  private setCommandOpen(open: boolean): void {
    const wasOpen = this.commandOpen();
    this.openedCommand = open ? this.entry.command : '';
    if (open && !wasOpen) this.pause.reveal();
  }

  /** Run is offered only while the whole command can be read. */
  private commandShownWhole(): boolean {
    return textShownWhole(this.entry.command, this.commandOpen());
  }

  private canCanary(): boolean {
    return this.entry.targets.length >= 2;
  }

  private isHighRisk(): boolean {
    return this.entry.highRiskMatches.length > 0;
  }

  private isDangerBorder(): boolean {
    return this.entry.hasProduction || this.isHighRisk();
  }

  private shownTargets(): SshEntryTarget[] {
    if (this.targetsExpanded || this.entry.targets.length <= EXEC_COLLAPSED_TARGETS) {
      return this.entry.targets;
    }
    return this.entry.targets.slice(0, EXEC_COLLAPSED_TARGETS);
  }

  private hiddenTargetCount(): number {
    return Math.max(0, this.entry.targets.length - this.shownTargets().length);
  }

  private rollingCompleted(): number {
    return this.entry.progress?.completed ?? 0;
  }

  private rollingTotal(): number {
    return this.entry.progress?.total ?? this.entry.targets.length;
  }

  private rollingPercent(): number {
    const total = this.rollingTotal();
    if (total <= 0) return 0;
    return Math.min(100, Math.round((this.rollingCompleted() / total) * 100));
  }

  private canaryPassed(): boolean {
    return this.entry.canaryResult?.status === 'ok';
  }

  private canaryAliasDisplay(): string {
    const alias = this.entry.canaryResult?.alias || this.entry.canaryTargetAlias || (this.entry.targets[0]?.alias ?? '');
    return visibleInlineText(alias);
  }

  private canaryMetaText(): string {
    const s = sshSessionStrings(this.lang);
    const res = this.entry.canaryResult;
    const codeStr = res !== undefined && res.exitCode !== null ? String(res.exitCode) : 'err';
    const msStr = String(res?.durationMs ?? 0);
    const remStr = String(sshExecRemainingCount(this.entry));
    return s.canaryMeta
      .replace('{code}', codeStr)
      .replace('{ms}', msStr)
      .replace('{remaining}', remStr);
  }

  private canaryPreviewText(): string {
    const res = this.entry.canaryResult;
    if (res === undefined) return '';
    return sshExecNodePreview(res);
  }

  private settledCounts(): SshExecNodeCounts {
    return sshExecCountNodes(this.entry.outcome?.nodes);
  }

  private settledIsOk(): boolean {
    const counts = this.settledCounts();
    return this.entry.outcome?.kind === 'done' && counts.failed === 0;
  }

  private settledIsPartial(): boolean {
    const counts = this.settledCounts();
    const kind = this.entry.outcome?.kind;
    return kind === 'stopped_on_error' || (kind === 'done' && counts.failed > 0);
  }

  private async submitExec(decision: SshExecDecision): Promise<void> {
    if (this.busy || this.answersWait || !this.online) return;
    this.busy = true;
    this.actionError = '';
    try {
      const sendCanary = decision === 'run' && this.canCanary() ? this.useCanary : undefined;
      const sendAlias = decision === 'run' && this.canCanary() && this.useCanary ? this.canaryAlias : undefined;
      await this.store.answerSshExec(
        this.fullSessionId,
        this.entry.id,
        decision,
        sendCanary,
        sendAlias,
      );
    } catch (error) {
      this.actionError = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async submitRollout(decision: SshRolloutDecision): Promise<void> {
    if (this.busy || this.answersWait || !this.online) return;
    this.busy = true;
    this.actionError = '';
    try {
      await this.store.answerSshRollout(this.fullSessionId, this.entry.id, decision);
    } catch (error) {
      this.actionError = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  build() {
    if (this.entry.phase === 'pending_exec') {
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: 'terminal',
              iconSize: 15,
              tint: this.isDangerBorder() ? this.approvalPalette().dangerStrong : this.approvalPalette().ink,
            });
          }
          .width(30)
          .height(30)
          .borderRadius(9)
          .backgroundColor(this.isDangerBorder() ? this.approvalPalette().dangerTint : this.approvalPalette().subtle);

          Column({ space: 3 }) {
            Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
              Text(sshExecHeading(this.entry.targets.length, this.lang))
                .fontSize(scaledFont(14.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink)
                .margin({ right: 6, bottom: 2 });

              if (this.entry.hasProduction) {
                Text(sshSessionStrings(this.lang).prodBadge)
                  .fontSize(scaledFont(10, this.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.approvalPalette().dangerStrong)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .margin({ right: 6, bottom: 2 })
                  .borderRadius(5)
                  .backgroundColor(this.approvalPalette().dangerTint);
              }

              if (this.isHighRisk()) {
                Text(sshSessionStrings(this.lang).execHighRiskBadge)
                  .fontSize(scaledFont(10, this.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.approvalPalette().dangerStrong)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .margin({ right: 6, bottom: 2 })
                  .borderRadius(5)
                  .backgroundColor(this.approvalPalette().dangerTint);
              }

              if (this.entry.fullAccessOverride) {
                Text(sshSessionStrings(this.lang).execFullAccessGuard)
                  .fontSize(scaledFont(10, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().ink2)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .margin({ bottom: 2 })
                  .borderRadius(5)
                  .backgroundColor(this.approvalPalette().subtle);
              }
            }
            .width('100%');

            Text(sshSessionStrings(this.lang).execSubtitle
              .replace('{agent}', this.agentName.length > 0 ? this.agentName : 'Agent')
              .replace('{host}', this.hostName.length > 0 ? this.hostName : 'localhost'))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 12, bottom: 10 })
        .alignItems(VerticalAlign.Top);

        Divider().strokeWidth(0.5).color(this.approvalPalette().lineSubtle);

        Column({ space: 10 }) {
          if (this.isHighRisk()) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.approvalPalette().dangerStrong });
              Column({ space: 3 }) {
                Text(sshSessionStrings(this.lang).execHighRiskWarning)
                  .fontSize(scaledFont(12.5, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().dangerStrong);
                if (joinHighRiskLabels(this.entry.highRiskMatches).length > 0) {
                  Text(joinHighRiskLabels(this.entry.highRiskMatches))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.approvalPalette().danger);
                }
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);
            }
            .width('100%')
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .borderRadius(10)
            .backgroundColor(this.approvalPalette().dangerTint)
            .border({ width: 0.75, color: this.approvalPalette().dangerBorder })
            .alignItems(VerticalAlign.Top);
          }

          SshCommandBox({
            command: this.entry.command,
            open: this.commandOpen(),
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            sightKey: sshSightKey(this.entry),
            onOpenChange: (open: boolean): void => this.setCommandOpen(open),
          });

          if (this.entry.cwd !== undefined && this.entry.cwd.length > 0) {
            Row({ space: 6 }) {
              Text(`${sshSessionStrings(this.lang).cwdLabel}:`)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.approvalPalette().ink3);
              Text(visibleText(this.entry.cwd))
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.approvalPalette().ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
            .width('100%');
          }

          if (this.entry.targets.length > 0) {
            Column({ space: 4 }) {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(this.shownTargets(), (target: SshEntryTarget) => {
                  SshTargetChip({
                    target,
                    palette: this.approvalPalette(),
                    lang: this.lang,
                    textSizeIndex: this.textSizeIndex,
                  });
                }, (target: SshEntryTarget): string => target.id);
              }
              .width('100%');

              if (this.entry.targets.length > EXEC_COLLAPSED_TARGETS) {
                Row({ space: 4 }) {
                  YuyuIcon({
                    icon: this.targetsExpanded ? 'chevron-up' : 'chevron-down',
                    iconSize: 12,
                    tint: this.approvalPalette().control,
                  });
                  Text(this.targetsExpanded
                    ? sshSessionStrings(this.lang).collapseTargets
                    : sshShowMoreTargetsText(this.hiddenTargetCount(), this.lang))
                    .fontSize(scaledFont(12, this.textSizeIndex))
                    .fontColor(this.approvalPalette().control);
                }
                .padding({ top: 2, bottom: 2 })
                .onClick((): void => { this.targetsExpanded = !this.targetsExpanded; });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          if (this.actionError.length > 0) {
            Text(this.actionError)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.approvalPalette().danger)
              .width('100%');
          }

          if (!this.answersInDock) {
            if (this.canCanary()) {
              Column({ space: 8 }) {
                Row({ space: 8 }) {
                  Text(sshSessionStrings(this.lang).execCanaryToggle)
                    .fontSize(scaledFont(12.5, this.textSizeIndex))
                    .fontColor(this.approvalPalette().ink)
                    .layoutWeight(1);
                  Toggle({ type: ToggleType.Switch, isOn: this.useCanary })
                    .selectedColor(this.approvalPalette().switchOn)
                    .enabled(this.online && !this.busy)
                    .onChange((isOn: boolean): void => { this.useCanary = isOn; });
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);

                if (this.useCanary) {
                  Flex({ wrap: FlexWrap.Wrap }) {
                    ForEach(this.entry.targets, (target: SshEntryTarget) => {
                      Text(visibleText(target.alias))
                        .fontSize(scaledFont(11.5, this.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontWeight(this.canaryAlias === target.alias ? FontWeight.Medium : FontWeight.Normal)
                        .fontColor(this.canaryAlias === target.alias ? this.approvalPalette().control : this.approvalPalette().ink2)
                        .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                        .margin({ right: 6, bottom: 6 })
                        .borderRadius(7)
                        .backgroundColor(this.canaryAlias === target.alias ? this.approvalPalette().controlTint : this.approvalPalette().card)
                        .border({
                          width: 0.75,
                          color: this.canaryAlias === target.alias ? this.approvalPalette().control : this.approvalPalette().line,
                        })
                        .onClick((): void => { this.canaryAlias = target.alias; });
                    }, (target: SshEntryTarget): string => target.id);
                  }
                  .width('100%');
                }
              }
              .width('100%')
              .padding({ left: 10, right: 10, top: 8, bottom: 8 })
              .borderRadius(10)
              .backgroundColor(this.approvalPalette().subtle)
              .border({ width: 0.5, color: this.approvalPalette().lineSubtle });
            }

            Column({ space: 7 }) {
              Button(foldedAllowStep(this.commandShownWhole() ? 'now' : 'open',
                listHasHidden(this.entry.targets.length, EXEC_COLLAPSED_TARGETS, this.targetsExpanded)) === 'now'
                ? formatExecPrimaryLabel(this.entry, this.useCanary, this.canaryAlias, this.lang)
                : requestStrings(this.lang).targetOpen)
                .width('100%')
                .height(40)
                .fontSize(scaledFont(14, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.isHighRisk() ? '#FFFFFF' : this.approvalPalette().primaryInk)
                .backgroundColor(this.isHighRisk() ? this.approvalPalette().danger : this.approvalPalette().primaryBg)
                .borderRadius(11)
                .enabled(this.online && !this.busy && !this.answersWait)
                .onClick((): void => {
                  if (this.answersWait) return;
                  const targetsHidden = listHasHidden(this.entry.targets.length, EXEC_COLLAPSED_TARGETS, this.targetsExpanded);
                  if (foldedAllowStep(this.commandShownWhole() ? 'now' : 'open', targetsHidden) === 'now') {
                    void this.submitExec('run');
                  } else {
                    if (!this.commandShownWhole()) this.setCommandOpen(true);
                    if (targetsHidden) {
                      this.targetsExpanded = true;
                      this.pause.reveal();
                    }
                  }
                });

              Button(sshSessionStrings(this.lang).execCancel)
                .width('100%')
                .height(36)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().dangerStrong)
                .backgroundColor(this.approvalPalette().card)
                .border({ width: 0.5, color: this.approvalPalette().line })
                .borderRadius(10)
                .enabled(this.online && !this.busy && !this.answersWait)
                .onClick((): void => {
                  if (this.answersWait) return;
                  void this.submitExec('deny');
                });
            }
            .width('100%')
            .enabled(!this.answersWait)
            .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1);
          }
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 10, bottom: this.answersInDock ? 4 : 12 })
        .alignItems(HorizontalAlign.Start);

        if (this.answersInDock) {
          RequestWaitingFooter({
            expiresAt: this.entry.expiresAt ?? 0,
            clockOffset: this.clockOffset,
            closes: true,
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .borderRadius(16)
      .backgroundColor(this.approvalPalette().card)
      .border({
        width: 1,
        color: this.isDangerBorder() ? this.approvalPalette().dangerBorder : this.approvalPalette().attRing,
      });
    } else if (this.entry.phase === 'canary_running' || this.entry.phase === 'rolling') {
      Column({ space: 8 }) {
        Row({ space: 10 }) {
          TurnDots({
            phase: 'chase',
            color: this.palette.fox,
            dotGridSize: 16,
            reduceMotion: this.store.reduceMotion,
          });

          Column({ space: 2 }) {
            Text(this.entry.phase === 'canary_running'
              ? sshSessionStrings(this.lang).execRunningCanary.replace('{alias}', this.canaryAliasDisplay())
              : sshSessionStrings(this.lang).execRollingProgress
                  .replace('{completed}', String(this.rollingCompleted()))
                  .replace('{total}', String(this.rollingTotal()))
                  .replace('{failed}', '0'))
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(2);

            Text(this.entry.command)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          if (this.entry.phase === 'rolling') {
            Text(`${this.rollingPercent()}%`)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3);
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.entry.phase === 'rolling') {
          Progress({ value: this.rollingPercent(), total: 100, type: ProgressType.Linear })
            .width('100%')
            .height(5)
            .color(this.palette.fox)
            .backgroundColor(this.palette.subtle);
        }
      }
      .width('100%')
      .padding({ left: 13, right: 13, top: 11, bottom: 11 })
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({ width: 0.75, color: this.palette.line });
    } else if (this.entry.phase === 'pending_rollout') {
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: this.canaryPassed() ? 'check-circle' : 'alert',
              iconSize: 16,
              tint: this.canaryPassed() ? this.approvalPalette().ok : this.approvalPalette().dangerStrong,
            });
          }
          .width(30)
          .height(30)
          .borderRadius(9)
          .backgroundColor(this.canaryPassed() ? this.approvalPalette().successTint : this.approvalPalette().dangerTint);

          Column({ space: 2 }) {
            Text((this.canaryPassed()
              ? sshSessionStrings(this.lang).canaryPassedTitle
              : sshSessionStrings(this.lang).canaryFailedTitle)
              .replace('{alias}', this.canaryAliasDisplay()))
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.canaryPassed() ? this.approvalPalette().ink : this.approvalPalette().dangerStrong);

            Text(this.canaryMetaText())
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.approvalPalette().ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 12, bottom: 10 })
        .alignItems(VerticalAlign.Center);

        Divider().strokeWidth(0.5).color(this.approvalPalette().lineSubtle);

        Column({ space: 10 }) {
          if (this.entry.canaryResult?.error !== undefined && this.entry.canaryResult.error.length > 0) {
            Text(visibleText(this.entry.canaryResult.error))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.approvalPalette().dangerStrong)
              .width('100%');
          }

          if (this.canaryPreviewText().length > 0) {
            Scroll() {
              Text(this.canaryPreviewText())
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.approvalPalette().ink)
                .lineHeight(scaledFont(16.5, this.textSizeIndex))
                .width('100%');
            }
            .scrollable(ScrollDirection.Vertical)
            .scrollBar(BarState.Auto)
            .constraintSize({ maxHeight: 140 })
            .width('100%')
            .padding(10)
            .borderRadius(10)
            .backgroundColor(this.approvalPalette().codeBlock)
            .border({ width: 0.5, color: this.approvalPalette().lineSubtle });
          } else {
            Text(sshSessionStrings(this.lang).canaryNoOutput)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink3)
              .width('100%');
          }

          if (!this.canaryPassed()) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'alert-circle', iconSize: 15, tint: this.approvalPalette().dangerStrong });
              Text(sshSessionStrings(this.lang).canaryFailedAdvice)
                .fontSize(scaledFont(12, this.textSizeIndex))
                .fontColor(this.approvalPalette().dangerStrong)
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .borderRadius(10)
            .backgroundColor(this.approvalPalette().dangerTint)
            .border({ width: 0.75, color: this.approvalPalette().dangerBorder })
            .alignItems(VerticalAlign.Top);
          }

          if (this.actionError.length > 0) {
            Text(this.actionError)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.approvalPalette().danger)
              .width('100%');
          }

          if (!this.answersInDock) {
            Column({ space: 7 }) {
              if (!this.canaryPassed()) {
                Button() {
                  Row({ space: 6 }) {
                    YuyuIcon({ icon: 'stop-circle', iconSize: 15, tint: '#FFFFFF' });
                    Text(sshSessionStrings(this.lang).canaryAbortRecommended)
                      .fontSize(scaledFont(14, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor('#FFFFFF')
                      .maxLines(1);
                  }
                }
                  .width('100%')
                  .height(40)
                  .backgroundColor(this.approvalPalette().danger)
                  .borderRadius(11)
                  .enabled(this.online && !this.busy && !this.answersWait)
                  .onClick((): void => { void this.submitRollout('stop'); });

                Button() {
                  Row({ space: 6 }) {
                    YuyuIcon({ icon: 'play', iconSize: 14, tint: this.approvalPalette().dangerStrong });
                    Text(sshCanaryContinueText(sshExecRemainingCount(this.entry), true, this.lang))
                      .fontSize(scaledFont(13, this.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.approvalPalette().dangerStrong)
                      .maxLines(1);
                  }
                }
                  .width('100%')
                  .height(36)
                  .backgroundColor(this.approvalPalette().dangerTint)
                  .border({ width: 0.75, color: this.approvalPalette().dangerBorder })
                  .borderRadius(10)
                  .enabled(this.online && !this.busy && !this.answersWait)
                  .onClick((): void => { void this.submitRollout('continue'); });
              } else {
                Button(sshCanaryContinueText(sshExecRemainingCount(this.entry), false, this.lang))
                  .width('100%')
                  .height(40)
                  .fontSize(scaledFont(14, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().primaryInk)
                  .backgroundColor(this.approvalPalette().primaryBg)
                  .borderRadius(11)
                  .enabled(this.online && !this.busy && !this.answersWait)
                  .onClick((): void => { void this.submitRollout('continue'); });

                Button(sshCanaryAbortText(sshExecRemainingCount(this.entry), this.lang))
                  .width('100%')
                  .height(36)
                  .fontSize(scaledFont(13, this.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().ink2)
                  .backgroundColor(this.approvalPalette().card)
                  .border({ width: 0.5, color: this.approvalPalette().line })
                  .borderRadius(10)
                  .enabled(this.online && !this.busy && !this.answersWait)
                  .onClick((): void => { void this.submitRollout('stop'); });
              }
            }
            .width('100%')
            .enabled(!this.answersWait)
            .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1);
          }
        }
        .width('100%')
        .padding({ left: 13, right: 13, top: 10, bottom: this.answersInDock ? 4 : 12 })
        .alignItems(HorizontalAlign.Start);

        if (this.answersInDock) {
          RequestWaitingFooter({
            expiresAt: this.entry.expiresAt ?? 0,
            clockOffset: this.clockOffset,
            closes: true,
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
          });
        }
      }
      .width('100%')
      .borderRadius(16)
      .backgroundColor(this.approvalPalette().card)
      .border({
        width: 1,
        // color-role: the card waits for an answer, whether to go on to the other computers
        color: this.canaryPassed() ? this.approvalPalette().attRing : this.approvalPalette().dangerBorder,
      });
    } else {
      Column({ space: 6 }) {
        Row({ space: 7 }) {
          YuyuIcon({
            icon: this.settledIsOk() ? 'check-circle' : (this.settledIsPartial() ? 'alert' : 'x-circle'),
            iconSize: 14,
            tint: this.settledIsOk() ? this.palette.ok
              : (this.settledIsPartial() ? this.palette.dangerStrong : this.palette.threadFaint),
          });

          Text(formatExecSettledSummary(this.entry, this.settledCounts(), this.lang))
            .fontSize(scaledFont(13.5, this.textSizeIndex))
            .fontColor(this.palette.threadMuted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });

          if (this.entry.command.length > 0) {
            Text(this.entry.command)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .borderRadius(5)
              .backgroundColor(this.palette.subtle)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          } else {
            Blank();
          }

          if ((this.entry.outcome?.nodes?.length ?? 0) > 0) {
            YuyuIcon({
              icon: this.settledExpanded ? 'chevron-down' : 'chevron-right',
              iconSize: 12,
              tint: this.palette.threadFaint,
            });
          }
        }
        .width('100%')
        .constraintSize({ minHeight: 28 })
        .alignItems(VerticalAlign.Center)
        .onClick((): void => {
          if ((this.entry.outcome?.nodes?.length ?? 0) > 0) {
            this.settledExpanded = !this.settledExpanded;
          }
        });

        if (this.settledExpanded && this.entry.outcome?.nodes !== undefined && this.entry.outcome.nodes.length > 0) {
          Column({ space: 6 }) {
            ForEach(this.entry.outcome.nodes, (node: SshExecNodeOutcome) => {
              SshExecNodeRow({
                item: node,
                palette: this.palette,
                lang: this.lang,
                textSizeIndex: this.textSizeIndex,
              });
            }, (node: SshExecNodeOutcome, idx: number): string => `${idx}:${node.serverId}:${node.status}`);
          }
          .width('100%')
          .padding({ left: 20 });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
    }
  }
}

// ============================================================================
// ============================================================================

@Component
export struct SshAlertCard {
  @Prop entry: SshAlertEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  private expectedText(): string {
    const alg = this.entry.expectedAlgorithm ?? '';
    const fp = this.entry.expectedFingerprint ?? '';
    return alg.length > 0 ? `${alg} ${fp}` : fp;
  }

  private receivedText(): string {
    const alg = this.entry.receivedAlgorithm ?? '';
    const fp = this.entry.receivedFingerprint ?? '';
    return alg.length > 0 ? `${alg} ${fp}` : fp;
  }

  build() {
    if (this.entry.alertKind === 'host_key_mismatch') {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 17, tint: this.palette.dangerStrong });
          Column({ space: 3 }) {
            Text(sshSessionStrings(this.lang).alertMismatchTitle.replace('{alias}', (): string => visibleInlineText(this.entry.alias)))
              .fontSize(scaledFont(14, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong);
            Text(sshSessionStrings(this.lang).alertMismatchBody)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.palette.danger);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top);

        Column({ space: 6 }) {
          Row({ space: 6 }) {
            Text(`${sshSessionStrings(this.lang).alertHostLabel}:`)
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);
            Text(visibleInlineText(this.entry.endpoint.length > 0 ? `${this.entry.alias} (${this.entry.endpoint})` : this.entry.alias))
              .fontSize(scaledFont(11.5, this.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink2)
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Top);

          if (this.entry.expectedFingerprint !== undefined && this.entry.expectedFingerprint.length > 0) {
            Column({ space: 2 }) {
              Text(`${sshSessionStrings(this.lang).alertExpectedLabel}:`)
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3);
              Text(this.expectedText())
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink2)
                .width('100%');
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          if (this.entry.receivedFingerprint !== undefined && this.entry.receivedFingerprint.length > 0) {
            Column({ space: 2 }) {
              Text(`${sshSessionStrings(this.lang).alertReceivedLabel}:`)
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.dangerStrong);
              Text(this.receivedText())
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.dangerStrong)
                .width('100%');
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }
        }
        .width('100%')
        .padding(10)
        .borderRadius(10)
        .backgroundColor(this.palette.card)
        .border({ width: 0.75, color: this.palette.dangerBorder })
        .alignItems(HorizontalAlign.Start);

        Row({ space: 6 }) {
          YuyuIcon({ icon: 'computer', iconSize: 13, tint: this.palette.dangerStrong });
          Text(sshSessionStrings(this.lang).alertMismatchDesktopHint)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontColor(this.palette.dangerStrong)
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }
      .width('100%')
      .padding(13)
      .borderRadius(16)
      .backgroundColor(this.palette.dangerTint)
      .border({ width: 1, color: this.palette.dangerBorder })
      .alignItems(HorizontalAlign.Start);
    } else {
      Column({ space: 6 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'shield', iconSize: 16, tint: this.palette.warning });
          Column({ space: 3 }) {
            Text(sshSessionStrings(this.lang).alertUnverifiedTitle.replace('{alias}', (): string => visibleInlineText(this.entry.alias)))
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.warning);
            Text(sshSessionStrings(this.lang).alertUnverifiedBody.replace('{host}', (): string => visibleInlineText(this.entry.endpoint)))
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.palette.warning);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top);

        Row({ space: 6 }) {
          YuyuIcon({ icon: 'computer', iconSize: 13, tint: this.palette.warning });
          Text(sshSessionStrings(this.lang).alertUnverifiedDesktopHint)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.warning)
            .layoutWeight(1);
        }
        .width('100%')
        .padding({ left: 24 })
        .alignItems(VerticalAlign.Center);
      }
      .width('100%')
      .padding({ left: 13, right: 13, top: 10, bottom: 10 })
      .borderRadius(14)
      .backgroundColor(this.palette.warningTint)
      .border({ width: 0.75, color: this.palette.lineSubtle })
      .alignItems(HorizontalAlign.Start);
    }
  }
}

// ============================================================================
// ============================================================================

@Component
export struct SshAccessDock {
  @Prop @Watch('onEntryChanged') entry: SshAccessEntry;
  @Prop online: boolean = true;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onSubmit: (decision: SshAccessDecision, durationMinutes?: SshLeaseDurationMinutes) => void = () => {};

  @State selectedDuration: SshLeaseDurationMinutes = 30;
  @State targetsExpanded: boolean = false;
  private lastEntryId: string = '';

  aboutToAppear(): void {
    this.syncDuration();
  }

  onEntryChanged(): void {
    this.syncDuration();
  }

  private syncDuration(): void {
    if (this.entry.id !== this.lastEntryId) {
      this.lastEntryId = this.entry.id;
      this.selectedDuration = this.entry.defaultDurationMinutes;
      this.targetsExpanded = false;
    }
  }

  private hasProduction(): boolean {
    return sshAccessHasProduction(this.entry);
  }

  private shownTargets(): SshEntryTarget[] {
    if (this.targetsExpanded || this.entry.targets.length <= ACCESS_COLLAPSED_TARGETS) {
      return this.entry.targets;
    }
    return this.entry.targets.slice(0, ACCESS_COLLAPSED_TARGETS);
  }

  private hiddenTargetCount(): number {
    return Math.max(0, this.entry.targets.length - this.shownTargets().length);
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        Text(sshLevelLabel(this.entry.requestedLevel, this.lang))
          .fontSize(scaledFont(11, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.entry.requestedLevel === 'exec' ? this.approvalPalette().warning : this.approvalPalette().ink2)
          .padding({ left: 6, right: 6, top: 2, bottom: 2 })
          .borderRadius(6)
          .backgroundColor(this.entry.requestedLevel === 'exec' ? this.approvalPalette().warningTint : this.approvalPalette().subtle);

        if (this.entry.groupLabel !== undefined && this.entry.groupLabel.length > 0) {
          Text(visibleText(this.entry.groupLabel))
            .fontSize(scaledFont(11, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.approvalPalette().ink2)
            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
            .borderRadius(6)
            .backgroundColor(this.approvalPalette().subtle);
        }
      }
      .width('100%');

      Scroll() {
        Column({ space: 7 }) {
          if (this.entry.targets.length > 0) {
            Column({ space: 3 }) {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(this.shownTargets(), (target: SshEntryTarget) => {
                  SshTargetChip({
                    target,
                    palette: this.approvalPalette(),
                    lang: this.lang,
                    textSizeIndex: this.textSizeIndex,
                  });
                }, (target: SshEntryTarget): string => target.id);
              }
              .width('100%');

              if (this.entry.targets.length > ACCESS_COLLAPSED_TARGETS) {
                Row({ space: 4 }) {
                  YuyuIcon({
                    icon: this.targetsExpanded ? 'chevron-up' : 'chevron-down',
                    iconSize: 12,
                    tint: this.approvalPalette().control,
                  });
                  Text(this.targetsExpanded
                    ? sshSessionStrings(this.lang).collapseTargets
                    : sshShowMoreTargetsText(this.hiddenTargetCount(), this.lang))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.approvalPalette().control);
                }
                .onClick((): void => { this.targetsExpanded = !this.targetsExpanded; });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }

          if (this.entry.reason.length > 0) {
            Text(visibleText(this.entry.reason))
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink2)
              .width('100%');
          }

          if (this.hasProduction()) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'shield', iconSize: 13, tint: this.approvalPalette().dangerStrong });
              Text(sshSessionStrings(this.lang).accessProdNotice)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.approvalPalette().dangerStrong)
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ left: 9, right: 9, top: 6, bottom: 6 })
            .borderRadius(9)
            .backgroundColor(this.approvalPalette().dangerTint)
            .border({ width: 0.5, color: this.approvalPalette().dangerBorder })
            .alignItems(VerticalAlign.Top);
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .scrollable(ScrollDirection.Vertical)
      .scrollBar(BarState.Auto)
      .constraintSize({ maxHeight: 150 })
      .width('100%');

      Row({ space: 4 }) {
        ForEach(LEASE_DURATIONS, (dur: SshLeaseDurationMinutes) => {
          Text(sshDurationLabel(dur, this.lang))
            .layoutWeight(1)
            .textAlign(TextAlign.Center)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(this.selectedDuration === dur ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.selectedDuration === dur ? this.approvalPalette().ink : this.approvalPalette().ink3)
            .padding({ top: 6, bottom: 6 })
            .borderRadius(8)
            .backgroundColor(this.selectedDuration === dur ? this.approvalPalette().card : Color.Transparent)
            .onClick((): void => { this.selectedDuration = dur; });
        }, (dur: SshLeaseDurationMinutes): string => String(dur));
      }
      .width('100%')
      .padding(3)
      .borderRadius(10)
      .backgroundColor(this.approvalPalette().subtle);

      Button(foldedAllowStep('now', listHasHidden(this.entry.targets.length, ACCESS_COLLAPSED_TARGETS, this.targetsExpanded)) === 'now'
        ? sshSessionStrings(this.lang).accessAllow
        : requestStrings(this.lang).targetOpen)
        .width('100%')
        .height(44)
        .fontSize(scaledFont(14.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.approvalPalette().primaryInk)
        .backgroundColor(this.approvalPalette().primaryBg)
        .borderRadius(13)
        .enabled(this.online && !this.busy)
        .onClick((): void => {
          if (foldedAllowStep('now', listHasHidden(this.entry.targets.length, ACCESS_COLLAPSED_TARGETS, this.targetsExpanded)) !== 'now') {
            this.targetsExpanded = true;
            return;
          }
          this.onSubmit('allow', this.selectedDuration);
        });

      Row({ space: 7 }) {
        if (this.entry.requestedLevel === 'exec' &&
          foldedAllowStep('now', listHasHidden(this.entry.targets.length, ACCESS_COLLAPSED_TARGETS, this.targetsExpanded)) === 'now') {
          Button() {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'eye', iconSize: 14, tint: this.approvalPalette().ink });
              Text(sshSessionStrings(this.lang).accessAllowReadOnly)
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink)
                .maxLines(1);
            }
          }
            .layoutWeight(1)
            .height(38)
            .backgroundColor(this.approvalPalette().card)
            .border({ width: 0.5, color: this.approvalPalette().line })
            .borderRadius(12)
            .enabled(this.online && !this.busy)
            .onClick((): void => {
              if (foldedAllowStep('now', listHasHidden(this.entry.targets.length, ACCESS_COLLAPSED_TARGETS, this.targetsExpanded)) !== 'now') {
                this.targetsExpanded = true;
                return;
              }
              this.onSubmit('allow_readonly', this.selectedDuration);
            });
        }

        Button(sshSessionStrings(this.lang).accessDeny)
          .layoutWeight(1)
          .height(38)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.approvalPalette().dangerStrong)
          .backgroundColor(this.approvalPalette().card)
          .border({ width: 0.5, color: this.approvalPalette().line })
          .borderRadius(12)
          .enabled(this.online && !this.busy)
          .onClick((): void => { this.onSubmit('deny', undefined); });
      }
      .width('100%');
    }
    .width('100%');
  }
}

@Component
export struct SshExecDock {
  @Prop @Watch('onEntryChanged') entry: SshExecEntry;
  /** In a panel, where the button says that it opens the command first. */
  @Prop inSheet: boolean = false;
  @Prop online: boolean = true;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  onReveal: () => void = () => {};
  onSubmit: (decision: SshExecDecision, canary?: boolean, canaryAlias?: string) => void = () => {};

  @State useCanary: boolean = false;
  @State canaryAlias: string = '';
  @State targetsExpanded: boolean = false;
  @State openedCommand: string = '';
  private lastEntryId: string = '';

  aboutToAppear(): void {
    this.syncCanary();
  }

  onEntryChanged(): void {
    this.syncCanary();
  }

  private syncCanary(): void {
    if (this.entry.id !== this.lastEntryId) {
      this.lastEntryId = this.entry.id;
      this.useCanary = this.entry.targets.length >= 2 && this.entry.defaultCanary;
      this.canaryAlias = initialCanaryAlias(this.entry);
      this.targetsExpanded = false;
    }
  }

  private commandOpen(): boolean {
    return this.openedCommand.length > 0 && this.openedCommand === this.entry.command;
  }

  private setCommandOpen(open: boolean): void {
    const wasOpen = this.commandOpen();
    this.openedCommand = open ? this.entry.command : '';
    if (open && !wasOpen) this.onReveal();
  }

  private runs(): boolean {
    const cmdStep = sshDockStep(this.entry, this.commandOpen(), this.inSheet);
    return foldedAllowStep(cmdStep, listHasHidden(this.entry.targets.length, EXEC_COLLAPSED_TARGETS, this.targetsExpanded)) === 'now';
  }

  private saysRun(): boolean {
    return this.runs();
  }

  private canCanary(): boolean {
    return this.entry.targets.length >= 2;
  }

  private isHighRisk(): boolean {
    return this.entry.highRiskMatches.length > 0;
  }

  private shownTargets(): SshEntryTarget[] {
    if (this.targetsExpanded || this.entry.targets.length <= EXEC_COLLAPSED_TARGETS) {
      return this.entry.targets;
    }
    return this.entry.targets.slice(0, EXEC_COLLAPSED_TARGETS);
  }

  private hiddenTargetCount(): number {
    return Math.max(0, this.entry.targets.length - this.shownTargets().length);
  }

  build() {
    Column({ space: 8 }) {
      if (this.entry.hasProduction || this.isHighRisk() || this.entry.fullAccessOverride) {
        Flex({ wrap: FlexWrap.Wrap }) {
          if (this.entry.hasProduction) {
            Text(sshSessionStrings(this.lang).prodBadge)
              .fontSize(scaledFont(10, this.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.approvalPalette().dangerStrong)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .margin({ right: 6, bottom: 2 })
              .borderRadius(5)
              .backgroundColor(this.approvalPalette().dangerTint);
          }
          if (this.isHighRisk()) {
            Text(sshSessionStrings(this.lang).execHighRiskBadge)
              .fontSize(scaledFont(10, this.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.approvalPalette().dangerStrong)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .margin({ right: 6, bottom: 2 })
              .borderRadius(5)
              .backgroundColor(this.approvalPalette().dangerTint);
          }
          if (this.entry.fullAccessOverride) {
            Text(sshSessionStrings(this.lang).execFullAccessGuard)
              .fontSize(scaledFont(10, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink2)
              .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              .margin({ bottom: 2 })
              .borderRadius(5)
              .backgroundColor(this.approvalPalette().subtle);
          }
        }
        .width('100%');
      }

      Scroll() {
        Column({ space: 7 }) {
          if (this.isHighRisk()) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'alert', iconSize: 13, tint: this.approvalPalette().dangerStrong });
              Text(joinHighRiskLabels(this.entry.highRiskMatches).length > 0
                ? `${sshSessionStrings(this.lang).execHighRiskWarning} (${joinHighRiskLabels(this.entry.highRiskMatches)})`
                : sshSessionStrings(this.lang).execHighRiskWarning)
                .fontSize(scaledFont(11.5, this.textSizeIndex))
                .fontColor(this.approvalPalette().dangerStrong)
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ left: 9, right: 9, top: 6, bottom: 6 })
            .borderRadius(9)
            .backgroundColor(this.approvalPalette().dangerTint)
            .border({ width: 0.5, color: this.approvalPalette().dangerBorder })
            .alignItems(VerticalAlign.Top);
          }

          SshCommandBox({
            command: this.entry.command,
            open: this.commandOpen(),
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.textSizeIndex,
            onOpenChange: (open: boolean): void => this.setCommandOpen(open),
            compact: true,
          });

          if (this.entry.cwd !== undefined && this.entry.cwd.length > 0) {
            Row({ space: 6 }) {
              Text(`${sshSessionStrings(this.lang).cwdLabel}:`)
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontColor(this.approvalPalette().ink3);
              Text(visibleText(this.entry.cwd))
                .fontSize(scaledFont(11, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.approvalPalette().ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
            .width('100%');
          }

          if (this.entry.targets.length > 0) {
            Column({ space: 3 }) {
              Flex({ wrap: FlexWrap.Wrap }) {
                ForEach(this.shownTargets(), (target: SshEntryTarget) => {
                  SshTargetChip({
                    target,
                    palette: this.approvalPalette(),
                    lang: this.lang,
                    textSizeIndex: this.textSizeIndex,
                  });
                }, (target: SshEntryTarget): string => target.id);
              }
              .width('100%');

              if (this.entry.targets.length > EXEC_COLLAPSED_TARGETS) {
                Row({ space: 4 }) {
                  YuyuIcon({
                    icon: this.targetsExpanded ? 'chevron-up' : 'chevron-down',
                    iconSize: 12,
                    tint: this.approvalPalette().control,
                  });
                  Text(this.targetsExpanded
                    ? sshSessionStrings(this.lang).collapseTargets
                    : sshShowMoreTargetsText(this.hiddenTargetCount(), this.lang))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontColor(this.approvalPalette().control);
                }
                .onClick((): void => { this.targetsExpanded = !this.targetsExpanded; });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .scrollable(ScrollDirection.Vertical)
      .scrollBar(BarState.Auto)
      .constraintSize({ maxHeight: 220 })
      .width('100%');

      if (this.canCanary()) {
        Column({ space: 6 }) {
          Row({ space: 8 }) {
            Text(sshSessionStrings(this.lang).execCanaryToggle)
              .fontSize(scaledFont(12, this.textSizeIndex))
              .fontColor(this.approvalPalette().ink)
              .layoutWeight(1);
            Toggle({ type: ToggleType.Switch, isOn: this.useCanary })
              .selectedColor(this.approvalPalette().switchOn)
              .enabled(this.online && !this.busy)
              .onChange((isOn: boolean): void => { this.useCanary = isOn; });
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          if (this.useCanary) {
            Scroll() {
              Row({ space: 6 }) {
                ForEach(this.entry.targets, (target: SshEntryTarget) => {
                  Text(visibleText(target.alias))
                    .fontSize(scaledFont(11.5, this.textSizeIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontWeight(this.canaryAlias === target.alias ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.canaryAlias === target.alias ? this.approvalPalette().control : this.approvalPalette().ink2)
                    .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                    .borderRadius(7)
                    .backgroundColor(this.canaryAlias === target.alias ? this.approvalPalette().controlTint : this.approvalPalette().card)
                    .border({
                      width: 0.75,
                      color: this.canaryAlias === target.alias ? this.approvalPalette().control : this.approvalPalette().line,
                    })
                    .onClick((): void => { this.canaryAlias = target.alias; });
                }, (target: SshEntryTarget): string => target.id);
              }
            }
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .width('100%');
          }
        }
        .width('100%')
        .padding({ left: 9, right: 9, top: 7, bottom: 7 })
        .borderRadius(10)
        .backgroundColor(this.approvalPalette().subtle);
      }

      Button(this.saysRun()
        ? formatExecPrimaryLabel(this.entry, this.useCanary, this.canaryAlias, this.lang)
        : requestStrings(this.lang).targetOpen)
        .width('100%')
        .height(44)
        .fontSize(scaledFont(14.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.isHighRisk() ? '#FFFFFF' : this.approvalPalette().primaryInk)
        .backgroundColor(this.isHighRisk() ? this.approvalPalette().danger : this.approvalPalette().primaryBg)
        .borderRadius(13)
        .enabled(this.online && !this.busy)
        .onClick((): void => {
          if (!this.runs()) {
            if (sshDockStep(this.entry, this.commandOpen(), this.inSheet) !== 'now') this.setCommandOpen(true);
            if (listHasHidden(this.entry.targets.length, EXEC_COLLAPSED_TARGETS, this.targetsExpanded)) {
              this.targetsExpanded = true;
              this.onReveal();
            }
            return;
          }
          this.onSubmit(
            'run',
            this.canCanary() ? this.useCanary : undefined,
            this.canCanary() && this.useCanary ? this.canaryAlias : undefined,
          );
        });

      Button(sshSessionStrings(this.lang).execCancel)
        .width('100%')
        .height(38)
        .fontSize(scaledFont(13.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.approvalPalette().dangerStrong)
        .backgroundColor(this.approvalPalette().card)
        .border({ width: 0.5, color: this.approvalPalette().line })
        .borderRadius(12)
        .enabled(this.online && !this.busy)
        .onClick((): void => { this.onSubmit('deny', undefined, undefined); });
    }
    .width('100%');
  }
}

@Component
export struct SshRolloutDock {
  @Prop entry: SshExecEntry;
  /** In a panel, where the button says that it opens the command first. */
  @Prop inSheet: boolean = false;
  @Prop online: boolean = true;
  @Prop busy: boolean = false;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @State openedCommand: string = '';
  onReveal: () => void = () => {};
  onSubmit: (decision: SshRolloutDecision) => void = () => {};

  private commandOpen(): boolean {
    return this.openedCommand.length > 0 && this.openedCommand === this.entry.command;
  }

  private setCommandOpen(open: boolean): void {
    const wasOpen = this.commandOpen();
    this.openedCommand = open ? this.entry.command : '';
    if (open && !wasOpen) this.onReveal();
  }

  private runs(): boolean {
    return sshDockStep(this.entry, this.commandOpen(), this.inSheet) === 'now';
  }

  /** At the bottom of a session the button keeps its name. */
  private saysRun(): boolean {
    return !this.inSheet || this.runs();
  }

  private canaryPassed(): boolean {
    return this.entry.canaryResult?.status === 'ok';
  }

  private remaining(): number {
    return sshExecRemainingCount(this.entry);
  }

  private metaLine(): string {
    const s = sshSessionStrings(this.lang);
    const res = this.entry.canaryResult;
    const codeStr = res !== undefined && res.exitCode !== null ? String(res.exitCode) : 'err';
    return s.canaryMeta
      .replace('{code}', codeStr)
      .replace('{ms}', String(res?.durationMs ?? 0))
      .replace('{remaining}', String(this.remaining()));
  }

  private previewText(): string {
    const res = this.entry.canaryResult;
    if (res === undefined) return '';
    return sshExecNodePreview(res);
  }

  build() {
    Column({ space: 8 }) {
      SshCommandBox({
        command: this.entry.command,
        open: this.commandOpen(),
        palette: this.approvalPalette(),
        lang: this.lang,
        textSizeIndex: this.textSizeIndex,
        compact: true,
        onOpenChange: (open: boolean): void => this.setCommandOpen(open),
      });

      Row({ space: 6 }) {
        YuyuIcon({
          icon: this.canaryPassed() ? 'check-circle' : 'alert',
          iconSize: 14,
          tint: this.canaryPassed() ? this.approvalPalette().ok : this.approvalPalette().dangerStrong,
        });
        Text(this.metaLine())
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.canaryPassed() ? this.approvalPalette().ink2 : this.approvalPalette().dangerStrong)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
      }
      .width('100%')
      .padding({ left: 9, right: 9, top: 6, bottom: 6 })
      .borderRadius(9)
      .backgroundColor(this.canaryPassed() ? this.approvalPalette().successTint : this.approvalPalette().dangerTint)
      .alignItems(VerticalAlign.Center);

      if (this.entry.canaryResult?.error !== undefined && this.entry.canaryResult.error.length > 0) {
        Text(this.entry.canaryResult.error)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.approvalPalette().dangerStrong)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%');
      }

      if (this.previewText().length > 0) {
        Scroll() {
          Text(this.previewText())
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.approvalPalette().ink)
            .lineHeight(scaledFont(16, this.textSizeIndex))
            .width('100%');
        }
        .scrollable(ScrollDirection.Vertical)
        .scrollBar(BarState.Auto)
        .constraintSize({ maxHeight: 96 })
        .width('100%')
        .padding(8)
        .borderRadius(9)
        .backgroundColor(this.approvalPalette().codeBlock)
        .border({ width: 0.5, color: this.approvalPalette().lineSubtle });
      } else {
        Text(sshSessionStrings(this.lang).canaryNoOutput)
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontColor(this.approvalPalette().ink3)
          .width('100%');
      }

      if (!this.canaryPassed()) {
        Button() {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'stop-circle', iconSize: 16, tint: '#FFFFFF' });
            Text(sshSessionStrings(this.lang).canaryAbortRecommended)
              .fontSize(scaledFont(14.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor('#FFFFFF')
              .maxLines(1);
          }
        }
          .width('100%')
          .height(44)
          .backgroundColor(this.approvalPalette().danger)
          .borderRadius(13)
          .enabled(this.online && !this.busy)
          .onClick((): void => { this.onSubmit('stop'); });

        Button() {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'play', iconSize: 14, tint: this.approvalPalette().dangerStrong });
            Text(this.saysRun()
              ? sshCanaryContinueText(this.remaining(), true, this.lang)
              : requestStrings(this.lang).targetOpen)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().dangerStrong)
              .maxLines(1);
          }
        }
          .width('100%')
          .height(38)
          .backgroundColor(this.approvalPalette().dangerTint)
          .border({ width: 0.75, color: this.approvalPalette().dangerBorder })
          .borderRadius(12)
          .enabled(this.online && !this.busy)
          .onClick((): void => {
            if (this.runs()) this.onSubmit('continue');
            else this.setCommandOpen(true);
          });
      } else {
        Button(this.saysRun()
          ? sshCanaryContinueText(this.remaining(), false, this.lang)
          : requestStrings(this.lang).targetOpen)
          .width('100%')
          .height(44)
          .fontSize(scaledFont(14.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.approvalPalette().primaryInk)
          .backgroundColor(this.approvalPalette().primaryBg)
          .borderRadius(13)
          .enabled(this.online && !this.busy)
          .onClick((): void => {
            if (this.runs()) this.onSubmit('continue');
            else this.setCommandOpen(true);
          });

        Button(sshCanaryAbortText(this.remaining(), this.lang))
          .width('100%')
          .height(38)
          .fontSize(scaledFont(13.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.approvalPalette().ink2)
          .backgroundColor(this.approvalPalette().card)
          .border({ width: 0.5, color: this.approvalPalette().line })
          .borderRadius(12)
          .enabled(this.online && !this.busy)
          .onClick((): void => { this.onSubmit('stop'); });
      }
    }
    .width('100%');
  }
}
