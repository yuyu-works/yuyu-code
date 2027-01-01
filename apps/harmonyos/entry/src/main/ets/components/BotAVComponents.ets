// Bots A·V Redesign shared components — 1:1 port of Kettu for iOS BotAVComponents.swift (PR #222):
// - BotAVProfileHeader: Desktop-style Bot identity, live status line, and ROLE.md first sentence.
// - BotAVSegmentedBar: Tasks | Memory | Files segmented bar with fox-orange attention badges.
// - BotAVSegmentPreview: Inline top-items preview card + "All ›" drill-in for Tasks, Memory, and Files.
// - BotStatusCapsuleButton: Liquid Glass chat top-right status capsule (Offline / Paused / Waiting / Working / Idle).
// - BotChatSwitcherSheet: Chat title switcher sheet with Chats, Channels, New chat, Archived, and This chat actions.
// - BotArchivedChatsView: Dedicated searchable archived chats modal with Restore and Delete.
// - BotColumnSheet: Large chat-side overview drawer mirroring BotPage's Profile + Segmented Preview + Work record.

import {
  allBotChats,
  archivedChatCount,
  botChannelTitle,
  botMemoryScope,
  botRequestAwaitsDeliveryAction,
  botSpaceTotalFileCount,
  botTodayCount,
  buildBotTaskSections,
  canWriteMemoryLayer,
  defaultBotChat,
  emptyBotSpaceList,
  isBotDefaultChat,
  isMemoryLayerDegraded,
  isMemoryLayerExternal,
  localStartOfDayMs,
  memoryBackendDisplayName,
  memoryBackendPluginId,
  resolveMemoryLayerStatus,
  visibleText,
} from '@yuyu/kit';
import type {
  BotChannelReplyWait,
  BotChannelView,
  BotChat,
  BotGrantAsk,
  BotHandoffView,
  BotMemoryProposal,
  BotRequest,
  BotSpaceList,
  BotTaskSections,
  BotView,
  BotWorkspaceEntry,
  MemoryEntry,
  MemoryLayerBackendStatus,
  MemoryOverview,
  SessionSummary,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import { loadStoredStringPref, writeAppearancePref } from '../state/AppearancePrefs';
import { botHandoffAskedIn, botHandoffTodayCount, isBotHandoffCutOff, prioritizeBotChats } from '../state/BotHelpers';
import type { BotHandoffTasks } from '../state/BotHelpers';
import { botActionFailedLead, botPauseActionKey } from '../state/BotActionFeedback';
import { formatBotCount } from '../state/BotCountText';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { botStrings } from '../theme/BotStrings';
import { sessionStrings } from '../theme/SessionStrings';
import {
  botChatDisplayTitle,
  botV2Strings,
  byteSizeText,
  relativeTimeText,
  shortRowTimeText,
} from '../theme/BotV2Strings';
import type { BotPanelTab, BotSettingsTab } from '../theme/BotV2Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { BackgroundDots } from './BackgroundWait';
import { BotAvatarView } from './BotAvatarView';
import {
  BotSourceBadge,
  botRoleFirstSentence,
  botStatusSubtitle,
} from './BotBadges';
import type { BotAVStatusInfo } from './BotBadges';
import { botRemovalTitle } from '../yuyu/YuyuBotRemovalText';
import { YuyuIcon } from './YuyuIcon';
import { MemorySourcePill, memoryStateSuffix } from './MemoryProviderParts';
import { TurnDots } from './TurnDots';
import { botWorkMetaText } from '../yuyu/YuyuBotStatus';
import { personalAgentCopy } from '../yuyu/YuyuPersonalAgentText';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { Scrim } from './Scrim';

const BOT_COLUMN_LAST_SEGMENT_KEY: string = 'botColumnLastSegment';

export function isBotFileNewToday(updatedAt: number): boolean {
  if (updatedAt <= 0) return false;
  return updatedAt >= localStartOfDayMs(Date.now());
}

// MARK: 1. Desktop-style Bot Profile Header

@Component
export struct BotAVProfileHeader {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop compact: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop spendText: string = '';
  @Prop spendMissingText: string = '';

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private waitingCount(): number {
    return this.store.botPageWaitingCount(this.bot);
  }

  private activeCount(): number {
    return this.store.botPageActiveCount(this.bot);
  }

  private statusInfo(): BotAVStatusInfo {
    return botStatusSubtitle(
      this.bot,
      this.hostName(),
      this.hostOnline(),
      this.waitingCount(),
      this.activeCount(),
      this.lang,
    );
  }

  private roleSentence(): string {
    return botRoleFirstSentence(this.bot);
  }

  private statusInk(kind: string): string {
    switch (kind) {
      case 'offline': return this.palette.warning;
      case 'paused': return this.palette.warning;
      case 'waiting': return this.palette.att;
      case 'working': return this.palette.att;
      default: return this.palette.ink3;
    }
  }

  build() {
    Column({ space: this.compact ? 8 : 10 }) {
      Row({ space: this.compact ? 12 : 14 }) {
        Column() {
          BotAvatarView({
            avatar: this.bot.avatar,
            avatarSize: this.compact ? 54 : 64,
            status: this.waitingCount() > 0 ? 'needs_you' : this.bot.status,
            fallbackName: this.bot.name,
            ground: this.palette.desk,
            botHostId: this.hostId,
            botId: this.bot.id,
            botUpdatedAt: this.bot.updatedAt,
            customImageUrl: this.store.botAvatarUrl(this.hostId, this.bot.id),
            palette: this.palette,
            isDark: this.isDark,
            interactive: true,
            reduceMotion: this.store.reduceMotion,
          });
        }
        .grayscale(this.bot.paused ? 0.85 : 0);

        Column({ space: 4 }) {
          Row({ space: 6 }) {
            Text(this.bot.name)
              .fontSize(scaledFont(this.compact ? 18 : 20, this.store.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .flexShrink(1);
            if (this.bot.handle.length > 0) {
              Text(`@${this.bot.handle}`)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Bottom);

          Row({ space: 6 }) {
            if (this.statusInfo().kind === 'working') {
              TurnDots({
                phase: 'chase',
                color: this.palette.fox,
                dotGridSize: 10,
                reduceMotion: this.store.reduceMotion,
              });
            } else if (this.statusInfo().kind === 'offline') {
              YuyuIcon({ icon: 'wifi-off', iconSize: 12, tint: this.palette.warning });
            } else if (this.statusInfo().kind === 'paused') {
              YuyuIcon({ icon: 'pause', iconSize: 11, tint: this.palette.warning });
            }

            if (this.statusInfo().kind === 'waiting' || this.statusInfo().kind === 'idle') {
              Text(this.statusInfo().text)
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.statusInk(this.statusInfo().kind))
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                .borderRadius(999)
                .backgroundColor(this.statusInfo().kind === 'waiting'
                  ? this.palette.attTint : this.palette.subtle);
            } else {
              Text(this.statusInfo().text)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(this.statusInfo().kind === 'working'
                  ? FontWeight.Medium : FontWeight.Normal)
                .fontColor(this.statusInk(this.statusInfo().kind))
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1);
            }
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.roleSentence().length > 0) {
        Text(this.roleSentence())
          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .maxLines(this.compact ? 2 : 3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%');
      }

      if (this.spendText.length > 0 || this.spendMissingText.length > 0) {
        Column({ space: 3 }) {
          if (this.spendText.length > 0) {
            Text(this.spendText)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
          }
          if (this.spendMissingText.length > 0) {
            Text(this.spendMissingText)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .width('100%');
          }
        }
        .width('100%');
      }
    }
    .width('100%')
    .padding({ left: 2, right: 2, top: this.compact ? 16 : 20, bottom: 2 });
  }
}

// MARK: 2. Tasks | Memory | Files Segmented Bar

@Component
export struct BotAVSegmentedBar {
  @Prop selected: BotPanelTab = 'tasks';
  @Prop tasksWaitingCount: number = 0;
  @Prop memoryProposalCount: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  /** Whether the terminals of the chat can be opened from here, on a page of their own. */
  @Prop showTerminal: boolean = false;
  onSelect: (tab: BotPanelTab) => void = () => {};
  onOpenTerminal: () => void = () => {};

  private labelFor(tab: BotPanelTab): string {
    const s = botV2Strings(this.lang);
    if (tab === 'memory') return s.memory;
    if (tab === 'space') return s.filesTab;
    return s.tasks;
  }

  private badgeCountFor(tab: BotPanelTab): number {
    if (tab === 'tasks') return this.tasksWaitingCount;
    if (tab === 'memory') return this.memoryProposalCount;
    return 0;
  }

  @Builder
  private SegmentItem(tab: BotPanelTab) {
    Row({ space: 5 }) {
      Text(this.labelFor(tab))
        .fontSize(scaledFont(13, this.textSizeIndex))
        .fontWeight(this.selected === tab ? FontWeight.Medium : FontWeight.Normal)
        .fontColor(this.selected === tab ? this.palette.ink : this.palette.ink3)
        .maxLines(1);

      if (this.badgeCountFor(tab) > 0) {
        Text(String(this.badgeCountFor(tab)))
          .fontSize(scaledFont(10.5, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor('#FFFFFF')
          .padding({ left: 5, right: 5 })
          .constraintSize({ minWidth: 17, minHeight: 17 })
          .textAlign(TextAlign.Center)
          .backgroundColor(this.palette.fox)
          .borderRadius(999);
      }
    }
    .layoutWeight(1)
    .height(34)
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .backgroundColor(this.selected === tab ? this.palette.card : Color.Transparent)
    .borderRadius(10)
    .border({
      width: this.selected === tab ? 0.5 : 0,
      color: this.selected === tab ? this.palette.lineSubtle : Color.Transparent,
    })
    .shadow(this.selected === tab
      ? { radius: 4, color: '#14000000', offsetY: 1 }
      : { radius: 0, color: '#00000000', offsetY: 0 })
    .onClick((): void => this.onSelect(tab));
  }

  build() {
    // Render the 3 fixed tabs as explicit static children so ArkUI V1 updates selection
    // and badge styles in-place instead of tearing down and recreating Row nodes on switch.
    Row({ space: 3 }) {
      this.SegmentItem('tasks');
      this.SegmentItem('memory');
      this.SegmentItem('space');
      if (this.showTerminal) {
        Row() {
          Text(botV2Strings(this.lang).terminalTab)
            .fontSize(scaledFont(13, this.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .layoutWeight(1)
        .height(34)
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .borderRadius(10)
        .onClick((): void => this.onOpenTerminal());
      }
    }
    .width('100%')
    .padding(3)
    .backgroundColor(this.palette.subtle)
    .borderRadius(12);
  }
}

// MARK: 3. Inline Segment Preview Card (Tasks / Memory / Files + "All ›")

@Component
export struct BotAVSegmentPreview {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop selected: BotPanelTab = 'tasks';
  @Prop memoryOverview: MemoryOverview | null = null;
  @Prop memoryEntries: MemoryEntry[] = [];
  @Prop space: BotSpaceList = emptyBotSpaceList('');
  @Prop spaceLoaded: boolean = false;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  @State busyProposalId: string = '';

  onOpenAll: (tab: BotPanelTab) => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenChat: (hostId: string, botId: string, chatId: string) => void = () => {};
  onInspectRequest: (req: BotRequest) => void = () => {};
  onOpenPausedCalls: () => void = () => {};
  onOpenMemoryEntry: (entry: MemoryEntry) => void = () => {};
  onAddMemory: () => void = () => {};
  onOpenFile: (entry: BotWorkspaceEntry) => void = () => {};
  onReloadMemory: () => void = () => {};
  onOpenPlugin: (hostId: string, pluginId: string) => void = () => {};
  onBrowseMemoryPlugins: (hostId: string) => void = () => {};

  private botMemoryStatus(): MemoryLayerBackendStatus {
    return resolveMemoryLayerStatus(this.memoryOverview, 'bot');
  }

  private botMemoryProviderName(): string {
    return memoryBackendDisplayName(
      this.botMemoryStatus().backendId,
      this.memoryOverview?.availableBackends,
      hostAdminStrings(this.lang).memoryProviderBuiltinOption,
    );
  }

  private openBotMemoryPlugin(): void {
    const pId = memoryBackendPluginId(
      this.botMemoryStatus().backendId,
      this.memoryOverview?.availableBackends,
    );
    if (pId !== null && pId.length > 0) {
      this.onOpenPlugin(this.hostId, pId);
    } else {
      this.onBrowseMemoryPlugins(this.hostId);
    }
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private requests(): BotRequest[] {
    return this.store.requestsForBot(this.hostId, this.bot.id);
  }

  private taskSections(): BotTaskSections {
    return buildBotTaskSections(this.requests());
  }

  private handoffs(): BotHandoffTasks {
    return this.store.botHandoffTasks(this.bot);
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

  private grantAsks(): BotGrantAsk[] {
    return this.bot.grantAsks ?? [];
  }

  private channelReplies(): BotChannelReplyWait[] {
    return this.bot.channelReplies ?? [];
  }

  private proposals(): BotMemoryProposal[] {
    return this.store.botMemoryProposalsFor(this.hostId, this.bot.id);
  }

  private async answerProposal(prop: BotMemoryProposal, remember: boolean): Promise<void> {
    if (!this.hostOnline() || this.busyProposalId.length > 0 || remember) return;
    this.busyProposalId = prop.id;
    try {
      await this.store.runBotAction(
        `bot:proposal:${this.hostId}/${this.bot.id}/${prop.id}`,
        botActionFailedLead('bot_answer_request', this.lang),
        this.lang,
        async (): Promise<void> => {
          await this.store.answerBotMemoryProposal(this.hostId, this.bot.id, prop.sessionId, prop.entryId, remember);
        },
        (): void => {
          if (remember) {
            this.onReloadMemory();
          }
        },
      );
    } finally {
      this.busyProposalId = '';
    }
  }

  @Builder
  private SubHeader(title: string, accent: boolean = false) {
    Text(title)
      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(accent ? this.palette.att : this.palette.ink3)
      .width('100%')
      .padding({ left: 2, top: 4, bottom: 2 });
  }

  @Builder
  private FooterAllRow(summaryText: string, tab: BotPanelTab) {
    Column({ space: 0 }) {
      Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
      Row({ space: 8 }) {
        Text(summaryText)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        Row({ space: 2 }) {
          Text(botV2Strings(this.lang).allChevron)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control);
          YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.control });
        }
      }
      .width('100%')
      .padding({ top: 10, bottom: 2 })
      .alignItems(VerticalAlign.Center)
      .onClick((): void => this.onOpenAll(tab));
    }
    .width('100%')
    .margin({ top: 6 });
  }

  /** A job another Bot has, as the rows of the group it is in look. */
  @Builder
  private HandoffRow(ho: BotHandoffView, group: 'needsYou' | 'running' | 'todayDone') {
    Row({ space: 8 }) {
      if (group === 'needsYou') {
        YuyuIcon({ icon: 'alert-circle', iconSize: 13, tint: this.palette.att });
      } else if (group === 'running') {
        TurnDots({
          phase: 'chase',
          color: this.palette.fox,
          dotGridSize: 11,
          reduceMotion: this.store.reduceMotion,
        });
      } else {
        YuyuIcon({ icon: 'check-circle', iconSize: 13, tint: this.palette.ok });
      }
      Text(ho.title)
        .fontSize(scaledFont(group === 'todayDone' ? 13 : 13.5, this.store.textSizeIndex))
        .fontWeight(group === 'todayDone' ? FontWeight.Normal : FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      Text(group === 'needsYou' && isBotHandoffCutOff(this.hostId, ho, this.store.botRequests)
        ? personalAgentCopy(this.lang).statusInterrupted : relativeTimeText(ho.endedAt ?? ho.createdAt, this.lang))
        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink3);
      if (group !== 'todayDone') {
        YuyuIcon({
          icon: 'chevron-right',
          iconSize: 11,
          tint: group === 'needsYou' ? this.palette.att : this.palette.faint,
        });
      }
    }
    .width('100%')
    .padding(group === 'needsYou'
      ? { left: 10, right: 10, top: 8, bottom: 8 }
      : (group === 'running' ? { left: 8, right: 8, top: 7, bottom: 7 } : { left: 4, right: 4, top: 5, bottom: 5 }))
    .backgroundColor(group === 'needsYou'
      ? this.palette.attTint
      : (group === 'running' ? this.palette.subtle : Color.Transparent))
    .borderRadius(10)
    .onClick((): void => this.openHandoff(ho));
  }

  @Builder
  private TasksPreview() {
    Column({ space: 6 }) {
      if ((this.bot.pausedCalls ?? []).length > 0) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'pause', iconSize: 13, tint: this.palette.warning });
          Text(`${botV2Strings(this.lang).cameInWhilePaused} · ${(this.bot.pausedCalls ?? []).length}`)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.warning)
            .layoutWeight(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.warning });
        }
        .width('100%')
        .padding({ left: 10, right: 10, top: 8, bottom: 8 })
        .backgroundColor(this.palette.warningTint)
        .borderRadius(10)
        .onClick((): void => this.onOpenPausedCalls());
      }

      // Waiting for you (grants + channel replies + waiting requests + jobs handed out)
      if (this.grantAsks().length > 0 || this.channelReplies().length > 0 ||
        this.taskSections().needsYou.length + this.handoffs().needsYou.length > 0) {
        this.SubHeader(botV2Strings(this.lang).waitingForYou, true);

        ForEach(this.grantAsks().slice(0, 2), (ask: BotGrantAsk) => {
          Row({ space: 8 }) {
            YuyuIcon({ icon: ask.unregisterProjectOnly === true ? 'trash' : ask.ssh !== undefined ? 'server' : 'shield', iconSize: 13, tint: this.palette.att });
            Text(ask.unregisterProjectOnly === true ? botRemovalTitle(this.lang) : ask.ssh !== undefined
              ? `${botV2Strings(this.lang).sshAccessAskTitle}: ${ask.ssh.alias}`
              : (ask.projectName ?? ask.hostName))
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.att });
          }
          .width('100%')
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .backgroundColor(this.palette.attTint)
          .borderRadius(10)
          .onClick((): void => this.onOpenSession(`${this.hostId}/${ask.sessionId}`));
        }, (ask: BotGrantAsk): string => `pv-ga-${ask.id}:${ask.unregisterProjectOnly === true}:${ask.hostName}:${ask.projectName ?? ''}`);

        ForEach(this.channelReplies().slice(0, 2), (rep: BotChannelReplyWait) => {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'reply', iconSize: 13, tint: this.palette.att });
            Text(rep.chatTitle.length > 0 ? rep.chatTitle : botV2Strings(this.lang).replyAwaitingReview)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
            YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.att });
          }
          .width('100%')
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .backgroundColor(this.palette.attTint)
          .borderRadius(10)
          .onClick((): void => this.onOpenChat(this.hostId, this.bot.id, rep.chatId));
        }, (rep: BotChannelReplyWait): string => `pv-cr-${rep.id}`);

        ForEach(this.taskSections().needsYou.slice(0, 2), (req: BotRequest) => {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'alert-circle', iconSize: 13, tint: this.palette.att });
            Column({ space: 1 }) {
              Text(req.title.length > 0 ? req.title : req.projectName)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(botWorkMetaText([req.projectName, relativeTimeText(req.updatedAt, this.lang)]))
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
            if (botRequestAwaitsDeliveryAction(req)) {
              Text(botV2Strings(this.lang).deliveryReadyBadge)
                .fontSize(scaledFont(10, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.att)
                .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                .backgroundColor(this.palette.card)
                .borderRadius(999);
            }
            YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.att });
          }
          .width('100%')
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .backgroundColor(this.palette.attTint)
          .borderRadius(10)
          .onClick((): void => this.onInspectRequest(req));
        }, (req: BotRequest): string => `pv-ny-${req.id}-${req.updatedAt}`);

        ForEach(this.handoffs().needsYou.slice(0, 2), (ho: BotHandoffView) => {
          this.HandoffRow(ho, 'needsYou');
        }, (ho: BotHandoffView): string => `pv-ny-ho-${ho.id}`);
      }

      // Working (top 2)
      if (this.taskSections().running.length + this.handoffs().running.length > 0) {
        this.SubHeader(botV2Strings(this.lang).workingHeader, false);
        ForEach(this.taskSections().running.slice(0, 2), (req: BotRequest) => {
          Row({ space: 8 }) {
            TurnDots({
              phase: 'chase',
              color: this.palette.fox,
              dotGridSize: 11,
              reduceMotion: this.store.reduceMotion,
            });
            Column({ space: 1 }) {
              Text(req.title.length > 0 ? req.title : req.projectName)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(botWorkMetaText([req.projectName, req.targetHostName]))
                .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
            YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.faint });
          }
          .width('100%')
          .padding({ left: 8, right: 8, top: 7, bottom: 7 })
          .backgroundColor(this.palette.subtle)
          .borderRadius(10)
          .onClick((): void => {
            if (req.sessionId !== undefined && req.sessionId.length > 0) {
              const th = (req.targetHostId !== null && req.targetHostId !== undefined && req.targetHostId.length > 0)
                ? req.targetHostId : this.hostId;
              this.onOpenSession(`${th}/${req.sessionId}`);
            } else {
              this.onInspectRequest(req);
            }
          });
        }, (req: BotRequest): string => `pv-rn-${req.id}-${req.updatedAt}`);

        ForEach(this.handoffs().running.slice(0, Math.max(0, 2 - this.taskSections().running.length)),
          (ho: BotHandoffView) => {
            this.HandoffRow(ho, 'running');
          }, (ho: BotHandoffView): string => `pv-rn-ho-${ho.id}`);
      }

      // Idle card when nothing waiting or working
      if (this.grantAsks().length === 0 &&
          this.channelReplies().length === 0 &&
          this.taskSections().needsYou.length + this.handoffs().needsYou.length === 0 &&
          this.taskSections().running.length + this.handoffs().running.length === 0) {
        Column({ space: 3 }) {
          Text(botV2Strings(this.lang).nothingWaitingOrRunning)
            .fontSize(scaledFont(13.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink2);
          Text(botV2Strings(this.lang).giveBotJobHint.replace('{name}', this.bot.name))
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ left: 11, right: 11, top: 10, bottom: 10 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(11);
      }

      // Today (top 2)
      if (this.taskSections().todayDone.length + this.handoffs().todayDone.length > 0) {
        this.SubHeader(botV2Strings(this.lang).todayHeader, false);
        ForEach(this.taskSections().todayDone.slice(0, 2), (req: BotRequest) => {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'check-circle', iconSize: 13, tint: this.palette.ok });
            Text(req.title.length > 0 ? req.title : req.projectName)
              .fontSize(scaledFont(13, this.store.textSizeIndex))
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .layoutWeight(1);
            Text(relativeTimeText(req.endedAt ?? req.updatedAt, this.lang))
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .width('100%')
          .padding({ left: 4, right: 4, top: 5, bottom: 5 })
          .onClick((): void => this.onInspectRequest(req));
        }, (req: BotRequest): string => `pv-td-${req.id}-${req.updatedAt}`);

        ForEach(this.handoffs().todayDone.slice(0, Math.max(0, 2 - this.taskSections().todayDone.length)),
          (ho: BotHandoffView) => {
            this.HandoffRow(ho, 'todayDone');
          }, (ho: BotHandoffView): string => `pv-td-ho-${ho.id}`);
      }

      this.FooterAllRow(
        botV2Strings(this.lang).todayAndWorkingSummary
          .replace('{today}', String(botTodayCount(this.taskSections()) + botHandoffTodayCount(this.handoffs())))
          .replace('{working}', String(this.store.botPageActiveCount(this.bot))),
        'tasks',
      );
    }
    .width('100%');
  }

  @Builder
  private MemoryPreview() {
    Column({ space: 6 }) {
      if (this.proposals().length > 0) {
        this.SubHeader(botV2Strings(this.lang).waitingForYourOk, true);
        ForEach(this.proposals().slice(0, 2), (prop: BotMemoryProposal) => {
          Column({ space: 6 }) {
            Text(visibleText(prop.title))
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .width('100%');
            if (prop.description.length > 0) {
              Text(visibleText(prop.description))
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%');
            }
            Row({ space: 8 }) {
              Button(botV2Strings(this.lang).dontAction, { type: ButtonType.Normal })
                .layoutWeight(1)
                .height(32)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .borderRadius(9)
                .enabled(this.hostOnline() && this.busyProposalId.length === 0)
                .onClick((): void => { void this.answerProposal(prop, false); });
              Button(botV2Strings(this.lang).reviewAction, { type: ButtonType.Normal })
                .layoutWeight(1)
                .height(32)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.primaryInk)
                .backgroundColor(this.palette.primaryBg)
                .borderRadius(9)
                .enabled(prop.sessionId.length > 0)
                .onClick((): void => { this.onOpenSession(`${this.hostId}/${prop.sessionId}`); });
            }
            .width('100%');
          }
          .width('100%')
          .padding(10)
          .backgroundColor(this.palette.attTint)
          .borderRadius(11);
        }, (prop: BotMemoryProposal): string => `pv-mp-${prop.id}`);
      }

      Row({ space: 6 }) {
        Text(botV2Strings(this.lang).rememberedHeader)
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3);
        if (isMemoryLayerExternal(this.botMemoryStatus())) {
          MemorySourcePill({
            providerName: this.botMemoryProviderName(),
            state: this.botMemoryStatus().state,
            statusText: this.botMemoryStatus().statusText ?? '',
            palette: this.palette,
            language: this.lang,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.openBotMemoryPlugin(),
          });
        }
        Blank();
        if (this.hostOnline() && canWriteMemoryLayer(this.botMemoryStatus())) {
          Row({ space: 3 }) {
            YuyuIcon({ icon: 'plus', iconSize: 12, tint: this.palette.control });
            Text(botV2Strings(this.lang).addAction)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control);
          }
          .onClick((): void => this.onAddMemory());
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .padding({ left: 2, right: 2, top: 2 });

      if (isMemoryLayerDegraded(this.botMemoryStatus())) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 14, tint: this.palette.warning });
          Text(`${this.botMemoryProviderName()} · ${memoryStateSuffix(this.botMemoryStatus().state, hostAdminStrings(this.lang))}`)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink2)
            .maxLines(2)
            .layoutWeight(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.ink3 });
        }
        .width('100%')
        .padding({ left: 10, right: 10, top: 10, bottom: 10 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(10)
        .alignItems(VerticalAlign.Center)
        .onClick((): void => this.onOpenAll('memory'));
      } else if (this.memoryEntries.length === 0) {
        Text(botV2Strings(this.lang).noMemoryYetBody.replace('{name}', this.bot.name))
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%')
          .padding({ left: 10, right: 10, top: 10, bottom: 10 })
          .backgroundColor(this.palette.subtle)
          .borderRadius(10);
      } else {
        ForEach(this.memoryEntries.slice(0, 2), (entry: MemoryEntry) => {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'brain', iconSize: 13, tint: this.palette.ink3 });
            Column({ space: 1 }) {
              Text(entry.title)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              if (entry.description.length > 0 || entry.body.length > 0) {
                Text(entry.description.length > 0 ? entry.description : entry.body)
                  .fontSize(scaledFont(12, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
            YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.faint });
          }
          .width('100%')
          .padding({ left: 6, right: 6, top: 6, bottom: 6 })
          .borderRadius(9)
          .onClick((): void => this.onOpenMemoryEntry(entry));
        }, (entry: MemoryEntry): string => `pv-me-${entry.id}-${entry.updatedAt}`);
      }

      this.FooterAllRow(
        botV2Strings(this.lang).sharedMemoryPrecedence.replace('{name}', this.bot.name),
        'memory',
      );
    }
    .width('100%');
  }

  @Builder
  private FilePreviewRow(entry: BotWorkspaceEntry) {
    Row({ space: 8 }) {
      YuyuIcon({
        icon: entry.kind === 'folder' ? 'folder' : 'file',
        iconSize: 14,
        tint: entry.kind === 'folder' ? this.palette.folder : this.palette.ink3,
      });
      Text(entry.name)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      if (isBotFileNewToday(entry.updatedAt)) {
        Text(botV2Strings(this.lang).newBadge)
          .fontSize(scaledFont(9.5, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.primaryInk)
          .padding({ left: 5, right: 5, top: 1.5, bottom: 1.5 })
          .backgroundColor(this.palette.primaryBg)
          .borderRadius(999);
      }
      Text(byteSizeText(entry.size))
        .fontSize(scaledFont(11.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink3);
      YuyuIcon({ icon: 'chevron-right', iconSize: 11, tint: this.palette.faint });
    }
    .width('100%')
    .padding({ left: 6, right: 6, top: 6, bottom: 6 })
    .onClick((): void => this.onOpenFile(entry));
  }

  @Builder
  private FilesPreview() {
    Column({ space: 6 }) {
      if (botSpaceTotalFileCount(this.space) === 0) {
        Text(botV2Strings(this.lang).botSpaceEmptyBody.replace('{name}', this.bot.name))
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%')
          .padding({ left: 10, right: 10, top: 10, bottom: 10 })
          .backgroundColor(this.palette.subtle)
          .borderRadius(10);
      } else {
        if (this.space.notes.length > 0) {
          this.SubHeader(`${botV2Strings(this.lang).spaceNotes} · ${botV2Strings(this.lang).botWroteThese.replace('{name}', this.bot.name)}`, false);
          ForEach(this.space.notes.slice(0, 2), (entry: BotWorkspaceEntry) => {
            this.FilePreviewRow(entry);
          }, (entry: BotWorkspaceEntry): string => `pv-fn-${entry.path}-${entry.updatedAt}`);
        }
        if (this.space.inbox.length > 0) {
          this.SubHeader(`${botV2Strings(this.lang).spaceFromYou} · ${botV2Strings(this.lang).chatsAndChannelsHint}`, false);
          ForEach(this.space.inbox.slice(0, 2), (entry: BotWorkspaceEntry) => {
            this.FilePreviewRow(entry);
          }, (entry: BotWorkspaceEntry): string => `pv-fi-${entry.path}-${entry.updatedAt}`);
        }
      }

      this.FooterAllRow(
        this.spaceLoaded
          ? formatBotCount(
              botSpaceTotalFileCount(this.space),
              botV2Strings(this.lang).fileSummaryFooter,
              botV2Strings(this.lang).filesSummaryFooter,
            )
              .replace('{size}', byteSizeText(this.space.totalBytes))
              .replace('{host}', this.hostName())
          : botV2Strings(this.lang).privateFilesHint,
        'space',
      );
    }
    .width('100%');
  }

  build() {
    Column() {
      if (this.selected === 'tasks') {
        this.TasksPreview();
      } else if (this.selected === 'memory') {
        this.MemoryPreview();
      } else {
        this.FilesPreview();
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .backgroundColor(this.palette.card)
    .borderRadius(15)
    .border({ width: 0.5, color: this.palette.line });
  }
}

// MARK: 4. Chat Top-Right Liquid Glass Status Capsule Button

@Component
export struct BotStatusCapsuleButton {
  @Prop online: boolean = true;
  @Prop paused: boolean = false;
  @Prop waitingCount: number = 0;
  @Prop activeCount: number = 0;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  /** Without its words, for when the title needs the room. */
  @Prop iconOnly: boolean = false;
  onTap: () => void = () => {};

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private glassShadow(): ShadowOptions {
    return { radius: 8, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 };
  }

  private hasLabelOrCount(): boolean {
    return !this.iconOnly && (!this.online || this.paused || this.waitingCount > 0 || this.activeCount > 0);
  }

  /** What the button stands for, also while its words are left out. */
  private spoken(): string {
    const s = botV2Strings(this.lang);
    if (!this.online) return s.statusOffline;
    if (this.paused) return s.statusPaused;
    if (this.waitingCount > 0) return s.waitingCountLabel.replace('{n}', String(this.waitingCount));
    return this.activeCount > 0 ? String(this.activeCount) : '';
  }

  build() {
    // Apply the glass backdrop directly to the content Row rather than an unsized Stack with a
    // width('100%') background layer, which expands inside BotChatPage's horizontal NavBar and
    // collapses the layoutWeight(1) Bot avatar and title row.
    Row({ space: 5 }) {
      if (!this.online) {
        YuyuIcon({ icon: 'wifi-off', iconSize: 13, tint: this.palette.warning });
        if (!this.iconOnly) {
          Text(botV2Strings(this.lang).statusOffline)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.warning)
            .maxLines(1);
        }
      } else if (this.paused) {
        YuyuIcon({ icon: 'pause', iconSize: 12, tint: this.palette.warning });
        if (!this.iconOnly) {
          Text(botV2Strings(this.lang).statusPaused)
            .fontSize(scaledFont(12, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.warning)
            .maxLines(1);
        }
      } else if (this.waitingCount > 0) {
        Text(String(this.waitingCount))
          .fontSize(scaledFont(12, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.att)
          .padding({ left: 6.5, right: 6.5, top: 1.5, bottom: 1.5 })
          .backgroundColor(this.palette.attTint)
          .borderRadius(999);
        YuyuIcon({ icon: 'more', iconSize: 15, tint: this.palette.ink });
      } else if (this.activeCount > 0) {
        TurnDots({
          phase: 'chase',
          color: this.palette.fox,
          dotGridSize: 11,
          reduceMotion: this.reduceMotion,
        });
        if (!this.iconOnly) {
          Text(String(this.activeCount))
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
        }
        YuyuIcon({ icon: 'more', iconSize: 15, tint: this.palette.ink });
      } else {
        YuyuIcon({ icon: 'more', iconSize: 17, tint: this.palette.ink });
      }
    }
    .constraintSize({ minWidth: 36 })
    .height(36)
    .padding({ left: this.hasLabelOrCount() ? 11 : 0, right: this.hasLabelOrCount() ? 10 : 0 })
    .alignItems(VerticalAlign.Center)
    .justifyContent(FlexAlign.Center)
    .borderRadius(18)
    .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.waitingCount > 0 ? this.palette.attRing : this.glassBorder() })
    .shadow(this.glassShadow())
    .accessibilityText(this.spoken())
    .onClick((): void => this.onTap());
  }
}

// MARK: 5. Dedicated Archived Chats Modal Sheet

@Component
export struct BotArchivedChatsView {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;

  @State query: string = '';
  @State busyId: string = '';

  onDismiss: () => void = () => {};
  onOpenChat: (chatId: string) => void = () => {};
  onRestoreChat: (chat: BotChat) => Promise<void> = async () => {};
  onDeleteChat: (chat: BotChat) => void = () => {};

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private sessionForChat(chat: BotChat): SessionSummary | undefined {
    if (chat.sessionId === undefined || chat.sessionId.length === 0) return undefined;
    return this.store.findSession(`${this.hostId}/${chat.sessionId}`);
  }

  private archivedChats(): BotChat[] {
    const q = this.query.trim().toLowerCase();
    return allBotChats(this.bot)
      .filter((c: BotChat): boolean => {
        if (!c.archived) return false;
        if (q.length === 0) return true;
        const sess = this.sessionForChat(c);
        const title = botChatDisplayTitle(c, sess?.title, this.lang).toLowerCase();
        return title.includes(q) || (sess?.description ?? '').toLowerCase().includes(q);
      })
      .sort((a: BotChat, b: BotChat): number => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
  }

  @Builder
  private SwipeDelete(chat: BotChat) {
    Row() {
      Button(botV2Strings(this.lang).deleteAction, { type: ButtonType.Normal })
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor('#FFFFFF')
        .backgroundColor(this.palette.dangerStrong)
        .borderRadius(12)
        .height('100%')
        .padding({ left: 14, right: 14 })
        .enabled(this.hostOnline())
        .onClick((): void => {
          if (this.hostOnline()) this.onDeleteChat(chat);
        });
    }
    .padding({ left: 8 })
    .height('100%');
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

        Row({ space: 10 }) {
          Text(botV2Strings(this.lang).archivedChats)
            .fontSize(scaledFont(17, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .layoutWeight(1);
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(32)
          .height(32)
          .borderRadius(16)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 18, right: 16 });

        Row({ space: 8 }) {
          YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 });
          TextInput({
            text: this.query,
            placeholder: formatBotCount(
              this.archivedChats().length,
              botV2Strings(this.lang).searchChatPrompt,
              botV2Strings(this.lang).searchChatsPrompt,
            ),
          })
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(Color.Transparent)
            .layoutWeight(1)
            .constraintSize({ minHeight: 38 })
            .padding(0)
            .onChange((val: string): void => { this.query = val; });
          if (this.query.length > 0) {
            Stack({ alignContent: Alignment.Center }) {
              YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 })
                .accessibilityLevel('no-hide-descendants');
            }
            .width(28)
            .height(28)
            .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(botV2Strings(this.lang).close)
            .onClick((): void => { this.query = ''; });
          }
        }
        .width('100%')
        .padding({ left: 12, right: 10, top: 4, bottom: 4 })
        .margin({ left: 16, right: 16 })
        .backgroundColor(this.palette.subtle)
        .borderRadius(12);

        List({ space: 8 }) {
          if (this.archivedChats().length === 0) {
            ListItem() {
              Text(botV2Strings(this.lang).noArchivedChats)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .textAlign(TextAlign.Center)
                .padding({ top: 36, bottom: 36 });
            }
          } else {
            ForEach(this.archivedChats(), (chat: BotChat) => {
              ListItem() {
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(botChatDisplayTitle(chat, this.sessionForChat(chat)?.title, this.lang))
                      .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis });
                    Text(shortRowTimeText(chat.updatedAt || chat.createdAt, this.lang))
                      .fontSize(scaledFont(11.5, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start)
                  .onClick((): void => {
                    this.onDismiss();
                    this.onOpenChat(chat.id);
                  });

                  Button(botV2Strings(this.lang).restoreChat, { type: ButtonType.Normal })
                    .height(30)
                    .padding({ left: 10, right: 10 })
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .backgroundColor(this.palette.controlTint)
                    .borderRadius(999)
                    .enabled(this.hostOnline() && this.busyId.length === 0)
                    .onClick((): void => {
                      this.busyId = chat.id;
                      void this.onRestoreChat(chat).finally((): void => { this.busyId = ''; });
                    });
                }
                .width('100%')
                .padding({ left: 13, right: 12, top: 10, bottom: 10 })
                .backgroundColor(this.palette.card)
                .borderRadius(14)
                .border({ width: 0.5, color: this.palette.line });
              }
              .swipeAction({
                end: this.hostOnline() ? { builder: (): void => { this.SwipeDelete(chat); } } : undefined,
              });
            }, (chat: BotChat): string => `arch-${chat.id}-${chat.updatedAt}`);
          }

          ListItem() {
            Text(botV2Strings(this.lang).restoreToCarryOnFooter)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .padding({ left: 4, right: 4, top: 6, bottom: 24 + this.bottomInset })
              .width('100%');
          }
        }
        .width('100%')
        .constraintSize({ maxHeight: 460 })
        .padding({ left: 16, right: 16 })
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring);
      }
      .width('100%')
      .backgroundColor(this.palette.desk)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}

// MARK: 6. Chat Title Switcher Sheet

@Component
export struct BotChatSwitcherSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop currentChatId: string = '';
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop canFindCurrent: boolean = false;
  @Prop canOpenSideChat: boolean = false;

  onDismiss: () => void = () => {};
  onSelectChat: (chatId: string) => void = () => {};
  onNewChat: () => void = () => {};
  onOpenArchived: () => void = () => {};
  onFindCurrent: () => void = () => {};
  onOpenSideChat: () => void = () => {};
  onRenameCurrent: () => void = () => {};
  onSetDefaultCurrent: () => void = () => {};
  onArchiveCurrent: () => void = () => {};
  onDeleteCurrent: () => void = () => {};

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private sessionFor(chat: BotChat): SessionSummary | undefined {
    if (chat.sessionId === undefined || chat.sessionId.length === 0) return undefined;
    return this.store.findSession(`${this.hostId}/${chat.sessionId}`);
  }

  private channelTitleFor(channelKey: string): string {
    const ch = this.store.botChannels.find((c: BotChannelView): boolean =>
      c.hostId === this.hostId && c.channelKey === channelKey);
    return ch !== undefined ? botChannelTitle(ch, this.lang) : channelKey;
  }

  private directChats(): BotChat[] {
    const defId = defaultBotChat(this.bot)?.id ?? '';
    const chats = allBotChats(this.bot)
      .filter((c: BotChat): boolean => !c.archived && c.kind !== 'channel')
      .sort((a: BotChat, b: BotChat): number => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
    return prioritizeBotChats(chats, (chat: BotChat): SessionSummary | undefined => this.sessionFor(chat), defId);
  }

  private channelChats(): BotChat[] {
    const chats = allBotChats(this.bot)
      .filter((c: BotChat): boolean => !c.archived && c.kind === 'channel')
      .sort((a: BotChat, b: BotChat): number => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
    return prioritizeBotChats(chats, (chat: BotChat): SessionSummary | undefined => this.sessionFor(chat));
  }

  private archivedCount(): number {
    return archivedChatCount(this.bot);
  }

  private currentChat(): BotChat | undefined {
    return allBotChats(this.bot).find((c: BotChat): boolean => c.id === this.currentChatId);
  }

  @Builder
  private ChatAction(action: 'findInSession' | 'sideChat') {
    Row({ space: 10 }) {
      YuyuIcon({ icon: action === 'sideChat' ? 'side-chat' : 'search', iconSize: 15, tint: this.palette.ink2 });
      Text(action === 'sideChat' ? sessionStrings(this.lang).sideChat : sessionStrings(this.lang).findInSession)
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
    }
    .width('100%')
    .padding(12)
    .onClick((): void => {
      this.onDismiss();
      if (action === 'sideChat') this.onOpenSideChat();
      else this.onFindCurrent();
    });
    Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 37 });
  }

  @Builder
  private ChatPickerRow(chat: BotChat) {
    Row({ space: 10 }) {
      Stack({ alignContent: Alignment.Center }) {
        if (this.sessionFor(chat)?.phase === 'running') {
          TurnDots({
            phase: 'chase',
            color: this.palette.fox,
            dotGridSize: 12,
            reduceMotion: this.store.reduceMotion,
          });
        } else if (this.sessionFor(chat)?.phase === 'background') {
          BackgroundDots({ palette: this.palette });
        } else if (this.sessionFor(chat)?.phase === 'needs_you' || (this.sessionFor(chat)?.pendingRequestCount ?? 0) > 0) {
          Stack() {
            YuyuIcon({ icon: 'alert-circle', iconSize: 14, tint: this.palette.att });
          }
          .accessibilityText(botV2Strings(this.lang).waitingForYou);
        } else if (chat.kind === 'channel') {
          YuyuIcon({ icon: chat.channel?.direct === true ? 'user' : 'users', iconSize: 14, tint: this.palette.ink2 });
        } else if (isBotDefaultChat(this.bot, chat)) {
          YuyuIcon({ icon: 'star-filled', iconSize: 13, tint: this.palette.control });
        } else {
          YuyuIcon({ icon: 'chat', iconSize: 14, tint: this.palette.ink3 });
        }
      }
      .width(26)
      .height(26)
      .borderRadius(8)
      .backgroundColor(this.palette.subtle);

      Column({ space: 1 }) {
        Row({ space: 6 }) {
          if (chat.kind === 'channel' && chat.channel !== undefined) {
            BotSourceBadge({
              kind: 'channel',
              label: this.channelTitleFor(chat.channel.channelKey),
              compact: true,
              palette: this.palette,
              lang: this.lang,
              isDark: this.isDark,
              textSizeIndex: this.store.textSizeIndex,
            });
          }
          Text(botChatDisplayTitle(chat, this.sessionFor(chat)?.title, this.lang))
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontWeight(chat.id === this.currentChatId ? FontWeight.Bold : FontWeight.Medium)
            .fontColor(this.palette.ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (chat.kind === 'channel' && chat.channel !== undefined) {
          Text(chat.channel.direct === true ? 'DM' : (this.lang === 'zh-CN' ? '群聊' : 'Group'))
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start);

      if (chat.id === this.currentChatId) {
        YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.control });
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .backgroundColor(chat.id === this.currentChatId ? this.palette.controlTint : this.palette.card)
    .borderRadius(12)
    .border({
      width: 0.5,
      color: chat.id === this.currentChatId ? this.palette.control : this.palette.line,
    })
    .onClick((): void => {
      this.onDismiss();
      if (chat.id !== this.currentChatId) {
        this.onSelectChat(chat.id);
      }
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

        Row({ space: 10 }) {
          Column({ space: 1 }) {
            Text(botV2Strings(this.lang).botChatsTitle.replace('{name}', this.bot.name))
              .fontSize(scaledFont(16.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .maxLines(1);
            Text(botV2Strings(this.lang).oneSharedMemory)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(32)
          .height(32)
          .borderRadius(16)
          .backgroundColor(this.palette.subtle)
          .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 18, right: 16 });

        Scroll() {
          Column({ space: 8 }) {
            ForEach(this.directChats(), (chat: BotChat) => {
              this.ChatPickerRow(chat);
            }, (c: BotChat): string => `sw-d-${c.id}-${c.updatedAt}`);

            if (this.channelChats().length > 0) {
              Text(botV2Strings(this.lang).channelsSection)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 4, top: 6 });

              ForEach(this.channelChats(), (chat: BotChat) => {
                this.ChatPickerRow(chat);
              }, (c: BotChat): string => `sw-c-${c.id}-${c.updatedAt}`);
            }

            // New chat + Archived chats shortcuts
            Column({ space: 0 }) {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'plus', iconSize: 15, tint: this.palette.control });
                Text(botV2Strings(this.lang).newChat)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(12)
              .opacity(this.hostOnline() ? 1 : 0.45)
              .onClick((): void => {
                if (!this.hostOnline()) return;
                this.onDismiss();
                this.onNewChat();
              });

              if (this.archivedCount() > 0) {
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 37 });
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'archive', iconSize: 15, tint: this.palette.ink2 });
                  Text(botV2Strings(this.lang).archivedChats)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                  Text(String(this.archivedCount()))
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 12, tint: this.palette.faint });
                }
                .width('100%')
                .padding(12)
                .onClick((): void => {
                  this.onDismiss();
                  this.onOpenArchived();
                });
              }
            }
            .width('100%')
            .backgroundColor(this.palette.card)
            .borderRadius(14)
            .border({ width: 0.5, color: this.palette.line })
            .margin({ top: 4 });

            // This chat actions
            if (this.currentChat() !== undefined) {
              Text(botV2Strings(this.lang).thisChatSection)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding({ left: 4, top: 6 });

              Column({ space: 0 }) {
                if (this.canFindCurrent) {
                  this.ChatAction('findInSession');
                }
                if (this.canOpenSideChat) {
                  this.ChatAction('sideChat');
                }

                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'edit', iconSize: 15, tint: this.palette.ink2 });
                  Text(botV2Strings(this.lang).renameChat)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .layoutWeight(1);
                }
                .width('100%')
                .padding(12)
                .opacity(this.hostOnline() ? 1 : 0.45)
                .onClick((): void => {
                  if (!this.hostOnline()) return;
                  this.onDismiss();
                  this.onRenameCurrent();
                });

                if (!isBotDefaultChat(this.bot, this.currentChat()!) &&
                    (this.currentChat()!.kind === 'user' || this.currentChat()!.kind === 'main') &&
                    !this.currentChat()!.archived) {
                  Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 37 });
                  Row({ space: 10 }) {
                    YuyuIcon({ icon: 'star', iconSize: 15, tint: this.palette.ink2 });
                    Text(botV2Strings(this.lang).setAsDefaultChat)
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .padding(12)
                  .opacity(this.hostOnline() ? 1 : 0.45)
                  .onClick((): void => {
                    if (!this.hostOnline()) return;
                    this.onDismiss();
                    this.onSetDefaultCurrent();
                  });
                }

                if (!this.currentChat()!.archived) {
                  Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 37 });
                  Row({ space: 10 }) {
                    YuyuIcon({ icon: 'archive', iconSize: 15, tint: this.palette.ink2 });
                    Text((this.currentChat()!.sessionId === undefined || this.currentChat()!.sessionId!.length === 0)
                      ? botV2Strings(this.lang).closeEmptyChat
                      : botV2Strings(this.lang).archiveThisChat)
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontColor(this.palette.ink)
                      .layoutWeight(1);
                  }
                  .width('100%')
                  .padding(12)
                  .opacity(this.hostOnline() ? 1 : 0.45)
                  .onClick((): void => {
                    if (!this.hostOnline()) return;
                    this.onDismiss();
                    this.onArchiveCurrent();
                  });
                }

                Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 37 });
                Row({ space: 10 }) {
                  YuyuIcon({ icon: 'trash', iconSize: 15, tint: this.palette.dangerStrong });
                  Text(botV2Strings(this.lang).deleteThisChatMenu)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.dangerStrong)
                    .layoutWeight(1);
                }
                .width('100%')
                .padding(12)
                .opacity(this.hostOnline() ? 1 : 0.45)
                .onClick((): void => {
                  if (!this.hostOnline()) return;
                  this.onDismiss();
                  this.onDeleteCurrent();
                });
              }
              .width('100%')
              .backgroundColor(this.palette.card)
              .borderRadius(14)
              .border({ width: 0.5, color: this.palette.line });
            }
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 500 });
      }
      .width('100%')
      .backgroundColor(this.palette.desk)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}

// MARK: 7. Chat Overview Drawer Sheet (BotColumnSheet)

@Component
export struct BotColumnSheet {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  /** Whether the chat has a session, and the computer lets this phone use its terminals. */
  @Prop showTerminal: boolean = false;

  @State selectedTab: BotPanelTab = 'tasks';
  @State memoryEntries: MemoryEntry[] = [];
  @State space: BotSpaceList = emptyBotSpaceList('');
  @State spaceLoaded: boolean = false;

  onDismiss: () => void = () => {};
  onOpenTerminal: () => void = () => {};
  onOpenPanel: (tab: BotPanelTab) => void = () => {};
  onOpenSettings: (tab: BotSettingsTab) => void = () => {};
  onOpenSession: (fullSessionId: string) => void = () => {};
  onOpenBot: (hostId: string, botId: string) => void = () => {};
  onOpenChat: (chatId: string) => void = () => {};
  onQuickDispatch: () => void = () => {};
  onOpenPausedCalls: () => void = () => {};

  aboutToAppear(): void {
    const saved = loadStoredStringPref(BOT_COLUMN_LAST_SEGMENT_KEY, 'tasks');
    if (saved === 'memory' || saved === 'space' || saved === 'tasks') {
      this.selectedTab = saved;
    }
    void this.loadPreviewData();
  }

  private hostOnline(): boolean {
    return this.store.isHostConnected(this.hostId);
  }

  private async loadPreviewData(): Promise<void> {
    if (!this.hostOnline()) return;
    try {
      const list = await this.store.listMemory(this.hostId, botMemoryScope(this.bot.id));
      this.memoryEntries = list.slice().sort((a: MemoryEntry, b: MemoryEntry): number => b.updatedAt - a.updatedAt);
    } catch { /* ignore */ }
    try {
      await this.store.botMemoryProposals(this.hostId, this.bot.id);
    } catch { /* ignore */ }
    try {
      this.space = await this.store.botSpaceList(this.hostId, this.bot.id);
      this.spaceLoaded = true;
    } catch { /* ignore */ }
  }

  private selectTab(tab: BotPanelTab): void {
    this.selectedTab = tab;
    writeAppearancePref(BOT_COLUMN_LAST_SEGMENT_KEY, tab);
  }

  private tasksWaitingCount(): number {
    return this.store.botPageWaitingCount(this.bot);
  }

  private proposalCount(): number {
    return this.store.botMemoryProposalsFor(this.hostId, this.bot.id).length;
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

        // Top row: Settings gear + title + Close
        Row({ space: 10 }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'settings', iconSize: 16, tint: this.palette.ink })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(32)
          .height(32)
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).botSettings)
          .onClick((): void => {
            this.onDismiss();
            this.onOpenSettings('brain');
          });

          Text(botV2Strings(this.lang).botOverviewTitle)
            .fontSize(scaledFont(16, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink)
            .textAlign(TextAlign.Center)
            .layoutWeight(1);

          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon: 'close', iconSize: 14, tint: this.palette.ink2 })
              .accessibilityLevel('no-hide-descendants');
          }
          .width(32)
          .height(32)
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .responseRegion({ x: -8, y: -8, width: 48, height: 48 })
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(botV2Strings(this.lang).close)
          .onClick((): void => this.onDismiss());
        }
        .width('100%')
        .padding({ left: 16, right: 16 });

        Scroll() {
          Column({ space: 12 }) {
            BotAVProfileHeader({
              store: this.store,
              hostId: this.hostId,
              bot: this.bot,
              compact: true,
              palette: this.palette,
              lang: this.lang,
              isDark: this.isDark,
            });

            BotAVSegmentedBar({
              selected: this.selectedTab,
              tasksWaitingCount: this.tasksWaitingCount(),
              memoryProposalCount: this.proposalCount(),
              palette: this.palette,
              lang: this.lang,
              textSizeIndex: this.store.textSizeIndex,
              showTerminal: this.showTerminal,
              onSelect: (tab: BotPanelTab): void => this.selectTab(tab),
              onOpenTerminal: (): void => {
                this.onDismiss();
                this.onOpenTerminal();
              },
            });

            BotAVSegmentPreview({
              store: this.store,
              hostId: this.hostId,
              bot: this.bot,
              selected: this.selectedTab,
              memoryEntries: this.memoryEntries,
              space: this.space,
              spaceLoaded: this.spaceLoaded,
              palette: this.palette,
              lang: this.lang,
              isDark: this.isDark,
              onOpenAll: (tab: BotPanelTab): void => {
                this.onDismiss();
                this.onOpenPanel(tab);
              },
              onOpenSession: (fid: string): void => {
                this.onDismiss();
                this.onOpenSession(fid);
              },
              onOpenBot: (hId: string, bId: string): void => {
                this.onDismiss();
                this.onOpenBot(hId, bId);
              },
              onOpenChat: (_h: string, _b: string, cId: string): void => {
                this.onDismiss();
                this.onOpenChat(cId);
              },
              onInspectRequest: (req: BotRequest): void => {
                this.onDismiss();
                if (req.sessionId !== undefined && req.sessionId.length > 0) {
                  const th = (req.targetHostId !== null && req.targetHostId !== undefined && req.targetHostId.length > 0)
                    ? req.targetHostId : this.hostId;
                  this.onOpenSession(`${th}/${req.sessionId}`);
                } else {
                  this.onOpenPanel('tasks');
                }
              },
              onOpenPausedCalls: (): void => {
                this.onDismiss();
                this.onOpenPausedCalls();
              },
              onOpenMemoryEntry: (): void => {
                this.onDismiss();
                this.onOpenPanel('memory');
              },
              onAddMemory: (): void => {
                this.onDismiss();
                this.onOpenPanel('memory');
              },
              onOpenFile: (): void => {
                this.onDismiss();
                this.onOpenPanel('space');
              },
              onReloadMemory: (): void => { void this.loadPreviewData(); },
            });

            // Quick actions row (Quick dispatch + Pause/Resume)
            Row({ space: 8 }) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 6 }) {
                  YuyuIcon({ icon: 'bolt', iconSize: 14, tint: this.palette.primaryInk });
                  Text(botStrings(this.lang).quickDispatch)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.primaryInk);
                }
              }
              .layoutWeight(1)
              .height(40)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(12)
              .enabled(this.hostOnline() && !this.bot.paused)
              .opacity(this.hostOnline() && !this.bot.paused ? 1 : 0.45)
              .onClick((): void => {
                this.onDismiss();
                this.onQuickDispatch();
              });

              Button({ type: ButtonType.Normal }) {
                Row({ space: 5 }) {
                  YuyuIcon({ icon: this.bot.paused ? 'play' : 'pause', iconSize: 14, tint: this.palette.ink });
                  Text(this.bot.paused ? botStrings(this.lang).resume : botStrings(this.lang).pause)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink);
                }
              }
              .height(40)
              .padding({ left: 14, right: 14 })
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .borderRadius(12)
              .enabled(this.hostOnline() && !this.store.isBotActionBusy(botPauseActionKey(this.hostId, this.bot.id)))
              .opacity(this.hostOnline() && !this.store.isBotActionBusy(botPauseActionKey(this.hostId, this.bot.id)) ? 1 : 0.45)
              .onClick((): void => {
                if (this.hostOnline()) {
                  void this.store.toggleBotPausedAction(this.hostId, this.bot.id, !this.bot.paused, this.lang);
                }
              });
            }
            .width('100%');
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 26 + this.bottomInset });
        }
        .scrollBar(BarState.Off)
        .constraintSize({ maxHeight: 540 });
      }
      .width('100%')
      .backgroundColor(this.palette.desk)
      .borderRadius({ topLeft: 24, topRight: 24 })
      .border({ width: { top: 0.5 }, color: this.palette.line });
    }
    .width('100%')
    .height('100%');
  }
}
