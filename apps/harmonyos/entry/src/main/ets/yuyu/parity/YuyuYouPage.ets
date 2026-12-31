import {
  displayHostOfOrigin, emptyHarmonyUpdateSnapshot, initialAccountState, IOS_PARITY_UI, KETTU_THEME_BUILTIN_ID,
  OFFICIAL_INSTANCE_ID, TEAM_INSTANCES, YUYU_HOST, YUYU_REPOSITORY,
} from '@yuyu/kit';
import type { AccountViewState, HarmonyUpdateSnapshot } from '@yuyu/kit';
import { AccountAvatar } from '../../components/AccountParts';
import { GlassButton } from '../../components/GlassParts';
import { PopEntry, PopMenu } from '../../components/PopMenu';
import { YuyuIcon } from '../../components/YuyuIcon';
import { companyAccountView } from '../../pages/AccountPage';
import { ConnectionSettings } from '../../pages/ConnectionSettings';
import { ACCOUNT_STATE_KEY, accountMessage } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { APP_UPDATE_STATE_KEY } from '../../state/AppUpdateStore';
import { getAppVersionName } from '../../state/AppVersion';
import { formatBytes } from '../../state/DeviceCache';
import { resolveEffectiveDeviceName } from '../../state/DeviceNameModel';
import { emptyInstanceSnapshot, INSTANCE_STATE_KEY, InstanceViewSnapshot } from '../../state/InstanceStore';
import { emptyRelaySnapshot, RELAY_REGION_STATE_KEY, RelayRegionSnapshot } from '../../state/RelayRegionStore';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock, SecurityLockSnapshot } from '../../state/SecurityLockStore';
import { THEME_SELECTED_ID_KEY, THEME_SELECTED_NAME_KEY } from '../../state/ThemeStore';
import { VOLCENGINE_SELECTED } from '../../state/VoiceVault';
import { hostAdminStrings } from '../../theme/HostAdminStrings';
import { BarSize, DrawerSize, HomeSize, Motion, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { PopAnchor } from '../../theme/PopPlace';
import { providersThemesStrings } from '../../theme/ProvidersThemesStrings';
import { sessionStrings } from '../../theme/SessionStrings';
import type { YuyuStrings } from '../../theme/Strings';
import { scaledFont } from '../../theme/Typography';
import { yuyuInstanceCopy } from '../YuyuInstanceText';
import { partsWords } from '../YuyuParityText';
import { voiceText } from '../YuyuVoiceText';
import { accountMatchesInstance, canManageDevices, youBenefits, youConnections, youDeviceRows, youHelpRows, youProfile, youStarAllowed } from './YuyuYouModel';
import type { YouBenefit, YouConnections, YouProfile, YouTarget } from './YuyuYouModel';
import { youLanguageName, youWords, YouWords } from './YuyuYouText';

export type YouAccountAction = 'signIn' | 'retry' | 'cancel' | 'signOut' | 'clearSignIn';

interface Setting {
  target: YouTarget;
  icon: string;
  title: string;
  detail: string;
}

@Component
export struct YuyuYouPage {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop selected: string = '';
  // The parent measures storage and refreshes system authorization outside the drawing pass.
  @Prop storageBytes: number = -1;
  @Prop storageFailed: boolean = false;
  @Prop notificationAccess: 'unknown' | 'on' | 'off' | 'failed' | 'unsupported' = 'unknown';
  @StorageProp(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageProp(INSTANCE_STATE_KEY) instance: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageProp(RELAY_REGION_STATE_KEY) relay: RelayRegionSnapshot = emptyRelaySnapshot();
  @StorageProp(SECURITY_LOCK_STATE_KEY) security: SecurityLockSnapshot = emptySecuritySnapshot();
  @StorageProp(VOLCENGINE_SELECTED) cloudVoice: boolean = false;
  @StorageProp(THEME_SELECTED_ID_KEY) themeId: string = KETTU_THEME_BUILTIN_ID;
  @StorageProp(THEME_SELECTED_NAME_KEY) themeName: string = '';
  @StorageProp(APP_UPDATE_STATE_KEY) update: HarmonyUpdateSnapshot = emptyHarmonyUpdateSnapshot(getAppVersionName());
  @State private menuOpen: boolean = false;
  @State private anchor: PopAnchor = { x: 0, y: 0, width: 0, height: 0, hostWidth: 0, hostHeight: 0 };
  @State private compact: boolean = false;
  private scroller: Scroller = new Scroller();

  @Prop actionKey: string = '';
  onManageDevices: () => void = () => {};
  onRefresh: () => void = () => {};
  onBack: () => void = () => {};
  onOpen: (target: YouTarget) => void = () => {};
  onAccount: (action: YouAccountAction) => void = () => {};
  onStar: (hostId: string) => void = () => {};
  onDismissStar: () => void = () => {};

  private words(): YouWords {
    return youWords(this.strings.language);
  }

  private fontPoints(points: number): number {
    return scaledFont(points, this.store.textSizeIndex);
  }

  private profile(): YouProfile {
    const server = this.instance.activeInstance;
    const view = youProfile(this.account, this.instance.activeId, server.name, this.instance.policy,
      this.strings.language);
    if (this.instance.policy.isPrivateInstance && !view.id && view.state !== 'reading' && server.origin) {
      view.note = displayHostOfOrigin(server.origin);
    }
    return view;
  }

  private problem(): string {
    const profile = this.profile();
    if (profile.state === 'reading') return '';
    if (this.instance.policy.isPrivateInstance) {
      const company = companyAccountView(this.instance, this.account, this.strings.language);
      if (company.tone !== 'normal' || !profile.id) return company.title;
    }
    if (profile.state === 'failed' || profile.state === 'offline') {
      return accountMessage(this.account, this.strings.language === 'zh-CN') || this.words().accountFailed;
    }
    return '';
  }

  private connections(): YouConnections {
    return youConnections(this.store.hosts, this.store.starStateByHost, this.store.selectedHostId);
  }

  private signingIn(): boolean {
    return this.account.status === 'signingIn' &&
      accountMatchesInstance(this.account, this.instance.activeId, this.instance.policy.isPrivateInstance);
  }

  private manageTap(): () => void {
    const key = this.actionKey;
    return (): void => {
      if (key === this.actionKey && canManageDevices(this.account, this.instance.activeId, this.instance.policy)) {
        this.onManageDevices();
      }
    };
  }

  private starTap(dismiss: boolean): () => void {
    const key = this.actionKey;
    const shown = this.connections();
    return (): void => {
      if (key !== this.actionKey || !this.starShown() || this.store.starBusy) return;
      const live = this.connections();
      if (live.via !== shown.via || live.account !== shown.account) return;
      if (dismiss) this.onDismissStar();
      else this.onStar(shown.via);
    };
  }

  private starShown(): boolean {
    return this.profile().state !== 'reading' &&
      youStarAllowed(this.instance.policy, this.store.shouldShowStarPrompt());
  }

  private via(): string {
    const name = this.connections().account;
    return name ? this.strings.starViaAccount.replace('{account}', () => name) : '';
  }

  private serverLabel(): string {
    const copy = yuyuInstanceCopy(this.strings.language);
    if (this.instance.certAlert) return copy.statusCertChanged;
    return this.instance.activeId === OFFICIAL_INSTANCE_ID ? copy.serverOfficialShort : this.instance.activeInstance.name;
  }

  private relayLabel(): string {
    if (!this.instance.policy.allowOfficialRelay) return this.strings.youOff;
    if (this.profile().state === 'reading') return sessionStrings(this.strings.language).loading;
    return ConnectionSettings.summaryOf(this.account, this.relay, this.connections().hosts, this.strings);
  }

  private updateLabel(): string {
    const s = this.strings;
    const version = 'v' + this.update.currentVersion;
    if (!this.instance.policy.allowPublicUpdateCheck) return version;
    switch (this.update.status) {
      case 'checking': return s.aboutUpdateChecking;
      case 'available': return this.update.release ? s.aboutUpdateAvailable.replace('%s', this.update.release.version) : version;
      case 'error': return s.aboutUpdateFailed;
      case 'upToDate': return s.aboutUpToDate;
      default: return version + ' · ' + s.aboutUpdateCheck;
    }
  }

  private setting(target: YouTarget): Setting {
    const s = this.strings;
    const item: Setting = { target, icon: '', title: '', detail: '' };
    switch (target) {
      case 'account':
        item.icon = 'user';
        item.title = s.navAccount;
        item.detail = this.profile().value;
        break;
      case 'notifications':
        item.icon = 'bell';
        item.title = s.youNotifications;
        if (!this.instance.policy.allowVendorPush || this.notificationAccess === 'unsupported') item.detail = this.words().inApp;
        else if (this.notificationAccess === 'failed') item.detail = this.words().unread;
        else if (this.notificationAccess !== 'unknown') item.detail = this.notificationAccess === 'on' ? s.youOn : s.youOff;
        break;
      case 'appearance':
        item.icon = 'appearance';
        item.title = s.settingsAppearance;
        item.detail = this.themeId === KETTU_THEME_BUILTIN_ID || !this.themeName ?
          providersThemesStrings(s.language).themeBuiltinName : this.themeName;
        break;
      case 'input': item.icon = 'chat'; item.title = this.words().input; break;
      case 'voice':
        item.icon = 'message';
        item.title = voiceText(s.language).title;
        item.detail = this.cloudVoice ? voiceText(s.language).cloud : voiceText(s.language).system;
        break;
      case 'language':
        item.icon = 'language';
        item.title = s.settingsLanguage;
        item.detail = youLanguageName(this.store.languagePreference, s.languageSystem);
        break;
      case 'security':
        item.icon = 'lock';
        item.title = this.words().lock;
        item.detail = this.security.readFailed ? this.words().unread :
          this.security.loaded ? (this.security.enabled ? s.youOn : s.youOff) : sessionStrings(s.language).loading;
        break;
      case 'storage':
        item.icon = 'database';
        item.title = s.youStorage;
        if (this.storageFailed) item.detail = this.words().unread;
        else if (Number.isFinite(this.storageBytes) && this.storageBytes >= 0) item.detail = formatBytes(this.storageBytes);
        break;
      case 'server':
        item.icon = this.instance.policy.isPrivateInstance ? 'server-stack' : 'cloud';
        item.title = yuyuInstanceCopy(s.language).serverSectionTitle;
        item.detail = this.serverLabel();
        break;
      case 'connection': item.icon = 'relay'; item.title = s.youRelay; item.detail = this.relayLabel(); break;
      case 'name':
        item.icon = 'phone';
        item.title = s.youName;
        item.detail = resolveEffectiveDeviceName(this.store.chosenDeviceName, this.store.defaultDeviceName());
        break;
      case 'help': item.icon = 'help'; item.title = this.words().help; break;
      case 'report': item.icon = 'bug'; item.title = s.youReport; break;
      case 'whatsNew': item.icon = 'sparkles'; item.title = s.youWhatsNew; break;
      // The existing About page owns update checks, release notes and the guarded download.
      case 'about': item.icon = 'info'; item.title = s.youAbout; item.detail = this.updateLabel(); break;
      case 'appIcon': item.icon = 'apps'; item.title = s.youAppIcon; break;
    }
    return item;
  }

  private showMenu(): void {
    const ui = this.getUIContext();
    const utils = ui.getComponentUtils();
    const area = utils.getRectangleById('you-stage');
    const button = utils.getRectangleById('you-more');
    if (!area.size.width || !area.size.height || !button.size.width || !button.size.height) return;
    this.anchor = {
      id: 'you-more', x: ui.px2vp(button.windowOffset.x - area.windowOffset.x),
      y: ui.px2vp(button.windowOffset.y - area.windowOffset.y),
      width: ui.px2vp(button.size.width), height: ui.px2vp(button.size.height),
      hostWidth: ui.px2vp(area.size.width), hostHeight: ui.px2vp(area.size.height), prefer: 'down', end: true,
    };
    this.menuOpen = true;
  }

  private menu(): PopEntry[] {
    const icon = this.setting('appIcon');
    const items = [PopEntry.row(icon.title, icon.icon, (): void => this.onOpen('appIcon'))];
    const act = this.accountHandler();
    const id = this.profile().id;
    const server = this.instance.activeId;
    if (id) {
      items.push(PopEntry.row(this.strings.accountSignOut, 'logout', (): void => {
        if (id === this.profile().id && server === this.instance.activeId && !this.account.busy) {
          act('signOut');
        }
      }).dangerous());
    } else if (this.account.error === 'storage' && this.profile().state === 'failed') {
      items.push(PopEntry.row(this.words().clearSignIn, 'logout', (): void => {
        if (server === this.instance.activeId && this.account.error === 'storage' &&
          this.profile().state === 'failed' && !this.profile().id && !this.account.busy) {
          act('clearSignIn');
        }
      }).dangerous());
    }
    return items;
  }

  @Builder
  private Picture(side: number) {
    if (this.profile().id) {
      AccountAvatar({ accountId: this.profile().id, name: this.profile().name,
        url: this.profile().avatar, avatarSize: side })
        .accessibilityLevel('no-hide-descendants');
    } else if (this.instance.policy.isPrivateInstance) {
      YuyuIcon({ icon: 'server-stack', iconSize: side * 0.75, tint: this.palette.control })
        .accessibilityLevel('no-hide-descendants');
    } else {
      Image($r('app.media.startIcon')).width(side).height(side).borderRadius(side * 0.25).accessibilityLevel('no');
    }
  }

  @Builder
  private Bar() {
    Row({ space: BarSize.gap }) {
      GlassButton({ icon: 'back', label: this.strings.back, palette: this.palette, isDark: this.isDark, onTap: this.onBack });
      if (this.compact) {
        this.Picture(BarSize.avatar);
        Text(this.profile().name || this.strings.youTitle).fontColor(this.palette.ink)
          .maxFontSize(this.fontPoints(TypeSize.navTitle)).minFontSize(Math.min(13, this.fontPoints(TypeSize.navTitle)))
          .heightAdaptivePolicy(TextHeightAdaptivePolicy.MIN_FONT_SIZE_FIRST).maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).wordBreak(WordBreak.BREAK_WORD).fontWeight(FontWeight.Medium)
          .layoutWeight(1);
      } else {
        Blank();
      }
      GlassButton({ icon: 'more', label: sessionStrings(this.strings.language).more, palette: this.palette,
        isDark: this.isDark, onTap: (): void => this.showMenu() }).id('you-more');
    }
    .constraintSize({ minHeight: BarSize.top }).width('100%').padding({ left: BarSize.edge, right: BarSize.edge });
  }

  @Builder
  private Benefit(icon: string, label: string) {
    Row({ space: 12 }) {
      YuyuIcon({ icon, iconSize: 20, tint: this.palette.ink2 })
        .accessibilityLevel('no-hide-descendants');
      Text(label).fontSize(this.fontPoints(TypeSize.detail)).fontColor(this.palette.ink).layoutWeight(1);
    }.width('100%').constraintSize({ minHeight: HomeSize.row }).padding({ top: 6, bottom: 6 });
  }

  @Builder
  private Account() {
    Column({ space: BarSize.gap }) {
      this.Picture(76);
      Text(this.profile().name || this.strings.youTitle)
        .fontSize(this.fontPoints(TypeSize.tabTitle)).fontColor(this.palette.ink)
        .fontWeight(FontWeight.Bold).textAlign(TextAlign.Center).wordBreak(WordBreak.BREAK_WORD);
      if (this.profile().note) {
        Text(this.profile().note).fontColor(this.palette.ink2).textAlign(TextAlign.Center)
          .fontSize(this.fontPoints(TypeSize.detail)).wordBreak(WordBreak.BREAK_WORD);
      }
      if (this.signingIn()) {
        Text(this.strings.navAccount).fontColor(this.palette.control).fontSize(this.fontPoints(TypeSize.detail));
      } else if (this.profile().state === 'reading') {
        Text(sessionStrings(this.strings.language).loading)
          .fontColor(this.palette.ink2).fontSize(this.fontPoints(TypeSize.detail));
      } else if (this.problem()) {
        Text(this.problem()).fontColor(this.palette.ink2).fontSize(this.fontPoints(TypeSize.detail))
          .textAlign(TextAlign.Center).wordBreak(WordBreak.BREAK_WORD);
      }
    }
    .width('100%').constraintSize({ minHeight: BarSize.button }).padding({ top: BarSize.gap, bottom: BarSize.gap })
    .opacity(this.compact ? 0.88 : 1)
    .animation({ duration: this.store.reduceMotion ? 0 : Motion.bar, curve: Curve.EaseOut })
    .accessibilityGroup(true)
    .accessibilityRole(this.signingIn() || !!this.profile().id ? AccessibilityRoleType.BUTTON : AccessibilityRoleType.TEXT)
    .onClick((): void => { if (this.signingIn() || this.profile().id) this.onOpen('account'); });

    if (this.signingIn() && !this.instance.policy.isPrivateInstance) {
      Text(this.strings.actionCancel).fontSize(this.fontPoints(TypeSize.row)).fontColor(this.palette.control)
        .width('100%').constraintSize({ minHeight: BarSize.button }).padding(12).textAlign(TextAlign.Center)
        .accessibilityRole(AccessibilityRoleType.BUTTON).onClick(this.cancelTap());
    } else if (this.profile().id) {
      this.SettingsCard('account');
    } else if (this.canOpenSignIn()) {
      if (this.profile().state === 'empty' && !this.instance.policy.isPrivateInstance && this.benefits().length > 0) {
        Column() {
          ForEach(this.benefits(), (item: YouBenefit) => {
            this.Benefit(item.icon, item.title);
          }, (item: YouBenefit): string => item.title);
        }.width('100%').padding(12).backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius);
      }
      Row() {
        Text(this.signInLabel()).fontSize(this.fontPoints(TypeSize.row))
          .fontWeight(FontWeight.Medium).fontColor(this.palette.control).textAlign(TextAlign.Center).layoutWeight(1);
      }
      .width('100%').constraintSize({ minHeight: BarSize.button }).padding(12)
      .backgroundColor(this.palette.controlTint).borderRadius(HomeSize.selectedRadius)
      .accessibilityGroup(true).accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.signInLabel())
      .onClick(this.signInTap());
    }
    if (canManageDevices(this.account, this.instance.activeId, this.instance.policy)) {
      Text(this.words().manageDevices.replace('%s', YUYU_HOST))
        .fontSize(this.fontPoints(TypeSize.row)).fontColor(this.palette.control).width('100%')
        .constraintSize({ minHeight: BarSize.button }).padding(12).textAlign(TextAlign.Center)
        .accessibilityRole(AccessibilityRoleType.BUTTON).onClick(this.manageTap());
    }
  }

  private benefits(): YouBenefit[] {
    return youBenefits(this.instance.policy, this.strings.language);
  }

  private accountHandler(): (action: YouAccountAction) => void {
    const key = this.actionKey;
    const server = this.instance.activeId;
    const status = this.account.status;
    const error = this.account.error;
    const locks = this.security.locked ? -1 : securityLock.lockCount;
    return (action: YouAccountAction): void => {
      if (key === this.actionKey && server === this.instance.activeId && status === this.account.status &&
        error === this.account.error && !securityLock.isLocked && locks === securityLock.lockCount) this.onAccount(action);
    };
  }

  private cancelTap(): () => void {
    const act = this.accountHandler();
    return (): void => {
      if (this.signingIn() && !this.instance.policy.isPrivateInstance) act('cancel');
    };
  }

  private canOpenSignIn(): boolean {
    const view = this.profile();
    if (view.id || view.state === 'reading' || this.account.busy) return false;
    if (this.instance.policy.isPrivateInstance) return true;
    return view.canSignIn || (view.state !== 'empty' && this.instance.policy.allowOfficialAccount &&
      !this.instance.policy.policyBlocked && !this.instance.policy.clientUpgradeRequired);
  }

  private signInLabel(): string {
    if (this.instance.policy.isPrivateInstance) {
      const company = companyAccountView(this.instance, this.account, this.strings.language);
      return company.primaryActionLabel || this.strings.navAccount;
    }
    return this.profile().canSignIn && this.profile().state === 'empty' ? this.words().signIn : this.strings.retry;
  }

  private signInTap(): () => void {
    const act = this.accountHandler();
    return (): void => {
      const view = this.profile();
      if (!this.canOpenSignIn()) return;
      if (this.instance.policy.isPrivateInstance) {
        this.onOpen('account');
        return;
      }
      act(view.canSignIn && view.state === 'empty' ? 'signIn' : 'retry');
    };
  }

  @Builder
  private Star() {
    Column({ space: BarSize.gap }) {
      Row({ space: BarSize.gap }) {
        YuyuIcon({ icon: 'github', iconSize: 19, tint: this.palette.ink })
          .accessibilityLevel('no-hide-descendants');
        Text(YUYU_REPOSITORY).fontSize(this.fontPoints(TypeSize.facts)).fontColor(this.palette.ink2)
          .wordBreak(WordBreak.BREAK_WORD).layoutWeight(1);
        GlassButton({ icon: 'close', label: hostAdminStrings(this.strings.language).close,
          palette: this.palette, isDark: this.isDark, onTap: this.starTap(true) });
      }.width('100%');
      Text(this.strings.youStarLead + this.strings.youStarAccent)
        .fontSize(this.fontPoints(TypeSize.row)).fontColor(this.palette.ink);
      Row({ space: BarSize.gap }) {
        YuyuIcon({ icon: 'star', iconSize: 19, tint: this.palette.control })
          .accessibilityLevel('no-hide-descendants');
        Text(this.store.starBusy ? this.strings.starStarring : this.strings.youStarButton)
          .fontSize(this.fontPoints(TypeSize.detail)).fontWeight(FontWeight.Medium).flexShrink(1)
          .fontColor(this.palette.control).layoutWeight(1);
      }
      .width('100%').padding(12).constraintSize({ minHeight: BarSize.button })
      .backgroundColor(this.palette.controlTint).borderRadius(HomeSize.selectedRadius)
      .accessibilityGroup(true).accessibilityText(this.strings.youStarButton).accessibilityRole(AccessibilityRoleType.BUTTON)
      .enabled(!this.store.starBusy).onClick(this.starTap(false));
      if (this.via()) {
        Text(this.via()).fontSize(this.fontPoints(TypeSize.facts)).fontColor(this.palette.ink2)
          .wordBreak(WordBreak.BREAK_WORD);
      }
    }
    .alignItems(HorizontalAlign.Start).padding(BarSize.edge).width('100%')
    .backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius);
  }

  private rows(group: string): Setting[] {
    if (group === 'account') return [this.setting('account')];
    if (group === 'help') return youHelpRows().map(target => this.setting(target));
    return youDeviceRows(TEAM_INSTANCES).map(target => this.setting(target));
  }

  @Builder
  private SettingsCard(group: string) {
    Column() {
      ForEach(this.rows(group), (item: Setting, index: number) => {
        if (index > 0) {
          Divider().color(this.palette.lineSubtle).margin({ left: 48 });
        }
        Row({ space: 12 }) {
          YuyuIcon({ icon: item.icon, iconSize: 21, tint: this.palette.ink2 })
            .accessibilityLevel('no-hide-descendants');
          Column({ space: 3 }) {
            Text(item.title).fontSize(this.fontPoints(TypeSize.row)).fontColor(this.palette.ink);
            if (item.detail) {
              Text(item.detail).fontSize(this.fontPoints(TypeSize.facts)).fontColor(this.palette.ink2)
                .wordBreak(WordBreak.BREAK_WORD);
            }
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 })
            .accessibilityLevel('no-hide-descendants');
        }
        .constraintSize({ minHeight: HomeSize.row }).width('100%').padding(12)
        .backgroundColor(item.target === this.selected ? this.palette.controlTint : this.palette.card)
        .accessibilityGroup(true).accessibilityText(item.title + ' ' + item.detail)
        .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilitySelected(item.target === this.selected)
        .onClick((): void => this.onOpen(item.target));
      }, (item: Setting): string => JSON.stringify(item));
    }
    .width('100%').backgroundColor(this.palette.card).borderRadius(DrawerSize.groupRadius).clip(true);
  }

  build() {
    if (IOS_PARITY_UI) {
      Stack({ alignContent: Alignment.TopStart }) {
        Column() {
          this.Bar();
          Scroll(this.scroller) {
            Column({ space: 14 }) {
              this.Account();
              if (this.starShown()) {
                this.Star();
              }
              Text(this.strings.youThisDevice).fontColor(this.palette.ink2).fontSize(this.fontPoints(TypeSize.facts));
              this.SettingsCard('device');
              if (this.storageFailed || this.notificationAccess === 'failed') {
                GlassButton({ icon: 'refresh', label: this.strings.retry, palette: this.palette,
                  isDark: this.isDark, onTap: this.onRefresh });
              }
              Text(this.strings.youHelp).fontColor(this.palette.ink2).fontSize(this.fontPoints(TypeSize.facts));
              this.SettingsCard('help');
            }
            .constraintSize({ maxWidth: 720 }).width('100%').alignItems(HorizontalAlign.Start)
            .padding({ left: BarSize.edge, right: BarSize.edge, top: BarSize.edge, bottom: BarSize.edge + this.bottomInset });
          }
          .width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
          .onDidScroll((): void => {
            const compact = this.scroller.currentOffset().yOffset > 76;
            if (compact !== this.compact) this.compact = compact;
          });
        }
        .width('100%').height('100%').accessibilityLevel(this.menuOpen ? 'no-hide-descendants' : 'auto');
        PopMenu({ open: this.menuOpen, anchor: this.anchor, entries: (): PopEntry[] => this.menu(),
          palette: this.palette, isDark: this.isDark, textSizeIndex: this.store.textSizeIndex,
          closeLabel: partsWords(this.strings.language).closeMenu, reduceMotion: this.store.reduceMotion,
          onClose: (): void => { this.menuOpen = false; } });
      }
      .id('you-stage').width('100%').height('100%').backgroundColor(this.palette.desk)
      .padding({ top: this.topInset }).onSizeChange((): void => { this.menuOpen = false; });
    }
  }
}
