
import {
  botTotalWaitingCount,
  homeBotOrderId,
  isBotIdleEligible,
  isBotPrivate,
  orderBotsWithPersonalFirst,
  orderHomeBots,
} from '@yuyu/kit';
import type { BotChannelView, BotView, HostSummary, Routine } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { botPauseActionKey } from '../state/BotActionFeedback';
import type { ThemePalette } from '../theme/Palette';
import { botV2Strings } from '../theme/BotV2Strings';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { BotAvatarView } from './BotAvatarView';
import { HostIcon } from './HostIcon';
import { IdleBotsCleanupSheet } from './IdleBotsCleanupSheet';
import { YuyuIcon } from './YuyuIcon';
import { AskDot, RunningCornerBadge } from './ProjectIconMark';

@Component
export struct HomeBotsSection {
  @ObjectLink store: AppStore;
  @Prop editing: boolean = false;
  @Prop several: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State idleSheetOpen: boolean = false;
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenBotAction: (hostId: string, botId: string, action: 'new_chat' | 'tasks' | 'settings') => void = () => {};
  onCreateBot: (hostId: string) => void = () => {};
  onEditOrder: () => void = () => {};
  onSeeAllBots: () => void = () => {};

  private scopedHosts(): HostSummary[] {
    const scope = this.store.selectedHostId;
    if (scope === null) return this.store.hosts;
    return this.store.hosts.filter((h: HostSummary): boolean => h.id === scope);
  }

  private onlineHosts(): HostSummary[] {
    return this.scopedHosts().filter((h: HostSummary): boolean => this.store.isHostConnected(h.id));
  }

  private scopedBots(): BotView[] {
    const scope = this.store.selectedHostId;
    const filtered = scope === null
      ? this.store.bots
      : this.store.bots.filter((b: BotView): boolean => b.hostId === scope);
    return orderBotsWithPersonalFirst(
      orderHomeBots(filtered, this.store.homeBotOrder, this.store.keptBotOrders()),
      this.store.personalBotIdMap(),
      this.store.personalAgentSupportedHostSet(),
    );
  }

  private visibleKeys(): string[] {
    return this.scopedBots().map((b: BotView): string => homeBotOrderId(b.hostId, b.id));
  }

  private botWaitingCount(bot: BotView): number {
    return Math.max(botTotalWaitingCount(bot), this.store.waitingBotWorkCount(bot.id));
  }

  private hostNameOf(hostId: string): string {
    return this.store.hostById(hostId)?.name ?? '';
  }

  private hostPlatformOf(hostId: string): string {
    return this.store.hostById(hostId)?.platform ?? '';
  }

  private idleEligibleBots(): BotView[] {
    const now = Date.now();
    return this.scopedBots().filter((b: BotView): boolean => {
      if (!this.store.isHostConnected(b.hostId)) return false;
      const hasRoutine = this.store.routines.some((r: Routine): boolean =>
        r.hostId === b.hostId && r.botId === b.id && r.enabled);
      const isDefaultCh = this.store.botChannels.some((c: BotChannelView): boolean =>
        c.hostId === b.hostId && c.config.defaultBotId === b.id);
      return isBotIdleEligible(b, now, hasRoutine, isDefaultCh);
    });
  }

  private botStripHeight(): number {
    const scale = Math.max(1, scaledFont(12, this.textSizeIndex) / 12);
    const base = this.several ? 104 : 88;
    return Math.ceil(base * scale) + (this.editing ? 4 : 0);
  }

  @Builder
  private IdleCleanupSheetBuilder() {
    IdleBotsCleanupSheet({
      store: this.store,
      idleBots: this.idleEligibleBots(),
      palette: this.palette,
      lang: this.lang,
      isDark: this.isDark,
      onDismiss: (): void => { this.idleSheetOpen = false; },
      onOpenBot: (hId: string, bId: string): void => this.onOpenBot(hId, bId),
    });
  }

  private botWaitingHostPlatform(bot: BotView): string {
    const items = this.store.waitingBotWorkItems([bot]);
    if (items.length === 0) return '';
    const targetId = items[0].targetHostId;
    if (targetId === bot.hostId) return '';
    return this.store.hostById(targetId)?.platform ?? '';
  }

  private botAvatarUrl(bot: BotView): string {
    return this.store.botAvatarUrl(bot.hostId, bot.id);
  }

  private botIsOfflineOrPaused(bot: BotView): boolean {
    return bot.paused || !this.store.isHostConnected(bot.hostId);
  }

  private togglePause(bot: BotView): void {
    if (!this.store.isHostConnected(bot.hostId)) return;
    void this.store.toggleBotPausedAction(bot.hostId, bot.id, !bot.paused, this.lang);
  }

  @Builder
  private NewBotHostMenu() {
    Menu() {
      ForEach(this.onlineHosts(), (host: HostSummary) => {
        MenuItem({ content: host.name })
          .onClick((): void => this.onCreateBot(host.id));
      }, (host: HostSummary): string => host.id);
    }
  }

  @Builder
  private BotContextMenu(bot: BotView) {
    Menu() {
      MenuItem({ content: projectStrings(this.lang).openBot })
        .onClick((): void => this.onOpenBot(bot.hostId, bot.id));
      MenuItem({ content: projectStrings(this.lang).newChat })
        .enabled(this.store.isHostConnected(bot.hostId))
        .onClick((): void => this.onOpenBotAction(bot.hostId, bot.id, 'new_chat'));
      MenuItem({ content: projectStrings(this.lang).tasks })
        .onClick((): void => this.onOpenBotAction(bot.hostId, bot.id, 'tasks'));
      MenuItem({ content: bot.paused ? projectStrings(this.lang).resume : projectStrings(this.lang).pause })
        .enabled(this.store.isHostConnected(bot.hostId) && !this.store.isBotActionBusy(botPauseActionKey(bot.hostId, bot.id)))
        .onClick((): void => { this.togglePause(bot); });
      MenuItem({ content: projectStrings(this.lang).botSettings })
        .onClick((): void => this.onOpenBotAction(bot.hostId, bot.id, 'settings'));

      MenuItemGroup() {
        MenuItem({ content: projectStrings(this.lang).editOrder })
          .onClick((): void => this.onEditOrder());
      }
    }
  }

  @Builder
  private BotTileVisual(bot: BotView, isEditTile: boolean) {
    Column({ space: 5 }) {
      Stack({ alignContent: Alignment.Center }) {
        BotAvatarView({
          avatar: bot.avatar,
          avatarSize: 54,
          status: bot.paused ? 'paused' : bot.status,
          fallbackName: bot.name,
          ground: this.palette.app,
          botHostId: bot.hostId,
          botId: bot.id,
          botUpdatedAt: bot.updatedAt,
          customImageUrl: this.botAvatarUrl(bot),
          palette: this.palette,
          isDark: this.isDark,
          quiet: true,
          reduceMotion: this.store.reduceMotion,
          ownerTab: 0,
        })
          .opacity(this.botIsOfflineOrPaused(bot) ? 0.5 : 1);

        if (isEditTile) {
          Column()
            .width(54)
            .height(54)
            .borderRadius(15)
            .border({ width: 1.5, color: this.palette.control })
            .opacity(0.35)
            .hitTestBehavior(HitTestMode.None);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'drag', iconSize: 10.5, tint: this.palette.ink3 });
          }
          .width(18)
          .height(18)
          .borderRadius(9)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .shadow({ radius: 4, color: '#1F000000', offsetY: 1 })
          .position({ x: -4, y: -4 });
        } else if (isBotPrivate(bot)) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'lock', iconSize: 9, tint: this.palette.ink2 });
          }
          .width(16)
          .height(16)
          .borderRadius(8)
          .backgroundColor(this.palette.raised)
          .border({ width: 1.2, color: this.palette.app })
          .position({ x: -2, y: -2 });
        }

        if (this.botWaitingCount(bot) > 0) {
          AskDot({
            dotSize: 12,
            ringColor: this.palette.app,
            palette: this.palette,
            reduceMotion: this.store.reduceMotion,
          })
            .position({ x: 44, y: -2 });
        } else if (bot.unread === true) {
          Column()
            .width(10)
            .height(10)
            .borderRadius(5)
            .backgroundColor(this.palette.control)
            .border({ width: 1.5, color: this.palette.app })
            .position({ x: 45, y: -1 });
        }

        if (this.botWaitingHostPlatform(bot).length > 0) {
          Stack({ alignContent: Alignment.Center }) {
            HostIcon({
              platform: this.botWaitingHostPlatform(bot),
              iconSize: 10,
              tint: this.palette.ink,
            });
          }
          .width(18)
          .height(18)
          .borderRadius(9)
          .backgroundColor(this.palette.raised)
          .border({ width: 1.5, color: this.palette.app })
          .position({ x: 38, y: 38 });
        } else if (bot.status === 'running' && !bot.paused) {
          RunningCornerBadge({
            palette: this.palette,
            ringColor: this.palette.app,
            reduceMotion: this.store.reduceMotion,
          })
            .position({ x: 38, y: 40 });
        } else if (bot.activeCount > 0 && !bot.paused && this.botWaitingCount(bot) === 0) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'check', iconSize: 9, tint: '#FFFFFF' });
          }
          .width(16)
          .height(16)
          .borderRadius(8)
          .backgroundColor(this.palette.ok)
          .border({ width: 1.5, color: this.palette.app })
          .position({ x: 40, y: 40 });
        }
      }
      .width(54)
      .height(54);

      Column({ space: 1 }) {
        Text(bot.name)
          .fontSize(scaledFont(12.5, this.textSizeIndex))
          .fontWeight(this.botWaitingCount(bot) > 0 ? FontWeight.Medium : FontWeight.Normal)
          .fontColor(
            this.botWaitingCount(bot) > 0
              ? this.palette.att
              : (this.botIsOfflineOrPaused(bot) ? this.palette.ink3 : this.palette.ink2),
          )
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .textAlign(TextAlign.Center)
          .width(68);

        if (this.several && this.hostNameOf(bot.hostId).length > 0) {
          Row({ space: 2.5 }) {
            HostIcon({
              platform: this.hostPlatformOf(bot.hostId),
              iconSize: 9,
              tint: this.palette.faint,
            });
            Text(this.hostNameOf(bot.hostId))
              .fontSize(scaledFont(10.5, this.textSizeIndex))
              .fontColor(this.palette.faint)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: 54 });
          }
          .justifyContent(FlexAlign.Center)
          .alignItems(VerticalAlign.Center)
          .width(68);
        }
      }
      .alignItems(HorizontalAlign.Center);
    }
    .width(70)
    .padding({ top: isEditTile ? 7 : 4, bottom: 2 })
    .alignItems(HorizontalAlign.Center);
  }

  @Builder
  private BotTileBrowse(bot: BotView) {
    Column() {
      this.BotTileVisual(bot, false);
    }
    .accessibilityText(
      this.several && this.hostNameOf(bot.hostId).length > 0
        ? `${bot.name}, ${this.hostNameOf(bot.hostId)}`
        : bot.name,
    )
    .onClick((): void => this.onOpenBot(bot.hostId, bot.id))
    .bindContextMenu(this.BotContextMenu(bot), ResponseType.LongPress);
  }

  @Builder
  private NewBotTileVisual() {
    Column({ space: 5 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'plus', iconSize: 20, tint: this.palette.ink3 });
      }
      .width(54)
      .height(54)
      .borderRadius(15)
      .border({ width: 1.2, style: BorderStyle.Dashed, color: this.palette.lineStrong });

      Text(projectStrings(this.lang).newBot)
        .fontSize(scaledFont(12.5, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .maxLines(1)
        .textAlign(TextAlign.Center)
        .width(68);
    }
    .width(70)
    .padding({ top: 4, bottom: 2 })
    .alignItems(HorizontalAlign.Center);
  }

  build() {
    Column() {
      if (this.scopedBots().length > 0 || (!this.editing && this.onlineHosts().length > 0)) {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            Text(projectStrings(this.lang).botsTitle)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);

            if (this.scopedBots().length > 0) {
              Text(String(this.scopedBots().length))
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.faint);
            }

            Blank();

            if (!this.editing && this.scopedBots().length > 0 && this.onlineHosts().length > 0) {
              if (this.onlineHosts().length === 1) {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'plus', iconSize: 14, tint: this.palette.ink2 });
                }
                .width(26)
                .height(26)
                .borderRadius(13)
                .backgroundColor(this.palette.subtle)
                .accessibilityText(projectStrings(this.lang).newBot)
                .onClick((): void => {
                  const online = this.onlineHosts();
                  if (online.length > 0) this.onCreateBot(online[0].id);
                });
              } else {
                Stack({ alignContent: Alignment.Center }) {
                  YuyuIcon({ icon: 'plus', iconSize: 14, tint: this.palette.ink2 });
                }
                .width(26)
                .height(26)
                .borderRadius(13)
                .backgroundColor(this.palette.subtle)
                .accessibilityText(projectStrings(this.lang).newBot)
                .bindMenu(this.NewBotHostMenu);
              }
            }
          }
          .width('100%')
          .padding({ left: 18, right: 18 })
          .alignItems(VerticalAlign.Center);

          if (this.editing) {
            if (this.scopedBots().length > 0) {
              List({ space: 4 }) {
                ForEach(this.scopedBots(), (bot: BotView) => {
                  ListItem() {
                    this.BotTileVisual(bot, true);
                  }
                }, (bot: BotView): string => homeBotOrderId(bot.hostId, bot.id))
                  .onMove((from: number, to: number): void => {
                    this.store.moveHomeBotByIndex(from, to, this.visibleKeys());
                  });
              }
              .listDirection(Axis.Horizontal)
              .scrollBar(BarState.Off)
              .edgeEffect(EdgeEffect.Spring)
              .contentStartOffset(12)
              .contentEndOffset(12)
              .width('100%')
              .height(this.botStripHeight());
            }
          } else {
            Scroll() {
              Row({ space: 4 }) {
                ForEach(this.scopedBots(), (bot: BotView) => {
                  this.BotTileBrowse(bot);
                }, (bot: BotView): string =>
                  `${homeBotOrderId(bot.hostId, bot.id)}:${bot.status}:${bot.paused ? 1 : 0}:${bot.needsYouCount}:${bot.activeCount}:${bot.unread === true ? 1 : 0}:${this.several ? 1 : 0}`);

                if (this.scopedBots().length === 0 && this.onlineHosts().length > 0) {
                  if (this.onlineHosts().length === 1) {
                    Column() {
                      this.NewBotTileVisual();
                    }
                    .onClick((): void => {
                      const online = this.onlineHosts();
                      if (online.length > 0) this.onCreateBot(online[0].id);
                    });
                  } else {
                    Column() {
                      this.NewBotTileVisual();
                    }
                    .bindMenu(this.NewBotHostMenu);
                  }
                }
              }
              .padding({ left: 12, right: 12 });
            }
            .scrollable(ScrollDirection.Horizontal)
            .scrollBar(BarState.Off)
            .width('100%');
          }

          if (!this.editing && this.idleEligibleBots().length > 0) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.ink2 });
              Text(this.idleEligibleBots().length === 1
                ? botV2Strings(this.lang).idleBannerOne.replace('{name}', this.idleEligibleBots()[0].name)
                : botV2Strings(this.lang).idleBannerMany.replace('{n}', String(this.idleEligibleBots().length)))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              Text(botV2Strings(this.lang).reviewAction)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control);
            }
            .width('100%')
            .padding({ left: 13, right: 13, top: 9, bottom: 9 })
            .margin({ left: 16, right: 16 })
            .backgroundColor(this.palette.card)
            .borderRadius(12)
            .border({ width: 0.5, color: this.palette.line })
            .alignItems(VerticalAlign.Center)
            .onClick((): void => { this.idleSheetOpen = true; });
          }
        }
        .width('100%')
        .bindSheet($$this.idleSheetOpen, this.IdleCleanupSheetBuilder, {
          height: SheetSize.MEDIUM,
          dragBar: true,
          showClose: false,
          backgroundColor: this.palette.card,
        });
      }
    }
    .width('100%');
  }
}
