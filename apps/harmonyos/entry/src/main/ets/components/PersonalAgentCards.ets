// Personal Agent thread cards (#408 PR 1E), aligned with v2 phone mockups (24-phone-back.png,
// 25-phone-send-back.png, 26-phone-reassign.png, 27-phone-back-dark.png, 10-states-light.png):
// 1. PersonalAgentReceiptRow: concise routing receipt ("To Bot / Doing it itself", job title,
//    plain-language status, Reassign trigger, and collapsible plain-language Details).
// 2. PersonalAgentDeliverableCard: returned result card with Bot header, duration, summary,
//    clickable artifact/file rows, suggested reply copy block, "Ask for changes", and "Send back".

import { common } from '@kit.AbilityKit';
import {
  buildRevisionPromptForDeliverable,
  formatDeliverableSize,
  formatDurationShort,
  previewableDeliverables,
  rawSessionIdOf,
} from '@yuyu/kit';
import type {
  ArtifactSummary,
  BotDeliverable,
  BotDeliverableArtifact,
  BotDeliverableFile,
  BotReassignRef,
  BotReassignResult,
  BotRequestStatus,
  BotRoutingMeta,
  BotView,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { personalAgentCopy, YuyuPersonalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { copyArtifactText, exportOrShareDeliverableFile } from './ArtifactExportHelper';
import { BotAvatarView } from './BotAvatarView';
import { BotReassignSheet, DeliverableSendBackSheet } from './PersonalAgentSheets';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

interface ReceiptStatusStyle {
  text: string;
  ink: string;
  icon: string;
  running: boolean;
  dot: boolean;
}

// MARK: - 1. PersonalAgentReceiptRow

@Component
export struct PersonalAgentReceiptRow {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop originBotId: string;
  @Prop targetBotId: string = '';
  @Prop targetBotName: string = '';
  @Prop isSelfAssigned: boolean = false;
  @Prop requestId: string = '';
  @Prop handoffId: string = '';
  @Prop jobTitle: string = '';
  @Prop targetHostName: string = '';
  @Prop projectName: string = '';
  @Prop workspace: boolean = false;
  @Prop status: BotRequestStatus = 'queued';
  @Prop errorReason: string = '';
  @Prop reassignedTo: BotReassignRef | undefined = undefined;
  @Prop routingReason: string = '';
  @Prop routingMeta: BotRoutingMeta | undefined = undefined;
  @Prop originalPromptUnavailable: boolean = false;
  @Prop canOpenSession: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  @State detailsOpen: boolean = false;
  @State reassignOpen: boolean = false;
  @State busyAction: string = '';

  onOpenSession: () => void = () => {};
  onRetry: () => void = () => {};
  onCancel: () => void = () => {};
  onReassigned: (result: BotReassignResult, targetName: string) => void = () => {};

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private targetBot(): BotView | undefined {
    const id = this.isSelfAssigned ? this.originBotId : (this.targetBotId.length > 0 ? this.targetBotId : this.originBotId);
    return this.store.botById(this.hostId, id);
  }

  private displayTargetName(): string {
    if (this.targetBotName.length > 0) return this.targetBotName;
    const bot = this.targetBot();
    return bot !== undefined ? bot.name : this.copy().assistantDefaultName;
  }

  private isReassigned(): boolean {
    return this.reassignedTo !== undefined;
  }

  private canReassign(): boolean {
    if (this.isReassigned()) return false;
    if (this.requestId.length === 0 && this.handoffId.length === 0) return false;
    return this.status !== 'cancelled' && this.status !== 'expired';
  }

  private canCancel(): boolean {
    if (this.isReassigned() || this.requestId.length === 0) return false;
    return this.status === 'queued' || this.status === 'running' ||
      this.status === 'waiting_host' || this.status === 'waiting_user' || this.status === 'received';
  }

  private statusStyle(): ReceiptStatusStyle {
    const c = this.copy();
    if (this.isReassigned()) {
      const movedName = this.reassignedTo?.botName ?? '';
      return {
        text: movedName.length > 0 ? c.statusReassignedTo.replace('{name}', movedName) : c.statusReassigned,
        ink: this.palette.ink3,
        icon: '',
        running: false,
        dot: false,
      };
    }
    switch (this.status) {
      case 'running':
        return { text: c.statusWorking, ink: this.palette.fox, icon: '', running: true, dot: false };
      case 'queued':
      case 'received':
        return { text: c.statusQueued, ink: this.palette.ink3, icon: '', running: false, dot: false };
      case 'waiting_host':
        return { text: c.statusWaitingHost, ink: this.palette.warning, icon: 'clock', running: false, dot: false };
      case 'waiting_user':
      case 'approval_timeout':
        return { text: c.statusWaitingUser, ink: this.palette.att, icon: '', running: false, dot: true };
      case 'delivered':
        return { text: c.statusReturned, ink: this.palette.success, icon: 'check', running: false, dot: false };
      case 'failed':
        return { text: c.statusFailed, ink: this.palette.dangerStrong, icon: 'alert', running: false, dot: false };
      case 'expired':
        return { text: c.statusExpired, ink: this.palette.ink3, icon: 'clock', running: false, dot: false };
      case 'cancelled':
        return { text: c.statusCancelled, ink: this.palette.ink3, icon: '', running: false, dot: false };
      default:
        return { text: c.statusQueued, ink: this.palette.ink3, icon: '', running: false, dot: false };
    }
  }

  private cardBorderColor(): string {
    if (this.isReassigned()) return this.palette.lineSubtle;
    if (this.status === 'waiting_user' || this.status === 'approval_timeout') return this.palette.attRing;
    if (this.status === 'waiting_host') return this.palette.warning;
    if (this.status === 'failed') return this.palette.dangerBorder;
    return this.palette.line;
  }

  private effectiveRoutingReason(): string {
    const direct = this.routingReason.trim();
    if (direct.length > 0) return direct;
    return (this.routingMeta?.reason ?? '').trim();
  }

  private whereDetail(): string {
    const parts: string[] = [];
    const host = (this.routingMeta?.hostName ?? this.targetHostName).trim();
    if (host.length > 0) parts.push(host);
    const place = this.workspace
      ? this.copy().detailsWorkspaceValue
      : (this.routingMeta?.projectName ?? this.projectName).trim();
    if (place.length > 0) parts.push(place);
    return parts.join(' · ');
  }

  private hasDetails(): boolean {
    return this.whereDetail().length > 0 ||
      this.effectiveRoutingReason().length > 0 ||
      (this.routingMeta?.visibleScope ?? '').length > 0;
  }

  @Builder
  private MoreMenu() {
    Menu() {
      if (this.hasDetails()) {
        MenuItem({ content: this.detailsOpen ? this.copy().hideDetailsAction : this.copy().detailsAction })
          .onClick((): void => { this.detailsOpen = !this.detailsOpen; });
      }
      if (this.canReassign()) {
        MenuItem({ content: this.copy().reassignAction })
          .enabled(this.store.isHostConnected(this.hostId))
          .onClick((): void => { this.reassignOpen = true; });
      }
      if (this.canOpenSession) {
        MenuItem({ content: this.copy().openSessionAction })
          .onClick((): void => this.onOpenSession());
      }
      if (this.canCancel()) {
        MenuItem({ content: this.copy().cancelTaskAction })
          .enabled(this.store.isHostConnected(this.hostId))
          .onClick((): void => this.onCancel());
      }
    }
  }

  @Builder
  private ReassignSheetBuilder() {
    BotReassignSheet({
      store: this.store,
      hostId: this.hostId,
      originBotId: this.originBotId,
      requestId: this.requestId,
      handoffId: this.handoffId,
      jobTitle: this.jobTitle,
      currentTargetBotId: this.targetBotId,
      isSelfAssigned: this.isSelfAssigned,
      originalPromptUnavailable: this.originalPromptUnavailable,
      defaultRuleNote: this.effectiveRoutingReason().length > 0 ? this.effectiveRoutingReason() : this.jobTitle,
      palette: this.palette,
      lang: this.lang,
      isDark: this.isDark,
      onDismiss: (): void => { this.reassignOpen = false; },
      onReassigned: (res: BotReassignResult, name: string): void => this.onReassigned(res, name),
    });
  }

  build() {
    Column({ space: 0 }) {
      // Main ticket row
      Row({ space: 10 }) {
        if (this.targetBot() !== undefined) {
          BotAvatarView({
            avatar: this.targetBot()!.avatar,
            avatarSize: 28,
            fallbackName: this.displayTargetName(),
            botHostId: this.hostId,
            botId: this.targetBot()!.id,
            botUpdatedAt: this.targetBot()!.updatedAt,
            customImageUrl: this.store.botAvatars[`${this.hostId}/${this.targetBot()!.id}`] ?? '',
            palette: this.palette,
            isDark: this.isDark,
            quiet: true,
            reduceMotion: this.store.reduceMotion,
          });
        } else {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'bot', iconSize: 15, tint: this.palette.ink2 });
          }
          .width(28)
          .height(28)
          .borderRadius(8)
          .backgroundColor(this.palette.subtle);
        }

        Column({ space: 2 }) {
          Text(this.isSelfAssigned
            ? this.copy().handledBySelf
            : `${this.copy().handedToPrefix} ${this.displayTargetName()}`)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.isReassigned() ? this.palette.ink3 : this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          if (this.jobTitle.length > 0) {
            Text(this.jobTitle)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        Row({ space: 4 }) {
          if (this.statusStyle().running) {
            TurnDots({
              phase: 'chase',
              color: this.statusStyle().ink,
              dotGridSize: 11,
              reduceMotion: this.store.reduceMotion,
            });
          } else if (this.statusStyle().dot) {
            Column().width(7).height(7).borderRadius(3.5).backgroundColor(this.palette.attDot);
          } else if (this.statusStyle().icon.length > 0) {
            YuyuIcon({ icon: this.statusStyle().icon, iconSize: 13, tint: this.statusStyle().ink });
          }
          Text(this.statusStyle().text)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.statusStyle().ink)
            .maxLines(1);
        }
        .alignItems(VerticalAlign.Center);

        if (this.canReassign() && this.status !== 'delivered') {
          Text(this.copy().reassignAction)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ left: 7, right: 7, top: 4, bottom: 4 })
            .borderRadius(8)
            .backgroundColor(this.palette.controlTint)
            .accessibilityText(this.copy().reassignAction)
            .onClick((): void => { this.reassignOpen = true; });
        }

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'more', iconSize: 14, tint: this.palette.ink3 });
        }
        .width(26)
        .height(26)
        .borderRadius(13)
        .accessibilityText(this.copy().moreAction)
        .bindMenu(this.MoreMenu);
      }
      .width('100%')
      .padding({ left: 12, right: 10, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center)
      .onClick((): void => {
        if (this.canOpenSession) {
          this.onOpenSession();
        } else if (this.hasDetails()) {
          this.detailsOpen = !this.detailsOpen;
        }
      });

      // Plain-language collapsible Details (hidden by default)
      if (this.detailsOpen && this.hasDetails()) {
        Column({ space: 5 }) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          if (this.whereDetail().length > 0) {
            Row({ space: 10 }) {
              Text(this.copy().detailsWhereLabel)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width(72);
              Text(this.whereDetail())
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Top);
          }
          if (this.effectiveRoutingReason().length > 0) {
            Row({ space: 10 }) {
              Text(this.copy().detailsWhyLabel)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width(72);
              Text(this.effectiveRoutingReason())
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Top);
          }
          if ((this.routingMeta?.visibleScope ?? '').length > 0) {
            Row({ space: 10 }) {
              Text(this.copy().detailsCanSeeLabel)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width(72);
              Text(this.routingMeta!.visibleScope!)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Top);
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, bottom: 10 });
      }

      // Offline host footer
      if (!this.isReassigned() && this.status === 'waiting_host') {
        Row({ space: 8 }) {
          Text(this.copy().waitingHostOfflineNote.replace(
            '{host}',
            this.targetHostName.length > 0 ? this.targetHostName : this.hostId,
          ))
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.warning)
            .layoutWeight(1);
          if (this.canCancel()) {
            Text(this.copy().cancelTaskAction)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .padding({ left: 8, right: 8, top: 4, bottom: 4 })
              .borderRadius(8)
              .backgroundColor(this.palette.subtle)
              .onClick((): void => this.onCancel());
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 7, bottom: 9 })
        .backgroundColor(this.palette.warningTint)
        .alignItems(VerticalAlign.Center);
      }

      // Expired host footer with retry path
      if (!this.isReassigned() && this.status === 'expired') {
        Row({ space: 8 }) {
          Text(this.copy().expiredHostNote.replace(
            '{host}',
            this.targetHostName.length > 0 ? this.targetHostName : this.hostId,
          ))
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
          if (this.requestId.length > 0) {
            Text(this.copy().retryTaskAction)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .padding({ left: 8, right: 8, top: 4, bottom: 4 })
              .borderRadius(8)
              .backgroundColor(this.palette.subtle)
              .enabled(this.store.isHostConnected(this.hostId))
              .onClick((): void => this.onRetry());
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 7, bottom: 9 })
        .backgroundColor(this.palette.subtle)
        .alignItems(VerticalAlign.Center);
      }

      // Failed footer with two clear paths: Try again / Hand to another
      if (!this.isReassigned() && this.status === 'failed') {
        Column({ space: 8 }) {
          if (this.errorReason.trim().length > 0) {
            Text(this.errorReason.trim())
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.danger)
              .maxLines(3)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%');
          }
          Row({ space: 8 }) {
            if (this.requestId.length > 0) {
              Button(this.copy().retryTaskAction, { type: ButtonType.Normal })
                .height(32)
                .padding({ left: 12, right: 12 })
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.lineStrong })
                .borderRadius(9)
                .enabled(this.store.isHostConnected(this.hostId))
                .onClick((): void => this.onRetry());
            }
            if (this.canReassign()) {
              Button(this.copy().handToSomeoneElse, { type: ButtonType.Normal })
                .height(32)
                .padding({ left: 12, right: 12 })
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2)
                .backgroundColor(this.palette.subtle)
                .borderRadius(9)
                .enabled(this.store.isHostConnected(this.hostId))
                .onClick((): void => { this.reassignOpen = true; });
            }
          }
          .width('100%');
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 10 })
        .backgroundColor(this.palette.dangerTint);
      }
    }
    .width('100%')
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({
      width: (this.status === 'waiting_user' || this.status === 'waiting_host' || this.status === 'failed') && !this.isReassigned()
        ? 1 : 0.5,
      color: this.cardBorderColor(),
    })
    .clip(true)
    .opacity(this.isReassigned() ? 0.62 : 1)
    .bindContentCover(this.reassignOpen, this.ReassignSheetBuilder(), {
      modalTransition: ModalTransition.NONE,
      backgroundColor: Color.Transparent,
      onDisappear: (): void => { this.reassignOpen = false; },
    });
  }
}

// MARK: - 2. PersonalAgentDeliverableCard

@Component
export struct PersonalAgentDeliverableCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop botId: string;
  @Prop botName: string = '';
  @Prop isSelf: boolean = false;
  @Prop isFailed: boolean = false;
  @Prop title: string = '';
  @Prop summary: string = '';
  @Prop tookMs: number | undefined = undefined;
  @Prop loadingFiles: boolean = false;
  @Prop deliverables: BotDeliverable[] = [];
  @Prop suggestedReply: string = '';
  @Prop replyTo: string = '';
  @Prop parentSessionId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  @State sendBackOpen: boolean = false;
  @State busyFile: string = '';

  onOpenArtifact: (art: ArtifactSummary) => void = () => {};
  onAskToRevise: (prompt: string) => void = () => {};

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private isZh(): boolean {
    return this.lang.toLowerCase().startsWith('zh');
  }

  private senderBot(): BotView | undefined {
    return this.store.botById(this.hostId, this.botId);
  }

  private senderName(): string {
    if (this.botName.length > 0) return this.botName;
    const bot = this.senderBot();
    return bot !== undefined ? bot.name : this.copy().assistantDefaultName;
  }

  private headerSubtitle(): string {
    const c = this.copy();
    const verb = this.isFailed
      ? c.resultFailedSuffix
      : (this.isSelf ? c.resultSelfDoneSuffix : c.resultReturnedSuffix);
    const dur = formatDurationShort(this.tookMs, this.isZh());
    return dur.length > 0 ? `${verb} · ${c.resultTookPrefix} ${dur}` : verb;
  }

  private visibleDeliverables(): BotDeliverable[] {
    return previewableDeliverables(this.deliverables);
  }

  private isDeliverableSourceOnline(_item: BotDeliverable): boolean {
    // Both artifacts (proxied via Home Host) and workspace delivery files are fetched through the
    // Bot's Home Host (`this.hostId`). Do not block remote artifacts just because the phone has no
    // direct connection to the remote computer; if that computer is offline from Home Host, opening
    // surfaces the dedicated `host_offline` recovery state in ArtifactViewerPage.
    return this.store.isHostConnected(this.hostId);
  }

  private deliverableIcon(item: BotDeliverable): string {
    if (item.kind === 'artifact') {
      if (item.artifactType === 'sheet') return 'artifacts';
      if (item.artifactType === 'slides') return 'layers';
      if (item.artifactType === 'canvas') return 'layers';
      if (item.artifactType === 'page') return 'globe';
      return 'doc';
    }
    if (item.kind === 'file') {
      const lower = item.name.toLowerCase();
      if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.webp')) {
        return 'camera';
      }
      if (lower.endsWith('.pdf') || lower.endsWith('.docx') || lower.endsWith('.md')) {
        return 'doc';
      }
      return 'file';
    }
    return 'file';
  }

  private deliverableTitle(item: BotDeliverable): string {
    if (item.kind === 'artifact') return item.title;
    if (item.kind === 'file') return item.name;
    return this.title;
  }

  private deliverableMeta(item: BotDeliverable): string {
    const c = this.copy();
    if (!this.isDeliverableSourceOnline(item)) {
      return c.resultSourceOffline;
    }
    if (item.kind === 'artifact') {
      let label = c.resultFileKindPage;
      if (item.artifactType === 'sheet') label = c.resultFileKindSheet;
      else if (item.artifactType === 'document') label = c.resultFileKindDoc;
      else if (item.artifactType === 'slides') label = c.resultFileKindSlides;
      else if (item.artifactType === 'canvas') label = c.resultFileKindCanvas;
      const parts: string[] = [label, `v${item.version}`];
      const sz = item.bytes !== undefined ? formatDeliverableSize(item.bytes) : '';
      if (sz.length > 0) parts.push(sz);
      return parts.join(' · ');
    }
    if (item.kind === 'file') {
      const lower = item.name.toLowerCase();
      let label = c.resultFileKindFile;
      if (lower.endsWith('.pdf')) label = c.resultFileKindPdf;
      else if (lower.endsWith('.xlsx') || lower.endsWith('.csv')) label = c.resultFileKindSheet;
      else if (lower.endsWith('.docx') || lower.endsWith('.md')) label = c.resultFileKindDoc;
      else if (lower.endsWith('.pptx')) label = c.resultFileKindSlides;
      else if (lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.webp')) {
        label = c.resultFileKindImage;
      }
      const sz = formatDeliverableSize(item.bytes);
      return sz.length > 0 ? `${label} · ${sz}` : label;
    }
    return '';
  }

  private openArtifactDeliverable(art: BotDeliverableArtifact): void {
    if (!this.store.isHostConnected(this.hostId)) {
      this.store.showToast(this.copy().resultSourceOffline);
      return;
    }
    const isRemote = art.hostId !== null && art.hostId.length > 0 && art.hostId !== this.hostId;
    const sourceHostName = isRemote
      ? (this.store.hostById(art.hostId!)?.name ?? art.hostId!)
      : (this.store.hostById(this.hostId)?.name ?? this.hostId);
    const rawParentSid = this.parentSessionId.length > 0 ? rawSessionIdOf(this.parentSessionId) : '';
    const summary: ArtifactSummary = {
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
    this.onOpenArtifact(summary);
  }

  private async openFileDeliverable(file: BotDeliverableFile): Promise<void> {
    if (this.busyFile.length > 0) return;
    if (!this.store.isHostConnected(this.hostId)) {
      this.store.showToast(this.copy().resultSourceOffline);
      return;
    }
    this.busyFile = file.relativePath;
    try {
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
      await exportOrShareDeliverableFile(this.store, ctx, this.hostId, this.botId, file, false, this.lang);
    } catch (error) {
      this.store.showToast(error instanceof Error ? error.message : this.copy().sendBackExportFailed, '', undefined, 'alert');
    } finally {
      this.busyFile = '';
    }
  }

  @Builder
  private SendBackSheetBuilder() {
    DeliverableSendBackSheet({
      store: this.store,
      hostId: this.hostId,
      botId: this.botId,
      jobTitle: this.title,
      replyTo: this.replyTo,
      suggestedReply: this.suggestedReply,
      parentSessionId: this.parentSessionId,
      deliverables: this.deliverables,
      palette: this.palette,
      lang: this.lang,
      isDark: this.isDark,
      onDismiss: (): void => { this.sendBackOpen = false; },
    });
  }

  build() {
    Column({ space: 10 }) {
      // Header: Bot avatar + "Name returned · Took 6m"
      Row({ space: 7 }) {
        if (this.senderBot() !== undefined) {
          BotAvatarView({
            avatar: this.senderBot()!.avatar,
            avatarSize: 20,
            fallbackName: this.senderName(),
            botHostId: this.hostId,
            botId: this.senderBot()!.id,
            botUpdatedAt: this.senderBot()!.updatedAt,
            customImageUrl: this.store.botAvatars[`${this.hostId}/${this.senderBot()!.id}`] ?? '',
            palette: this.palette,
            isDark: this.isDark,
            quiet: true,
            reduceMotion: this.store.reduceMotion,
          });
        } else {
          YuyuIcon({ icon: 'bot', iconSize: 15, tint: this.palette.ink2 });
        }
        Text(this.senderName())
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1);
        Text(this.headerSubtitle())
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.isFailed ? this.palette.danger : this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.title.length > 0) {
        Text(this.title)
          .fontSize(scaledFont(16, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .width('100%');
      }

      if (this.summary.trim().length > 0) {
        Text(this.summary.trim())
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .lineHeight(scaledFont(20, this.store.textSizeIndex))
          .width('100%');
      }

      // Loading skeleton while files arrive
      if (this.loadingFiles && this.visibleDeliverables().length === 0) {
        Column({ space: 8 }) {
          Row({ space: 10 }) {
            Column().width(32).height(32).borderRadius(8).backgroundColor(this.palette.lineSubtle);
            Column({ space: 5 }) {
              Column().width('68%').height(12).borderRadius(4).backgroundColor(this.palette.lineSubtle);
              Column().width('40%').height(10).borderRadius(4).backgroundColor(this.palette.lineSubtle);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
          }
          .width('100%')
          .padding(10)
          .backgroundColor(this.palette.subtle)
          .borderRadius(12);
        }
        .width('100%');
      }

      // Previewable deliverables (artifacts + files)
      if (this.visibleDeliverables().length > 0) {
        Column({ space: 0 }) {
          ForEach(this.visibleDeliverables(), (item: BotDeliverable, idx: number) => {
            if (idx > 0) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 50, right: 10 });
            }
            Row({ space: 10 }) {
              Stack({ alignContent: Alignment.Center }) {
                if (item.kind === 'file' && this.busyFile === item.relativePath) {
                  TurnDots({
                    phase: 'chase',
                    color: this.palette.control,
                    dotGridSize: 13,
                    reduceMotion: this.store.reduceMotion,
                  });
                } else {
                  YuyuIcon({
                    icon: this.deliverableIcon(item),
                    iconSize: 18,
                    tint: this.isDeliverableSourceOnline(item) ? this.palette.control : this.palette.faint,
                  });
                }
              }
              .width(34)
              .height(34)
              .borderRadius(9)
              .backgroundColor(this.palette.card);

              Column({ space: 2 }) {
                Text(this.deliverableTitle(item))
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(this.deliverableMeta(item))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.isDeliverableSourceOnline(item) ? this.palette.ink3 : this.palette.warning)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);

              YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 10, right: 10, top: 9, bottom: 9 })
            .opacity(this.isDeliverableSourceOnline(item) ? 1 : 0.65)
            .accessibilityText(`${this.deliverableTitle(item)}, ${this.deliverableMeta(item)}`)
            .onClick((): void => {
              if (item.kind === 'artifact') {
                this.openArtifactDeliverable(item);
              } else if (item.kind === 'file') {
                void this.openFileDeliverable(item);
              }
            });
          }, (d: BotDeliverable, i: number): string =>
            d.kind === 'artifact'
              ? `art:${d.artifactId}:${d.version}`
              : (d.kind === 'file' ? `file:${d.relativePath}:${this.busyFile}` : `code:${i}`));
        }
        .width('100%')
        .backgroundColor(this.palette.subtle)
        .borderRadius(13)
        .border({ width: 0.5, color: this.palette.lineSubtle });
      }

      // Suggested reply card with copy icon
      if (this.suggestedReply.trim().length > 0) {
        Row({ space: 10 }) {
          Column({ space: 3 }) {
            Text(this.replyTo.trim().length > 0
              ? this.copy().resultSuggestedReplyTo.replace('{to}', this.replyTo.trim())
              : this.copy().resultSuggestedReplyDefault)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
            Text(this.suggestedReply.trim())
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .lineHeight(scaledFont(19, this.store.textSizeIndex));
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'copy', iconSize: 16, tint: this.palette.ink2 });
          }
          .width(32)
          .height(32)
          .borderRadius(9)
          .backgroundColor(this.palette.subtle)
          .accessibilityText(this.copy().resultCopyReply)
          .onClick((): void => {
            copyArtifactText(this.suggestedReply.trim());
            this.store.showToast(this.copy().resultCopiedReplyToast, '', undefined, 'check-circle');
          });
        }
        .width('100%')
        .padding({ left: 11, right: 9, top: 9, bottom: 9 })
        .border({ width: { top: 0.5 }, color: this.palette.lineSubtle })
        .alignItems(VerticalAlign.Top);
      }

      // Footer actions: secondary "Ask for changes" + primary "Send back"
      if (!this.isFailed) {
        Row({ space: 10 }) {
          Button(this.copy().resultAskToRevise, { type: ButtonType.Normal })
            .layoutWeight(1)
            .height(42)
            .borderRadius(21)
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.lineStrong })
            .accessibilityText(this.copy().resultAskToRevise)
            .onClick((): void => {
              this.onAskToRevise(buildRevisionPromptForDeliverable(this.title, this.isZh()));
            });

          if (this.visibleDeliverables().length > 0 || this.suggestedReply.trim().length > 0) {
            Button(this.copy().resultSendBack, { type: ButtonType.Normal })
              .layoutWeight(1)
              .height(42)
              .borderRadius(21)
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .backgroundColor(this.palette.controlTint)
              .border({ width: 0.8, color: this.palette.control })
              .accessibilityText(this.copy().resultSendBack)
              .onClick((): void => { this.sendBackOpen = true; });
          }
        }
        .width('100%')
        .margin({ top: 2 });
      }
    }
    .width('100%')
    .padding(14)
    .backgroundColor(this.palette.card)
    .borderRadius(16)
    .border({
      width: this.isFailed ? 1 : 0.5,
      color: this.isFailed ? this.palette.dangerBorder : this.palette.line,
    })
    .bindContentCover(this.sendBackOpen, this.SendBackSheetBuilder(), {
      modalTransition: ModalTransition.NONE,
      backgroundColor: Color.Transparent,
      onDisappear: (): void => { this.sendBackOpen = false; },
    });
  }
}
