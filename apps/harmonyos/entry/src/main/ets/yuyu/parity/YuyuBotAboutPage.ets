import type { BotSettingsTab, BotView } from '@yuyu/kit';
import { BotAvatarView } from '../../components/BotAvatarView';
import { botModelDisplayName, botRoleFirstSentence, botStatusSubtitle } from '../../components/BotBadges';
import { GlassButton } from '../../components/GlassParts';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import { botStrings } from '../../theme/BotStrings';
import { botV2Strings, byteSizeText } from '../../theme/BotV2Strings';
import { BarSize, DrawerSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { projectStrings } from '../../theme/ProjectStrings';
import { stringsFor } from '../../theme/Strings';
import type { AppLanguage } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { partsWords } from '../YuyuParityText';
import { personalAgentCopy } from '../YuyuPersonalAgentText';
import { homeWaitingCount } from '../YuyuWaitingText';
import { botAbout, botAboutFacts, botAboutToday, formatBotSpendLine, formatBotSpendMissingLine, resolveBotSpendHostName } from './YuyuBotAboutModel';
import type {
  BotAbout, BotAboutFacts, BotAboutGroup, BotAboutPanel, BotAboutRead, BotAboutRow, BotSpend,
} from './YuyuBotAboutModel';
import { botAboutWords } from './YuyuBotAboutText';

@Component
export struct YuyuBotAboutPage {
  @ObjectLink @Watch('update') store: AppStore;
  @Prop @Watch('targetChanged') hostId: string = '';
  @Prop @Watch('targetChanged') botId: string = '';
  @Prop @Watch('update') readings: BotAboutRead[] = [];
  @Prop spend: BotSpend | undefined = undefined;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop @Watch('update') language: AppLanguage = 'en';
  @Prop textSizeIndex: number = 2;
  @Prop reduceMotion: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;

  @Prop @Watch('targetChanged') actionEpoch: number = 0;
  onLeave: () => void = () => {};
  onRefresh: (hostId: string, botId: string) => void = () => {};
  onNewChat: (hostId: string, botId: string) => void = () => {};
  onDispatch: (hostId: string, botId: string) => void = () => {};
  onOpenPanel: (hostId: string, botId: string, panel: BotAboutPanel) => void = () => {};
  onOpenSettings: (hostId: string, botId: string, tab: BotSettingsTab, row: BotAboutRow) => void = () => {};
  onOpenHub: (hostId: string, botId: string) => void = () => {};
  onOpenPausedCalls: (hostId: string, botId: string) => void = () => {};
  onSetPaused: (hostId: string, botId: string, paused: boolean) => void = () => {};

  @State private profile: BotAbout = botAbout('', '', [], [], false, []);
  @State private facts: BotAboutFacts | undefined = undefined;
  @State private waiting: number = 0;
  @State private working: number = 0;
  @State private today: number = 0;
  @State private refreshing: boolean = false;
  @State private menuOpen: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };

  aboutToAppear(): void {
    this.update();
  }

  private targetChanged(): void {
    this.menuOpen = false;
    this.update();
  }

  private update(): void {
    this.profile = botAbout(this.hostId, this.botId, this.store.hosts, this.store.bots,
      this.store.isHostConnected(this.hostId), this.readings);
    const bot = this.profile.bot;
    if (this.profile.state !== 'reading') this.refreshing = false;
    if (!bot) {
      this.facts = undefined;
      this.menuOpen = false;
      return;
    }
    const cached = this.store.routinesLoadedByHost[this.hostId] === true && !this.store.routinesErrorByHost?.[this.hostId];
    const local = this.readings.find((item: BotAboutRead): boolean =>
      item.hostId === this.hostId && item.botId === this.botId)?.routines;
    this.facts = botAboutFacts(bot, this.store.channelsForHost(this.hostId),
      cached ? this.store.routines : local ?? [], cached || local !== undefined, this.language);
    this.waiting = this.store.botPageWaitingCount(bot);
    this.working = this.store.botPageActiveCount(bot);
    if (!this.waiting && !this.working) {
      this.today = botAboutToday(this.store.requestsForBot(this.hostId, this.botId),
        this.store.botHandoffTasks(bot), Date.now());
    }
  }

  private status(): string {
    return botStatusSubtitle(this.profile.bot!, this.profile.hostName, this.profile.state !== 'offline',
      this.waiting, this.working, this.language).text;
  }

  private readLabel(): string {
    switch (this.profile.state) {
      case 'reading': return projectStrings(this.language).readingDots;
      case 'unsupported': return botAboutWords(this.language).unsupported;
      case 'failed': return botAboutWords(this.language).failed;
      case 'offline': return botStrings(this.language).offline;
      case 'empty': return botV2Strings(this.language).botNotFound;
      default: return '';
    }
  }

  private taskNote(): string {
    if (this.waiting > 0) return homeWaitingCount(this.language, this.waiting);
    const w = botAboutWords(this.language);
    return this.working > 0 ? w.working.replace('{n}', String(this.working)) :
      w.today.replace('{n}', String(this.today));
  }

  private panelNote(panel: BotAboutPanel): string {
    if (panel === 'tasks') return this.taskNote();
    if (panel === 'space') return this.profile.files === undefined ? '' : String(this.profile.files);
    const read = this.readings.find(item => item.hostId === this.hostId && item.botId === this.botId);
    const count = String(this.profile.bot!.memoryCount);
    if (read?.reviewsFailed) return count + ' · ' + botAboutWords(this.language).reviewFailed;
    if (read?.phase === 'reading') return count + ' · ' + projectStrings(this.language).readingDots;
    const pending = read?.reviews ?? this.store.botMemoryProposalsFor(this.hostId, this.botId).length;
    return pending > 0 ? count + ' · ' + botAboutWords(this.language).review.replace('{n}', String(pending)) : count;
  }

  private panelTitle(panel: BotAboutPanel): string {
    const s = botV2Strings(this.language);
    return panel === 'tasks' ? s.tasks : (panel === 'space' ? s.filesTab : s.memory);
  }

  private groupTitle(tab: BotSettingsTab): string {
    const w = botAboutWords(this.language);
    switch (tab) {
      case 'brain': return w.who;
      case 'access': return w.access;
      case 'triggers': return w.callers;
      default: return w.runs;
    }
  }

  private title(row: BotAboutRow): string {
    const s = botV2Strings(this.language);
    const w = botAboutWords(this.language);
    switch (row) {
      case 'identity': return s.identity;
      case 'agent': return s.agent;
      case 'projects': return s.projectsAndComputersTab;
      case 'servers': return s.sshServersTab;
      case 'workspace': return s.workspaceTitle;
      case 'channels': return s.channelsSection;
      case 'webhooks': return s.webhooksHeader;
      case 'routines': return s.sourceRoutines;
      case 'others': return w.others;
      case 'guardrails': return w.guardrails;
      case 'notifications': return s.settingsJumpNotifications;
      case 'limits': return s.settingsJumpLimits;
      case 'home': return s.homeComputerLabel;
      case 'lifecycle': return w.lifecycle;
    }
  }

  private icon(row: BotAboutRow): string {
    switch (row) {
      case 'identity': return 'user';
      case 'agent': return 'cpu';
      case 'projects': return 'laptop';
      case 'servers': return 'server';
      case 'workspace': return 'home';
      case 'channels': return 'chat';
      case 'webhooks': return 'link';
      case 'routines': return 'routines';
      case 'others': return 'bot';
      case 'guardrails': return 'shield';
      case 'notifications': return 'bell';
      case 'limits': return 'speed';
      case 'home': return 'computer';
      case 'lifecycle': return 'pause';
    }
  }

  private agent(bot: BotView): string {
    const name = botModelDisplayName(bot, this.store, this.hostId);
    const effort = this.store.formatEffortChoiceLabel(this.hostId, bot.agentId, bot.model, bot.effort);
    return effort ? name + ' · ' + effort : name;
  }

  private detail(row: BotAboutRow): string {
    const f = this.facts;
    if (!f) return '';
    const s = botV2Strings(this.language);
    const w = botAboutWords(this.language);
    switch (row) {
      case 'identity': return f.lines === 0 ? w.noRole :
        (f.lines === 1 ? w.roleLine : w.roleLines).replace('{n}', String(f.lines));
      case 'agent': return this.agent(this.profile.bot!);
      case 'projects': return f.projects ? String(f.projects) : '';
      case 'servers': return f.servers ? String(f.servers) : '';
      case 'workspace': return this.profile.bytes === undefined ? '' : byteSizeText(this.profile.bytes);
      case 'channels': return f.privateBot
        ? (f.channels.length > 0 ? f.channels + ' · ' + w.onlyYou : w.offPrivate)
        : f.channels;
      case 'webhooks': return f.webhooks ? String(f.webhooks) : '';
      case 'routines': return f.routines === undefined ? '' : w.on.replace('{n}', String(f.routines));
      case 'others': return f.privateBot ? w.privateBot : (f.accepts ? s.allowedLabel : s.offBadge);
      case 'guardrails': return '';
      case 'notifications': return f.notifications ? w.on.replace('{n}', String(f.notifications)) : s.offBadge;
      case 'limits': return f.limits ? w.set.replace('{n}', String(f.limits)) : s.unlimitedLabel;
      case 'home': return this.profile.hostName;
      case 'lifecycle': return this.profile.bot!.paused ? s.statusPaused : '';
    }
  }

  private openRow(tab: BotSettingsTab, row: BotAboutRow): void {
    this.onOpenSettings(this.hostId, this.botId, tab, row);
  }

  private menu(): PopEntry[] {
    const rows: PopEntry[] = [];
    const bot = this.profile.bot;
    if (!bot) return rows;
    if (this.profile.newChat) {
      rows.push(PopEntry.row(this.actionLabel(true), 'new-session', this.startTap(true)).enabled(this.profile.canChat));
    }
    if (this.profile.dispatch) {
      rows.push(PopEntry.row(this.actionLabel(false), 'task-daily', this.startTap(false)).enabled(this.profile.canDispatch));
    }
    if (this.profile.togglePause) {
      const s = botStrings(this.language);
      const epoch = this.actionEpoch;
      const paused = bot.paused;
      rows.push(PopEntry.row(bot.paused ? s.resume : s.pause, bot.paused ? 'play' : 'pause',
        (): void => {
          if (epoch === this.actionEpoch && bot.hostId === this.hostId && bot.id === this.botId &&
            this.profile.state !== 'offline' && this.profile.bot?.paused === paused) this.onSetPaused(bot.hostId, bot.id, !paused);
        }).enabled(this.profile.state !== 'offline'));
    }
    if (this.profile.hub) {
      rows.push(PopEntry.row(botV2Strings(this.language).allChats, 'chat',
        (): void => this.onOpenHub(bot.hostId, bot.id)));
    }
    return rows;
  }

  private showMenu(): void {
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const stage = utils.getRectangleById('bot-about');
    const button = utils.getRectangleById('bot-about-more');
    if (!stage.size.width || !stage.size.height || !button.size.width || !button.size.height) return;
    this.anchor = {
      x: ui.px2vp(button.windowOffset.x - stage.windowOffset.x),
      y: ui.px2vp(button.windowOffset.y - stage.windowOffset.y),
      width: ui.px2vp(button.size.width), height: ui.px2vp(button.size.height),
      hostWidth: ui.px2vp(stage.size.width), hostHeight: ui.px2vp(stage.size.height),
      prefer: 'down', end: true,
    };
    this.menuOpen = true;
  }

  @Builder
  private Bar() {
    Row({ space: BarSize.gap }) {
      GlassButton({ icon: 'back', label: stringsFor(this.language).back, palette: this.palette,
        isDark: this.isDark, onTap: this.onLeave });
      Blank();
      if (this.profile.state !== 'offline') {
        GlassButton({ icon: 'refresh', label: stringsFor(this.language).acctRefresh, palette: this.palette,
          isDark: this.isDark, onTap: (): void => this.onRefresh(this.hostId, this.botId) });
      }
      if (this.profile.bot && (this.profile.newChat || this.profile.dispatch || this.profile.togglePause || this.profile.hub)) {
        GlassButton({ icon: 'more', label: stringsFor(this.language).ovMore, palette: this.palette,
          isDark: this.isDark, onTap: (): void => this.showMenu() }).id('bot-about-more');
      }
    }
    .width('100%').constraintSize({ minHeight: BarSize.top })
    .padding({ left: BarSize.edge, right: BarSize.edge });
  }

  private spendLine(): string {
    return this.spend !== undefined ? formatBotSpendLine(this.spend, this.language) : '';
  }

  private spendMissingLine(): string {
    if (this.spend === undefined) return '';
    const targets = this.store.botTargetsByHost !== undefined ? this.store.botTargetsByHost[this.hostId] : undefined;
    const authorized = this.profile.bot?.authorizedHosts;
    return formatBotSpendMissingLine(this.spend, this.language, (raw: string): string | undefined =>
      resolveBotSpendHostName(raw, this.store.hosts, this.store.hostDetailsByHost, targets, authorized));
  }

  @Builder
  private Header() {
    Column({ space: BarSize.gap }) {
      BotAvatarView({
        avatar: this.profile.bot!.avatar, avatarSize: 76, fallbackName: this.profile.bot!.name,
        botHostId: this.hostId, botId: this.botId, botUpdatedAt: this.profile.bot!.updatedAt,
        customImageUrl: this.store.botAvatarUrl(this.hostId, this.botId),
        ground: this.palette.desk, palette: this.palette, isDark: this.isDark, status: '',
        interactive: this.profile.state !== 'offline', reduceMotion: this.reduceMotion,
      });
      Text(this.profile.bot!.name)
        .fontSize(scaledFont(TypeSize.tabTitle, this.textSizeIndex)).fontWeight(FontWeight.Bold)
        .fontColor(this.palette.ink).textAlign(TextAlign.Center);
      if (this.profile.bot!.handle) {
        Text('@' + this.profile.bot!.handle).fontColor(this.palette.ink3)
          .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).textAlign(TextAlign.Center);
      }
      if (this.store.isPersonalBot(this.profile.bot!)) {
        Text(personalAgentCopy(this.language).assistantBadge).fontColor(this.palette.ink2)
          .fontSize(scaledFont(TypeSize.facts, this.textSizeIndex));
      }
      Text(this.status()).textAlign(TextAlign.Center)
        .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink2)
        .padding({ left: 12, right: 12, top: 5, bottom: 5 }).backgroundColor(this.palette.subtle)
        .borderRadius(DrawerSize.groupRadius);
      if (botRoleFirstSentence(this.profile.bot!)) {
        Text(botRoleFirstSentence(this.profile.bot!)).textAlign(TextAlign.Center)
          .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink3);
      }
      if (this.spendLine().length > 0 || this.spendMissingLine().length > 0) {
        Column({ space: 3 }) {
          if (this.spendLine().length > 0) {
            Text(this.spendLine()).textAlign(TextAlign.Center)
              .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink3)
              .width('100%');
          }
          if (this.spendMissingLine().length > 0) {
            Text(this.spendMissingLine()).textAlign(TextAlign.Center)
              .fontSize(scaledFont(TypeSize.small, this.textSizeIndex)).fontColor(this.palette.ink3)
              .width('100%');
          }
        }
        .width('100%');
      }
      if (this.profile.bot!.pausedCalls?.length) {
        Row() {
          Text(botV2Strings(this.language).pausedCallsTurnedAway.replace('{n}',
            String(this.profile.bot!.pausedCalls!.length)))
            .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex)).fontColor(this.palette.ink);
        }
        .padding(12).constraintSize({ minHeight: BarSize.button }).backgroundColor(this.palette.card)
        .borderRadius(DrawerSize.groupRadius).accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
        .onClick((): void => this.onOpenPausedCalls(this.hostId, this.botId));
      }
    }
    .width('100%');
  }

  private actionLabel(chat: boolean): string {
    return chat ? botV2Strings(this.language).newChat : botAboutWords(this.language).dispatch;
  }

  private startTap(chat: boolean): () => void {
    const hostId = this.hostId;
    const botId = this.botId;
    const epoch = this.actionEpoch;
    return (): void => {
      if (epoch !== this.actionEpoch || hostId !== this.hostId || botId !== this.botId) return;
      if (chat ? !this.profile.canChat : !this.profile.canDispatch) return;
      if (chat) this.onNewChat(hostId, botId);
      else this.onDispatch(hostId, botId);
    };
  }

  @Builder
  private Panels() {
    Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Stretch }) {
      ForEach(this.profile.panels, (panel: BotAboutPanel) => {
        Column({ space: 5 }) {
          YuyuIcon({ icon: panel === 'tasks' ? 'task-daily' : (panel === 'space' ? 'folder' : 'database'),
            iconSize: 23, tint: this.palette.ink })
            .accessibilityLevel('no-hide-descendants');
          Text(this.panelTitle(panel)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink)
            .fontSize(scaledFont(TypeSize.row, this.textSizeIndex));
          if (this.panelNote(panel)) {
            Text(this.panelNote(panel)).fontSize(scaledFont(TypeSize.facts, this.textSizeIndex))
              .fontColor(panel === 'tasks' && this.waiting > 0 ? this.palette.att : this.palette.ink3);
          }
        }
        .margin(4).flexGrow(1).width(this.textSizeIndex > 2 ? 'calc(100% - 8vp)' :
          this.language === 'en' ? 'calc(50% - 8vp)' : 'calc(33.3% - 8vp)')
        .alignItems(HorizontalAlign.Start).constraintSize({ minHeight: 96 })
        .padding(12).backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius)
        .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.panelTitle(panel) + ' ' + this.panelNote(panel))
        .onClick((): void => this.onOpenPanel(this.hostId, this.botId, panel));
      }, (panel: BotAboutPanel): string => panel);
    }
    .width('100%');
  }

  @Builder
  private Setting(tab: BotSettingsTab, row: BotAboutRow) {
    Row({ space: 12 }) {
      YuyuIcon({ icon: this.icon(row), iconSize: 20, tint: this.palette.ink2 })
        .accessibilityLevel('no-hide-descendants');
      Column({ space: 3 }) {
        Text(this.title(row)).fontColor(this.palette.ink)
          .fontSize(scaledFont(TypeSize.row, this.textSizeIndex));
        if (this.detail(row)) {
          Text(this.detail(row)).fontColor(this.palette.ink3)
            .fontSize(scaledFont(TypeSize.detail, this.textSizeIndex));
        }
      }
      .layoutWeight(1).alignItems(HorizontalAlign.Start);
      YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.faint })
        .accessibilityLevel('no-hide-descendants');
    }
    .width('100%').constraintSize({ minHeight: BarSize.button })
    .padding({ left: BarSize.edge, right: BarSize.edge, top: 12, bottom: 12 })
    .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.title(row) + ' ' + this.detail(row))
    .onClick((): void => this.openRow(tab, row));
  }

  @Builder
  private Settings() {
    ForEach(this.profile.groups, (group: BotAboutGroup) => {
      Column({ space: BarSize.gap }) {
        Text(this.groupTitle(group.tab)).fontSize(scaledFont(TypeSize.detail, this.textSizeIndex))
          .fontWeight(FontWeight.Medium).fontColor(this.palette.ink2).margin({ left: BarSize.edge });
        Column() {
          ForEach(group.rows, (row: BotAboutRow) => {
            if (row !== group.rows[0]) {
              Divider().color(this.palette.line).strokeWidth(0.5).width('88%');
            }
            this.Setting(group.tab, row);
          }, (row: BotAboutRow): string => row);
        }
        .width('100%').backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius);
      }
      .width('100%').padding(4).alignItems(HorizontalAlign.Start);
    }, (group: BotAboutGroup): string => group.tab + '/' + group.rows.join('/'));
  }

  build() {
    Stack({ alignContent: Alignment.Top }) {
      Column() {
        this.Bar();
        Refresh({ refreshing: $$this.refreshing }) {
          Scroll() {
            Column({ space: 12 }) {
              if (!this.profile.bot || this.profile.state === 'failed' || this.profile.state === 'reading') {
                Text(this.readLabel()).fontSize(scaledFont(TypeSize.row, this.textSizeIndex))
                  .fontColor(this.palette.ink2).textAlign(TextAlign.Center)
                  .padding(BarSize.edge).backgroundColor(this.palette.subtle).borderRadius(DrawerSize.groupRadius);
              }
              if (this.profile.bot) {
                this.Header();
                if (this.profile.panels.length > 0) {
                  this.Panels();
                }
                this.Settings();
              }
            }
            .constraintSize({ maxWidth: 680 }).width('100%')
            .padding({ left: 12, right: 12, top: 12, bottom: this.bottomInset + 24 });
          }
          .width('100%').height('100%').align(Alignment.Top).scrollBar(BarState.Off);
        }
        .width('100%').layoutWeight(1)
        .onRefreshing((): void => {
          if (this.profile.state === 'offline' || this.profile.state === 'reading') {
            this.refreshing = false;
            return;
          }
          this.onRefresh(this.hostId, this.botId);
        });
      }
      .width('100%').height('100%').padding({ top: this.topInset })
      .accessibilityLevel(this.menuOpen ? 'no-hide-descendants' : 'auto');
      PopMenu({
        anchor: this.anchor, entries: (): PopEntry[] => this.menu(), palette: this.palette, isDark: this.isDark,
        textSizeIndex: this.textSizeIndex, closeLabel: partsWords(this.language).closeMenu, reduceMotion: this.reduceMotion,
        open: this.menuOpen, onClose: (): void => { this.menuOpen = false; },
      });
    }
    .id('bot-about').width('100%').height('100%').backgroundColor(this.palette.desk)
    .onSizeChange((): void => { if (this.menuOpen) this.showMenu(); });
  }
}
