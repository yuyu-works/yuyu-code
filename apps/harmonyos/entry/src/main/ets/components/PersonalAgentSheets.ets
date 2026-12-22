// Personal Agent bottom sheets (#408 PR 1E):
// 1. BotReassignSheet: lets the user move a routed request or handoff to another Bot or to self,
//    with an opt-in "Route similar tasks this way" switch matching v2 mockup 26-phone-reassign.png.
// 2. DeliverableSendBackSheet: shares exported artifacts or files via HarmonyOS ShareKit, exports
//    PDF only, copies a suggested reply, or saves to Files matching v2 mockup 25-phone-send-back.png.
// Both sheets dynamically bound list height via onAreaChange + TOP_INSET_KEY so controls never clip.

import { common } from '@kit.AbilityKit';
import {
  defaultArtifactExportFormat,
  eligibleReassignTargets,
  primaryArtifactDeliverable,
  primaryFileDeliverable,
  rawSessionIdOf,
  shouldUseArtifactExportRpcForPdf,
} from '@yuyu/kit';
import type {
  ArtifactExportFormat,
  ArtifactSummary,
  BotDeliverable,
  BotDeliverableArtifact,
  BotReassignParams,
  BotReassignResult,
  ReassignBotOption,
} from '@yuyu/kit';
import { BOTTOM_INSET_KEY, TOP_INSET_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import { HostCallError } from '../state/HostSessions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { formatReassignHostError, personalAgentCopy, YuyuPersonalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import {
  copyArtifactText,
  exportArtifactToDevice,
  exportOrShareDeliverableFile,
  shareArtifactViaSystemShare,
} from './ArtifactExportHelper';
import { BotAvatarView } from './BotAvatarView';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

// MARK: - 1. BotReassignSheet

@Component
export struct BotReassignSheet {
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop originBotId: string;
  @Prop requestId: string = '';
  @Prop handoffId: string = '';
  @Prop jobTitle: string = '';
  @Prop currentTargetBotId: string = '';
  @Prop isSelfAssigned: boolean = false;
  @Prop originalPromptUnavailable: boolean = false;
  @Prop defaultRuleNote: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  @State rememberRule: boolean = true;
  @State busyTargetId: string = '';
  @State errorText: string = '';
  @State needPromptFallback: boolean = false;
  @State replacementPrompt: string = '';
  @State pendingPromptOption: ReassignBotOption | null = null;
  @State outerHeight: number = 0;
  @State chromeHeight: number = 0;

  onDismiss: () => void = () => {};
  onReassigned: (result: BotReassignResult, targetName: string) => void = () => {};

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private isZh(): boolean {
    return this.lang.toLowerCase().startsWith('zh');
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private options(): ReassignBotOption[] {
    return eligibleReassignTargets(
      this.store.bots,
      this.hostId,
      this.originBotId,
      this.currentTargetBotId.length > 0 ? this.currentTargetBotId : null,
      this.isSelfAssigned,
      this.isZh(),
    );
  }

  private listMaxHeight(): number {
    if (this.outerHeight <= 0 || this.chromeHeight <= 0) {
      return 340;
    }
    const avail = this.outerHeight - this.topInset - this.bottomInset - this.chromeHeight - 36;
    return Math.max(140, Math.min(420, avail));
  }

  private canPickOption(opt: ReassignBotOption): boolean {
    if (!this.hostOnline() || this.busyTargetId.length > 0) return false;
    if (opt.isCurrent) return false;
    if (opt.disabledReason !== undefined && opt.disabledReason.length > 0) return false;
    return true;
  }

  private requiresReplacementPrompt(): boolean {
    return this.originalPromptUnavailable || this.needPromptFallback;
  }

  private async pickOption(opt: ReassignBotOption): Promise<void> {
    if (!this.canPickOption(opt)) return;
    const c = this.copy();
    if (this.requiresReplacementPrompt() && this.replacementPrompt.trim().length === 0) {
      this.pendingPromptOption = opt;
      this.needPromptFallback = true;
      this.errorText = c.reassignPromptRequiredHint;
      return;
    }
    this.busyTargetId = `${opt.kind}:${opt.botId}`;
    this.errorText = '';
    const params: BotReassignParams = {
      target: opt.kind === 'bot' ? { kind: 'bot', botId: opt.botId } : { kind: 'self' },
      rememberRule: this.rememberRule,
    };
    if (this.requestId.length > 0) {
      params.requestId = this.requestId;
    } else if (this.handoffId.length > 0) {
      params.handoffId = this.handoffId;
    }
    const trimmedPrompt = this.replacementPrompt.trim();
    if (trimmedPrompt.length > 0) {
      params.prompt = trimmedPrompt;
    }
    const note = this.defaultRuleNote.trim().length > 0 ? this.defaultRuleNote.trim() : this.jobTitle.trim();
    if (this.rememberRule && note.length > 0) {
      params.ruleNote = note;
    }
    try {
      const res = await this.store.reassignBotJob(this.hostId, params);
      if (res.originalPromptUnavailable === true && res.request === undefined && res.handoff === undefined) {
        this.needPromptFallback = true;
        this.pendingPromptOption = opt;
        this.errorText = '';
        return;
      }
      this.store.showToast(c.reassignSuccessToast.replace('{name}', opt.name), '', undefined, 'check-circle');
      this.onReassigned(res, opt.name);
      this.onDismiss();
    } catch (error) {
      if (error instanceof HostCallError) {
        const formatted = formatReassignHostError(error.code, error.reason, error.message, opt.name, this.lang);
        if (formatted.shouldRefreshBots) {
          void this.store.refreshBots(this.hostId);
        }
        if (formatted.shouldDismissSheet) {
          this.store.showToast(formatted.message);
          this.onDismiss();
          return;
        }
        this.errorText = formatted.message;
        return;
      }
      this.errorText = error instanceof Error && error.message.length > 0
        ? error.message
        : c.reassignFailedFallback;
    } finally {
      this.busyTargetId = '';
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor(this.palette.scrim)
        .onClick((): void => {
          if (this.busyTargetId.length === 0) this.onDismiss();
        });

      Column({ space: 0 }) {
        // Header block
        Column({ space: 2 }) {
          Row() {
            Column()
              .width(36)
              .height(4)
              .borderRadius(2)
              .backgroundColor(this.palette.lineStrong);
          }
          .width('100%')
          .justifyContent(FlexAlign.Center)
          .padding({ top: 10, bottom: 10 });

          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Text(this.copy().reassignSheetTitle)
                .fontSize(scaledFont(18, this.store.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontColor(this.palette.ink);
              if (this.jobTitle.length > 0) {
                Text(this.jobTitle)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);

            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink2 });
            }
            .width(30)
            .height(30)
            .borderRadius(15)
            .backgroundColor(this.palette.subtle)
            .accessibilityText(this.copy().cancelTaskAction)
            .onClick((): void => {
              if (this.busyTargetId.length === 0) this.onDismiss();
            });
          }
          .width('100%')
          .padding({ left: 18, right: 16, bottom: 12 })
          .alignItems(VerticalAlign.Center);
        }
        .onAreaChange((_oldVal: Area, nextVal: Area): void => {
          const h = Number(nextVal.height);
          if (Number.isFinite(h) && h > 0) this.chromeHeight = h + 104;
        });

        // Offline or error banner
        if (!this.hostOnline()) {
          Row({ space: 7 }) {
            YuyuIcon({ icon: 'wifi-off', iconSize: 14, tint: this.palette.warning });
            Text(this.copy().reassignHostOffline)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.warning)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 8, bottom: 8 })
          .backgroundColor(this.palette.warningTint);
        }

        if (this.errorText.length > 0) {
          Row({ space: 7 }) {
            YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.dangerStrong });
            Text(this.errorText)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.danger)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 8, bottom: 8 })
          .backgroundColor(this.palette.dangerTint);
        }

        if (this.requiresReplacementPrompt()) {
          Column({ space: 8 }) {
            Text(this.copy().reassignPromptRequiredHint)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .width('100%');
            TextArea({
              text: this.replacementPrompt,
              placeholder: this.copy().reassignPromptPlaceholder,
            })
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.ink3)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(12)
              .height(74)
              .width('100%')
              .onChange((val: string): void => {
                this.replacementPrompt = val;
              });
            if (this.pendingPromptOption !== null) {
              Button(this.copy().reassignPromptSubmit, { type: ButtonType.Normal })
                .height(38)
                .width('100%')
                .borderRadius(11)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.onFill)
                .backgroundColor(this.replacementPrompt.trim().length > 0 ? this.palette.control : this.palette.disabled)
                .enabled(this.replacementPrompt.trim().length > 0 && this.busyTargetId.length === 0 && this.hostOnline())
                .onClick((): void => {
                  const target = this.pendingPromptOption;
                  if (target !== null) void this.pickOption(target);
                });
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 8, bottom: 10 });
        }

        // Scrollable Bot target list
        Scroll() {
          Column({ space: 0 }) {
            if (this.options().length === 0) {
              Text(this.copy().reassignNoTargets)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .padding(18)
                .width('100%');
            } else {
              ForEach(this.options(), (opt: ReassignBotOption, idx: number) => {
                if (idx > 0) {
                  Divider()
                    .color(this.palette.lineSubtle)
                    .strokeWidth(0.5)
                    .margin({ left: 56, right: 12 });
                }
                Row({ space: 11 }) {
                  if (opt.bot !== undefined) {
                    BotAvatarView({
                      avatar: opt.bot.avatar,
                      avatarSize: 34,
                      fallbackName: opt.name,
                      botHostId: opt.bot.hostId,
                      botId: opt.bot.id,
                      botUpdatedAt: opt.bot.updatedAt,
                      customImageUrl: this.store.botAvatars[`${opt.bot.hostId}/${opt.bot.id}`] ?? '',
                      palette: this.palette,
                      isDark: this.isDark,
                      quiet: true,
                      reduceMotion: this.store.reduceMotion,
                    });
                  } else {
                    Stack({ alignContent: Alignment.Center }) {
                      YuyuIcon({ icon: 'bot', iconSize: 18, tint: this.palette.ink2 });
                    }
                    .width(34)
                    .height(34)
                    .borderRadius(10)
                    .backgroundColor(this.palette.subtle);
                  }

                  Column({ space: 2 }) {
                    Row({ space: 6 }) {
                      Text(opt.name)
                        .fontSize(scaledFont(15, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .flexShrink(1);
                      if (opt.disabledReason !== undefined && opt.disabledReason.length > 0) {
                        Text(opt.disabledReason)
                          .fontSize(scaledFont(11, this.store.textSizeIndex))
                          .fontColor(this.palette.warning)
                          .padding({ left: 6, right: 6, top: 1.5, bottom: 1.5 })
                          .backgroundColor(this.palette.warningTint)
                          .borderRadius(999);
                      }
                    }
                    .alignItems(VerticalAlign.Center);

                    if (opt.isCurrent) {
                      Text(this.copy().reassignCurrentLabel)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.control)
                        .maxLines(1);
                    } else if (opt.description.length > 0) {
                      Text(opt.description)
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(2)
                        .textOverflow({ overflow: TextOverflow.Ellipsis });
                    }
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);

                  if (this.busyTargetId === `${opt.kind}:${opt.botId}`) {
                    TurnDots({
                      phase: 'chase',
                      color: this.palette.control,
                      dotGridSize: 14,
                      reduceMotion: this.store.reduceMotion,
                    });
                  } else if (opt.isCurrent) {
                    YuyuIcon({ icon: 'check', iconSize: 17, tint: this.palette.control });
                  }
                }
                .width('100%')
                .padding({ left: 12, right: 12, top: 11, bottom: 11 })
                .opacity(this.canPickOption(opt) || opt.isCurrent ? 1 : 0.48)
                .accessibilityText(opt.isCurrent ? `${opt.name}, ${this.copy().reassignCurrentLabel}` : opt.name)
                .onClick((): void => { void this.pickOption(opt); });
              }, (o: ReassignBotOption): string => `${o.kind}:${o.botId}:${o.isCurrent ? 1 : 0}:${this.busyTargetId}`);
            }
          }
          .backgroundColor(this.palette.card)
          .borderRadius(16)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16 });
        }
        .constraintSize({ maxHeight: this.listMaxHeight() })
        .scrollBar(BarState.Off);

        // "Route similar tasks this way" toggle footer
        Row({ space: 12 }) {
          Column({ space: 2 }) {
            Text(this.copy().reassignRememberTitle)
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(this.copy().reassignRememberSubtitle)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          Toggle({ type: ToggleType.Switch, isOn: this.rememberRule })
            .selectedColor(this.palette.control)
            .enabled(this.busyTargetId.length === 0)
            .accessibilityText(this.copy().reassignRememberTitle)
            .onChange((isOn: boolean): void => {
              this.rememberRule = isOn;
            });
        }
        .width('100%')
        .padding(14)
        .margin({ left: 16, right: 16, top: 10, bottom: Math.max(16, this.bottomInset + 12) })
        .backgroundColor(this.palette.card)
        .borderRadius(16)
        .border({ width: 0.5, color: this.palette.line })
        .alignItems(VerticalAlign.Center);
      }
      .width('100%')
      .backgroundColor(this.palette.app)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line })
      .shadow({ radius: 24, color: this.isDark ? '#66000000' : '#26000000', offsetY: -4 });
    }
    .width('100%')
    .height('100%')
    .onAreaChange((_oldVal: Area, nextVal: Area): void => {
      const h = Number(nextVal.height);
      if (Number.isFinite(h) && h > 0) this.outerHeight = h;
    });
  }
}

// MARK: - 2. DeliverableSendBackSheet

@Component
export struct DeliverableSendBackSheet {
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop botId: string = '';
  @Prop jobTitle: string = '';
  @Prop replyTo: string = '';
  @Prop suggestedReply: string = '';
  @Prop parentSessionId: string = '';
  @Prop deliverables: BotDeliverable[] = [];
  @Prop standaloneArtifact: ArtifactSummary | null = null;
  @Prop standaloneVersion: number = 1;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  @State busyAction: string = '';
  @State errorText: string = '';
  @State outerHeight: number = 0;
  @State chromeHeight: number = 0;

  onDismiss: () => void = () => {};

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private sheetHeading(): string {
    const c = this.copy();
    const to = this.replyTo.trim();
    if (to.length > 0) return c.sendBackSheetTitleTo.replace('{to}', to);
    return c.sendBackSheetTitle;
  }

  private resolvedArtifactSummary(): ArtifactSummary | null {
    if (this.standaloneArtifact !== null) return this.standaloneArtifact;
    const art = primaryArtifactDeliverable(this.deliverables);
    if (art === undefined) return null;
    const isRemote = art.hostId !== null && art.hostId.length > 0 && art.hostId !== this.hostId;
    const sourceHostName = isRemote
      ? (this.store.hostById(art.hostId!)?.name ?? art.hostId!)
      : (this.store.hostById(this.hostId)?.name ?? this.hostId);
    const rawParentSid = this.parentSessionId.length > 0 ? rawSessionIdOf(this.parentSessionId) : '';
    return {
      id: art.artifactId,
      title: art.title,
      hostId: this.hostId,
      hostName: sourceHostName,
      kind: art.artifactType,
      version: art.version,
      project: art.projectPath,
      sessionId: rawParentSid,
      writing: false,
      updatedAt: Date.now(),
      deliverableSourceHostId: art.hostId,
      deliverableSessionId: rawParentSid.length > 0 ? rawParentSid : undefined,
    };
  }

  private resolvedArtifactVersion(): number {
    if (this.standaloneArtifact !== null) return this.standaloneVersion;
    const art = primaryArtifactDeliverable(this.deliverables);
    return art !== undefined ? art.version : 1;
  }

  private primaryExportFormat(): ArtifactExportFormat | 'pdf' {
    const art = this.resolvedArtifactSummary();
    if (art !== null) {
      return defaultArtifactExportFormat(art.kind);
    }
    return 'pdf';
  }

  private isRemoteProxiedArtifact(art: ArtifactSummary): boolean {
    return art.deliverableSourceHostId !== undefined &&
      art.deliverableSourceHostId !== null &&
      art.deliverableSourceHostId.length > 0 &&
      art.deliverableSourceHostId !== art.hostId;
  }

  private canExportPdfOption(): boolean {
    const art = this.resolvedArtifactSummary();
    if (art === null) return false;
    // Typed artifacts (`document`, `slides`, `sheet`) export PDF via `artifacts.export` (which
    // supports cross-host proxy) and have a different primary format (`docx`/`pptx`/`xlsx`).
    return shouldUseArtifactExportRpcForPdf(art.kind);
  }

  private hasAnyFileOrArtifact(): boolean {
    const art = this.resolvedArtifactSummary();
    if (art !== null) {
      if (this.isRemoteProxiedArtifact(art) && !shouldUseArtifactExportRpcForPdf(art.kind)) {
        return false;
      }
      return true;
    }
    return primaryFileDeliverable(this.deliverables) !== undefined;
  }

  private uiContext(): common.UIAbilityContext | undefined {
    try {
      return this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    } catch {
      return undefined;
    }
  }

  private async runShareFiles(pdfOnly: boolean): Promise<void> {
    if (this.busyAction.length > 0) return;
    this.busyAction = pdfOnly ? 'pdf' : 'share';
    this.errorText = '';
    try {
      const ctx = this.uiContext();
      const art = this.resolvedArtifactSummary();
      if (art !== null) {
        const format: ArtifactExportFormat | 'pdf' = pdfOnly ? 'pdf' : this.primaryExportFormat();
        await shareArtifactViaSystemShare(
          this.store,
          ctx,
          art,
          this.resolvedArtifactVersion(),
          format,
          this.lang,
        );
        this.onDismiss();
        return;
      }
      const file = primaryFileDeliverable(this.deliverables);
      if (file !== undefined) {
        await exportOrShareDeliverableFile(this.store, ctx, this.hostId, this.botId, file, false, this.lang);
        this.onDismiss();
      }
    } catch (error) {
      this.errorText = error instanceof Error && error.message.length > 0
        ? error.message
        : this.copy().sendBackExportFailed;
    } finally {
      this.busyAction = '';
    }
  }

  private async runSaveToFiles(): Promise<void> {
    if (this.busyAction.length > 0) return;
    this.busyAction = 'save';
    this.errorText = '';
    try {
      const ctx = this.uiContext();
      const art = this.resolvedArtifactSummary();
      if (art !== null) {
        await exportArtifactToDevice(
          this.store,
          ctx,
          art,
          this.resolvedArtifactVersion(),
          this.primaryExportFormat(),
          this.lang,
        );
        this.onDismiss();
        return;
      }
      const file = primaryFileDeliverable(this.deliverables);
      if (file !== undefined) {
        await exportOrShareDeliverableFile(this.store, ctx, this.hostId, this.botId, file, true, this.lang);
        this.onDismiss();
      }
    } catch (error) {
      this.errorText = error instanceof Error && error.message.length > 0
        ? error.message
        : this.copy().sendBackExportFailed;
    } finally {
      this.busyAction = '';
    }
  }

  private runCopyReply(): void {
    const text = this.suggestedReply.trim();
    if (text.length === 0) return;
    copyArtifactText(text);
    this.store.showToast(this.copy().resultCopiedReplyToast, '', undefined, 'check-circle');
    this.onDismiss();
  }

  private listMaxHeight(): number {
    if (this.outerHeight <= 0 || this.chromeHeight <= 0) return 360;
    const avail = this.outerHeight - this.topInset - this.bottomInset - this.chromeHeight - 28;
    return Math.max(160, Math.min(420, avail));
  }

  @Builder
  private ActionRow(
    icon: string,
    title: string,
    subtitle: string,
    primaryTone: boolean,
    busyKey: string,
    onTap: () => void,
  ) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.busyAction === busyKey) {
          TurnDots({
            phase: 'chase',
            color: primaryTone ? this.palette.control : this.palette.ink2,
            dotGridSize: 15,
            reduceMotion: this.store.reduceMotion,
          });
        } else {
          YuyuIcon({
            icon,
            iconSize: 18,
            tint: primaryTone ? this.palette.control : this.palette.ink,
          });
        }
      }
      .width(38)
      .height(38)
      .borderRadius(11)
      .backgroundColor(primaryTone ? this.palette.controlTint : this.palette.subtle);

      Column({ space: 2 }) {
        Text(title)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1);
        if (subtitle.length > 0) {
          Text(subtitle)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .opacity(this.busyAction.length === 0 || this.busyAction === busyKey ? 1 : 0.45)
    .accessibilityText(title)
    .onClick((): void => {
      if (this.busyAction.length === 0) onTap();
    });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor(this.palette.scrim)
        .onClick((): void => {
          if (this.busyAction.length === 0) this.onDismiss();
        });

      Column({ space: 0 }) {
        Column({ space: 2 }) {
          Row() {
            Column()
              .width(36)
              .height(4)
              .borderRadius(2)
              .backgroundColor(this.palette.lineStrong);
          }
          .width('100%')
          .justifyContent(FlexAlign.Center)
          .padding({ top: 10, bottom: 10 });

          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Text(this.sheetHeading())
                .fontSize(scaledFont(18, this.store.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontColor(this.palette.ink);
              if (this.jobTitle.length > 0) {
                Text(this.jobTitle)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);

            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 15, tint: this.palette.ink2 });
            }
            .width(30)
            .height(30)
            .borderRadius(15)
            .backgroundColor(this.palette.subtle)
            .accessibilityText(this.copy().cancelTaskAction)
            .onClick((): void => {
              if (this.busyAction.length === 0) this.onDismiss();
            });
          }
          .width('100%')
          .padding({ left: 18, right: 16, bottom: 12 })
          .alignItems(VerticalAlign.Center);
        }
        .onAreaChange((_oldVal: Area, nextVal: Area): void => {
          const h = Number(nextVal.height);
          if (Number.isFinite(h) && h > 0) this.chromeHeight = h + 24;
        });

        if (this.errorText.length > 0) {
          Row({ space: 7 }) {
            YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.dangerStrong });
            Text(this.errorText)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.danger)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 8, bottom: 8 })
          .backgroundColor(this.palette.dangerTint);
        }

        Scroll() {
          Column({ space: 0 }) {
            if (this.hasAnyFileOrArtifact()) {
              this.ActionRow(
                'external',
                this.busyAction === 'share' ? this.copy().sendBackExporting : this.copy().sendBackShareFiles,
                this.copy().sendBackShareFilesSub,
                true,
                'share',
                (): void => { void this.runShareFiles(false); },
              );
            }
            if (this.suggestedReply.trim().length > 0) {
              if (this.hasAnyFileOrArtifact()) {
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 64, right: 12 });
              }
              this.ActionRow(
                'copy',
                this.copy().sendBackCopyReply,
                this.copy().sendBackCopyReplySub,
                !this.hasAnyFileOrArtifact(),
                'copy',
                (): void => this.runCopyReply(),
              );
            }
            if (this.canExportPdfOption()) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 64, right: 12 });
              this.ActionRow(
                'file',
                this.busyAction === 'pdf' ? this.copy().sendBackExporting : this.copy().sendBackSharePdf,
                this.copy().sendBackSharePdfSub,
                false,
                'pdf',
                (): void => { void this.runShareFiles(true); },
              );
            }
            if (this.hasAnyFileOrArtifact()) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 64, right: 12 });
              this.ActionRow(
                'folder',
                this.busyAction === 'save' ? this.copy().sendBackExporting : this.copy().sendBackSaveToFiles,
                this.copy().sendBackSaveToFilesSub,
                false,
                'save',
                (): void => { void this.runSaveToFiles(); },
              );
            }
          }
          .backgroundColor(this.palette.card)
          .borderRadius(16)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ left: 16, right: 16, bottom: Math.max(16, this.bottomInset + 12) });
        }
        .constraintSize({ maxHeight: this.listMaxHeight() })
        .scrollBar(BarState.Off);
      }
      .width('100%')
      .backgroundColor(this.palette.app)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line })
      .shadow({ radius: 24, color: this.isDark ? '#66000000' : '#26000000', offsetY: -4 });
    }
    .width('100%')
    .height('100%')
    .onAreaChange((_oldVal: Area, nextVal: Area): void => {
      const h = Number(nextVal.height);
      if (Number.isFinite(h) && h > 0) this.outerHeight = h;
    });
  }
}
