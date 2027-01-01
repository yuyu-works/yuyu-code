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

import type { LinkApproval } from './ElicitationCards';
import { showAppAlert } from '../state/AppAlert';
import {
  AnswerNotShown,
  AnswerPause,
  botChatForSessionId,
  botDeliveryAwaitsAction,
  botDeliveryCanActAfterChat,
  botGrantLevelsUpTo,
  botJobEnding,
  botTargetAccessAllowedUnknownText,
  botTargetAccessReceipt,
  botTargetAccessRegistrationReceiptText,
  botProjectGrantPreview,
  botTargetAccessRequestedLevel,
  minBotGrantLevel,
  visibleInlineText,
  visibleText,
  botWorkRequestTitle,
  botWorkRequestWaits,
  defaultBotChat,
  findBotWorkRequest,
  isBotDeliveryPendingDecision,
  isBotRequestTerminal,
  isDestructivePermission,
  KETTU_ALLOW_BOT_MCP_OPTION_ID,
  KETTU_ALLOW_SESSION_OPTION_ID,
  permissionAllows,
  ASKED_ACCESS_FOLD_LIMIT,
  askedAccess,
  rejectOnceFirst,
  boxAllowStep,
  foldedAllowStep,
  listHasHidden,
  permissionDiffs,
  permissionEditContentMissing,
  permissionOpenKey,
  permissionToVerify,
  approvalCardCopy,
  formatCardBytes,
  handoffSettledText,
  handoffTargetDisplay,
  handoffTitleText,
  REPLY_FILES_FOLD_LIMIT,
  replyFileKindLabel,
  replyFileProblemText,
  replyFilesHeaderText,
  textShownWhole,
  permissionTarget,
  permissionRiskOf,
  previewableDeliverables,
  resolveBotWorkExecutionLevel,
  resolveEffectiveDeliverables,
  botNoticeDisplay,
} from '@yuyu/kit';
import type {
  ArtifactSummary,
  AllowStep,
  AnswerCheck,
  BotChannelReplyEntry,
  BotReplyFile,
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
import type { RequestPlanEdit } from '../state/RequestStore';
import { backSteps } from '../state/BackSteps';
import { botActionFailedLead, formatBotActionFailure } from '../state/BotActionFeedback';
import { ownAnswers } from '../state/HostSessions';
import { evaluateAnswerOutcome } from '../state/RequestAnswerFeedback';
import type { AnswerOutcome } from '../state/RequestAnswerFeedback';
import { discardQuestion } from '../state/WorktreeQuestions';
import { resolveProtectedPalette } from '../theme/Palette';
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
import { ANSWER_WAIT_OPACITY } from './AnswerSwitch';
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
import type { QuestionDraft } from './QuestionCard';
import { QuestionCard } from './QuestionCard';
import { permissionOptionLabel, RequestSubject } from './RequestCardParts';
import { ChoiceMenu } from './ChoiceMenu';
import type { ChoiceMenuItem } from './ChoiceMenu';
import { botRemovalDetails, botRemovalResult, botRemovalTitle } from '../yuyu/YuyuBotRemovalText';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';
import { confirmAllowUnseen, ExpandableCode, PermissionTargetBox } from './PermissionTargetBox';
import { TurnDots } from './TurnDots';
import { askWorktreeRemoval } from './WorktreeRemovalSheet';
import { BOTTOM_INSET_KEY, HOST_FOREGROUND_KEY } from '../entryability/EntryAbility';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { botAsksText, personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { botWorkStatusBadge } from '../yuyu/YuyuBotStatus';
import { confirmBotDiscard } from '../yuyu/YuyuBotDiscard';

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
          color: this.palette.fox,
          dotGridSize: 12,
          reduceMotion: this.store.reduceMotion,
        });
      } else if ((this.liveReq(job.requestId)?.status ?? job.status) === 'waiting_user' ||
        (this.liveReq(job.requestId)?.status ?? job.status) === 'approval_timeout') {
        YuyuIcon({ icon: 'alert-circle', iconSize: 14, tint: this.palette.att });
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
        YuyuIcon({ icon: 'task-daily', iconSize: 14, tint: this.palette.iconInk });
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
  private alive: boolean = true;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onOpenSession: (fullSessionId: string) => void = () => {};
  /** Asked right before an answer is sent; throws to stop it. */
  check: AnswerCheck | undefined = undefined;
  onAnswered: () => void = () => {};
  /** Without it the card shows no files. */
  onOpenArtifact?: (art: ArtifactSummary) => void;
  onOpenSheet?: (request: BotJobSheetRequest) => void;

  aboutToDisappear(): void {
    this.alive = false;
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
    return !this.workActive() && botDeliveryAwaitsAction(this.liveDelivery());
  }

  private cardPalette(): ThemePalette {
    const delivery = this.liveDelivery();
    return isBotDeliveryPendingDecision(delivery) || botDeliveryCanActAfterChat(delivery)
      ? resolveProtectedPalette(this.isDark) : this.palette;
  }

  private workActive(): boolean {
    const request = this.liveReq();
    return request !== undefined && !isBotRequestTerminal(request.status);
  }

  private async runAction(action: BotDeliveryAction): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    const reqId = this.entry.requestId;
    const hostId = this.hostId;
    const uiContext = this.getUIContext();
    await this.pendingActions.run(
      `del:${action}`,
      async (): Promise<void> => {
        if (this.entry.requestId !== reqId) return;
        if (action === 'discard') {
          const question = await discardQuestion(this.store, {
            hostId: this.hostId, requestId: reqId, targetHostId: this.entry.targetHostId,
            sessionId: this.entry.sessionId,
            branch: this.entry.branch, summary: this.liveDelivery().summary || this.entry.title,
          }, this.lang, this.check);
          if (question !== undefined) {
            question.onRemoved = (text: string): void => {
              if (text.length > 0) this.store.showToast(text);
              this.onAnswered();
            };
            askWorktreeRemoval(question);
            return;
          }
          if (this.alive && this.entry.requestId === reqId) {
            confirmBotDiscard(uiContext, this.cardPalette(), this.lang, (): void => {
              void this.runConfirmedDiscard(reqId);
            }, (): boolean => this.alive && this.hostId === hostId && this.entry.requestId === reqId);
          }
          return;
        }
        await this.store.botDeliveryAction(this.hostId, this.entry.requestId, action, undefined, this.check);
        this.onAnswered();
      },
      {
        groupKey: 'delivery',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async runConfirmedDiscard(requestId: string): Promise<void> {
    if (!this.online || this.entry.requestId !== requestId) return;
    this.actionError = '';
    await this.pendingActions.run(
      'del:discard',
      async (): Promise<void> => {
        if (this.entry.requestId !== requestId) return;
        await this.store.botDeliveryAction(this.hostId, requestId, 'discard', undefined, this.check);
        this.onAnswered();
      },
      {
        groupKey: 'delivery',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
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
          tint: this.needsAttention() ? this.cardPalette().att : this.cardPalette().ink2,
        });
        Column({ space: 1 }) {
          Text(this.entry.title.length > 0 ? this.entry.title : this.entry.projectName)
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.cardPalette().ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(this.entry.projectName)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.cardPalette().ink3)
            .maxLines(1);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);

        if (this.entry.sessionId !== undefined && this.entry.sessionId.length > 0) {
          Text(botV2Strings(this.lang).sessionLink)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.cardPalette().primaryInk)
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
          .fontColor(this.cardPalette().danger)
          .width('100%');
      }

      BotDeliveryDetailBlock({
        delivery: this.liveDelivery(),
        workActive: this.workActive(),
        branch: this.entry.branch ?? '',
        busy: this.isBusy(),
        spinnerAction: this.spinningAction(),
        disabledState: !this.online,
        palette: this.cardPalette(),
        lang: this.lang,
        textSizeIndex: this.store.textSizeIndex,
        reduceMotion: this.store.reduceMotion,
        confirmsDiscard: false,
        onAction: (action: BotDeliveryAction): void => { void this.runAction(action); },
      });

      if (this.files().length > 0) {
        BotDeliverableList({
          store: this.store,
          hostId: this.hostId,
          ownerBotId: this.entry.botId,
          parentSessionId: this.parentSessionId,
          items: this.files(),
          palette: this.cardPalette(),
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
              .fontColor(this.cardPalette().control)
              .padding({ left: 10, right: 10, top: 7, bottom: 7 })
              .borderRadius(9)
              .backgroundColor(this.cardPalette().controlTint)
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .onClick((): void => this.sendBack());
          }
          .width('100%');
        }
      }
    }
    .width('100%')
    .padding(13)
    .backgroundColor(this.cardPalette().card)
    .borderRadius(16)
    .border({
      width: this.needsAttention() ? 0.8 : 0.5,
      color: this.needsAttention() ? this.cardPalette().attRing : this.cardPalette().line,
    })
    .outline({ width: this.highlighted ? 2 : 0, color: this.cardPalette().control, radius: 16 });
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
            color: this.palette.fox,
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
  @Prop @Watch('onEntryChanged') entry: BotTargetAccessEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State chosenLevel: BotGrantLevel = 'read';
  @State handoffOpenedKey: string = '';
  @State private pendingTick: number = 0;
  @State actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }

  aboutToAppear(): void {
    this.chosenLevel = botTargetAccessRequestedLevel(this.entry);
  }

  private onEntryChanged(): void {
    this.chosenLevel = botTargetAccessRequestedLevel(this.entry);
    this.handoffOpenedKey = '';
    this.actionError = '';
  }

  private isHandoff(): boolean {
    return this.entry.handoff !== undefined;
  }

  private handoffKey(): string {
    return `${this.entry.id}\n${this.entry.handoff?.text ?? ''}`;
  }

  private handoffOpen(): boolean {
    return this.handoffOpenedKey === this.handoffKey();
  }

  private handoffShownWhole(): boolean {
    return this.entry.handoff === undefined || textShownWhole(this.entry.handoff.text, this.handoffOpen());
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
      return this.entry.requestedProjectPath;
    }
    return `${this.entry.hostName} (${botV2Strings(this.lang).wholeComputer})`;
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
    return this.entry.unregisterProjectOnly !== true && this.entry.requestedFolder === true &&
      this.entry.hostId === null &&
      this.entry.requestedProjectPath !== undefined &&
      this.entry.requestedProjectPath.length > 0 &&
      !this.isRegisterProjectOnly();
  }

  private settledText(): string {
    if (this.entry.unregisterProjectOnly === true) return botRemovalResult(this.entry, this.lang);
    if (this.entry.handoff !== undefined) {
      return handoffSettledText(this.entry.handoff, this.entry.outcome, this.lang);
    }
    const s = botV2Strings(this.lang);
    const target = this.entry.requestedProjectName ?? this.entry.hostName;
    const out = this.entry.outcome;
    if (out === undefined) return '';
    if (out.kind === 'allowed') {
      const incomplete = botTargetAccessRegistrationReceiptText(this.entry, out, this.lang);
      if (incomplete !== undefined) return incomplete;
      const receipt = botTargetAccessReceipt(this.entry, out);
      if (receipt.level === undefined) {
        return botTargetAccessAllowedUnknownText(target, this.lang);
      }
      const lvl = grantLevelShort(receipt.level, this.lang);
      if (receipt.registered) {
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

  private targetAction(decision: BotTargetAccessDecision, register: boolean = false): () => void {
    const id = this.entry.id;
    const revision = this.entry.grantRevision;
    const level = this.chosenLevel;
    const preview = botProjectGrantPreview(this.entry, level, this.lang);
    const shown = decision === 'allow_permanent' && preview?.higher === true && register === preview.register;
    return (): void => {
      if (id === this.entry.id && revision === this.entry.grantRevision && level === this.chosenLevel) {
        void this.submit(decision, register, shown);
      }
    };
  }

  private async submit(
    decision: BotTargetAccessDecision, registerProject: boolean = false, outcomeShown: boolean = false,
  ): Promise<void> {
    if (!this.online) return;
    if (decision !== 'decline' && (this.entry.unregisterProjectOnly === true || this.entry.unknownLevel === true)) return;
    if (this.isHandoff() && decision !== 'decline' && !this.handoffShownWhole()) return;
    this.actionError = '';
    const handoff = this.isHandoff();
    const actionKey = registerProject ? 'allow_permanent_register' : decision;
    const mode: BotHostProjectMode | undefined = decision === 'decline'
      ? undefined
      : (handoff || this.entry.requestedProjectPath === undefined ? 'all_projects' : 'selected_projects');
    const paths: string[] | undefined = decision === 'decline'
      ? undefined
      : (handoff ? [] : (this.entry.requestedProjectPath !== undefined ? [this.entry.requestedProjectPath] : undefined));
    await this.pendingActions.run(
      `ta:${actionKey}`,
      async (): Promise<void> => {
        await this.store.answerBotTargetAccess(
          this.fullSessionId,
          this.entry.id,
          decision,
          mode,
          paths,
          decision === 'decline' || handoff ? undefined : minBotGrantLevel(this.chosenLevel, botTargetAccessRequestedLevel(this.entry)),
          decision !== 'decline' && !handoff && registerProject ? true : undefined,
          decision === 'decline' ? undefined : (outcomeShown ? ['handoff', 'grantOutcome'] : ['handoff']),
          undefined, this.entry.grantRevision,
        );
      },
      {
        groupKey: 'target_access',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private levelMenuItems(): ChoiceMenuItem[] {
    return botGrantLevelsUpTo(botTargetAccessRequestedLevel(this.entry)).map((lvl: BotGrantLevel): ChoiceMenuItem => ({
      key: `lvl-${lvl}`,
      label: grantLevelTitle(lvl, this.lang),
      selected: this.chosenLevel === lvl,
      action: (): void => { this.chosenLevel = minBotGrantLevel(lvl, botTargetAccessRequestedLevel(this.entry)); },
    }));
  }

  @Builder
  private LevelMenu() {
    ChoiceMenu({ items: this.levelMenuItems(), lang: this.lang });
  }

  private isRegistrationIncomplete(): boolean {
    return this.entry.unregisterProjectOnly !== true &&
      this.entry.handoff === undefined &&
      this.entry.outcome?.kind === 'allowed' &&
      this.entry.outcome.registrationIncomplete === true;
  }

  build() {
    if (this.entry.outcome !== undefined) {
      Row({ space: 6 }) {
        YuyuIcon({
          icon: this.isRegistrationIncomplete() ? 'x-circle' : 'shield',
          iconSize: 13,
          tint: this.isRegistrationIncomplete() ? this.palette.danger : this.palette.ink3,
        });
        Text(this.settledText())
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.isRegistrationIncomplete() ? this.palette.danger : this.palette.ink3)
          .layoutWeight(1);
      }
      .width('100%')
      .padding({ top: 3, bottom: 3 })
      .alignItems(this.isRegistrationIncomplete() ? VerticalAlign.Top : VerticalAlign.Center);
    } else {
      Column({ space: 10 }) {
        if (this.entry.unregisterProjectOnly === true) {
          Text(botRemovalTitle(this.lang))
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().ink);
          Text(botRemovalDetails(this.entry, this.lang))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.approvalPalette().ink2)
            .wordBreak(WordBreak.BREAK_ALL)
            .width('100%');
        } else if (this.entry.handoff !== undefined) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'bot', iconSize: 17, tint: this.approvalPalette().att });
            Column({ space: 2 }) {
              Text(visibleText(handoffTitleText(this.entry.handoff, this.lang)))
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink);
              Text(`${visibleText(this.entry.botName)} → ${visibleText(handoffTargetDisplay(this.entry.handoff))}`)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.approvalPalette().ink3);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Column() {
            ExpandableCode({
              content: this.entry.handoff.text,
              open: this.handoffOpen(),
              palette: this.approvalPalette(),
              lang: this.lang,
              textSizeIndex: this.store.textSizeIndex,
              onOpenChange: (open: boolean): void => { this.handoffOpenedKey = open ? this.handoffKey() : ''; },
            });
          }
          .width('100%')
          .padding(10)
          .borderRadius(10)
          .backgroundColor(this.approvalPalette().codeBlock)
          .border({ width: 0.5, color: this.approvalPalette().line });
        } else {
          Row({ space: 8 }) {
            YuyuIcon({
              icon: this.entry.requestedProjectPath === undefined ? 'computer' : 'folder',
              iconSize: 17,
              tint: this.approvalPalette().att,
            });
            Column({ space: 2 }) {
              Text(visibleInlineText((this.isRegisterProjectOnly()
                ? botV2Strings(this.lang).wantsRegisterProject
                : botV2Strings(this.lang).asksForTarget)
                .replace('{bot}', this.entry.botName)
                .replace('{target}', this.targetLabel())))
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink);
              Text(`${visibleInlineText(this.entry.hostName)} · ${this.kindLabel()}`)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.approvalPalette().ink3);
              if (this.entry.requestedProjectPath !== undefined && this.entry.requestedProjectPath.length > 0) {
                Text(visibleInlineText(this.entry.requestedProjectPath))
                  .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.approvalPalette().ink2)
                  .wordBreak(WordBreak.BREAK_ALL)
                  .width('100%');
              }
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);

            BotGrantLevelPill({
              level: this.chosenLevel,
              compact: true,
              palette: this.approvalPalette(),
              lang: this.lang,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          if (this.entry.reason.length > 0) {
            Text(visibleText(this.entry.reason))
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.approvalPalette().ink2)
              .width('100%');
          }
        }

        if (this.entry.unregisterProjectOnly !== true && this.entry.unknownLevel === true) {
          Text(approvalCardCopy(this.lang).botChangeUnlistedWarning)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().dangerStrong)
            .width('100%');
        }

        if (this.actionError.length > 0) {
          Text(this.actionError)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.approvalPalette().danger)
            .width('100%');
        }

        if (!this.answersInDock && (this.entry.unregisterProjectOnly === true || this.entry.unknownLevel === true)) {
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('decline')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).deny)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.approvalPalette().ink2);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.approvalPalette().subtle)
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => { void this.submit('decline'); });
          }
          .width('100%');
        } else if (!this.answersInDock && this.entry.handoff !== undefined) {
          Row({ space: 8 }) {
            if (this.handoffShownWhole()) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('allow_once')) {
                    TurnDots({ phase: 'chase', color: this.approvalPalette().primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(requestStrings(this.lang).allowOnce)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().primaryInk);
                }
              }
                .layoutWeight(1)
                .height(36)
                .backgroundColor(this.approvalPalette().primaryBg)
                .borderRadius(10)
                .enabled(!this.isBusy() && this.online)
                .onClick(this.targetAction('allow_once'));
            } else {
              Button(requestStrings(this.lang).targetOpen)
                .layoutWeight(1)
                .height(36)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().primaryInk)
                .backgroundColor(this.approvalPalette().primaryBg)
                .borderRadius(10)
                .onClick((): void => { this.handoffOpenedKey = this.handoffKey(); });
            }
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('decline')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).deny)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.approvalPalette().ink2);
              }
            }
              .height(36)
              .padding({ left: 14, right: 14 })
              .backgroundColor(this.approvalPalette().subtle)
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => { void this.submit('decline'); });
          }
          .width('100%');
        } else if (!this.answersInDock) {
          if (botGrantLevelsUpTo(botTargetAccessRequestedLevel(this.entry)).length > 1) {
            Row({ space: 5 }) {
              Text(botV2Strings(this.lang).grantLevelPrefix)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.approvalPalette().ink3);
              Text(grantLevelTitle(this.chosenLevel, this.lang))
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink);
              YuyuIcon({ icon: 'chevron-down', iconSize: 10, tint: this.approvalPalette().ink3 });
            }
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .borderRadius(999)
            .backgroundColor(this.approvalPalette().subtle)
            .bindMenu(this.LevelMenu);
          }

          if (botProjectGrantPreview(this.entry, this.chosenLevel, this.lang) !== undefined) {
            Text(botProjectGrantPreview(this.entry, this.chosenLevel, this.lang)!.text)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(botProjectGrantPreview(this.entry, this.chosenLevel, this.lang)!.level === 'full'
                ? this.approvalPalette().dangerStrong : this.approvalPalette().ink)
              .width('100%');
          }
          if (this.isRegisterProjectOnly()) {
            Row({ space: 8 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('allow_permanent_register')) {
                    TurnDots({ phase: 'chase', color: this.approvalPalette().primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang).addAsProjectAndAllow)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().primaryInk);
                }
              }
                .layoutWeight(1)
                .height(36)
                .backgroundColor(this.approvalPalette().primaryBg)
                .borderRadius(10)
                .enabled(!this.isBusy() && this.online)
                .onClick(this.targetAction('allow_permanent', true));
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('decline')) {
                    TurnDots({ phase: 'chase', color: this.approvalPalette().ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang).deny)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.approvalPalette().ink2);
                }
              }
                .height(36)
                .padding({ left: 14, right: 14 })
                .backgroundColor(this.approvalPalette().subtle)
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
                    TurnDots({ phase: 'chase', color: this.approvalPalette().primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang).justThisOnce)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().primaryInk);
                }
              }
                .layoutWeight(1)
                .height(36)
                .backgroundColor(this.approvalPalette().primaryBg)
                .borderRadius(10)
                .enabled(!this.isBusy() && this.online)
                .onClick(this.targetAction('allow_once'));
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('allow_permanent')) {
                    TurnDots({ phase: 'chase', color: this.approvalPalette().ink, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(this.canPromoteProject()
                    ? botV2Strings(this.lang).allowFolderPermanent
                    : botV2Strings(this.lang).addToGrants)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().ink);
                }
              }
                .layoutWeight(1)
                .height(36)
                .backgroundColor(this.approvalPalette().subtle)
                .borderRadius(10)
                .enabled(!this.isBusy() && this.online)
                .onClick(this.targetAction('allow_permanent'));
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('decline')) {
                    TurnDots({ phase: 'chase', color: this.approvalPalette().ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botV2Strings(this.lang).deny)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.approvalPalette().ink2);
                }
              }
                .height(36)
                .padding({ left: 12, right: 12 })
                .backgroundColor(this.approvalPalette().subtle)
                .borderRadius(10)
                .enabled(!this.isBusy() && this.online)
                .onClick((): void => { void this.submit('decline'); });
            }
            .width('100%');

            if (this.canPromoteProject()) {
              Button() {
                Row({ space: 6 }) {
                  if (this.isSpinning('allow_permanent_register')) {
                    TurnDots({ phase: 'chase', color: this.approvalPalette().control, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  } else {
                    YuyuIcon({ icon: 'folder', iconSize: 13, tint: this.approvalPalette().control });
                  }
                  Text(botV2Strings(this.lang).addAsProjectAndAllow)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.approvalPalette().control);
                }
              }
              .width('100%')
              .height(36)
              .backgroundColor(this.approvalPalette().controlTint)
              .border({ width: 0.5, color: this.approvalPalette().control })
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick(this.targetAction('allow_permanent', true));
            }
          }
        }
      }
      .width('100%')
      .padding(13)
      .backgroundColor(this.approvalPalette().card)
      .borderRadius(16)
      .border({ width: 0.8, color: this.approvalPalette().attRing });
    }
  }
}

// MARK: 6. BotSshAccessCard (bot_ssh_access)

@Component
export struct BotSshAccessCard {
  @ObjectLink store: AppStore;
  @Prop fullSessionId: string;
  @Prop @Watch('onEntryChanged') entry: BotSshAccessEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State chosenLevel: BotSshGrantLevel = 'read';
  @State private pendingTick: number = 0;
  @State actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }

  aboutToAppear(): void {
    this.chosenLevel = this.entry.level;
  }

  private onEntryChanged(): void {
    this.chosenLevel = this.entry.level;
    this.actionError = '';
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
    if (decision !== 'decline' && this.entry.unknownLevel === true) return;
    this.actionError = '';
    await this.pendingActions.run(
      `ssh:${decision}`,
      async (): Promise<void> => {
        await this.store.answerBotSshAccess(
          this.fullSessionId,
          this.entry.id,
          decision,
          decision === 'decline' ? undefined : (this.entry.level === 'read' ? 'read' : this.chosenLevel),
        );
      },
      {
        groupKey: 'ssh_access',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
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
            tint: this.entry.production ? this.approvalPalette().danger : this.approvalPalette().att,
          });
          Column({ space: 2 }) {
            Row({ space: 6 }) {
              Text(visibleInlineText(this.displayName()))
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink)
                .maxLines(1);
              if (this.entry.production) {
                Text(botV2Strings(this.lang).productionBadge)
                  .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.approvalPalette().danger)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                  .borderRadius(999)
                  .backgroundColor(this.approvalPalette().dangerTint);
              }
            }
            Text(visibleInlineText(this.entry.endpoint))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.approvalPalette().ink3)
              .wordBreak(WordBreak.BREAK_ALL)
              .width('100%');
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          BotSshLevelPill({
            level: this.chosenLevel,
            palette: this.approvalPalette(),
            lang: this.lang,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.entry.reason.length > 0) {
          Text(visibleText(this.entry.reason))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.approvalPalette().ink2)
            .width('100%');
        }

        if (this.entry.unknownLevel === true) {
          Text(approvalCardCopy(this.lang).botChangeUnlistedWarning)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().dangerStrong)
            .width('100%');
        }

        if (this.actionError.length > 0) {
          Text(this.actionError)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.approvalPalette().danger)
            .width('100%');
        }

        if (!this.answersInDock && this.entry.unknownLevel === true) {
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('decline')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).deny)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.approvalPalette().ink2);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.approvalPalette().subtle)
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => { void this.submit('decline'); });
          }
          .width('100%');
        } else if (!this.answersInDock) {
          if (this.entry.level === 'exec' && this.entry.current === 'none') {
            Row({ space: 6 }) {
              Text(sshLevelTitle('read', this.lang))
                .layoutWeight(1)
                .textAlign(TextAlign.Center)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(this.chosenLevel === 'read' ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(this.chosenLevel === 'read' ? this.approvalPalette().ink : this.approvalPalette().ink3)
                .padding({ top: 7, bottom: 7 })
                .borderRadius(8)
                .backgroundColor(this.chosenLevel === 'read' ? this.approvalPalette().card : Color.Transparent)
                .onClick((): void => { this.chosenLevel = 'read'; });
              Text(sshLevelTitle('exec', this.lang))
                .layoutWeight(1)
                .textAlign(TextAlign.Center)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(this.chosenLevel === 'exec' ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(this.chosenLevel === 'exec' ? this.approvalPalette().ink : this.approvalPalette().ink3)
                .padding({ top: 7, bottom: 7 })
                .borderRadius(8)
                .backgroundColor(this.chosenLevel === 'exec' ? this.approvalPalette().card : Color.Transparent)
                .onClick((): void => { this.chosenLevel = 'exec'; });
            }
            .width('100%')
            .padding(3)
            .borderRadius(10)
            .backgroundColor(this.approvalPalette().subtle);
          }

          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('allow_once')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).justThisOnce)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().primaryInk);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.approvalPalette().primaryBg)
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => { void this.submit('allow_once'); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('allow_permanent')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().ink, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).addToGrants)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().ink);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.approvalPalette().subtle)
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => { void this.submit('allow_permanent'); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('decline')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).deny)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.approvalPalette().ink2);
              }
            }
              .height(36)
              .padding({ left: 12, right: 12 })
              .backgroundColor(this.approvalPalette().subtle)
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => { void this.submit('decline'); });
          }
          .width('100%');
        }
      }
      .width('100%')
      .padding(13)
      .backgroundColor(this.approvalPalette().card)
      .borderRadius(16)
      .border({
        width: 0.8,
        color: this.entry.production ? this.approvalPalette().dangerBorder : this.approvalPalette().attRing,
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
  @Prop isDark: boolean = false;
  @State editing: boolean = false;
  @State editedBody: string = '';
  @State filesOpenedKey: string = '';
  @State private pendingTick: number = 0;
  @State actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  /** Asked right before an answer is sent; throws to stop it. */
  check: AnswerCheck | undefined = undefined;
  pendingRead?: () => Promise<boolean> | undefined;
  onAnswered: () => void = () => {};

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }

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

  private filesKey(): string {
    return `${this.entry.id}\n${this.entry.replyId}\n${this.entry.files?.length ?? 0}`;
  }

  private filesExpanded(): boolean {
    return this.filesOpenedKey === this.filesKey();
  }

  private hasHiddenFiles(): boolean {
    return listHasHidden(this.entry.files?.length ?? 0, REPLY_FILES_FOLD_LIMIT, this.filesExpanded());
  }

  private async submit(sendToChannel: boolean, customText?: string): Promise<void> {
    if (!this.online) return;
    if (sendToChannel && this.hasHiddenFiles()) return;
    this.actionError = '';
    const replyId = this.entry.replyId;
    await this.pendingActions.run(
      sendToChannel ? 'reply:send' : 'reply:keep',
      async (): Promise<void> => {
        const reading = this.pendingRead?.();
        if (reading && !await reading) return;
        if (this.entry.replyId !== replyId) return;
        await this.store.answerBotChannelReply(
          this.hostId,
          this.entry.botId,
          replyId,
          sendToChannel,
          customText,
          this.check,
          sendToChannel ? ['files'] : undefined,
        );
        this.onAnswered();
      },
      {
        groupKey: 'channel_reply',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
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
          .fontColor(this.approvalPalette().ink2)
          .backgroundColor(Color.Transparent)
          .onClick((): void => { this.editing = false; });
        Text(botV2Strings(this.lang).editBeforeSending)
          .fontSize(scaledFont(16, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.approvalPalette().ink)
          .layoutWeight(1)
          .textAlign(TextAlign.Center);
        Button(botV2Strings(this.lang).sendAction)
          .height(34)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.approvalPalette().control)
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
        .fontColor(this.approvalPalette().ink3)
        .width('100%');

      TextArea({ text: this.editedBody })
        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
        .fontColor(this.approvalPalette().ink)
        .backgroundColor(this.approvalPalette().subtle)
        .borderRadius(12)
        .width('100%')
        .height(220)
        .onChange((val: string): void => { this.editedBody = val; });
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 12, bottom: 24 })
    .backgroundColor(this.approvalPalette().card);
  }

  build() {
    if (this.entry.state !== 'waiting') {
      Row({ space: 6 }) {
        YuyuIcon({
          icon: this.entry.state === 'failed' ? 'alert' : 'message',
          iconSize: 13,
          tint: this.entry.state === 'failed' ? this.palette.danger : this.palette.ink3,
        });
        Text(visibleText(this.settledText()))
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
          YuyuIcon({ icon: 'message', iconSize: 15, tint: this.approvalPalette().att });
          Text(visibleText(botV2Strings(this.lang).replyToTarget.replace('{target}', this.destination())))
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          BotMiniTag({
            text: visibleText(this.entry.channelTitle),
            palette: this.approvalPalette(),
            textSizeIndex: this.store.textSizeIndex,
          });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.entry.ask !== undefined && this.entry.ask.text.length > 0) {
          Row({ space: 6 }) {
            Column().width(2).height(30).backgroundColor(this.approvalPalette().line);
            Text(visibleText((this.entry.ask.senderLabel !== undefined && this.entry.ask.senderLabel.length > 0
              ? `${this.entry.ask.senderLabel}: ` : '') + this.entry.ask.text))
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.approvalPalette().ink3)
              .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }

        Text(visibleText(this.entry.body))
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.approvalPalette().ink)
          .width('100%')
          .padding(10)
          .borderRadius(10)
          .backgroundColor(this.approvalPalette().subtle);

        if (this.entry.files !== undefined && this.entry.files.length > 0) {
          Column({ space: 6 }) {
            Text(replyFilesHeaderText(this.entry.files.length, this.lang))
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink2)
              .width('100%');
            ForEach(
              this.entry.files.slice(0, this.filesExpanded() ? this.entry.files.length : REPLY_FILES_FOLD_LIMIT),
              (f: BotReplyFile, idx: number) => {
                Column({ space: 2 }) {
                  Row({ space: 6 }) {
                    YuyuIcon({
                      icon: f.kind === 'image' ? 'image' : 'file',
                      iconSize: 13,
                      tint: f.problem !== undefined ? this.approvalPalette().dangerStrong : this.approvalPalette().ink3,
                    });
                    Text(visibleText(f.name))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.approvalPalette().ink)
                      .wordBreak(WordBreak.BREAK_ALL)
                      .layoutWeight(1);
                    Text(`${replyFileKindLabel(f.kind, this.lang)} · ${formatCardBytes(f.size)}`)
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontColor(this.approvalPalette().ink3);
                  }
                  .width('100%')
                  .alignItems(VerticalAlign.Top);
                  if (f.problem !== undefined) {
                    Text(replyFileProblemText(f.problem, this.lang))
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontColor(this.approvalPalette().dangerStrong)
                      .width('100%');
                  }
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start);
              },
              (f: BotReplyFile, idx: number): string => `rf-${idx}-${f.name}-${f.size}-${f.kind}-${f.problem ?? ''}`,
            );
            if (this.entry.files.length > REPLY_FILES_FOLD_LIMIT) {
              Text(this.filesExpanded() ? requestStrings(this.lang).hideDetails : requestStrings(this.lang).targetOpen)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().control)
                .padding({ top: 2, bottom: 2 })
                .onClick((): void => { this.filesOpenedKey = this.filesExpanded() ? '' : this.filesKey(); });
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .padding(10)
          .borderRadius(10)
          .backgroundColor(this.approvalPalette().subtle)
          .border({ width: 0.5, color: this.approvalPalette().lineSubtle });
        }

        if (this.entry.sendAs !== undefined && this.entry.sendAs.length > 0) {
          Text(visibleText(botV2Strings(this.lang).willSendAs.replace('{name}', this.entry.sendAs)))
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontColor(this.approvalPalette().ink3)
            .width('100%');
        }

        if (this.actionError.length > 0) {
          Text(this.actionError)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.approvalPalette().danger)
            .width('100%');
        }

        Row({ space: 8 }) {
          if (this.hasHiddenFiles()) {
            Button(requestStrings(this.lang).targetOpen)
              .layoutWeight(2)
              .height(36)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().primaryInk)
              .backgroundColor(this.approvalPalette().primaryBg)
              .borderRadius(10)
              .onClick((): void => { this.filesOpenedKey = this.filesKey(); });
          } else {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isSpinning('send')) {
                  TurnDots({ phase: 'chase', color: this.approvalPalette().primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).sendAction)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.approvalPalette().primaryInk);
              }
            }
              .layoutWeight(1)
              .height(36)
              .backgroundColor(this.approvalPalette().primaryBg)
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => { void this.submit(true); });
            Button(botV2Strings(this.lang).editAction)
              .layoutWeight(1)
              .height(36)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink)
              .backgroundColor(this.approvalPalette().subtle)
              .borderRadius(10)
              .enabled(!this.isBusy() && this.online)
              .onClick((): void => {
                this.editedBody = this.entry.body;
                this.editing = true;
              });
          }
          Button({ type: ButtonType.Normal }) {
            Row({ space: 5 }) {
              if (this.isSpinning('keep')) {
                TurnDots({ phase: 'chase', color: this.approvalPalette().ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
              }
              Text(botV2Strings(this.lang).keepInKettu)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.approvalPalette().ink2);
            }
          }
            .layoutWeight(1)
            .height(36)
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(10)
            .enabled(!this.isBusy() && this.online)
            .onClick((): void => { void this.submit(false); });
        }
        .width('100%');
      }
      .width('100%')
      .padding(13)
      .backgroundColor(this.approvalPalette().card)
      .borderRadius(16)
      .border({ width: 0.8, color: this.approvalPalette().attRing })
      .bindSheet($$this.editing, this.EditSheet, {
        onWillAppear: (): void => backSteps.notifyCover(),
        height: SheetSize.MEDIUM,
        dragBar: true,
        showClose: false,
        backgroundColor: this.approvalPalette().card,
        onDisappear: (): void => { this.editing = false; },
      });
    }
  }
}

// MARK: 8. BotWorkRequestCard (bot_work_request)

@Component
export struct BotWorkRequestCard {
  linkVisible: () => boolean = (): boolean => false;
  private closed: boolean = false;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  /** The chat that asks. Its computer takes the answer to the work, wherever that runs. */
  @Prop sessionId: string;
  @Prop entry: BotWorkRequestEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  /** Stands in the Bot's chat, and not in Overview or the Needs you panel. */
  @Prop inThread: boolean = false;
  planEdit?: RequestPlanEdit;
  questionDraft?: QuestionDraft;
  onOpenArtifactLink?: (url: string, hostId: string) => void;
  @Prop isDark: boolean = false;
  @State private pendingTick: number = 0;
  @State actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  @State openedKey: string = '';
  @State accessOpenedKey: string = '';
  @State answersWait: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
  });
  onOpenSession: (fullSessionId: string) => void = () => {};
  /** Asked right before an answer is sent; throws to stop it. */
  check: AnswerCheck | undefined = undefined;
  pendingRead?: () => Promise<boolean> | undefined;
  onAnswered: () => void = () => {};

  private isPending(): boolean {
    return botWorkRequestWaits(this.entry) ||
      (this.entry.step?.question !== undefined && !this.entry.step.question.submitted);
  }

  private cardPalette(): ThemePalette {
    return this.isPending() ? resolveProtectedPalette(this.isDark) : this.palette;
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.pause.dispose();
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

  aboutToAppear(): void {
    this.pause.setActive(this.hostForeground);
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
  }

  private isDestructiveWorkPermission(): boolean {
    return this.entry.permission !== undefined && isDestructivePermission(this.entry.permission);
  }

  private targetOpen(): boolean {
    return this.entry.permission !== undefined && this.openedKey === permissionOpenKey(this.entry.permission);
  }

  private setTargetOpen(open: boolean): void {
    const wasOpen = this.targetOpen();
    this.openedKey = open && this.entry.permission !== undefined ? permissionOpenKey(this.entry.permission) : '';
    if (open && !wasOpen && botWorkRequestWaits(this.entry)) this.pause.reveal();
  }

  private accessOpen(): boolean {
    return this.entry.permission !== undefined && this.accessOpenedKey === permissionOpenKey(this.entry.permission);
  }

  private setAccessOpen(open: boolean): void {
    if (open && !this.accessOpen()) this.pause.reveal();
    this.accessOpenedKey = open && this.entry.permission !== undefined ? permissionOpenKey(this.entry.permission) : '';
  }

  private editContentMissing(): boolean {
    return permissionEditContentMissing(this.entry.permission);
  }

  private allowStep(): AllowStep {
    if (this.entry.permission === undefined) return 'never';
    if (permissionDiffs(this.entry.permission).length > 0) return 'elsewhere';
    if (this.editContentMissing()) return 'elsewhere';
    const base = boxAllowStep(this.entry.permission, this.targetOpen(), this.inThread);
    const hiddenAccess = listHasHidden(askedAccess(this.entry.permission, this.lang).length, ASKED_ACCESS_FOLD_LIMIT, this.accessOpen());
    return foldedAllowStep(base, hiddenAccess);
  }

  private mayAllow(): boolean {
    const step = this.allowStep();
    return step === 'now' || step === 'warn';
  }

  private async choose(permission: PermissionRequest, option: PermissionOption): Promise<void> {
    if (this.answersWait) return;
    const shown = this.entry.permission;
    const key = permissionToVerify(permission, option.optionId);
    if (key === undefined || !botWorkRequestWaits(this.entry) || permissionToVerify(shown, option.optionId) !== key) return;
    if (permissionAllows(option.kind)) {
      const step = this.allowStep();
      if (step === 'warn') {
        const hostId = this.hostId;
        const sessionId = this.sessionId;
        confirmAllowUnseen(this.getUIContext(), permission, this.lang, (): void => {
          void this.respond(permission.requestId, option.optionId);
        }, (): boolean => {
          const now = this.entry.permission;
          return !this.closed && this.hostId === hostId && this.sessionId === sessionId &&
            now !== undefined && botWorkRequestWaits(this.entry) && permissionToVerify(now, option.optionId) === key;
        });
        return;
      }
      if (step !== 'now') return;
    }
    await this.respond(permission.requestId, option.optionId);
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
    if (opt.kind === 'reject_always') return rs.alwaysDeny;
    return permissionOptionLabel(opt, this.lang);
  }

  private visibleWorkOptions(): PermissionOption[] {
    const opts = rejectOnceFirst(this.entry.permission?.options ?? []);
    const filtered = this.isDestructiveWorkPermission()
      ? opts.filter((o: PermissionOption): boolean => o.kind !== 'allow_always')
      : opts;
    const mayAllow = this.mayAllow();
    return filtered
      .filter((o: PermissionOption): boolean => o.optionId !== KETTU_ALLOW_BOT_MCP_OPTION_ID &&
        (mayAllow || !permissionAllows(o.kind)))
      .slice(0, 3);
  }

  private botMcpWorkOption(): PermissionOption | undefined {
    if (this.isDestructiveWorkPermission() || !this.mayAllow()) return undefined;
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
    if (this.isBusy() || this.answersWait || !this.hostForeground || !this.store.isHostConnected(this.hostId)) return;
    this.actionError = '';
    await this.pendingActions.run(
      `opt:${optionId}`,
      (): Promise<void> => this.sendPermission(requestId, optionId),
      {
        groupKey: 'work_req',
        onError: (err: Error, timedOut: boolean): void => {
          if (err instanceof AnswerNotShown) return;
          const msg = formatBotActionFailure(botActionFailedLead('bot_answer_request', this.lang), timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private finishReply(outcome: AnswerOutcome | void, beforeAdvance?: () => void): void {
    // Older calls also return without sending when the host restricts a reply.
    if (typeof outcome !== 'object' || this.closed) return;
    const decision = evaluateAnswerOutcome(outcome, this.lang);
    if (decision.kind === 'failed') throw new Error(decision.message);
    if (decision.kind === 'accepted') {
      beforeAdvance?.();
      this.onAnswered();
    }
  }

  private async submitWorkQuestion(requestId: string, answers: QuestionAnswer[]): Promise<void> {
    if (this.closed || !this.hostForeground || this.answersWait || this.entry.step?.question?.requestId !== requestId) return;
    const sessionId = this.sessionId;
    const draft = this.questionDraft;
    const submitted = answers.find(answer => answer.question === 0)?.text?.trim();
    const reading = this.pendingRead?.();
    if (reading && !await reading) return;
    const outcome = await this.store.submitQuestion(sessionId, requestId, answers, this.check);
    if (sessionId !== this.sessionId || this.entry.step?.question?.requestId !== requestId) return;
    this.finishReply(outcome, (): void => {
      if (draft && submitted && draft.read()[0]?.text?.trim() === submitted) draft.discard();
    });
  }

  private async sendPermission(requestId: string, optionId: string, note?: string): Promise<void> {
    const permission = this.planOrForm() ?? this.entry.permission;
    const key = permissionToVerify(permission, optionId);
    if (this.closed || !this.hostForeground || this.answersWait || !botWorkRequestWaits(this.entry) ||
      permission?.requestId !== requestId || key === undefined || !this.store.isHostConnected(this.hostId)) return;
    const sessionId = this.sessionId;
    const hostId = this.hostId;
    const check = this.check;
    const stillShown = (sentTo: string): void => {
      if (this.closed || !this.hostForeground || this.answersWait || this.hostId !== hostId ||
        this.sessionId !== sessionId || sentTo !== requestId || !botWorkRequestWaits(this.entry) ||
        permissionToVerify(this.planOrForm() ?? this.entry.permission, optionId) !== key) {
        throw new AnswerNotShown('');
      }
      check?.(sentTo);
    };
    const reading = this.pendingRead?.();
    if (reading && !await reading) return;
    const outcome = await this.store.resolvePermissionOutcome(sessionId, requestId, optionId, note, stillShown);
    if (this.closed || this.hostId !== hostId || this.sessionId !== sessionId ||
      (this.planOrForm() ?? this.entry.permission)?.requestId !== requestId) return;
    if (outcome.status === 'failed') {
      throw new Error(outcome.error ?? botActionFailedLead('bot_answer_request', this.lang));
    }
    if (outcome.status === 'answered') {
      this.onAnswered();
    }
  }

  build() {
    if (this.answeredQuestion() !== undefined) {
      this.AnsweredQuestion();
    } else {
      this.Request();
    }
  }

  @Builder
  private Asker(avatarSize: number, useCardPalette: boolean) {
    JobAvatar({
      store: this.store,
      hostId: this.hostId,
      botId: this.entry.askedBy?.botId ?? '',
      botName: this.entry.askedBy?.botName ?? '',
      avatarSize: avatarSize,
      palette: useCardPalette ? this.cardPalette() : this.palette,
      isDark: this.isDark,
    });
  }

  @Builder
  private AnsweredQuestion() {
    Row({ space: 8 }) {
      this.Asker(18, false);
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
          this.Asker(24, true);
        } else {
          YuyuIcon({
            icon: botWorkRequestWaits(this.entry) ? 'alert' : 'check-circle',
            iconSize: 15,
            tint: botWorkRequestWaits(this.entry) ? this.cardPalette().att : this.cardPalette().ink3,
          });
        }
        Column({ space: 1 }) {
          if (this.otherBotAsks()) {
            Text(visibleText(botAsksText(this.entry.askedBy, this.entry.workSessionTitle, this.lang)))
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.cardPalette().ink2)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          if (this.titleText().length > 0) {
            Text(visibleInlineText(this.titleText()))
              .fontSize(scaledFont(14.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.cardPalette().ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          if (this.subtitleText().length > 0) {
            Text(visibleText(this.subtitleText()))
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.cardPalette().ink3)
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
            .fontColor(this.cardPalette().dangerStrong)
            .padding({ left: 7, right: 7, top: 2, bottom: 2 })
            .borderRadius(999)
            .backgroundColor(this.cardPalette().dangerTint);
        }

        Text(botV2Strings(this.lang).openAction)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.cardPalette().primaryInk)
          .padding({ left: 6, right: 2, top: 4, bottom: 4 })
          .onClick((): void => this.onOpenSession(this.fullWorkSessionId()));
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (!this.asksInFull() && this.entry.permission !== undefined && this.entry.permission.plan === undefined) {
        PermissionTargetBox({
          request: this.entry.permission,
          open: this.targetOpen(),
          waiting: botWorkRequestWaits(this.entry),
          inThread: this.inThread,
          palette: this.cardPalette(),
          lang: this.lang,
          textSizeIndex: this.store.textSizeIndex,
          onOpenChange: (open: boolean): void => this.setTargetOpen(open),
        });
        if (botWorkRequestWaits(this.entry) && this.editContentMissing()) {
          Text(approvalCardCopy(this.lang).workEditContentMissing)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.cardPalette().ink2)
            .width('100%');
        }
      } else if (!this.asksInFull() && this.entry.rawInput !== undefined && this.entry.rawInput.length > 0) {
        RequestSubject({
          subject: this.entry.rawInput,
          palette: this.cardPalette(),
          baseSize: 12,
          textSizeIndex: this.store.textSizeIndex,
        })
          .width('100%')
          .padding(9)
          .borderRadius(9)
          .backgroundColor(this.cardPalette().codeBlock);
      }

      if (this.entry.permission !== undefined && showsAskedAccess(this.entry.permission, this.lang)) {
        AskedAccessRows({
          permission: this.entry.permission,
          palette: this.cardPalette(),
          lang: this.lang,
          textSizeIndex: this.store.textSizeIndex,
          expanded: this.accessOpen(),
          onExpandedChange: (open: boolean): void => this.setAccessOpen(open),
        });
      }

      if (this.actionError.length > 0) {
        Text(this.actionError)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.cardPalette().danger)
          .width('100%');
      }

      if (this.entry.step?.question !== undefined) {
        QuestionCard({
          question: this.entry.step!.question!,
          draft: this.questionDraft,
          palette: this.cardPalette(),
          strings: stringsFor(this.lang),
          textSizeIndex: this.store.textSizeIndex,
          online: this.store.isHostConnected(this.hostId),
          isDark: this.isDark,
          nested: true,
          onSubmit: (requestId: string, answers: QuestionAnswer[]): Promise<void> =>
            this.submitWorkQuestion(requestId, answers),
        });
      } else if (this.planOrForm()?.plan !== undefined) {
        PlanApprovalCard({
          request: this.planOrForm()!,
          planEdit: this.planEdit,
          onOpenArtifactLink: this.onOpenArtifactLink !== undefined && this.workHostId().length > 0
            ? (url: string): void => this.onOpenArtifactLink?.(url, this.workHostId()) : undefined,
          palette: this.cardPalette(),
          strings: stringsFor(this.lang),
          textSizeIndex: this.store.textSizeIndex,
          online: this.store.isHostConnected(this.hostId),
          onRespond: (requestId: string, optionId: string, note?: string): Promise<void> =>
            this.sendPermission(requestId, optionId, note),
        });
      } else if (this.planOrForm() !== undefined) {
        ElicitationCard({
          request: this.planOrForm()!,
          palette: this.cardPalette(),
          lang: this.lang,
          textSizeIndex: this.store.textSizeIndex,
          online: this.store.isHostConnected(this.hostId),
          isDark: this.isDark,
          onSubmitForm: async (requestId: string, values: Record<string, ElicitationFormValue>): Promise<void> => {
            if (this.closed || !this.hostForeground || this.answersWait || this.planOrForm()?.requestId !== requestId) return;
            const sessionId = this.sessionId;
            const reading = this.pendingRead?.();
            if (reading && !await reading) return;
            const outcome = await this.store.submitElicitationForm(sessionId, requestId, values, this.check);
            if (sessionId === this.sessionId && this.planOrForm()?.requestId === requestId) this.finishReply(outcome);
          },
          onRespondOption: (requestId: string, optionId: string): Promise<void> =>
            this.sendPermission(requestId, optionId),
          linkApproval: (): LinkApproval => {
            const sessionId = this.sessionId;
            const hostId = this.hostId;
            const requestId = this.planOrForm()?.requestId;
            const permission = JSON.stringify(this.planOrForm());
            const current = (): boolean => !this.closed && this.hostForeground && !this.answersWait &&
              this.hostId === hostId && this.sessionId === sessionId && botWorkRequestWaits(this.entry) &&
              JSON.stringify(this.planOrForm()) === permission;
            return { store: this.store, sessionId, current, visible: this.linkVisible, finish: (): void => this.onAnswered(),
              pendingRead: this.pendingRead,
              check: (id: string): void => {
                if (!current() || id !== requestId) throw new AnswerNotShown('');
                this.check?.(id);
              } };
          },
        });
      } else if (botWorkRequestWaits(this.entry) && this.entry.permission !== undefined) {
        Column({ space: 7 }) {
          Row({ space: 8 }) {
            ForEach(this.visibleWorkOptions(), (opt: PermissionOption) => {
              if (this.isDestructiveWorkPermission() && opt.kind === 'allow_once') {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 5 }) {
                    if (this.isSpinning(opt.optionId)) {
                      TurnDots({ phase: 'chase', color: this.cardPalette().danger, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                    }
                    Text(this.workOptionLabel(opt))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.cardPalette().danger);
                  }
                }
                  .layoutWeight(1)
                  .height(36)
                  .backgroundColor(this.cardPalette().card)
                  .border({ width: 0.5, color: this.cardPalette().line })
                  .stateStyles({
                    normal: {
                      .backgroundColor(this.cardPalette().card)
                    },
                    pressed: {
                      .backgroundColor(this.cardPalette().dangerTint)
                    },
                  })
                  .borderRadius(10)
                  .enabled(!this.isBusy() && !this.answersWait && this.store.isHostConnected(this.hostId))
                  .onClick((): void => {
                    if (this.entry.permission !== undefined) {
                      void this.choose(this.entry.permission, opt);
                    }
                  });
              } else if (opt.kind === 'reject_always') {
                Button(this.workOptionLabel(opt))
                  .layoutWeight(1)
                  .height(36)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.cardPalette().dangerStrong)
                  .backgroundColor(this.cardPalette().card)
                  .border({ width: 1, color: this.cardPalette().dangerBorder })
                  .borderRadius(10)
                  .enabled(!this.isBusy() && !this.answersWait && this.store.isHostConnected(this.hostId))
                  .onClick((): void => {
                    if (this.entry.permission !== undefined) {
                      void this.choose(this.entry.permission, opt);
                    }
                  });
              } else {
                Button({ type: ButtonType.Normal }) {
                  Row({ space: 5 }) {
                    if (this.isSpinning(opt.optionId)) {
                      TurnDots({
                        phase: 'chase',
                        color: opt.tone === 'primary' ? this.cardPalette().primaryInk : (opt.tone === 'danger' ? this.cardPalette().danger : this.cardPalette().ink),
                        dotGridSize: 12,
                        reduceMotion: this.store.reduceMotion,
                      });
                    }
                    Text(this.workOptionLabel(opt))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(opt.tone === 'primary' ? this.cardPalette().primaryInk : (opt.tone === 'danger' ? this.cardPalette().danger : this.cardPalette().ink));
                  }
                }
                  .layoutWeight(1)
                  .height(36)
                  .backgroundColor(opt.tone === 'primary' ? this.cardPalette().primaryBg : (opt.tone === 'danger' ? this.cardPalette().dangerTint : this.cardPalette().subtle))
                  .borderRadius(10)
                  .enabled(!this.isBusy() && !this.answersWait && this.store.isHostConnected(this.hostId))
                  .onClick((): void => {
                    if (this.entry.permission !== undefined) {
                      void this.choose(this.entry.permission, opt);
                    }
                  });
              }
            }, (opt: PermissionOption): string => `${this.entry.permission?.requestId}:${opt.optionId}:${opt.kind}:${this.isDestructiveWorkPermission() ? 1 : 0}`);

            if (this.allowStep() === 'open' || this.allowStep() === 'elsewhere') {
              Button(this.allowStep() === 'open' ? requestStrings(this.lang).targetOpen : requestStrings(this.lang).open)
                .layoutWeight(1)
                .height(36)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.cardPalette().primaryInk)
                .backgroundColor(this.cardPalette().primaryBg)
                .borderRadius(10)
                .enabled(!this.answersWait)
                .onClick((): void => {
                  if (this.answersWait) return;
                  const step = this.allowStep();
                  if (step === 'open') {
                    this.setTargetOpen(true);
                    this.setAccessOpen(true);
                  } else if (step === 'elsewhere') {
                    this.onOpenSession(this.fullWorkSessionId());
                  }
                });
            }
          }
          .width('100%');

          if (this.botMcpWorkOption() !== undefined) {
            Button() {
              Row({ space: 6 }) {
                if (this.isSpinning(this.botMcpWorkOption()!.optionId)) {
                  TurnDots({ phase: 'chase', color: this.cardPalette().control, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                } else {
                  YuyuIcon({ icon: 'bot', iconSize: 13.5, tint: this.cardPalette().control });
                }
                Text(this.workOptionLabel(this.botMcpWorkOption()!))
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.cardPalette().control);
              }
            }
            .width('100%')
            .height(36)
            .backgroundColor(this.cardPalette().controlTint)
            .border({ width: 0.5, color: this.cardPalette().control })
            .borderRadius(10)
            .enabled(!this.isBusy() && !this.answersWait && this.store.isHostConnected(this.hostId))
            .onClick((): void => {
              const mcpOpt = this.botMcpWorkOption();
              if (this.entry.permission !== undefined && mcpOpt !== undefined) {
                void this.choose(this.entry.permission, mcpOpt);
              }
            });
          }
        }
        .width('100%')
        .enabled(!this.answersWait)
        .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1);
      } else if (this.entry.permissionResult !== undefined) {
        Text(this.resultLabel())
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.cardPalette().ink3)
          .width('100%');
      }
    }
    .width('100%')
    .padding(this.planOrForm() !== undefined ? 0 : 13)
    .backgroundColor(this.planOrForm() !== undefined ? Color.Transparent : this.cardPalette().card)
    .borderRadius(this.planOrForm() !== undefined ? 0 : 16)
    .border({
      width: this.planOrForm() !== undefined ? 0 : (botWorkRequestWaits(this.entry) ? 0.8 : 0.5),
      color: botWorkRequestWaits(this.entry) ? this.cardPalette().attRing : this.cardPalette().line,
    });
  }
}

// MARK: 9. BotWorkReadOnlyBar (SessionDetailPage bottom bar for session.origin === 'bot_work')

@Component
export struct BotWorkReadOnlyBar {
  private closed: boolean = false;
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
    this.closed = true;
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
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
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

  private canOpenBot(): boolean {
    const botId = this.botRef()?.botId;
    if (botId === undefined || botId.length === 0) return false;
    const homeHostId = this.homeHostId();
    if (!this.store.hasPairedHost(homeHostId)) return false;
    return this.store.botById(homeHostId, botId) !== undefined || !this.store.hasCurrentBotList(homeHostId);
  }

  private bot(): BotView | undefined {
    return this.store.resolveBotForSession(this.sessionHostId(), this.botRef());
  }

  private botName(): string {
    const b = this.bot();
    if (b !== undefined) return b.name;
    const refName = this.botRef()?.botName;
    if (refName !== undefined && refName.length > 0) return refName;
    return 'Bot';
  }

  private executionLevel(): BotGrantLevel | undefined {
    const homeHostId = this.homeHostId();
    const bid = this.botRef()?.botId;
    const reqs: BotRequest[] = bid !== undefined && bid.length > 0
      ? this.store.requestsForBot(homeHostId, bid)
      : this.store.botRequests.filter((r: BotRequest): boolean => r.hostId === homeHostId);
    const matchedReq = findBotWorkRequest(reqs, this.rawSessionId(), this.botRef()?.requestId, this.sessionHostId());
    const agentId = this.summary?.agentId ?? this.thread.agentId ?? '';
    return resolveBotWorkExecutionLevel(agentId, matchedReq, this.thread.config);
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
    const hostId = this.sessionHostId();
    const sessionId = this.rawSessionId();
    showAppAlert(this.getUIContext(), {
      title: s.copyAsMineTitle,
      message: body,
      primaryButton: {
        value: s.cancel,
        action: (): void => {},
      },
      secondaryButton: {
        value: s.copyAsMine,
        fontColor: this.palette.control,
        action: (): void => { void this.performCopyAsMine(hostId, sessionId); },
      },
    }, (): boolean => !this.closed && this.sessionHostId() === hostId && this.rawSessionId() === sessionId,
      (): void => this.confirmCopyAsMine(this.botName()));
  }

  private async performCopyAsMine(hostId: string, sessionId: string): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    await this.pendingActions.run(
      'copy',
      async (): Promise<void> => {
        const result = await this.store.copyBotWorkAsMySession(hostId, sessionId);
        const destHostId = (result.hostId !== null && result.hostId.length > 0) ? result.hostId : hostId;
        const targetFullId = result.session.id.includes('/')
          ? result.session.id
          : `${destHostId}/${result.session.id}`;
        this.onOpenSession(targetFullId);
      },
      {
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  build() {
    Column() {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          if (this.bot() !== undefined) {
            BotAvatarView({
              avatar: this.bot()!.avatar,
              avatarSize: 22,
              status: this.bot()!.status,
              fallbackName: this.bot()!.name,
              ground: this.palette.card,
              botHostId: this.homeHostId(),
              botId: this.bot()!.id,
              botUpdatedAt: this.bot()!.updatedAt,
              customImageUrl: this.store.botAvatarUrl(this.homeHostId(), this.bot()!.id),
              palette: this.palette,
              isDark: this.isDark,
              quiet: true,
              reduceMotion: this.store.reduceMotion,
            });
          } else {
            YuyuIcon({ icon: 'bot', iconSize: 16, tint: this.palette.ink2 });
          }
          Text(botV2Strings(this.lang).watchOnlyManagedBy.replace('{name}', this.botName()))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          if (this.executionLevel() !== undefined) {
            BotGrantLevelPill({
              level: this.executionLevel()!,
              compact: true,
              palette: this.palette,
              lang: this.lang,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          if (this.isRunning()) {
            TurnDots({
              phase: 'chase',
              color: this.palette.fox,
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

          if (this.botRef()?.botId !== undefined && this.botRef()!.botId.length > 0 && this.canOpenBot()) {
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'chat', iconSize: 14, tint: this.palette.primaryInk });
              Text(botV2Strings(this.lang).tellBot.replace('{name}', this.botName()))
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
              if (!this.canOpenBot()) return;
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
            if (!this.isCopying() && this.online) this.confirmCopyAsMine(this.botName());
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
}
