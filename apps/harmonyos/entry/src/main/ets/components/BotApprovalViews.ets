// Bot approval views & live work strip — 1:1 port of Kettu for iOS
// BotNeedsApprovalCard (BotsListView.swift), BotWorkApprovalDock & BotLiveWorkStrip (BotChatView.swift).

import {
  AnswerNotShown,
  AnswerPause,
  dockAllowStep,
  isDestructivePermission,
  isExternalBotSource,
  mayAllowPermission,
  pagerIndex,
  permissionOpenKey,
  permissionToVerify,
  SecondTap,
  targetInSight,
} from '@yuyu/kit';
import type { AllowStep, AnswerCheck, AskedRequest, BotRequest, DockEntry, PermissionRequest } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { interruptedWaitingWork, pendingBotAskDisplayHeadline } from '../state/BotHelpers';
import { botActionFailedLead, formatBotActionFailure } from '../state/BotActionFeedback';
import { HOST_FOREGROUND_KEY, KEYBOARD_UP_KEY } from '../entryability/EntryAbility';
import { ownAnswers } from '../state/HostSessions';
import type { PendingBotAsk, WaitingBotWorkItem } from '../state/BotHelpers';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { overviewStrings } from '../theme/OverviewStrings';
import { botStrings } from '../theme/BotStrings';
import { botV2Strings } from '../theme/BotV2Strings';
import { requestStrings } from '../theme/RequestStrings';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { scaledFont } from '../theme/Typography';
import { ANSWER_WAIT_OPACITY, showSwitchedTitle } from './AnswerSwitch';
import { BotSourceBadge } from './BotBadges';
import { permissionOptionLabel } from './RequestCardParts';
import { botRemovalDetails, botRemovalTitle } from '../yuyu/YuyuBotRemovalText';
import { YuyuIcon } from './YuyuIcon';
import { showAppToast } from './ToastOverlay';
import { PermissionTargetBox } from './PermissionTargetBox';
import { TurnDots } from './TurnDots';
import { PendingActionTracker } from '../yuyu/YuyuPendingActions';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';

/** Resume and Cancel for work a restart interrupted, in place of the answers of a request. */
@Component
struct InterruptedWorkButtons {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop requestId: string;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @State private pendingTick: number = 0;
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });

  aboutToDisappear(): void {
    this.pendingActions.dispose();
  }

  private canAct(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.store.isHostConnected(this.hostId) && !this.pendingActions.isGroupPending(this.requestId);
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`${action}:${this.requestId}`);
  }

  private async act(action: 'resume' | 'cancel'): Promise<void> {
    if (!this.canAct()) return;
    const hostId = this.hostId;
    const requestId = this.requestId;
    await this.pendingActions.run(
      `${action}:${requestId}`,
      async (): Promise<void> => {
        if (action === 'resume') await this.store.retryBotRequest(hostId, requestId);
        else await this.store.cancelBotRequest(hostId, requestId);
      },
      {
        groupKey: requestId,
        onError: (err: Error, timedOut: boolean): void => {
          showAppToast(formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  build() {
    Row({ space: 8 }) {
      Row({ space: 5 }) {
        if (this.isSpinning('cancel')) {
          TurnDots({ phase: 'chase', color: this.palette.ink, dotGridSize: 13, reduceMotion: this.store.reduceMotion });
        }
        Text(personalAgentCopy(this.lang).cancelTaskAction)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
      }
      .layoutWeight(1)
      .height(44)
      .justifyContent(FlexAlign.Center)
      .backgroundColor(this.palette.subtle)
      .borderRadius(12)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => { void this.act('cancel'); });

      Row({ space: 5 }) {
        if (this.isSpinning('resume')) {
          TurnDots({ phase: 'chase', color: this.palette.primaryInk, dotGridSize: 13, reduceMotion: this.store.reduceMotion });
        } else {
          YuyuIcon({ icon: 'play', iconSize: 14, tint: this.palette.primaryInk });
        }
        Text(personalAgentCopy(this.lang).resumeAction)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.primaryInk);
      }
      .layoutWeight(1)
      .height(44)
      .justifyContent(FlexAlign.Center)
      .backgroundColor(this.palette.primaryBg)
      .borderRadius(12)
      .accessibilityRole(AccessibilityRoleType.BUTTON)
      .onClick((): void => { void this.act('resume'); });
    }
    .width('100%')
    .opacity(this.canAct() ? 1 : 0.45);
  }
}

/** What the card of `item` asks; `ask` is read from the computer after the item is listed. */
function askedOfBotWork(item: WaitingBotWorkItem | undefined, ask: PendingBotAsk | undefined): AskedRequest | undefined {
  if (item === undefined) return undefined;
  if (ask === undefined) return { key: item.id, answers: [], loading: true };
  return {
    key: JSON.stringify([item.id, item.targetHostId, ask.fullSessionId, ask.kind, ask.requestId,
      ask.approveOptionId, ask.declineOptionId, ask.botMcpOptionId,
      permissionToVerify(ask.permission, ask.approveOptionId ?? ask.declineOptionId ?? '')]),
    // A change to a Bot is answered by its entry, anything else by the request's own id.
    answers: [ask.requestId, `${ask.sessionId}\n${ask.requestId}`],
  };
}

@Component
export struct BotNeedsApprovalCard {
  @ObjectLink @Watch('onItemsChanged') store: AppStore;
  @Prop @Watch('onItemsChanged') items: WaitingBotWorkItem[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @State selectedIndex: number = 0;
  @State private pendingTick: number = 0;
  /** The request shown took the place of one handled elsewhere a moment ago; see `AnswerPause`. */
  @State answersWait: boolean = false;
  @State titleOpacity: number = 1;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  private shownId: string = '';
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
    if (waits && !this.pause.isOpening && !this.pause.isRevealing) {
      const ask = this.currentAsk();
      const title = ask === undefined ? '' : pendingBotAskDisplayHeadline(ask, this.lang);
      showSwitchedTitle(this.getUIContext(), title, this.store.reduceMotion,
        (opacity: number): void => { this.titleOpacity = opacity; });
    }
  });
  @State openedKey: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  @State private tapCooldownTick: number = 0;
  private cooldownTimer: number = -1;
  private secondTap: SecondTap = new SecondTap();
  private lastAskId: string = '';
  @State private answerRevision: number = 0;
  private closed: boolean = false;
  onOpenSession: (fullSessionId: string) => void = () => {};

  aboutToAppear(): void {
    this.pause.setActive(this.hostForeground);
    this.onItemsChanged();
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.clearCooldownTimer();
    this.pause.dispose();
    this.pendingActions.dispose();
  }

  private clearCooldownTimer(): void {
    if (this.cooldownTimer !== -1) {
      clearTimeout(this.cooldownTimer);
      this.cooldownTimer = -1;
    }
  }

  private scheduleCooldownRefresh(id: string): void {
    this.clearCooldownTimer();
    const left = this.secondTap.remainingMs(id, Date.now());
    if (left > 0) {
      this.cooldownTimer = setTimeout((): void => {
        this.cooldownTimer = -1;
        this.tapCooldownTick++;
      }, left + 16);
    }
    this.tapCooldownTick++;
  }

  private isApproveCooling(): boolean {
    const _tick = this.tapCooldownTick;
    void _tick;
    const id = this.askIdentityOf(this.current(), this.currentAsk());
    return id.length > 0 && this.secondTap.isCooling(id, Date.now());
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
  }

  /** Stays on the item shown while the list around it changes. */
  onItemsChanged(): void {
    this.selectedIndex = pagerIndex(
      this.items.map((it: WaitingBotWorkItem): string => it.id), this.shownId, this.selectedIndex);
    this.shownId = this.current()?.id ?? '';
    const asked = askedOfBotWork(this.current(), this.currentAsk());
    this.pause.show(asked);
    const id = asked === undefined || asked.loading === true ? '' : asked.key;
    if (id !== this.lastAskId) {
      this.openedKey = '';
      this.answerRevision++;
      this.lastAskId = id;
      if (id.length > 0) { this.secondTap.appear(id, Date.now()); this.scheduleCooldownRefresh(id); }
    }
  }

  private askIdentityOf(item: WaitingBotWorkItem | undefined, ask: PendingBotAsk | undefined): string {
    if (item === undefined || ask === undefined) return '';
    return askedOfBotWork(item, ask)?.key ?? '';
  }

  private checkFor(item: WaitingBotWorkItem, ask: PendingBotAsk, approve: boolean): AnswerCheck {
    const expectedId = this.askIdentityOf(item, ask);
    const expectedRequestId = ask.requestId;
    const revision = this.answerRevision;
    return (sentTo: string): void => {
      const shownItem = this.current();
      const shownAsk = this.currentAsk();
      if (!this.closed && this.answerRevision === revision && shownItem !== undefined && shownAsk !== undefined &&
        this.store.isHostConnected(shownItem.targetHostId) &&
        this.hostForeground && !this.answersWait && this.askIdentityOf(shownItem, shownAsk) === expectedId &&
        expectedRequestId.length > 0 && sentTo === expectedRequestId) {
        if (approve && this.secondTap.drops(expectedId, Date.now())) throw new AnswerNotShown('');
        return;
      }
      const text = overviewStrings(this.lang).detailItemChanged;
      showAppToast(text, '', undefined, 'alert-circle', 2.8);
      throw new AnswerNotShown(text);
    };
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('bot_approval');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`ask:${action}`);
  }

  private current(): WaitingBotWorkItem | undefined {
    if (this.items.length === 0) return undefined;
    const idx = this.selectedIndex >= 0 && this.selectedIndex < this.items.length ? this.selectedIndex : 0;
    return this.items[idx];
  }

  private interrupted(): BotRequest | undefined {
    return interruptedWaitingWork(this.current());
  }

  private currentAsk(): PendingBotAsk | undefined {
    const item = this.current();
    if (item === undefined || item.fullSessionId === undefined || this.interrupted() !== undefined) return undefined;
    return this.store.botPendingAsks[item.fullSessionId];
  }

  private headerLine(item: WaitingBotWorkItem): string {
    const state = interruptedWaitingWork(item) !== undefined ? personalAgentCopy(this.lang).statusInterrupted : '';
    return [state, item.botName, item.hostName, item.projectName].filter((s: string): boolean => s.length > 0).join(' · ');
  }

  private step(delta: number): void {
    if (this.items.length <= 1) return;
    this.selectedIndex = (this.selectedIndex + delta + this.items.length) % this.items.length;
    const id = this.askIdentityOf(this.current(), this.currentAsk());
    this.openedKey = '';
    this.answerRevision++;
    this.lastAskId = id;
    if (id.length > 0) { this.secondTap.choose(id); this.clearCooldownTimer(); }
    this.shownId = this.current()?.id ?? '';
    this.pause.choose();
    this.onItemsChanged();
  }

  private isOpen(permission: PermissionRequest): boolean {
    return this.openedKey === permissionOpenKey(permission);
  }

  private setOpen(open: boolean): void {
    const permission = this.currentAsk()?.permission;
    const wasOpen = permission !== undefined && this.isOpen(permission);
    this.openedKey = open && permission !== undefined ? permissionOpenKey(permission) : '';
    if (open) {
      const id = this.askIdentityOf(this.current(), this.currentAsk());
      if (id.length > 0) { this.secondTap.appear(id, Date.now()); this.scheduleCooldownRefresh(id); }
    }
    if (open && !wasOpen) this.pause.reveal();
  }

  /** Until the whole request can be read here, the button opens the session instead. */
  private canDirectApprove(ask: PendingBotAsk): boolean {
    if (ask.permission === undefined || ask.approveOptionId === undefined) return false;
    return mayAllowPermission(ask.permission, this.isOpen(ask.permission) ? 'open' : 'box');
  }

  private canDirectDecline(ask: PendingBotAsk): boolean {
    return ask.kind === 'bot_change' || ask.kind === 'bot_target_access' || ask.declineOptionId !== undefined;
  }

  private approveButtonLabel(ask: PendingBotAsk): string {
    if (ask.kind === 'bot_target_access' && ask.botTargetAccess?.registerProjectOnly === true) {
      return botV2Strings(this.lang).addAsProjectAndAllow;
    }
    return ask.approve !== undefined ? permissionOptionLabel(ask.approve, this.lang) : botStrings(this.lang).approve;
  }

  private async answer(ask: PendingBotAsk, approve: boolean, overrideOptionId?: string): Promise<void> {
    const item = this.current();
    if (this.closed || item === undefined || this.answersWait || !this.hostForeground || this.isBusy() ||
      !this.store.isHostConnected(item.targetHostId) || (approve && !this.canDirectApprove(ask))) return;
    const check = this.checkFor(item, ask, approve);
    const key = approve ? (overrideOptionId !== undefined ? 'always_bot' : 'approve') : 'deny';
    await this.pendingActions.run(
      `ask:${key}`,
      async (): Promise<void> => {
        await this.store.runBotAction(
          `bot:approval:${ask.fullSessionId}/${ask.requestId}`,
          botActionFailedLead('bot_answer_request', this.lang),
          this.lang,
          async (): Promise<void> => {
            try {
              await this.store.answerPendingBotAsk(ask, approve, overrideOptionId, check);
            } catch (error) {
              // The visibility check already explains a changed request, and ignores a second tap.
              if (!(error instanceof AnswerNotShown)) throw error as Error;
            }
          },
        );
      },
      {
        groupKey: 'bot_approval',
        onError: (err: Error, timedOut: boolean): void => {
          if (err instanceof AnswerNotShown) return;
          showAppToast(formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  /** Differs whenever the buttons answer something else. */
  private pauseKey(): string {
    return `${this.current()?.id ?? ''}:${this.answerRevision}`;
  }

  build() {
    if (this.current() !== undefined) {
      Column({ space: 10 }) {
        Row({ space: 7 }) {
          Text(this.headerLine(this.current()!))
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().att)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          if (isExternalBotSource(this.current()!.sourceKind)) {
            BotSourceBadge({
              kind: this.current()!.sourceKind,
              label: this.current()!.sourceLabel ?? '',
              compact: true,
              palette: this.approvalPalette(),
              lang: this.lang,
              isDark: this.isDark,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          if (this.items.length > 1) {
            Row({ space: 4 }) {
              Stack() {
                YuyuIcon({ icon: 'chevron-left', iconSize: 12, tint: this.approvalPalette().ink2 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(28)
              .height(28)
              .borderRadius(14)
              .backgroundColor(this.approvalPalette().subtle)
              .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(yuyuUiCopy(this.lang).previousItem)
              .onClick((): void => this.step(-1));
              Text(`${(this.selectedIndex % this.items.length) + 1}/${this.items.length}`)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.approvalPalette().ink3);
              Stack() {
                YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.approvalPalette().ink2 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(28)
              .height(28)
              .borderRadius(14)
              .backgroundColor(this.approvalPalette().subtle)
              .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(requestStrings(this.lang).next)
              .onClick((): void => this.step(1));
            }
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Column({ space: 3 }) {
          if (this.currentAsk() !== undefined) {
            if (this.currentAsk()!.permission !== undefined) {
              Scroll() {
                PermissionTargetBox({
                  request: this.currentAsk()!.permission!,
                  open: this.isOpen(this.currentAsk()!.permission!),
                  palette: this.approvalPalette(),
                  lang: this.lang,
                  textSizeIndex: this.store.textSizeIndex,
                  onOpenChange: (open: boolean): void => this.setOpen(open),
                });
              }
              .opacity(this.titleOpacity)
              .width('100%')
              .constraintSize({ maxHeight: 260 })
              .align(Alignment.Top)
              .scrollBar(BarState.Auto);
            } else if (this.currentAsk()!.botTargetAccess?.unregisterProjectOnly === true) {
              Text(botRemovalTitle(this.lang))
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink);
              Scroll() {
                Text(botRemovalDetails(this.currentAsk()!.botTargetAccess!, this.lang))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.approvalPalette().ink2)
                  .width('100%');
              }
              .width('100%')
              .constraintSize({ maxHeight: 260 });
            } else if (pendingBotAskDisplayHeadline(this.currentAsk()!, this.lang).length > 0) {
              Text(pendingBotAskDisplayHeadline(this.currentAsk()!, this.lang))
                .opacity(this.titleOpacity)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            if (this.current()!.title.length > 0) {
              Text(this.current()!.title)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.approvalPalette().ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
          } else {
            Text(this.current()!.title)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.interrupted() !== undefined) {
              Text(personalAgentCopy(this.lang).interruptedNote)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.approvalPalette().ink3);
            }
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 11, right: 11, top: 9, bottom: 9 })
        .backgroundColor(this.approvalPalette().codeBlock)
        .borderRadius(12)
        .border({ width: 0.5, color: this.approvalPalette().line });

        if (this.interrupted() !== undefined) {
          InterruptedWorkButtons({
            store: this.store,
            hostId: this.current()!.homeHostId,
            requestId: this.interrupted()!.id,
            palette: this.approvalPalette(),
            lang: this.lang,
          });
        }

        // Built anew for each request, so a finger already down on the last one's button answers nothing.
        ForEach([this.pauseKey()], (_key: string) => {
          Column() {
            this.AnswerButtons();
          }
          .width('100%')
          .enabled(!this.answersWait)
          .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1);
        }, (key: string): string => key);
      }
      .width('100%')
      .padding(14)
      .backgroundColor(this.approvalPalette().card)
      .borderRadius(20)
      .border({ width: 1, color: this.approvalPalette().attRing })
      .shadow({ radius: 12, color: this.isDark ? '#33000000' : '#0D000000', offsetY: 3 });
    }
  }

  @Builder
  private AnswerButtons() {
        Row({ space: 8 }) {
          if (this.currentAsk() !== undefined && this.canDirectApprove(this.currentAsk()!)) {
            Row({ space: 5 }) {
              if (this.isSpinning('approve')) {
                TurnDots({
                  phase: 'chase',
                  color: this.approvalPalette().primaryInk,
                  dotGridSize: 13,
                  reduceMotion: this.store.reduceMotion,
                });
              } else {
                YuyuIcon({ icon: 'check', iconSize: 14, tint: this.approvalPalette().primaryInk });
              }
              Text(this.approveButtonLabel(this.currentAsk()!))
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().primaryInk)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .height(38)
            .justifyContent(FlexAlign.Center)
            .backgroundColor(this.approvalPalette().primaryBg)
            .borderRadius(10)
            .opacity(this.store.isHostConnected(this.current()!.targetHostId) && !this.isBusy() && !this.isApproveCooling() ? 1 : 0.45)
            .enabled(this.store.isHostConnected(this.current()!.targetHostId) && !this.isBusy() && !this.isApproveCooling())
            .onClick((): void => {
              const ask = this.currentAsk();
              if (ask !== undefined && !this.isBusy() && !this.isApproveCooling() && this.store.isHostConnected(this.current()!.targetHostId)) {
                void this.answer(ask, true);
              }
            });
          } else if (this.interrupted() === undefined && this.current()!.fullSessionId !== undefined) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'external', iconSize: 14, tint: this.approvalPalette().primaryInk });
              Text(botStrings(this.lang).reviewAndApprove)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().primaryInk);
            }
            .layoutWeight(1)
            .height(38)
            .justifyContent(FlexAlign.Center)
            .backgroundColor(this.approvalPalette().primaryBg)
            .borderRadius(10)
            .onClick((): void => {
              const fid = this.current()?.fullSessionId;
              if (fid !== undefined) this.onOpenSession(fid);
            });
          }

          if (this.currentAsk() !== undefined && this.canDirectDecline(this.currentAsk()!)) {
            Row({ space: 4 }) {
              if (this.isSpinning('deny')) {
                TurnDots({
                  phase: 'chase',
                  color: this.approvalPalette().ink,
                  dotGridSize: 13,
                  reduceMotion: this.store.reduceMotion,
                });
              } else {
                YuyuIcon({ icon: 'close', iconSize: 14, tint: this.approvalPalette().ink });
              }
              Text(botStrings(this.lang).deny)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink);
            }
            .height(38)
            .padding({ left: 12, right: 12 })
            .justifyContent(FlexAlign.Center)
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(10)
            .opacity(this.store.isHostConnected(this.current()!.targetHostId) && !this.isBusy() ? 1 : 0.45)
            .onClick((): void => {
              const ask = this.currentAsk();
              if (ask !== undefined && !this.isBusy() && this.store.isHostConnected(this.current()!.targetHostId)) {
                void this.answer(ask, false);
              }
            });
          }

          if (this.current()!.fullSessionId !== undefined) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'external', iconSize: 15, tint: this.approvalPalette().ink2 });
            }
            .width(38)
            .height(38)
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(10)
            .onClick((): void => {
              const fid = this.current()?.fullSessionId;
              if (fid !== undefined) this.onOpenSession(fid);
            });
          }
        }
        .width('100%');
  }
}

@Component
export struct BotWorkApprovalDock {
  @ObjectLink @Watch('onItemsChanged') store: AppStore;
  @Prop @Watch('onItemsChanged') items: WaitingBotWorkItem[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  private approvalPalette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }
  @State selectedIndex: number = 0;
  @State private pendingTick: number = 0;
  /** The request shown took the place of one handled elsewhere a moment ago; see `AnswerPause`. */
  @State answersWait: boolean = false;
  @State titleOpacity: number = 1;
  @StorageProp(KEYBOARD_UP_KEY) @Watch('onKeyboardChanged') keyboardUp: boolean = false;
  @StorageProp(HOST_FOREGROUND_KEY) @Watch('onForegroundChanged') hostForeground: boolean = true;
  /** How these requests came to stand here; read once, when the dock comes up. */
  arrival: DockEntry = 'asked';
  private shownId: string = '';
  private shownBot: string = '';
  private pause: AnswerPause = new AnswerPause(ownAnswers, (waits: boolean): void => {
    this.answersWait = waits;
    if (waits && !this.pause.isOpening && !this.pause.isRevealing) {
      const ask = this.currentAsk();
      const title = ask === undefined ? '' : pendingBotAskDisplayHeadline(ask, this.lang);
      showSwitchedTitle(this.getUIContext(), title, this.store.reduceMotion,
        (opacity: number): void => { this.titleOpacity = opacity; });
    }
  });
  @State openedKey: string = '';
  private pendingActions: PendingActionTracker = new PendingActionTracker((): void => {
    this.pendingTick++;
  });
  @State private tapCooldownTick: number = 0;
  private cooldownTimer: number = -1;
  private secondTap: SecondTap = new SecondTap();
  private lastAskId: string = '';
  @State private answerRevision: number = 0;
  private closed: boolean = false;
  onOpenSession: (fullSessionId: string) => void = () => {};
  onReplyInstead: () => void = () => {};

  aboutToAppear(): void {
    this.pause.setActive(this.hostForeground);
    this.pause.comeUp(this.arrival, this.keyboardUp);
    this.onItemsChanged();
  }

  aboutToDisappear(): void {
    this.closed = true;
    this.clearCooldownTimer();
    this.pause.dispose();
    this.pendingActions.dispose();
  }

  private clearCooldownTimer(): void {
    if (this.cooldownTimer !== -1) {
      clearTimeout(this.cooldownTimer);
      this.cooldownTimer = -1;
    }
  }

  private scheduleCooldownRefresh(id: string): void {
    this.clearCooldownTimer();
    const left = this.secondTap.remainingMs(id, Date.now());
    if (left > 0) {
      this.cooldownTimer = setTimeout((): void => {
        this.cooldownTimer = -1;
        this.tapCooldownTick++;
      }, left + 16);
    }
    this.tapCooldownTick++;
  }

  private isApproveCooling(): boolean {
    const _tick = this.tapCooldownTick;
    void _tick;
    const ask = this.currentAsk();
    if (ask !== undefined && this.allowStep(ask) === 'open') return false;
    const id = this.askIdentityOf(this.current(), ask);
    return id.length > 0 && this.secondTap.isCooling(id, Date.now());
  }

  onKeyboardChanged(): void {
    if (!this.keyboardUp) this.pause.keyboardGone();
  }

  onForegroundChanged(): void {
    this.pause.setActive(this.hostForeground);
  }

  /** Stays on the item shown while the list around it changes. */
  onItemsChanged(): void {
    const first = this.items[0];
    const bot = first === undefined ? '' : `${first.homeHostId}/${first.botId}`;
    // The chat of another Bot was opened in place of this one.
    if (this.shownBot.length > 0 && bot.length > 0 && bot !== this.shownBot) this.pause.leave();
    this.shownBot = bot;
    this.selectedIndex = pagerIndex(
      this.items.map((it: WaitingBotWorkItem): string => it.id), this.shownId, this.selectedIndex);
    this.shownId = this.current()?.id ?? '';
    const asked = askedOfBotWork(this.current(), this.currentAsk());
    this.pause.show(asked);
    const id = asked === undefined || asked.loading === true ? '' : asked.key;
    if (id !== this.lastAskId) {
      this.openedKey = '';
      this.answerRevision++;
      this.lastAskId = id;
      if (id.length > 0) { this.secondTap.appear(id, Date.now()); this.scheduleCooldownRefresh(id); }
    }
  }

  private askIdentityOf(item: WaitingBotWorkItem | undefined, ask: PendingBotAsk | undefined): string {
    if (item === undefined || ask === undefined) return '';
    return askedOfBotWork(item, ask)?.key ?? '';
  }

  private checkFor(item: WaitingBotWorkItem, ask: PendingBotAsk, approve: boolean): AnswerCheck {
    const expectedId = this.askIdentityOf(item, ask);
    const expectedRequestId = ask.requestId;
    const revision = this.answerRevision;
    return (sentTo: string): void => {
      const shownItem = this.current();
      const shownAsk = this.currentAsk();
      if (!this.closed && this.answerRevision === revision && shownItem !== undefined && shownAsk !== undefined &&
        this.store.isHostConnected(shownItem.targetHostId) &&
        this.hostForeground && !this.answersWait && this.askIdentityOf(shownItem, shownAsk) === expectedId &&
        expectedRequestId.length > 0 && sentTo === expectedRequestId) {
        if (approve && this.secondTap.drops(expectedId, Date.now())) throw new AnswerNotShown('');
        return;
      }
      const text = overviewStrings(this.lang).detailItemChanged;
      showAppToast(text, '', undefined, 'alert-circle', 2.8);
      throw new AnswerNotShown(text);
    };
  }

  private isBusy(): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isGroupPending('bot_dock');
  }

  private isSpinning(action: string): boolean {
    const _t = this.pendingTick;
    void _t;
    return this.pendingActions.isShowingSpinner(`dock:${action}`);
  }

  private current(): WaitingBotWorkItem | undefined {
    if (this.items.length === 0) return undefined;
    const idx = this.selectedIndex >= 0 && this.selectedIndex < this.items.length ? this.selectedIndex : 0;
    return this.items[idx];
  }

  private interrupted(): BotRequest | undefined {
    return interruptedWaitingWork(this.current());
  }

  private currentAsk(): PendingBotAsk | undefined {
    const item = this.current();
    if (item === undefined || item.fullSessionId === undefined || this.interrupted() !== undefined) return undefined;
    return this.store.botPendingAsks[item.fullSessionId];
  }

  private headerLine(item: WaitingBotWorkItem): string {
    const parts = [interruptedWaitingWork(item) !== undefined
      ? personalAgentCopy(this.lang).statusInterrupted : botStrings(this.lang).needsApproval];
    if (item.hostName.length > 0) parts.push(item.hostName);
    if (item.projectName.length > 0) parts.push(item.projectName);
    return parts.join(' · ');
  }

  private step(delta: number): void {
    // While requests come up by themselves, a tap on the arrows was meant for the message too.
    if (this.items.length <= 1 || this.pause.comesUp) return;
    this.selectedIndex = (this.selectedIndex + delta + this.items.length) % this.items.length;
    const id = this.askIdentityOf(this.current(), this.currentAsk());
    this.openedKey = '';
    this.answerRevision++;
    this.lastAskId = id;
    if (id.length > 0) { this.secondTap.choose(id); this.clearCooldownTimer(); }
    this.shownId = this.current()?.id ?? '';
    this.pause.choose();
    this.onItemsChanged();
  }

  private isOpen(permission: PermissionRequest): boolean {
    return this.openedKey === permissionOpenKey(permission);
  }

  private setOpen(open: boolean): void {
    const permission = this.currentAsk()?.permission;
    const wasOpen = permission !== undefined && this.isOpen(permission);
    this.openedKey = open && permission !== undefined ? permissionOpenKey(permission) : '';
    if (open) {
      const id = this.askIdentityOf(this.current(), this.currentAsk());
      if (id.length > 0) { this.secondTap.appear(id, Date.now()); this.scheduleCooldownRefresh(id); }
    }
    if (open && !wasOpen) this.pause.reveal();
  }

  private allowStep(ask: PendingBotAsk): AllowStep {
    if (ask.permission === undefined) return 'now';
    return dockAllowStep(ask.permission, 'box', this.isOpen(ask.permission), targetInSight(permissionOpenKey(ask.permission)));
  }

  /** Without the whole request there is nothing to allow here, and the button opens the session instead. */
  private canDirectApprove(ask: PendingBotAsk): boolean {
    if (ask.permission === undefined || ask.approveOptionId === undefined) return false;
    const step = this.allowStep(ask);
    return step !== 'elsewhere' && step !== 'never';
  }

  private canDirectDecline(ask: PendingBotAsk): boolean {
    return ask.kind === 'bot_change' || ask.kind === 'bot_target_access' || ask.declineOptionId !== undefined;
  }

  private approveButtonLabel(ask: PendingBotAsk): string {
    if (ask.kind === 'bot_target_access' && ask.botTargetAccess?.registerProjectOnly === true) {
      return botV2Strings(this.lang).addAsProjectAndAllow;
    }
    return ask.approve !== undefined ? permissionOptionLabel(ask.approve, this.lang) : botStrings(this.lang).approve;
  }

  private async answer(ask: PendingBotAsk, approve: boolean, overrideOptionId?: string): Promise<void> {
    const item = this.current();
    if (this.closed || item === undefined || this.answersWait || !this.hostForeground || this.isBusy() ||
      !this.store.isHostConnected(item.targetHostId) || (approve && !this.canDirectApprove(ask))) return;
    if (approve && this.allowStep(ask) === 'open') {
      this.setOpen(true);
      return;
    }
    const check = this.checkFor(item, ask, approve);
    const key = approve ? (overrideOptionId !== undefined ? 'always_bot' : 'approve') : 'decline';
    await this.pendingActions.run(
      `dock:${key}`,
      async (): Promise<void> => {
        await this.store.runBotAction(
          `bot:approval:${ask.fullSessionId}/${ask.requestId}`,
          botActionFailedLead('bot_answer_request', this.lang),
          this.lang,
          async (): Promise<void> => {
            try {
              await this.store.answerPendingBotAsk(ask, approve, overrideOptionId, check);
            } catch (error) {
              // The visibility check already explains a changed request, and ignores a second tap.
              if (!(error instanceof AnswerNotShown)) throw error as Error;
            }
          },
        );
      },
      {
        groupKey: 'bot_dock',
        onError: (err: Error, timedOut: boolean): void => {
          if (err instanceof AnswerNotShown) return;
          showAppToast(formatBotActionFailure('', timedOut ? 'timeout' : err, this.lang), '', undefined, 'alert-circle', 2.8);
        },
      },
    );
  }

  /** Differs whenever the buttons answer something else. */
  private pauseKey(): string {
    return `${this.current()?.id ?? ''}:${this.answerRevision}`;
  }

  build() {
    if (this.current() !== undefined) {
      Column({ space: 10 }) {
        Row({ space: 7 }) {
          Text(this.headerLine(this.current()!))
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().att)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
          if (isExternalBotSource(this.current()!.sourceKind)) {
            BotSourceBadge({
              kind: this.current()!.sourceKind,
              label: this.current()!.sourceLabel ?? '',
              compact: true,
              palette: this.approvalPalette(),
              lang: this.lang,
              isDark: this.isDark,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          if (this.items.length > 1) {
            Row({ space: 4 }) {
              Stack() {
                YuyuIcon({ icon: 'chevron-left', iconSize: 12, tint: this.approvalPalette().ink2 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(28)
              .height(28)
              .borderRadius(14)
              .backgroundColor(this.approvalPalette().subtle)
              .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(yuyuUiCopy(this.lang).previousItem)
              .onClick((): void => this.step(-1));
              Text(`${(this.selectedIndex % this.items.length) + 1}/${this.items.length}`)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.approvalPalette().ink3);
              Stack() {
                YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.approvalPalette().ink2 })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(28)
              .height(28)
              .borderRadius(14)
              .backgroundColor(this.approvalPalette().subtle)
              .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(requestStrings(this.lang).next)
              .onClick((): void => this.step(1));
            }
          }
        }
        .width('100%')
        .padding({ left: 4, right: 4 });

        Column({ space: 4 }) {
          if (this.currentAsk() !== undefined) {
            if (this.currentAsk()!.permission !== undefined) {
              Scroll() {
                PermissionTargetBox({
                  request: this.currentAsk()!.permission!,
                  open: this.isOpen(this.currentAsk()!.permission!),
                  palette: this.approvalPalette(),
                  lang: this.lang,
                  textSizeIndex: this.store.textSizeIndex,
                  onOpenChange: (open: boolean): void => this.setOpen(open),
                });
              }
              .opacity(this.titleOpacity)
              .width('100%')
              .constraintSize({ maxHeight: 260 })
              .align(Alignment.Top)
              .scrollBar(BarState.Auto);
            } else if (this.currentAsk()!.botTargetAccess?.unregisterProjectOnly === true) {
              Text(botRemovalTitle(this.lang))
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink);
              Scroll() {
                Text(botRemovalDetails(this.currentAsk()!.botTargetAccess!, this.lang))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.approvalPalette().ink2)
                  .width('100%');
              }
              .width('100%')
              .constraintSize({ maxHeight: 260 });
            } else if (pendingBotAskDisplayHeadline(this.currentAsk()!, this.lang).length > 0) {
              Text(pendingBotAskDisplayHeadline(this.currentAsk()!, this.lang))
                .opacity(this.titleOpacity)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            if (this.current()!.title.length > 0) {
              Text(this.current()!.title)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.approvalPalette().ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
          } else {
            Text(this.current()!.title)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().ink)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.interrupted() !== undefined) {
              Text(personalAgentCopy(this.lang).interruptedNote)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.approvalPalette().ink3);
            }
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .backgroundColor(this.approvalPalette().codeBlock)
        .borderRadius(13)
        .border({ width: 0.5, color: this.approvalPalette().line });

        // Built anew for each request, so a finger already down on the last one's button answers nothing.
        ForEach([this.pauseKey()], (_key: string) => {
          Column({ space: 10 }) {
            this.AnswerButtons();
          }
          .width('100%')
          .enabled(!this.answersWait)
          .opacity(this.answersWait ? ANSWER_WAIT_OPACITY : 1)
          .onAreaChange((): void => this.pause.buttonsMoved());
        }, (key: string): string => key);

        Divider().color(this.approvalPalette().lineSubtle).strokeWidth(0.5);

        Row({ space: 8 }) {
          Text(botStrings(this.lang).approvalsStayInKettu)
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontColor(this.approvalPalette().ink3)
            .maxLines(1)
            .layoutWeight(1);
          Text(botStrings(this.lang).messageBot)
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.approvalPalette().primaryInk)
            .onClick((): void => this.onReplyInstead());
        }
        .width('100%')
        .padding({ left: 4, right: 4 });
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 14, bottom: 12 })
      .borderRadius(28)
      .backgroundBlurStyle(BlurStyle.COMPONENT_ULTRA_THICK, {
        policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
        colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
        inactiveColor: this.approvalPalette().tray,
      })
      .border({ width: 1, color: this.approvalPalette().attRing })
      .shadow({ radius: 14, color: this.isDark ? '#44000000' : '#14000000', offsetY: 4 });
    }
  }

  @Builder
  private AnswerButtons() {
        if (this.interrupted() !== undefined) {
          InterruptedWorkButtons({
            store: this.store,
            hostId: this.current()!.homeHostId,
            requestId: this.interrupted()!.id,
            palette: this.approvalPalette(),
            lang: this.lang,
          });
        } else if (this.currentAsk() !== undefined && this.canDirectApprove(this.currentAsk()!)) {
          Row({ space: 6 }) {
            if (this.isSpinning('approve')) {
              TurnDots({
                phase: 'chase',
                color: this.approvalPalette().primaryInk,
                dotGridSize: 14,
                reduceMotion: this.store.reduceMotion,
              });
            } else {
              YuyuIcon({ icon: 'check', iconSize: 16, tint: this.approvalPalette().primaryInk });
            }
            Text(this.approveButtonLabel(this.currentAsk()!))
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().primaryInk)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .width('100%')
          .height(48)
          .justifyContent(FlexAlign.Center)
          .backgroundColor(this.approvalPalette().primaryBg)
          .borderRadius(14)
          .opacity(this.store.isHostConnected(this.current()!.targetHostId) && !this.isBusy() && !this.isApproveCooling() ? 1 : 0.45)
          .enabled(this.store.isHostConnected(this.current()!.targetHostId) && !this.isBusy() && !this.isApproveCooling())
          .onClick((): void => {
            const ask = this.currentAsk();
            if (ask !== undefined && !this.isBusy() && !this.isApproveCooling() && this.store.isHostConnected(this.current()!.targetHostId)) {
              void this.answer(ask, true);
            }
          });

          if (this.currentAsk()!.botMcpOptionId !== undefined &&
            (this.currentAsk()!.permission === undefined || !isDestructivePermission(this.currentAsk()!.permission!))) {
            Row({ space: 6 }) {
              if (this.isSpinning('always_bot')) {
                TurnDots({
                  phase: 'chase',
                  color: this.approvalPalette().control,
                  dotGridSize: 13,
                  reduceMotion: this.store.reduceMotion,
                });
              } else {
                YuyuIcon({ icon: 'mcp', iconSize: 15, tint: this.approvalPalette().control });
              }
              Text(botV2Strings(this.lang).alwaysAllowForBot)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().control)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .width('100%')
            .height(42)
            .justifyContent(FlexAlign.Center)
            .backgroundColor(this.approvalPalette().controlTint)
            .borderRadius(12)
            .border({ width: 0.5, color: this.approvalPalette().control })
            .opacity(this.store.isHostConnected(this.current()!.targetHostId) && !this.isBusy() && !this.isApproveCooling() ? 1 : 0.45)
            .enabled(this.store.isHostConnected(this.current()!.targetHostId) && !this.isBusy() && !this.isApproveCooling())
            .onClick((): void => {
              const ask = this.currentAsk();
              if (ask !== undefined && ask.botMcpOptionId !== undefined && !this.isBusy() && !this.isApproveCooling() &&
                this.store.isHostConnected(this.current()!.targetHostId)) {
                void this.answer(ask, true, ask.botMcpOptionId);
              }
            });
          }
        } else if (this.current()!.fullSessionId !== undefined) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'external', iconSize: 16, tint: this.approvalPalette().primaryInk });
            Text(botStrings(this.lang).reviewAndApprove)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.approvalPalette().primaryInk);
          }
          .width('100%')
          .height(48)
          .justifyContent(FlexAlign.Center)
          .backgroundColor(this.approvalPalette().primaryBg)
          .borderRadius(14)
          .onClick((): void => {
            const fid = this.current()?.fullSessionId;
            if (fid !== undefined) this.onOpenSession(fid);
          });
        }

        Row({ space: 8 }) {
          if (this.currentAsk() !== undefined && this.canDirectDecline(this.currentAsk()!)) {
            Row({ space: 5 }) {
              if (this.isSpinning('decline')) {
                TurnDots({
                  phase: 'chase',
                  color: this.approvalPalette().ink,
                  dotGridSize: 13,
                  reduceMotion: this.store.reduceMotion,
                });
              } else {
                YuyuIcon({ icon: 'close', iconSize: 14, tint: this.approvalPalette().ink });
              }
              Text(botStrings(this.lang).decline)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink);
            }
            .layoutWeight(1)
            .height(40)
            .justifyContent(FlexAlign.Center)
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(12)
            .opacity(this.store.isHostConnected(this.current()!.targetHostId) && !this.isBusy() ? 1 : 0.45)
            .onClick((): void => {
              const ask = this.currentAsk();
              if (ask !== undefined && !this.isBusy() && this.store.isHostConnected(this.current()!.targetHostId)) {
                void this.answer(ask, false);
              }
            });
          }

          if (this.current()!.fullSessionId !== undefined) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'external', iconSize: 14, tint: this.approvalPalette().ink2 });
              Text(botStrings(this.lang).openSession)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.approvalPalette().ink2);
            }
            .layoutWeight(1)
            .height(40)
            .justifyContent(FlexAlign.Center)
            .backgroundColor(this.approvalPalette().subtle)
            .borderRadius(12)
            .onClick((): void => {
              const fid = this.current()?.fullSessionId;
              if (fid !== undefined) this.onOpenSession(fid);
            });
          }
        }
        .width('100%');
  }
}

@Component
export struct BotLiveWorkStrip {
  @Prop request: BotRequest;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop activeCount: number = 0;
  onTap: () => void = () => {};

  private label(): string {
    if (this.request.projectName.length > 0 && this.request.title.length > 0) {
      return `${this.request.projectName} · ${this.request.title}`;
    }
    return this.request.title.length > 0 ? this.request.title : this.request.projectName;
  }

  build() {
    Row({ space: 7 }) {
      TurnDots({
        phase: 'chase',
        color: this.palette.attDot,
        dotGridSize: 11,
        reduceMotion: this.reduceMotion,
      });
      Text(this.label())
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.att)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      if (this.activeCount > 1) {
        Text(`+${this.activeCount - 1}`)
          .fontSize(scaledFont(11, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.att)
          .padding({ left: 5, right: 5, top: 1, bottom: 1 })
          .backgroundColor(this.palette.card)
          .borderRadius(999);
      }
      Row({ space: 2 }) {
        Text(botStrings(this.lang).view)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.att);
        YuyuIcon({ icon: 'chevron-right', iconSize: 10.5, tint: this.palette.att });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 7.5, bottom: 7.5 })
    .backgroundColor(this.palette.attTint)
    .borderRadius(13)
    .border({ width: 0.5, color: this.palette.attRing })
    .onClick((): void => this.onTap());
  }
}
