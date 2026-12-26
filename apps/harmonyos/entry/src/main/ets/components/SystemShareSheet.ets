// The sheet for what other apps share with this one (#408). A Bot gets it through the store's queue,
// or it waits in a draft. Without a computer that offers a personal assistant, sessions' drafts are
// all there is.

import {
  BOT_SHARE_QUEUE_MAX,
  composeSharedPrompt,
  orderShareCandidateBots,
  pickDefaultShareBot,
  recentShareSessions,
} from '@yuyu/kit';
import type {
  BotView,
  HostSummary,
  IncomingShareItem,
  IncomingSharePayload,
  PendingSystemShare,
  SessionSummary,
  SharedDraftState,
  SharedItemKind,
  ShareEnding,
} from '@yuyu/kit';
import { TOP_INSET_KEY, BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { personalAgentCopy, YuyuPersonalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { BotAvatarView } from './BotAvatarView';
import { Scrim } from './Scrim';
import { TurnDots } from './TurnDots';
import { YuyuIcon } from './YuyuIcon';

@Component
export struct SystemShareSheet {
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop loading: boolean = false;
  @Prop @Watch('onPayloadChanged') payload: IncomingSharePayload | null = null;
  @Prop loadError: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  @State selectedBotKey: string = '';
  @State selectedSessionId: string = '';
  @State noteText: string = '';
  @State submitting: boolean = false;
  @State submitError: string = '';
  @State outerHeight: number = 0;
  @State chromeHeight: number = 0;

  private shownPayloadId: string = '';

  saved: (id: string) => PendingSystemShare | undefined = () => undefined;
  save: (item: PendingSystemShare) => boolean = () => false;
  onClose: (ending: ShareEnding, id: string) => void = () => {};
  /** While true the files are in use: the sheet must stay, and a newer share has to wait. */
  onBusyChange: (busy: boolean) => void = () => {};
  onPairComputer: () => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};

  aboutToAppear(): void {
    this.selectDefaultTarget();
    this.onPayloadChanged();
  }

  /** A newer share replaced the one shown; the note and the error were about the old one. */
  onPayloadChanged(): void {
    const id = this.payload?.id ?? '';
    if (id === this.shownPayloadId) return;
    this.shownPayloadId = id;
    this.noteText = this.saved(id)?.note ?? '';
    this.submitError = '';
  }

  private rememberShare(): void {
    const item = this.saved(this.shownPayloadId);
    if (!item) return;
    if (!this.save({ owner: item.owner, payload: item.payload, note: this.noteText,
      hostId: item.hostId, projectPath: item.projectPath, newSession: item.newSession })) {
      this.submitError = this.copy().shareNotStored;
    }
  }

  private copy(): YuyuPersonalAgentCopy {
    return personalAgentCopy(this.lang);
  }

  private candidateBots(): BotView[] {
    return orderShareCandidateBots(
      this.store.bots,
      this.store.personalBotIdMap(),
      this.store.personalAgentSupportedHostSet(),
      this.store.onlineHostSet(),
    );
  }

  private hasPersonalAgentMode(): boolean {
    return this.store.anyHostSupportsPersonalAgent() && this.candidateBots().length > 0;
  }

  private recentSessions(): SessionSummary[] {
    return recentShareSessions(this.store.sessions, this.selectedSessionId);
  }

  private botKey(bot: BotView): string {
    return `${bot.hostId}/${bot.id}`;
  }

  private selectDefaultTarget(): void {
    const picked = pickDefaultShareBot(
      this.store.bots,
      this.store.personalBotIdMap(),
      this.store.personalAgentSupportedHostSet(),
      this.store.onlineHostSet(),
    );
    if (picked !== null) {
      this.selectedBotKey = this.botKey(picked);
    } else {
      const sessions = this.recentSessions();
      if (sessions.length > 0) {
        this.selectedSessionId = sessions[0].id;
      }
    }
  }

  private selectedBot(): BotView | undefined {
    const bots = this.candidateBots();
    if (bots.length === 0) return undefined;
    const match = bots.find((b: BotView): boolean => this.botKey(b) === this.selectedBotKey);
    return match ?? bots[0];
  }

  private selectedSession(): SessionSummary | undefined {
    const list = this.recentSessions();
    if (list.length === 0) return undefined;
    const match = list.find((s: SessionSummary): boolean => s.id === this.selectedSessionId);
    return match ?? list[0];
  }

  private selectedBotIsOnline(): boolean {
    const bot = this.selectedBot();
    return bot !== undefined && this.store.isHostConnected(bot.hostId);
  }

  private selectedBotHost(): HostSummary | undefined {
    return this.store.hostById(this.selectedBot()?.hostId ?? '');
  }

  private isConnecting(): boolean {
    const signal = this.store.hostSignal(this.selectedBotHost());
    return signal === 'connecting' || signal === 'reconnecting';
  }

  private waitingText(): string {
    const c = this.copy();
    return this.isConnecting()
      ? c.shareConnectingBanner.replace('{host}', this.selectedBotHost()?.name ?? '')
      : c.shareOfflineBanner;
  }

  private draftState(): SharedDraftState {
    const files = this.payload === null ? 0 : this.fileUrisOf(this.payload).length;
    if (this.hasPersonalAgentMode()) {
      const bot = this.selectedBot();
      return bot === undefined ? 'ready' : this.store.sharedDraftStateFor(bot.hostId, bot.id, '', files);
    }
    const session = this.selectedSession();
    return session === undefined ? 'ready' : this.store.sharedDraftStateFor(session.hostId, '', session.id, files);
  }

  /** Why the files cannot go into the draft now; empty when they can. */
  private draftNotice(): string {
    const c = this.copy();
    switch (this.draftState()) {
      case 'connecting':
      case 'offline': return c.shareDraftNeedsComputer;
      case 'unsupported': return c.shareUploadUnsupported;
      case 'full': return c.shareDraftFull;
      default: return '';
    }
  }

  private selectedBotIsPersonal(): boolean {
    const bot = this.selectedBot();
    return bot !== undefined && this.store.isPersonalBot(bot);
  }

  private canSubmitNow(): boolean {
    if (this.loading || this.submitting || this.payload === null || this.payload.items.length === 0) {
      return false;
    }
    const bot = this.selectedBot();
    if (bot === undefined) return false;
    if (bot.paused) return false;
    return true;
  }

  private canSaveDraft(): boolean {
    if (this.loading || this.submitting || this.payload === null || this.payload.items.length === 0) {
      return false;
    }
    const target = this.hasPersonalAgentMode() ? this.selectedBot() : this.selectedSession();
    return target !== undefined && this.draftState() === 'ready';
  }

  private scrollMaxHeight(): number {
    if (this.outerHeight <= 0 || this.chromeHeight <= 0) {
      return 380;
    }
    const avail = this.outerHeight - this.topInset - this.bottomInset - this.chromeHeight - 40;
    return Math.max(140, Math.min(440, avail));
  }

  private previewHeaderLabel(p: IncomingSharePayload): string {
    const c = this.copy();
    const parts: string[] = [];
    if (p.textCount > 0) {
      parts.push(p.items.some((i: IncomingShareItem): boolean => i.kind === 'link') ? c.shareLinkLabel : c.shareTextLabel);
    }
    if (p.imageCount > 0) {
      parts.push(c.shareImagesCount.replace('{n}', String(p.imageCount)));
    }
    if (p.fileCount > 0) {
      parts.push(c.shareFilesCount.replace('{n}', String(p.fileCount)));
    }
    return parts.length > 0 ? parts.join(' · ') : c.shareCountItems.replace('{n}', String(p.items.length));
  }

  private firstImageUri(p: IncomingSharePayload): string {
    for (let i = 0; i < p.fileItems.length; i++) {
      if (p.fileItems[i].kind === 'image' && (p.fileItems[i].uri ?? '').length > 0) {
        return p.fileItems[i].uri!;
      }
    }
    return '';
  }

  private fileUrisOf(p: IncomingSharePayload): string[] {
    const out: string[] = [];
    for (let i = 0; i < p.fileItems.length; i++) {
      if ((p.fileItems[i].uri ?? '').length > 0) out.push(p.fileItems[i].uri!);
    }
    return out;
  }

  private fileNamesOf(p: IncomingSharePayload): string[] {
    const out: string[] = [];
    for (let i = 0; i < p.fileItems.length; i++) {
      if ((p.fileItems[i].uri ?? '').length > 0) out.push(p.fileItems[i].title);
    }
    return out;
  }

  private fileKindsOf(p: IncomingSharePayload): SharedItemKind[] {
    const out: SharedItemKind[] = [];
    for (let i = 0; i < p.fileItems.length; i++) {
      if ((p.fileItems[i].uri ?? '').length > 0) out.push(p.fileItems[i].kind);
    }
    return out;
  }

  private setSubmitting(busy: boolean): void {
    this.submitting = busy;
    this.onBusyChange(busy);
  }

  private async submitHandToIt(): Promise<void> {
    const bot = this.selectedBot();
    const p = this.payload;
    if (bot === undefined || p === null || !this.canSubmitNow()) return;
    const c = this.copy();
    this.setSubmitting(true);
    this.submitError = '';
    try {
      const accepted = await this.store.handOverToBot(
        bot,
        composeSharedPrompt(p, this.noteText),
        p.items[0]?.title ?? bot.name,
        this.fileUrisOf(p),
        this.fileNamesOf(p),
        this.fileKindsOf(p),
      );
      if (!accepted) {
        this.submitError = c.shareQueueFull.replace('{n}', String(BOT_SHARE_QUEUE_MAX));
        return;
      }
      if (!this.store.isHostConnected(bot.hostId)) {
        this.store.showToast((this.isConnecting() ? c.shareQueuedConnectingToast : c.shareQueuedOfflineToast)
          .replace('{host}', this.selectedBotHost()?.name ?? '')
          .replace('{name}', bot.name), '', undefined, 'clock');
      }
      this.onClose('handed_over', p.id);
      this.onOpenBot(bot.hostId, bot.id);
    } catch {
      this.submitError = c.shareNotStored;
    } finally {
      this.setSubmitting(false);
    }
  }

  private async submitSaveDraft(): Promise<void> {
    const p = this.payload;
    if (p === null || !this.canSaveDraft()) return;
    const bot = this.hasPersonalAgentMode() ? this.selectedBot() : undefined;
    const session = bot === undefined ? this.selectedSession() : undefined;
    const targetName = bot?.name ?? session?.title ?? '';
    const targetHostId = bot?.hostId ?? session?.hostId ?? '';

    this.setSubmitting(true);
    this.submitError = '';
    try {
      await this.store.saveSharedToDraft(
        targetHostId,
        bot?.id ?? '',
        session?.id ?? '',
        composeSharedPrompt(p, this.noteText),
        this.fileUrisOf(p),
        this.fileNamesOf(p),
        this.fileKindsOf(p),
      );
      this.store.showToast(this.copy().shareSavedDraftToast.replace('{name}', targetName));
      this.onClose('drafted', p.id);
      if (bot !== undefined) this.onOpenBot(bot.hostId, bot.id);
      else if (session !== undefined) this.onOpenSession(session.id);
    } catch (error) {
      this.submitError = this.store.shareErrorText(error as Error, targetName, targetHostId);
    } finally {
      this.setSubmitting(false);
    }
  }

  @Builder
  private BotTargetChip(bot: BotView) {
    Row({ space: 6 }) {
      BotAvatarView({
        avatar: bot.avatar,
        avatarSize: 20,
        fallbackName: bot.name,
        botHostId: bot.hostId,
        botId: bot.id,
        botUpdatedAt: bot.updatedAt,
        customImageUrl: this.store.botAvatars[`${bot.hostId}/${bot.id}`] ?? '',
        palette: this.palette,
        isDark: this.isDark,
        quiet: true,
        reduceMotion: this.store.reduceMotion,
      });
      Text(bot.name)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontWeight(this.selectedBot() !== undefined && this.botKey(this.selectedBot()!) === this.botKey(bot)
          ? FontWeight.Medium : FontWeight.Normal)
        .fontColor(this.selectedBot() !== undefined && this.botKey(this.selectedBot()!) === this.botKey(bot)
          ? this.palette.control : this.palette.ink)
        .maxLines(1);
    }
    .padding({ left: 8, right: 12, top: 7, bottom: 7 })
    .borderRadius(999)
    .backgroundColor(this.selectedBot() !== undefined && this.botKey(this.selectedBot()!) === this.botKey(bot)
      ? this.palette.controlTint : this.palette.subtle)
    .border({
      width: this.selectedBot() !== undefined && this.botKey(this.selectedBot()!) === this.botKey(bot) ? 1.2 : 0.5,
      color: this.selectedBot() !== undefined && this.botKey(this.selectedBot()!) === this.botKey(bot)
        ? this.palette.control : this.palette.line,
    })
    .opacity(bot.paused ? 0.6 : 1)
    .accessibilityText(this.store.isPersonalBot(bot) ? `${bot.name}, ${this.copy().assistantBadge}` : bot.name)
    .onClick((): void => {
      this.selectedBotKey = this.botKey(bot);
      this.submitError = '';
    });
  }

  @Builder
  private PreviewCard() {
    Row({ space: 12 }) {
      Column({ space: 4 }) {
        Text(this.previewHeaderLabel(this.payload!))
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });

        if (this.payload!.combinedText.length > 0) {
          Text(this.payload!.combinedText)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        } else if (this.payload!.fileItems.length > 0) {
          Text(this.payload!.fileItems.map((f: IncomingShareItem): string => f.title).slice(0, 3).join('\n'))
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      if (this.firstImageUri(this.payload!).length > 0) {
        Image(this.firstImageUri(this.payload!))
          .width(52)
          .height(52)
          .borderRadius(10)
          .objectFit(ImageFit.Cover)
          .backgroundColor(this.palette.subtle)
          .border({ width: 0.5, color: this.palette.line });
      } else if (this.payload!.fileItems.length > 0) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'file', iconSize: 22, tint: this.palette.ink2 });
        }
        .width(48)
        .height(48)
        .borderRadius(10)
        .backgroundColor(this.palette.subtle)
        .border({ width: 0.5, color: this.palette.line });
      }
    }
    .width('100%')
    .padding(12)
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({ width: 0.5, color: this.palette.line })
    .alignItems(VerticalAlign.Top);
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Scrim({
        tint: this.palette.scrim,
        onBack: (): void => {
          this.onClose('paused', this.shownPayloadId);
        },
      });

      Column({ space: 0 }) {
        Column({ space: 0 }) {
          Row() {
            Column()
              .width(36)
              .height(4)
              .borderRadius(2)
              .backgroundColor(this.palette.lineStrong);
          }
          .width('100%')
          .justifyContent(FlexAlign.Center)
          .padding({ top: 10, bottom: 8 });

          Row() {
            Text(this.copy().shareCancel)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontColor(this.palette.control)
              .padding({ top: 4, bottom: 4, right: 8 })
              .accessibilityText(this.copy().shareCancel)
              .onClick((): void => {
                this.onClose('paused', this.shownPayloadId);
              });
            Blank();
            Text(this.copy().shareSheetTitle)
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1);
            Blank();
            Text(this.copy().shareCancel)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .opacity(0);
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 10 })
          .alignItems(VerticalAlign.Center);
        }
        .onAreaChange((_oldVal: Area, nextVal: Area): void => {
          const h = Number(nextVal.height);
          // The buttons below take the rest.
          if (Number.isFinite(h) && h > 0) this.chromeHeight = h + 96;
        });

        Scroll() {
          Column({ space: 12 }) {
            if (this.loading) {
              Column({ space: 10 }) {
                Row({ space: 8 }) {
                  TurnDots({
                    phase: 'read',
                    color: this.palette.ink3,
                    dotGridSize: 16,
                    reduceMotion: this.store.reduceMotion,
                  });
                  Text(this.copy().shareLoadingItems)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink2);
                }
                .width('100%')
                .justifyContent(FlexAlign.Center)
                .padding({ top: 18, bottom: 18 });
              }
              .width('100%')
              .padding(14)
              .backgroundColor(this.palette.subtle)
              .borderRadius(14);
            } else if (this.store.hosts.length === 0) {
              Column({ space: 10 }) {
                YuyuIcon({ icon: 'computer', iconSize: 28, tint: this.palette.ink3 });
                Text(this.copy().shareNoComputersTitle)
                  .fontSize(scaledFont(16, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink);
                Text(this.copy().shareNoComputersBody)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .textAlign(TextAlign.Center);
                Button(this.copy().sharePairComputerAction, { type: ButtonType.Normal })
                  .width('100%')
                  .height(44)
                  .borderRadius(12)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk)
                  .backgroundColor(this.palette.primaryBg)
                  .onClick((): void => {
                    this.onClose('cancelled', this.shownPayloadId);
                    this.onPairComputer();
                  });
              }
              .width('100%')
              .padding(18)
              .alignItems(HorizontalAlign.Center);
            } else if (this.payload === null || this.payload.items.length === 0) {
              Column({ space: 8 }) {
                YuyuIcon({ icon: 'alert', iconSize: 24, tint: this.palette.warning });
                Text(this.loadError === 'storage' ? this.copy().shareNotStored : this.loadError.length > 0 ? this.copy().shareReadFailed : this.copy().shareNothingUsable)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .textAlign(TextAlign.Center);
                if (this.payload !== null && this.payload.oversizedNames.length > 0) {
                  ForEach(this.payload.oversizedNames, (name: string) => {
                    Text(this.copy().shareOversizedNotice.replace('{name}', name))
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.warning);
                  }, (n: string): string => n);
                }
              }
              .width('100%')
              .padding(18)
              .alignItems(HorizontalAlign.Center);
            } else {
              if (this.hasPersonalAgentMode()) {
                Column({ space: 7 }) {
                  Text(this.copy().shareTargetLabel)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .width('100%');

                  Scroll() {
                    Row({ space: 8 }) {
                      ForEach(this.candidateBots(), (bot: BotView) => {
                        this.BotTargetChip(bot);
                      }, (b: BotView): string => `${this.botKey(b)}:${this.selectedBotKey}:${b.paused ? 1 : 0}`);
                    }
                  }
                  .scrollable(ScrollDirection.Horizontal)
                  .scrollBar(BarState.Off)
                  .width('100%');

                  Text(this.selectedBotIsPersonal()
                    ? this.copy().shareHintPersonal
                    : this.copy().shareHintSpecialist)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .width('100%');
                }
                .width('100%');
              } else {
                Column({ space: 8 }) {
                  Text(this.copy().shareRecentSessionsLabel)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3)
                    .width('100%');
                  if (this.recentSessions().length === 0) {
                    Text(this.store.personalAgentSupportedHostSet().size > 0
                      ? this.copy().shareNoBotsOnSupportedHostBody
                      : this.copy().shareNoSessionsBody)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3)
                      .width('100%');
                  } else {
                    Column({ space: 0 }) {
                      ForEach(this.recentSessions(), (sess: SessionSummary, idx: number) => {
                        if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                        Row({ space: 10 }) {
                          Column({ space: 2 }) {
                            Text(sess.title)
                              .fontSize(scaledFont(14, this.store.textSizeIndex))
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.ink)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis });
                            Text(sess.hostName)
                              .fontSize(scaledFont(12, this.store.textSizeIndex))
                              .fontColor(this.palette.ink3)
                              .maxLines(1);
                          }
                          .layoutWeight(1)
                          .alignItems(HorizontalAlign.Start);
                          if (this.selectedSession()?.id === sess.id) {
                            YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
                          }
                        }
                        .width('100%')
                        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                        .onClick((): void => { this.selectedSessionId = sess.id; });
                      }, (s: SessionSummary): string => `${s.id}:${this.selectedSessionId}`);
                    }
                    .backgroundColor(this.palette.card)
                    .borderRadius(12)
                    .border({ width: 0.5, color: this.palette.line });
                  }
                }
                .width('100%');
              }

              this.PreviewCard();

              if (this.payload.oversizedNames.length > 0) {
                ForEach(this.payload.oversizedNames, (name: string) => {
                  Text(this.copy().shareOversizedNotice.replace('{name}', name))
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.warning)
                    .width('100%');
                }, (n: string): string => `ov-${n}`);
              }

              if (this.payload.droppedCount > 0) {
                Text(this.copy().shareLimitDroppedNotice.replace('{n}', String(this.payload.droppedCount)))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.warning)
                  .width('100%');
              }

              if (this.payload.droppedNames?.length || this.payload.unreadableNames?.length) {
                Text((this.payload.droppedNames ?? []).concat(this.payload.unreadableNames ?? []).join('、'))
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.warning)
                  .width('100%');
              }
              if (this.payload.unreadableNames?.length) {
                Text(this.copy().shareReadFailed)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.warning)
                  .width('100%');
              }

              TextInput({ text: this.noteText, placeholder: this.copy().shareNotePlaceholder })
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(this.palette.subtle)
                .borderRadius(12)
                .padding({ left: 12, right: 12, top: 11, bottom: 11 })
                .width('100%')
                .enabled(!this.submitting)
                .onChange((val: string): void => { this.noteText = val; this.rememberShare(); });

              // Handing over also works while the computer is not there: the share waits for it.
              if (this.hasPersonalAgentMode() && !this.selectedBotIsOnline()) {
                Row({ space: 7 }) {
                  YuyuIcon({
                    icon: 'clock',
                    iconSize: 15,
                    tint: this.isConnecting() ? this.palette.ink3 : this.palette.warning,
                  });
                  Text(this.waitingText())
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.isConnecting() ? this.palette.ink3 : this.palette.warning)
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);
              }

              if (this.draftNotice().length > 0) {
                Text(this.draftNotice())
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%');
              }

              if (this.hasPersonalAgentMode() && this.selectedBot()?.paused === true) {
                Row({ space: 7 }) {
                  YuyuIcon({ icon: 'pause', iconSize: 15, tint: this.palette.warning });
                  Text(this.copy().sharePausedBanner)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.warning)
                    .layoutWeight(1);
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);
              }

              if (this.submitError.length > 0) {
                Row({ space: 7 }) {
                  YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.dangerStrong });
                  Text(this.submitError)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.danger)
                    .layoutWeight(1);
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                .backgroundColor(this.palette.dangerTint)
                .borderRadius(10);
              }
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 12 });
        }
        .constraintSize({ maxHeight: this.scrollMaxHeight() })
        .scrollBar(BarState.Off);

        if (!this.loading && this.store.hosts.length > 0 && this.payload !== null && this.payload.items.length > 0) {
          Row({ space: 10 }) {
            Button(this.copy().shareSecondaryDraft, { type: ButtonType.Normal })
              .layoutWeight(this.hasPersonalAgentMode() ? 2 : 1)
              .height(46)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.lineStrong })
              .borderRadius(23)
              .enabled(this.canSaveDraft())
              .opacity(this.canSaveDraft() ? 1 : 0.45)
              .accessibilityText(this.copy().shareSecondaryDraft)
              .onClick((): void => { void this.submitSaveDraft(); });

            if (this.hasPersonalAgentMode()) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  if (this.submitting) {
                    TurnDots({
                      phase: 'chase',
                      color: this.palette.control,
                      dotGridSize: 14,
                      reduceMotion: this.store.reduceMotion,
                    });
                  }
                  Text(this.submitting ? this.copy().shareSendingLabel : this.copy().sharePrimaryHandToIt)
                    .fontSize(scaledFont(15, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control);
                }
              }
              .layoutWeight(3)
              .height(46)
              .backgroundColor(this.palette.controlTint)
              .border({ width: 0.8, color: this.palette.control })
              .borderRadius(23)
              .enabled(this.canSubmitNow())
              .opacity(this.canSubmitNow() ? 1 : 0.45)
              .accessibilityText(this.copy().sharePrimaryHandToIt)
              .onClick((): void => { void this.submitHandToIt(); });
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 8, bottom: Math.max(16, this.bottomInset + 12) });
        } else {
          Blank().height(Math.max(12, this.bottomInset + 8));
        }
      }
      .width('100%')
      .constraintSize({ maxWidth: 520 })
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
