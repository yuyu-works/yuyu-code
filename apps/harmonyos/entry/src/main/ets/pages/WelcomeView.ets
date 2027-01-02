// First-run onboarding aligned 1:1 with g13-system & iOS PR #222 + Duo foldable/tablet adaptation:
// - Welcome stage (340 vp on phones; responsive on foldables/tablets)
// - Choose way: With a Kettu account (Free, 4 steps) vs Local (3 steps)
// - Account route: Sign in / Device limit -> Add your computers (or Install guide) -> Notifications (4 of 4)
// - Local route: Local network note -> Scan & paste (`Settings › Remote access › Add device`, `kettu pair`)
// - Uses native 3x3 TurnDots (zero circular spinners), Kettu blue switches (#3C85E9 / #4D8DFF),
//   and Liquid Glass floating corner buttons.

import { WINDOW_HEIGHT_KEY, WINDOW_WIDTH_KEY } from '../entryability/EntryAbility';
import { scannedTeamInvite } from '../state/TeamState';
import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  AccountViewState,
  COMPACT_HEIGHT_MAX_VP,
  initialAccountState,
  IOS_PARITY_UI,
  OFFICIAL_INSTANCE_ID,
  TEAM_INSTANCES,
  yuyuSiteUrl,
} from '@yuyu/kit';
import type { AppStore, LanguagePreference } from '../state/AppStore';
import {
  ACCOUNT_STATE_KEY,
  accountMessage,
  accountSession,
  confirmAccountSignOut,
  openAccountDevices,
  signInAccount,
} from '../state/AccountState';
import { ACCOUNT_COMPUTERS_KEY, AccountComputersState, emptyAccountComputers } from '../state/AccountComputers';
import { instanceStore } from '../state/InstanceStore';
import { securityLock } from '../state/SecurityLockStore';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import {
  emptyNotificationSnapshot,
  NOTIFICATION_STATE_KEY,
  notificationController,
  NotificationSnapshot,
} from '../state/NotificationController';
import {
  isValidPairingInput,
  scanPairingQrDetailed,
} from '../state/PairingScanner';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { systemTabletStrings, SystemTabletStrings } from '../theme/SystemTabletStrings';
import { YuyuType, MONO_FONT_FAMILY, scaledFont, SERIF_FONT_FAMILY } from '../theme/Typography';
import { AccountComputersSection } from '../components/AccountComputersSection';
import { YuyuButton } from '../components/YuyuControls';
import {
  choiceMenuAccessibilityText,
  choiceMenuItemOptions,
} from '../components/ChoiceMenu';
import { YuyuIcon } from '../components/YuyuIcon';
import { askLinkConfirmation } from '../components/LinkConfirmationSheet';
import { arriveBoatCenterX, isWelcomeSideBySide, seaSceneForStep, SeaScene } from '../components/OnboardingSeaLayout';
import { OnboardingChooseTiles, OnboardingHarborTile, OnboardingSeaStage } from '../components/OnboardingSeaStage';
import { OwnRelayDiscoveryCard } from '../components/OwnRelayDiscoveryCard';
import { TurnDots } from '../components/TurnDots';
import { BackArrow } from '../components/BackStep';
import { YuyuWelcomePage } from '../yuyu/parity/YuyuWelcomePage';
import { welcomeWay } from '../yuyu/parity/YuyuWelcomeSteps';
import type { WelcomeStageStep, WelcomeWay } from '../yuyu/parity/YuyuWelcomeSteps';
import { minTouchRegion } from '../theme/TouchRegion';

interface AgentTileSpec {
  media: Resource;
  mediaDark: Resource;
  angle: number;
}

interface FeaturePoint {
  icon: string;
  label: string;
}

const TILE_SIZE: number = 46;
const GITHUB_URL: string = 'https://github.com/yuyu-works/yuyu-code';

@Component
export struct WelcomeView {
  @StorageLink(ACCOUNT_STATE_KEY) @Watch('accountChanged') account: AccountViewState = initialAccountState();
  @StorageProp(ACCOUNT_COMPUTERS_KEY) devices: AccountComputersState = emptyAccountComputers();
  @StorageLink(NOTIFICATION_STATE_KEY) notifState: NotificationSnapshot = emptyNotificationSnapshot();
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop @Watch('applyInitialStep') initialStep: string = '';
  onOpenAddCompanyServer: () => void = () => {};
  onTeamInvite: () => void = () => {};

  @StorageProp(WINDOW_WIDTH_KEY) windowWidthVp: number = 390;
  @StorageProp(WINDOW_HEIGHT_KEY) windowHeightVp: number = 840;
  @State stageWidth: number = 360;
  @State viewportHeight: number = 840;
  @State private pictureLimit: number = 340;
  @State bubbleWidth: number = 120;
  @State @Watch('stepChanged') stepStack: WelcomeStageStep[] = ['welcome'];
  @State chosenWay: WelcomeWay | '' = '';
  @State pairingInput: string = '';
  @State pairingError: string = '';
  @State scanBannerError: string = '';
  @State copiedDownload: boolean = false;
  private visible: boolean = false;
  private systemRequest: number = 0;

  aboutToAppear(): void {
    this.visible = true;
    this.accountChanged();
    this.applyInitialStep();
    void this.store.refreshOwnRelayDevices();
    void notificationController.refreshPermission();
  }

  aboutToDisappear(): void {
    this.visible = false;
    this.systemRequest++;
  }

  private currentRequest(step: WelcomeStageStep): () => boolean {
    if (!IOS_PARITY_UI) return (): boolean => true;
    const request = ++this.systemRequest;
    // Every step transition replaces the stack, including Back followed by another visit to Scan.
    const path = this.stepStack;
    // A link can open and close another pairing sheet without leaving the scan step.
    const pairing = this.store.pairingRevision;
    const generation = accountSession.sessionGeneration;
    const status = this.account.status;
    const account = this.account.reading?.account.id;
    const server = instanceStore.activeScopeKey();
    const locks = securityLock.lockCount;
    return (): boolean => this.visible && request === this.systemRequest && this.store.showsOnboarding &&
      (step !== 'scan' || pairing === this.store.pairingRevision) &&
      this.stepStack === path && this.currentStep() === step && accountSession.sessionGeneration === generation &&
      this.account.status === status && this.account.reading?.account.id === account &&
      accountSession.state.status === status && accountSession.state.reading?.account.id === account &&
      instanceStore.activeScopeKey() === server && !securityLock.isLocked && securityLock.lockCount === locks;
  }

  private applyInitialStep(): void {
    if (this.initialStep === 'notifications') {
      this.chosenWay = 'account';
      this.stepStack = ['welcome', 'choose', 'computers', 'notifications'];
      this.store.onboardingStep = 'pair';
    } else if (this.initialStep === 'choose') {
      this.stepStack = ['welcome', 'choose'];
      this.store.onboardingStep = 'pair';
    } else if (this.initialStep === 'welcome') {
      this.stepStack = ['welcome'];
      this.store.onboardingStep = 'welcome';
    }
  }

  private currentStep(): WelcomeStageStep {
    if (this.store.onboardingStep === 'welcome' && this.stepStack.length === 1) {
      return 'welcome';
    }
    if (this.store.onboardingStep === 'welcome' && this.stepStack.length > 1 && this.stepStack[this.stepStack.length - 1] !== 'welcome') {
      // Respect external back press from Index.ets resetting onboardingStep to 'welcome'.
      return this.stepStack[this.stepStack.length - 1];
    }
    return this.stepStack[this.stepStack.length - 1] ?? 'welcome';
  }

  private st(): SystemTabletStrings {
    return systemTabletStrings(this.strings.language);
  }

  private isZh(): boolean {
    return this.strings.language === 'zh-CN';
  }

  private isCompactHeight(): boolean {
    return this.viewportHeight > 0 && this.viewportHeight < COMPACT_HEIGHT_MAX_VP;
  }

  private ts(base: number): number {
    return scaledFont(base, this.store.textSizeIndex);
  }

  private onComputers: boolean = false;

  private stepChanged(): void {
    const computers = this.currentStep() === 'computers';
    if (this.onComputers === computers) return;
    this.onComputers = computers;
    if (computers && this.account.status === 'signedIn' && this.devices.status === 'unavailable' &&
      this.devices.owner && this.devices.owner === this.account.reading?.account.id) {
      void this.store.refreshDevices();
    }
  }

  private pushStep(next: WelcomeStageStep): void {
    if (this.currentStep() === next) return;
    this.stepStack = this.stepStack.concat([next]);
    this.store.onboardingStep = next === 'welcome' ? 'welcome' : 'pair';
    this.scanBannerError = '';
  }

  private replaceStep(next: WelcomeStageStep): void {
    if (this.stepStack.length <= 1) {
      this.pushStep(next);
      return;
    }
    const copy = this.stepStack.slice(0, this.stepStack.length - 1);
    copy.push(next);
    this.stepStack = copy;
    this.store.onboardingStep = next === 'welcome' ? 'welcome' : 'pair';
    this.scanBannerError = '';
  }

  private goBack(): void {
    if (this.stepStack.length <= 1) {
      this.store.onboardingStep = 'welcome';
      return;
    }
    const next = this.stepStack.slice(0, this.stepStack.length - 1);
    this.stepStack = next;
    this.store.onboardingStep = next[next.length - 1] === 'welcome' ? 'welcome' : 'pair';
    this.scanBannerError = '';
  }

  private selectedAccount?: string;

  private accountChanged(): void {
    // AppStore discovers computers on account changes. Discovery failures also publish account state.
    const id = this.account.status === 'signedIn' ? this.account.reading?.account.id ?? '' : undefined;
    if (id !== undefined && id === this.selectedAccount) return;
    this.selectedAccount = id;
    const step = this.currentStep();
    if (this.account.status === 'signedIn') {
      this.chosenWay = 'account';
      if (step === 'signIn' || step === 'deviceLimit') {
        const filtered = this.stepStack.filter(
          (s: WelcomeStageStep): boolean => s !== 'signIn' && s !== 'deviceLimit',
        );
        if (filtered[filtered.length - 1] !== 'computers') {
          filtered.push('computers');
        }
        this.stepStack = filtered;
        this.store.onboardingStep = 'pair';
      }
    } else if (this.account.error === 'device_limit' && step === 'signIn') {
      this.pushStep('deviceLimit');
    }
  }

  private tiles: AgentTileSpec[] = [
    { media: $r('app.media.agent_claude_code'), mediaDark: $r('app.media.agent_claude_code_dark'), angle: -7 },
    { media: $r('app.media.agent_codex'), mediaDark: $r('app.media.agent_codex_dark'), angle: 6 },
    { media: $r('app.media.agent_opencode'), mediaDark: $r('app.media.agent_opencode_dark'), angle: 5 },
    { media: $r('app.media.agent_gemini'), mediaDark: $r('app.media.agent_gemini_dark'), angle: 4 },
  ];

  private isSideBySide(): boolean {
    return IOS_PARITY_UI && isWelcomeSideBySide(this.windowWidthVp, this.windowHeightVp);
  }

  private welcomeStageHeight(): number {
    const cap = this.isSideBySide() || !this.isCompactHeight() ? 340 : 220;
    return Math.min(cap, this.pictureLimit);
  }

  private compactStageHeight(base: number): number {
    return this.isCompactHeight() ? Math.max(132, Math.round(base * 0.66)) : base;
  }

  private languageLabel(): string {
    switch (this.store.languagePreference) {
      case 'en':
        return 'English';
      case 'zh-CN':
        return '简体中文';
      default:
        return this.strings.languageSystem;
    }
  }

  private tilePosition(index: number, stageH: number): Position {
    const w = this.stageWidth;
    const h = stageH;
    const padX = Math.max(20, Math.min(48, Math.round((w - 360) * 0.35 + 24)));
    switch (index) {
      case 0:
        return { x: padX, y: Math.round(h * 0.09) };
      case 1:
        return { x: w - padX - TILE_SIZE, y: Math.round(h * 0.14) };
      case 2:
        return { x: Math.max(padX + TILE_SIZE + 14, Math.round(w * 0.34)), y: Math.round(h * 0.06) };
      default:
        return { x: Math.max(16, padX - 2), y: Math.round(h * 0.34) };
    }
  }

  private submitPairing(raw: string): void {
    const trimmed = raw.trim();
    if (!isValidPairingInput(trimmed)) {
      this.pairingError = this.st().pairScanInvalidQr;
      return;
    }
    this.pairingError = '';
    this.scanBannerError = '';
    this.store.openPairingSheet();
    void this.store.submitPairingLink(trimmed);
  }

  private async scan(): Promise<void> {
    const current = this.currentRequest('scan');
    if (!current()) return;
    this.scanBannerError = '';
    const outcome = await scanPairingQrDetailed(this.getUIContext().getHostContext());
    if (!current()) return;
    if (outcome.status === 'invalid_payload' && scannedTeamInvite(outcome.rawValue)) {
      return;
    }
    if (outcome.status === 'ok') {
      this.pairingInput = outcome.rawValue;
      this.submitPairing(outcome.rawValue);
    } else if (outcome.status === 'permission_denied') {
      this.scanBannerError = this.st().pairScanCameraDenied;
    } else if (outcome.status === 'invalid_payload') {
      this.scanBannerError = this.st().pairScanInvalidQr;
    }
  }

  private async pasteFromClipboard(): Promise<void> {
    try {
      const data = await pasteboard.getSystemPasteboard().getData();
      const text = data.getPrimaryText();
      if (text !== undefined && text !== null && text.trim().length > 0) {
        this.pairingInput = text.trim();
        this.pairingError = '';
        this.scanBannerError = '';
      }
    } catch {
      // Clipboard empty or unreadable.
    }
  }

  private copyDownloadLink(): void {
    try {
      const downloadUrl = yuyuSiteUrl('/download/', this.strings.language === 'zh-CN');
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, downloadUrl);
      void pasteboard.getSystemPasteboard().setData(data);
      this.copiedDownload = true;
      setTimeout((): void => {
        this.copiedDownload = false;
      }, 2200);
    } catch {
      // Ignore pasteboard write errors.
    }
  }

  private triggerSignIn(): void {
    if (this.account.status === 'signingIn') {
      accountSession.cancel();
      return;
    }
    instanceStore.markServerChosen();
    void signInAccount(this.getUIContext().getHostContext(), this.isZh() ? 'zh-CN' : 'en', this.store.chosenDeviceName);
  }

  private handleChooseContinue(): void {
    // Both ways in are the official service's, and a company server stays in use when its sign-in was put off.
    if (instanceStore.activePolicy().isPrivateInstance) {
      instanceStore.switchInstance(OFFICIAL_INSTANCE_ID);
    }
    if (this.chosenWay === 'account') {
      instanceStore.markServerChosen();
      this.pushStep(this.account.status === 'signedIn' ? 'computers' : 'signIn');
    } else if (this.chosenWay === 'local') {
      instanceStore.markServerChosen();
      if (this.account.status === 'signedIn') {
        void accountSession.signOut();
      }
      this.pushStep('localNetwork');
      void this.store.refreshOwnRelayDevices();
    }
  }

  private totalSteps(): number {
    return this.chosenWay === 'local' ? 3 : 4;
  }

  private glassBorder(): string {
    return this.isDark ? '#30FFFFFF' : this.palette.line;
  }

  private async enableNotificationsAndFinish(): Promise<void> {
    const current = this.currentRequest('notifications');
    if (!current()) return;
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    await notificationController.requestPermission(ctx);
    if (current()) this.store.finishOnboarding();
  }

  private manageDevices(): void {
    void openAccountDevices(this.getUIContext().getHostContext(), this.isZh()).catch((): void => {});
  }

  private useLocal(): void {
    this.chosenWay = 'local';
    this.stepStack = ['welcome', 'choose', 'localNetwork'];
  }

  private resumeSteps(steps: WelcomeStageStep[]): void {
    this.chosenWay = welcomeWay(steps);
    this.stepStack = steps;
    this.store.onboardingStep = steps.length > 1 ? 'pair' : 'welcome';
    this.pairingInput = '';
    this.pairingError = '';
    this.scanBannerError = '';
  }

  @Builder
  private WelcomePicture() {
    Column() {
      this.WelcomeStage();
    }.width('100%').onAreaChange((_old: Area, area: Area): void => { this.stageWidth = Number(area.width); });
  }

  @Builder
  private WelcomeFields() {
    if (this.currentStep() === 'welcome') {
      if (this.account.status === 'signedIn' && this.devices.status === 'unavailable' &&
        this.devices.owner === this.account.reading?.account.id) {
        Text(this.strings.acctUnreachable).fontSize(this.ts(14)).fontColor(this.palette.ink2);
      }
    } else if (this.currentStep() === 'signIn') {
      this.SignInStatus();
    } else if (this.currentStep() === 'deviceLimit') {
      this.DeviceLimitInfo();
    } else if (this.currentStep() === 'computers') {
      this.AccountComputers();
    } else if (this.currentStep() === 'install') {
      this.InstallSteps();
    } else if (this.currentStep() === 'localNetwork') {
      this.NetworkFacts();
    } else if (this.currentStep() === 'scan') {
      this.ScanFields();
    } else if (this.currentStep() === 'notifications') {
      this.NotificationChoices();
    }
  }

  build() {
    if (IOS_PARITY_UI) {
      YuyuWelcomePage({
        store: this.store, palette: this.palette, strings: this.strings, isDark: this.isDark,
        topInset: this.topInset, bottomInset: this.bottomInset, initialStep: this.initialStep,
        account: this.account, steps: this.stepStack, choice: this.chosenWay, copied: this.copiedDownload,
        permissionGranted: this.notifState.enabled, permissionRequested: this.notifState.permissionRequested,
        languageButton: (): void => { this.LanguagePill(); },
        welcomeArt: (): void => { this.WelcomePicture(); },
        fields: (): void => { this.WelcomeFields(); },
        onResume: (steps: WelcomeStageStep[]): void => this.resumeSteps(steps), onBack: (): void => this.goBack(),
        onNext: (step: WelcomeStageStep): void => this.pushStep(step),
        onPick: (way: WelcomeWay): void => { this.chosenWay = way; },
        onContinue: (): void => this.handleChooseContinue(), onSignIn: (): void => this.triggerSignIn(),
        onClearSignIn: (): void => { void accountSession.signOut(); },
        onManageDevices: (): void => this.manageDevices(), onUseLocal: (): void => this.useLocal(),
        onCopy: (): void => this.copyDownloadLink(),
        onEnable: (): void => { void this.enableNotificationsAndFinish(); },
        onAddServer: this.onOpenAddCompanyServer, onTeamInvite: this.onTeamInvite,
        windowWidthVp: this.windowWidthVp,
        windowHeightVp: this.windowHeightVp,
        heightVp: this.viewportHeight,
        pictureLimit: this.pictureLimit,
        onPictureLimit: (limit: number): void => { this.pictureLimit = limit; },
      }).onAreaChange((_old: Area, area: Area): void => { this.viewportHeight = Number(area.height); });
    } else {
      this.OriginalWelcome();
    }
  }

  @Builder
  private OriginalWelcome() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        if (this.currentStep() === 'welcome') {
          this.WelcomeStage();
          this.WelcomeContent();
        } else if (this.currentStep() === 'choose') {
          this.HeaderSeaStage(seaSceneForStep('choose'), this.compactStageHeight(178), 'layers');
          this.ChooseContent();
        } else if (this.currentStep() === 'signIn') {
          this.HeaderSeaStage(seaSceneForStep('signIn'), this.compactStageHeight(210), 'globe');
          this.SignInContent();
        } else if (this.currentStep() === 'deviceLimit') {
          this.HeaderSeaStage(seaSceneForStep('deviceLimit'), this.compactStageHeight(170), 'alert');
          this.DeviceLimitContent();
        } else if (this.currentStep() === 'computers') {
          this.HeaderSeaStage(seaSceneForStep('computers'), this.compactStageHeight(150), 'computer');
          this.ComputersContent();
        } else if (this.currentStep() === 'install') {
          this.HeaderSeaStage(seaSceneForStep('install'), this.compactStageHeight(176), 'download');
          this.InstallContent();
        } else if (this.currentStep() === 'localNetwork') {
          this.HeaderSeaStage(seaSceneForStep('localNetwork'), this.compactStageHeight(184), 'relay');
          this.LocalNetworkContent();
        } else if (this.currentStep() === 'notifications') {
          this.NotificationsStage();
          this.NotificationsContent();
        } else {
          this.PairStage();
          this.ScanAndPasteContent();
        }
      }
      .width('100%')
      .height('100%')
      .alignItems(HorizontalAlign.Center);

      if (this.stepStack.length > 1) {
        this.BackButton();
      } else {
        Row() {
          Blank();
          this.LanguagePill();
        }
        .width('100%')
        .padding({ top: this.topInset + 8, right: 16 });
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.app)
    .onAreaChange((_oldArea: Area, newArea: Area): void => {
      if (typeof newArea.width === 'number' && newArea.width > 0) {
        this.stageWidth = newArea.width;
      }
      if (typeof newArea.height === 'number' && newArea.height > 0) {
        this.viewportHeight = newArea.height;
      }
    });
  }

  // ---------- Floating Chrome (Liquid Glass) ----------

  @Builder
  private LanguagePill() {
    Stack({ alignContent: Alignment.Center }) {
      Row({ space: 5 }) {
        YuyuIcon({ icon: 'language', iconSize: 16, tint: this.palette.ink });
        Text(this.languageLabel())
          .fontSize(this.ts(YuyuType.buttonSmall.size))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        YuyuIcon({ icon: 'chevron-down', iconSize: 13, tint: this.palette.ink3 });
      }
      .padding({ left: 13, right: 13, top: 8, bottom: 8 });
    }
    .borderRadius(999)
    .clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.glassBorder() })
    .shadow({ radius: 10, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 })
    .responseRegion(minTouchRegion(38))
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .bindMenu(this.LanguageMenu);
  }

  @Builder
  private LanguageMenu() {
    Menu() {
      this.LanguageItem('system', this.strings.languageSystem);
      this.LanguageItem('en', 'English');
      this.LanguageItem('zh-CN', '简体中文');
    }
    .backgroundColor(this.palette.raised);
  }

  @Builder
  private LanguageItem(code: LanguagePreference, label: string) {
    MenuItem(choiceMenuItemOptions(label, this.store.languagePreference === code))
      .contentFontColor(this.palette.ink)
      .accessibilityGroup(true, { accessibilityPreferred: true })
      .accessibilityText(choiceMenuAccessibilityText(label, this.store.languagePreference === code, this.strings.language))
      .onClick(() => {
        this.store.setLanguagePreference(code);
      });
  }

  @Builder
  private BackButton() {
    Stack({ alignContent: Alignment.Center }) {
      BackArrow({ iconSize: 18, tint: this.palette.ink, onBack: (): void => this.goBack() });
    }
    .width(38)
    .height(38)
    .margin({ left: 16, top: this.topInset + 8 })
    .borderRadius(19)
    .clip(true)
    .backgroundBlurStyle(BlurStyle.COMPONENT_REGULAR, {
      policy: BlurStyleActivePolicy.ALWAYS_ACTIVE,
      colorMode: this.isDark ? ThemeColorMode.DARK : ThemeColorMode.LIGHT,
      inactiveColor: this.palette.card,
    })
    .border({ width: 0.5, color: this.glassBorder() })
    .shadow({ radius: 10, color: this.isDark ? '#38000000' : '#14000000', offsetY: 2 })
    .responseRegion({ x: -5, y: -5, width: 48, height: 48 })
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityText(this.st().onbBack)
    .onClick((): void => {
      this.goBack();
    });
  }

  @Builder
  private ProgressRow(current: number, total: number) {
    Row({ space: 8 }) {
      Row({ space: 4 }) {
        ForEach(total === 3 ? [1, 2, 3] : [1, 2, 3, 4], (i: number) => {
          Row()
            .height(6)
            .width(i === current ? 16 : 6)
            .borderRadius(3)
            .backgroundColor(i === current ? this.palette.ink : this.palette.lineStrong);
        }, (i: number): string => `progress-${total}-${i}`);
      }
      Text(this.st().onbStepOf.replace('{current}', String(current)).replace('{total}', String(total)))
        .fontSize(this.ts(YuyuType.facts.size))
        .fontColor(this.palette.ink3);
    }
  }

  @Builder
  private HeaderSeaStage(scene: SeaScene, heightVp: number, icon: string) {
    Column() {
      if (scene === 'light') {
        OnboardingSeaStage({
          scene,
          dark: this.isDark,
          stageHeight: heightVp,
          alignContent: Alignment.TopStart,
        }) {
          OnboardingChooseTiles({
            stageHeight: heightVp,
            topOffset: this.topInset * 0.5,
            dark: this.isDark,
            palette: this.palette,
          });
        }
      } else if (scene === 'harbor') {
        OnboardingSeaStage({
          scene,
          dark: this.isDark,
          stageHeight: heightVp,
          alignContent: Alignment.TopEnd,
        }) {
          OnboardingHarborTile({
            stageHeight: heightVp,
            topOffset: this.topInset * 0.5,
            dark: this.isDark,
            palette: this.palette,
          });
        }
      } else {
        OnboardingSeaStage({
          scene,
          dark: this.isDark,
          stageHeight: heightVp,
        }) {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({ icon, iconSize: 28, tint: this.palette.ink });
          }
          .width(64)
          .height(64)
          .borderRadius(18)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .shadow({ radius: 18, color: this.isDark ? '#44000000' : '#201E325A', offsetY: 6 })
          .margin({ top: this.topInset * 0.5 });
        }
      }
    }
    .width('100%');
  }

  // ---------- Step 0: Welcome ----------

  private greetingLeft(): number {
    const w = this.stageWidth;
    const width = Math.min(this.bubbleWidth, this.greetingMaxWidth());
    const padX = Math.max(20, Math.min(48, Math.round((w - 360) * 0.35 + 24)));
    const minLeft = this.isCompactHeight() ? 16 : Math.max(16, padX - 2) + TILE_SIZE + 12;
    const boatX = arriveBoatCenterX(w, this.welcomeStageHeight());
    if (this.welcomeStageHeight() < 150 && boatX - width > 48) {
      return Math.round(boatX - width - 40);
    }
    const left = Math.max(minLeft, Math.round(boatX - width * 0.62));
    return Math.max(10, Math.min(left, w - width - 10));
  }

  private greetingMaxWidth(): number {
    return Math.max(0, this.stageWidth - 20);
  }

  @Builder
  private WelcomeStage() {
    Column() {
      OnboardingSeaStage({
        scene: seaSceneForStep('welcome'),
        dark: this.isDark,
        initialWidth: this.stageWidth,
        stageHeight: this.welcomeStageHeight(),
        alignContent: Alignment.TopStart,
      }) {
        if (!this.isCompactHeight()) {
          this.AgentTile(0);
          this.AgentTile(1);
          this.AgentTile(2);
          this.AgentTile(3);
        }

        Text(this.strings.onbGreeting)
          .constraintSize({ maxWidth: this.greetingMaxWidth() })
          .fontSize(YuyuType.buttonSmall.size)
          .maxFontScale(1)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .padding({ left: 12, right: 12, top: 6, bottom: 6 })
          .backgroundColor(this.palette.card)
          .borderRadius({ topLeft: 14, topRight: 14, bottomRight: 14, bottomLeft: 4 })
          .border({ width: 0.5, color: this.palette.line, radius: { topLeft: 14, topRight: 14, bottomRight: 14, bottomLeft: 4 } })
          .shadow({ radius: 12, color: this.isDark ? '#66000000' : '#221E325A', offsetY: 4 })
          .onAreaChange((_o: Area, n: Area) => {
            this.bubbleWidth = Number(n.width);
          })
          .position({
            x: this.greetingLeft(),
            y: this.isCompactHeight() ? Math.max(6, Math.round(this.welcomeStageHeight() * 0.4 - 38)) :
              Math.round(this.welcomeStageHeight() * 0.29),
          });
      }
    }
    .width('100%')
    .transition(TransitionEffect.OPACITY.animation({ duration: this.store.reduceMotion ? 0 : 340 }));
  }

  @Builder
  private AgentTile(index: number) {
    Stack() {
      Image(this.isDark ? this.tiles[index].mediaDark : this.tiles[index].media)
        .width(24)
        .height(24)
        .objectFit(ImageFit.Contain);
    }
    .width(TILE_SIZE)
    .height(TILE_SIZE)
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({ width: 0.5, color: this.palette.line })
    .shadow({ radius: 16, color: '#331E325A', offsetY: 4 })
    .rotate({ angle: this.tiles[index].angle })
    .position(this.tilePosition(index, this.welcomeStageHeight()));
  }

  @Builder
  private WelcomeContent() {
    Column() {
      Scroll() {
        Column() {
          Text(this.strings.onbWelcomeTitle)
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(this.ts(31))
            .lineHeight(this.ts(37))
            .fontColor(this.palette.ink)
            .width('100%');
          Text(this.st().onbWelcomeLead)
            .fontSize(this.ts(16))
            .lineHeight(this.ts(23))
            .fontColor(this.palette.ink2)
            .width('100%')
            .margin({ top: 10 });
          Row({ space: 12 }) {
            this.HighlightBadge('globe', this.strings.onbAnyNetwork);
            this.HighlightBadge('lock', this.strings.onbEncrypted);
          }
          .width('100%')
          .margin({ top: 18 });
          this.WelcomeFields();
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);

      Column({ space: 10 }) {
        YuyuButton({
          text: this.st().onbGetStarted,
          icon: 'chevron-right',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.pushStep('choose');
          },
        });
        Row({ space: 6 }) {
          YuyuIcon({ icon: 'shield-check', iconSize: 14, tint: this.palette.ink3 });
          Text(this.st().onbFooterOpenSource)
            .fontSize(this.ts(YuyuType.facts.size))
            .fontColor(this.palette.ink3);
        }
        .margin({ top: 2 });
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center)
      .padding({ top: 8, bottom: 14 + this.bottomInset });
    }
    .layoutWeight(1)
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: 24, right: 24 });
  }

  @Builder
  private HighlightBadge(icon: string, label: string) {
    Row({ space: 6 }) {
      YuyuIcon({ icon: icon, iconSize: 14, tint: this.palette.ink2 });
      Text(label)
        .fontSize(this.ts(YuyuType.facts.size))
        .fontColor(this.palette.ink2)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
    }
    .layoutWeight(1)
    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
    .backgroundColor(this.palette.subtle)
    .borderRadius(10);
  }

  // ---------- Step 1: Choose way (Account vs Local, g13-system/choose.html) ----------

  @Builder
  private WayOptionCard(
    way: WelcomeWay,
    title: string,
    detail: string,
    badge: string,
    icon: string,
    points: FeaturePoint[],
    showMethods: boolean,
  ) {
    Column({ space: 10 }) {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({
            icon,
            iconSize: 20,
            tint: this.palette.ink2,
          });
        }
        .width(40)
        .height(40)
        .borderRadius(11)
        .backgroundColor(this.palette.subtle);

        Column({ space: 2 }) {
          Row({ space: 7 }) {
            Text(title)
              .fontSize(this.ts(16))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink);
            if (badge.length > 0) {
              Text(badge)
                .fontSize(this.ts(11.5))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2)
                .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                .backgroundColor(this.palette.subtle)
                .borderRadius(999);
            }
          }
          .alignItems(VerticalAlign.Center);

          Text(detail)
            .fontSize(this.ts(13.5))
            .fontColor(this.palette.ink2)
            .width('100%');
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        // Radio indicator (Kettu blue)
        Stack({ alignContent: Alignment.Center }) {
          if (this.chosenWay === way) {
            Column()
              .width(20)
              .height(20)
              .borderRadius(10)
              .backgroundColor(this.palette.control);
            Column()
              .width(8)
              .height(8)
              .borderRadius(4)
              .backgroundColor(this.palette.onFill);
          } else {
            Column()
              .width(20)
              .height(20)
              .borderRadius(10)
              .border({ width: 1.5, color: this.palette.lineStrong });
          }
        }
        .width(20)
        .height(20);
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);

      // 2x2 feature grid
      Column({ space: 7 }) {
        Row({ space: 8 }) {
          this.WayPointCell(points[0]);
          this.WayPointCell(points[1]);
        }
        .width('100%');
        Row({ space: 8 }) {
          this.WayPointCell(points[2]);
          this.WayPointCell(points[3]);
        }
        .width('100%');
      }
      .width('100%');

      if (showMethods) {
        Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
        Row() {
          Text(`Apple · GitHub · Google · ${this.st().onbSignInMethodEmail}`)
            .fontSize(this.ts(12.5))
            .fontColor(this.palette.ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .width('100%');
      }
    }
    .width('100%')
    .padding(14)
    .backgroundColor(this.chosenWay === way ? this.palette.controlTint : this.palette.card)
    .borderRadius(18)
    .border({
      width: this.chosenWay === way ? 1.5 : 0.5,
      color: this.chosenWay === way ? this.palette.control : this.palette.line,
    })
    .onClick((): void => {
      this.chosenWay = way;
    });
  }

  @Builder
  private WayPointCell(point: FeaturePoint) {
    Row({ space: 6 }) {
      YuyuIcon({ icon: point.icon, iconSize: 14, tint: this.palette.iconInk });
      Text(point.label)
        .fontSize(this.ts(13))
        .fontColor(this.palette.ink2)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
    }
    .layoutWeight(1)
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private ChooseContent() {
    Column() {
      Scroll() {
        Column({ space: 12 }) {
          this.ProgressRow(1, this.totalSteps());
          Text(this.st().onbChooseTitle)
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(this.ts(28))
            .lineHeight(this.ts(34))
            .fontColor(this.palette.ink)
            .width('100%');
          Text(this.st().onbChooseLead)
            .fontSize(this.ts(15))
            .lineHeight(this.ts(21))
            .fontColor(this.palette.ink2)
            .width('100%');

          this.WayOptionCard(
            'account',
            this.st().onbWayAccountTitle,
            this.st().onbWayAccountDetail,
            this.st().onbFreeBadge,
            'globe',
            [
              { icon: 'globe', label: this.st().onbWayAccountPtNetwork },
              { icon: 'bell', label: this.st().onbWayAccountPtNotifs },
              { icon: 'bolt', label: this.st().onbWayAccountPtOneTap },
              { icon: 'lock', label: this.st().onbWayAccountPtEncrypted },
            ],
            true,
          );

          this.WayOptionCard(
            'local',
            this.st().onbWayLocalTitle,
            this.st().onbWayLocalDetail,
            '',
            'computer',
            [
              { icon: 'relay', label: this.st().onbWayLocalPtLan },
              { icon: 'scan', label: this.st().onbWayLocalPtScan },
              { icon: 'user', label: this.st().onbWayLocalPtNoAccount },
              { icon: 'home', label: this.st().onbWayLocalPtStaysLocal },
            ],
            false,
          );

          // Company server link row below the two main cards (behind TEAM_INSTANCES default-off gate)
          if (TEAM_INSTANCES) {
            Row() {
              Text(yuyuInstanceCopy(this.strings.language).welcomeCompanyServerTitle)
                .fontSize(this.ts(13.5))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .textAlign(TextAlign.Center);
            }
            .width('100%')
            .constraintSize({ minHeight: 44 })
            .justifyContent(FlexAlign.Center)
            .alignItems(VerticalAlign.Center)
            .accessibilityGroup(true)
            .onClick((): void => {
              this.onOpenAddCompanyServer();
            });
            Text(this.strings.language === 'zh-CN' ? '查看团队邀请' : 'View a team invite')
              .fontSize(this.ts(13.5))
              .fontColor(this.palette.control)
              .textAlign(TextAlign.Center)
              .width('100%')
              .constraintSize({ minHeight: 44 })
              .onClick((): void => this.onTeamInvite());
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ bottom: 12 });
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);

      Column({ space: 8 }) {
        YuyuButton({
          text: this.st().onbContinue,
          palette: this.palette,
          enabledState: this.chosenWay.length > 0,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.handleChooseContinue(),
        });
      }
      .width('100%')
      .padding({ top: 8, bottom: 14 + this.bottomInset });
    }
    .layoutWeight(1)
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: 24, right: 24 });
  }

  // ---------- Step 2 (Account): Sign in & Device limit ----------

  @Builder
  private SignInStatus() {
    if (accountMessage(this.account, this.isZh()).length > 0) {
      Text(accountMessage(this.account, this.isZh()))
        .fontSize(this.ts(YuyuType.facts.size))
        .fontColor(this.account.error.length > 0 ? this.palette.dangerStrong : this.palette.ink2)
        .width('100%');
    }

    if (this.account.status === 'signingIn') {
      Row({ space: 10 }) {
        TurnDots({
          phase: 'chase',
          color: this.palette.ink3,
          dotGridSize: 16,
          reduceMotion: this.store.reduceMotion,
        });
        Text(this.strings.connecting)
          .fontSize(this.ts(14))
          .fontColor(this.palette.ink2);
      }
      .margin({ top: 8 });
    }
  }

  @Builder
  private SignInContent() {
    Column() {
      Scroll() {
        Column({ space: 12 }) {
          this.ProgressRow(2, 4);
          Text(this.st().onbSignInTitle)
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(this.ts(28))
            .lineHeight(this.ts(34))
            .fontColor(this.palette.ink)
            .width('100%');
          Text(this.st().onbSignInLead)
            .fontSize(this.ts(15))
            .lineHeight(this.ts(22))
            .fontColor(this.palette.ink2)
            .width('100%');

          this.SignInStatus();
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off);

      Column({ space: 10 }) {
        YuyuButton({
          text: this.account.status === 'signingIn' ? this.st().onbCancel : this.st().onbContinueWithKettu,
          icon: this.account.status === 'signingIn' ? 'close' : 'external',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.triggerSignIn(),
        });
        if (this.account.error === 'storage') {
          YuyuButton({
            text: this.isZh() ? '清除本机登录信息' : 'Clear saved sign-in',
            buttonStyle: 'subtle',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => { void accountSession.signOut(); },
          });
        }
        Row({ space: 6 }) {
          YuyuIcon({ icon: 'lock', iconSize: 14, tint: this.palette.ink3 });
          Text(this.st().onbSignInSecureSheetNote)
            .fontSize(this.ts(YuyuType.facts.size))
            .fontColor(this.palette.ink3)
            .layoutWeight(1);
        }
        .width('100%');
      }
      .width('100%')
      .padding({ top: 8, bottom: 14 + this.bottomInset });
    }
    .layoutWeight(1)
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: 24, right: 24 });
  }

  @Builder
  private DeviceLimitInfo() {
    Row({ space: 10 }) {
      YuyuIcon({ icon: 'info', iconSize: 16, tint: this.palette.warning });
      Text(this.st().onbDeviceLimitInfo)
        .fontSize(this.ts(13.5))
        .lineHeight(this.ts(20))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
    }
    .width('100%')
    .padding(14)
    .backgroundColor(this.palette.warningTint)
    .borderRadius(14)
    .alignItems(VerticalAlign.Top)
    .margin({ top: 6 });
  }

  @Builder
  private DeviceLimitContent() {
    Column() {
      Scroll() {
        Column({ space: 12 }) {
          this.ProgressRow(2, 4);
          Text(this.st().onbDeviceLimitTitle)
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(this.ts(28))
            .lineHeight(this.ts(34))
            .fontColor(this.palette.ink)
            .width('100%');
          Text(this.st().onbDeviceLimitLead)
            .fontSize(this.ts(15))
            .lineHeight(this.ts(22))
            .fontColor(this.palette.ink2)
            .width('100%');

          this.DeviceLimitInfo();
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off);

      Column({ space: 8 }) {
        YuyuButton({
          text: this.st().onbManageDevices,
          icon: 'external',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.manageDevices();
          },
        });
        YuyuButton({
          text: this.st().onbTryAgain,
          buttonStyle: 'subtle',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.triggerSignIn(),
        });
        YuyuButton({
          text: this.st().onbUseLocalInstead,
          buttonStyle: 'ghost',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.useLocal();
          },
        });
      }
      .width('100%')
      .padding({ top: 8, bottom: 14 + this.bottomInset });
    }
    .layoutWeight(1)
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: 24, right: 24 });
  }

  // ---------- Step 3 (Account): Add your computers ----------

  @Builder
  private AccountComputers() {
    AccountComputersSection({
      store: this.store,
      palette: this.palette,
      strings: this.strings,
    });

    // Extra rows: Scan a pairing code + Get Kettu on another computer
    Column({ space: 0 }) {
      this.ActionListRow(
        'scan',
        this.st().onbScanCodeRowTitle,
        this.st().onbScanCodeRowNote,
        (): void => this.pushStep('scan'),
      );
      Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 52 });
      this.ActionListRow(
        'download',
        this.st().onbInstallRowTitle,
        this.st().onbInstallRowNote,
        (): void => this.pushStep('install'),
      );
    }
    .width('100%')
    .backgroundColor(this.palette.card)
    .borderRadius(16)
    .border({ width: 0.5, color: this.palette.line });

    if (this.account.status === 'signedIn') {
      Row() {
        YuyuButton({
          text: this.isZh() ? '退出账号' : 'Sign out',
          buttonStyle: 'ghost',
          compact: true,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            void confirmAccountSignOut(this.getUIContext(), this.isZh()).catch((): void => {
              try {
                this.getUIContext().getPromptAction().showToast({
                  message: this.isZh() ? '无法弹出退出确认框，请重试' : 'Could not open sign-out confirmation',
                });
              } catch {
                // Ignore prompt toast errors.
              }
            });
          },
        });
      }
      .width('100%');
    }
  }

  @Builder
  private ComputersContent() {
    Column() {
      Scroll() {
        Column({ space: 12 }) {
          this.ProgressRow(3, 4);
          Text(this.st().onbAddComputersTitle)
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(this.ts(28))
            .lineHeight(this.ts(34))
            .fontColor(this.palette.ink)
            .width('100%');
          Text(
            (this.account.reading?.account.email ?? '').length > 0
              ? this.st().onbAddComputersLeadEmail.replace('{email}', this.account.reading!.account.email)
              : this.st().onbAddComputersLeadGeneric,
          )
            .fontSize(this.ts(15))
            .lineHeight(this.ts(21))
            .fontColor(this.palette.ink2)
            .width('100%');

          this.AccountComputers();
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ bottom: 14 });
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);

      Row({ space: 10 }) {
        Column() {
          YuyuButton({
            text: this.st().onbSkipForNow,
            buttonStyle: 'subtle',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.store.finishOnboarding(),
          });
        }
        .layoutWeight(1);

        Column() {
          YuyuButton({
            text: this.st().onbContinue,
            palette: this.palette,
            enabledState: this.store.hosts.length > 0,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.pushStep('notifications'),
          });
        }
        .layoutWeight(1);
      }
      .width('100%')
      .padding({ top: 8, bottom: 14 + this.bottomInset });
    }
    .layoutWeight(1)
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: 24, right: 24 });
  }

  @Builder
  private ActionListRow(icon: string, title: string, note: string, onTap: () => void) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon, iconSize: 18, tint: this.palette.ink2 });
      }
      .width(36)
      .height(36)
      .borderRadius(10)
      .backgroundColor(this.palette.subtle);

      Column({ space: 2 }) {
        Text(title)
          .fontSize(this.ts(15))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(note)
          .fontSize(this.ts(12.5))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.faint });
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 11, bottom: 11 })
    .alignItems(VerticalAlign.Center)
    .onClick((): void => onTap());
  }

  // ---------- Install Guide (Account / Local) ----------

  @Builder
  private NumberedRow(num: number, text: string, showCopy: boolean = false, showWaiting: boolean = false) {
    Row({ space: 12 }) {
      Text(`${num}`)
        .fontSize(this.ts(12.5))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink2)
        .width(24)
        .height(24)
        .textAlign(TextAlign.Center)
        .borderRadius(12)
        .backgroundColor(this.palette.subtle);

      Text(text)
        .fontSize(this.ts(14.5))
        .lineHeight(this.ts(21))
        .fontColor(this.palette.ink2)
        .layoutWeight(1);

      if (showCopy) {
        Row({ space: 4 }) {
          YuyuIcon({
            icon: this.copiedDownload ? 'check' : 'copy',
            iconSize: 14,
            tint: this.copiedDownload ? this.palette.ok : this.palette.primaryInk,
          });
          Text(this.copiedDownload ? this.st().onbCopied : this.st().onbCopyLink)
            .fontSize(this.ts(12.5))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.copiedDownload ? this.palette.ok : this.palette.primaryInk);
        }
        .padding({ left: 8, right: 8, top: 4, bottom: 4 })
        .backgroundColor(this.copiedDownload ? this.palette.successTint : this.palette.primaryBg)
        .borderRadius(8)
        .onClick((): void => this.copyDownloadLink());
      } else if (showWaiting) {
        TurnDots({
          phase: 'think',
          color: this.palette.ink3,
          dotGridSize: 14,
          reduceMotion: this.store.reduceMotion,
        });
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private InstallSteps() {
    Column({ space: 14 }) {
      this.NumberedRow(1, this.st().onbInstallStep1Prefix, true, false);
      if (this.chosenWay === 'local') {
        this.NumberedRow(2, this.st().onbInstallStep2Local);
        this.NumberedRow(3, this.st().onbInstallStep3Local);
      } else {
        this.NumberedRow(
          2,
          (this.account.reading?.account.email ?? '').length > 0
            ? this.st().onbInstallStep2AccountEmail.replace('{email}', this.account.reading!.account.email)
            : this.st().onbInstallStep2Account,
        );
        this.NumberedRow(3, this.st().onbInstallStep3Account, false, true);
      }
    }
    .width('100%')
    .padding(14)
    .backgroundColor(this.palette.card)
    .borderRadius(16)
    .border({ width: 0.5, color: this.palette.line })
    .margin({ top: 4 });
  }

  @Builder
  private InstallContent() {
    Column() {
      Scroll() {
        Column({ space: 14 }) {
          this.ProgressRow(3, this.totalSteps());
          Text(this.st().onbInstallTitle)
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(this.ts(28))
            .lineHeight(this.ts(34))
            .fontColor(this.palette.ink)
            .width('100%');
          Text(this.chosenWay === 'local' ? this.st().onbInstallLeadLocal : this.st().onbInstallLeadAccount)
            .fontSize(this.ts(15))
            .lineHeight(this.ts(21))
            .fontColor(this.palette.ink2)
            .width('100%');

          this.InstallSteps();
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off);

      Column({ space: 8 }) {
        YuyuButton({
          text: this.st().onbCopyLink,
          icon: 'copy',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.copyDownloadLink(),
        });
        YuyuButton({
          text: this.chosenWay === 'local' ? this.st().onbIveInstalledIt : this.st().onbSkipForNow,
          buttonStyle: 'ghost',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            if (this.chosenWay === 'local') {
              this.replaceStep('scan');
            } else {
              this.store.finishOnboarding();
            }
          },
        });
      }
      .width('100%')
      .padding({ top: 8, bottom: 14 + this.bottomInset });
    }
    .layoutWeight(1)
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: 24, right: 24 });
  }

  // ---------- Local Step 2: Local network note ----------

  @Builder
  private NetworkFacts() {
    Column({ space: 12 }) {
      this.FactRow('relay', this.st().onbLocalNetFact1);
      this.FactRow('bell-off', this.st().onbLocalNetFact2);
    }
    .width('100%')
    .padding(14)
    .backgroundColor(this.palette.card)
    .borderRadius(16)
    .border({ width: 0.5, color: this.palette.line });
  }

  @Builder
  private LocalNetworkContent() {
    Column() {
      Scroll() {
        Column({ space: 14 }) {
          this.ProgressRow(2, 3);
          Text(this.st().onbLocalNetTitle)
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(this.ts(28))
            .lineHeight(this.ts(34))
            .fontColor(this.palette.ink)
            .width('100%');
          Text(this.st().onbLocalNetLead)
            .fontSize(this.ts(15))
            .lineHeight(this.ts(22))
            .fontColor(this.palette.ink2)
            .width('100%');

          this.NetworkFacts();
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off);

      Column() {
        YuyuButton({
          text: this.st().onbContinue,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.pushStep('scan'),
        });
      }
      .width('100%')
      .padding({ top: 8, bottom: 14 + this.bottomInset });
    }
    .layoutWeight(1)
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: 24, right: 24 });
  }

  @Builder
  private FactRow(icon: string, text: string) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon, iconSize: 16, tint: this.palette.ink2 });
      }
      .width(28)
      .height(28)
      .borderRadius(8)
      .backgroundColor(this.palette.subtle);

      Text(text)
        .fontSize(this.ts(14))
        .lineHeight(this.ts(20))
        .fontColor(this.palette.ink2)
        .layoutWeight(1);
    }
    .width('100%')
    .alignItems(VerticalAlign.Top);
  }

  // ---------- Step 3 (Local / Manual): Scan & Paste ----------

  @Builder
  private PairStage() {
    Column() {
      OnboardingSeaStage({
        scene: seaSceneForStep('scan'),
        dark: this.isDark,
        stageHeight: this.compactStageHeight(216),
      }) {
        Column() {
          Row({ space: 5 }) {
            ForEach([0, 1, 2], (i: number) => {
              Row().width(6).height(6).borderRadius(3).backgroundColor(this.palette.lineStrong);
            }, (i: number): string => `dot-${i}`);
          }
          .width('100%');
          Stack() {
            YuyuIcon({ icon: 'scan', iconSize: 34, tint: this.palette.ink });
          }
          .width(62)
          .height(62)
          .margin({ top: 8 })
          .backgroundColor(this.palette.subtle)
          .borderRadius(12)
          .border({ width: 0.5, color: this.palette.line });
          Text(this.st().onbAddDevicePath)
            .fontSize(this.ts(11.5))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .margin({ top: 8 })
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .width(244)
        .padding(12)
        .backgroundColor(this.palette.card)
        .borderRadius(16)
        .border({ width: 0.5, color: this.palette.line })
        .shadow({ radius: 22, color: '#29000000', offsetY: 6 })
        .rotate({ angle: -2.5 })
        .margin({ top: this.topInset * 0.5 });
      }
    }
    .width('100%');
  }

  @Builder
  private ScanFields() {
    Column({ space: 10 }) {
      this.NumberedRow(1, this.st().onbScanStep1);
      this.NumberedRow(2, this.st().onbScanStep2);
      this.NumberedRow(3, this.st().onbScanStep3);
    }
    .width('100%')
    .padding(12)
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({ width: 0.5, color: this.palette.line });

    YuyuButton({
      text: this.st().onbScanCodeAction,
      icon: 'scan',
      palette: this.palette,
      textSizeIndex: this.store.textSizeIndex,
      onTap: (): void => {
        void this.scan();
      },
    });

    if (this.scanBannerError.length > 0) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'camera', iconSize: 16, tint: this.palette.dangerStrong });
        Text(this.scanBannerError)
          .fontSize(this.ts(13))
          .lineHeight(this.ts(19))
          .fontColor(this.palette.dangerStrong)
          .layoutWeight(1);
      }
      .width('100%')
      .padding(12)
      .backgroundColor(this.palette.dangerTint)
      .borderRadius(12)
      .border({ width: 0.5, color: this.palette.dangerBorder })
      .alignItems(VerticalAlign.Top);
    }

    this.PasteCard();

    OwnRelayDiscoveryCard({
      store: this.store,
      palette: this.palette,
      strings: this.strings,
      compact: true,
    });
  }

  @Builder
  private ScanAndPasteContent() {
    Column() {
      Scroll() {
        Column({ space: 12 }) {
          this.ProgressRow(3, this.totalSteps());
          Text(this.st().onbScanStepsTitle)
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(this.ts(27))
            .lineHeight(this.ts(33))
            .fontColor(this.palette.ink)
            .width('100%');

          this.ScanFields();
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ bottom: 14 });
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);

      Column({ space: 6 }) {
        YuyuButton({
          text: this.st().onbNoKettuYet,
          buttonStyle: 'ghost',
          compact: true,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.pushStep('install'),
        });
        YuyuButton({
          text: this.store.hosts.length > 0 ? this.st().onbContinue : this.st().onbSkipForNow,
          buttonStyle: this.store.hosts.length > 0 ? 'primary' : 'subtle',
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            if (this.store.hosts.length > 0) {
              this.pushStep('notifications');
            } else {
              this.store.finishOnboarding();
            }
          },
        });
      }
      .width('100%')
      .padding({ top: 6, bottom: 14 + this.bottomInset });
    }
    .layoutWeight(1)
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: 24, right: 24 });
  }

  @Builder
  private PasteCard() {
    Column() {
      Row() {
        Text(this.st().onbEnterCodeManually)
          .fontSize(this.ts(YuyuType.section.size))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink3)
          .layoutWeight(1);
        PasteButton({ text: PasteDescription.PASTE, buttonType: ButtonType.Normal })
          .fontSize(this.ts(YuyuType.buttonSmall.size))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.primaryInk)
          .backgroundColor(this.palette.subtle)
          .borderRadius(8)
          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
          .onClick((_event: ClickEvent, result: PasteButtonOnClickResult) => {
            if (result === PasteButtonOnClickResult.SUCCESS) {
              void this.pasteFromClipboard();
            }
          });
      }
      .width('100%');

      TextArea({ placeholder: this.strings.pairLinkPlaceholder, text: this.pairingInput })
        .fontFamily(MONO_FONT_FAMILY)
        .fontSize(this.ts(YuyuType.code.size))
        .fontColor(this.palette.ink)
        .placeholderColor(this.palette.faint)
        .placeholderFont({ size: this.ts(YuyuType.code.size), family: MONO_FONT_FAMILY })
        .caretColor(this.palette.control)
        .backgroundColor(this.palette.subtle)
        .borderRadius(10)
        .border({ width: 0.5, color: this.palette.line })
        .padding(12)
        .constraintSize({ minHeight: 12 * 2 + this.ts(YuyuType.code.lineHeight) * 2 })
        .maxLines(4)
        .width('100%')
        .margin({ top: 8 })
        .onChange((value: string) => {
          this.pairingInput = value;
          this.pairingError = '';
        });

      if (this.pairingError.length > 0) {
        Text(this.pairingError)
          .fontSize(this.ts(YuyuType.facts.size))
          .fontColor(this.palette.dangerStrong)
          .width('100%')
          .margin({ top: 8 });
      }

      Column() {
        YuyuButton({
          text: this.strings.onbPairComputer,
          icon: 'link',
          buttonStyle: 'subtle',
          enabledState: this.pairingInput.trim().length > 0,
          palette: this.palette,
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.submitPairing(this.pairingInput);
          },
        });
      }
      .width('100%')
      .margin({ top: 10 });
    }
    .width('100%')
    .padding(14)
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({ width: 0.5, color: this.palette.line });
  }

  // ---------- Step 4: Notifications Onboarding Stage (g13-system/notify.html) ----------

  @Builder
  private NotificationsStage() {
    Column() {
      OnboardingSeaStage({
        scene: seaSceneForStep('notifications'),
        dark: this.isDark,
        stageHeight: this.compactStageHeight(196),
      }) {
        // Mini phone lock-screen preview with Kettu notification & Deny / Allow actions
        Column({ space: 8 }) {
          Row()
            .width(42)
            .height(6)
            .borderRadius(3)
            .backgroundColor(this.palette.lineStrong);

          Column({ space: 6 }) {
            Row({ space: 8 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'bell', iconSize: 13, tint: this.palette.fox });
              }
              .width(22)
              .height(22)
              .borderRadius(6)
              .backgroundColor(this.palette.attTint);

              Column({ space: 3 }) {
                Row().width(90).height(6).borderRadius(3).backgroundColor(this.palette.ink3);
                Row().width(64).height(5).borderRadius(2.5).backgroundColor(this.palette.lineStrong);
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            Row({ space: 6 }) {
              Row({ space: 4 }) {
                YuyuIcon({ icon: 'close', iconSize: 11, tint: this.palette.ink2 });
                Text(this.st().notifActionDeny)
                  .fontSize(10.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink2);
              }
              .layoutWeight(1)
              .height(24)
              .justifyContent(FlexAlign.Center)
              .backgroundColor(this.palette.subtle)
              .borderRadius(7);

              Row({ space: 4 }) {
                YuyuIcon({ icon: 'check', iconSize: 11, tint: this.palette.primaryInk });
                Text(this.st().notifActionAllowOnce)
                  .fontSize(10.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.primaryInk);
              }
              .layoutWeight(1)
              .height(24)
              .justifyContent(FlexAlign.Center)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(7);
            }
            .width('100%');
          }
          .width('100%')
          .padding(10)
          .backgroundColor(this.palette.card)
          .borderRadius(14)
          .border({ width: 0.5, color: this.palette.line })
          .shadow({ radius: 12, color: '#22000000', offsetY: 4 });
        }
        .width(224)
        .padding({ left: 12, right: 12, top: 10, bottom: 10 })
        .backgroundColor(this.isDark ? '#252B36' : '#DCE7F8')
        .borderRadius(22)
        .border({ width: 1, color: this.palette.line })
        .margin({ top: this.topInset * 0.45 });
      }
    }
    .width('100%');
  }

  @Builder
  private NotificationToggleRow(
    icon: string,
    title: string,
    subtitle: string,
    isOn: boolean,
    onChange: (checked: boolean) => void,
  ) {
    Row({ space: 12 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon, iconSize: 18, tint: this.palette.ink2 });
      }
      .width(36)
      .height(36)
      .borderRadius(10)
      .backgroundColor(this.palette.subtle);

      Column({ space: 2 }) {
        Text(title)
          .fontSize(this.ts(15))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(subtitle)
          .fontSize(this.ts(12.5))
          .fontColor(this.palette.ink3)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      // Kettu blue switch (#3C85E9 light / #4D8DFF dark) — NEVER green.
      Toggle({ type: ToggleType.Switch, isOn })
        .selectedColor(this.palette.switchOn)
        .switchPointColor('#FFFFFF')
        .onChange((checked: boolean): void => onChange(checked));
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private NotificationChoices() {
    Column({ space: 0 }) {
      this.NotificationToggleRow(
        'hand',
        this.st().onbNotifRowRequestsTitle,
        this.st().onbNotifRowRequestsSub,
        this.notifState.prefs.requests,
        (on: boolean): void => notificationController.setRequestsEnabled(on),
      );
      Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 56 });
      this.NotificationToggleRow(
        'check-circle',
        this.st().onbNotifRowFinishedTitle,
        this.st().onbNotifRowFinishedSub,
        this.notifState.prefs.turnEnded,
        (on: boolean): void => notificationController.setTurnEndedEnabled(on),
      );
      Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 56 });
      this.NotificationToggleRow(
        'alert',
        this.st().onbNotifRowErrorsTitle,
        this.st().onbNotifRowErrorsSub,
        this.notifState.prefs.errors,
        (on: boolean): void => notificationController.setErrorsEnabled(on),
      );
      Divider().color(this.palette.lineSubtle).strokeWidth(0.5).margin({ left: 56 });
      this.NotificationToggleRow(
        'phone',
        this.st().onbNotifRowLiveTitle,
        this.st().onbNotifRowLiveSub,
        this.notifState.prefs.liveUpdates,
        (on: boolean): void => notificationController.setLiveUpdatesEnabled(on),
      );
    }
    .width('100%')
    .backgroundColor(this.palette.card)
    .borderRadius(16)
    .border({ width: 0.5, color: this.palette.line });

    Text(this.st().onbNotifFooterNote)
      .fontSize(this.ts(12.5))
      .lineHeight(this.ts(18))
      .fontColor(this.palette.ink3)
      .width('100%');

    // GitHub Star callout matching g13-system/notify.html
    Row({ space: 10 }) {
      Stack({ alignContent: Alignment.Center }) {
        YuyuIcon({ icon: 'github', iconSize: 17, tint: this.palette.ink });
      }
      .width(34)
      .height(34)
      .borderRadius(9)
      .backgroundColor(this.palette.subtle);

      Column({ space: 1 }) {
        Text(this.st().onbStarTitle)
          .fontSize(this.ts(13.5))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
        Text(this.st().onbStarSub)
          .fontSize(this.ts(12))
          .fontColor(this.palette.ink3);
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);

      Row({ space: 4 }) {
        YuyuIcon({ icon: 'star', iconSize: 13, tint: this.palette.warning });
        Text(this.st().onbStarButton)
          .fontSize(this.ts(12.5))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink);
      }
      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
      .backgroundColor(this.palette.subtle)
      .borderRadius(9)
      .onClick((): void => {
        askLinkConfirmation(GITHUB_URL);
      });
    }
    .width('100%')
    .padding(12)
    .backgroundColor(this.palette.card)
    .borderRadius(14)
    .border({ width: 0.5, color: this.palette.line })
    .alignItems(VerticalAlign.Center);
  }

  @Builder
  private NotificationsContent() {
    Column() {
      Scroll() {
        Column({ space: 12 }) {
          this.ProgressRow(this.totalSteps(), this.totalSteps());
          Text(this.st().onbNotifTitle)
            .fontFamily(SERIF_FONT_FAMILY)
            .fontSize(this.ts(28))
            .lineHeight(this.ts(34))
            .fontColor(this.palette.ink)
            .width('100%');
          Text(this.st().onbNotifLead)
            .fontSize(this.ts(15))
            .lineHeight(this.ts(21))
            .fontColor(this.palette.ink2)
            .width('100%');

          this.NotificationChoices();
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ bottom: 14 });
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);

      Column({ space: 8 }) {
        if (!this.notifState.enabled && this.notifState.permissionRequested) {
          Row({ space: 6 }) {
            YuyuIcon({ icon: 'bell-off', iconSize: 14, tint: this.palette.ink3 });
            Text(this.st().onbNotifDeniedNote)
              .fontSize(this.ts(12.5))
              .fontColor(this.palette.ink3);
          }
          .margin({ bottom: 2 });
          YuyuButton({
            text: this.st().onbDone,
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.store.finishOnboarding(),
          });
        } else if (this.notifState.enabled) {
          YuyuButton({
            text: this.st().onbDone,
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.store.finishOnboarding(),
          });
        } else {
          YuyuButton({
            text: this.st().onbNotifTurnOn,
            icon: 'bell',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => {
              void this.enableNotificationsAndFinish();
            },
          });
          YuyuButton({
            text: this.st().onbNotNow,
            buttonStyle: 'ghost',
            palette: this.palette,
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.store.finishOnboarding(),
          });
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center)
      .padding({ top: 8, bottom: 14 + this.bottomInset });
    }
    .layoutWeight(1)
    .width('100%')
    .constraintSize({ maxWidth: 560 })
    .padding({ left: 24, right: 24 });
  }
}
