// Collapsible Home Bots strip with direct in-place hold-and-drag reorder,
// ported 1:1 from Kettu for iOS HomeBotsStrip.swift (PR #222) and mobile hi-fi g1-home:
// - Collapsible section header (`Bots N` + chevron, persisted locally via parent @Link)
// - Collapsed summary shows orange waiting count (`1 waiting`) while keeping `+` accessible
// - 8vp top padding on the horizontal strip so top-right status dots never clip
// - Avatar + Bot name only (no computer name underneath); bottom-right 22vp OS badge in All view
// - Top-right status priority: orange waiting dot -> 3x3 TurnDots working -> blue done unseen -> gray offline pending
// - Direct hold-and-drag reorder via horizontal List + ForEach.onMove (no separate Edit order screen);
//   Reorder in the menu of a held Bot makes the same moves
// - Idle 30+ days cleanup banner with Review & Dismiss

import {
  botDoneTodayCount,
  botFaceKey,
  botTotalWaitingCount,
  buildPinMenuModel,
  homeBotOrderId,
  isBotIdleEligible,
  orderBotsWithPersonalFirst,
  orderHomeBots,
} from '@yuyu/kit';
import type { BotChannelView, BotView, HostSummary, PinMenuModel, Routine } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { yuyuBotOrderStrings } from '../yuyu/YuyuBotOrderText';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { botPauseActionKey, idleBotsKeepBatchLeads } from '../state/BotActionFeedback';
import type { ThemePalette } from '../theme/Palette';
import { homeNewSessionStrings } from '../theme/HomeNewSessionStrings';
import { pinStrings } from '../theme/PinStrings';
import { projectStrings } from '../theme/ProjectStrings';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { BotAvatarView } from './BotAvatarView';
import { HostIcon } from './HostIcon';
import { backSteps } from '../state/BackSteps';
import { IdleBotsCleanupSheet } from './IdleBotsCleanupSheet';
import { YuyuIcon } from './YuyuIcon';
import { TurnDots } from './TurnDots';

@Component
export struct HomeBotsStrip {
  @ObjectLink store: AppStore;
  @Prop collapsed: boolean = false;
  @Prop several: boolean = false;
  @Prop useFilteredBots: boolean = false;
  @Prop filteredBots: BotView[] = [];
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop isDark: boolean = false;
  @State idleSheetOpen: boolean = false;
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenBotAction: (hostId: string, botId: string, action: 'new_chat' | 'tasks' | 'settings') => void = () => {};
  onCreateBot: (hostId: string) => void = () => {};
  onPinBot: (bot: BotView) => void = () => {};
  onToggleCollapse: () => void = () => {};
  private scroller: ListScroller = new ListScroller();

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
    const bots = this.useFilteredBots ? this.filteredBots : this.store.bots;
    const filtered = scope === null ? bots : bots.filter((b: BotView): boolean => b.hostId === scope);
    return orderBotsWithPersonalFirst(
      orderHomeBots(filtered, this.store.homeBotOrder, this.store.keptBotOrders()),
      this.store.personalBotIdMap(),
      this.store.personalAgentSupportedHostSet(),
    );
  }

  private botPinMenuModel(bot: BotView): PinMenuModel {
    return buildPinMenuModel({
      kind: 'bot',
      currentScope: this.store.effectiveBotPinScope(bot.hostId, bot.id),
      showComputerPlace: this.store.showsComputerPinPlace(),
      supportsSidebarPins: this.store.hostSupportsSidebarPins(bot.hostId),
      hostName: this.store.hostById(bot.hostId)?.name ?? bot.hostId,
      pinnable: true,
    });
  }

  private botPinMenuOpensPlaces(bot: BotView): boolean {
    const m = this.botPinMenuModel(bot);
    return !m.singlePlace || (!m.showUnpin && m.options.length === 1 && m.options[0].disabled);
  }

  private botPinSig(bot: BotView): string {
    const pin = this.store.botPinOf(bot.hostId, bot.id);
    const sp = this.store.hostSupportsSidebarPins(bot.hostId) ? 1 : 0;
    const comp = this.store.showsComputerPinPlace() ? 1 : 0;
    return `${pin !== null ? `${pin.scope}:${pin.pinnedAt}:${pin.localOnly ? 1 : 0}` : 'none'}:${sp}:${comp}`;
  }

  private visibleKeys(): string[] {
    return this.scopedBots().map((b: BotView): string => homeBotOrderId(b.hostId, b.id));
  }

  // The Bots a move can take another's place among: a personal one keeps the front.
  private movableKeys(): string[] {
    return this.scopedBots()
      .filter((b: BotView): boolean => !this.store.isPersonalBot(b))
      .map((b: BotView): string => homeBotOrderId(b.hostId, b.id));
  }

  private placeOf(bot: BotView): number {
    return this.movableKeys().indexOf(homeBotOrderId(bot.hostId, bot.id));
  }

  private moveBotTo(bot: BotView, place: number): void {
    const visible = this.visibleKeys();
    const to = visible.length - this.movableKeys().length + place;
    this.store.moveHomeBotByIndex(visible.indexOf(homeBotOrderId(bot.hostId, bot.id)), to, visible);
    this.scroller.scrollToIndex(to, !this.store.reduceMotion, ScrollAlign.CENTER);
  }

  private botWaitingCount(bot: BotView): number {
    return Math.max(botTotalWaitingCount(bot), this.store.waitingBotWorkCount(bot.id));
  }

  private totalWaitingBots(): number {
    let total = 0;
    const bots = this.scopedBots();
    for (let i = 0; i < bots.length; i++) {
      total += this.botWaitingCount(bots[i]);
    }
    return total;
  }

  private hostPlatformOf(hostId: string): string {
    return this.store.hostById(hostId)?.platform ?? '';
  }

  private botAvatarUrl(bot: BotView): string {
    return this.store.botAvatarUrl(bot.hostId, bot.id);
  }

  private botDimmed(bot: BotView): boolean {
    return bot.paused || !this.store.isHostConnected(bot.hostId);
  }

  private botStripHeight(): number {
    const scale = Math.max(1, scaledFont(12, this.textSizeIndex) / 12);
    // 8vp top padding + 58vp avatar frame + 5vp gap + 18vp name + 4vp bottom breathing room
    return Math.ceil(94 * scale);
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

  private async dismissAllIdleBots(): Promise<void> {
    const idle = this.idleEligibleBots();
    const byHost = new Map<string, string[]>();
    for (let i = 0; i < idle.length; i++) {
      const b = idle[i];
      const list = byHost.get(b.hostId) ?? [];
      list.push(b.id);
      byHost.set(b.hostId, list);
    }
    const entries = Array.from(byHost.entries());
    const leads = idleBotsKeepBatchLeads(this.lang);
    await this.store.runBotBatchAction(
      'bot:idle:dismissAll:strip',
      entries,
      leads[0],
      leads[1],
      this.lang,
      async (entry: [string, string[]]): Promise<void> => {
        await this.store.dismissIdleBots(entry[0], entry[1]);
      },
      (entry: [string, string[]]): number => entry[1].length,
    );
  }

  private botPeekSummary(bot: BotView): string {
    const hs = homeNewSessionStrings(this.lang);
    if (bot.paused) return hs.botPeekPaused;
    const parts: string[] = [];
    const asks = this.botWaitingCount(bot);
    if (asks > 0) parts.push(`${asks} ${hs.botPeekWaitingSuffix}`);
    if (bot.activeCount > 0) parts.push(`${hs.botPeekWorking} · ${bot.activeCount}`);
    if (bot.pendingHostCount > 0) parts.push(`${hs.botPeekQueued} · ${bot.pendingHostCount}`);
    const doneToday = botDoneTodayCount(this.store.requestsForBot(bot.hostId, bot.id));
    if (doneToday > 0 && parts.length === 0) parts.push(`${hs.botPeekDoneToday} · ${doneToday}`);
    return parts.length > 0 ? parts.join(' · ') : hs.botPeekNothing;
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
      MenuItemGroup({ header: `${bot.name} — ${this.botPeekSummary(bot)}` }) {
        MenuItem({ content: projectStrings(this.lang).openBot })
          .onClick((): void => this.onOpenBot(bot.hostId, bot.id));
        MenuItem({ content: projectStrings(this.lang).newChat })
          .enabled(this.store.isHostConnected(bot.hostId))
          .onClick((): void => this.onOpenBotAction(bot.hostId, bot.id, 'new_chat'));
        MenuItem({ content: projectStrings(this.lang).tasks })
          .onClick((): void => this.onOpenBotAction(bot.hostId, bot.id, 'tasks'));
      }
      MenuItemGroup() {
        if (this.store.hostSupportsPersonalAgent(bot.hostId)) {
          MenuItem({
            content: this.store.isPersonalBot(bot)
              ? personalAgentCopy(this.lang).unsetPersonalAction
              : personalAgentCopy(this.lang).setAsPersonalAction,
          })
            .enabled(this.store.isHostConnected(bot.hostId))
            .onClick((): void => {
              const nextId = this.store.isPersonalBot(bot) ? null : bot.id;
              void this.store.setPersonalBot(bot.hostId, nextId).catch(() => {});
            });
        }
        if (this.botPinMenuOpensPlaces(bot)) {
          MenuItem({ content: pinStrings(this.lang).pinAction, labelInfo: '›' })
            .onClick((): void => this.onPinBot(bot));
        } else {
          MenuItem({
            content: this.botPinMenuModel(bot).showUnpin
              ? pinStrings(this.lang).unpinAction
              : pinStrings(this.lang).pinAction,
          })
            .onClick((): void => this.onPinBot(bot));
        }
        MenuItem({ content: bot.paused ? projectStrings(this.lang).resume : projectStrings(this.lang).pause })
          .enabled(this.store.isHostConnected(bot.hostId) && !this.store.isBotActionBusy(botPauseActionKey(bot.hostId, bot.id)))
          .onClick((): void => {
            void this.store.toggleBotPausedAction(bot.hostId, bot.id, !bot.paused, this.lang);
          });
        MenuItem({ content: projectStrings(this.lang).botSettings })
          .onClick((): void => this.onOpenBotAction(bot.hostId, bot.id, 'settings'));
      }
      if (this.placeOf(bot) >= 0 && this.movableKeys().length > 1) {
        MenuItemGroup() {
          MenuItem({
            content: yuyuBotOrderStrings(this.lang).reorder,
            labelInfo: '›',
            builder: (): void => { this.ReorderSubMenu(bot); },
          });
        }
      }
    }
  }

  @Builder
  private ReorderSubMenu(bot: BotView) {
    Menu() {
      MenuItem({ content: yuyuBotOrderStrings(this.lang).moveToFront })
        .enabled(this.placeOf(bot) > 0)
        .onClick((): void => this.moveBotTo(bot, 0));
      MenuItem({ content: projectStrings(this.lang).moveLeft })
        .enabled(this.placeOf(bot) > 0)
        .onClick((): void => this.moveBotTo(bot, this.placeOf(bot) - 1));
      MenuItem({ content: projectStrings(this.lang).moveRight })
        .enabled(this.placeOf(bot) < this.movableKeys().length - 1)
        .onClick((): void => this.moveBotTo(bot, this.placeOf(bot) + 1));
    }
  }

  @Builder
  private BotTile(bot: BotView) {
    Column({ space: 5 }) {
      Stack({ alignContent: Alignment.Center }) {
        // 54vp Bot avatar
        BotAvatarView({
          avatar: bot.avatar,
          avatarSize: 54,
          status: bot.paused ? 'paused' : (this.botWaitingCount(bot) > 0 ? 'needs_you' : (bot.activeCount > 0 ? 'running' : 'idle')),
          fallbackName: bot.name,
          botHostId: bot.hostId,
          botId: bot.id,
          botUpdatedAt: bot.updatedAt,
          customImageUrl: this.botAvatarUrl(bot),
          palette: this.palette,
          isDark: this.isDark,
          listItem: true,
          reduceMotion: this.store.reduceMotion,
          ownerTab: 0,
        })
          .opacity(this.botDimmed(bot) ? 0.45 : 1);

        // Top-right status dot priority:
        // 1. Orange = waiting for you
        // 2. 3x3 TurnDots = working
        // 3. Blue = done unseen (replaces green check)
        // 4. Gray = waiting on an offline computer
        if (this.botWaitingCount(bot) > 0) {
          Column()
            .width(12)
            .height(12)
            .borderRadius(6)
            .backgroundColor(this.palette.attDot)
            .border({ width: 2, color: this.palette.app })
            .position({ x: 44, y: -2 });
        } else if (bot.activeCount > 0 && !bot.paused) {
          Row() {
            TurnDots({
              phase: 'chase',
              color: this.palette.fox,
              dotGridSize: 9,
              reduceMotion: this.store.reduceMotion,
            });
          }
          .padding({ left: 4, right: 4, top: 3, bottom: 3 })
          .borderRadius(999)
          .backgroundColor(this.palette.card)
          .border({ width: 1, color: this.palette.app })
          .shadow({ radius: 3, color: '#1F000000', offsetY: 1 })
          .position({ x: 38, y: -3 });
        } else if (bot.unread === true) {
          Column()
            .width(10)
            .height(10)
            .borderRadius(5)
            .backgroundColor(this.palette.control)
            .border({ width: 2, color: this.palette.app })
            .position({ x: 45, y: -1 });
        } else if (bot.pendingHostCount > 0) {
          Column()
            .width(10)
            .height(10)
            .borderRadius(5)
            .backgroundColor(this.palette.faint)
            .border({ width: 2, color: this.palette.app })
            .position({ x: 45, y: -1 });
        }

        // Bottom-right OS corner badge ONLY in All view (several === true)
        if (this.several && this.hostPlatformOf(bot.hostId).length > 0) {
          Stack({ alignContent: Alignment.Center }) {
            HostIcon({
              platform: this.hostPlatformOf(bot.hostId),
              iconSize: 12,
              tint: this.store.isHostConnected(bot.hostId) ? this.palette.ink2 : this.palette.faint,
            });
          }
          .width(22)
          .height(22)
          .borderRadius(11)
          .backgroundColor(this.palette.card)
          .border({ width: 1.5, color: this.palette.app })
          .shadow({ radius: 3, color: '#18000000', offsetY: 1 })
          .position({ x: 36, y: 36 });
        }
      }
      .width(56)
      .height(56)
      .clip(false);

      // Bot name only — no computer name under the Bot
      Text(bot.name)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontWeight(bot.unread === true || this.botWaitingCount(bot) > 0 ? FontWeight.Medium : FontWeight.Normal)
        .fontColor(this.botDimmed(bot) ? this.palette.ink3 : this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .textAlign(TextAlign.Center)
        .width(68);
    }
    .width(72)
    .alignItems(HorizontalAlign.Center)
    .accessibilityText(this.store.isPersonalBot(bot)
      ? `${bot.name}, ${personalAgentCopy(this.lang).assistantBadge}`
      : '')
    .onClick((): void => this.onOpenBot(bot.hostId, bot.id))
    .bindContextMenu(this.BotContextMenu(bot), ResponseType.LongPress);
  }

  @Builder
  private NewBotTile() {
    Column({ space: 5 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'plus', iconSize: 20, tint: this.palette.ink3 });
      }
      .width(54)
      .height(54)
      .borderRadius(27)
      .backgroundColor(this.palette.subtle)
      .border({ width: 1, color: this.palette.line, style: BorderStyle.Dashed });

      Text(projectStrings(this.lang).newBot)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .maxLines(1)
        .textAlign(TextAlign.Center)
        .width(68);
    }
    .width(72)
    .alignItems(HorizontalAlign.Center);
  }

  build() {
    Column({ space: 4 }) {
      if (this.scopedBots().length > 0 || this.onlineHosts().length > 0) {
        // Collapsible Bots header row
        Row({ space: 8 }) {
          Row({ space: 6 }) {
            YuyuIcon({
              icon: this.collapsed ? 'chevron-right' : 'chevron-down',
              iconSize: 12,
              tint: this.palette.ink3,
            });
            Text(projectStrings(this.lang).botsTitle)
              .fontSize(scaledFont(13.5, this.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink3);

            if (this.scopedBots().length > 0) {
              Text(String(this.scopedBots().length))
                .fontSize(scaledFont(13, this.textSizeIndex))
                .fontColor(this.palette.faint);
            }

            if (this.collapsed && this.totalWaitingBots() > 0) {
              Text(homeNewSessionStrings(this.lang).botsWaitingCount.replace('{n}', String(this.totalWaitingBots())))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att)
                .margin({ left: 4 });
            }
          }
          .alignItems(VerticalAlign.Center)
          .onClick((): void => this.onToggleCollapse());

          Blank();

          if (this.onlineHosts().length > 0) {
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

        if (!this.collapsed) {
          // Horizontal Bot strip with 8vp top padding so top-right status dots never clip,
          // and direct hold-and-drag reorder via ForEach.onMove.
          if (this.scopedBots().length > 0) {
            List({ space: 4, scroller: this.scroller }) {
              if (this.scopedBots().length > 1) {
                ForEach(this.scopedBots(), (bot: BotView) => {
                  ListItem() {
                    this.BotTile(bot);
                  }
                }, (bot: BotView): string =>
                  `${homeBotOrderId(bot.hostId, bot.id)}:${bot.status}:${bot.paused ? 1 : 0}:${this.botWaitingCount(bot)}:${bot.activeCount}:${bot.pendingHostCount}:${bot.unread === true ? 1 : 0}:${this.several ? 1 : 0}:${this.botPinSig(bot)}:${botFaceKey(bot)}`)
                  .onMove((from: number, to: number): void => {
                    this.store.moveHomeBotByIndex(from, to, this.visibleKeys());
                  });
              } else {
                ForEach(this.scopedBots(), (bot: BotView) => {
                  ListItem() {
                    this.BotTile(bot);
                  }
                }, (bot: BotView): string =>
                  `${homeBotOrderId(bot.hostId, bot.id)}:${bot.status}:${bot.paused ? 1 : 0}:${this.botWaitingCount(bot)}:${bot.activeCount}:${bot.pendingHostCount}:${bot.unread === true ? 1 : 0}:${this.several ? 1 : 0}:${this.botPinSig(bot)}:${botFaceKey(bot)}`);
              }
            }
            .listDirection(Axis.Horizontal)
            .scrollBar(BarState.Off)
            .edgeEffect(EdgeEffect.Spring)
            .contentStartOffset(12)
            .contentEndOffset(12)
            .padding({ top: 8 })
            .width('100%')
            .height(this.botStripHeight());
          } else if (this.onlineHosts().length > 0) {
            Row() {
              if (this.onlineHosts().length === 1) {
                Column() {
                  this.NewBotTile();
                }
                .onClick((): void => {
                  const online = this.onlineHosts();
                  if (online.length > 0) this.onCreateBot(online[0].id);
                });
              } else {
                Column() {
                  this.NewBotTile();
                }
                .bindMenu(this.NewBotHostMenu);
              }
            }
            .width('100%')
            .padding({ left: 12, right: 12, top: 8 });
          }

          // Idle 30+ days Bots cleanup banner
          if (this.idleEligibleBots().length > 0) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'clock', iconSize: 14, tint: this.palette.ink3 });
              Text(this.idleEligibleBots().length === 1
                ? homeNewSessionStrings(this.lang).botIdleOne
                : homeNewSessionStrings(this.lang).botIdleMany.replace('{n}', String(this.idleEligibleBots().length)))
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontColor(this.palette.ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
              Text(homeNewSessionStrings(this.lang).reviewAction)
                .fontSize(scaledFont(12.5, this.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control)
                .padding({ left: 4, right: 4, top: 2, bottom: 2 })
                .onClick((): void => { this.idleSheetOpen = true; });
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'close', iconSize: 12, tint: this.palette.faint });
              }
              .width(22)
              .height(22)
              .accessibilityText(homeNewSessionStrings(this.lang).dismissAction)
              .onClick((): void => { void this.dismissAllIdleBots(); });
            }
            .width('100%')
            .padding({ left: 12, right: 10, top: 8, bottom: 8 })
            .borderRadius(12)
            .backgroundColor(this.palette.subtle)
            .margin({ left: 16, right: 16, top: 2 })
            .alignItems(VerticalAlign.Center);
          }
        }
      }
    }
    .width('100%')
    .bindSheet($$this.idleSheetOpen, this.IdleCleanupSheetBuilder(), {
      onWillAppear: (): void => backSteps.notifyCover(),
      detents: [SheetSize.MEDIUM, SheetSize.LARGE],
      showClose: false,
      dragBar: false,
      backgroundColor: Color.Transparent,
    });
  }
}
