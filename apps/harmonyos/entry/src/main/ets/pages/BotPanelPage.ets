// Bot A·V Full Panel Page — 1:1 port of Kettu for iOS BotPanelView.swift (PR #222):
// - Compact Bot identity header (22vp avatar + Bot name + live status subtitle).
// - Pinned top BotAVSegmentedBar (Tasks | Memory | Files) with fox-orange attention badges.
// - Contextual trailing Liquid Glass action (history -> Work record on Tasks, + on Memory, + on Files).

import { defaultBotAvatar } from '@yuyu/kit';
import type { BotView } from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage, YuyuStrings } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import type { BotPanelTab, BotSettingsTab } from '../theme/BotV2Strings';
import { scaledFont } from '../theme/Typography';
import { BotAvatarView } from '../components/BotAvatarView';
import { BotAVSegmentedBar } from '../components/BotAVComponents';
import { botStatusSubtitle } from '../components/BotBadges';
import { BotMemoryView } from '../components/BotMemoryView';
import { BotSpaceView } from '../components/BotSpaceView';
import { BotTasksView } from '../components/BotTasksView';
import { YuyuIcon } from '../components/YuyuIcon';
import { BackArrow } from '../components/BackStep';

let botPanelScreenSeq: number = 0;

@Component
export struct BotPanelPage {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop botId: string;
  @Prop @Watch('onTabPropChanged') tab: BotPanelTab = 'tasks';
  /** The job to open the tasks on; empty for none. */
  @Prop requestId: string = '';
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;

  onBack: () => void = () => {};
  onOpenSession: (fullSessionId: string, entryId?: string) => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onOpenWorkRecord: (hostId: string, botId: string) => void = () => {};
  onOpenSettings: (hostId: string, botId: string, tab: BotSettingsTab) => void = () => {};
  onOpenHostMemory: (hostId: string) => void = () => {};
  onOpenPlugin: (hostId: string, pluginId: string) => void = () => {};
  onBrowseMemoryPlugins: (hostId: string) => void = () => {};
  onOpenArtifactLink?: (rawUrl: string, hostId: string) => void;

  @State activeTab: BotPanelTab = 'tasks';
  @State memoryAddTrigger: number = 0;
  @State botMemoryWritable: boolean = true;
  @State spaceUploadTrigger: number = 0;
  private requestShown: boolean = false;
  private screenId: string = '';

  aboutToAppear(): void {
    botPanelScreenSeq += 1;
    this.screenId = `bot-panel-${botPanelScreenSeq}`;
    this.activeTab = this.tab;
    this.store.botAppear(this.hostId, this.screenId, this.botId);
  }

  aboutToDisappear(): void {
    if (this.screenId.length > 0) {
      this.store.botDisappear(this.hostId, this.screenId);
    }
  }

  onTabPropChanged(): void {
    this.activeTab = this.tab;
  }

  private lang(): AppLanguage {
    return this.strings.language;
  }

  private liveBot(): BotView | undefined {
    return this.store.botById(this.hostId, this.botId);
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private glassShadow(): ShadowOptions {
    return { radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 };
  }

  private waitingTasksCount(): number {
    const bot = this.liveBot();
    if (bot === undefined) return 0;
    return this.store.botPageWaitingCount(bot);
  }

  private memoryProposalCount(): number {
    return this.store.botMemoryProposalsFor(this.hostId, this.botId).length;
  }

  private statusLine(): string {
    const bot = this.liveBot();
    if (bot === undefined) return this.hostName();
    return botStatusSubtitle(
      bot,
      this.hostName(),
      this.hostOnline(),
      this.waitingTasksCount(),
      this.store.botPageActiveCount(bot),
      this.lang(),
    ).text;
  }

  // A required child prop can update before the enclosing branch unmounts.
  // Keep its initial value only for that teardown, never for actions.
  @Builder
  private ShowBotTasksView(initial: BotView | undefined) {
    if (initial !== undefined) {
      BotTasksView({
        store: this.store,
        hostId: this.hostId,
        bot: this.liveBot() ?? initial,
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        openRequestId: this.requestShown ? '' : this.requestId,
        onRequestShown: (): void => { this.requestShown = true; },
        onOpenSession: (fid: string): void => this.onOpenSession(fid),
        onOpenBot: (hId: string, bId: string): void => this.onOpenBot(hId, bId),
        onOpenChat: (hId: string, bId: string, cId: string): void => this.onOpenChat(hId, bId, cId),
        onOpenWorkRecord: (hId: string, bId: string): void => this.onOpenWorkRecord(hId, bId),
        onOpenArtifactLink: (rawUrl: string): void => {
          if (this.onOpenArtifactLink !== undefined) this.onOpenArtifactLink(rawUrl, this.hostId);
        },
      });
    }
  }

  @Builder
  private ShowBotMemoryView(initial: BotView | undefined) {
    if (initial !== undefined) {
      BotMemoryView({
        store: this.store,
        hostId: this.hostId,
        bot: this.liveBot() ?? initial,
        addTrigger: this.memoryAddTrigger,
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        onOpenHostMemory: (hId: string): void => this.onOpenHostMemory(hId),
        onOpenPlugin: (hId: string, pId: string): void => this.onOpenPlugin(hId, pId),
        onBrowseMemoryPlugins: (hId: string): void => this.onBrowseMemoryPlugins(hId),
        onOpenSession: (fid: string, entryId: string): void => this.onOpenSession(fid, entryId),
        onWriteCapabilityChanged: (canWrite: boolean): void => { this.botMemoryWritable = canWrite; },
        onOpenArtifactLink: (rawUrl: string): void => {
          if (this.onOpenArtifactLink !== undefined) this.onOpenArtifactLink(rawUrl, this.hostId);
        },
      });
    }
  }

  @Builder
  private ShowBotSpaceView(initial: BotView | undefined) {
    if (initial !== undefined) {
      BotSpaceView({
        store: this.store,
        hostId: this.hostId,
        bot: this.liveBot() ?? initial,
        uploadTrigger: this.spaceUploadTrigger,
        palette: this.palette,
        lang: this.lang(),
        isDark: this.isDark,
        onOpenArtifactLink: (rawUrl: string): void => {
          if (this.onOpenArtifactLink !== undefined) this.onOpenArtifactLink(rawUrl, this.hostId);
        },
      });
    }
  }

  build() {
    Column({ space: 0 }) {
      // Top bar: Back + compact Bot identity + contextual action + Settings
      Row({ space: 8 }) {
        Stack({ alignContent: Alignment.Center }) {
          Column()
            .width(38)
            .height(38)
            .borderRadius(19)
            .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
              policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
              colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
              inactiveColor: this.palette.card,
            });
          BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.onBack() });
        }
        .width(38)
        .height(38)
        .borderRadius(19)
        .border({ width: 0.5, color: this.glassBorder() })
        .shadow(this.glassShadow())
        .responseRegion({ x: -5, y: -5, width: 48, height: 48 })
        .accessibilityGroup(true)
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.strings.back)
        .onClick((): void => this.onBack());

        if (this.liveBot() !== undefined) {
          Row({ space: 8 }) {
            BotAvatarView({
              avatar: this.liveBot()?.avatar ?? defaultBotAvatar(),
              avatarSize: 22,
              fallbackName: this.liveBot()?.name ?? '',
              botHostId: this.hostId,
              botId: this.botId,
              botUpdatedAt: this.liveBot()?.updatedAt ?? 0,
              customImageUrl: this.store.botAvatarUrl(this.hostId, this.botId),
              palette: this.palette,
              isDark: this.isDark,
              quiet: true,
              reduceMotion: this.store.reduceMotion,
            });
            Column({ space: 1 }) {
              Text(this.liveBot()?.name ?? '')
                .fontSize(scaledFont(15.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(this.statusLine())
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
          }
          .layoutWeight(1)
          .alignItems(VerticalAlign.Center);

          if (this.activeTab === 'tasks') {
            Stack({ alignContent: Alignment.Center }) {
              Column()
                .width(36)
                .height(36)
                .borderRadius(18)
                .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
                  policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                  colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                  inactiveColor: this.palette.card,
                });
              YuyuIcon({ icon: 'history', iconSize: 16, tint: this.palette.ink })
                .accessibilityLevel('no-hide-descendants');
            }
            .width(36)
            .height(36)
            .borderRadius(18)
            .border({ width: 0.5, color: this.glassBorder() })
            .shadow(this.glassShadow())
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(botStrings(this.strings.language).tabWork)
            .onClick((): void => this.onOpenWorkRecord(this.hostId, this.botId));
          } else if (this.activeTab === 'memory') {
            if (this.botMemoryWritable) {
              Stack({ alignContent: Alignment.Center }) {
                Column()
                  .width(36)
                  .height(36)
                  .borderRadius(18)
                  .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
                    policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                    colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                    inactiveColor: this.palette.card,
                  });
                YuyuIcon({ icon: 'plus', iconSize: 17, tint: this.palette.ink })
                  .accessibilityLevel('no-hide-descendants');
              }
              .width(36)
              .height(36)
              .borderRadius(18)
              .border({ width: 0.5, color: this.glassBorder() })
              .shadow(this.glassShadow())
              .opacity(this.hostOnline() ? 1 : 0.45)
              .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
              .accessibilityRole(AccessibilityRoleType.BUTTON)
              .accessibilityText(botStrings(this.strings.language).add)
              .onClick((): void => { if (this.hostOnline() && this.botMemoryWritable) this.memoryAddTrigger += 1; });
            }
          } else {
            Stack({ alignContent: Alignment.Center }) {
              Column()
                .width(36)
                .height(36)
                .borderRadius(18)
                .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
                  policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                  colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                  inactiveColor: this.palette.card,
                });
              YuyuIcon({ icon: 'plus', iconSize: 17, tint: this.palette.ink })
                .accessibilityLevel('no-hide-descendants');
            }
            .width(36)
            .height(36)
            .borderRadius(18)
            .border({ width: 0.5, color: this.glassBorder() })
            .shadow(this.glassShadow())
            .opacity(this.hostOnline() ? 1 : 0.45)
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(botStrings(this.strings.language).add)
            .onClick((): void => { if (this.hostOnline()) this.spaceUploadTrigger += 1; });
          }

          Stack({ alignContent: Alignment.Center }) {
            Column()
              .width(36)
              .height(36)
              .borderRadius(18)
              .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
                policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
                colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
                inactiveColor: this.palette.card,
              });
            YuyuIcon({ icon: 'settings', iconSize: 16, tint: this.palette.ink })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(36)
          .height(36)
          .borderRadius(18)
          .border({ width: 0.5, color: this.glassBorder() })
          .shadow(this.glassShadow())
          .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.strings.navSettings)
          .onClick((): void => this.onOpenSettings(this.hostId, this.botId, 'brain'));
        } else {
          Blank();
        }
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: Math.max(10, this.topInset + 6), bottom: 8 })
      .alignItems(VerticalAlign.Center);

      // Pinned Tasks | Memory | Files segmented bar
      if (this.liveBot() !== undefined) {
        Column() {
          BotAVSegmentedBar({
            selected: this.activeTab,
            tasksWaitingCount: this.waitingTasksCount(),
            memoryProposalCount: this.memoryProposalCount(),
            palette: this.palette,
            lang: this.lang(),
            textSizeIndex: this.store.textSizeIndex,
            onSelect: (next: BotPanelTab): void => { this.activeTab = next; },
          });
        }
        .width('100%')
        .padding({ left: 14, right: 14, bottom: 6 });
      }

      if (this.liveBot() === undefined) {
        Column({ space: 8 }) {
          YuyuIcon({ icon: 'bot', iconSize: 36, tint: this.palette.ink3 });
          Text(botStrings(this.lang()).botNotFound)
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
        }
        .layoutWeight(1)
        .width('100%')
        .justifyContent(FlexAlign.Center);
      } else if (this.activeTab === 'tasks') {
        Column() {
          this.ShowBotTasksView(this.liveBot());
        }
        .layoutWeight(1)
        .width('100%');
      } else if (this.activeTab === 'memory') {
        Column() {
          this.ShowBotMemoryView(this.liveBot());
        }
        .layoutWeight(1)
        .width('100%');
      } else {
        Column() {
          this.ShowBotSpaceView(this.liveBot());
        }
        .layoutWeight(1)
        .width('100%');
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
