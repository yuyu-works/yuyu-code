// Bots main list view — 1:1 port of Kettu for iOS BotsListView.swift.
// - Empty onboarding state with 3 overlapping origami avatars & 3 starter template rows + Create custom Bot CTA.
// - Populated state with N Bots header, BotNeedsApprovalCard, Active now / Quiet sections, compact flat rows
//   with swipe-to-pause and long-press actions, and bottom Channel plugins card.

import { botSortTimestamp, orderBotsWithPersonalFirst, standardBotLimits } from '@yuyu/kit';
import type { BotChannelView, BotView, HostSummary, QueuedBotShare } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import {
  loadStoredStringListPref,
  loadStoredStringPref,
  writeAppearancePref,
  writeStoredStringListPref,
} from '../state/AppearancePrefs';
import type { WaitingBotWorkItem } from '../state/BotHelpers';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { botPermissionLabel, botPlural, botStrings } from '../theme/BotStrings';
import {
  botExampleDescription,
  botExampleRoleMarkdown,
  botExampleTitle,
  botV2Strings,
} from '../theme/BotV2Strings';
import type { BotSettingsTab, NewBotPrefill } from '../theme/BotV2Strings';
import { scaledFont } from '../theme/Typography';
import { BotNeedsApprovalCard } from '../components/BotApprovalViews';
import { BotAvatarView } from '../components/BotAvatarView';
import { BotMiniTag, botStarterTemplates } from '../components/BotBadges';
import type { BotStarterTemplate } from '../components/BotBadges';
import { BotChannelsGroupCard } from '../components/BotChannelCardView';
import { BotChannelConfigSheet } from '../components/BotChannelConfigSheet';
import { BotCompactRow } from '../components/BotCompactRow';
import { YuyuButton } from '../components/YuyuControls';
import { YuyuIcon } from '../components/YuyuIcon';

const BOT_PINS_PREF_KEY: string = 'botsTabPinnedKeys';
const BOT_SORT_PREF_KEY: string = 'botsTabSortMode';
type BotListSortMode = 'status' | 'recent';

@Component
export struct BotsTabView {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop bottomSpace: number = 96;
  @Prop @Watch('onCreateTrigger') createTrigger: number = 0;

  @State refreshing: boolean = false;
  @State channelOpen: boolean = false;
  @State selectedChannel: BotChannelView | undefined = undefined;
  @State pinnedKeys: string[] = [];
  @State sortMode: BotListSortMode = 'status';

  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenBotSettings: (hostId: string, botId: string, tab: BotSettingsTab) => void = () => {};
  onNewBot: (hostId: string, prefill?: NewBotPrefill, setAsPersonal?: boolean) => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenMarketplace?: (hostId: string) => void;
  onOpenHostPlugins?: (hostId: string) => void;
  onDockScroll: (delta: number, atTop: boolean) => void = () => {};
  private scroller: ListScroller = new ListScroller();

  aboutToAppear(): void {
    this.pinnedKeys = loadStoredStringListPref(BOT_PINS_PREF_KEY);
    const savedSort = loadStoredStringPref(BOT_SORT_PREF_KEY, 'status');
    this.sortMode = savedSort === 'recent' ? 'recent' : 'status';
    const waiting = this.waitingItems();
    if (waiting.length > 0) this.store.refreshPendingBotAsks(waiting);
  }

  private botPinKey(bot: BotView): string {
    return `${bot.hostId}/${bot.id}`;
  }

  private isBotPinned(bot: BotView): boolean {
    return this.pinnedKeys.includes(this.botPinKey(bot));
  }

  private togglePin(bot: BotView): void {
    const key = this.botPinKey(bot);
    if (this.pinnedKeys.includes(key)) {
      this.pinnedKeys = this.pinnedKeys.filter((k: string): boolean => k !== key);
    } else {
      this.pinnedKeys = [key].concat(this.pinnedKeys);
    }
    writeStoredStringListPref(BOT_PINS_PREF_KEY, this.pinnedKeys);
  }

  private setSortMode(mode: BotListSortMode): void {
    this.sortMode = mode;
    writeAppearancePref(BOT_SORT_PREF_KEY, mode);
  }

  onCreateTrigger(): void {
    if (this.createTrigger > 0) {
      this.openNewBot('');
    }
  }

  private targetHosts(): HostSummary[] {
    const id = this.store.selectedHostId;
    if (id !== null) {
      const matched = this.store.hostById(id);
      if (matched !== undefined) return [matched];
    }
    return this.store.hosts;
  }

  private primaryConnectedHost(): HostSummary | undefined {
    const targets = this.targetHosts();
    return targets.find((h: HostSummary): boolean => this.store.isHostConnected(h.id)) ?? targets[0];
  }

  private orderedBots(): BotView[] {
    const allowedIds = new Set<string>(this.targetHosts().map((h: HostSummary): string => h.id));
    const list = this.store.bots.filter((b: BotView): boolean => allowedIds.has(b.hostId));
    if (this.sortMode === 'recent') {
      return list.slice().sort((a: BotView, b: BotView): number => botSortTimestamp(b) - botSortTimestamp(a));
    }
    return list;
  }

  private personalBots(): BotView[] {
    return this.orderedBots().filter((b: BotView): boolean => this.store.isPersonalBot(b));
  }

  private isPersonalBotItem(bot: BotView): boolean {
    return this.store.isPersonalBot(bot);
  }

  private pinnedBots(): BotView[] {
    return this.orderedBots().filter((b: BotView): boolean => !this.isPersonalBotItem(b) && this.isBotPinned(b));
  }

  private unpinnedBots(): BotView[] {
    return this.orderedBots().filter((b: BotView): boolean => !this.isPersonalBotItem(b) && !this.isBotPinned(b));
  }

  private shouldShowPersonalSetupCard(): boolean {
    const hosts = this.targetHosts().filter((h: HostSummary): boolean =>
      this.store.hostSupportsPersonalAgent(h.id) && this.store.isHostConnected(h.id));
    if (hosts.length === 0) return false;
    return this.personalBots().length === 0;
  }

  private async togglePersonalBot(bot: BotView): Promise<void> {
    const copy = personalAgentCopy(this.strings.language);
    if (!this.store.isHostConnected(bot.hostId)) {
      this.store.showToast(copy.personalBotOfflineHint);
      return;
    }
    const nextId = this.isPersonalBotItem(bot) ? null : bot.id;
    try {
      await this.store.setPersonalBot(bot.hostId, nextId);
      this.store.showToast(nextId !== null
        ? copy.personalBotUpdatedToast.replace('{name}', bot.name)
        : copy.personalBotClearedToast);
    } catch (error) {
      this.store.showToast(error instanceof Error ? error.message : String(error), '', undefined, 'alert');
    }
  }

  private openCreatePersonalAssistant(): void {
    const host = this.targetHosts().find((h: HostSummary): boolean =>
      this.store.hostSupportsPersonalAgent(h.id) && this.store.isHostConnected(h.id));
    if (host === undefined) return;
    const copy = personalAgentCopy(this.strings.language);
    const prefill: NewBotPrefill = {
      name: copy.assistantDefaultName,
      handle: 'me',
      description: copy.personalEmptyHeadline,
      avatar: { kind: 'preset', preset: 'fox', palette: 'indigo' },
      agentId: '',
      grants: [],
      roleMarkdown: '',
      limits: standardBotLimits(),
      chatLevel: 'commands',
    };
    this.onNewBot(host.id, prefill, true);
  }

  private scopedOfflineShares(): QueuedBotShare[] {
    const allowedIds = new Set<string>(this.targetHosts().map((h: HostSummary): string => h.id));
    return this.store.offlineBotShares.filter((s: QueuedBotShare): boolean => allowedIds.has(s.hostId));
  }

  private activeBots(): BotView[] {
    return this.unpinnedBots().filter((b: BotView): boolean => {
      const needs = Math.max(b.needsYouCount, this.store.waitingBotWorkCount(b.id));
      return needs > 0 || b.activeCount > 0 || b.status === 'running' || b.status === 'needs_you';
    });
  }

  private quietBots(): BotView[] {
    const activeSet = new Set<string>(this.activeBots().map((b: BotView): string => `${b.hostId}/${b.id}`));
    return this.unpinnedBots().filter((b: BotView): boolean => !activeSet.has(`${b.hostId}/${b.id}`));
  }

  private installedChannels(): BotChannelView[] {
    const allowedIds = new Set<string>(this.targetHosts().map((h: HostSummary): string => h.id));
    return this.store.botChannels.filter((c: BotChannelView): boolean => allowedIds.has(c.hostId));
  }

  private waitingItems(): WaitingBotWorkItem[] {
    return this.store.waitingBotWorkItems(this.orderedBots());
  }

  private totalWaiting(): number {
    let sum = 0;
    for (const b of this.orderedBots()) {
      sum += Math.max(b.needsYouCount, this.store.waitingBotWorkCount(b.id));
    }
    return Math.max(this.waitingItems().length, sum);
  }

  private totalRunning(): number {
    let sum = 0;
    for (const b of this.orderedBots()) sum += b.activeCount;
    return sum;
  }

  private hostsPhrase(): string {
    const names = this.targetHosts().map((h: HostSummary): string => h.name);
    if (names.length <= 2) return names.join(' & ');
    return `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
  }

  private liveHostsCount(): number {
    return new Set<string>(this.activeBots().map((b: BotView): string => b.hostId)).size;
  }

  private openNewBot(templateId: string): void {
    const host = this.primaryConnectedHost();
    if (host === undefined) return;
    if (templateId.length === 0) {
      this.onNewBot(host.id);
      return;
    }
    const tpl = botStarterTemplates(this.strings.language).find((t: BotStarterTemplate): boolean => t.id === templateId);
    if (tpl === undefined) {
      this.onNewBot(host.id);
      return;
    }
    const prefill: NewBotPrefill = {
      name: botExampleTitle(tpl.id, this.strings.language),
      handle: tpl.handle,
      description: botExampleDescription(tpl.id, this.strings.language),
      avatar: tpl.avatar,
      agentId: '',
      grants: [],
      roleMarkdown: botExampleRoleMarkdown(tpl.id, this.strings.language),
      limits: tpl.limits,
      chatLevel: tpl.scope.level === 'read' ? 'read' : (tpl.scope.level === 'edit' ? 'write' : 'commands'),
    };
    this.onNewBot(host.id, prefill);
  }

  private openEditBot(bot: BotView): void {
    this.onOpenBotSettings(bot.hostId, bot.id, 'brain');
  }

  private async doRefresh(): Promise<void> {
    this.refreshing = true;
    try {
      await Promise.all(
        this.targetHosts()
          .filter((h: HostSummary): boolean => this.store.isHostConnected(h.id))
          .map((h: HostSummary): Promise<void> => this.store.refreshBots(h.id)),
      );
      const waiting = this.waitingItems();
      if (waiting.length > 0) this.store.refreshPendingBotAsks(waiting);
    } finally {
      this.refreshing = false;
    }
  }

  @Builder
  private SwipePinAction(bot: BotView) {
    Row() {
      Row({ space: 5 }) {
        YuyuIcon({ icon: this.isBotPinned(bot) ? 'unpin' : 'pin', iconSize: 15, tint: '#FFFFFF' });
        Text(this.isBotPinned(bot)
          ? botV2Strings(this.strings.language).unpinAction
          : botV2Strings(this.strings.language).pinAction)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(Color.White);
      }
      .padding({ left: 16, right: 16 })
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .backgroundColor(this.palette.control)
      .onClick((): void => this.togglePin(bot));
    }
    .height('100%');
  }

  @Builder
  private SortMenu() {
    Menu() {
      MenuItem({
        content: (this.sortMode === 'status' ? '✓ ' : '') + botV2Strings(this.strings.language).sortStatusPriority,
      })
        .onClick((): void => this.setSortMode('status'));
      MenuItem({
        content: (this.sortMode === 'recent' ? '✓ ' : '') + botV2Strings(this.strings.language).sortLastConversation,
      })
        .onClick((): void => this.setSortMode('recent'));
    }
  }

  @Builder
  private SwipePauseAction(bot: BotView) {
    Row() {
      Row({ space: 5 }) {
        YuyuIcon({ icon: bot.paused ? 'play' : 'pause', iconSize: 15, tint: '#FFFFFF' });
        Text(bot.paused ? botStrings(this.strings.language).resume : botStrings(this.strings.language).pause)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(Color.White);
      }
      .padding({ left: 16, right: 16 })
      .height('100%')
      .justifyContent(FlexAlign.Center)
      .backgroundColor(bot.paused ? this.palette.online : this.palette.warning)
      .onClick((): void => {
        if (this.store.isHostConnected(bot.hostId)) {
          void this.store.setBotPaused(bot.hostId, bot.id, !bot.paused).catch(() => {});
        }
      });
    }
    .height('100%');
  }

  @Builder
  private HelloHeader() {
    Column({ space: 4 }) {
      Row({ space: 8 }) {
        Text(botPlural(this.orderedBots().length, 'Bot', 'Bots', this.strings.language, '个 Bot'))
          .fontSize(scaledFont(30, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);

        Row({ space: 4 }) {
          YuyuIcon({ icon: 'sort', iconSize: 13, tint: this.palette.ink2 });
          Text(this.sortMode === 'recent'
            ? botV2Strings(this.strings.language).sortLastConversation
            : botV2Strings(this.strings.language).sortStatusPriority)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2)
            .maxLines(1);
        }
        .padding({ left: 10, right: 10, top: 6, bottom: 6 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(999)
        .bindMenu(this.SortMenu);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.totalWaiting() > 0 && this.totalRunning() > 0) {
        Row({ space: 6 }) {
          Text(`${this.totalWaiting()} ${botStrings(this.strings.language).waitingForApproval}`)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.att);
          Text('·').fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink3);
          Text(`${this.totalRunning()} ${botStrings(this.strings.language).working}`)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontColor(this.palette.ink2);
        }
      } else if (this.totalWaiting() > 0) {
        Text(`${this.totalWaiting()} ${botStrings(this.strings.language).waitingForApproval}`)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.att);
      } else if (this.totalRunning() > 0) {
        Row({ space: 6 }) {
          Text(`${this.totalRunning()} ${botStrings(this.strings.language).working}`)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.success);
          if (this.hostsPhrase().length > 0) {
            Text(`· ${this.hostsPhrase()}`)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
      } else if (this.installedChannels().filter((c: BotChannelView): boolean => c.state === 'connected').length > 0) {
        Row({ space: 6 }) {
          Text(`${this.installedChannels().filter((c: BotChannelView): boolean => c.state === 'connected').length} ${this.installedChannels().filter((c: BotChannelView): boolean => c.state === 'connected').length === 1 ? botStrings(this.strings.language).channelConnected : botStrings(this.strings.language).channelsConnected}`)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.success);
          if (this.hostsPhrase().length > 0) {
            Text(`· ${this.hostsPhrase()}`)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
      } else {
        Text(this.hostsPhrase().length > 0 ? this.hostsPhrase() : botStrings(this.strings.language).readyAcrossComputers)
          .fontSize(scaledFont(15, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 20, right: 20, top: 10, bottom: 12 });
  }

  @Builder
  private EmptyOnboarding() {
    Column({ space: 0 }) {
      // 3 overlapping origami avatars (owl / fox / penguin)
      Row({ space: -12 }) {
        Column() {
          BotAvatarView({
            avatar: { kind: 'preset', preset: 'owl', palette: 'indigo' },
            avatarSize: 46,
            ground: this.palette.app,
            palette: this.palette,
            isDark: this.isDark,
            reduceMotion: this.store.reduceMotion,
            ownerTab: 1,
          });
        }
        .opacity(0.92);

        Column() {
          BotAvatarView({
            avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
            avatarSize: 64,
            ground: this.palette.app,
            palette: this.palette,
            isDark: this.isDark,
            reduceMotion: this.store.reduceMotion,
            ownerTab: 1,
          });
        }
        .padding(3)
        .backgroundColor(this.palette.app)
        .borderRadius(20)
        .shadow({ radius: 12, color: this.isDark ? '#44000000' : '#24000000', offsetY: 4 })
        .zIndex(2);

        Column() {
          BotAvatarView({
            avatar: { kind: 'preset', preset: 'penguin', palette: 'amber' },
            avatarSize: 46,
            ground: this.palette.app,
            palette: this.palette,
            isDark: this.isDark,
            reduceMotion: this.store.reduceMotion,
            ownerTab: 1,
          });
        }
        .opacity(0.92);
      }
      .alignItems(VerticalAlign.Center)
      .margin({ top: 22, bottom: 16 });

      Text(botStrings(this.strings.language).meetKettuBots)
        .fontSize(scaledFont(21, this.store.textSizeIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink)
        .margin({ bottom: 6 });

      Text(botStrings(this.strings.language).meetKettuBotsBody)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink2)
        .textAlign(TextAlign.Center)
        .constraintSize({ maxWidth: 310 })
        .margin({ bottom: 18 });

      // Start from a template section
      Row() {
        Text(botStrings(this.strings.language).startFromTemplate)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3);
        Blank();
        Text(botStrings(this.strings.language).oneTapSetup)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.faint);
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 6, bottom: 8 });

      Column({ space: 0 }) {
        ForEach(botStarterTemplates(this.strings.language), (tpl: BotStarterTemplate, idx: number) => {
          if (idx > 0) Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 65 });
          Row({ space: 11 }) {
            BotAvatarView({
              avatar: tpl.avatar,
              avatarSize: 40,
              fallbackName: tpl.name,
              ground: this.palette.card,
              palette: this.palette,
              isDark: this.isDark,
              quiet: true,
              reduceMotion: this.store.reduceMotion,
            });
            Column({ space: 2 }) {
              Row({ space: 6 }) {
                Text(tpl.name)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1);
                BotMiniTag({
                  text: botPermissionLabel(tpl.scope.level, this.strings.language),
                  palette: this.palette,
                  textSizeIndex: this.store.textSizeIndex,
                });
              }
              Text(tpl.description)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);

            YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.faint });
          }
          .width('100%')
          .constraintSize({ minHeight: 58 })
          .padding({ left: 14, right: 14, top: 10, bottom: 10 })
          .opacity(this.primaryConnectedHost() !== undefined ? 1 : 0.45)
          .onClick((): void => {
            if (this.primaryConnectedHost() !== undefined) this.openNewBot(tpl.id);
          });
        }, (t: BotStarterTemplate): string => t.id);
      }
      .backgroundColor(this.palette.card)
      .borderRadius(18)
      .border({ width: 0.5, color: this.palette.line })
      .margin({ left: 16, right: 16 });

      Column() {
        YuyuButton({
          text: botStrings(this.strings.language).createCustomBot,
          icon: 'plus',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          enabledState: this.primaryConnectedHost() !== undefined,
          onTap: (): void => this.openNewBot(''),
        });
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 16 });

      if (this.installedChannels().length > 0) {
        this.ChannelsSection(true);
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center);
  }

  @Builder
  private ChannelsSection(setupOnly: boolean) {
    Column({ space: 0 }) {
      Row({ space: 6 }) {
        Text(botStrings(this.strings.language).channelPlugins)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3);
        if (this.installedChannels().length > 0) {
          Text(`${this.installedChannels().length}`)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.faint);
        }
        Blank();
        Text(setupOnly ? botStrings(this.strings.language).connectAnytime : botStrings(this.strings.language).tapToConfigure)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.faint);
      }
      .width('100%')
      .padding({ left: 20, right: 20, top: 20, bottom: 8 });

      if (this.installedChannels().length === 0) {
        Column({ space: 8 }) {
          Text(botStrings(this.strings.language).noChannelPlugins)
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(botStrings(this.strings.language).noChannelPluginsBody)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
          if (this.onOpenMarketplace !== undefined) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'marketplace', iconSize: 14, tint: this.palette.control });
              Text(botStrings(this.strings.language).openMarketplacePlugins)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.control);
              YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.control });
            }
            .padding({ left: 11, right: 11, top: 7, bottom: 7 })
            .borderRadius(10)
            .backgroundColor(this.palette.controlTint)
            .onClick((): void => {
              const hosts = this.targetHosts();
              const hid = this.store.selectedHostId ?? hosts[0]?.id ?? this.store.hosts[0]?.id ?? '';
              if (this.onOpenMarketplace !== undefined) {
                this.onOpenMarketplace(hid);
              }
            });
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(14)
        .backgroundColor(this.palette.card)
        .borderRadius(18)
        .border({ width: 0.5, color: this.palette.line })
        .margin({ left: 16, right: 16 });
      } else {
        Column() {
          BotChannelsGroupCard({
            store: this.store,
            channels: this.installedChannels(),
            showHostName: this.targetHosts().length > 1,
            setupOnly,
            palette: this.palette,
            lang: this.strings.language,
            isDark: this.isDark,
            onSelect: (ch: BotChannelView): void => {
              this.selectedChannel = ch;
              this.channelOpen = true;
            },
          });
        }
        .padding({ left: 16, right: 16 });
      }
    }
    .width('100%');
  }

  @Builder
  private PickExistingPersonalMenu() {
    Menu() {
      ForEach(
        orderBotsWithPersonalFirst(
          this.orderedBots().filter((b: BotView): boolean =>
            this.store.hostSupportsPersonalAgent(b.hostId) && this.store.isHostConnected(b.hostId)),
          this.store.personalBotIdMap(),
          this.store.personalAgentSupportedHostSet(),
        ),
        (bot: BotView) => {
          MenuItem({ content: bot.name })
            .onClick((): void => { void this.togglePersonalBot(bot); });
        },
        (b: BotView): string => `pick-pa-${b.hostId}/${b.id}`,
      );
    }
  }

  @Builder
  private PersonalSetupCard() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'sparkles', iconSize: 16, tint: this.palette.control });
        }
        .width(34)
        .height(34)
        .borderRadius(10)
        .backgroundColor(this.palette.controlTint);

        Column({ space: 2 }) {
          Text(personalAgentCopy(this.strings.language).assistantSetupTitle)
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          Text(personalAgentCopy(this.strings.language).assistantSetupBody)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      Row({ space: 8 }) {
        if (this.orderedBots().some((b: BotView): boolean =>
          this.store.hostSupportsPersonalAgent(b.hostId) && this.store.isHostConnected(b.hostId))) {
          Button(personalAgentCopy(this.strings.language).assistantSetupPickExisting, { type: ButtonType.Normal })
            .layoutWeight(1)
            .height(36)
            .borderRadius(10)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint)
            .bindMenu(this.PickExistingPersonalMenu);
        }
        Button(personalAgentCopy(this.strings.language).assistantSetupCreateNew, { type: ButtonType.Normal })
          .layoutWeight(1)
          .height(36)
          .borderRadius(10)
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => this.openCreatePersonalAssistant());
      }
      .width('100%');
    }
    .width('100%')
    .padding(14)
    .backgroundColor(this.palette.card)
    .borderRadius(16)
    .border({ width: 0.5, color: this.palette.line });
  }

  @Builder
  private OfflineShareQueueBanner() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'clock', iconSize: 15, tint: this.palette.warning });
        Text(this.scopedOfflineShares().length === 1
          ? personalAgentCopy(this.strings.language).shareOfflineQueueBannerOne
          : personalAgentCopy(this.strings.language).shareOfflineQueueBannerMany.replace(
            '{n}',
            String(this.scopedOfflineShares().length),
          ))
          .fontSize(scaledFont(13, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.warning)
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      ForEach(this.scopedOfflineShares(), (item: QueuedBotShare) => {
        Row({ space: 8 }) {
          Column({ space: 1 }) {
            Text(`${item.botName} · ${item.previewTitle}`)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            if (item.error !== undefined && item.error.length > 0) {
              Text(item.error)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.palette.danger)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          if (item.status === 'failed' && this.store.isHostConnected(item.hostId)) {
            Text(personalAgentCopy(this.strings.language).shareOfflineQueueRetry)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .padding({ left: 8, right: 8, top: 4, bottom: 4 })
              .borderRadius(8)
              .backgroundColor(this.palette.controlTint)
              .onClick((): void => { void this.store.retryOfflineBotShare(item.id); });
          }

          Text(personalAgentCopy(this.strings.language).shareOfflineQueueCancel)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 6, right: 6, top: 4, bottom: 4 })
            .onClick((): void => this.store.cancelOfflineBotShare(item.id));
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }, (s: QueuedBotShare): string => `${s.id}:${s.status}:${s.error ?? ''}`);
    }
    .width('100%')
    .padding(12)
    .backgroundColor(this.palette.warningTint)
    .borderRadius(14)
    .border({ width: 0.5, color: this.palette.warning });
  }

  @Builder
  private ChannelConfigSheetBuilder() {
    if (this.selectedChannel !== undefined) {
      BotChannelConfigSheet({
        store: this.store,
        channel: this.selectedChannel,
        palette: this.palette,
        lang: this.strings.language,
        isDark: this.isDark,
        onClose: (): void => { this.channelOpen = false; },
        onOpenHostPlugins: this.onOpenHostPlugins,
      });
    }
  }

  build() {
    Stack() {
      Refresh({ refreshing: $$this.refreshing }) {
      List({ scroller: this.scroller }) {
        if (this.orderedBots().length === 0) {
          ListItem() {
            this.EmptyOnboarding();
          }
        } else {
          ListItem() {
            this.HelloHeader();
          }

          if (this.scopedOfflineShares().length > 0) {
            ListItem() {
              Column() {
                this.OfflineShareQueueBanner();
              }
              .padding({ left: 16, right: 16, bottom: 8 });
            }
          }

          if (this.waitingItems().length > 0) {
            ListItem() {
              Column() {
                BotNeedsApprovalCard({
                  store: this.store,
                  items: this.waitingItems(),
                  palette: this.palette,
                  lang: this.strings.language,
                  isDark: this.isDark,
                  onOpenSession: (fid: string): void => this.onOpenSession(fid),
                });
              }
              .padding({ left: 16, right: 16, top: 4, bottom: 8 });
            }
          }

          // Row 1: Designated Personal Agent Bot(s) when host advertises `personal-agent-v1`.
          if (this.personalBots().length > 0) {
            ForEach(this.personalBots(), (bot: BotView, idx: number) => {
              ListItem() {
                Column({ space: 0 }) {
                  if (idx > 0) {
                    Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 76, right: 20 });
                  }
                  BotCompactRow({
                    store: this.store,
                    bot,
                    showFolderIcon: true,
                    showEditActions: true,
                    isPinned: false,
                    showPinAction: false,
                    isPersonalAssistant: true,
                    supportsPersonalAgent: this.store.hostSupportsPersonalAgent(bot.hostId),
                    palette: this.palette,
                    strings: this.strings,
                    isDark: this.isDark,
                    ownerTab: 1,
                    onOpen: (): void => this.onOpenBot(bot.hostId, bot.id),
                    onEdit: (): void => this.openEditBot(bot),
                    onEditProjects: (): void => this.onOpenBotSettings(bot.hostId, bot.id, 'access'),
                    onTogglePin: (): void => this.togglePin(bot),
                    onTogglePersonal: (): void => { void this.togglePersonalBot(bot); },
                  });
                }
              }
              .swipeAction({
                end: { builder: (): void => this.SwipePauseAction(bot) },
              });
            }, (b: BotView): string => `pa-${b.hostId}/${b.id}:${b.updatedAt}:${b.status}:${b.needsYouCount}:${b.activeCount}:${b.paused}:${this.store.personalAgentRevision}`);
          } else if (this.shouldShowPersonalSetupCard()) {
            ListItem() {
              Column() {
                this.PersonalSetupCard();
              }
              .padding({ left: 16, right: 16, top: 4, bottom: 8 });
            }
          }

          if (this.pinnedBots().length > 0) {
            ListItem() {
              Row({ space: 6 }) {
                YuyuIcon({ icon: 'pin', iconSize: 12, tint: this.palette.ink3 });
                Text(botV2Strings(this.strings.language).pinnedSection)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Text(`${this.pinnedBots().length}`)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.faint);
              }
              .width('100%')
              .padding({ left: 20, right: 20, top: 10, bottom: 4 })
              .alignItems(VerticalAlign.Center);
            }

            ForEach(this.pinnedBots(), (bot: BotView, idx: number) => {
              ListItem() {
                Column({ space: 0 }) {
                  if (idx > 0) {
                    Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 76, right: 20 });
                  }
                  BotCompactRow({
                    store: this.store,
                    bot,
                    showFolderIcon: true,
                    showEditActions: true,
                    isPinned: true,
                    showPinAction: true,
                    isPersonalAssistant: false,
                    supportsPersonalAgent: this.store.hostSupportsPersonalAgent(bot.hostId),
                    palette: this.palette,
                    strings: this.strings,
                    isDark: this.isDark,
                    ownerTab: 1,
                    onOpen: (): void => this.onOpenBot(bot.hostId, bot.id),
                    onEdit: (): void => this.openEditBot(bot),
                    onEditProjects: (): void => this.onOpenBotSettings(bot.hostId, bot.id, 'access'),
                    onTogglePin: (): void => this.togglePin(bot),
                    onTogglePersonal: (): void => { void this.togglePersonalBot(bot); },
                  });
                }
              }
              .swipeAction({
                start: { builder: (): void => this.SwipePinAction(bot) },
                end: { builder: (): void => this.SwipePauseAction(bot) },
              });
            }, (b: BotView): string => `pin-${b.hostId}/${b.id}:${b.updatedAt}:${b.status}:${b.needsYouCount}:${b.activeCount}:${b.paused}`);
          }

          if (this.sortMode === 'status' && this.activeBots().length > 0) {
            ListItem() {
              Row({ space: 6 }) {
                Text(botStrings(this.strings.language).activeNow)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Text(`${this.activeBots().length}`)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.faint);
                Blank();
                Text(`${botStrings(this.strings.language).liveAcrossComputers} ${botPlural(this.liveHostsCount(), 'computer', 'computers', this.strings.language, '台电脑')}`)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.faint);
              }
              .width('100%')
              .padding({ left: 20, right: 20, top: 12, bottom: 4 });
            }

            ForEach(this.activeBots(), (bot: BotView, idx: number) => {
              ListItem() {
                Column({ space: 0 }) {
                  if (idx > 0) {
                    Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 76, right: 20 });
                  }
                  BotCompactRow({
                    store: this.store,
                    bot,
                    showFolderIcon: true,
                    showEditActions: true,
                    isPinned: false,
                    showPinAction: true,
                    isPersonalAssistant: false,
                    supportsPersonalAgent: this.store.hostSupportsPersonalAgent(bot.hostId),
                    palette: this.palette,
                    strings: this.strings,
                    isDark: this.isDark,
                    ownerTab: 1,
                    onOpen: (): void => this.onOpenBot(bot.hostId, bot.id),
                    onEdit: (): void => this.openEditBot(bot),
                    onEditProjects: (): void => this.onOpenBotSettings(bot.hostId, bot.id, 'access'),
                    onTogglePin: (): void => this.togglePin(bot),
                    onTogglePersonal: (): void => { void this.togglePersonalBot(bot); },
                  });
                }
              }
              .swipeAction({
                start: { builder: (): void => this.SwipePinAction(bot) },
                end: { builder: (): void => this.SwipePauseAction(bot) },
              });
            }, (b: BotView): string => `${b.hostId}/${b.id}:${b.updatedAt}:${b.status}:${b.needsYouCount}:${b.activeCount}:${b.paused}`);

            if (this.quietBots().length > 0) {
              ListItem() {
                Row({ space: 6 }) {
                  Text(botStrings(this.strings.language).quiet)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink3);
                  Text(`${this.quietBots().length}`)
                    .fontSize(scaledFont(13, this.store.textSizeIndex))
                    .fontColor(this.palette.faint);
                }
                .width('100%')
                .padding({ left: 20, right: 20, top: 14, bottom: 4 });
              }

              ForEach(this.quietBots(), (bot: BotView, idx: number) => {
                ListItem() {
                  Column({ space: 0 }) {
                    if (idx > 0) {
                      Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 76, right: 20 });
                    }
                    BotCompactRow({
                      store: this.store,
                      bot,
                      showFolderIcon: true,
                      showEditActions: true,
                      isPinned: false,
                      showPinAction: true,
                      palette: this.palette,
                      strings: this.strings,
                      isDark: this.isDark,
                      ownerTab: 1,
                      onOpen: (): void => this.onOpenBot(bot.hostId, bot.id),
                      onEdit: (): void => this.openEditBot(bot),
                      onEditProjects: (): void => this.onOpenBotSettings(bot.hostId, bot.id, 'access'),
                      onTogglePin: (): void => this.togglePin(bot),
                    });
                  }
                }
                .swipeAction({
                  start: { builder: (): void => this.SwipePinAction(bot) },
                  end: { builder: (): void => this.SwipePauseAction(bot) },
                });
              }, (b: BotView): string => `${b.hostId}/${b.id}:${b.updatedAt}:${b.status}:${b.paused}`);
            }
          } else if (this.unpinnedBots().length > 0) {
            ListItem() {
              Row({ space: 6 }) {
                Text(botStrings(this.strings.language).yourBots)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Text(`${this.unpinnedBots().length}`)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.faint);
                Blank();
                Text(botStrings(this.strings.language).swipeToPause)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.faint);
              }
              .width('100%')
              .padding({ left: 20, right: 20, top: 10, bottom: 4 });
            }

            ForEach(this.unpinnedBots(), (bot: BotView, idx: number) => {
              ListItem() {
                Column({ space: 0 }) {
                  if (idx > 0) {
                    Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 76, right: 20 });
                  }
                  BotCompactRow({
                    store: this.store,
                    bot,
                    showFolderIcon: true,
                    showEditActions: true,
                    isPinned: false,
                    showPinAction: true,
                    isPersonalAssistant: false,
                    supportsPersonalAgent: this.store.hostSupportsPersonalAgent(bot.hostId),
                    palette: this.palette,
                    strings: this.strings,
                    isDark: this.isDark,
                    ownerTab: 1,
                    onOpen: (): void => this.onOpenBot(bot.hostId, bot.id),
                    onEdit: (): void => this.openEditBot(bot),
                    onEditProjects: (): void => this.onOpenBotSettings(bot.hostId, bot.id, 'access'),
                    onTogglePin: (): void => this.togglePin(bot),
                    onTogglePersonal: (): void => { void this.togglePersonalBot(bot); },
                  });
                }
              }
              .swipeAction({
                start: { builder: (): void => this.SwipePinAction(bot) },
                end: { builder: (): void => this.SwipePauseAction(bot) },
              });
            }, (b: BotView): string => `${b.hostId}/${b.id}:${b.updatedAt}:${b.status}:${b.paused}`);
          }

          if (this.targetHosts().length > 0) {
            ListItem() {
              this.ChannelsSection(false);
            }
          }
        }
      }
      .width('100%')
      .height('100%')
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring)
      .contentEndOffset(this.bottomSpace)
      .backgroundColor(this.palette.app)
      .onDidScroll((scrollOffset: number): void => {
        this.onDockScroll(scrollOffset, this.scroller.currentOffset().yOffset <= 1);
      })
      .onReachStart((): void => {
        this.onDockScroll(0, true);
      });
    }
      .onRefreshing((): void => {
        void this.doRefresh();
      })
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.app);

      Column().width(0).height(0).hitTestBehavior(HitTestMode.None)
        .bindSheet($$this.channelOpen, this.ChannelConfigSheetBuilder, {
          height: SheetSize.LARGE, dragBar: true, showClose: false, backgroundColor: this.palette.desk,
        });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app);
  }
}
