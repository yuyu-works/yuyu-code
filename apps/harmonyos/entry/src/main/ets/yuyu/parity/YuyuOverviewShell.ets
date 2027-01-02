import { inboxTabDot, MEDIUM_SPLIT_MIN_VP } from '@yuyu/kit';
import { needWords } from './YuyuNeedText';
import { BackArrow } from '../../components/BackStep';
import type { AppStore } from '../../state/AppStore';
import { WINDOW_WIDTH_KEY } from '../../entryability/EntryAbility';
import { backSteps } from '../../state/BackSteps';
import { resolveThreadRefBotChat } from '../../state/ThreadRefDirectory';
import { BarSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { YuyuNeedRoute } from './YuyuNeedRoute';
import { YuyuOverviewView } from './YuyuOverviewView';
import { ShellNav } from './YuyuShellNav';
import type { ParityRoute } from './YuyuShellNav';

// One destination owns both selections. A link can arrive while the tab is retained.
@Component
export struct YuyuOverviewShell {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop @Watch('targetChanged') route: ParityRoute;
  @Prop root: boolean = false;
  @Prop @Watch('syncBack') pageVisible: boolean = true;
  @Prop isWide: boolean = false;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop awaySinceMs: number = 0;
  @Prop awayDurationMs: number = 0;
  nav: ShellNav = new ShellNav();
  @State private inbox: boolean = false;
  @StorageProp(WINDOW_WIDTH_KEY) private windowWidth: number = 0;
  @State private availableWidth: number = 0;

  private splitWide(): boolean {
    if (!this.isWide) return false;
    const w = this.availableWidth > 0 ? this.availableWidth : this.windowWidth;
    return w > 0 ? w >= MEDIUM_SPLIT_MIN_VP : true;
  }
  @State private host: string = '';
  @State private target: string = '';
  @State @Watch('syncBack') private detail: string = '';
  private lastVisit: string = '';
  private step: number = 0;

  aboutToAppear(): void {
    this.targetChanged();
    this.syncBack();
  }

  aboutToDisappear(): void {
    backSteps.close(this.step);
    this.step = 0;
  }

  private targetChanged(): void {
    const key = JSON.stringify([this.route.kind, this.route.hostId, this.route.targetId, this.route.visit]);
    if (key === this.lastVisit) return;
    this.lastVisit = key;
    this.switchView(this.route.kind === 'need', this.route.hostId, this.route.targetId);
  }

  private switchView(inbox: boolean, host: string = '', target: string = ''): void {
    backSteps.close(this.step);
    this.step = 0;
    this.inbox = inbox;
    this.host = host;
    this.target = target;
    this.detail = inbox ? target : '';
    this.syncBack();
  }

  private leave(): void {
    if (this.detail || this.target) this.switchView(this.inbox);
    else if (this.root) this.nav.selectTab(0);
    else this.nav.back();
  }

  private syncBack(): void {
    if (!this.detail && !this.inbox && this.step) {
      this.target = '';
      this.host = '';
    }
    if (!this.pageVisible || !this.detail) {
      backSteps.close(this.step);
      this.step = 0;
    } else if (!this.step) {
      this.step = backSteps.open((): void => this.leave());
    }
  }

  private session(id: string): void {
    const slash = id.indexOf('/');
    if (slash <= 0 || slash === id.length - 1) return;
    const host = id.substring(0, slash);
    const entryId = this.inbox && this.route.entryId && this.route.hostId === host &&
      this.route.targetId === this.detail && this.detail.startsWith(id + '::')
      ? this.route.entryId : '';
    const session = this.store.findSession(id);
    const chat = session === undefined ? undefined : resolveThreadRefBotChat(this.store, session);
    if (chat !== undefined) {
      if (entryId) this.nav.openBotChat(chat.hostId, chat.botId, chat.chatId, entryId);
      else this.nav.openBotChat(chat.hostId, chat.botId, chat.chatId);
      return;
    }
    if (entryId) this.nav.openSession(host, id, entryId);
    else this.nav.openSession(host, id);
  }

  private inboxLabel(): string {
    const title = this.strings.ovModeInbox;
    const mark = inboxTabDot(this.store.inboxThreads());
    if (mark === 'none') return title;
    const words = needWords(this.strings.language);
    return title + '  ' + (mark === 'waiting' ? words.waiting : words.unread);
  }

  @Builder
  private Segment(inbox: boolean) {
    Text(inbox ? this.inboxLabel() : this.strings.navOverview)
      .fontSize(scaledFont(TypeSize.row, this.store.textSizeIndex)).fontWeight(this.inbox === inbox ? FontWeight.Bold : FontWeight.Medium)
      .fontColor(this.inbox === inbox ? this.palette.ink : this.palette.ink2)
      .backgroundColor(this.inbox === inbox ? this.palette.card : Color.Transparent).borderRadius(16)
      .constraintSize({ minHeight: BarSize.button }).layoutWeight(1).padding({ top: 8, bottom: 8 })
      .textAlign(TextAlign.Center).accessibilityRole(AccessibilityRoleType.BUTTON)
      .accessibilitySelected(this.inbox === inbox).onClick((): void => this.switchView(inbox));
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        if (!this.root) {
          Stack({ alignContent: Alignment.Center }) {
            BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.leave() });
          }
          .width(48).height(48).borderRadius(24)
          .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.strings.back)
          .onClick((): void => this.leave());
        }
        Row() {
          this.Segment(false);
          this.Segment(true);
        }.padding(3).borderRadius(19).backgroundColor(this.palette.subtle).layoutWeight(1)
          .constraintSize({ maxWidth: 420 });
      }.width('100%').justifyContent(FlexAlign.Center)
        .padding({ top: this.topInset + 8, bottom: 8, left: 16, right: 16 });
      Column() {
        if (this.inbox) {
          YuyuNeedRoute({
            store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
            textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
            topInset: 0, bottomInset: this.bottomInset, isWide: this.splitWide(),
            pageVisible: this.pageVisible, targetHostId: this.host, targetId: this.detail,
            onSelectTarget: (host, id) => this.switchView(true, host, id),
            onLeave: () => this.leave(), onOpenSession: id => this.session(id),
            onOpenTask: this.nav.openTask, onOpenBot: this.nav.openBot, onOpenRoutine: this.nav.openRoutine,
            onOpenBotChat: (host: string, bot: string, chat: string): void => this.nav.openBotChat(host, bot, chat),
            onOpenBotTasks: (host: string, bot: string, reqId?: string): void => this.nav.openBotTasks(host, bot, reqId),
            onOpenWaitingDevice: this.nav.openWaitingDevice, onOpenTeamMembers: this.nav.openTeamMembers,
            onOpenTaskDocument: this.nav.openTaskDocument,
            onOpenDocument: (host, id, title, version) => this.nav.openTaskDocument(host, '', id, version ?? 1, title, ''),
            onOpenArtifactLink: this.nav.openArtifactLink, onOpenLink: url => this.nav.openLink(url, this.host),
            onRepairPairing: (): void => this.nav.openComputersLink('damaged'),
          });
        } else {
          YuyuOverviewView({
            store: this.store, palette: this.palette, language: this.strings.language, isDark: this.isDark,
            textSizeIndex: this.store.textSizeIndex, reduceMotion: this.store.reduceMotion,
            topInset: 0, bottomInset: this.bottomInset, isWide: this.splitWide(),
            pageVisible: this.pageVisible, targetHostId: this.host, targetId: this.target, detailId: $detail,
            awaySinceMs: this.awaySinceMs, awayDurationMs: this.awayDurationMs,
            onOpenSession: id => this.session(id), onOpenTask: this.nav.openTask, onOpenBot: this.nav.openBot,
            onOpenRoutine: this.nav.openRoutine, onNewSession: () => this.nav.newSession(),
            onOpenInbox: (host, id) => this.switchView(true, host, 'msg:' + host + '/' + id),
            onOpenRequest: (host, id) => this.switchView(true, host, id),
            onOpenDocument: this.nav.openTaskDocument, onOpenArtifact: this.nav.openArtifact,
            onOpenArtifactLink: this.nav.openLink,
            onRepairPairing: (): void => this.nav.openComputersLink('damaged'),
          });
        }
      }.layoutWeight(1).width('100%');
    }.width('100%').height('100%').backgroundColor(this.palette.desk)
      .onAreaChange((_: Area, area: Area): void => { this.availableWidth = Number(area.width); });
  }
}
