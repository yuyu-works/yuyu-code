// All 8 Bots v2 thread entry cards and the read-only Bot work session bottom bar,
// ported 1:1 from Kettu for iOS BotThreadCardsV2.swift (PR #130):
// 1. BotReceiptCard (bot_receipt)
// 2. BotDeliveryCard (bot_delivery)
// 3. BotNoticeCard (bot_notice)
// 4. BotEventLine (bot_event)
// 5. BotTargetAccessCard (bot_target_access)
// 6. BotSshAccessCard (bot_ssh_access)
// 7. BotChannelReplyCard (bot_channel_reply)
// 8. BotWorkRequestCard (bot_work_request)
// 9. BotWorkReadOnlyBar (SessionDetailPage bottom bar when session.origin === 'bot_work')

import {
  botChatForSessionId,
  botDeliveryAwaitsAction,
  botGrantLevelsUpTo,
  botJobEnding,
  botTargetAccessRequestedLevel,
  botWorkRequestTitle,
  botWorkRequestWaits,
  defaultBotChat,
  findBotWorkRequest,
  isDestructivePermission,
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
  permissionAllows,
  permissionRiskOf,
  previewableDeliverables,
  resolveBotWorkExecutionLevel,
  resolveEffectiveDeliverables,
  botNoticeDisplay,
} from '@yuyu/kit';
import type {
  ArtifactSummary,
  BotChannelReplyEntry,
  BotDeliverable,
  BotDelivery,
  BotDeliveryAction,
  BotDeliveryEntry,
  BotEventEntry,
  BotGrantLevel,
  BotHostProjectMode,
  BotNoticeEntry,
  BotReceiptEntry,
  BotReceiptJob,
  BotRequest,
  BotSessionRef,
  BotSshAccessDecision,
  BotSshAccessEntry,
  BotSshGrantLevel,
  BotTargetAccessDecision,
  BotTargetAccessEntry,
  BotView,
  BotWorkRequestEntry,
  ElicitationFormValue,
  PermissionOption,
  PermissionRequest,
  QuestionAnswer,
  QuestionResult,
  SessionSummary,
  SessionThread,
  BotNoticeDisplay,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { stringsFor } from '../theme/Strings';
import type { AppLanguage } from '../theme/Strings';
import {
  botV2Strings,
  grantLevelShort,
  grantLevelTitle,
  relativeTimeText,
  sshLevelTitle,
} from '../theme/BotV2Strings';
import { requestStrings } from '../theme/RequestStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { agentMarkMedia } from './AgentMark';
import { AskedAccessRows, showsAskedAccess } from './AskedAccessRows';
import { BotAvatarView } from './BotAvatarView';
import { BotMiniTag, BotSourceBadge } from './BotBadges';
import { BotDeliverableList } from './BotDeliverableList';
import {
  BotDeliveryDetailBlock,
  BotGrantLevelPill,
  BotSshLevelPill,
} from './BotV2Parts';
import { ElicitationCard } from './ElicitationCards';
import { JobAvatar } from './PersonalAgentCards';
import type { BotJobSheetRequest } from './PersonalAgentSheets';
import { PlanApprovalCard } from './PlanApprovalCard';
import { QuestionCard } from './QuestionCard';
import { permissionOptionLabel, RequestSubject } from './RequestCardParts';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';
import { TurnDots } from './TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { pendingErrorMessage } from '../yuyu/YuyuPendingText';
import { botAsksText, personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { botWorkStatusBadge } from '../yuyu/YuyuBotStatus';

// MARK: 1. BotReceiptCard (bot_receipt)

@Component
export struct BotReceiptCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop entry: BotReceiptEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenBotTasks: (hostId: string, botId: string) => void = () => {};

  private liveReq(requestId: string): BotRequest | undefined {
    return this.store.botRequests.find((r: BotRequest): boolean =>
      r.hostId === this.hostId && r.id === requestId);
  }

  private openJob(job: BotReceiptJob): void {
    const live = this.liveReq(job.requestId);
    const sid = live?.sessionId ?? job.sessionId;
    if (sid !== undefined && sid.length > 0) {
      const targetRaw = live?.targetHostId ?? job.targetHostId;
      const targetHostId = (targetRaw !== null && targetRaw !== undefined && targetRaw.length > 0)
        ? targetRaw : this.hostId;
      this.onOpenSession(`${targetHostId}/${sid}`);
    } else {
      this.onOpenBotTasks(this.hostId, this.entry.botId);
    }
  }

  @Builder
  private JobRow(job: BotReceiptJob) {
    Row({ space: 9 }) {
      if ((this.liveReq(job.requestId)?.status ?? job.status) === 'running') {
        TurnDots({
          phase: 'chase',
          color: this.palette.online,
          dotGridSize: 12,
          reduceMotion: this.store.reduceMotion,
        });
      } else if ((this.liveReq(job.requestId)?.status ?? job.status) === 'waiting_user' ||
        (this.liveReq(job.requestId)?.status ?? job.status) === 'approval_timeout') {
        Column().width(7).height(7).borderRadius(3.5).backgroundColor(this.palette.attDot);
      } else if (agentMarkMedia(job.agentId, this.isDark) !== null) {
        Image(agentMarkMedia(job.agentId, this.isDark) as Resource)
          .width(14)
          .height(14)
          .objectFit(ImageFit.Contain);
      } else {
        YuyuIcon({ icon: 'task-daily', iconSize: 14, tint: this.palette.ink2 });
      }

      Column({ space: 2 }) {
        Text(job.title.length > 0 ? job.title : job.projectName)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(this.jobMeta(job))
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      Text(botWorkStatusBadge(this.liveReq(job.requestId)?.status ?? job.status, this.palette, this.lang, this.liveReq(job.requestId)).text)
        .fontSize(scaledFont(10.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(botWorkStatusBadge(this.liveReq(job.requestId)?.status ?? job.status, this.palette, this.lang, this.liveReq(job.requestId)).ink)
        .padding({ left: 6.5, right: 6.5, top: 2, bottom: 2 })
        .backgroundColor(botWorkStatusBadge(this.liveReq(job.requestId)?.status ?? job.status, this.palette, this.lang, this.liveReq(job.requestId)).tint)
        .borderRadius(999);

      if ((this.liveReq(job.requestId)?.sessionId ?? job.sessionId) !== undefined) {
        YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.faint });
      }
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
    .borderRadius(11)
    .backgroundColor(this.palette.subtle)
    .alignItems(VerticalAlign.Center)
    .onClick((): void => this.openJob(job));
  }

  private jobMeta(job: BotReceiptJob): string {
    const parts: string[] = [job.workspace === true ? botV2Strings(this.lang).botSpace : job.projectName];
    if (job.targetHostName.length > 0) parts.push(job.targetHostName);
    if (job.branch !== undefined && job.branch.length > 0) parts.push(job.branch);
    return parts.filter((p: string): boolean => p.length > 0).join(' · ');
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        YuyuIcon({ icon: 'task-daily', iconSize: 14, tint: this.palette.primaryInk });
        Text(this.entry.jobs.length === 1
          ? botV2Strings(this.lang).dispatchedOneTask
          : botV2Strings(this.lang).dispatchedManyTasks.replace('{n}', String(this.entry.jobs.length)))
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Column({ space: 6 }) {
        ForEach(this.entry.jobs, (job: BotReceiptJob) => {
          this.JobRow(job);
        }, (job: BotReceiptJob): string => `${job.requestId}:${this.liveReq(job.requestId)?.status ?? job.status}`);
      }
      .width('100%');
    }
    .width('100%')
    .padding(12)
    .backgroundColor(this.palette.card)
    .borderRadius(16)
    .border({ width: 0.5, color: this.palette.line });
  }
}

// MARK: 2. BotDeliveryCard (bot_delivery)

@Component
export struct BotDeliveryCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop parentSessionId: string = '';
  @Prop entry: BotDeliveryEntry;
  @Prop online: boolean = true;
  @Prop highlighted: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State private pendingTick: number = 0;
  @State actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onOpenSession: (fullSessionId: string) => void = () => {};
  onAnswered: () => void = () => {};
  /** Without it the card shows no files. */
  onOpenArtifact?: (art: ArtifactSummary) => void;
  onOpenSheet?: (request: BotJobSheetRequest) => void;

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('delivery');
  }

  private spinningAction(): string {
    const _t = this.pendingTick;
    void _t;
    const key = this.pendingActions.pendingKeyForGroup('delivery');
    if (key.length === 0 || !this.pendingActions.isShowingSpinner(key)) return '';
    return key.startsWith('del:') ? key.substring(4) : '';
  }

  private liveReq(): BotRequest | undefined {
    return this.store.botRequests.find((r: BotRequest): boolean =>
      r.hostId === this.hostId && r.id === this.entry.requestId);
  }

  private liveDelivery(): BotDelivery {
    return this.liveReq()?.delivery ?? this.entry.delivery;
  }

  /** What came back besides the code change, which the card itself is about. */
  private files(): BotDeliverable[] {
    if (this.onOpenArtifact === undefined || !this.store.hostSupportsPersonalAgent(this.hostId)) return [];
    return previewableDeliverables(
      resolveEffectiveDeliverables(this.liveReq()?.deliverables, this.entry.deliverables));
  }

  private sendBack(): void {
    if (this.onOpenSheet === undefined) return;
    const said = this.liveDelivery().summary;
    this.onOpenSheet({
      kind: 'send_back',
      content: {
        hostId: this.hostId,
        botId: this.entry.botId,
        title: this.entry.title,
        summary: botJobEnding(said) === undefined ? said : '',
        deliverables: this.files(),
        parentSessionId: this.parentSessionId,
      },
    });
  }

  private needsAttention(): boolean {
    return botDeliveryAwaitsAction(this.liveDelivery());
  }

  private async runAction(action: BotDeliveryAction): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    await this.pendingActions.run(
      `del:${action}`,
      async (): Promise<void> => {
        await this.store.botDeliveryAction(this.hostId, this.entry.requestId, action);
        this.onAnswered();
      },
      {
        groupKey: 'delivery',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        YuyuIcon({
          icon: 'pr',
          iconSize: 15,
          tint: this.needsAttention() ? this.palette.att : this.palette.primaryInk,
        });
        Column({ space: 1 }) {
          Text(this.entry.title.length > 0 ? this.entry.title : this.entry.projectName)
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(this.entry.projectName)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        if (this.entry.sessionId !== undefined && this.entry.sessionId.length > 0) {
          Text(botV2Strings(this.lang).sessionLink)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk)
            .padding({ left: 6, right: 2, top: 4, bottom: 4 })
            .onClick((): void => {
              const targetRaw = this.entry.targetHostId;
              const targetHostId = (targetRaw !== null && targetRaw !== undefined && targetRaw.length > 0)
                ? targetRaw : this.hostId;
              this.onOpenSession(`${targetHostId}/${this.entry.sessionId!}`);
            });
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.actionError.length > 0) {
        Text(this.actionError)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.danger)
          .width('100%');
      }

      BotDeliveryDetailBlock({
        delivery: this.liveDelivery(),
        branch: this.entry.branch ?? '',
        busy: this.isBusy(),
        spinnerAction: this.spinningAction(),
        disabledState: !this.online,
        palette: this.palette,
        lang: this.lang,
        textSizeIndex: this.store.textSizeIndex,
        reduceMotion: this.store.reduceMotion,
        onAction: (action: BotDeliveryAction): void => { void this.runAction(action); },
      });

      if (this.files().length > 0) {
        BotDeliverableList({
          store: this.store,
          hostId: this.hostId,
          ownerBotId: this.entry.botId,
          parentSessionId: this.parentSessionId,
          items: this.files(),
          palette: this.palette,
          lang: this.lang,
          onOpenArtifact: (art: ArtifactSummary): void => {
            if (this.onOpenArtifact !== undefined) this.onOpenArtifact(art);
          },
          onOpenSession: (fullSessionId: string): void => this.onOpenSession(fullSessionId),
        });
        if (this.onOpenSheet !== undefined) {
          Row() {
            Text(personalAgentCopy(this.lang).resultSendBack)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .padding({ left: 10, right: 10, top: 7, bottom: 7 })
              .borderRadius(9)
              .backgroundColor(this.palette.controlTint)
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .onClick((): void => this.sendBack());
          }
          .width('100%');
        }
      }
    }
    .width('100%')
    .padding(13)
    .backgroundColor(this.palette.card)
    .borderRadius(16)
    .border({
      width: this.needsAttention() ? 0.8 : 0.5,
      color: this.needsAttention() ? this.palette.attRing : this.palette.line,
    })
    .outline({ width: this.highlighted ? 2 : 0, color: this.palette.control, radius: 16 });
  }
}

// MARK: 3. BotNoticeCard (bot_notice)

@Component
export struct BotNoticeCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop entry: BotNoticeEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onOpenSession: (fullSessionId: string) => void = () => {};

  private shown(): BotNoticeDisplay {
    return botNoticeDisplay(this.entry, botV2Strings(this.lang).sourceRoutine);
  }

  private liveReq(): BotRequest | undefined {
    return this.store.botRequests.find((r: BotRequest): boolean =>
      r.hostId === this.hostId && r.id === this.entry.requestId);
  }

  private openJob(): void {
    const live = this.liveReq();
    const sid = live?.sessionId ?? this.entry.job.sessionId;
    if (sid === undefined || sid.length === 0) return;
    const rawHost = live?.targetHostId ?? this.entry.job.targetHostId;
    const targetHostId = (rawHost !== null && rawHost !== undefined && rawHost.length > 0) ? rawHost : this.hostId;
    this.onOpenSession(`${targetHostId}/${sid}`);
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        BotSourceBadge({
          kind: this.entry.sourceKind,
          label: this.shown().badge,
          compact: true,
          widest: this.shown().sender.length > 0 ? 120 : 180,
          palette: this.palette,
          lang: this.lang,
          isDark: this.isDark,
          textSizeIndex: this.store.textSizeIndex,
        });
        if (this.shown().sender.length > 0) {
          Text(this.shown().sender)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .flexShrink(1);
        }
        Blank();
        Text(botV2Strings(this.lang).visibleOnlyToYou)
          .fontSize(scaledFont(11, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .flexShrink(0);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.shown().asked.length > 0) {
        Text(this.shown().asked)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%');
      }

      Row({ space: 8 }) {
        if ((this.liveReq()?.status ?? this.entry.job.status) === 'running') {
          TurnDots({
            phase: 'chase',
            color: this.palette.online,
            dotGridSize: 11,
            reduceMotion: this.store.reduceMotion,
          });
        } else {
          YuyuIcon({ icon: 'task-daily', iconSize: 13, tint: this.palette.ink2 });
        }
        Text(this.shown().jobTitle)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        Text(botWorkStatusBadge(this.liveReq()?.status ?? this.entry.job.status, this.palette, this.lang, this.liveReq()).text)
          .fontSize(scaledFont(10.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(botWorkStatusBadge(this.liveReq()?.status ?? this.entry.job.status, this.palette, this.lang, this.liveReq()).ink)
          .padding({ left: 6.5, right: 6.5, top: 2, bottom: 2 })
          .backgroundColor(botWorkStatusBadge(this.liveReq()?.status ?? this.entry.job.status, this.palette, this.lang, this.liveReq()).tint)
          .borderRadius(999);
      }
      .width('100%')
      .padding({ left: 10, right: 10, top: 7, bottom: 7 })
      .borderRadius(10)
      .backgroundColor(this.palette.subtle)
      .alignItems(VerticalAlign.Center)
      .onClick((): void => this.openJob());
    }
    .width('100%')
    .padding(12)
    .backgroundColor(this.palette.card)
    .borderRadius(15)
    .border({ width: 0.5, color: this.palette.line });
  }
}

// MARK: 4. BotEventLine (bot_event)

@Component
export struct BotEventLine {
  @Prop entry: BotEventEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;

  build() {
    Row({ space: 8 }) {
      Column().height(0.5).backgroundColor(this.palette.lineSubtle).layoutWeight(1);
      Row({ space: 5 }) {
        YuyuIcon({
          icon: this.entry.event === 'paused' ? 'pause' : 'play',
          iconSize: 11.5,
          tint: this.palette.ink3,
        });
        Text((this.entry.event === 'paused'
          ? botV2Strings(this.lang).botPausedEvent
          : botV2Strings(this.lang).botResumedEvent).replace('{name}', this.entry.botName))
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3);
        if (this.entry.at > 0) {
          Text(`· ${relativeTimeText(this.entry.at, this.lang)}`)
            .fontSize(scaledFont(11.5, this.textSizeIndex))
            .fontColor(this.palette.faint);
        }
      }
      .alignItems(VerticalAlign.Center);
      Column().height(0.5).backgroundColor(this.palette.lineSubtle).layoutWeight(1);
    }
    .width('100%')
    .padding({ top: 4, bottom: 4 })
    .alignItems(VerticalAlign.Center);
  }
}

// MARK: 5. BotTargetAccessCard (bot_target_access)

@Component
export struct BotTargetAccessCard {
  @ObjectLink store: AppStore;
  @Prop fullSessionId: string;
  @Prop entry: BotTargetAccessEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State chosenLevel: BotGrantLevel = 'read';
  @State private pendingTick: number = 0;
  @State actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });

  aboutToAppear(): void {
    this.chosenLevel = botTargetAccessRequestedLevel(this.entry);
  }

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('target_access');
  }

  private isSpinning(key: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`ta:${key}`);
  }

  private targetLabel(): string {
    if (this.entry.requestedProjectName !== undefined && this.entry.requestedProjectName.length > 0) {
      return this.entry.requestedProjectName;
    }
    if (this.entry.requestedProjectPath !== undefined && this.entry.requestedProjectPath.length > 0) {
      const parts = this.entry.requestedProjectPath.replace(/[\\/]+$/, '').split(/[\\/]/);
      return parts[parts.length - 1] ?? this.entry.requestedProjectPath;
    }
    return this.entry.hostName;
  }

  private kindLabel(): string {
    const s = botV2Strings(this.lang);
    if (this.entry.requestedFolder === true) return s.folder;
    if (this.entry.requestedProjectPath === undefined) return s.wholeComputer;
    return s.project;
  }

  private isRegisterProjectOnly(): boolean {
    return this.entry.registerProjectOnly === true;
  }

  private canPromoteProject(): boolean {
    return this.entry.requestedFolder === true &&
      this.entry.hostId === null &&
      this.entry.requestedProjectPath !== undefined &&
      this.entry.requestedProjectPath.length > 0 &&
      !this.isRegisterProjectOnly();
  }

  private settledText(): string {
    const s = botV2Strings(this.lang);
    const target = this.entry.requestedProjectName ?? this.entry.hostName;
    const out = this.entry.outcome;
    if (out === undefined) return '';
    if (out.kind === 'allowed') {
      const lvl = grantLevelShort(out.level ?? botTargetAccessRequestedLevel(this.entry), this.lang);
      if (out.permanent === true && out.promotedProject === true) {
        return s.promotedTargetProject.replace('{target}', target).replace('{level}', lvl);
      }
      return (out.permanent === true ? s.addedTargetGrant : s.allowedTargetOnce)
        .replace('{target}', target)
        .replace('{level}', lvl);
    }
    if (out.kind === 'declined') return s.deniedTargetAccess.replace('{target}', target);
    if (out.kind === 'expired') return s.expiredTargetAccess.replace('{target}', target);
    return s.endedTargetAccess.replace('{target}', target);
  }

  private async submit(decision: BotTargetAccessDecision, registerProject: boolean = false): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    const actionKey = registerProject ? 'allow_permanent_register' : decision;
    const mode: BotHostProjectMode | undefined = decision === 'decline'
      ? undefined
      : (this.entry.requestedProjectPath === undefined ? 'all_projects' : 'selected_projects');
    const paths: string[] | undefined = decision === 'decline'
      ? undefined
      : (this.entry.requestedProjectPath !== undefined ? [this.entry.requestedProjectPath] : undefined);
    await this.pendingActions.run(
      `ta:${actionKey}`,
      async (): Promise<void> => {
        await this.store.answerBotTargetAccess(
          this.fullSessionId,
          this.entry.id,
          decision,
          mode,
          paths,
          decision === 'decline' ? undefined : this.chosenLevel,
          decision !== 'decline' && registerProject ? true : undefined,
        );
      },
      {
        groupKey: 'target_access',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  @Builder
  private LevelMenu() {
    Menu() {
      ForEach(botGrantLevelsUpTo(botTargetAccessRequestedLevel(this.entry)), (lvl: BotGrantLevel) => {
        MenuItem({ content: (this.chosenLevel === lvl ? '✓ ' : '') + grantLevelTitle(lvl, this.lang) })
          .onClick((): void => { this.chosenLevel = lvl; });
      }, (lvl: BotGrantLevel): string => lvl);
    }
  }

  build() {
    if (this.entry.outcome !== undefined) {
      Row({ space: 6 }) {
        YuyuIcon({ icon: 'shield', iconSize: 13, tint: this.palette.ink3 });
        Text(this.settledText())
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .layoutWeight(1);
      }
      .width('100%')
      .padding({ top: 3, bottom: 3 })
      .alignItems(VerticalAlign.Center);
    } else {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          YuyuIcon({
            icon: this.entry.requestedProjectPath === undefined ? 'computer' : 'folder',
            iconSize: 17,
            tint: this.palette.att,
          });
          Column({ space: 2 }) {
            Text((this.isRegisterProjectOnly()
              ? botV2Strings(this.lang).wantsRegisterProject
              : botV2Strings(this.lang).asksForTarget)
              .replace('{bot}', this.entry.botName)
              .replace('{target}', this.targetLabel()))
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(`${this.entry.hostName} · ${this.kindLabel()}`)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          BotGrantLevelPill({
            level: this.chosenLevel,
            compact: true,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.entry.reason.length > 0) {
          Text(this.entry.reason)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .width('100%');
        }

        if (this.actionError.length > 0) {
          Text(this.actionError)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.danger)
            .width('100%');
        }

        if (!this.answersInDock) {
          if (botGrantLevelsUpTo(botTargetAccessRequestedLevel(this.entry)).length > 1) {
            Row({ space: 5 }) {
              Text(botV2Strings(this.lang).grantLevelPrefix)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
              Text(grantLevelTitle(this.chosenLevel, this.lang))
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              YuyuIcon({ icon: 'chevron-down', iconSize: 10, tint: this.palette.ink3 });
            }
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .borderRadius(999)
            .backgroundColor(this.palette.subtle)
            .bindMenu(this.LevelMenu);
          }

          if (this.isRegisterProjectOnly()) {
            Row({ space: 8 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('allow_permanent_register')) {
                    TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang).addAsProjectAndAllow)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
              }
                .layoutWeight(1)
                .height(36)
                .backgroundColor(this.palette.primaryBg)
                .borderRadius(10)
                .enabled(!this.isBusy() && this.online)
                .onClick((): void => { void this.submit('allow_permanent', true); });
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('decline')) {
                    TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang).deny)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
              }
                .height(36)
                .padding({ left: 14, right: 14 })
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .enabled(!this.isBusy() && this.online)
                .onClick((): void => { void this.submit('decline'); });
            }
            .width('100%');
          } else {
            Row({ space: 8 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('allow_once')) {
                    TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang).justThisOnce)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
              }
                .layoutWeight(1)
                .height(36)
                .backgroundColor(this.palette.primaryBg)
                .borderRadius(10)
                .enabled(!this.isBusy() && this.online)
                .onClick((): void => { void this.submit('allow_once'); });
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('allow_permanent')) {
                    TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(this.canPromoteProject()
                    ? botV2Strings(this.lang).allowFolderPermanent
                    : botV2Strings(this.lang).addToGrants)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                }
              }
                .layoutWeight(1)
                .height(36)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .enabled(!this.isBusy() && this.online)
                .onClick((): void => { void this.submit('allow_permanent'); });
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('decline')) {
                    TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang).deny)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
              }
                .height(36)
                .padding({ left: 12, right: 12 })
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .enabled(!this.isBusy() && this.online)
                .onClick((): void => { void this.submit('decline'); });
            }
            .width('100%');

            if (this.canPromoteProject()) {
              Button() {
                Row({ space: 6 }) {
                  if (this.isSpinning('allow_permanent_register')) {
                    TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  } else {
                    YuyuIcon({ icon: 'folder', iconSize: 13, tint: this.palette.control });
                  }
                  Text(botV2Strings(this.lang).addAsProjectAndAllow)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control);
                }
              }
              .width('100%')
              .height(36)
              .backgroundColor(this.palette.controlTint)
              .border({ width: 0.5, color: this.palette.control })
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => { void this.submit('allow_permanent', true); });
            }
          }
        }
      }
      .width('100%')
      .padding(13)
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 0.8, color: this.palette.attRing });
    }
  }
}

// MARK: 6. BotSshAccessCard (bot_ssh_access)

@Component
export struct BotSshAccessCard {
  @ObjectLink store: AppStore;
  @Prop fullSessionId: string;
  @Prop entry: BotSshAccessEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State chosenLevel: BotSshGrantLevel = 'read';
  @State private pendingTick: number = 0;
  @State actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });

  aboutToAppear(): void {
    this.chosenLevel = this.entry.level;
  }

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('ssh_access');
  }

  private isSpinning(decision: BotSshAccessDecision): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`ssh:${decision}`);
  }

  private displayName(): string {
    return this.entry.alias.length > 0 ? this.entry.alias : this.entry.endpoint;
  }

  private settledText(): string {
    const s = botV2Strings(this.lang);
    const name = this.displayName();
    const out = this.entry.outcome;
    if (out === undefined) return '';
    if (out.kind === 'allowed') {
      const lvl = sshLevelTitle(out.level ?? this.entry.level, this.lang);
      return (out.permanent === true ? s.addedSshGrant : s.allowedSshOnce)
        .replace('{name}', name)
        .replace('{level}', lvl);
    }
    if (out.kind === 'declined') return s.deniedSshAccess.replace('{name}', name);
    if (out.kind === 'expired') return s.expiredSshAccess.replace('{name}', name);
    return s.endedSshAccess.replace('{name}', name);
  }

  private async submit(decision: BotSshAccessDecision): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    await this.pendingActions.run(
      `ssh:${decision}`,
      async (): Promise<void> => {
        await this.store.answerBotSshAccess(
          this.fullSessionId,
          this.entry.id,
          decision,
          decision === 'decline' ? undefined : this.chosenLevel,
        );
      },
      {
        groupKey: 'ssh_access',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  build() {
    if (this.entry.outcome !== undefined) {
      Row({ space: 6 }) {
        YuyuIcon({ icon: 'server', iconSize: 13, tint: this.palette.ink3 });
        Text(this.settledText())
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .layoutWeight(1);
      }
      .width('100%')
      .padding({ top: 3, bottom: 3 })
      .alignItems(VerticalAlign.Center);
    } else {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          YuyuIcon({
            icon: 'server',
            iconSize: 17,
            tint: this.entry.production ? this.palette.danger : this.palette.att,
          });
          Column({ space: 2 }) {
            Row({ space: 6 }) {
              Text(this.displayName())
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1);
              if (this.entry.production) {
                Text(botV2Strings(this.lang).productionBadge)
                  .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.palette.danger)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .borderRadius(999)
                  .backgroundColor(this.palette.dangerTint);
              }
            }
            Text(this.entry.endpoint)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink3)
              .maxLines(1);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          BotSshLevelPill({
            level: this.chosenLevel,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.entry.reason.length > 0) {
          Text(this.entry.reason)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .width('100%');
        }

        if (this.actionError.length > 0) {
          Text(this.actionError)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.danger)
            .width('100%');
        }

        if (!this.answersInDock) {
          if (this.entry.level === 'exec' && this.entry.current === 'none') {
            Row({ space: 6 }) {
              Text(sshLevelTitle('read', this.lang))
                .layoutWeight(1)
                .textAlign(TextAlign.Center)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(this.chosenLevel === 'read' ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(this.chosenLevel === 'read' ? this.palette.ink : this.palette.ink3)
                .padding({ top: 7, bottom: 7 })
                .borderRadius(8)
                .backgroundColor(this.chosenLevel === 'read' ? this.palette.card : Color.Transparent)
                .onClick((): void => { this.chosenLevel = 'read'; });
              Text(sshLevelTitle('exec', this.lang))
                .layoutWeight(1)
                .textAlign(TextAlign.Center)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(this.chosenLevel === 'exec' ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(this.chosenLevel === 'exec' ? this.palette.ink : this.palette.ink3)
                .padding({ top: 7, bottom: 7 })
                .borderRadius(8)
                .backgroundColor(this.chosenLevel === 'exec' ? this.palette.card : Color.Transparent)
                .onClick((): void => { this.chosenLevel = 'exec'; });
            }
            .width('100%')
            .padding(3)
            .borderRadius(10)
            .backgroundColor(this.palette.subtle);
          }

          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('allow_once')) {
                  TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).justThisOnce)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => { void this.submit('allow_once'); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('allow_permanent')) {
                  TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).addToGrants)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => { void this.submit('allow_permanent'); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('decline')) {
                  TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).deny)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
            }
              .height(36)
              .padding({ left: 12, right: 12 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => { void this.submit('decline'); });
          }
          .width('100%');
        }
      }
      .width('100%')
      .padding(13)
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({
        width: 0.8,
        color: this.entry.production ? this.palette.dangerBorder : this.palette.attRing,
      });
    }
  }
}

// MARK: 7. BotChannelReplyCard (bot_channel_reply)

@Component
export struct BotChannelReplyCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop entry: BotChannelReplyEntry;
  @Prop online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State editing: boolean = false;
  @State editedBody: string = '';
  @State private pendingTick: number = 0;
  @State actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onAnswered: () => void = () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('channel_reply');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`reply:${action}`);
  }

  private destination(): string {
    return (this.entry.chatTitle !== undefined && this.entry.chatTitle.length > 0)
      ? this.entry.chatTitle : this.entry.channelTitle;
  }

  private settledText(): string {
    const s = botV2Strings(this.lang);
    const dest = this.destination();
    if (this.entry.state === 'sent') {
      return (this.entry.edited === true ? s.editedSentReply : s.sentReplyTo).replace('{target}', dest);
    }
    if (this.entry.state === 'kept') return s.keptReplyInKettu.replace('{target}', dest);
    if (this.entry.state === 'failed') {
      return s.failedSendReply.replace('{target}', dest).replace('{error}', this.entry.error ?? '');
    }
    return s.waitingSendReply.replace('{target}', dest);
  }

  private async submit(sendToChannel: boolean, customText?: string): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    await this.pendingActions.run(
      sendToChannel ? 'reply:send' : 'reply:keep',
      async (): Promise<void> => {
        await this.store.answerBotChannelReply(this.hostId, this.entry.botId, this.entry.replyId, sendToChannel, customText);
        this.onAnswered();
      },
      {
        groupKey: 'channel_reply',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  @Builder
  private EditSheet() {
    Column({ space: 12 }) {
      Row() {
        Button(botV2Strings(this.lang).cancel)
          .height(34)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .backgroundColor(Color.Transparent)
          .onClick((): void => { this.editing = false; });
        Text(botV2Strings(this.lang).editBeforeSending)
          .fontSize(scaledFont(16, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1)
          .textAlign(TextAlign.Center);
        Button(botV2Strings(this.lang).sendAction)
          .height(34)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.control)
          .backgroundColor(Color.Transparent)
          .enabled(this.editedBody.trim().length > 0 && !this.isBusy() && this.online)
          .onClick((): void => {
            const text = this.editedBody;
            this.editing = false;
            void this.submit(true, text);
          });
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Text(botV2Strings(this.lang).replyCopy)
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink3)
        .width('100%');

      TextArea({ text: this.editedBody })
        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .backgroundColor(this.palette.subtle)
        .borderRadius(12)
        .width('100%')
        .height(220)
        .onChange((val: string): void => { this.editedBody = val; });
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 12, bottom: 24 })
    .backgroundColor(this.palette.card);
  }

  build() {
    if (this.entry.state !== 'waiting') {
      Row({ space: 6 }) {
        YuyuIcon({
          icon: this.entry.state === 'failed' ? 'alert' : 'message',
          iconSize: 13,
          tint: this.entry.state === 'failed' ? this.palette.danger : this.palette.ink3,
        });
        Text(this.settledText())
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.entry.state === 'failed' ? this.palette.danger : this.palette.ink3)
          .layoutWeight(1);
      }
      .width('100%')
      .padding({ top: 3, bottom: 3 })
      .alignItems(VerticalAlign.Center);
    } else {
      Column({ space: 10 }) {
        Row({ space: 7 }) {
          YuyuIcon({ icon: 'message', iconSize: 15, tint: this.palette.att });
          Text(botV2Strings(this.lang).replyToTarget.replace('{target}', this.destination()))
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          BotMiniTag({
            text: this.entry.channelTitle,
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.entry.ask !== undefined && this.entry.ask.text.length > 0) {
          Row({ space: 6 }) {
            Column().width(2).height(30).backgroundColor(this.palette.line);
            Text((this.entry.ask.senderLabel !== undefined && this.entry.ask.senderLabel.length > 0
              ? `${this.entry.ask.senderLabel}: ` : '') + this.entry.ask.text)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }

        Text(this.entry.body)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .width('100%')
          .padding(10)
          .borderRadius(10)
          .backgroundColor(this.palette.subtle);

        if (this.entry.sendAs !== undefined && this.entry.sendAs.length > 0) {
          Text(botV2Strings(this.lang).willSendAs.replace('{name}', this.entry.sendAs))
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .width('100%');
        }

        if (this.actionError.length > 0) {
          Text(this.actionError)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.danger)
            .width('100%');
        }

        Row({ space: 8 }) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              if (this.isSpinning('send')) {
                TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
              }
              Text(botV2Strings(this.lang).sendAction)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.primaryInk);
            }
          }
            .layoutWeight(1)
            .height(36)
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(10)
            .enabled(!this.isBusy() && this.online)
            .onClick((): void => { void this.submit(true); });
          Button(botV2Strings(this.lang).editAction)
            .layoutWeight(1)
            .height(36)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .enabled(!this.isBusy() && this.online)
            .onClick((): void => {
              this.editedBody = this.entry.body;
              this.editing = true;
            });
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              if (this.isSpinning('keep')) {
                TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
              }
              Text(botV2Strings(this.lang).keepInKettu)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink2);
            }
          }
            .layoutWeight(1)
            .height(36)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .enabled(!this.isBusy() && this.online)
            .onClick((): void => { void this.submit(false); });
        }
        .width('100%');
      }
      .width('100%')
      .padding(13)
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 0.8, color: this.palette.attRing })
      .bindSheet($$this.editing, this.EditSheet, {
        height: SheetSize.MEDIUM,
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.card,
        onDisappear: (): void => { this.editing = false; },
      });
    }
  }
}

// MARK: 8. BotWorkRequestCard (bot_work_request)

@Component
export struct BotWorkRequestCard {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  /** The chat that asks. Its computer takes the answer to the work, wherever that runs. */
  @Prop sessionId: string;
  @Prop entry: BotWorkRequestEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State private pendingTick: number = 0;
  @State actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onOpenSession: (fullSessionId: string) => void = () => {};
  onAnswered: () => void = () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('work_req');
  }

  private isSpinning(optionId: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`opt:${optionId}`);
  }

  private isDestructiveWorkPermission(): boolean {
    return this.entry.permission !== undefined && isDestructivePermission(this.entry.permission);
  }

  private workPermissionBadge(): string {
    if (this.entry.permission === undefined) return '';
    const risk = permissionRiskOf(this.entry.permission);
    if (risk === 'destructive') return requestStrings(this.lang).destructive;
    if (risk === 'risky') return requestStrings(this.lang).risky;
    return '';
  }

  private workOptionLabel(opt: PermissionOption): string {
    const rs = requestStrings(this.lang);
    if (opt.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID) return rs.alwaysAllowForBot;
    if (opt.optionId === KETTU_ALLOW_SESSION_OPTION_ID) return rs.allowForSession;
    return permissionOptionLabel(opt, this.lang);
  }

  private visibleWorkOptions(): PermissionOption[] {
    const opts = this.entry.permission?.options ?? [];
    const filtered = this.isDestructiveWorkPermission()
      ? opts.filter((o: PermissionOption): boolean => o.kind !== 'allow_always')
      : opts;
    return filtered
      .filter((o: PermissionOption): boolean => o.optionId !== KETTU_ALLOW_BOT_MCP_OPTION_ID)
      .slice(0, 3);
  }

  private botMcpWorkOption(): PermissionOption | undefined {
    if (this.isDestructiveWorkPermission()) return undefined;
    const opts = this.entry.permission?.options ?? [];
    return opts.find((o: PermissionOption): boolean => o.optionId === KETTU_ALLOW_BOT_MCP_OPTION_ID);
  }

  private workHostId(): string {
    const raw = this.entry.workHostId;
    return (raw !== null && raw !== undefined && raw.length > 0) ? raw : this.hostId;
  }

  private fullWorkSessionId(): string {
    return `${this.workHostId()}/${this.entry.workSessionId}`;
  }

  /** The one question another Bot asked, once answered. */
  private answeredQuestion(): QuestionResult | undefined {
    const results = this.entry.step?.question?.answeredQuestions ?? [];
    return this.entry.askedBy !== undefined && results.length === 1 ? results[0] : undefined;
  }

  private answerText(): string {
    const result = this.answeredQuestion();
    if (result === undefined) return '';
    if (!result.answered) return personalAgentCopy(this.lang).youSkipped;
    const answer = result.answer ?? '';
    if (answer.length === 0) return requestStrings(this.lang).answered;
    return personalAgentCopy(this.lang).youAnswered.replace('{answer}', (): string => answer);
  }

  /** The plan or the form that waits, each a card of its own. */
  private planOrForm(): PermissionRequest | undefined {
    const step = this.entry.step;
    if (step === undefined || !botWorkRequestWaits(this.entry)) return undefined;
    return step.permission?.plan !== undefined || step.kind === 'elicitation' ? step.permission : undefined;
  }

  /** Whether the request stands below in its own words, so that the title need not tell them. */
  private asksInFull(): boolean {
    return this.entry.step?.question !== undefined || this.planOrForm() !== undefined;
  }

  /** Whether another Bot waits for the answer. */
  private otherBotAsks(): boolean {
    return this.entry.askedBy !== undefined && botWorkRequestWaits(this.entry);
  }

  private titleText(): string {
    if (this.otherBotAsks() && this.asksInFull()) return '';
    const job = this.asksInFull() ? this.entry.workSessionTitle : '';
    const title = job.length > 0 ? job : botWorkRequestTitle(this.entry, this.lang);
    return this.entry.askedBy === undefined || this.otherBotAsks() ? title : `${this.entry.askedBy.botName} · ${title}`;
  }

  private subtitleText(): string {
    if (this.otherBotAsks()) return '';
    const parts: string[] = [];
    if (this.entry.workSessionTitle.length > 0 && !this.asksInFull()) parts.push(this.entry.workSessionTitle);
    if (this.entry.workHostName !== undefined && this.entry.workHostName.length > 0) {
      parts.push(this.entry.workHostName);
    }
    return parts.join(' · ');
  }

  private resultLabel(): string {
    const s = botV2Strings(this.lang);
    const res = this.entry.permissionResult;
    if (res === undefined) return '';
    if (res.kind === 'answered') {
      const kind = res.permissionKind ?? '';
      return permissionAllows(kind) ? s.allowedLabel : s.declinedLabel;
    }
    if (res.kind === 'cancelled') return s.cancelledLabel;
    return s.withdrawnLabel;
  }

  private async respond(requestId: string, optionId: string): Promise<void> {
    if (!this.store.isHostConnected(this.hostId)) return;
    this.actionError = '';
    await this.pendingActions.run(
      `opt:${optionId}`,
      (): Promise<void> => this.choose(requestId, optionId),
      {
        groupKey: 'work_req',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async choose(requestId: string, optionId: string, note?: string): Promise<void> {
    await this.store.resolvePermission(this.sessionId, requestId, optionId, note);
    this.onAnswered();
  }

  build() {
    if (this.answeredQuestion() !== undefined) {
      this.AnsweredQuestion();
    } else {
      this.Request();
    }
  }

  @Builder
  private Asker(avatarSize: number) {
    JobAvatar({
      store: this.store,
      hostId: this.hostId,
      botId: this.entry.askedBy?.botId ?? '',
      botName: this.entry.askedBy?.botName ?? '',
      avatarSize: avatarSize,
      palette: this.palette,
      isDark: this.isDark,
    });
  }

  @Builder
  private AnsweredQuestion() {
    Row({ space: 8 }) {
      this.Asker(18);
      Column({ space: 2 }) {
        Text(personalAgentCopy(this.lang).askedQuestion
          .replace('{name}', (): string => this.entry.askedBy?.botName ?? '')
          .replace('{question}', (): string => this.answeredQuestion()?.question ?? ''))
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
        Text(this.answerText())
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .width('100%');
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .padding({ left: 11, right: 11, top: 8, bottom: 8 })
    .backgroundColor(this.palette.subtle)
    .borderRadius(11)
    .border({ width: 0.5, color: this.palette.lineSubtle });
  }

  @Builder
  private Request() {
    Column({ space: 9 }) {
      Row({ space: 7 }) {
        if (this.entry.askedBy !== undefined) {
          this.Asker(24);
        } else {
          YuyuIcon({
            icon: botWorkRequestWaits(this.entry) ? 'alert' : 'check-circle',
            iconSize: 15,
            tint: botWorkRequestWaits(this.entry) ? this.palette.att : this.palette.ink3,
          });
        }
        Column({ space: 1 }) {
          if (this.otherBotAsks()) {
            Text(botAsksText(this.entry.askedBy, this.entry.workSessionTitle, this.lang))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          if (this.titleText().length > 0) {
            Text(this.titleText())
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          if (this.subtitleText().length > 0) {
            Text(this.subtitleText())
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        if (this.workPermissionBadge().length > 0 && botWorkRequestWaits(this.entry)) {
          Text(this.workPermissionBadge())
            .fontSize(scaledFont(11, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.dangerStrong)
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .borderRadius(999)
            .backgroundColor(this.palette.dangerTint);
        }

        Text(botV2Strings(this.lang).openAction)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.primaryInk)
          .padding({ left: 6, right: 2, top: 4, bottom: 4 })
          .onClick((): void => this.onOpenSession(this.fullWorkSessionId()));
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (!this.asksInFull() && this.entry.rawInput !== undefined && this.entry.rawInput.length > 0) {
        RequestSubject({
          subject: this.entry.rawInput,
          palette: this.palette,
          baseSize: 12,
          textSizeIndex: this.store.textSizeIndex,
        })
          .width('100%')
          .padding(9)
          .borderRadius(9)
          .backgroundColor(this.palette.codeBlock);
      }

      if (this.entry.permission !== undefined && showsAskedAccess(this.entry.permission, this.lang)) {
        AskedAccessRows({
          permission: this.entry.permission,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.store.textSizeIndex,
        });
      }

      if (this.actionError.length > 0) {
        Text(this.actionError)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.danger)
          .width('100%');
      }

      if (this.entry.step?.question !== undefined) {
        QuestionCard({
          question: this.entry.step!.question!,
          palette: this.palette,
          strings: stringsFor(this.lang),
          textSizeIndex: this.store.textSizeIndex,
          online: this.store.isHostConnected(this.hostId),
          isDark: this.isDark,
          nested: true,
          onSubmit: async (requestId: string, answers: QuestionAnswer[]): Promise<void> => {
            await this.store.submitQuestion(this.sessionId, requestId, answers);
            this.onAnswered();
          },
        });
      } else if (this.planOrForm()?.plan !== undefined) {
        PlanApprovalCard({
          request: this.planOrForm()!,
          palette: this.palette,
          strings: stringsFor(this.lang),
          textSizeIndex: this.store.textSizeIndex,
          online: this.store.isHostConnected(this.hostId),
          onRespond: (requestId: string, optionId: string, note?: string): Promise<void> =>
            this.choose(requestId, optionId, note),
        });
      } else if (this.planOrForm() !== undefined) {
        ElicitationCard({
          request: this.planOrForm()!,
          palette: this.palette,
          lang: this.lang,
          textSizeIndex: this.store.textSizeIndex,
          online: this.store.isHostConnected(this.hostId),
          isDark: this.isDark,
          onSubmitForm: async (requestId: string, values: Record<string, ElicitationFormValue>): Promise<void> => {
            await this.store.submitElicitationForm(this.sessionId, requestId, values);
            this.onAnswered();
          },
          onRespondOption: (requestId: string, optionId: string): Promise<void> => this.choose(requestId, optionId),
        });
      } else if (botWorkRequestWaits(this.entry) && this.entry.permission !== undefined) {
        Column({ space: 7 }) {
          Row({ space: 8 }) {
            ForEach(this.visibleWorkOptions(), (opt: PermissionOption) => {
              if (this.isDestructiveWorkPermission() && opt.kind === 'allow_once') {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 5 }) {
                    if (this.isSpinning(opt.optionId)) {
                      TurnDots({ phase: 'chase', color: this.palette.danger, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                    }
                    Text(this.workOptionLabel(opt))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.danger);
                  }
                }
                  .layoutWeight(1)
                  .height(36)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.line })
                  .stateStyles({
                    normal: {
                      .backgroundColor(this.palette.card)
                    },
                    pressed: {
                      .backgroundColor(this.palette.dangerTint)
                    },
                  })
                  .borderRadius(10)
                  .enabled(!this.isBusy() && this.store.isHostConnected(this.hostId))
                  .onClick((): void => {
                    if (this.entry.permission !== undefined) {
                      void this.respond(this.entry.permission.requestId, opt.optionId);
                    }
                  });
              } else {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 5 }) {
                    if (this.isSpinning(opt.optionId)) {
                      TurnDots({
                        phase: 'chase',
                        color: opt.tone === 'primary' ? this.palette.primaryInk : (opt.tone === 'danger' ? this.palette.danger : this.palette.ink),
                        dotGridSize: 12,
                        reduceMotion: this.store.reduceMotion,
                      });
                    }
                    Text(this.workOptionLabel(opt))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(opt.tone === 'primary' ? this.palette.primaryInk : (opt.tone === 'danger' ? this.palette.danger : this.palette.ink));
                  }
                }
                  .layoutWeight(1)
                  .height(36)
                  .backgroundColor(opt.tone === 'primary' ? this.palette.primaryBg : (opt.tone === 'danger' ? this.palette.dangerTint : this.palette.subtle))
                  .borderRadius(10)
                  .enabled(!this.isBusy() && this.store.isHostConnected(this.hostId))
                  .onClick((): void => {
                    if (this.entry.permission !== undefined) {
                      void this.respond(this.entry.permission.requestId, opt.optionId);
                    }
                  });
              }
            }, (opt: PermissionOption): string => `${opt.optionId}:${this.isDestructiveWorkPermission() ? 1 : 0}`);
          }
          .width('100%');

          if (this.botMcpWorkOption() !== undefined) {
            Button() {
              Row({ space: 6 }) {
                if (this.isSpinning(this.botMcpWorkOption()!.optionId)) {
                  TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                } else {
                  YuyuIcon({ icon: 'bot', iconSize: 13.5, tint: this.palette.control });
                }
                Text(this.workOptionLabel(this.botMcpWorkOption()!))
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control);
              }
            }
            .width('100%')
            .height(36)
            .backgroundColor(this.palette.controlTint)
            .border({ width: 0.5, color: this.palette.control })
            .borderRadius(10)
            .enabled(!this.isBusy() && this.store.isHostConnected(this.hostId))
            .onClick((): void => {
              const mcpOpt = this.botMcpWorkOption();
              if (this.entry.permission !== undefined && mcpOpt !== undefined) {
                void this.respond(this.entry.permission.requestId, mcpOpt.optionId);
              }
            });
          }
        }
        .width('100%');
      } else if (this.entry.permissionResult !== undefined) {
        Text(this.resultLabel())
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
      }
    }
    .width('100%')
    .padding(this.planOrForm() !== undefined ? 0 : 13)
    .backgroundColor(this.planOrForm() !== undefined ? Color.Transparent : this.palette.card)
    .borderRadius(this.planOrForm() !== undefined ? 0 : 16)
    .border({
      width: this.planOrForm() !== undefined ? 0 : (botWorkRequestWaits(this.entry) ? 0.8 : 0.5),
      color: botWorkRequestWaits(this.entry) ? this.palette.attRing : this.palette.line,
    });
  }
}

// MARK: 9. BotWorkReadOnlyBar (SessionDetailPage bottom bar for session.origin === 'bot_work')

interface BotWorkBarState {
  homeHostId: string;
  bot?: BotView;
  botName: string;
  canOpenBot: boolean;
  executionLevel?: BotGrantLevel;
}

@Component
export struct BotWorkReadOnlyBar {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop sessionId: string;
  @Prop summary: SessionSummary | undefined = undefined;
  @Prop thread: SessionThread;
  @Prop online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State private pendingTick: number = 0;
  @State actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onStop: () => Promise<boolean> = async (): Promise<boolean> => true;
  onTellBot: (hostId: string, botId: string, chatId: string, draftQuote: string) => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isStopping(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isPending('stop');
  }

  private isStopSpinning(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner('stop');
  }

  private isCopying(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isPending('copy');
  }

  private isCopySpinning(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner('copy');
  }

  private async performStop(): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    await this.pendingActions.run(
      'stop',
      async (): Promise<void> => {
        const ok = await this.onStop();
        if (!ok) throw new Error('action_failed');
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private botRef(): BotSessionRef | undefined {
    return this.summary?.bot;
  }

  private sessionHostId(): string {
    if (this.summary !== undefined && this.summary.hostId.length > 0) return this.summary.hostId;
    const slash = this.sessionId.indexOf('/');
    return slash > 0 ? this.sessionId.substring(0, slash) : '';
  }

  private rawSessionId(): string {
    const slash = this.sessionId.indexOf('/');
    return slash > 0 ? this.sessionId.substring(slash + 1) : this.sessionId;
  }

  private homeHostId(): string {
    return this.store.resolveBotHomeHost(this.sessionHostId(), this.botRef());
  }

  private resolveBarState(): BotWorkBarState {
    const ref = this.botRef();
    const homeHostId = this.store.resolveBotHomeHost(this.sessionHostId(), ref);
    const bot = ref !== undefined && ref.botId.length > 0
      ? this.store.botById(homeHostId, ref.botId)
      : undefined;
    const botName = bot !== undefined
      ? bot.name
      : (ref?.botName !== undefined && ref.botName.length > 0 ? ref.botName : 'Bot');
    const canOpenBot = this.store.hasPairedHost(homeHostId);
    const bid = ref?.botId;
    const reqs: BotRequest[] = bid !== undefined && bid.length > 0
      ? this.store.requestsForBot(homeHostId, bid)
      : this.store.botRequests.filter((r: BotRequest): boolean => r.hostId === homeHostId);
    const matchedReq = findBotWorkRequest(reqs, this.rawSessionId(), ref?.requestId);
    const agentId = this.summary?.agentId ?? this.thread.agentId ?? '';
    const executionLevel = resolveBotWorkExecutionLevel(agentId, matchedReq, this.thread.config);
    return { homeHostId, bot, botName, canOpenBot, executionLevel };
  }

  private isRunning(): boolean {
    const st = this.thread.status;
    return st === 'running' || st === 'awaiting_permission' || this.summary?.phase === 'running';
  }

  private resolveSourceChatId(botId: string, homeHostId: string): string {
    const b = this.store.botById(homeHostId, botId);
    if (b === undefined) return 'main';
    const reqId = this.botRef()?.requestId;
    if (reqId !== undefined && reqId.length > 0) {
      const req = this.store.botRequests.find((r: BotRequest): boolean =>
        r.hostId === homeHostId && r.id === reqId);
      if (req?.source.sessionId !== undefined) {
        const matched = botChatForSessionId(b, req.source.sessionId);
        if (matched !== undefined && !matched.archived) return matched.id;
      }
    }
    return defaultBotChat(b)?.id ?? 'main';
  }

  private confirmCopyAsMine(botName: string): void {
    const s = botV2Strings(this.lang);
    const body = (this.isRunning() ? s.copyAsMineBodyRunning : s.copyAsMineBodyIdle)
      .replace('{name}', botName);
    this.getUIContext().showAlertDialog({
      title: s.copyAsMineTitle,
      message: body,
      primaryButton: {
        value: s.cancel,
        action: (): void => {},
      },
      secondaryButton: {
        value: s.copyAsMine,
        fontColor: this.palette.control,
        action: (): void => { void this.performCopyAsMine(); },
      },
    });
  }

  private async performCopyAsMine(): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    await this.pendingActions.run(
      'copy',
      async (): Promise<void> => {
        const result = await this.store.copyBotWorkAsMySession(this.sessionHostId(), this.rawSessionId());
        const destHostId = (result.hostId !== null && result.hostId.length > 0) ? result.hostId : this.sessionHostId();
        const targetFullId = result.session.id.includes('/')
          ? result.session.id
          : `${destHostId}/${result.session.id}`;
        this.onOpenSession(targetFullId);
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          const msg = pendingErrorMessage(err, timedOut, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  @Builder
  private BarContent(bar: BotWorkBarState) {
    Column() {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          if (bar.bot !== undefined) {
            BotAvatarView({
              avatar: bar.bot.avatar,
              avatarSize: 22,
              status: bar.bot.status,
              fallbackName: bar.bot.name,
              ground: this.palette.card,
              botHostId: bar.homeHostId,
              botId: bar.bot.id,
              botUpdatedAt: bar.bot.updatedAt,
              customImageUrl: this.store.botAvatars[`${bar.homeHostId}/${bar.bot.id}`] ?? '',
              palette: this.palette,
              isDark: this.isDark,
              quiet: true,
              reduceMotion: this.store.reduceMotion,
            });
          } else {
            YuyuIcon({ icon: 'bot', iconSize: 16, tint: this.palette.ink2 });
          }
          Text(botV2Strings(this.lang).watchOnlyManagedBy.replace('{name}', bar.botName))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          if (bar.executionLevel !== undefined) {
            BotGrantLevelPill({
              level: bar.executionLevel,
              compact: true,
              palette: this.palette,
              lang: this.lang,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          if (this.isRunning()) {
            TurnDots({
              phase: 'chase',
              color: this.palette.online,
              dotGridSize: 11,
              reduceMotion: this.store.reduceMotion,
            });
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.actionError.length > 0) {
          Text(this.actionError)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.danger)
            .width('100%');
        }

        Row({ space: 8 }) {
          if (this.isRunning()) {
            Row({ space: 5 }) {
              if (this.isStopSpinning()) {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.ink,
                  dotGridSize: 12,
                  reduceMotion: this.store.reduceMotion,
                });
              } else {
                YuyuIcon({ icon: 'stop', iconSize: 13, tint: this.palette.ink });
              }
              Text(botV2Strings(this.lang).stopAction)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
            }
            .height(36)
            .padding({ left: 12, right: 12 })
            .borderRadius(11)
            .backgroundColor(this.palette.subtle)
            .opacity(this.online && !this.isStopping() ? 1 : 0.45)
            .onClick((): void => { if (this.online && !this.isStopping()) void this.performStop(); });
          }

          if (this.botRef()?.botId !== undefined && this.botRef()!.botId.length > 0 && bar.canOpenBot) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'chat', iconSize: 14, tint: this.palette.primaryInk });
              Text(botV2Strings(this.lang).tellBot.replace('{name}', bar.botName))
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.primaryInk)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .height(36)
            .justifyContent(FlexAlign.Center)
            .padding({ left: 10, right: 10 })
            .borderRadius(11)
            .backgroundColor(this.palette.primaryBg)
            .onClick((): void => {
              const bid = this.botRef()!.botId;
              const title = this.summary?.title ?? this.thread.title ?? this.rawSessionId();
              const quote = this.lang === 'zh-CN' ? `关于“${title}”：` : `Regarding "${title}": `;
              const hid = this.homeHostId();
              this.onTellBot(hid, bid, this.resolveSourceChatId(bid, hid), quote);
            });
          }

          Row({ space: 5 }) {
            if (this.isCopySpinning()) {
              TurnDots({
                phase: 'chase',
                color: this.palette.ink2,
                dotGridSize: 13,
                reduceMotion: this.store.reduceMotion,
              });
            } else {
              YuyuIcon({ icon: 'copy', iconSize: 13, tint: this.palette.ink2 });
            }
            Text(botV2Strings(this.lang).copyAsMine)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .maxLines(1);
          }
          .height(36)
          .padding({ left: 11, right: 11 })
          .borderRadius(11)
          .backgroundColor(this.palette.subtle)
          .opacity(!this.isCopying() && this.online ? 1 : 0.45)
          .onClick((): void => {
            if (!this.isCopying() && this.online) this.confirmCopyAsMine(this.resolveBarState().botName);
          });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .borderRadius(24)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
        policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
        colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
        inactiveColor: this.palette.tray,
      })
      .border({ width: 0.5, color: this.palette.line })
      .shadow({ radius: 14, color: this.isDark ? '#40000000' : '#18000000', offsetY: 4 });
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 4, bottom: 10 + this.bottomInset });
  }

  build() {
    this.BarContent(this.resolveBarState());
  }
}
