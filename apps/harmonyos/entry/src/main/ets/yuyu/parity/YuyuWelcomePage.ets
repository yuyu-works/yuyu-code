import { AccountViewState, COMPACT_HEIGHT_MAX_VP, TEAM_INSTANCES } from '@yuyu/kit';
import { SIDE_INSET_KEY } from '../../entryability/EntryAbility';
import { BackStep } from '../../components/BackStep';
import { GlassButton } from '../../components/GlassParts';
import { isWelcomeSideBySide, seaSceneForStep, welcomeSidePictureHeight } from '../../components/OnboardingSeaLayout';
import { OnboardingChooseTiles, OnboardingHarborTile, OnboardingSeaStage } from '../../components/OnboardingSeaStage';
import { YuyuIcon } from '../../components/YuyuIcon';
import type { AppStore } from '../../state/AppStore';
import { BarSize, TypeSize } from '../../theme/Metrics';
import type { ThemePalette } from '../../theme/Palette';
import type { YuyuStrings } from '../../theme/Strings';
import { systemTabletStrings, SystemTabletStrings } from '../../theme/SystemTabletStrings';
import { scaledFont, SERIF_FONT_FAMILY } from '../../theme/Typography';
import { yuyuInstanceCopy } from '../YuyuInstanceText';
import { accountWelcomeSteps, welcomeOffersNotifications, welcomeWay } from './YuyuWelcomeSteps';
import type { WelcomeStageStep, WelcomeWay } from './YuyuWelcomeSteps';

const PICTURE_TOP: number = 14;
const PICTURE_GAP: number = 26;
const PICTURE_BORDER: number = 0.5;

@Component
struct WelcomeAction {
  @Prop palette: ThemePalette;
  @Prop labelSize: number;
  @Prop label: string;
  @Prop primary: boolean = false;
  @Prop usable: boolean = true;
  onTap: () => void = () => {};

  build() {
    Row() {
      Text(this.label)
        .fontSize(this.labelSize).fontWeight(FontWeight.Medium).textAlign(TextAlign.Center)
        .wordBreak(WordBreak.BREAK_WORD).width('100%')
        .fontColor(this.primary ? this.palette.primaryInk : this.palette.control);
    }
    .width('100%').constraintSize({ minHeight: this.primary ? 52 : BarSize.button })
    .padding({ left: 14, right: 14, top: 8, bottom: 8 }).borderRadius(26)
    .backgroundColor(this.primary ? this.palette.primaryBg : Color.Transparent)
    .opacity(this.usable ? 1 : 0.45).enabled(this.usable)
    .accessibilityRole(AccessibilityRoleType.BUTTON).accessibilityText(this.label)
    .onClick((): void => { if (this.usable) this.onTap(); });
  }
}

/** A single scrollable step above the buttons. WelcomeView owns the forms and all pending input. */
@Component
export struct YuyuWelcomePage {
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop isDark: boolean = false;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  @Prop initialStep: string = '';
  @Prop @Watch('accountUpdated') account: AccountViewState;
  @Prop @Watch('stepChanged') steps: WelcomeStageStep[] = ['welcome'];
  @Prop choice: WelcomeWay | '' = '';
  @Prop copied: boolean = false;
  @Prop permissionGranted: boolean = false;
  @Prop permissionRequested: boolean = false;
  @Prop @Watch('fitPicture') windowWidthVp: number = 390;
  @Prop @Watch('fitPicture') windowHeightVp: number = 840;
  @Prop @Watch('fitPicture') heightVp: number = 840;
  @Prop pictureLimit: number = 340;
  @StorageProp(SIDE_INSET_KEY) sideInset: number = 0;
  @State private pictureWidth: number = 0;
  private scrollHeight: number = 0;
  private headingHeight: number = 0;
  private sideHeight: number = 0;
  onPictureLimit: (limit: number) => void = () => {};
  @BuilderParam languageButton: () => void;
  @BuilderParam welcomeArt: () => void;
  @BuilderParam fields: () => void;
  onResume: (path: WelcomeStageStep[]) => void = () => {};
  onBack: () => void = () => {};
  onNext: (step: WelcomeStageStep) => void = () => {};
  onPick: (way: WelcomeWay) => void = () => {};
  onContinue: () => void = () => {};
  onSignIn: () => void = () => {};
  onClearSignIn: () => void = () => {};
  onManageDevices: () => void = () => {};
  onUseLocal: () => void = () => {};
  onCopy: () => void = () => {};
  onEnable: () => void = () => {};
  onAddServer: () => void = () => {};
  onTeamInvite: () => void = () => {};

  private step(): WelcomeStageStep {
    return this.steps[this.steps.length - 1];
  }

  private restore(): void {
    if (this.initialStep || this.store.onboardingFinished || this.steps.length > 1) return;
    const saved = this.store.welcomeSteps;
    if (saved.length > 1) this.onResume(accountWelcomeSteps(saved, this.account));
  }

  private accountUpdated(): void {
    if (this.initialStep || this.store.onboardingFinished) return;
    // A late account read preselects Account in WelcomeView. Keep an existing local path local.
    if (this.account.status === 'signedIn' && welcomeWay(this.steps) === 'local') {
      this.onPick('local');
      return;
    }
    // The original sign-in handler already advances on success or a device limit.
    if (this.account.status !== 'signedOut') return;
    const current = this.steps;
    const next = accountWelcomeSteps(current, this.account);
    if (current !== next) this.onResume(next);
  }

  private stepChanged(): void {
    if (!this.initialStep) this.store.rememberWelcomeSteps(this.steps);
  }

  private afterComputers(): void {
    if (welcomeWay(this.steps) === 'account' && welcomeOffersNotifications(this.store.hosts)) {
      this.onNext('notifications');
    } else {
      this.store.finishOnboarding();
    }
  }

  private st(): SystemTabletStrings {
    return systemTabletStrings(this.strings.language);
  }

  private font(base: number): number {
    return scaledFont(base, this.store.textSizeIndex);
  }

  private title(): string {
    switch (this.step()) {
      case 'welcome': return this.strings.onbWelcomeTitle;
      case 'choose': return this.st().onbChooseTitle;
      case 'signIn': return this.st().onbSignInTitle;
      case 'deviceLimit': return this.st().onbDeviceLimitTitle;
      case 'computers': return this.st().onbAddComputersTitle;
      case 'install': return this.st().onbInstallTitle;
      case 'notifications': return this.st().onbNotifTitle;
      case 'localNetwork': return this.st().onbLocalNetTitle;
      case 'scan': return this.st().onbScanStepsTitle;
    }
  }

  private lead(): string {
    const email = this.account.reading?.account.email ?? '';
    switch (this.step()) {
      case 'welcome': return this.st().onbWelcomeLead;
      case 'choose': return this.st().onbChooseLead;
      case 'signIn': return this.st().onbSignInLead;
      case 'deviceLimit': return this.st().onbDeviceLimitLead;
      case 'computers': return email ? this.st().onbAddComputersLeadEmail.replace('{email}', email) :
        this.st().onbAddComputersLeadGeneric;
      case 'install': return this.choice === 'local' ? this.st().onbInstallLeadLocal : this.st().onbInstallLeadAccount;
      case 'notifications': return this.st().onbNotifLead;
      case 'localNetwork': return this.st().onbLocalNetLead;
      case 'scan': return '';
    }
  }

  private pictureIcon(): string {
    switch (this.step()) {
      case 'choose': return 'layers';
      case 'signIn': return 'globe';
      case 'deviceLimit': return 'alert';
      case 'computers': return 'computer';
      case 'install': return 'download';
      case 'notifications': return 'bell';
      case 'localNetwork': return 'relay';
      default: return 'scan';
    }
  }

  private isSideBySide(): boolean {
    return isWelcomeSideBySide(this.windowWidthVp, this.windowHeightVp);
  }

  private sideEdgeInset(): number {
    return this.isSideBySide() ? Math.max(0, this.sideInset) : 0;
  }

  private fitPicture(): void {
    if (this.isSideBySide()) {
      this.onPictureLimit(welcomeSidePictureHeight(this.sideHeight - 2 * PICTURE_BORDER, this.heightVp));
      return;
    }
    if (this.scrollHeight <= 0 || this.headingHeight <= 0) return;
    // Measure the progress row and wrapped title together. Keep one line of the lead above the actions.
    const lead = this.lead().length > 0 ? 9 + this.font(23) : 0;
    const remaining = this.scrollHeight - this.headingHeight - lead - PICTURE_TOP - PICTURE_GAP - 2 * PICTURE_BORDER - 4;
    this.onPictureLimit(remaining >= 84 ? Math.floor(remaining) : 0);
  }

  private pictureHeight(): number {
    if (this.isSideBySide()) {
      return Math.max(120, Math.min(340, this.pictureLimit));
    }
    return Math.min(this.pictureLimit, this.preferredHeight());
  }

  private preferredHeight(): number {
    if (this.heightVp < COMPACT_HEIGHT_MAX_VP) return 110;
    switch (this.step()) {
      case 'choose': return TEAM_INSTANCES ? Math.min(165, Math.max(90, this.heightVp - 684)) : 165;
      case 'signIn': return 250;
      case 'deviceLimit': return 198;
      case 'computers': return 120;
      case 'install': return 190;
      case 'notifications': return 132;
      case 'localNetwork': return 218;
      default: return 210;
    }
  }

  @Builder
  private Picture() {
    Column() {
      if (this.step() === 'welcome') {
        this.welcomeArt();
      } else if (this.step() === 'choose') {
        OnboardingSeaStage({ scene: seaSceneForStep('choose'), dark: this.isDark,
          initialWidth: this.pictureWidth, stageHeight: this.pictureHeight(), alignContent: Alignment.TopStart,
        }) {
          OnboardingChooseTiles({ stageHeight: this.pictureHeight(), dark: this.isDark, palette: this.palette });
        }
      } else if (this.step() === 'computers') {
        OnboardingSeaStage({ scene: seaSceneForStep('computers'), dark: this.isDark,
          initialWidth: this.pictureWidth, stageHeight: this.pictureHeight(), alignContent: Alignment.TopEnd,
        }) {
          OnboardingHarborTile({ stageHeight: this.pictureHeight(), dark: this.isDark, palette: this.palette });
        }
      } else {
        OnboardingSeaStage({ scene: seaSceneForStep(this.step()), dark: this.isDark,
          initialWidth: this.pictureWidth, stageHeight: this.pictureHeight(),
        }) {
          Stack() {
            YuyuIcon({ icon: this.pictureIcon(), iconSize: 31, tint: this.palette.ink });
          }
          .width(64).height(64).borderRadius(18).backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .shadow({ radius: 16, color: this.isDark ? '#44000000' : '#201E325A', offsetY: 6 });
        }
      }
    }
    .width('100%').borderRadius(28).clip(true).border({ width: PICTURE_BORDER, color: this.palette.line })
    .shadow({ radius: 18, color: this.isDark ? '#24000000' : '#101E325A', offsetY: 10 })
    .margin({ bottom: this.isSideBySide() ? 0 : PICTURE_GAP })
    .onAreaChange((_old: Area, area: Area): void => { this.pictureWidth = Number(area.width) - 2 * PICTURE_BORDER; });
  }

  private positionInWay(): number {
    switch (this.step()) {
      case 'choose': return 1;
      case 'signIn':
      case 'deviceLimit':
      case 'localNetwork': return 2;
      case 'notifications': return 4;
      default: return 3;
    }
  }

  @Builder
  private Progress() {
    Row({ space: 5 }) {
      ForEach(this.choice === 'local' ? [1, 2, 3] : [1, 2, 3, 4], (index: number) => {
        Row().height(6).width(index === this.positionInWay() ? 18 : 6).borderRadius(3)
          .backgroundColor(index === this.positionInWay() ? this.palette.ink : this.palette.lineStrong);
      }, (index: number): string => String(index));
      Text(this.st().onbStepOf.replace('{current}', String(this.positionInWay()))
        .replace('{total}', this.choice === 'local' ? '3' : '4'))
        .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3).margin({ left: 5 });
    }
    .margin({ bottom: 14 });
  }

  private features(way: WelcomeWay): string {
    const s = this.st();
    return (way === 'account' ?
      [s.onbWayAccountPtNetwork, s.onbWayAccountPtNotifs, s.onbWayAccountPtOneTap, s.onbWayAccountPtEncrypted] :
      [s.onbWayLocalPtLan, s.onbWayLocalPtScan, s.onbWayLocalPtNoAccount, s.onbWayLocalPtStaysLocal]).join(' · ');
  }

  @Builder
  private Choice(way: WelcomeWay) {
    Column({ space: 7 }) {
      Row({ space: 10 }) {
        YuyuIcon({ icon: way === 'account' ? 'globe' : 'relay', iconSize: 20, tint: this.palette.ink2 });
        Text(way === 'account' ? this.st().onbWayAccountTitle + ' · ' + this.st().onbFreeBadge :
          this.st().onbWayLocalTitle)
          .fontWeight(FontWeight.Medium).fontSize(this.font(TypeSize.title)).fontColor(this.palette.ink)
          .wordBreak(WordBreak.BREAK_WORD).layoutWeight(1);
        if (this.choice === way) {
          YuyuIcon({ icon: 'check-circle', iconSize: 20, tint: this.palette.control });
        }
      }.width('100%');
      Text(way === 'account' ? this.st().onbWayAccountDetail : this.st().onbWayLocalDetail)
        .fontSize(this.font(TypeSize.detail)).fontColor(this.palette.ink2).wordBreak(WordBreak.BREAK_WORD);
      Text(this.features(way)).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2)
        .wordBreak(WordBreak.BREAK_WORD);
      if (way === 'account') {
        Text('Apple · GitHub · Google · ' + this.st().onbSignInMethodEmail)
          .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3).wordBreak(WordBreak.BREAK_WORD);
      }
    }
    .width('100%').padding(16).alignItems(HorizontalAlign.Start).borderRadius(20)
    .backgroundColor(this.choice === way ? this.palette.controlTint : this.palette.card)
    .border({ width: this.choice === way ? 1.5 : 0.5, color: this.choice === way ? this.palette.control : this.palette.line })
    .accessibilityGroup(true).accessibilitySelected(this.choice === way).accessibilityRole(AccessibilityRoleType.BUTTON)
    .onClick((): void => this.onPick(way));
  }

  @Builder
  private StepText() {
    Column() {
      if (this.step() !== 'welcome') {
        this.Progress();
      }
      Text(this.title()).fontFamily(SERIF_FONT_FAMILY).fontSize(this.font(31))
        .fontColor(this.palette.ink).wordBreak(WordBreak.BREAK_WORD).width('100%');
    }
    .width('100%').alignItems(HorizontalAlign.Start)
    .onAreaChange((_old: Area, area: Area): void => {
      this.headingHeight = Number(area.height);
      this.fitPicture();
    });
    if (this.lead().length > 0) {
      Text(this.lead()).fontSize(this.font(16)).lineHeight(this.font(23)).fontColor(this.palette.ink2)
        .wordBreak(WordBreak.BREAK_WORD).width('100%').margin({ top: 9 });
    }
    Column({ space: 12 }) {
      if (this.step() === 'welcome') {
        Text(this.strings.onbAnyNetwork + ' · ' + this.strings.onbEncrypted)
          .fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink2);
        this.fields();
      } else if (this.step() === 'choose') {
        this.Choice('account');
        this.Choice('local');
        if (TEAM_INSTANCES) {
          WelcomeAction({ palette: this.palette, labelSize: this.font(TypeSize.detail),
            label: yuyuInstanceCopy(this.strings.language).welcomeCompanyServerTitle, onTap: this.onAddServer });
          WelcomeAction({ palette: this.palette, labelSize: this.font(TypeSize.detail),
            label: this.strings.language === 'zh-CN' ? '查看团队邀请' : 'View a team invite', onTap: this.onTeamInvite });
        }
      } else {
        this.fields();
      }
    }.width('100%').alignItems(HorizontalAlign.Start).margin({ top: 18 });
  }

  @Builder
  private Contents() {
    Column() {
      if (this.pictureLimit > 0) {
        this.Picture();
      }
      this.StepText();
    }
    .width('100%').constraintSize({ maxWidth: 560 }).alignItems(HorizontalAlign.Start)
    .padding({ left: 24, right: 24, top: this.pictureLimit > 0 ? PICTURE_TOP : 4, bottom: 16 });
  }

  @Builder
  private Actions() {
    Column({ space: 6 }) {
      if (this.step() === 'welcome') {
        WelcomeAction({ palette: this.palette, labelSize: this.font(17), primary: true,
          label: this.st().onbGetStarted, onTap: (): void => this.onNext('choose') });
        Text(this.st().onbFooterOpenSource).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3);
      } else if (this.step() === 'choose') {
        WelcomeAction({ palette: this.palette, labelSize: this.font(17), primary: true, usable: this.choice !== '',
          label: this.st().onbContinue, onTap: this.onContinue });
      } else if (this.step() === 'signIn') {
        WelcomeAction({ palette: this.palette, labelSize: this.font(17), primary: true, onTap: this.onSignIn,
          label: this.account.status === 'signingIn' ? this.st().onbCancel : this.st().onbContinueWithKettu });
        if (this.account.error === 'storage') {
          WelcomeAction({ palette: this.palette, labelSize: this.font(16), onTap: this.onClearSignIn,
            label: this.strings.language === 'zh-CN' ? '清除本机登录信息' : 'Clear saved sign-in' });
        }
        Text(this.st().onbSignInSecureSheetNote).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3);
      } else if (this.step() === 'deviceLimit') {
        WelcomeAction({ palette: this.palette, labelSize: this.font(17), primary: true,
          label: this.st().onbManageDevices, onTap: this.onManageDevices });
        WelcomeAction({ palette: this.palette, labelSize: this.font(16), label: this.st().onbTryAgain, onTap: this.onSignIn });
        WelcomeAction({ palette: this.palette, labelSize: this.font(16), label: this.st().onbUseLocalInstead, onTap: this.onUseLocal });
      } else if (this.step() === 'computers') {
        WelcomeAction({ palette: this.palette, labelSize: this.font(17), primary: true, usable: this.store.hosts.length > 0,
          label: this.st().onbContinue, onTap: (): void => this.afterComputers() });
        WelcomeAction({ palette: this.palette, labelSize: this.font(16), label: this.st().onbSkipForNow,
          onTap: (): void => this.store.finishOnboarding() });
      } else if (this.step() === 'install') {
        WelcomeAction({ palette: this.palette, labelSize: this.font(17), primary: true, onTap: this.onCopy,
          label: this.copied ? this.st().onbCopied : this.st().onbCopyLink });
        if (this.choice === 'local') {
          WelcomeAction({ palette: this.palette, labelSize: this.font(16), label: this.st().onbIveInstalledIt, onTap: this.onBack });
        } else {
          WelcomeAction({ palette: this.palette, labelSize: this.font(16), label: this.st().onbSkipForNow,
            onTap: (): void => this.store.finishOnboarding() });
        }
      } else if (this.step() === 'localNetwork') {
        WelcomeAction({ palette: this.palette, labelSize: this.font(17), primary: true, label: this.st().onbContinue,
          onTap: (): void => this.onNext('scan') });
      } else if (this.step() === 'scan') {
        WelcomeAction({ palette: this.palette, labelSize: this.font(16), label: this.st().onbNoKettuYet,
          onTap: (): void => this.onNext('install') });
        WelcomeAction({ palette: this.palette, labelSize: this.font(17), primary: this.store.hosts.length > 0,
          label: this.store.hosts.length > 0 ? this.st().onbContinue : this.st().onbSkipForNow,
          onTap: (): void => this.afterComputers() });
      } else if (this.permissionGranted || this.permissionRequested) {
        if (!this.permissionGranted) {
          Text(this.st().onbNotifDeniedNote).fontSize(this.font(TypeSize.facts)).fontColor(this.palette.ink3);
        }
        WelcomeAction({ palette: this.palette, labelSize: this.font(17), primary: true,
          label: this.st().onbDone, onTap: (): void => this.store.finishOnboarding() });
      } else {
        WelcomeAction({ palette: this.palette, labelSize: this.font(17), primary: true,
          label: this.st().onbNotifTurnOn, onTap: this.onEnable });
        WelcomeAction({ palette: this.palette, labelSize: this.font(16), label: this.st().onbNotNow,
          onTap: (): void => this.store.finishOnboarding() });
      }
    }
    .width('100%').constraintSize({ maxWidth: 560 }).padding(this.isSideBySide() ? { left: 0, right: 0, top: 8, bottom: 4 } : { left: 20, right: 20, top: 8, bottom: 8 });
  }

  build() {
    Column() {
      Row() {
        if (this.steps.length > 1) {
          BackStep({ over: false, covers: false, onBack: this.onBack });
          GlassButton({ palette: this.palette, isDark: this.isDark, icon: 'back', buttonSize: BarSize.button,
            label: this.st().onbBack, onTap: this.onBack });
        }
        Blank();
        if (this.step() === 'welcome') {
          this.languageButton();
        }
      }
      .width('100%').constraintSize({ minHeight: BarSize.top, maxWidth: this.isSideBySide() ? 980 : 560 })
      .padding({ left: BarSize.edge + this.sideEdgeInset(), right: BarSize.edge + this.sideEdgeInset() });
      // Each step starts at the top and owns its buttons, including their enabled state.
      ForEach([this.step()], (_step: WelcomeStageStep) => {
        if (this.isSideBySide()) {
          Row({ space: 20 }) {
            Column() {
              this.Picture();
            }
            .layoutWeight(44)
            .justifyContent(FlexAlign.Center);
            Column() {
              Scroll() {
                Column() {
                  this.StepText();
                }
                .width('100%').alignItems(HorizontalAlign.Start)
                .padding({ top: 4, bottom: 12 });
              }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off);
              Scroll() {
                this.Actions();
              }.width('100%').constraintSize({ maxHeight: '48%' }).scrollBar(BarState.Auto);
            }
            .layoutWeight(56).height('100%').alignItems(HorizontalAlign.Start);
          }
          .width('100%').layoutWeight(1).constraintSize({ maxWidth: 980 })
          .padding({ left: 20 + this.sideEdgeInset(), right: 20 + this.sideEdgeInset(), top: 6, bottom: 10 })
          .alignItems(VerticalAlign.Center)
          .onAreaChange((_old: Area, area: Area): void => {
            this.sideHeight = Number(area.height) - 16;
            this.fitPicture();
          });
        } else {
          Scroll() {
            this.Contents();
          }.width('100%').layoutWeight(1).align(Alignment.Top).scrollBar(BarState.Off)
          .onAreaChange((_old: Area, area: Area): void => {
            this.scrollHeight = Number(area.height);
            this.fitPicture();
          });
          Scroll() {
            this.Actions();
          }.width('100%').constraintSize({ maxHeight: '45%' }).scrollBar(BarState.Auto);
        }
      }, (step: WelcomeStageStep): string => step);
    }
    .width('100%').height('100%').padding({ top: this.topInset, bottom: this.bottomInset })
    .backgroundColor(this.palette.app).onAppear((): void => this.restore());
  }
}
