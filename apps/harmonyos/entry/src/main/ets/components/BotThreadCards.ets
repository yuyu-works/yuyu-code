// Bot thread entries: BotDispatchCard, BotHandoffRow, BotChangeCard, and BotChangeLine —
// 1:1 port of Kettu for iOS BotThreadCards.swift.

import { showAppAlert } from '../state/AppAlert';
import {
  analyzeBotChange,
  approvalCardCopy,
  BOT_TOOLS_FOLD_LIMIT,
  botChangeGrantLineKey,
  botGrantDisplayLabel,
  botToolKindLabel,
  formatEffortChoiceLabel,
  formatModelChoiceLabel,
  listHasHidden,
  textShownWhole,
  visibleInlineText,
  visibleText,
  containsArtifactLink,
  isBotRequestInterrupted,
  isBotRequestWorking,
  isBotSessionDetachEligible,
  isExternalBotSource,
  parseMarkdown,
  SIGHT_STEPS,
  TargetSight,
  targetSightKey,
  wordedText,
} from '@yuyu/kit';
import type {
  BotChangeDecision,
  BotChangeDiffRow,
  BotChangeEntry,
  BotChangeGrantLine,
  BotChangeSummary,
  BotChangeToolLine,
  BotDispatchEntry,
  BotGrant,
  BotHandoffEntry,
  BotLimits,
  BotRequest,
  BotRequestSourceKind,
  BotRequestStatus,
  ThreadEntry,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { botActionFailedLead, formatBotActionFailure } from '../state/BotActionFeedback';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import { requestStrings } from '../theme/RequestStrings';
import { botV2Strings } from '../theme/BotV2Strings';
import { botGrantTone, botSshTone } from '../yuyu/YuyuBotStatus';
import type { ProposalPrefill } from '../yuyu/YuyuNewBotProposal';
import type { NewBotPrefill } from '../theme/BotV2Strings';
import { scaledFont } from '../theme/Typography';
import { BotAvatarView } from './BotAvatarView';
import { BotRequestStatusPill, BotSourceBadge } from './BotBadges';
import { BotGrantLevelPill, BotSshLevelPill } from './BotV2Parts';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';
import { MarkdownText } from './MarkdownText';
import { TurnDots } from './TurnDots';
import { ExpandableCode } from './PermissionTargetBox';
import { RequestWaitingFooter } from './RequestCardParts';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';

@Component
export struct BotDispatchCard {
  private closed: boolean = false;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop entry: BotDispatchEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State private pendingTick: number = 0;
  @State detachedLocally: boolean = false;
  @State actionError: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string) => void;

  aboutToDisappear(): void {
    this.closed = true;
    this.pendingActions.dispose();
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('dispatch');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`disp:${action}`);
  }

  private liveRequest(): BotRequest | undefined {
    return this.store.botRequests.find((r: BotRequest): boolean =>
      r.hostId === this.hostId && r.id === this.entry.requestId);
  }

  private status(): BotRequestStatus {
    return this.liveRequest()?.status ?? this.entry.status;
  }

  private rawSessionId(): string | undefined {
    return this.liveRequest()?.sessionId ?? this.entry.sessionId;
  }

  private rawTargetHostId(): string | null | undefined {
    const live = this.liveRequest();
    return live !== undefined ? live.targetHostId : this.entry.targetHostId;
  }

  private resolvedTargetHostId(): string {
    const raw = this.rawTargetHostId();
    if (raw !== null && raw !== undefined && raw.length > 0) return raw;
    return this.hostId;
  }

  private targetHostName(): string {
    const live = this.liveRequest()?.targetHostName ?? '';
    if (live.length > 0) return live;
    if (this.entry.targetHostName.length > 0) return this.entry.targetHostName;
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private homeHostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private projectName(): string {
    const live = this.liveRequest()?.projectName ?? '';
    if (live.length > 0) return live;
    if (this.entry.projectName.length > 0) return this.entry.projectName;
    const parts = this.entry.projectPath.replace(/[\\/]+$/, '').split(/[\\/]/);
    return parts[parts.length - 1] ?? this.entry.projectPath;
  }

  private summaryText(): string {
    return (this.liveRequest()?.summary ?? this.entry.summary ?? '').trim();
  }

  private errorText(): string {
    const request = this.liveRequest();
    const live = wordedText(request?.errorMessage, request?.error ?? '', this.lang).trim();
    if (live.length > 0) return live;
    return (this.entry.error ?? '').trim();
  }

  private sourceKind(): BotRequestSourceKind | undefined {
    return this.liveRequest()?.source.kind ?? this.entry.sourceKind;
  }

  private sourceLabel(): string {
    const live = this.liveRequest()?.source;
    if (live !== undefined) {
      const s = (live.channelShortLabel ?? '').trim();
      if (s.length > 0) return s;
      const t = (live.channelTitle ?? '').trim();
      if (t.length > 0) return t;
    }
    return this.entry.sourceLabel ?? '';
  }

  private canOpenSession(): boolean {
    const sid = this.rawSessionId();
    return sid !== undefined && sid.length > 0 && this.store.hostById(this.resolvedTargetHostId()) !== undefined;
  }

  private canDetach(): boolean {
    if (this.detachedLocally) return false;
    const sid = this.rawSessionId();
    const summary = sid !== undefined ? this.store.findSession(`${this.hostId}/${sid}`) : undefined;
    return isBotSessionDetachEligible(
      sid,
      this.rawTargetHostId(),
      this.hostId,
      summary,
      this.liveRequest()?.archivedAt,
    );
  }

  private canRetry(): boolean {
    const st = this.status();
    return this.interrupted() || st === 'waiting_host' || st === 'failed';
  }

  private interrupted(): boolean {
    return isBotRequestInterrupted(this.liveRequest());
  }

  /** The way on is the card's main action: work that failed may be left alone. */
  private retryIsMain(): boolean {
    return this.interrupted() || this.status() === 'waiting_host';
  }

  private retryLabel(): string {
    if (this.interrupted()) return personalAgentCopy(this.lang).resumeAction;
    return this.status() === 'waiting_host' ? botStrings(this.lang).dispatchNow : botStrings(this.lang).retry;
  }

  private sessionIsMain(): boolean {
    return this.status() === 'waiting_user' && !this.interrupted();
  }

  private metaLine(): string {
    const parts: string[] = [];
    const hostName = this.targetHostName();
    if (hostName.length > 0) parts.push(hostName);
    const proj = this.projectName();
    if (proj.length > 0) parts.push(proj);
    const agent = this.store.agentNameForHost(this.resolvedTargetHostId(), this.entry.agentId);
    if (agent.length > 0) parts.push(agent);
    const branch = (this.liveRequest()?.branch ?? this.entry.branch ?? '').trim();
    if (branch.length > 0) parts.push(branch);
    const repliedAt = this.liveRequest()?.source.repliedAt ?? this.entry.repliedAt;
    if (repliedAt !== undefined) parts.push(botStrings(this.lang).replied);
    return parts.join(' · ');
  }

  private offlineNote(): string {
    const summary = this.summaryText();
    if (summary.length > 0) return summary;
    return this.lang === 'zh-CN'
      ? `已暂存在 ${this.homeHostName()}，${this.targetHostName()} 上线后即可派发。`
      : `Saved locally on ${this.homeHostName()}. Dispatch once ${this.targetHostName()} is back online.`;
  }

  private cardBorderColor(): string {
    const st = this.status();
    if (st === 'waiting_user') return this.palette.attRing;
    if (st === 'waiting_host') return this.palette.warning;
    if (st === 'failed') return this.palette.dangerBorder;
    return this.palette.line;
  }

  private openWork(): void {
    const sid = this.rawSessionId();
    if (sid === undefined || sid.length === 0) return;
    this.onOpenSession(`${this.resolvedTargetHostId()}/${sid}`);
  }

  private confirmDetach(): void {
    const sid = this.rawSessionId();
    if (sid === undefined || sid.length === 0) return;
    const s = botStrings(this.lang);
    const hostId = this.hostId;
    showAppAlert(this.getUIContext(), {
      title: `${s.moveToRegularSession}?`,
      message: s.moveToRegularConfirmBody,
      primaryButton: {
        value: s.cancel,
        action: () => {},
      },
      secondaryButton: {
        value: s.moveToRegularSession,
        fontColor: this.palette.control,
        action: () => {
          void this.performDetach(hostId, sid);
        },
      },
    }, (): boolean => !this.closed && this.hostId === hostId && this.rawSessionId() === sid,
      (): void => this.confirmDetach());
  }

  private async performDetach(hostId: string, sid: string): Promise<void> {
    this.actionError = '';
    await this.pendingActions.run(
      'disp:detach',
      async (): Promise<void> => {
        const ok = await this.store.detachBotSession(hostId, sid);
        if (ok) {
          this.detachedLocally = true;
          this.getUIContext().getPromptAction().showToast({ message: botStrings(this.lang).movedToRegularSessions });
        } else {
          this.actionError = botStrings(this.lang).sessionNoLongerManaged;
        }
      },
      {
        groupKey: 'dispatch',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async performRetry(): Promise<void> {
    this.actionError = '';
    await this.pendingActions.run(
      'disp:retry',
      async (): Promise<void> => {
        const updated = await this.store.retryBotRequest(this.hostId, this.entry.requestId);
        if (updated.status === 'failed' && updated.error !== undefined && updated.error.length > 0) {
          this.actionError = wordedText(updated.errorMessage, friendlyErrorWords(updated.error, this.lang), this.lang);
        }
      },
      {
        groupKey: 'dispatch',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  private async performCancel(): Promise<void> {
    this.actionError = '';
    await this.pendingActions.run(
      'disp:cancel',
      async (): Promise<void> => {
        await this.store.cancelBotRequest(this.hostId, this.entry.requestId);
      },
      {
        groupKey: 'dispatch',
        onError: (err: Error, timedOut: boolean): void => {
          const msg = formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang);
          this.actionError = msg;
          showAppToast(msg, '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  @Builder
  private ContextMenu() {
    Menu() {
      if (this.canOpenSession()) {
        MenuItem({ content: botStrings(this.lang).openSession })
          .onClick((): void => this.openWork());
      }
      if (this.canDetach()) {
        MenuItem({ content: botStrings(this.lang).moveToRegularSession })
          .enabled(this.store.isHostConnected(this.hostId) && !this.isBusy())
          .onClick((): void => this.confirmDetach());
      }
      if (this.canRetry()) {
        MenuItem({
          content: this.retryLabel(),
        })
          .enabled(this.store.isHostConnected(this.hostId) && !this.isBusy())
          .onClick((): void => { void this.performRetry(); });
      }
      if (isBotRequestWorking(this.status()) || this.status() === 'waiting_host') {
        MenuItem({ content: botStrings(this.lang).cancelRequest })
          .enabled(this.store.isHostConnected(this.hostId) && !this.isBusy())
          .onClick((): void => { void this.performCancel(); });
      }
    }
  }

  build() {
    Column({ space: 8 }) {
      Column({ space: 5 }) {
        Row({ space: 6 }) {
          if (this.sourceKind() !== undefined && isExternalBotSource(this.sourceKind()!)) {
            BotSourceBadge({
              kind: this.sourceKind()!,
              label: this.sourceLabel(),
              compact: true,
              palette: this.palette,
              lang: this.lang,
              isDark: this.isDark,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          Text(this.entry.title.length > 0 ? this.entry.title : this.projectName())
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          BotRequestStatusPill({
            status: this.status(),
            interrupted: this.interrupted(),
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Text(this.metaLine())
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%');
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .onClick((): void => {
        if (this.canOpenSession()) this.openWork();
      });

      if (this.status() === 'waiting_host') {
        Row({ space: 7 }) {
          YuyuIcon({ icon: 'wifi-off', iconSize: 13, tint: this.palette.warning });
          Text(this.offlineNote())
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.warning)
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        .padding({ left: 10, right: 10, top: 8, bottom: 8 })
        .backgroundColor(this.palette.warningTint)
        .borderRadius(10);
      }

      if ((this.actionError.length > 0 ? this.actionError : this.errorText()).length > 0) {
        Row({ space: 7 }) {
          YuyuIcon({ icon: 'alert', iconSize: 13, tint: this.palette.dangerStrong });
          Text(this.actionError.length > 0 ? this.actionError : this.errorText())
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.danger)
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        .padding({ left: 10, right: 10, top: 8, bottom: 8 })
        .backgroundColor(this.palette.dangerTint)
        .borderRadius(10);
      }

      if (this.summaryText().length > 0 && this.status() !== 'waiting_host' && this.summaryText() !== this.errorText()) {
        if (containsArtifactLink(this.summaryText())) {
          MarkdownText({
            blocks: parseMarkdown(this.summaryText()),
            palette: this.palette,
            language: this.lang,
            textSizeIndex: this.store.textSizeIndex,
            isDark: this.isDark,
            onOpenArtifactLink: this.onOpenArtifactLink,
          });
        } else {
          Text(this.summaryText())
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%');
        }
      }

      if (this.detachedLocally) {
        Row({ space: 5 }) {
          YuyuIcon({ icon: 'check-circle', iconSize: 12, tint: this.palette.ok });
          Text(botStrings(this.lang).movedToRegularSessions)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.success);
        }
      }

      if (this.canOpenSession() || this.canDetach() || this.canRetry()) {
        Flex({ wrap: FlexWrap.Wrap }) {
          if (this.canOpenSession()) {
            Row({ space: 5 }) {
              YuyuIcon({
                icon: 'external',
                iconSize: 13,
                tint: this.sessionIsMain() ? this.palette.primaryInk : this.palette.ink,
              });
              Text(botStrings(this.lang).openSession)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.sessionIsMain() ? this.palette.primaryInk : this.palette.ink);
            }
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .backgroundColor(this.sessionIsMain() ? this.palette.primaryBg : this.palette.subtle)
            .borderRadius(9)
            .margin({ right: 7, bottom: 5 })
            .onClick((): void => this.openWork());
          }

          if (this.canDetach()) {
            Row({ space: 5 }) {
              if (this.isSpinning('detach')) {
                TurnDots({ phase: 'chase', color: this.palette.ink2, dotGridSize: 13, reduceMotion: this.store.reduceMotion });
              } else {
                YuyuIcon({ icon: 'unlink', iconSize: 13, tint: this.palette.ink2 });
              }
              Text(botStrings(this.lang).moveToRegularSession)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2);
            }
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .backgroundColor(this.palette.subtle)
            .borderRadius(9)
            .opacity(this.store.isHostConnected(this.hostId) && !this.isBusy() ? 1 : 0.45)
            .margin({ right: 7, bottom: 5 })
            .onClick((): void => {
              if (this.store.isHostConnected(this.hostId) && !this.isBusy()) {
                this.confirmDetach();
              }
            });
          }

          if (this.canRetry()) {
            Row({ space: 5 }) {
              if (this.isSpinning('retry')) {
                TurnDots({
                  phase: 'chase',
                  color: this.retryIsMain() ? this.palette.primaryInk : this.palette.ink,
                  dotGridSize: 13,
                  reduceMotion: this.store.reduceMotion,
                });
              } else {
                YuyuIcon({
                  icon: this.retryIsMain() ? 'play' : 'refresh',
                  iconSize: 13,
                  tint: this.retryIsMain() ? this.palette.primaryInk : this.palette.ink,
                });
              }
              Text(this.retryLabel())
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.retryIsMain() ? this.palette.primaryInk : this.palette.ink);
            }
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .backgroundColor(this.retryIsMain() ? this.palette.primaryBg : this.palette.subtle)
            .borderRadius(9)
            .opacity(this.store.isHostConnected(this.hostId) && !this.isBusy() ? 1 : 0.45)
            .margin({ right: 7, bottom: 5 })
            .onClick((): void => {
              if (this.store.isHostConnected(this.hostId) && !this.isBusy()) {
                void this.performRetry();
              }
            });
          }
        }
        .width('100%')
        .margin({ top: 2 });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .backgroundColor(this.palette.card)
    .borderRadius(15)
    .border({
      width: (this.status() === 'waiting_user' || this.status() === 'waiting_host' || this.status() === 'failed') ? 1 : 0.5,
      color: this.cardBorderColor(),
    })
    .bindContextMenu(this.ContextMenu, ResponseType.LongPress);
  }
}

@Component
export struct BotHandoffRow {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop entry: BotHandoffEntry;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  onOpenBot: (hostId: string, botId: string) => void = () => {};

  private statusWord(): string {
    const s = botStrings(this.lang);
    if (this.entry.status === 'completed') return s.completed;
    if (this.entry.status === 'failed') return s.failed;
    return s.sent;
  }

  private statusColor(): string {
    if (this.entry.status === 'completed') return this.palette.success;
    if (this.entry.status === 'failed') return this.palette.danger;
    return this.palette.primaryInk;
  }

  private preview(): string {
    if (this.entry.summary !== undefined && this.entry.summary.length > 0) return this.entry.summary;
    return this.entry.prompt;
  }

  build() {
    Row({ space: 8 }) {
      if (this.store.botById(this.hostId, this.entry.botId) !== undefined) {
        BotAvatarView({
          avatar: this.store.botById(this.hostId, this.entry.botId)!.avatar,
          avatarSize: 22,
          fallbackName: this.entry.botName,
          botHostId: this.hostId,
          botId: this.entry.botId,
          botUpdatedAt: this.store.botById(this.hostId, this.entry.botId)!.updatedAt,
          customImageUrl: this.store.botAvatarUrl(this.hostId, this.entry.botId),
          palette: this.palette,
          isDark: this.isDark,
          quiet: true,
          reduceMotion: this.store.reduceMotion,
        });
      } else {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'bot', iconSize: 14, tint: this.palette.ink2 });
        }
        .width(22)
        .height(22)
        .borderRadius(6)
        .backgroundColor(this.palette.card);
      }

      Column({ space: 1 }) {
        Row({ space: 5 }) {
          Text(this.entry.botName.length > 0 ? this.entry.botName : `@${this.entry.botHandle}`)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.threadInk)
            .maxLines(1);
          if (this.entry.botHandle.length > 0) {
            Text(`@${this.entry.botHandle}`)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.threadFaint)
              .maxLines(1);
          }
          Text(this.statusWord())
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.statusColor())
            .maxLines(1);
        }
        if (this.preview().length > 0) {
          Text(this.preview())
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.threadMuted)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.threadFaint });
    }
    .width('100%')
    .padding({ left: 11, right: 11, top: 8, bottom: 8 })
    .backgroundColor(this.palette.subtle)
    .borderRadius(12)
    .onClick((): void => this.onOpenBot(this.hostId, this.entry.botId));
  }
}

@Component
export struct BotChangeCard {
  @ObjectLink store: AppStore;
  @Prop fullSessionId: string;
  @Prop hostId: string;
  @Prop @Watch('syncSight') entry: BotChangeEntry;
  @Prop online: boolean = true;
  @Prop answersInDock: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @State private pendingTick: number = 0;
  @State @Watch('syncSight') contentOpenedKey: string = '';
  private sight: TargetSight = new TargetSight();
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  onEditFirstBot: (hostId: string, prefill: NewBotPrefill) => void = () => {};

  private contentKey(): string {
    return `${this.entry.id}\n${this.entry.bot.roleMarkdown ?? ''}\n${this.entry.before?.roleMarkdown ?? ''}\n${this.entry.bot.ownTools?.length ?? 0}`;
  }

  private contentOpen(): boolean {
    return this.contentOpenedKey === this.contentKey();
  }

  private changeSummary(): BotChangeSummary {
    const opts = this.store.agentOptionsByHost !== undefined ? (this.store.agentOptionsByHost[this.hostId] ?? []) : [];
    const provs = this.store.hostProvidersByHost !== undefined ? (this.store.hostProvidersByHost[this.hostId] ?? []) : [];
    return analyzeBotChange(
      this.entry,
      this.lang,
      (id: string): string => this.store.agentNameForHost(this.hostId, id),
      (g: BotGrant): string => this.grantLabel(g),
      (agentId: string, model: string | undefined): string | null =>
        formatModelChoiceLabel(agentId, model, opts, provs),
      (agentId: string, model: string | undefined, effort: string | undefined): string | null =>
        formatEffortChoiceLabel(agentId, model, effort, opts, provs),
    );
  }

  private hasHiddenContent(sum: BotChangeSummary): boolean {
    const open = this.contentOpen();
    if (listHasHidden(sum.toolLines.length, BOT_TOOLS_FOLD_LIMIT, open)) return true;
    if (sum.roleChanged) {
      if (sum.roleBefore.length > 0 && !textShownWhole(sum.roleBefore, open)) return true;
      if (sum.roleAfter.length > 0 && !textShownWhole(sum.roleAfter, open)) return true;
    }
    return false;
  }

  aboutToDisappear(): void {
    this.pendingActions.dispose();
    this.sight.forget();
  }

  private sightKey(): string {
    const row: ThreadEntry = { id: this.entry.id, kind: 'bot_change', createdAt: 0, botChange: this.entry };
    return targetSightKey(row);
  }

  private cardShownWhole(): boolean {
    const sum = this.changeSummary();
    return !sum.unlistedDiff && !this.hasHiddenContent(sum);
  }

  private setContentOpen(open: boolean): void {
    this.contentOpenedKey = open ? this.contentKey() : '';
    this.syncSight();
  }

  syncSight(): void {
    if (this.entry.outcome !== undefined) this.sight.forget();
    else this.sight.sync(this.sightKey(), this.cardShownWhole());
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('bot_change');
  }

  private isSpinning(decision: BotChangeDecision): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`bc:${decision}`);
  }

  private isWiderGrant(index: number): boolean {
    const indices = this.entry.proposer?.widerGrantIndices;
    return indices !== undefined && indices.includes(index);
  }

  private grantLabel(g: BotGrant): string {
    return botGrantDisplayLabel(g, this.store, this.hostId, this.lang, botV2Strings(this.lang).wholeComputer);
  }

  private buildPrefill(): ProposalPrefill {
    const b = this.entry.bot;
    return {
      name: b.name,
      handle: b.handle,
      description: b.description,
      avatar: b.avatar,
      agentId: b.agentId,
      model: b.model,
      effort: b.effort,
      grants: b.grants !== undefined ? b.grants.slice() : [],
      roleMarkdown: b.roleMarkdown ?? '',
      limits: b.limits,
      sourceSessionId: this.fullSessionId.indexOf('/') > 0 || this.hostId.length === 0
        ? this.fullSessionId
        : `${this.hostId}/${this.fullSessionId}`,
      sourceEntryId: this.entry.id,
      sourceProposal: JSON.stringify(b),
      sourceExpiresAt: this.entry.expiresAt,
    };
  }

  private cardTitle(): string {
    const s = botStrings(this.lang);
    switch (this.entry.action) {
      case 'create': return s.createBotCard;
      case 'update': return s.updateBotCard;
      case 'delete': return s.deleteBotCard;
      default: return s.updateBotRoleCard;
    }
  }

  private confirmTitle(): string {
    const s = botStrings(this.lang);
    switch (this.entry.action) {
      case 'create': return s.createAction;
      case 'update': return s.updateAction;
      case 'delete': return s.deleteAction;
      default: return s.saveRoleAction;
    }
  }

  private settledLine(): string {
    const s = botStrings(this.lang);
    const name = visibleInlineText(this.entry.bot.name);
    const outcome = this.entry.outcome;
    if (outcome === undefined) return '';
    if (outcome.kind === 'done') {
      if (this.entry.action === 'create') return s.createdBotLine.replace('{name}', name);
      if (this.entry.action === 'update') return s.updatedBotLine.replace('{name}', name);
      if (this.entry.action === 'delete') return s.deletedBotLine.replace('{name}', name);
      return s.updatedRoleLine.replace('{name}', name);
    }
    if (outcome.kind === 'failed' && outcome.message !== undefined && outcome.message.length > 0) {
      return s.botChangeFailedLine.replace('{message}', outcome.message);
    }
    if (outcome.kind === 'expired') return s.botChangeExpiredLine;
    return s.declinedBotChangeLine.replace('{name}', name);
  }

  private limitsSummaryText(): string {
    const limits: BotLimits = this.entry.bot.limits;
    const zh = this.lang === 'zh-CN';
    const parts: string[] = [];
    if (limits.maxConcurrent !== null) {
      parts.push(zh ? `同时 ${limits.maxConcurrent}` : `${limits.maxConcurrent} at once`);
    }
    if (limits.maxDaily !== null) {
      parts.push(zh ? `每天 ${limits.maxDaily}` : `${limits.maxDaily} a day`);
    }
    if (limits.timeLimitMinutes !== null) {
      parts.push(zh ? `时长 ${limits.timeLimitMinutes} 分钟` : `${limits.timeLimitMinutes} min each`);
    }
    if (limits.maxUnattendedRounds !== null) {
      parts.push(zh ? `无人值守 ${limits.maxUnattendedRounds} 轮` : `${limits.maxUnattendedRounds} unattended rounds`);
    }
    if (parts.length === 0) {
      return botStrings(this.lang).unlimited;
    }
    return parts.join(' · ');
  }

  private async submit(decision: BotChangeDecision): Promise<void> {
    if (!this.online) return;
    if (decision === 'confirm') {
      const sum = this.changeSummary();
      if (sum.unlistedDiff || this.hasHiddenContent(sum)) return;
    }
    await this.pendingActions.run(
      `bc:${decision}`,
      async (): Promise<void> => {
        await this.store.runBotAction(
          `bot:changeCard:${this.fullSessionId}/${this.entry.id}`,
          botActionFailedLead('bot_answer_request', this.lang),
          this.lang,
          async (): Promise<void> => {
            await this.store.answerBotChange(
              this.fullSessionId,
              this.entry.id,
              decision,
              this.entry.bot.keepSessions,
              undefined,
              decision === 'confirm' ? ['tools'] : undefined,
            );
          },
        );
      },
      {
        groupKey: 'bot_change',
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  build() {
    if (this.entry.outcome !== undefined) {
      Row({ space: 7 }) {
        YuyuIcon({
          icon: this.entry.outcome.kind === 'done' ? 'check-circle' : 'x-circle',
          iconSize: 14,
          tint: this.entry.outcome.kind === 'done'
            ? this.palette.ok
            : (this.entry.outcome.kind === 'failed' ? this.palette.dangerStrong : this.palette.threadFaint),
        });
        Text(this.settledLine())
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.threadMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        if (this.entry.deviceName !== undefined && this.entry.deviceName.length > 0) {
          Text(this.entry.deviceName)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.threadFaint);
        }
      }
      .width('100%')
      .constraintSize({ minHeight: 24 });
    } else {
      Column({ space: 0 }) {
        Row({ space: 10 }) {
          BotAvatarView({
            avatar: this.entry.bot.avatar,
            avatarSize: 32,
            fallbackName: this.entry.bot.name,
            botHostId: this.entry.botId !== undefined ? this.hostId : '',
            botId: this.entry.botId ?? '',
            botUpdatedAt: this.entry.botId !== undefined ? (this.store.botById(this.hostId, this.entry.botId)?.updatedAt ?? 0) : 0,
            palette: this.palette,
            isDark: this.isDark,
            quiet: true,
            reduceMotion: this.store.reduceMotion,
          });
          Column({ space: 2 }) {
            Text(this.cardTitle())
              .fontSize(scaledFont(15.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            Text(visibleInlineText(`${this.entry.bot.name} · @${this.entry.bot.handle}`))
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontColor(this.palette.threadMuted)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 13, bottom: 10 });

        Column({ space: 6 }) {
          if (this.entry.proposer?.botName !== undefined && this.entry.proposer.botName.length > 0) {
            Row({ space: 6 }) {
              if (this.entry.proposer.avatar !== undefined) {
                BotAvatarView({
                  avatar: this.entry.proposer.avatar,
                  customImageUrl: this.store.botAvatarUrl(this.hostId, this.entry.proposer.botId ?? ''),
                  avatarSize: 18,
                  fallbackName: this.entry.proposer.botName,
                  botHostId: this.entry.proposer.botId !== undefined ? this.hostId : '',
                  botId: this.entry.proposer.botId ?? '',
                  botUpdatedAt: this.entry.proposer.botId !== undefined
                    ? (this.store.botById(this.hostId, this.entry.proposer.botId)?.updatedAt ?? 0) : 0,
                  palette: this.palette,
                  isDark: this.isDark,
                  quiet: true,
                  reduceMotion: this.store.reduceMotion,
                });
              } else {
                YuyuIcon({ icon: 'bot', iconSize: 13, tint: this.palette.ink3 });
              }
              Text(botV2Strings(this.lang).proposedBy.replace('{name}', visibleInlineText(this.entry.proposer.botName)))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
            }
            .width('100%')
            .padding({ bottom: 4 });
          }

          ForEach(this.changeSummary().rows, (row: BotChangeDiffRow) => {
            Column({ space: 2 }) {
              Text(row.label)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%');
              if (row.before.length > 0) {
                Text(`${approvalCardCopy(this.lang).botChangeBefore}: ${visibleText(row.before)}`)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
                Text(`${approvalCardCopy(this.lang).botChangeNow}: ${visibleText(row.after)}`)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .width('100%');
              } else {
                Text(visibleText(row.after))
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .width('100%');
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          }, (row: BotChangeDiffRow): string => `bcr-${row.key}-${row.before}-${row.after}`);

          if (this.changeSummary().grantLines.length > 0) {
            Column({ space: 5 }) {
              Text(botV2Strings(this.lang).resources)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
              ForEach(this.changeSummary().grantLines, (gl: BotChangeGrantLine) => {
                Row({ space: 6 }) {
                  YuyuIcon({
                    icon: gl.grant.kind === 'mcp_tool'
                      ? 'mcp'
                      : (gl.grant.kind === 'ssh' ? 'terminal' : (gl.grant.kind === 'computer' ? 'computer' : 'folder')),
                    iconSize: 12,
                    tint: gl.grantIndex >= 0 && this.isWiderGrant(gl.grantIndex) ? this.palette.warning : this.palette.ink3,
                  });
                  Text(visibleInlineText((gl.kind === 'added' ? '+ ' : (gl.kind === 'removed' ? '- ' : '')) + gl.label))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(gl.kind === 'removed' ? this.palette.dangerStrong : this.palette.ink)
                    .wordBreak(WordBreak.BREAK_ALL)
                    .layoutWeight(1);
                  if (gl.grantIndex >= 0 && this.isWiderGrant(gl.grantIndex)) {
                    Text(botV2Strings(this.lang).widerThanProposer)
                      .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.warning)
                      .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                      .backgroundColor(this.palette.warningTint)
                      .borderRadius(999);
                  }
                  if (gl.kind === 'changed') {
                    Text(`${gl.beforeLevel} → ${gl.afterLevel}`)
                      .fontSize(scaledFont(11, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(gl.grant.kind === 'mcp_tool'
                        ? this.palette.ink2
                        : (gl.grant.kind === 'ssh'
                          ? botSshTone(gl.grant.level, this.palette).ink
                          : botGrantTone(gl.grant.level, this.palette).ink))
                      .padding({ left: 7, right: 7, top: 2.5, bottom: 2.5 })
                      .backgroundColor(gl.grant.kind === 'mcp_tool'
                        ? this.palette.subtle
                        : (gl.grant.kind === 'ssh'
                          ? botSshTone(gl.grant.level, this.palette).tint
                          : botGrantTone(gl.grant.level, this.palette).tint))
                      .borderRadius(999);
                  } else if (gl.grant.kind === 'mcp_tool') {
                    Text(botV2Strings(this.lang).alwaysAllowedBadge)
                      .fontSize(scaledFont(10.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink2)
                      .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                      .backgroundColor(this.palette.subtle)
                      .borderRadius(999);
                  } else if (gl.grant.kind === 'ssh') {
                    BotSshLevelPill({
                      level: gl.grant.level,
                      palette: this.palette,
                      lang: this.lang,
                      textSizeIndex: this.store.textSizeIndex,
                    });
                  } else {
                    BotGrantLevelPill({
                      level: gl.grant.level,
                      palette: this.palette,
                      lang: this.lang,
                      textSizeIndex: this.store.textSizeIndex,
                    });
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Top);
              }, (gl: BotChangeGrantLine): string => botChangeGrantLineKey(gl, this.lang));
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ top: 4 });
          }

          if (this.changeSummary().toolLines.length > 0) {
            Column({ space: 4 }) {
              Text(approvalCardCopy(this.lang).botChangeToolsLabel)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
              ForEach(
                this.changeSummary().toolLines.slice(0, this.contentOpen() ? this.changeSummary().toolLines.length : BOT_TOOLS_FOLD_LIMIT),
                (tl: BotChangeToolLine) => {
                  Column({ space: 1 }) {
                    Text(`${tl.kind === 'added' ? '+ ' : (tl.kind === 'removed' ? '- ' : '')}${botToolKindLabel(tl.toolKind, this.lang)} · ${visibleText(tl.title)}`)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(tl.kind === 'removed' ? this.palette.dangerStrong : this.palette.ink)
                      .width('100%');
                    if (tl.note.length > 0) {
                      Text(tl.note)
                        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                        .fontColor(this.palette.dangerStrong)
                        .width('100%');
                    }
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start);
                },
                (tl: BotChangeToolLine): string => tl.key,
              );
              if (this.changeSummary().toolLines.length > BOT_TOOLS_FOLD_LIMIT) {
                Text(this.contentOpen() ? requestStrings(this.lang).hideDetails : requestStrings(this.lang).targetOpen)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .padding({ top: 2, bottom: 2 })
                  .onClick((): void => { this.setContentOpen(!this.contentOpen()); });
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ top: 4 });
          }

          if (this.changeSummary().roleChanged) {
            Column({ space: 4 }) {
              if (this.changeSummary().roleBefore.length > 0) {
                Text(`${approvalCardCopy(this.lang).botChangeRoleLabel} (${approvalCardCopy(this.lang).botChangeBefore})`)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3);
                ExpandableCode({
                  content: this.changeSummary().roleBefore,
                  open: this.contentOpen(),
                  palette: this.palette,
                  lang: this.lang,
                  textSizeIndex: this.store.textSizeIndex,
                  onOpenChange: (open: boolean): void => { this.setContentOpen(open); },
                });
              }
              Text(this.entry.before !== undefined
                ? `${approvalCardCopy(this.lang).botChangeRoleLabel} (${approvalCardCopy(this.lang).botChangeNow})`
                : approvalCardCopy(this.lang).botChangeRoleLabel)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
              if (this.changeSummary().roleAfter.length > 0) {
                ExpandableCode({
                  content: this.changeSummary().roleAfter,
                  open: this.contentOpen(),
                  palette: this.palette,
                  lang: this.lang,
                  textSizeIndex: this.store.textSizeIndex,
                  onOpenChange: (open: boolean): void => { this.setContentOpen(open); },
                });
              } else {
                Text(approvalCardCopy(this.lang).botChangeNone)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
              }
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
            .padding({ top: 4 });
          }

          if (this.changeSummary().unlistedDiff) {
            Text(approvalCardCopy(this.lang).botChangeUnlistedWarning)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.dangerStrong)
              .width('100%')
              .padding({ top: 4 });
          }
          if (this.entry.action === 'delete' && (this.entry.sessions ?? 0) > 0) {
            Row({ space: 10 }) {
              Text(botStrings(this.lang).sessionsLabel)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width(64);
              Text(this.entry.bot.keepSessions !== false
                ? (this.lang === 'zh-CN' ? `保留 ${this.entry.sessions} 个历史会话` : `Keeps ${this.entry.sessions} historical sessions`)
                : (this.lang === 'zh-CN' ? `删除 ${this.entry.sessions} 个历史会话` : `Deletes ${this.entry.sessions} historical sessions`))
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
            }
          }
        }
        .width('100%')
        .padding({ left: 12, right: 12, top: 8, bottom: 10 })
        .margin({ left: 12, right: 12, bottom: 10 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(12);

        if (!this.answersInDock) {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);

          Column({ space: 6 }) {
            Row({ space: 8 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  if (this.isSpinning('decline')) {
                    TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 12, reduceMotion: this.store.reduceMotion });
                  }
                  Text(botStrings(this.lang).dontAction)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink);
                }
              }
                .layoutWeight(1)
                .height(38)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .enabled(this.online && !this.isBusy())
                .onClick((): void => { void this.submit('decline'); });

              if (!this.changeSummary().unlistedDiff) {
                if (this.hasHiddenContent(this.changeSummary())) {
                  Button(requestStrings(this.lang).targetOpen)
                    .layoutWeight(1)
                    .height(38)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.primaryInk)
                    .backgroundColor(this.palette.primaryBg)
                    .borderRadius(10)
                    .onClick((): void => { this.setContentOpen(true); });
                } else {
                  Button({ type: ButtonType.Normal }) {
                    Row({ space: 5 }) {
                      if (this.isSpinning('confirm')) {
                        TurnDots({
                          phase: 'chase',
                          color: this.entry.action === 'delete' ? this.palette.dangerStrong : this.palette.primaryInk,
                          dotGridSize: 12,
                          reduceMotion: this.store.reduceMotion,
                        });
                      }
                      Text(this.confirmTitle())
                        .fontSize(scaledFont(14, this.store.textSizeIndex))
                        .fontColor(this.entry.action === 'delete' ? this.palette.dangerStrong : this.palette.primaryInk);
                    }
                  }
                    .layoutWeight(1)
                    .height(38)
                    .backgroundColor(this.entry.action === 'delete' ? this.palette.dangerTint : this.palette.primaryBg)
                    .borderRadius(10)
                    .enabled(this.online && !this.isBusy())
                    .onClick((): void => { void this.submit('confirm'); });
                }
              }
            }
            .width('100%');

            if (this.entry.action === 'create') {
              Button(botV2Strings(this.lang).editFirst)
                .width('100%')
                .height(34)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .backgroundColor(Color.Transparent)
                .enabled(this.online && !this.isBusy())
                .onClick((): void => {
                  this.onEditFirstBot(this.hostId, this.buildPrefill());
                });
            }
          }
          .width('100%')
          .padding(10);
        } else {
          Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
          if (this.entry.action === 'create') {
            Row() {
              Text(botV2Strings(this.lang).editFirst)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .padding({ left: 12, right: 12, top: 8, bottom: 4 })
                .onClick((): void => {
                  if (this.online) this.onEditFirstBot(this.hostId, this.buildPrefill());
                });
            }
            .width('100%');
          }
          RequestWaitingFooter({
            expiresAt: this.entry.expiresAt,
            clockOffset: this.store.onPhoneClock(this.hostId, 0),
            closes: true,
            palette: this.palette,
            lang: this.lang,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
      }
      .width('100%')
      .backgroundColor(this.palette.card)
      .borderRadius(16)
      .border({ width: 1, color: this.palette.attRing })
      .onAreaChange((_old: Area, next: Area): void => {
        this.sight.setCardHeight(Number(next.height));
      })
      .onVisibleAreaChange(SIGHT_STEPS, (_visible: boolean, part: number): void => {
        this.sight.report(this.sightKey(), part, this.cardShownWhole());
      });
    }
  }
}
