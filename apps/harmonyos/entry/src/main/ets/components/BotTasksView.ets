// Bot Tasks view + BotTaskDetailSheet + BotMoveRequestSheet + BotNotDoneSheet + BotDoneIssuesSheet —
// 1:1 port of Kettu for iOS BotTasksView.swift (PRs #130, #138, #142):
// - Slot / daily usage bar + per-chat filter chips.
// - Forward-flow sections: Needs you (grant asks + channel reply waits + waiting requests + deliveries),
//   Running, Queued (Move to front), Waiting for computer (Move host sheet), Done today (swipe Dismiss +
//   Toast Undo), each with the jobs handed to other Bots after its own.
// - Floating Liquid Glass Not-Done bottom dock (1 item inline with Retry/Restart/Dismiss,
//   2+ collapsed summary bar -> BotNotDoneSheet).
// - 7-day grouped history sheet (All / Not done filter, By day / By chat grouping).
// - Full BotTaskDetailSheet with status, project/host/agent/branch, delivery block, error, and actions.

import {
  botDeliveryAwaitsAction,
  botRequestAwaitsDeliveryAction,
  botRequestCanArchive,
  botRequestOneLineError,
  botRequestSummary,
  botTodayCount,
  buildBotTaskSections,
  containsArtifactLink,
  groupDoneBotRequestsByChat,
  groupDoneBotRequestsByDay,
  interruptedRoutineId,
  isBotRequestInterrupted,
  isBotRequestTerminal,
  parseMarkdown,
} from '@yuyu/kit';
import type {
  BotChannelReplyWait,
  BotDeliveryAction,
  BotDoneChatSection,
  BotDoneDaySection,
  BotGrantAsk,
  BotHandoffView,
  BotHostTarget,
  BotRequest,
  BotResolvedChatInfo,
  BotTaskSections,
  BotView,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { botHandoffAskedIn, botHandoffTodayCount, isBotHandoffCutOff } from '../state/BotHelpers';
import type { BotHandoffTasks } from '../state/BotHelpers';
import { botActionFailedLead, formatBotActionFailure } from '../state/BotActionFeedback';
import { discardQuestion } from '../state/WorktreeQuestions';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import {
  botV2Strings,
  doneDayTitleText,
  grantLevelShort,
  relativeTimeText,
  requestEndTs,
  resolveDoneChatOrigin,
} from '../theme/BotV2Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BotSourceBadge } from './BotBadges';
import {
  BotDeliveryDetailBlock,
  BotDetailEmptyStage,
  BotGrantLevelPill,
  BotNotDoneStatusDot,
  BotSshLevelPill,
} from './BotV2Parts';
import { botRemovalSummary, botRemovalTitle } from '../yuyu/YuyuBotRemovalText';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';
import { MarkdownText } from './MarkdownText';
import { TurnDots } from './TurnDots';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import {
  botNotDoneInfo,
  botNotDoneMetaLine,
  botNotDoneSubtitle,
  botRunAgainText,
  botWorkMetaText,
  botWorkStatusBadge,
} from '../yuyu/YuyuBotStatus';
import type { BotNotDoneInfo } from '../yuyu/YuyuBotStatus';
import { confirmBotDiscard } from '../yuyu/YuyuBotDiscard';
import { askWorktreeRemoval } from './WorktreeRemovalSheet';
import { Scrim } from './Scrim';

async function retryTask(store: AppStore, hostId: string, req: BotRequest, lang: AppLanguage): Promise<void> {
  const routineId = interruptedRoutineId(req);
  await store.runBotAction(
    `bot:retryTask:${hostId}/${req.id}`,
    botActionFailedLead('bot_retry_task', lang),
    lang,
    async (): Promise<void> => {
      if (routineId) await store.runRoutineNow(hostId, routineId);
      else await store.retryBotRequest(hostId, req.id);
    },
  );
}

function retryLabel(req: BotRequest, lang: AppLanguage): string {
  return interruptedRoutineId(req) ? botRunAgainText(lang) : botV2Strings(lang).retry;
}

// MARK: Task Detail Modal Sheet

@Component
export struct BotTaskDetailSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop request: BotRequest;
  @Prop earlierAttempts: BotRequest[] = [];
  @Prop online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State private pendingTick: number = 0;
  @State actionError: string = '';
  @State showMoveSheet: boolean = false;
  private alive: boolean = true;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onDismiss: () => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string) => void;

  aboutToDisappear(): void {
    this.alive = false;
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('task_detail');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`td:${action}`);
  }

  private spinningDeliveryAction(): string {
    const _t = this.pendingTick;
    void _t;
    const key = this.pendingActions.pendingKeyForGroup('task_detail');
    if (key.length === 0 || !this.pendingActions.isShowingSpinner(key)) return '';
    return key.startsWith('td:delivery:') ? key.substring(12) : '';
  }

  private liveReq(): BotRequest {
    const found = this.store.botRequests.find((r: BotRequest): boolean =>
      r.hostId === this.hostId && r.id === this.request.id);
    return found ?? this.request;
  }

  private summaryText(): string {
    return (botRequestSummary(this.liveReq(), this.lang) ?? '').trim();
  }

  private fullWorkSessionId(): string {
    const req = this.liveReq();
    if (req.sessionId === undefined || req.sessionId.length === 0) return '';
    const targetHostId = (req.targetHostId !== null && req.targetHostId !== undefined && req.targetHostId.length > 0)
      ? req.targetHostId : this.hostId;
    return `${targetHostId}/${req.sessionId}`;
  }

  private async runDeliveryAction(action: BotDeliveryAction): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    const req = this.liveReq();
    const hostId = this.hostId;
    const uiContext = this.getUIContext();
    await this.pendingActions.run(
      `td:delivery:${action}`,
      async (): Promise<void> => {
        if (action === 'discard') {
          const question = await discardQuestion(this.store, {
            hostId: this.hostId, requestId: req.id, targetHostId: req.targetHostId, sessionId: req.sessionId,
            branch: req.branch, summary: req.delivery?.summary || req.title,
          }, this.lang);
          if (question !== undefined) {
            question.onRemoved = (text: string): void => {
              if (text.length > 0) this.store.showToast(text);
            };
            askWorktreeRemoval(question);
            return;
          }
          if (this.alive) {
            confirmBotDiscard(uiContext, this.palette, this.lang, (): void => {
              void this.runConfirmedDiscard(req.id);
            }, (): boolean => this.alive && this.hostId === hostId && this.liveReq().id === req.id);
          }
          return;
        }
        await this.store.botDeliveryAction(this.hostId, req.id, action);
      },
      {
        groupKey: 'task_detail',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async runConfirmedDiscard(requestId: string): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    await this.pendingActions.run(
      'td:delivery:discard',
      async (): Promise<void> => {
        await this.store.botDeliveryAction(this.hostId, requestId, 'discard');
      },
      {
        groupKey: 'task_detail',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async runRetry(): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    await this.pendingActions.run(
      'td:retry',
      async (): Promise<void> => {
        await retryTask(this.store, this.hostId, this.liveReq(), this.lang);
      },
      {
        groupKey: 'task_detail',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async runCancel(): Promise<void> {
    if (!this.online) return;
    this.actionError = '';
    await this.pendingActions.run(
      'td:cancel',
      async (): Promise<void> => {
        await this.store.cancelBotRequest(this.hostId, this.liveReq().id);
      },
      {
        groupKey: 'task_detail',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async runDismissArchive(): Promise<void> {
    if (!this.online) return;
    const reqId = this.liveReq().id;
    const hostId = this.hostId;
    const lang = this.lang;
    this.actionError = '';
    await this.pendingActions.run(
      'td:dismiss',
      async (): Promise<void> => {
        await this.store.archiveBotRequests(hostId, [reqId]);
        const s = botV2Strings(this.lang);
        this.store.showToast(s.dismissedOneToast, s.undo, (): void => {
          void this.store.unarchiveBotRequestsAction(hostId, [reqId], lang);
        }, 'archive');
        this.onDismiss();
      },
      {
        groupKey: 'task_detail',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async runCopyAsMine(): Promise<void> {
    const req = this.liveReq();
    if (!this.online || req.sessionId === undefined || req.sessionId.length === 0) return;
    const targetHostId = (req.targetHostId !== null && req.targetHostId !== undefined && req.targetHostId.length > 0)
      ? req.targetHostId : this.hostId;
    this.actionError = '';
    await this.pendingActions.run(
      'td:copy',
      async (): Promise<void> => {
        const copied = await this.store.copyBotWorkAsMySession(targetHostId, req.sessionId!);
        this.store.showToast(botV2Strings(this.lang).copiedAsMineToast, '', undefined, 'copy');
        this.onDismiss();
        if (copied.session.id.length > 0) {
          const destHost = copied.hostId !== null && copied.hostId.length > 0 ? copied.hostId : targetHostId;
          this.onOpenSession(`${destHost}/${copied.session.id}`);
        }
      },
      {
        groupKey: 'task_detail',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private progressStageIndex(req: BotRequest): number {
    // 0: Received, 1: Worktree, 2: Work, 3: Self-check, 4: Deliver
    if (req.status === 'delivered') return 4;
    if (req.delivery !== undefined) return 4;
    if (req.status === 'waiting_user') return isBotRequestInterrupted(req) ? 2 : 3;
    if (req.status === 'running') return 2;
    if (req.branch !== undefined && req.branch.length > 0) return 1;
    return 0;
  }

  private sourceSummary(req: BotRequest): string {
    const s = botV2Strings(this.lang);
    switch (req.source.kind) {
      case 'channel': return req.source.channelTitle ?? s.sourceChannel;
      case 'webhook': return s.sourceWebhook;
      case 'routine': return s.sourceRoutine;
      case 'handoff': return s.sourceHandoff;
      default: return s.sourceYou;
    }
  }

  @Builder
  private ProgressTimeline(req: BotRequest) {
    Column({ space: 6 }) {
      Row({ space: 4 }) {
        ForEach(
          [
            botV2Strings(this.lang).progressReceived,
            botV2Strings(this.lang).progressWorktree,
            botV2Strings(this.lang).progressWork,
            botV2Strings(this.lang).progressSelfCheck,
            botV2Strings(this.lang).progressDeliver,
          ] as string[],
          (stepLabel: string, idx: number) => {
            Column({ space: 4 }) {
              Row() {
                Column()
                  .height(3)
                  .layoutWeight(1)
                  .borderRadius(2)
                  .backgroundColor(idx <= this.progressStageIndex(req)
                    ? (req.status === 'failed' || req.status === 'expired'
                      ? this.palette.dangerStrong
                      : (req.status === 'delivered' ? this.palette.ok : this.palette.control))
                    : this.palette.line);
              }
              .width('100%');
              Text(stepLabel)
                .fontSize(scaledFont(10, this.store.textSizeIndex))
                .fontWeight(idx === this.progressStageIndex(req) ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(idx <= this.progressStageIndex(req) ? this.palette.ink : this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Center);
          },
          (label: string, idx: number): string => `prog-${idx}-${label}`,
        );
      }
      .width('100%');
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 10, bottom: 8 })
    .backgroundColor(this.palette.subtle)
    .borderRadius(12);
  }

  @Builder
  private MetaRow(label: string, value: string, mono: boolean = false) {
    if (value.length > 0) {
      Row({ space: 10 }) {
        Text(label)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width(86);
        Text(value)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontFamily(mono ? MONO_FONT_FAMILY : '')
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => this.onDismiss() });

      Column({ space: 0 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10, bottom: 8 });

        Row({ space: 8 }) {
          Text(botV2Strings(this.lang).taskDetails)
            .fontSize(scaledFont(16.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Text(botWorkStatusBadge(this.liveReq().status, this.palette, this.lang, this.liveReq()).text)
            .fontSize(scaledFont(11, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(botWorkStatusBadge(this.liveReq().status, this.palette, this.lang, this.liveReq()).ink)
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .backgroundColor(botWorkStatusBadge(this.liveReq().status, this.palette, this.lang, this.liveReq()).tint)
            .borderRadius(999);
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 18, right: 16, bottom: 10 });

        Scroll() {
          Column({ space: 12 }) {
            Text(this.liveReq().title.length > 0 ? this.liveReq().title : this.liveReq().projectName)
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .width('100%');

            if (this.liveReq().prompt.length > 0 && this.liveReq().prompt !== this.liveReq().title) {
              Text(this.liveReq().prompt)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .width('100%')
                .padding(11)
                .backgroundColor(this.palette.subtle)
                .borderRadius(12);
            }

            if (isBotRequestInterrupted(this.liveReq())) {
              Text(personalAgentCopy(this.lang).interruptedNote)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .width('100%');
            }

            this.ProgressTimeline(this.liveReq());

            Column({ space: 6 }) {
              this.MetaRow(botV2Strings(this.lang).metaFrom, this.sourceSummary(this.liveReq()));
              this.MetaRow(
                botV2Strings(this.lang).metaWhere,
                botWorkMetaText([
                  this.liveReq().workspace === true ? botV2Strings(this.lang).filesTab : this.liveReq().projectName,
                  this.liveReq().targetHostName,
                ]),
              );
              this.MetaRow(botV2Strings(this.lang).metaWorktree, this.liveReq().branch ?? '', true);
              this.MetaRow(
                botV2Strings(this.lang).metaWho,
                this.store.agentNameForHost(this.liveReq().targetHostId ?? this.hostId, this.liveReq().agentId),
              );
              this.MetaRow(
                botV2Strings(this.lang).metaLevel,
                this.liveReq().level !== undefined ? grantLevelShort(this.liveReq().level!, this.lang) : '',
              );
            }
            .width('100%')
            .padding(12)
            .backgroundColor(this.palette.subtle)
            .borderRadius(13);

            if (this.summaryText().length > 0) {
              Column({ space: 4 }) {
                Text(botV2Strings(this.lang).summaryLabel)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                if (containsArtifactLink(this.summaryText())) {
                  MarkdownText({
                    blocks: parseMarkdown(this.summaryText()),
                    palette: this.palette,
                    language: this.lang,
                    textSizeIndex: this.store.textSizeIndex,
                    isDark: this.isDark,
                    onOpenArtifactLink: (rawUrl: string): void => {
                      this.onDismiss();
                      if (this.onOpenArtifactLink !== undefined) this.onOpenArtifactLink(rawUrl);
                    },
                  });
                } else {
                  Text(this.summaryText())
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .width('100%');
                }
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding(12)
              .backgroundColor(this.palette.subtle)
              .borderRadius(13);
            }

            if (this.liveReq().delivery !== undefined) {
              BotDeliveryDetailBlock({
                delivery: this.liveReq().delivery!,
                workActive: !isBotRequestTerminal(this.liveReq().status),
                branch: this.liveReq().branch ?? '',
                busy: this.isBusy(),
                spinnerAction: this.spinningDeliveryAction(),
                disabledState: !this.online,
                palette: this.palette,
                lang: this.lang,
                textSizeIndex: this.store.textSizeIndex,
                reduceMotion: this.store.reduceMotion,
                confirmsDiscard: false,
                onAction: (action: BotDeliveryAction): void => { void this.runDeliveryAction(action); },
              });
            }

            if (!interruptedRoutineId(this.liveReq()) && (this.liveReq().error ?? '').trim().length > 0) {
              Column({ space: 4 }) {
                Text(botV2Strings(this.lang).errorDetails)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.dangerStrong);
                Text(this.liveReq().error!.trim())
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.danger)
                  .width('100%');
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding(12)
              .backgroundColor(this.palette.dangerTint)
              .borderRadius(13);
            }

            if (this.earlierAttempts.length > 0) {
              Column({ space: 6 }) {
                Text(botV2Strings(this.lang).earlierAttempts.replace('{n}', String(this.earlierAttempts.length)))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                ForEach(this.earlierAttempts, (att: BotRequest) => {
                  Row({ space: 8 }) {
                    Text(`#${att.attempt ?? 1}`)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontFamily(MONO_FONT_FAMILY)
                      .fontColor(this.palette.ink3);
                    Text(botWorkStatusBadge(att.status, this.palette, this.lang, att).text)
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontColor(botWorkStatusBadge(att.status, this.palette, this.lang, att).ink);
                    Text(interruptedRoutineId(att) ? botNotDoneMetaLine(att, this.lang)
                      : botRequestOneLineError(att) ?? relativeTimeText(requestEndTs(att), this.lang))
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1);
                  }
                  .width('100%');
                }, (att: BotRequest): string => `att-${att.id}`);
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding(12)
              .backgroundColor(this.palette.subtle)
              .borderRadius(13);
            }

            if (this.actionError.length > 0) {
              Text(this.actionError)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.danger)
                .width('100%');
            }

            // Action buttons
            Column({ space: 8 }) {
              if (this.fullWorkSessionId().length > 0) {
                Row({ space: 8 }) {
                  Button(botV2Strings(this.lang).openWorkSession, { type: ButtonType.Normal })
                    .layoutWeight(1)
                    .height(42)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(isBotRequestInterrupted(this.liveReq()) ? this.palette.ink : this.palette.primaryInk)
                    .backgroundColor(isBotRequestInterrupted(this.liveReq()) ? this.palette.subtle : this.palette.primaryBg)
                    .borderRadius(12)
                    .onClick((): void => {
                      const fid = this.fullWorkSessionId();
                      this.onDismiss();
                      this.onOpenSession(fid);
                    });

                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 5 }) {
                      if (this.isSpinning('copy')) {
                        TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                      }
                      Text(botV2Strings(this.lang).copyAsMineAction)
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink);
                    }
                  }
                    .height(42)
                    .padding({ left: 12, right: 12 })
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(12)
                    .enabled(this.online && !this.isBusy())
                    .onClick((): void => { void this.runCopyAsMine(); });
                }
                .width('100%');
              }

              Row({ space: 8 }) {
                if (isBotRequestInterrupted(this.liveReq())) {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 5 }) {
                      if (this.isSpinning('retry')) {
                        TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                      } else {
                        YuyuIcon({ icon: 'play', iconSize: 13, tint: this.palette.primaryInk });
                      }
                      Text(personalAgentCopy(this.lang).resumeAction)
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.primaryInk);
                    }
                  }
                    .layoutWeight(1)
                    .height(40)
                    .backgroundColor(this.palette.primaryBg)
                    .borderRadius(12)
                    .enabled(this.online && !this.isBusy())
                    .onClick((): void => { void this.runRetry(); });
                }

                if (this.liveReq().status === 'waiting_host' || this.liveReq().status === 'failed' ||
                  this.liveReq().status === 'expired' || this.liveReq().status === 'approval_timeout') {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 5 }) {
                      if (this.isSpinning('retry')) {
                        TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                      }
                      Text(this.liveReq().status === 'waiting_host'
                        ? botV2Strings(this.lang).dispatchNow
                        : retryLabel(this.liveReq(), this.lang))
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink);
                    }
                  }
                    .layoutWeight(1)
                    .height(40)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(12)
                    .enabled(this.online && !this.isBusy())
                    .onClick((): void => { void this.runRetry(); });
                }

                if (this.liveReq().status === 'waiting_host') {
                  Button(botV2Strings(this.lang).moveComputer, { type: ButtonType.Normal })
                    .layoutWeight(1)
                    .height(40)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(12)
                    .enabled(this.online && !this.isBusy())
                    .onClick((): void => { this.showMoveSheet = true; });
                }

                if (this.liveReq().status === 'queued' || this.liveReq().status === 'running' ||
                  this.liveReq().status === 'waiting_host' || this.liveReq().status === 'waiting_user') {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 5 }) {
                      if (this.isSpinning('cancel')) {
                        TurnDots({ phase: 'chase', color: this.palette.dangerStrong, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                      }
                      Text(isBotRequestInterrupted(this.liveReq())
                        ? personalAgentCopy(this.lang).cancelTaskAction : botV2Strings(this.lang).stopAction)
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontColor(this.palette.dangerStrong);
                    }
                  }
                    .layoutWeight(1)
                    .height(40)
                    .backgroundColor(this.palette.dangerTint)
                    .borderRadius(12)
                    .enabled(this.online && !this.isBusy())
                    .onClick((): void => { void this.runCancel(); });
                }

                if (botRequestCanArchive(this.liveReq())) {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 5 }) {
                      if (this.isSpinning('dismiss')) {
                        TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                      }
                      Text(botV2Strings(this.lang).dismiss)
                        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                        .fontColor(this.palette.ink2);
                    }
                  }
                    .layoutWeight(1)
                    .height(40)
                    .backgroundColor(this.palette.subtle)
                    .borderRadius(12)
                    .enabled(this.online && !this.isBusy())
                    .onClick((): void => { void this.runDismissArchive(); });
                }
              }
              .width('100%');
            }
            .width('100%')
            .padding({ top: 4 });
          }
          .width('100%')
          .padding({ left: 18, right: 18, bottom: 24 + this.bottomInset });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 540 });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });

      if (this.showMoveSheet) {
        BotMoveRequestSheet({
          store: this.store,
          hostId: this.hostId,
          request: this.liveReq(),
          palette: this.palette,
          lang: this.lang,
          onDismiss: (): void => { this.showMoveSheet = false; },
        });
      }
    }
    .width('100%')
    .height('100%');
  }
}

// MARK: Move Waiting-Host Request Sheet

@Component
export struct BotMoveRequestSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop request: BotRequest;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State private pendingTick: number = 0;
  @State errorMsg: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onDismiss: () => void = () => {};

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('move_req');
  }

  private hostTargets(): BotHostTarget[] {
    return (this.store.botTargetsByHost[this.hostId] ?? [])
      .filter((t: BotHostTarget): boolean => t.online);
  }

  private async pickHost(targetHostId: string | null): Promise<void> {
    this.errorMsg = '';
    await this.pendingActions.run(
      `move:${targetHostId ?? 'self'}`,
      async (): Promise<void> => {
        await this.store.moveBotRequest(this.hostId, this.request.id, targetHostId);
        this.onDismiss();
      },
      {
        groupKey: 'move_req',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.errorMsg = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => this.onDismiss() });

      Column({ space: 10 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10 });

        Row() {
          Text(botV2Strings(this.lang).moveToComputerTitle)
            .fontSize(scaledFont(16.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 18, right: 16 });

        if (this.errorMsg.length > 0) {
          Text(this.errorMsg)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.danger)
            .padding({ left: 18, right: 18 })
            .width('100%');
        }

        Column({ space: 6 }) {
          // Current computer row with "Now" badge
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'computer', iconSize: 16, tint: this.palette.ink3 });
            Column({ space: 1 }) {
              Text(this.request.targetHostName.length > 0 ? this.request.targetHostName : this.hostId)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(botV2Strings(this.lang).currentComputerLabel)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
            Text(botV2Strings(this.lang).nowBadge)
              .fontSize(scaledFont(11, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .padding({ left: 8, right: 8, top: 3, bottom: 3 })
              .backgroundColor(this.palette.card)
              .borderRadius(999)
              .border({ width: 0.5, color: this.palette.line });
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .backgroundColor(this.palette.subtle)
          .borderRadius(13)
          .opacity(0.75);

          ForEach(this.hostTargets(), (t: BotHostTarget) => {
            Row({ space: 10 }) {
              YuyuIcon({ icon: t.platform === 'win32' ? 'windows' : 'computer', iconSize: 16, tint: this.palette.ink2 });
              Column({ space: 1 }) {
                Text(t.name)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                if (t.isSelf) {
                  Text(botV2Strings(this.lang).homeComputerBadge)
                    .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
              }
              .layoutWeight(1)
              .alignItems(HorizontalAlign.Start);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 11, bottom: 11 })
            .backgroundColor(this.palette.subtle)
            .borderRadius(13)
            .enabled(!this.isBusy())
            .onClick((): void => { void this.pickHost(t.isSelf ? null : t.hostId); });
          }, (t: BotHostTarget): string => `mh-${t.hostId ?? 'self'}`);
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}

// MARK: Not-Done Issues Sheet

@Component
struct BotNotDoneSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop requests: BotRequest[] = [];
  @Prop online: boolean = true;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State private pendingTick: number = 0;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  @State dismissingAll: boolean = false;
  onDismiss: () => void = () => {};
  onInspect: (req: BotRequest) => void = () => {};
  onArchiveIds: (ids: string[]) => Promise<boolean> = async (): Promise<boolean> => false;

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.dismissingAll || this.pendingActions.isGroupPending('not_done');
  }

  private isSpinning(key: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(key);
  }

  private async retryOne(req: BotRequest): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      `retry:${req.id}`,
      async (): Promise<void> => {
        await retryTask(this.store, this.hostId, req, this.lang);
      },
      {
        groupKey: 'not_done',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async dismissOne(req: BotRequest): Promise<void> {
    if (!this.online) return;
    await this.pendingActions.run(
      `dismiss:${req.id}`,
      async (): Promise<void> => {
        await this.onArchiveIds([req.id]);
      },
      {
        groupKey: 'not_done',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async dismissAllNotDone(): Promise<void> {
    if (this.isBusy() || !this.online) return;
    const ids = this.requests.map((r: BotRequest): string => r.id);
    if (ids.length === 0) return;
    this.dismissingAll = true;
    try {
      const ok = await this.onArchiveIds(ids);
      if (ok) this.onDismiss();
    } finally {
      this.dismissingAll = false;
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => this.onDismiss() });

      Column({ space: 10 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10 });

        Row({ space: 8 }) {
          Text(botNotDoneInfo(this.requests, this.lang).title)
            .fontSize(scaledFont(16.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          if (this.requests.length > 0 && this.online) {
            Text(botV2Strings(this.lang).dismissAll)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .enabled(this.online && !this.isBusy())
              .opacity(this.online && !this.isBusy() ? 1 : 0.45)
              .onClick((): void => {
                void this.dismissAllNotDone();
              });
          }
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 18, right: 16 });

        Scroll() {
          Column({ space: 8 }) {
            ForEach(this.requests, (req: BotRequest) => {
              Column({ space: 7 }) {
                Row({ space: 8 }) {
                  if (!interruptedRoutineId(req)) {
                    BotNotDoneStatusDot({ status: req.status, palette: this.palette, lang: this.lang, textSizeIndex: this.store.textSizeIndex });
                  }
                  Column({ space: 2 }) {
                    Text(req.title.length > 0 ? req.title : req.projectName)
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    Text(botNotDoneMetaLine(req, this.lang))
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .maxLines(2)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start);
                }
                .width('100%')
                .onClick((): void => {
                  this.onDismiss();
                  this.onInspect(req);
                });

                Row({ space: 8 }) {
                  if (req.status === 'failed' || req.status === 'expired' || req.status === 'approval_timeout') {
                    Row({ space: 5 }) {
                      if (this.isSpinning(`retry:${req.id}`)) {
                        TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 11, reduceMotion: this.store.reduceMotion });
                      }
                      Text(retryLabel(req, this.lang))
                        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.primaryInk);
                    }
                      .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                      .backgroundColor(this.palette.primaryBg)
                      .borderRadius(9)
                      .opacity(this.online && !this.isBusy() ? 1 : 0.45)
                      .onClick((): void => { if (this.online && !this.isBusy()) void this.retryOne(req); });
                  }
                  Row({ space: 5 }) {
                    if (this.isSpinning(`dismiss:${req.id}`)) {
                      TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 11, reduceMotion: this.store.reduceMotion });
                    }
                    Text(botV2Strings(this.lang).dismiss)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2);
                  }
                    .padding({ left: 10, right: 10, top: 5, bottom: 5 })
                    .backgroundColor(this.palette.card)
                    .borderRadius(9)
                    .border({ width: 0.5, color: this.palette.line })
                    .opacity(this.online && !this.isBusy() ? 1 : 0.45)
                    .onClick((): void => { if (this.online && !this.isBusy()) void this.dismissOne(req); });
                }
                .width('100%');
              }
              .width('100%')
              .padding(12)
              .backgroundColor(this.palette.subtle)
              .borderRadius(14);
            }, (req: BotRequest): string => `nd-${req.id}-${req.updatedAt}`);
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 460 });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}

// MARK: Last-7-Days Grouped History Sheet (By day / By chat, All / Not done)

@Component
struct BotDoneIssuesSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop requests: BotRequest[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State filterMode: 'all' | 'not_done' = 'all';
  @State groupMode: 'day' | 'chat' = 'day';
  onDismiss: () => void = () => {};
  onInspect: (req: BotRequest) => void = () => {};

  private sevenDayItems(): BotRequest[] {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return this.requests.filter((r: BotRequest): boolean => {
      const end = requestEndTs(r);
      if (end < cutoff) return false;
      if (r.status === 'running' || r.status === 'queued' || r.status === 'received' ||
        r.status === 'waiting_user' || r.status === 'waiting_host') return false;
      if (this.filterMode === 'not_done') {
        return r.status !== 'delivered';
      }
      return true;
    });
  }

  private daySections(): BotDoneDaySection[] {
    return groupDoneBotRequestsByDay(this.sevenDayItems());
  }

  private chatSections(): BotDoneChatSection[] {
    return groupDoneBotRequestsByChat(this.sevenDayItems(), (req: BotRequest): BotResolvedChatInfo => {
      return resolveDoneChatOrigin(
        req,
        this.bot,
        (sid: string): string | undefined => this.store.findSession(`${this.hostId}/${sid}`)?.title,
        this.lang,
      );
    });
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({ tint: '#55000000', onBack: (): void => this.onDismiss() });

      Column({ space: 10 }) {
        Column()
          .width(36)
          .height(4)
          .borderRadius(2)
          .backgroundColor(this.palette.faint)
          .margin({ top: 10 });

        Row() {
          Text(botV2Strings(this.lang).last7Days)
            .fontSize(scaledFont(16.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 });
          }
          .width(30)
          .height(30)
          .borderRadius(15)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -9, y: -9, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 18, right: 16 });

        // Filter & Grouping controls
        Row({ space: 8 }) {
          Row({ space: 3 }) {
            Text(botV2Strings(this.lang).filterAll)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(this.filterMode === 'all' ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.filterMode === 'all' ? this.palette.ink : this.palette.ink3)
              .padding({ left: 10, right: 10, top: 5, bottom: 5 })
              .backgroundColor(this.filterMode === 'all' ? this.palette.card : Color.Transparent)
              .borderRadius(8)
              .onClick((): void => { this.filterMode = 'all'; });
            Text(botV2Strings(this.lang).filterNotDone)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(this.filterMode === 'not_done' ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.filterMode === 'not_done' ? this.palette.ink : this.palette.ink3)
              .padding({ left: 10, right: 10, top: 5, bottom: 5 })
              .backgroundColor(this.filterMode === 'not_done' ? this.palette.card : Color.Transparent)
              .borderRadius(8)
              .onClick((): void => { this.filterMode = 'not_done'; });
          }
          .padding(3)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10);

          Blank();

          Row({ space: 3 }) {
            Text(botV2Strings(this.lang).byDay)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(this.groupMode === 'day' ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.groupMode === 'day' ? this.palette.ink : this.palette.ink3)
              .padding({ left: 9, right: 9, top: 5, bottom: 5 })
              .backgroundColor(this.groupMode === 'day' ? this.palette.card : Color.Transparent)
              .borderRadius(8)
              .onClick((): void => { this.groupMode = 'day'; });
            Text(botV2Strings(this.lang).byChat)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(this.groupMode === 'chat' ? FontWeight.Medium : FontWeight.Normal)
              .fontColor(this.groupMode === 'chat' ? this.palette.ink : this.palette.ink3)
              .padding({ left: 9, right: 9, top: 5, bottom: 5 })
              .backgroundColor(this.groupMode === 'chat' ? this.palette.card : Color.Transparent)
              .borderRadius(8)
              .onClick((): void => { this.groupMode = 'chat'; });
          }
          .padding(3)
          .backgroundColor(this.palette.subtle)
          .borderRadius(10);
        }
        .width('100%')
        .padding({ left: 16, right: 16 });

        Scroll() {
          Column({ space: 12 }) {
            if (this.sevenDayItems().length === 0) {
              Text(botV2Strings(this.lang).noHistoryIn7Days)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .padding({ top: 32, bottom: 32 })
                .width('100%')
                .textAlign(TextAlign.Center);
            } else if (this.groupMode === 'day') {
              ForEach(this.daySections(), (sec: BotDoneDaySection) => {
                Column({ space: 6 }) {
                  Text(doneDayTitleText(sec.dayStartMs, this.lang))
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .width('100%');
                  ForEach(sec.requests, (req: BotRequest) => {
                    this.HistoryRow(req);
                  }, (req: BotRequest): string => `hd-${req.id}`);
                }
                .width('100%');
              }, (sec: BotDoneDaySection): string => `day-${sec.dayStartMs}`);
            } else {
              ForEach(this.chatSections(), (sec: BotDoneChatSection) => {
                Column({ space: 6 }) {
                  Text(sec.title)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .width('100%');
                  ForEach(sec.requests, (req: BotRequest) => {
                    this.HistoryRow(req);
                  }, (req: BotRequest): string => `hc-${req.id}`);
                }
                .width('100%');
              }, (sec: BotDoneChatSection): string => `chat-${sec.id}`);
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 480 });
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private HistoryRow(req: BotRequest) {
    Row({ space: 8 }) {
      Column({ space: 2 }) {
        Text(req.title.length > 0 ? req.title : req.projectName)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(botWorkMetaText([req.projectName, relativeTimeText(requestEndTs(req), this.lang)]))
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1);
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      Text(botWorkStatusBadge(req.status, this.palette, this.lang, req).text)
        .fontSize(scaledFont(10.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(botWorkStatusBadge(req.status, this.palette, this.lang, req).ink)
        .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
        .backgroundColor(botWorkStatusBadge(req.status, this.palette, this.lang, req).tint)
        .borderRadius(999);
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .backgroundColor(this.palette.subtle)
    .borderRadius(12)
    .onClick((): void => {
      this.onDismiss();
      this.onInspect(req);
    });
  }
}

/** A component rather than a builder: a builder given several values is not drawn again when they change. */
@Component
struct TaskSectionLabel {
  @Prop title: string;
  @Prop count: number;
  @Prop accent: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number;

  build() {
    Row({ space: 6 }) {
      Text(this.title)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.accent ? this.palette.att : this.palette.ink3);
      if (this.count > 0) {
        Text(String(this.count))
          .fontSize(scaledFont(11, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.accent ? this.palette.att : this.palette.ink3);
      }
    }
    .width('100%')
    .padding({ left: 4, top: 8, bottom: 3 });
  }
}

// MARK: Main BotTasksView

@Component
export struct BotTasksView {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  /** The job to show at once; empty for none. */
  @Prop openRequestId: string = '';
  onRequestShown: () => void = () => {};

  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenWorkRecord: (hostId: string, botId: string) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string) => void;

  @State inspectingRequest: BotRequest | null = null;
  @State movingRequest: BotRequest | null = null;
  @State notDoneSheetOpen: boolean = false;
  @State historySheetOpen: boolean = false;
  @State private pendingTick: number = 0;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private isTaskBusy(key: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending(key);
  }

  private isTaskSpinning(key: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(key);
  }

  aboutToAppear(): void {
    if (this.openRequestId.length === 0) return;
    this.inspectingRequest = this.allBotRequests()
      .find((r: BotRequest): boolean => r.id === this.openRequestId) ?? null;
    this.onRequestShown();
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private allBotRequests(): BotRequest[] {
    return this.store.requestsForBot(this.hostId, this.bot.id);
  }

  private filteredRequests(): BotRequest[] {
    return this.allBotRequests();
  }

  private sections(): BotTaskSections {
    return buildBotTaskSections(this.filteredRequests());
  }

  private grantAsks(): BotGrantAsk[] {
    return this.bot.grantAsks ?? [];
  }

  private channelReplies(): BotChannelReplyWait[] {
    return this.bot.channelReplies ?? [];
  }

  private handoffs(): BotHandoffTasks {
    return this.store.botHandoffTasks(this.bot);
  }

  private todayDisplayCount(): number {
    return botTodayCount(this.sections()) + botHandoffTodayCount(this.handoffs());
  }

  private needsYouTotal(): number {
    return this.grantAsks().length + this.channelReplies().length + this.sections().needsYou.length +
      this.handoffs().needsYou.length;
  }

  private hasAnyLiveContent(): boolean {
    const sec = this.sections();
    const handoffs = this.handoffs();
    return this.needsYouTotal() > 0 ||
      sec.running.length + handoffs.running.length > 0 ||
      sec.queued.length + handoffs.queued.length > 0 ||
      sec.waitingHost.length + handoffs.waitingHost.length > 0 ||
      sec.todayDone.length + handoffs.todayDone.length > 0;
  }

  private async archiveRequestsWithUndo(ids: string[]): Promise<boolean> {
    if (!this.hostOnline() || ids.length === 0) return false;
    const hostId = this.hostId;
    const lang = this.lang;
    const key = ids.length === 1 ? `dismiss:${ids[0]}` : 'dismiss:batch';
    const group = ids.length === 1 ? `req:${ids[0]}` : 'dismiss:batch';
    let archived = false;
    const result = await this.pendingActions.run(
      key,
      async (): Promise<void> => {
        archived = await this.store.runBotAction(
          `bot:archiveTasks:${hostId}/${ids.join(',')}`,
          botActionFailedLead('bot_archive_tasks', lang, '', ids.length),
          lang,
          async (): Promise<void> => {
            await this.store.archiveBotRequests(hostId, ids);
          },
        );
      },
      {
        groupKey: group,
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(formatBotActionFailure('', timedOut ? 'timeout' : err, lang), '', undefined, 'alert');
        },
      },
    );
    if (result.status !== 'completed' || !archived) return false;
    const s = botV2Strings(lang);
    const msg = ids.length === 1
      ? s.dismissedOneToast
      : s.dismissedManyToast.replace('{n}', String(ids.length));
    this.store.showToast(msg, s.undo, (): void => {
      void this.store.unarchiveBotRequestsAction(hostId, ids, lang);
    }, 'archive');
    return true;
  }

  private async moveToFront(req: BotRequest): Promise<void> {
    if (!this.hostOnline()) return;
    await this.pendingActions.run(
      `front:${req.id}`,
      async (): Promise<void> => {
        await this.store.moveBotRequestToFront(this.hostId, req.id);
      },
      {
        groupKey: `req:${req.id}`,
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang), '', undefined, 'alert');
        },
      },
    );
  }

  private async retrySingle(req: BotRequest): Promise<void> {
    if (!this.hostOnline()) return;
    await this.pendingActions.run(
      `retry:${req.id}`,
      async (): Promise<void> => {
        await retryTask(this.store, this.hostId, req, this.lang);
      },
      {
        groupKey: `req:${req.id}`,
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang), '', undefined, 'alert');
        },
      },
    );
  }

  private async cancelSingle(req: BotRequest): Promise<void> {
    if (!this.hostOnline()) return;
    await this.pendingActions.run(
      `cancel:${req.id}`,
      async (): Promise<void> => {
        await this.store.cancelBotRequest(this.hostId, req.id);
      },
      {
        groupKey: `req:${req.id}`,
        onError: (err: Error, timedOut: boolean): void => {
          this.store.showToast(formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang), '', undefined, 'alert');
        },
      },
    );
  }

  private openSessionForRequest(req: BotRequest): void {
    if (req.sessionId !== undefined && req.sessionId.length > 0) {
      const th = (req.targetHostId !== null && req.targetHostId !== undefined && req.targetHostId.length > 0)
        ? req.targetHostId : this.hostId;
      this.onOpenSession(`${th}/${req.sessionId}`);
    } else {
      this.inspectingRequest = req;
    }
  }

  /**
   * Who has the job and since when; only when, for a Bot that is no longer there. One that waits for the user
   * because a restart interrupted it says so first.
   */
  private handoffLine(ho: BotHandoffView, waits: boolean): string {
    const time = relativeTimeText(ho.endedAt ?? ho.createdAt, this.lang);
    const bot = this.store.botById(this.hostId, ho.toBotId);
    const line = bot === undefined
      ? time
      : botV2Strings(this.lang).handedTo.replace('{name}', bot.name).replace('{time}', time);
    return waits && isBotHandoffCutOff(this.hostId, ho, this.store.botRequests)
      ? `${personalAgentCopy(this.lang).statusInterrupted} · ${line}` : line;
  }

  /** Opens the chat of this Bot that asks for the job, or else the Bot doing it. */
  private openHandoff(ho: BotHandoffView): void {
    const chat = botHandoffAskedIn(this.bot, ho, this.store.botRequests);
    if (chat !== undefined) {
      this.onOpenChat(this.hostId, this.bot.id, chat.id);
    } else {
      this.onOpenBot(this.hostId, ho.toBotId);
    }
  }

  @Builder
  private UsageStrip() {
    Row({ space: 10 }) {
      Row({ space: 5 }) {
        Text(this.bot.limits.maxConcurrent !== null
          ? botV2Strings(this.lang).slotsUsage
            .replace('{active}', String(this.bot.activeCount))
            .replace('{max}', String(this.bot.limits.maxConcurrent))
          : botV2Strings(this.lang).slotsUsageUnlimited
            .replace('{active}', String(this.bot.activeCount)))
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2);
      }
      .padding({ left: 10, right: 10, top: 5, bottom: 5 })
      .backgroundColor(this.palette.card)
      .borderRadius(999)
      .border({ width: 0.5, color: this.palette.line });

      Row({ space: 5 }) {
        Text(this.bot.limits.maxDaily !== null
          ? botV2Strings(this.lang).todayUsage
            .replace('{used}', String(this.bot.todayCount))
            .replace('{max}', String(this.bot.limits.maxDaily))
          : botV2Strings(this.lang).todayUsageUnlimited
            .replace('{used}', String(this.todayDisplayCount())))
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.bot.limits.maxDaily !== null && this.bot.todayCount >= this.bot.limits.maxDaily
            ? this.palette.warning
            : this.palette.ink2);
      }
      .padding({ left: 10, right: 10, top: 5, bottom: 5 })
      .backgroundColor(this.palette.card)
      .borderRadius(999)
      .border({ width: 0.5, color: this.palette.line });

      Blank();
    }
    .width('100%');
  }

  /** What a job a restart interrupted reads as, and what can be done with it. */
  @Builder
  private InterruptedActions(req: BotRequest) {
    Column({ space: 8 }) {
      Text(`${personalAgentCopy(this.lang).statusInterrupted} · ${personalAgentCopy(this.lang).interruptedNote}`)
        .fontSize(scaledFont(12, this.store.textSizeIndex))
        .fontColor(this.palette.warning);
      Row({ space: 8 }) {
        Row({ space: 4 }) {
          if (this.isTaskSpinning(`retry:${req.id}`)) {
            TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 11, reduceMotion: this.store.reduceMotion });
          } else {
            YuyuIcon({ icon: 'play', iconSize: 12, tint: this.palette.primaryInk });
          }
          Text(personalAgentCopy(this.lang).resumeAction)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.primaryInk);
        }
        .padding({ left: 11, right: 11, top: 6, bottom: 6 })
        .backgroundColor(this.palette.primaryBg)
        .borderRadius(9)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .onClick((): void => { if (!this.isTaskBusy(`req:${req.id}`)) void this.retrySingle(req); });

        Text(personalAgentCopy(this.lang).cancelTaskAction)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink2)
          .padding({ left: 11, right: 11, top: 6, bottom: 6 })
          .backgroundColor(this.palette.subtle)
          .borderRadius(9)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .onClick((): void => { if (!this.isTaskBusy(`req:${req.id}`)) void this.cancelSingle(req); });
      }
      .opacity(this.hostOnline() && !this.isTaskBusy(`req:${req.id}`) ? 1 : 0.45);
    }
    .padding({ top: 3 })
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private RequestCard(req: BotRequest, trailingMode: 'none' | 'queue' | 'waiting_host' | 'done') {
    Row({ space: 10 }) {
      if (req.status === 'running') {
        TurnDots({
          phase: 'chase',
          color: this.palette.fox,
          dotGridSize: 13,
          reduceMotion: this.store.reduceMotion,
        });
      } else if (req.status === 'waiting_user' || botRequestAwaitsDeliveryAction(req)) {
        YuyuIcon({ icon: 'alert-circle', iconSize: 14, tint: this.palette.att });
      } else if (req.status === 'waiting_host') {
        YuyuIcon({ icon: 'wifi-off', iconSize: 14, tint: this.palette.warning });
      } else if (req.status === 'queued' || req.status === 'received') {
        YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.ink3 });
      } else {
        YuyuIcon({ icon: 'check-circle', iconSize: 14, tint: this.palette.ok });
      }

      Column({ space: 2 }) {
        Row({ space: 6 }) {
          if (req.source.kind !== 'main' && req.source.kind !== 'ui') {
            BotSourceBadge({
              kind: req.source.kind,
              label: req.source.channelShortLabel ?? req.source.channelTitle ?? '',
              compact: true,
              palette: this.palette,
              lang: this.lang,
              isDark: this.isDark,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          Text(req.title.length > 0 ? req.title : req.projectName)
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
        }
        .width('100%');

        Text(botWorkMetaText([
          req.workspace === true ? botV2Strings(this.lang).botSpace : req.projectName,
          req.targetHostName, relativeTimeText(req.updatedAt, this.lang),
        ]))
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        if (isBotRequestInterrupted(req)) {
          this.InterruptedActions(req);
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      if (trailingMode === 'queue' && this.hostOnline()) {
        Row({ space: 4 }) {
          if (this.isTaskSpinning(`front:${req.id}`)) {
            TurnDots({ phase: 'chase', color: this.palette.control, dotGridSize: 10, reduceMotion: this.store.reduceMotion });
          }
          Text(botV2Strings(this.lang).moveToFront)
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control);
        }
        .padding({ left: 8, right: 8, top: 4, bottom: 4 })
        .backgroundColor(this.palette.controlTint)
        .borderRadius(8)
        .opacity(!this.isTaskBusy(`req:${req.id}`) ? 1 : 0.5)
        .onClick((): void => { if (!this.isTaskBusy(`req:${req.id}`)) void this.moveToFront(req); });
      } else if (trailingMode === 'waiting_host' && this.hostOnline()) {
        Text(botV2Strings(this.lang).moveComputer)
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.warning)
          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
          .backgroundColor(this.palette.warningTint)
          .borderRadius(8)
          .onClick((): void => { this.movingRequest = req; });
      } else {
        if (botRequestAwaitsDeliveryAction(req)) {
          Text(botV2Strings(this.lang).deliveryReadyBadge)
            .fontSize(scaledFont(10.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.att)
            .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
            .backgroundColor(this.palette.attTint)
            .borderRadius(999);
        }
        YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 11, bottom: 11 })
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({
      width: (req.status === 'waiting_user' || botRequestAwaitsDeliveryAction(req)) ? 1 : 0.5,
      color: (req.status === 'waiting_user' || botRequestAwaitsDeliveryAction(req)) ? this.palette.attRing : this.palette.line,
    })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => {
      if (req.delivery !== undefined && botDeliveryAwaitsAction(req.delivery)) {
        this.inspectingRequest = req;
      } else if (trailingMode === 'done') {
        this.inspectingRequest = req;
      } else {
        this.openSessionForRequest(req);
      }
    });
  }

  /** A job another Bot has, with the mark of the group it is in. */
  @Builder
  private HandoffCard(ho: BotHandoffView, group: 'needsYou' | 'running' | 'queued' | 'waitingHost' | 'todayDone') {
    Row({ space: 9 }) {
      if (group === 'needsYou') {
        YuyuIcon({ icon: 'alert-circle', iconSize: 14, tint: this.palette.att });
      } else if (group === 'running') {
        TurnDots({
          phase: 'chase',
          color: this.palette.fox,
          dotGridSize: 12,
          reduceMotion: this.store.reduceMotion,
        });
      } else if (group === 'queued') {
        YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.ink3 });
      } else if (group === 'waitingHost') {
        YuyuIcon({ icon: 'wifi-off', iconSize: 14, tint: this.palette.warning });
      } else {
        YuyuIcon({ icon: 'check-circle', iconSize: 14, tint: this.palette.ok });
      }
      Column({ space: 2 }) {
        Text(ho.title)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1);
        Text(this.handoffLine(ho, group === 'needsYou'))
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);
      YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
    }
    .width('100%')
    .padding(12)
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({
      width: group === 'needsYou' ? 1 : 0.5,
      color: group === 'needsYou' ? this.palette.attRing : this.palette.line,
    })
    .onClick((): void => this.openHandoff(ho));
  }

  @Builder
  private DoneSwipeDismiss(req: BotRequest) {
    Row() {
      Button(botV2Strings(this.lang).dismiss, { type: ButtonType.Normal })
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .backgroundColor(this.palette.ink3)
        .borderRadius(12)
        .height('100%')
        .padding({ left: 12, right: 12 })
        .enabled(this.hostOnline())
        .onClick((): void => { void this.archiveRequestsWithUndo([req.id]); });
    }
    .padding({ left: 8 })
    .height('100%');
  }

  private dockInfo(): BotNotDoneInfo {
    return botNotDoneInfo(this.sections().notDone, this.lang);
  }

  @Builder
  private NotDoneBottomDock() {
    if (this.sections().notDone.length === 1) {
      Column() {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            if (!interruptedRoutineId(this.sections().notDone[0])) {
              BotNotDoneStatusDot({ status: this.sections().notDone[0].status, palette: this.palette, lang: this.lang, textSizeIndex: this.store.textSizeIndex });
            }
            Column({ space: 2 }) {
              Text(this.sections().notDone[0].title.length > 0
                ? this.sections().notDone[0].title : this.sections().notDone[0].projectName)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(botNotDoneSubtitle(this.sections().notDone[0], this.lang))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)
            .onClick((): void => { this.inspectingRequest = this.sections().notDone[0]; });
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Row({ space: 8 }) {
            if (this.sections().notDone[0].status === 'failed' ||
              this.sections().notDone[0].status === 'expired' ||
              this.sections().notDone[0].status === 'approval_timeout') {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isTaskSpinning(`retry:${this.sections().notDone[0].id}`)) {
                    TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(retryLabel(this.sections().notDone[0], this.lang))
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
              }
                .layoutWeight(1)
                .height(34)
                .backgroundColor(this.palette.primaryBg)
                .borderRadius(10)
                .enabled(this.hostOnline() && !this.isTaskBusy(`req:${this.sections().notDone[0].id}`))
                .onClick((): void => { void this.retrySingle(this.sections().notDone[0]); });
            }
            Button({ type: ButtonType.Normal }) {
              Row({ space: 5 }) {
                if (this.isTaskSpinning(`dismiss:${this.sections().notDone[0].id}`)) {
                  TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                }
                Text(botV2Strings(this.lang).dismiss)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2);
              }
            }
              .layoutWeight(1)
              .height(34)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .enabled(this.hostOnline() && !this.isTaskBusy(`req:${this.sections().notDone[0].id}`))
              .onClick((): void => { void this.archiveRequestsWithUndo([this.sections().notDone[0].id]); });
          }
          .width('100%');
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 })
        .borderRadius(20)
        .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.tray,
        })
        .border({ width: 0.75, color: this.dockInfo().warning ? this.palette.dangerBorder : this.palette.line })
        .shadow({ radius: 14, color: this.isDark ? '#44000000' : '#18000000', offsetY: 4 });
      }
      .width('100%')
      .padding({ left: 14, right: 14, bottom: 14 + this.bottomInset });
    } else if (this.sections().notDone.length > 1) {
      Column() {
        Row({ space: 9 }) {
          if (this.dockInfo().warning) {
            YuyuIcon({ icon: 'alert-circle', iconSize: 16, tint: this.palette.dangerStrong });
          }
          Column({ space: 1 }) {
            Text(this.dockInfo().title)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            if (this.dockInfo().summary.length > 0) {
              Text(this.dockInfo().summary)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
          YuyuIcon({ icon: 'chevron-up', iconSize: 13, tint: this.palette.ink3 });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 11, bottom: 11 })
        .alignItems(VerticalAlign.Center)
        .borderRadius(20)
        .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
          policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
          colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
          inactiveColor: this.palette.tray,
        })
        .border({ width: 0.75, color: this.dockInfo().warning ? this.palette.dangerBorder : this.palette.line })
        .shadow({ radius: 14, color: this.isDark ? '#44000000' : '#18000000', offsetY: 4 })
        .onClick((): void => { this.notDoneSheetOpen = true; });
      }
      .width('100%')
      .padding({ left: 14, right: 14, bottom: 14 + this.bottomInset });
    }
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      List({ space: 8 }) {
        // 1. Waiting for you
        if (this.needsYouTotal() > 0) {
          ListItem() {
            TaskSectionLabel({
              title: botV2Strings(this.lang).waitingForYou,
              count: this.needsYouTotal(),
              accent: true,
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          }

          ForEach(this.grantAsks(), (ask: BotGrantAsk) => {
            ListItem() {
              Row({ space: 9 }) {
                YuyuIcon({ icon: ask.unregisterProjectOnly === true ? 'trash' : ask.ssh !== undefined ? 'server' : 'folder-open', iconSize: 14, tint: this.palette.att });
                Column({ space: 2 }) {
                  Text(ask.unregisterProjectOnly === true ? botRemovalTitle(this.lang) : ask.ssh !== undefined
                    ? `${botV2Strings(this.lang).sshAccessAskTitle}: ${ask.ssh.alias}`
                    : (ask.registerProjectOnly === true
                      ? `${botV2Strings(this.lang).registerProjectAskTitle}: ${ask.projectName ?? ask.hostName}`
                      : (ask.projectName ?? ask.hostName)))
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .maxLines(1);
                  Text(ask.unregisterProjectOnly === true ? botRemovalSummary(ask, this.lang) : ask.hostName)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
                if (ask.unregisterProjectOnly !== true && ask.ssh !== undefined) {
                  BotSshLevelPill({
                    level: ask.ssh.level,
                    palette: this.palette,
                    lang: this.lang,
                    textSizeIndex: this.store.textSizeIndex,
                  });
                } else if (ask.unregisterProjectOnly !== true) {
                  BotGrantLevelPill({
                    level: ask.level,
                    palette: this.palette,
                    lang: this.lang,
                    textSizeIndex: this.store.textSizeIndex,
                  });
                }
                YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
              }
              .width('100%')
              .padding(12)
              .backgroundColor(this.palette.card)
              .borderRadius(14)
              .border({ width: 1, color: this.palette.attRing })
              .onClick((): void => this.onOpenSession(`${this.hostId}/${ask.sessionId}`));
            }
          }, (ask: BotGrantAsk): string => `ga-${ask.id}:${ask.unregisterProjectOnly === true}:${ask.hostName}:${ask.projectName ?? ''}`);

          ForEach(this.channelReplies(), (rep: BotChannelReplyWait) => {
            ListItem() {
              Row({ space: 9 }) {
                YuyuIcon({ icon: 'reply', iconSize: 14, tint: this.palette.att });
                Column({ space: 2 }) {
                  Text(botV2Strings(this.lang).replyAwaitingReview)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                  Text(rep.chatTitle)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                }
                .layoutWeight(1)
                .alignItems(HorizontalAlign.Start);
                YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
              }
              .width('100%')
              .padding(12)
              .backgroundColor(this.palette.card)
              .borderRadius(14)
              .border({ width: 1, color: this.palette.attRing })
              .onClick((): void => this.onOpenChat(this.hostId, this.bot.id, rep.chatId));
            }
          }, (rep: BotChannelReplyWait): string => `cr-${rep.id}`);

          ForEach(this.sections().needsYou, (req: BotRequest) => {
            ListItem() {
              this.RequestCard(req, 'none');
            }
          }, (req: BotRequest): string => `ny-${req.id}-${req.updatedAt}`);

          ForEach(this.handoffs().needsYou, (ho: BotHandoffView) => {
            ListItem() {
              this.HandoffCard(ho, 'needsYou');
            }
          }, (ho: BotHandoffView): string => `ny-ho-${ho.id}`);
        }

        // 2. Working
        if (this.sections().running.length + this.handoffs().running.length > 0) {
          ListItem() {
            TaskSectionLabel({
              title: botV2Strings(this.lang).workingHeader,
              count: this.sections().running.length + this.handoffs().running.length,
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          }

          ForEach(this.sections().running, (req: BotRequest) => {
            ListItem() {
              this.RequestCard(req, 'none');
            }
          }, (req: BotRequest): string => `rn-${req.id}-${req.updatedAt}`);

          ForEach(this.handoffs().running, (ho: BotHandoffView) => {
            ListItem() {
              this.HandoffCard(ho, 'running');
            }
          }, (ho: BotHandoffView): string => `rn-ho-${ho.id}`);
        }

        // 3. Queued
        if (this.sections().queued.length + this.handoffs().queued.length > 0) {
          ListItem() {
            TaskSectionLabel({
              title: botV2Strings(this.lang).queuedHeader,
              count: this.sections().queued.length + this.handoffs().queued.length,
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          ForEach(this.sections().queued, (req: BotRequest) => {
            ListItem() {
              this.RequestCard(req, 'queue');
            }
          }, (req: BotRequest): string => `qd-${req.id}-${req.updatedAt}`);

          ForEach(this.handoffs().queued, (ho: BotHandoffView) => {
            ListItem() {
              this.HandoffCard(ho, 'queued');
            }
          }, (ho: BotHandoffView): string => `qd-ho-${ho.id}`);
        }

        // 4. Waiting for a computer
        if (this.sections().waitingHost.length + this.handoffs().waitingHost.length > 0) {
          ListItem() {
            TaskSectionLabel({
              title: botV2Strings(this.lang).waitingComputerHeader,
              count: this.sections().waitingHost.length + this.handoffs().waitingHost.length,
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          ForEach(this.sections().waitingHost, (req: BotRequest) => {
            ListItem() {
              this.RequestCard(req, 'waiting_host');
            }
          }, (req: BotRequest): string => `wh-${req.id}-${req.updatedAt}`);

          ForEach(this.handoffs().waitingHost, (ho: BotHandoffView) => {
            ListItem() {
              this.HandoffCard(ho, 'waitingHost');
            }
          }, (ho: BotHandoffView): string => `wh-ho-${ho.id}`);
        }

        // 5. Today (with swipe Dismiss + Undo)
        if (this.sections().todayDone.length + this.handoffs().todayDone.length > 0) {
          ListItem() {
            TaskSectionLabel({
              title: botV2Strings(this.lang).todayHeader,
              count: this.sections().todayDone.length + this.handoffs().todayDone.length,
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          ForEach(this.sections().todayDone, (req: BotRequest) => {
            ListItem() {
              this.RequestCard(req, 'done');
            }
            .swipeAction({
              end: this.hostOnline() ? { builder: (): void => { this.DoneSwipeDismiss(req); } } : undefined,
            });
          }, (req: BotRequest): string => `td-${req.id}-${req.updatedAt}`);

          ForEach(this.handoffs().todayDone, (ho: BotHandoffView) => {
            ListItem() {
              this.HandoffCard(ho, 'todayDone');
            }
          }, (ho: BotHandoffView): string => `td-ho-${ho.id}`);
        }

        // Empty stage when nothing live
        if (!this.hasAnyLiveContent()) {
          ListItem() {
            BotDetailEmptyStage({
              icon: 'task-daily',
              title: this.allBotRequests().length === 0
                ? botV2Strings(this.lang).noTasksYet
                : botV2Strings(this.lang).noActiveWork,
              description: this.sections().notDone.length > 0
                ? botV2Strings(this.lang).notDoneBelow.replace('{n}', String(this.sections().notDone.length))
                : botV2Strings(this.lang).noTasksYetBody.replace('{name}', this.bot.name),
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
        }

        // Footer: N today · M working · Work record › + 7-day history
        ListItem() {
          Column({ space: 0 }) {
            Row({ space: 8 }) {
              Text(botV2Strings(this.lang).todayAndWorkingSummary
                .replace('{today}', String(this.todayDisplayCount()))
                .replace('{working}', String(this.store.botPageActiveCount(this.bot))))
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .layoutWeight(1);
              Row({ space: 3 }) {
                Text(botV2Strings(this.lang).workRecord)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control);
                YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.control });
              }
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 12, bottom: 12 })
            .alignItems(VerticalAlign.Center)
            .onClick((): void => this.onOpenWorkRecord(this.hostId, this.bot.id));

            if (this.sections().weekCount > 0) {
              Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 14 });
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.ink3 });
                Text(`${botV2Strings(this.lang).last7Days} · ${botV2Strings(this.lang).endedViewByDayOrChat.replace('{n}', String(this.sections().weekCount))}`)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
                YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
              }
              .width('100%')
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .onClick((): void => { this.historySheetOpen = true; });
            }
          }
          .width('100%')
          .backgroundColor(this.palette.card)
          .borderRadius(14)
          .border({ width: 0.5, color: this.palette.line })
          .margin({ top: 10 });
        }

        ListItem() {
          Column().height((this.sections().notDone.length > 0 ? 112 : 28) + this.bottomInset);
        }
      }
      .width('100%')
      .height('100%')
      .padding({ left: 14, right: 14, top: 8 })
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);

      // Floating Liquid Glass Not-Done bottom dock
      this.NotDoneBottomDock();

      if (this.inspectingRequest !== null) {
        BotTaskDetailSheet({
          store: this.store,
          hostId: this.hostId,
          request: this.inspectingRequest,
          online: this.hostOnline(),
          palette: this.palette,
          lang: this.lang,
          isDark: this.isDark,
          onDismiss: (): void => { this.inspectingRequest = null; },
          onOpenSession: (fid: string): void => this.onOpenSession(fid),
          onOpenArtifactLink: this.onOpenArtifactLink,
        });
      }

      if (this.movingRequest !== null) {
        BotMoveRequestSheet({
          store: this.store,
          hostId: this.hostId,
          request: this.movingRequest,
          palette: this.palette,
          lang: this.lang,
          onDismiss: (): void => { this.movingRequest = null; },
        });
      }

      if (this.notDoneSheetOpen) {
        BotNotDoneSheet({
          store: this.store,
          hostId: this.hostId,
          requests: this.sections().notDone,
          online: this.hostOnline(),
          palette: this.palette,
          lang: this.lang,
          onDismiss: (): void => { this.notDoneSheetOpen = false; },
          onInspect: (req: BotRequest): void => { this.inspectingRequest = req; },
          onArchiveIds: (ids: string[]): Promise<boolean> => this.archiveRequestsWithUndo(ids),
        });
      }

      if (this.historySheetOpen) {
        BotDoneIssuesSheet({
          store: this.store,
          hostId: this.hostId,
          bot: this.bot,
          requests: this.filteredRequests(),
          palette: this.palette,
          lang: this.lang,
          onDismiss: (): void => { this.historySheetOpen = false; },
          onInspect: (req: BotRequest): void => { this.inspectingRequest = req; },
        });
      }
    }
    .width('100%')
    .height('100%');
  }
}
