import { allBotChats, archivedChatCount, botChannelTitle, defaultBotAvatar, defaultBotChat, isSessionAtWork, sessionNeedsAnswer } from '@yuyu/kit';
import type { BotChannelView, BotChat, BotStatus, BotView } from '@yuyu/kit';
import { BackStep } from '../../components/BackStep';
import { BotAvatarView } from '../../components/BotAvatarView';
import { GlassButton, GlassGroup, GlassGroupIcon } from '../../components/GlassParts';
import { PopEntry, PopMenu, popSections } from '../../components/PopMenu';
import { accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { securityLock } from '../../state/SecurityLockStore';
import { botStrings } from '../../theme/BotStrings';
import { botChatDisplayTitle, botV2Strings, shortRowTimeText } from '../../theme/BotV2Strings';
import { BarSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { homeWords } from './YuyuHomeText';
import { YuyuWaitCount } from './YuyuWaitCount';

@Component
export struct YuyuBotChatHeader {
  @ObjectLink store: AppStore;
  @Prop hostId: string;
  @Prop bot: BotView | undefined = undefined;
  @Prop status: BotStatus = 'idle';
  @Prop hostName: string = '';
  @Prop badge: string = '';
  @Prop chatId: string = '';
  @Prop chatTitle: string = '';
  @Prop waiting: number = 0;
  @Prop active: number = 0;
  @Prop online: boolean = false;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop showBack: boolean = true;
  @State private chatsOpen: boolean = false;
  onBack: () => void = () => {};
  onAbout: () => void = () => {};
  onSelectChat: (id: string) => void = () => {};
  onNewChat: () => void = () => {};
  onManageChat: () => void = () => {};
  onArchived: () => void = () => {};
  onWaiting: () => void = () => {};
  onTools: () => void = () => {};

  private stateLabel(): string {
    const copy = botV2Strings(this.strings.language);
    if (!this.online) return copy.statusOffline;
    if (this.bot?.paused) return copy.statusPaused;
    if (this.waiting > 0) return copy.statusWaitingOn.replace('{n}', String(this.waiting));
    if (this.active > 0) return copy.statusWorkingOn.replace('{n}', String(this.active));
    return copy.statusIdle;
  }

  private otherCount(): number {
    const bot = this.bot;
    if (!bot) return 0;
    let count = 0;
    for (const chat of allBotChats(bot)) {
      if (chat.archived || chat.id === this.chatId || !chat.sessionId) continue;
      const session = this.store.findSession(this.hostId + '/' + chat.sessionId);
      if (session && (session.unread || session.attention === 'unread' || session.attention === 'permission')) count++;
    }
    return count;
  }

  private chatName(chat: BotChat, sessionTitle?: string): string {
    const name = botChatDisplayTitle(chat, sessionTitle, this.strings.language);
    const key = chat.channel?.channelKey;
    if (!key) return name;
    const source = this.store.botChannels.find((channel: BotChannelView): boolean =>
      channel.hostId === this.hostId && channel.channelKey === key);
    const channel = source ? botChannelTitle(source, this.strings.language) : key;
    return name.toLowerCase().includes(channel.toLowerCase()) ? name : channel + ' · ' + name;
  }

  // Read when the menu opens. A menu left over from a different conversation must not act on this one.
  private chats(): PopEntry[] {
    const bot = this.bot;
    if (!bot || securityLock.isLocked) return [];
    const hostId = this.hostId;
    const botId = bot.id;
    const current = this.chatId;
    const account = accountSession.sessionGeneration;
    const connection = this.store.hostConnectionGeneration(hostId);
    const locks = securityLock.lockCount;
    const live = (): boolean => !securityLock.isLocked && securityLock.lockCount === locks &&
      account === accountSession.sessionGeneration &&
      hostId === this.hostId && botId === this.bot?.id && current === this.chatId &&
      connection === this.store.hostConnectionGeneration(hostId) && this.store.botById(hostId, botId) !== undefined;
    const copy = botV2Strings(this.strings.language);
    const mainId = defaultBotChat(bot)?.id;
    const main: PopEntry[] = [];
    const busy: PopEntry[] = [];
    const rest: PopEntry[] = [];
    const archived = archivedChatCount(bot);
    const recent = allBotChats(bot).sort((a: BotChat, b: BotChat): number => b.updatedAt - a.updatedAt);
    for (const chat of recent) {
      if (chat.archived) {
        continue;
      }
      const session = chat.sessionId ? this.store.findSession(hostId + '/' + chat.sessionId) : undefined;
      const waits = session !== undefined && sessionNeedsAnswer(session);
      const working = session !== undefined && isSessionAtWork(session);
      const id = chat.id;
      const icon = id === mainId ? 'star-filled' : chat.kind === 'channel' ? 'users' : 'chat';
      const name = id === mainId ? homeWords(this.strings.language).main : this.chatName(chat, session?.title);
      const row = PopEntry.row(name, icon, (): void => {
        if (!live() || id === this.chatId) return;
        const bot = this.store.botById(hostId, botId);
        if (bot && allBotChats(bot).some((item: BotChat): boolean => item.id === id && !item.archived)) {
          this.onSelectChat(id);
        }
      }).checked(id === this.chatId);
      if (waits) row.says(copy.waitingForYou, true);
      else if (working) row.says(copy.workingHeader);
      else if (id !== current && (session?.unread || session?.attention === 'unread')) {
        row.says(homeWords(this.strings.language).unread);
      } else if (id !== current && id !== mainId) {
        row.says(shortRowTimeText(chat.updatedAt, this.strings.language));
      }
      if (id === mainId) main.push(row);
      else if (waits || working) busy.push(row);
      else rest.push(row);
    }
    const actions: PopEntry[] = [];
    if (bot.chats !== undefined) {
      actions.push(PopEntry.row(copy.newChat, 'plus', (): void => {
        if (live() && this.store.isHostConnected(hostId)) this.onNewChat();
      }).enabled(this.online));
    }
    actions.push(PopEntry.row(copy.thisChatSection, 'edit', (): void => {
      if (live()) this.onManageChat();
    }));
    if (archived > 0) {
      actions.push(PopEntry.row(copy.archivedChats, 'archive', (): void => {
        if (live()) this.onArchived();
      }).says(String(archived)));
    }
    return popSections([main.concat(busy, rest), actions]);
  }

  private chatLabel(): string {
    const label = botV2Strings(this.strings.language).botChatsTitle.replace('{name}', this.bot?.name ?? '');
    const count = this.otherCount();
    if (!count) return label;
    return label + (this.strings.language === 'zh-CN' ? '，另有 ' + count + ' 个对话有新动态' :
      ', updates in ' + count + (count === 1 ? ' other chat' : ' other chats'));
  }

  @Builder
  private Chats() {
    PopMenu({
      entries: (): PopEntry[] => this.chats(), palette: this.palette, isDark: this.isDark,
      textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
      onClose: (): void => { this.chatsOpen = false; },
    });
  }

  build() {
    // The child may receive an empty prop before the parent switches to its unavailable view.
    if (this.bot !== undefined) {
      this.Header();
    }
  }

  @Builder
  private Header() {
    Row({ space: BarSize.gap }) {
      if (this.showBack) {
        Stack() {
          BackStep({ over: false, covers: false, onBack: (): void => this.onBack() });
          GlassButton({
            icon: 'back', label: this.strings.back, buttonSize: BarSize.button,
            palette: this.palette, isDark: this.isDark, onTap: (): void => this.onBack(),
          });
        }
      }
      Row({ space: BarSize.gap }) {
        BotAvatarView({
          avatar: this.bot?.avatar ?? defaultBotAvatar(), avatarSize: BarSize.avatar, status: this.status,
          fallbackName: this.bot?.name ?? '', ground: this.palette.app, botHostId: this.hostId,
          botId: this.bot?.id ?? '', botUpdatedAt: this.bot?.updatedAt ?? 0,
          customImageUrl: this.store.botAvatarUrl(this.hostId, this.bot?.id ?? ''),
          palette: this.palette, isDark: this.isDark, listItem: true, reduceMotion: this.store.reduceMotion,
        }).grayscale(this.bot?.paused ? 0.85 : 0);
        Column({ space: 1 }) {
          Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center }) {
            Text(this.bot?.name ?? '')
              .maxFontSize(scaledFont(TypeSize.row, this.store.textSizeIndex)).minFontSize(Math.min(13, scaledFont(TypeSize.row, this.store.textSizeIndex)))
              .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD).fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink)
              .constraintSize({ maxWidth: '100%' }).margin({ right: 4 });
            if (this.badge) {
              Text(this.badge)
                .fontSize(scaledFont(TypeSize.small, this.store.textSizeIndex)).fontColor(this.palette.ink2)
                .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                .backgroundColor(this.palette.subtle).borderRadius(12);
            }
          }.constraintSize({ maxWidth: '100%' });
          Text(this.chatTitle + ' · ' + this.hostName)
            .fontSize(scaledFont(TypeSize.small, this.store.textSizeIndex)).fontColor(this.palette.ink3)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .alignItems(HorizontalAlign.Start).layoutWeight(1);
      }
      .layoutWeight(1).constraintSize({ minHeight: BarSize.button })
      .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilityText([this.bot?.name ?? '', this.badge, this.chatTitle, this.hostName, this.stateLabel()]
        .filter((word: string): boolean => !!word).join(', '))
      .onClick((): void => this.onAbout());

      GlassGroup({ palette: this.palette, isDark: this.isDark }) {
        if (this.waiting > 0) {
          Stack() {
            YuyuWaitCount({ count: this.waiting, palette: this.palette });
          }.width(BarSize.button).height(BarSize.button).accessibilityGroup(true)
            .accessibilityText(this.stateLabel()).accessibilityRole(AccessibilityRoleType.BUTTON)
            .onClick((): void => { if (this.bot && !securityLock.isLocked) this.onWaiting(); });
        }
        Stack({ alignContent: Alignment.TopEnd }) {
          GlassGroupIcon({
            icon: 'chat', label: this.chatLabel(), palette: this.palette,
          }).accessibilityLevel('no-hide-descendants').hitTestBehavior(HitTestMode.None);
          if (this.chatsOpen) {
            BackStep({ onBack: (): void => { this.chatsOpen = false; } });
          }
          ForEach([this.otherCount()], (count: number) => {
            if (count > 0) {
              Text(count > 99 ? '99+' : String(count))
                .fontSize(TypeSize.small).fontWeight(FontWeight.Bold)
                .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                .padding({ left: 4, right: 4 }).borderRadius(10).offset({ x: -4, y: 2 })
                .hitTestBehavior(HitTestMode.None).accessibilityLevel('no');
            }
          }, (count: number): string => String(count));
        }
        .width(BarSize.button).height(BarSize.button).accessibilityGroup(true)
        .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.chatLabel())
        .accessibilityDescription(this.chatsOpen ? (this.strings.language === 'zh-CN' ? '已展开' : 'Expanded') : '')
        .onClick((): void => {
          if (this.bot && !securityLock.isLocked) this.chatsOpen = !this.chatsOpen;
        })
        .bindPopup(this.chatsOpen, {
          builder: this.Chats,
          placement: Placement.BottomRight, targetSpace: 6, enableArrow: false, autoCancel: true,
          popupColor: this.palette.raised,
          onStateChange: (event): void => {
            if (!event.isVisible) this.chatsOpen = false;
          },
        });
        Stack({ alignContent: Alignment.TopEnd }) {
          GlassGroupIcon({
            icon: !this.online ? 'wifi-off' : this.bot?.paused ? 'pause' : 'more',
            label: botStrings(this.strings.language).workbench + ' · ' + this.stateLabel(), palette: this.palette,
          }).accessibilityLevel('no-hide-descendants');
          if (this.online && !this.bot?.paused && this.active > 0) {
            Text(this.active > 99 ? '99+' : String(this.active))
              .fontSize(TypeSize.small).fontWeight(FontWeight.Bold)
              .fontColor(this.palette.att).backgroundColor(this.palette.attTint)
              .padding({ left: 4, right: 4 }).borderRadius(10).offset({ x: -4, y: 2 })
              .hitTestBehavior(HitTestMode.None).accessibilityLevel('no');
          }
        }
        .width(BarSize.button).height(BarSize.button).accessibilityGroup(true)
        .accessibilityText(botStrings(this.strings.language).workbench + ' · ' + this.stateLabel())
        .accessibilityRole(AccessibilityRoleType.BUTTON).onClick((): void => { if (this.bot && !securityLock.isLocked) this.onTools(); });
      }
    }
    .width('100%').padding({ left: BarSize.edge, right: BarSize.edge, top: this.topInset + 4, bottom: 4 });
  }
}
