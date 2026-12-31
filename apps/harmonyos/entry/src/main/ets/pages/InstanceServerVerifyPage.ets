// Full-page Add Company Server & Certificate Verification flow:
// - Step 1 ("address"): Enter company server address (or paste setup text / scan QR)
// - Step 2 ("verify"): Read-only server summary ("Change" returns to Step 1), full-page certificate
//   verification (4 groups/row on phones & narrow split columns, 8 groups/row on wide displays,
//   aligned diff highlighting on certificate change, zero bypass checkbox), policy summary cards,
//   collapsed-by-default "Details", sticky bottom dock, and calm unchanged re-check view.
// - Step 3 ("signInNotice"): Browser sign-in waiting, 60-second delayed troubleshooting help,
//   10-minute timeout, copy-address fallback, cancellation, and callback error states.
// - Full-page problem states: certificate changed, hostname mismatch, expired, not valid yet,
//   upgrade required, company settings paused, missing safety feature, different server,
//   offline re-check, and 5xx server error.

import { showAppAlert } from '../state/AppAlert';
import { accessibility } from '@kit.AccessibilityKit';
import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  AccountViewState,
  CertificateEvaluationResult,
  certificateHostOfOrigin,
  displayHostOfOrigin,
  evaluateCertificateTrust,
  extractFingerprintFromUserInput,
  findOidcProvider,
  FingerprintInputStatus,
  formatCertificateDate,
  formatFingerprintGroupsText,
  formatFingerprintLines,
  initialAccountState,
  isCopiedServerFingerprint,
  OFFICIAL_INSTANCE_ID,
  parseCompanyServerInput,
  ParsedCertificate,
  SavedInstanceRecord,
  TrustedCertificateRecord,
  UNCHECKED_FINGERPRINT_NOTE,
  YUYU_BUNDLE_NAME,
} from '@yuyu/kit';
import { BOTTOM_INSET_KEY, HOST_NETWORK_KEY, TOP_INSET_KEY, WINDOW_WIDTH_KEY } from '../entryability/EntryAbility';
import { PageTitleBar } from '../components/PageTitleBar';
import { TurnDots } from '../components/TurnDots';
import { YuyuButton } from '../components/YuyuControls';
import { YuyuIcon } from '../components/YuyuIcon';
import { showAppToast } from '../components/ToastOverlay';
import {
  ACCOUNT_STATE_KEY,
  accountMessage,
  accountSession,
  signInAccount,
} from '../state/AccountState';
import type { AppStore } from '../state/AppStore';
import { getAppVersionName } from '../state/AppVersion';
import {
  CompanyServerProbeOutcome,
  emptyInstanceSnapshot,
  INSTANCE_STATE_KEY,
  instanceStore,
  InstanceViewSnapshot,
  RuntimeCertificateAlert,
} from '../state/InstanceStore';
import { backToMyComputers } from '../state/TeamState';
import { canScanQr, scanRawQrDetailed } from '../state/PairingScanner';
import { resolveProtectedPalette } from '../theme/Palette';
import type { ThemePalette } from '../theme/Palette';
import type { YuyuStrings } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import {
  fingerprintGroupRows,
  fingerprintHexGroups,
  formatInstanceTemplate,
  formatOfflineServerBody,
  resolveFingerprintGroupsPerRow,
  resolveStep3SignInView,
  shouldStackDockButtons,
  Step3PrimaryAction,
  Step3SecondaryAction,
  Step3SignInViewModel,
  yuyuInstanceCopy,
} from '../yuyu/YuyuInstanceText';
import type { YuyuInstanceCopy } from '../yuyu/YuyuInstanceText';

/** Where the flow leaves the user: in the server, not signed in there yet, or back at their own computers. */
export type InstanceFlowEnd = 'server' | 'later' | 'personal';

type VerifyFlowStep = 'address' | 'verify' | 'signInNotice';
type FingerprintSource = 'typed' | 'pasted' | 'scanned' | 'company';
type FingerprintNote = '' | 'copied' | 'clipboard' | 'camera' | 'scanner';
type BadgeTone = 'success' | 'warning' | 'danger';
type ProblemAction =
  | 'none'
  | 'tryAgain'
  | 'checkAgain'
  | 'changeAddress'
  | 'backToMyComputer'
  | 'checkUpdates'
  | 'removeServer'
  | 'notNow';

interface ProblemView {
  tone: BadgeTone;
  icon: string;
  title: string;
  body: string;
  nextStep: string;
  primary: ProblemAction;
  secondary: ProblemAction;
}

interface DetailItem {
  label: string;
  value: string;
  mono: boolean;
}

// A @Builder reads its arguments once, when it first runs. What changes while this page is open is therefore a
// component, whose properties are passed again, or is read through `this` inside a builder without arguments.

@Component
struct StatusBadge {
  @Prop label: string = '';
  @Prop tone: BadgeTone = 'success';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  private ink(): string {
    return this.tone === 'success'
      ? this.palette.success
      : (this.tone === 'danger' ? this.palette.danger : this.palette.warning);
  }

  private ground(): string {
    return this.tone === 'success'
      ? this.palette.successTint
      : (this.tone === 'danger' ? this.palette.dangerTint : this.palette.warningTint);
  }

  build() {
    Text(this.label)
      .fontSize(scaledFont(12, this.textSizeIndex))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.ink())
      .padding({ left: 9, right: 9, top: 3, bottom: 3 })
      .borderRadius(999)
      .backgroundColor(this.ground())
      .maxLines(1);
  }
}

@Component
struct FingerprintGroups {
  @Prop hex: string = '';
  /** Groups that differ from this fingerprint stand out. Empty compares nothing. */
  @Prop compareHex: string = '';
  @Prop muted: boolean = false;
  @Prop groupsPerRow: number = 4;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  private differs(rowIdx: number, colIdx: number, group: string): boolean {
    return this.compareHex.length > 0 &&
      fingerprintHexGroups(this.compareHex)[rowIdx * this.groupsPerRow + colIdx] !== group;
  }

  build() {
    Column({ space: 4 }) {
      ForEach(
        fingerprintGroupRows(this.hex, this.groupsPerRow),
        (row: string[], rowIdx: number) => {
          Row({ space: 8 }) {
            ForEach(row, (group: string, colIdx: number) => {
              Text(group)
                .fontSize(scaledFont(13.5, this.textSizeIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontWeight(this.differs(rowIdx, colIdx, group) ? FontWeight.Bold : FontWeight.Medium)
                .fontColor(
                  this.differs(rowIdx, colIdx, group)
                    ? this.palette.danger
                    : (this.muted ? this.palette.ink2 : this.palette.ink),
                )
                .copyOption(CopyOptions.None);
            }, (group: string, colIdx: number): string => `${rowIdx}-${colIdx}-${group}`);
          }
          .width('100%')
          .justifyContent(FlexAlign.Start);
        },
        (row: string[], rowIdx: number): string => `${rowIdx}-${row.join('')}`,
      );
    }
    .width('100%')
    .padding(10)
    .borderRadius(10)
    .backgroundColor(this.palette.codeBlock)
    .border({ width: 0.5, color: this.palette.line })
    .accessibilityGroup(true)
    .accessibilityText(fingerprintHexGroups(this.hex).join(', '));
  }
}

@Component
struct ProblemCard {
  @Prop icon: string = 'alert';
  @Prop tone: BadgeTone = 'danger';
  @Prop title: string = '';
  @Prop body: string = '';
  @Prop nextStep: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        YuyuIcon({
          icon: this.icon,
          iconSize: 20,
          tint: this.tone === 'danger' ? this.palette.danger : this.palette.warning,
        });
        Text(this.title)
          .fontSize(scaledFont(17, this.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Text(this.body)
        .fontSize(scaledFont(14, this.textSizeIndex))
        .lineHeight(scaledFont(20.5, this.textSizeIndex))
        .fontColor(this.palette.ink)
        .width('100%');

      if (this.nextStep.length > 0) {
        Text(this.nextStep)
          .fontSize(scaledFont(14, this.textSizeIndex))
          .lineHeight(scaledFont(20.5, this.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%');
      }
    }
    .width('100%')
    .padding(16)
    .borderRadius(16)
    .backgroundColor(this.tone === 'danger' ? this.palette.dangerTint : this.palette.warningTint)
    .border({ width: 1.5, color: this.tone === 'danger' ? this.palette.dangerBorder : this.palette.warning })
    .accessibilityGroup(true);
  }
}

@Component
struct DetailRow {
  @Prop label: string = '';
  @Prop value: string = '';
  @Prop mono: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    Column({ space: 2 }) {
      Text(this.label)
        .fontSize(scaledFont(12, this.textSizeIndex))
        .fontColor(this.palette.ink3)
        .width('100%');
      if (this.mono) {
        Text(this.value)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink)
          .wordBreak(WordBreak.BREAK_ALL)
          .copyOption(CopyOptions.None)
          .width('100%');
      } else {
        Text(this.value)
          .fontSize(scaledFont(13, this.textSizeIndex))
          .fontColor(this.palette.ink)
          .width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }
}

/** The two buttons of the bottom dock, one above the other where side by side would cut a label short. */
@Component
struct DockButtons {
  @Prop primaryLabel: string = '';
  @Prop secondaryLabel: string = '';
  @Prop primaryEnabled: boolean = true;
  @Prop stacked: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onPrimary: () => void = () => {};
  onSecondary: () => void = () => {};

  @Builder
  private Primary() {
    YuyuButton({
      text: this.primaryLabel,
      buttonStyle: 'primary',
      palette: this.palette,
      enabledState: this.primaryEnabled,
      textSizeIndex: this.textSizeIndex,
      onTap: (): void => this.onPrimary(),
    });
  }

  @Builder
  private Secondary() {
    YuyuButton({
      text: this.secondaryLabel,
      buttonStyle: 'subtle',
      palette: this.palette,
      textSizeIndex: this.textSizeIndex,
      onTap: (): void => this.onSecondary(),
    });
  }

  build() {
    Column() {
      if (this.secondaryLabel.length === 0) {
        this.Primary();
      } else if (this.stacked) {
        Column({ space: 8 }) {
          this.Primary();
          this.Secondary();
        }
        .width('100%');
      } else {
        Row({ space: 10 }) {
          Column() {
            this.Secondary();
          }
          .layoutWeight(1);
          Column() {
            this.Primary();
          }
          .layoutWeight(2);
        }
        .width('100%');
      }
    }
    .width('100%');
  }
}

let activeCertVerifyBackHandler: (() => boolean) | null = null;

/** Dispatches a system back gesture to the currently visible certificate verification page (one step at a time). */
export function handleActiveCertVerifyBackPress(): boolean {
  if (activeCertVerifyBackHandler !== null) {
    return activeCertVerifyBackHandler();
  }
  return false;
}

@Component
export struct InstanceCertVerifyPage {
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink(ACCOUNT_STATE_KEY) @Watch('onAccountChanged') account: AccountViewState = initialAccountState();
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @StorageProp(HOST_NETWORK_KEY) hostNetwork: string = '';
  @StorageProp(WINDOW_WIDTH_KEY) windowWidthVp: number = 390;
  @ObjectLink store: AppStore;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  @Prop initialOrigin: string = '';
  @Prop autoProbe: boolean = false;
  @Prop isReverify: boolean = false;
  @Prop applyTopInset: boolean = false;
  /** Leaves the flow for where it was opened from. */
  onBack: () => void = () => {};
  onOpenUpdates: () => void = () => {};
  onFinished: (end: InstanceFlowEnd) => void = () => {};

  @State private step: VerifyFlowStep = 'address';
  @State private addressInput: string = '';
  @State private itFingerprintInput: string = '';
  @State private itFingerprintSource: FingerprintSource = 'typed';
  @State private fingerprintNote: FingerprintNote = '';
  @State private fingerprintValidationSettled: boolean = false;
  @State private probing: boolean = false;
  @State private slowConnecting: boolean = false;
  @State private probeResult: CompanyServerProbeOutcome | null = null;
  @State private alreadyAddedRecord: SavedInstanceRecord | null = null;
  @State private trustedRecord: SavedInstanceRecord | null = null;
  @State private detailsExpanded: boolean = false;
  @State private noFingerprintExpanded: boolean = false;
  @State private browserErrorExpanded: boolean = false;
  @State private showBrowserHelp: boolean = false;
  @State private signInAttempted: boolean = false;
  @State private signInTimedOut: boolean = false;
  @State private confirming: boolean = false;
  @State private inlineAddressError: string = '';
  @State private confirmError: string = '';
  @State private cameraDeniedNote: boolean = false;
  /** The company named its server for this device and the user connects to it for the first time. */
  @State private filledInByCompany: boolean = false;
  private probeAttempt: number = 0;
  private fingerprintOrigin: string = '';
  private slowTimer: number = -1;
  private browserHelpTimer: number = -1;
  private signInTimeoutTimer: number = -1;
  private fingerprintValidateTimer: number = -1;
  private lastAnnouncedFingerprintStatus: string = '';
  private isClosed: boolean = false;
  private readonly backHandler = (): boolean => {
    this.handleStepBack();
    return true;
  };

  aboutToAppear(): void {
    activeCertVerifyBackHandler = this.backHandler;
    const alert = this.matchingCertAlert();
    if (this.initialOrigin.trim().length > 0) {
      this.addressInput = this.initialOrigin.trim();
    } else if (alert !== null) {
      this.addressInput = alert.origin;
    }
    this.filledInByCompany = this.instanceState.gate === 'managed_server' && this.addressInput.length > 0 &&
      this.addressInput === this.instanceState.managedOrigin;
    if ((this.autoProbe || alert !== null) && this.addressInput.length > 0) {
      void this.runProbe();
    } else if (this.instanceState.listFull) {
      this.inlineAddressError = this.copy().errorLimitReached;
    }
  }

  aboutToDisappear(): void {
    this.isClosed = true;
    if (activeCertVerifyBackHandler === this.backHandler) {
      activeCertVerifyBackHandler = null;
    }
    this.cancelProbe();
    this.clearSignInTimers();
    this.clearFingerprintValidateTimer();
  }

  private clearFingerprintValidateTimer(): void {
    if (this.fingerprintValidateTimer !== -1) {
      clearTimeout(this.fingerprintValidateTimer);
      this.fingerprintValidateTimer = -1;
    }
  }

  private scheduleFingerprintValidation(): void {
    this.clearFingerprintValidateTimer();
    this.fingerprintValidationSettled = false;
    this.fingerprintValidateTimer = setTimeout((): void => {
      this.fingerprintValidateTimer = -1;
      this.fingerprintValidationSettled = true;
      this.announceFingerprintMatchIfChanged();
    }, 650);
  }

  private announce(text: string): void {
    try {
      const eventInfo: accessibility.EventInfo = new accessibility.EventInfo(
        'announceForAccessibilityNotInterrupt',
        YUYU_BUNDLE_NAME,
        'common',
      );
      eventInfo.textAnnouncedForAccessibility = text;
      void accessibility.sendAccessibilityEvent(eventInfo).catch((): void => {});
    } catch {
      // Accessibility service may be unavailable outside a device runtime.
    }
  }

  private announceFingerprintMatchIfChanged(): void {
    const label = this.matchLabel();
    const key = `${this.fingerprintStatus()}:${label}`;
    if (label.length === 0 || key === this.lastAnnouncedFingerprintStatus) {
      return;
    }
    this.lastAnnouncedFingerprintStatus = key;
    this.announce(label);
  }

  private onAccountChanged(): void {
    if (this.step !== 'signInNotice') {
      return;
    }
    if (this.account.status === 'signedIn' && this.trustedRecord !== null) {
      this.clearSignInTimers();
      this.onFinished('server');
      return;
    }
    // User cancelled on the company sign-in page (access_denied): return quietly to verify with no banner.
    if (this.signInAttempted && !this.signInTimedOut &&
      this.account.status === 'signedOut' && this.account.error === '') {
      this.clearSignInTimers();
      this.signInAttempted = false;
      this.step = 'verify';
      return;
    }
    if (this.account.status !== 'signingIn') {
      this.clearSignInTimers();
    }
  }

  private signInHostDisplay(): string {
    if (this.trustedRecord !== null && this.trustedRecord.oidcIssuer.length > 0) {
      return displayHostOfOrigin(this.trustedRecord.oidcIssuer);
    }
    return this.currentServerHost();
  }

  private clearSignInTimers(): void {
    if (this.browserHelpTimer !== -1) {
      clearTimeout(this.browserHelpTimer);
      this.browserHelpTimer = -1;
    }
    if (this.signInTimeoutTimer !== -1) {
      clearTimeout(this.signInTimeoutTimer);
      this.signInTimeoutTimer = -1;
    }
  }

  private async launchCompanySignIn(): Promise<void> {
    if (this.account.status === 'signingIn') {
      accountSession.cancel();
    }
    this.clearSignInTimers();
    this.signInAttempted = true;
    this.signInTimedOut = false;
    this.showBrowserHelp = false;
    this.browserErrorExpanded = false;
    this.browserHelpTimer = setTimeout((): void => {
      if (this.step === 'signInNotice' && this.account.status === 'signingIn') {
        this.showBrowserHelp = true;
      }
    }, 60 * 1000);
    this.signInTimeoutTimer = setTimeout((): void => {
      if (this.step === 'signInNotice' && this.account.status === 'signingIn') {
        accountSession.cancel();
        this.signInTimedOut = true;
      }
    }, 10 * 60 * 1000);
    const lang = this.strings.language === 'zh-CN' ? 'zh-CN' : 'en';
    await signInAccount(this.getUIContext().getHostContext(), lang, this.store.chosenDeviceName);
  }

  private toggleBrowserErrorHelp(): void {
    const next = !this.browserErrorExpanded;
    if (this.store.reduceMotion) {
      this.browserErrorExpanded = next;
      return;
    }
    this.getUIContext().animateTo({
      duration: 180,
      curve: Curve.EaseOut,
    }, (): void => {
      this.browserErrorExpanded = next;
    });
  }

  private clearSlowTimer(): void {
    if (this.slowTimer !== -1) {
      clearTimeout(this.slowTimer);
      this.slowTimer = -1;
    }
  }

  private palette(): ThemePalette {
    return resolveProtectedPalette(this.isDark);
  }

  private copy(): YuyuInstanceCopy {
    return yuyuInstanceCopy(this.strings.language);
  }

  private ts(base: number): number {
    return scaledFont(base, this.store.textSizeIndex);
  }

  private isWideLayout(): boolean {
    return this.windowWidthVp >= 600 && this.store.textSizeIndex < 3;
  }

  private fingerprintGroupsPerRow(): number {
    return resolveFingerprintGroupsPerRow(this.windowWidthVp, this.store.textSizeIndex);
  }

  private shouldStackDock(): boolean {
    return shouldStackDockButtons(this.windowWidthVp, this.store.textSizeIndex);
  }

  private isOffline(): boolean {
    return this.hostNetwork.length === 0;
  }

  private matchingCertAlert(): RuntimeCertificateAlert | null {
    const alert = this.instanceState.certAlert;
    if (alert === null) {
      return null;
    }
    if (this.initialOrigin.trim().length === 0 || alert.origin === this.initialOrigin.trim()) {
      return alert;
    }
    return null;
  }

  private activeCertificate(): ParsedCertificate | null {
    if (this.probeResult !== null && this.probeResult.certificate !== null) {
      return this.probeResult.certificate;
    }
    return this.matchingCertAlert()?.observed ?? null;
  }

  private previousTrustedCert(): TrustedCertificateRecord | null {
    if (this.probeResult !== null && this.probeResult.existing !== null) {
      return this.probeResult.existing.certificate;
    }
    return this.matchingCertAlert()?.previous ?? null;
  }

  private currentServerHost(): string {
    const raw = this.probeResult !== null && this.probeResult.origin.length > 0
      ? this.probeResult.origin
      : (this.matchingCertAlert()?.origin ?? this.addressInput.trim());
    const host = displayHostOfOrigin(raw);
    return host.length > 0 ? host : raw;
  }

  private savedRecord(): SavedInstanceRecord | null {
    if (this.trustedRecord !== null) {
      return this.trustedRecord;
    }
    if (this.probeResult !== null) {
      return this.probeResult.existing;
    }
    const origin = this.initialOrigin.trim();
    return this.isReverify
      ? (this.instanceState.instances.find((item: SavedInstanceRecord): boolean => item.origin === origin) ?? null)
      : null;
  }

  /** The name saved with a server the user trusted. A name the server just sent has not been checked by anyone. */
  private currentServerName(): string {
    const saved = this.savedRecord();
    if (saved !== null) {
      return saved.name;
    }
    const alert = this.matchingCertAlert();
    return alert !== null ? alert.instanceName : this.currentServerHost();
  }

  private liveEvaluation(): CertificateEvaluationResult | null {
    const cert = this.activeCertificate();
    if (cert === null) {
      return null;
    }
    const origin = this.probeResult !== null && this.probeResult.origin.length > 0
      ? this.probeResult.origin
      : (this.matchingCertAlert()?.origin ?? this.addressInput.trim());
    return evaluateCertificateTrust({
      certificate: cert,
      hostname: certificateHostOfOrigin(origin),
      nowMs: Date.now(),
      trustedBySystem: this.probeResult !== null && this.probeResult.trustedBySystem,
      previous: this.previousTrustedCert(),
      userEnteredFingerprint: this.itFingerprintInput,
      lockedCertificateSha256: this.instanceState.managedFingerprint,
    });
  }

  private fingerprintStatus(): FingerprintInputStatus {
    return this.liveEvaluation()?.userFingerprintStatus ?? 'empty';
  }

  private serverFingerprint(): string {
    return this.activeCertificate()?.fingerprintSha256 ?? '';
  }

  private isZh(): boolean {
    return this.strings.language === 'zh-CN';
  }

  private dateText(ms: number): string {
    return formatCertificateDate(ms, this.isZh());
  }

  private certExpiry(): string {
    const cert = this.activeCertificate();
    return cert !== null ? this.dateText(cert.notAfterMs) : '';
  }

  private isTrustedBySystem(): boolean {
    return this.liveEvaluation()?.resultingTrustMode === 'system';
  }

  private isCertChanged(): boolean {
    const evalRes = this.liveEvaluation();
    if (evalRes !== null && evalRes.changeStatus === 'changed') {
      return true;
    }
    const alert = this.matchingCertAlert();
    return alert !== null && alert.reason === 'certificate_changed';
  }

  /** The browser knows nothing of the fingerprint the user checked here, so it may still warn about the site. */
  private browserMayWarn(): boolean {
    return this.probeResult !== null && !this.probeResult.trustedBySystem;
  }

  private canGoBackToMyComputer(): boolean {
    return this.instanceState.personalAllowed && this.instanceState.activeId !== OFFICIAL_INSTANCE_ID;
  }

  private isUnchangedReverify(): boolean {
    if (!this.isReverify || this.probeResult === null || !this.probeResult.ok) {
      return false;
    }
    const evalRes = this.liveEvaluation();
    return evalRes !== null && !evalRes.hardBlocked && evalRes.changeStatus === 'unchanged' &&
      this.probeResult.policy?.policyBlocked !== true;
  }

  private headerTitle(): string {
    const c = this.copy();
    if (this.step === 'signInNotice') {
      return c.signInPageTitle;
    }
    if (this.isCertChanged()) {
      return c.certChangedPageTitle;
    }
    if (this.isReverify) {
      return c.reverifyTitle;
    }
    return this.filledInByCompany ? c.gateCompanyTitle : c.addServerPageTitle;
  }

  private headerSubtitle(): string {
    const c = this.copy();
    if (this.step === 'signInNotice') {
      return this.currentServerName();
    }
    if (this.isReverify && !this.isCertChanged()) {
      return this.currentServerName();
    }
    if (this.isCertChanged()) {
      return c.statusCertChanged;
    }
    if (this.filledInByCompany) {
      return c.gateCompanyFilledIn;
    }
    if (this.step === 'address') {
      return c.statusNotConnected;
    }
    if (this.probeResult?.policy?.clientUpgradeRequired === true) {
      return c.statusUpgradeRequired;
    }
    if (this.probeResult?.policy?.policyBlocked === true) {
      return c.statusSettingsPaused;
    }
    return c.statusNotSignedIn;
  }

  private canTapPrimaryConfirm(): boolean {
    if (this.confirming || this.probing || this.probeResult === null || !this.probeResult.ok) {
      return false;
    }
    const evalRes = this.liveEvaluation();
    if (evalRes === null || !evalRes.canConfirmTrust) {
      return false;
    }
    const policy = this.probeResult.policy;
    if (policy !== null && policy.policyBlocked) {
      return false;
    }
    return true;
  }

  /** There is no address to go back to and correct. */
  private hasFixedAddress(): boolean {
    return this.isReverify || this.filledInByCompany;
  }

  private isFullPageProblem(): boolean {
    const outcome = this.probeResult;
    if (outcome !== null && !outcome.ok && (this.hasFixedAddress() || outcome.error === 'instance_id_changed' ||
      outcome.error === 'server_error' || outcome.error === 'invalid_certificate')) {
      return true;
    }
    return this.liveEvaluation()?.hardBlocked === true || outcome?.policy?.policyBlocked === true;
  }

  private otherWayOut(): ProblemAction {
    if (this.isReverify) {
      return this.canGoBackToMyComputer() ? 'backToMyComputer' : 'none';
    }
    return this.filledInByCompany ? 'none' : 'changeAddress';
  }

  private problem(
    tone: BadgeTone,
    title: string,
    body: string,
    primary: ProblemAction = 'tryAgain',
    secondary: ProblemAction = this.otherWayOut(),
    nextStep: string = '',
  ): ProblemView {
    return { tone, icon: 'alert', title, body, nextStep, primary, secondary };
  }

  private updateProblem(title: string, body: string): ProblemView {
    if (this.instanceState.updatesAllowed) {
      return this.problem('warning', title, body, 'checkUpdates');
    }
    const note = this.copy().problemUpgradeCompanyManaged;
    return this.instanceState.personalAllowed
      ? this.problem('warning', title, body, 'backToMyComputer', 'none', note)
      : this.problem('warning', title, body, 'checkAgain', this.otherWayOut(), note);
  }

  /** What went wrong, in one page with one main way on. */
  private problemView(): ProblemView {
    const c = this.copy();
    const server = this.currentServerName();
    const host = this.currentServerHost();
    const outcome = this.probeResult;
    const error = outcome !== null ? outcome.error : '';
    if (error === 'instance_id_changed') {
      const removable = !this.instanceState.managedLocked && outcome?.existing !== null;
      return this.problem(
        'danger',
        formatInstanceTemplate(c.problemDifferentServerTitle, 'host', host),
        c.problemDifferentServerBody,
        removable ? 'removeServer' : 'notNow',
        removable ? 'notNow' : 'none',
      );
    }
    if (error === 'server_error') {
      return this.problem(
        'danger', formatInstanceTemplate(c.problemServerErrorTitle, 'server', server), c.problemServerErrorBody,
      );
    }
    if (error === 'network' || error === 'timeout') {
      return this.isOffline()
        ? this.problem(
          'danger',
          c.problemDeviceOfflineTitle,
          formatInstanceTemplate(c.problemDeviceOfflineBody, 'server', server),
        )
        : this.problem(
          'danger',
          formatInstanceTemplate(c.problemOfflineServerTitle, 'server', server),
          formatOfflineServerBody(this.savedRecord()?.lastCheckedAtMs ?? 0, Date.now(), this.strings.language),
        );
    }
    if (error === 'invalid_certificate') {
      return this.problem('danger', c.problemCertUnreadableTitle, c.problemCertUnreadableBody);
    }
    const cert = this.activeCertificate();
    const evalRes = this.liveEvaluation();
    if (cert !== null && evalRes !== null && evalRes.hardBlocked) {
      let view: ProblemView;
      if (evalRes.hardBlockReason === 'hostname_mismatch') {
        const body = formatInstanceTemplate(
          formatInstanceTemplate(c.problemHostMismatchBody, 'certHost', this.certHostDisplay(cert)), 'host', host,
        );
        view = this.otherWayOut() === 'changeAddress'
          ? this.problem('danger', c.problemHostMismatchTitle, body, 'changeAddress', 'tryAgain')
          : this.problem('danger', c.problemHostMismatchTitle, body);
      } else if (evalRes.hardBlockReason === 'expired') {
        view = this.problem(
          'danger',
          formatInstanceTemplate(c.problemCertExpiredTitle, 'server', server),
          formatInstanceTemplate(c.problemCertExpiredBody, 'date', this.certExpiry()),
        );
      } else if (evalRes.hardBlockReason === 'not_yet_valid') {
        view = this.problem(
          'danger',
          formatInstanceTemplate(c.problemCertNotValidYetTitle, 'server', server),
          c.problemCertNotValidYetBody,
        );
      } else {
        view = this.problem(
          'danger', formatInstanceTemplate(c.problemCertChangedTitle, 'server', server), c.problemCertChangedBody,
        );
      }
      view.icon = 'x-circle';
      return view;
    }
    const policy = outcome !== null ? outcome.policy : null;
    if (policy !== null && policy.clientUpgradeRequired) {
      return this.updateProblem(
        c.problemUpgradeTitle,
        formatInstanceTemplate(
          formatInstanceTemplate(
            formatInstanceTemplate(c.problemUpgradeBody, 'server', server), 'minimum', policy.minimumClientVersion,
          ),
          'current',
          getAppVersionName(),
        ),
      );
    }
    if (policy !== null && policy.policyBlockReasons.includes('policy_unsupported_capability')) {
      return this.updateProblem(c.problemMissingFeatureTitle, c.problemMissingFeatureBody);
    }
    if (policy !== null && policy.policyBlocked) {
      return this.problem(
        'warning',
        formatInstanceTemplate(c.problemSettingsPausedTitle, 'server', server),
        c.problemSettingsPausedBody,
        'checkAgain',
      );
    }
    return this.problem(
      'danger',
      formatInstanceTemplate(c.problemOfflineServerTitle, 'server', server),
      this.formatAddressError(error, outcome !== null ? outcome.origin : ''),
    );
  }

  private problemActionLabel(action: ProblemAction): string {
    const c = this.copy();
    switch (action) {
      case 'tryAgain':
        return this.probing ? c.actionConnecting : c.actionTryAgain;
      case 'checkAgain':
        return this.probing ? c.actionConnecting : c.actionCheckAgain;
      case 'changeAddress':
        return c.addressChangeAction;
      case 'backToMyComputer':
        return c.actionBackToMyComputer;
      case 'checkUpdates':
        return c.actionCheckUpdates;
      case 'removeServer':
        return c.serverRemoveAction;
      default:
        return c.actionNotNow;
    }
  }

  private isProblemActionEnabled(action: ProblemAction): boolean {
    return this.instanceState.leavingId.length === 0 &&
      (!this.probing || (action !== 'tryAgain' && action !== 'checkAgain'));
  }

  private runProblemAction(action: ProblemAction): void {
    switch (action) {
      case 'tryAgain':
      case 'checkAgain':
        void this.runProbe();
        break;
      case 'changeAddress':
        this.returnToAddress();
        break;
      case 'backToMyComputer':
        this.leaveForMyComputer();
        break;
      case 'checkUpdates':
        this.onOpenUpdates();
        break;
      case 'removeServer':
        this.confirmRemoveDifferentServer();
        break;
      default:
        this.onBack();
        break;
    }
  }

  private leaveForMyComputer(): void {
    this.clearSignInTimers();
    backToMyComputers();
    this.onFinished('personal');
  }

  private returnToAddress(): void {
    this.cancelProbe();
    this.confirmError = '';
    this.step = 'address';
  }

  private handleStepBack(): void {
    if (this.step === 'signInNotice') {
      if (this.account.status === 'signingIn') {
        accountSession.cancel();
      }
      this.clearSignInTimers();
      this.signInTimedOut = false;
      this.step = 'verify';
      return;
    }
    if (this.step === 'verify' && !this.hasFixedAddress()) {
      this.returnToAddress();
      return;
    }
    this.onBack();
  }

  private applyPastedOrScannedAddress(raw: string): boolean {
    const parsed = parseCompanyServerInput(raw);
    if (parsed.badConfig) {
      this.inlineAddressError = this.copy().errorBadConfigText;
      this.alreadyAddedRecord = null;
      return false;
    }
    this.addressInput = parsed.originRaw.length > 0 ? parsed.originRaw : raw.trim();
    this.inlineAddressError = '';
    this.alreadyAddedRecord = null;
    this.cameraDeniedNote = false;
    return true;
  }

  /** Only after a tap on the system's paste button, which is what lets the app read the clipboard. */
  private async readClipboard(): Promise<string> {
    try {
      const data = await pasteboard.getSystemPasteboard().getData();
      return (data.getPrimaryText() ?? '').trim();
    } catch {
      return '';
    }
  }

  private async pasteIntoAddress(): Promise<void> {
    const text = await this.readClipboard();
    if (text.length === 0) {
      this.inlineAddressError = this.copy().errorClipboardEmpty;
      return;
    }
    this.applyPastedOrScannedAddress(text);
  }

  private async pasteIntoFingerprint(): Promise<void> {
    const text = await this.readClipboard();
    if (text.length === 0) {
      this.showFingerprintNote('clipboard');
      return;
    }
    this.applyFingerprint(text, 'pasted');
  }

  private clearFingerprint(): void {
    this.clearFingerprintValidateTimer();
    this.itFingerprintInput = '';
    this.itFingerprintSource = 'typed';
    this.fingerprintNote = '';
    this.fingerprintValidationSettled = false;
    this.lastAnnouncedFingerprintStatus = '';
  }

  private applyFingerprint(raw: string, source: FingerprintSource): void {
    this.clearFingerprint();
    this.confirmError = '';
    if (isCopiedServerFingerprint(raw)) {
      this.showFingerprintNote('copied');
      return;
    }
    const extracted = extractFingerprintFromUserInput(raw);
    this.itFingerprintInput = extracted !== null ? formatFingerprintGroupsText(extracted) : raw.trim();
    this.itFingerprintSource = extracted !== null ? source : 'typed';
    this.fingerprintValidationSettled = true;
    this.announceFingerprintMatchIfChanged();
  }

  private typeFingerprint(value: string): void {
    // The field also reports the text it was given.
    if (value === this.itFingerprintInput) {
      return;
    }
    const complete = extractFingerprintFromUserInput(value);
    this.itFingerprintInput = complete !== null ? formatFingerprintGroupsText(complete) : value;
    this.itFingerprintSource = 'typed';
    this.fingerprintNote = '';
    this.confirmError = '';
    if (isCopiedServerFingerprint(value)) {
      this.showFingerprintNote('copied');
      return;
    }
    this.scheduleFingerprintValidation();
    this.announceFingerprintMatchIfChanged();
  }

  /** Takes over the system's own paste where it brings a whole fingerprint, so that it shows in groups too. */
  private systemPasteFingerprint(text: string, event: PasteEvent): void {
    if (!event.preventDefault ||
      (extractFingerprintFromUserInput(text) === null && !isCopiedServerFingerprint(text))) {
      return;
    }
    event.preventDefault();
    this.applyFingerprint(text, 'pasted');
  }

  private showFingerprintNote(note: FingerprintNote): void {
    this.fingerprintNote = note;
    this.announce(this.fingerprintNoteText());
  }

  private fingerprintNoteText(): string {
    const c = this.copy();
    switch (this.fingerprintNote) {
      case 'copied':
        return c.certCopiedFromPage;
      case 'clipboard':
        return c.errorClipboardEmpty;
      case 'camera':
        return c.errorCameraPermission;
      case 'scanner':
        return c.errorScanUnavailable;
      default:
        return '';
    }
  }

  /** The company may have sent its server's fingerprint with this device's settings. That is the one from IT. */
  private fillInCompanyFingerprint(outcome: CompanyServerProbeOutcome): void {
    const managed = this.instanceState.managedFingerprint;
    if (managed.length > 0 && this.itFingerprintInput.length === 0 && outcome.trust?.changeStatus === 'first_time') {
      this.applyFingerprint(managed, 'company');
    }
  }

  private async scanServerQr(): Promise<void> {
    this.cameraDeniedNote = false;
    const ctx = this.getUIContext().getHostContext() as common.Context | undefined;
    const outcome = await scanRawQrDetailed(ctx);
    if (outcome.status === 'ok' && outcome.rawValue.length > 0) {
      if (this.applyPastedOrScannedAddress(outcome.rawValue)) {
        void this.runProbe();
      }
    } else if (outcome.status === 'permission_denied') {
      this.cameraDeniedNote = true;
    } else if (outcome.status === 'unavailable' || outcome.status === 'error') {
      this.inlineAddressError = this.copy().errorScanUnavailable;
    }
  }

  private async scanFingerprintQr(): Promise<void> {
    const ctx = this.getUIContext().getHostContext() as common.Context | undefined;
    const outcome = await scanRawQrDetailed(ctx);
    if (outcome.status === 'ok' && outcome.rawValue.length > 0) {
      this.applyFingerprint(outcome.rawValue, 'scanned');
    } else if (outcome.status === 'permission_denied') {
      this.showFingerprintNote('camera');
    } else if (outcome.status === 'unavailable' || outcome.status === 'error') {
      this.showFingerprintNote('scanner');
    }
  }

  private shouldEnterVerifyStep(outcome: CompanyServerProbeOutcome): boolean {
    const err = outcome.error;
    return outcome.ok || this.hasFixedAddress() || err === 'hostname_mismatch' || err === 'expired' ||
      err === 'not_yet_valid' || err === 'invalid_certificate' || err === 'instance_id_changed' ||
      err === 'server_error';
  }

  private cancelProbe(): void {
    this.probeAttempt++;
    this.clearSlowTimer();
    this.probing = false;
    this.slowConnecting = false;
  }

  private async runProbe(): Promise<void> {
    if (this.probing) {
      return;
    }
    this.inlineAddressError = '';
    this.confirmError = '';
    this.alreadyAddedRecord = null;
    this.cameraDeniedNote = false;
    const address = this.addressInput.trim();
    if (address.length === 0) {
      this.inlineAddressError = this.copy().errorNotUrl;
      return;
    }
    this.cancelProbe();
    const attempt = this.probeAttempt;
    this.probing = true;
    // Keep the current verification / problem screen visible while "Try again" runs so the page never blanks.
    if (this.step !== 'verify') {
      this.probeResult = null;
      this.trustedRecord = null;
    }
    this.slowTimer = setTimeout((): void => {
      this.slowConnecting = this.probing;
    }, 10000);
    try {
      const outcome = await instanceStore.probeCompanyServer(address, Date.now());
      if (attempt === this.probeAttempt) {
        this.showOutcome(outcome);
      }
    } finally {
      if (attempt === this.probeAttempt) {
        this.cancelProbe();
      }
    }
  }

  private showOutcome(outcome: CompanyServerProbeOutcome): void {
    this.probeResult = outcome;
    if (outcome.origin !== this.fingerprintOrigin) {
      this.clearFingerprint();
      this.fingerprintOrigin = outcome.origin;
    }
    // Already-added healthy server on Step 1 -> stay on Step 1 and offer "Open {server}" directly.
    if (outcome.ok && outcome.existing !== null && !this.isReverify &&
      outcome.trust !== null && outcome.trust.changeStatus === 'unchanged' &&
      !outcome.trust.hardBlocked && outcome.policy?.policyBlocked !== true) {
      this.alreadyAddedRecord = outcome.existing;
      if (this.filledInByCompany) {
        this.handleOpenAlreadyAdded();
        return;
      }
      this.inlineAddressError = formatInstanceTemplate(this.copy().errorAlreadyAdded, 'server', outcome.existing.name);
      this.step = 'address';
      return;
    }
    if (this.shouldEnterVerifyStep(outcome)) {
      this.fillInCompanyFingerprint(outcome);
      this.step = 'verify';
    } else {
      this.step = 'address';
      this.inlineAddressError = this.formatAddressError(outcome.error, outcome.origin);
    }
  }

  private formatAddressError(code: string, origin: string): string {
    const c = this.copy();
    const host = displayHostOfOrigin(origin.length > 0 ? origin : this.addressInput.trim());
    const shownHost = host.length > 0 ? host : this.addressInput.trim();
    switch (code) {
      case 'invalid_config':
        return c.errorBadConfigText;
      case 'cleanup_pending': return this.strings.storageClearFailed;
      case 'has_path_or_query':
        return c.errorHasPath;
      case 'not_https':
        return c.errorHttpNotAllowed;
      case 'official_domain':
        return c.errorOfficialAddress;
      case 'managed_locked':
        return c.errorManagedLock;
      case 'limit_reached':
        return c.errorLimitReached;
      case 'redirect_refused':
        return c.errorRedirectRefused;
      case 'origin_mismatch':
        return c.errorAddressMismatch;
      case 'timeout':
        return this.isOffline()
          ? c.errorDeviceOffline
          : formatInstanceTemplate(c.errorTimedOutHost, 'host', shownHost);
      case 'network':
        return this.isOffline()
          ? c.errorDeviceOffline
          : formatInstanceTemplate(c.errorUnreachableHost, 'host', shownHost);
      case 'http_error':
      case 'discovery_invalid':
        return c.errorNotCompanyServer;
      default:
        return c.errorNotUrl;
    }
  }

  private copyVerificationDetails(): void {
    const lines: string[] = [];
    const name = this.currentServerName();
    const host = this.currentServerHost();
    lines.push(name === host ? `Server: ${host}` : `Server: ${name} (${host})`);
    const cert = this.activeCertificate();
    if (cert !== null) {
      lines.push(`Issuer: ${cert.issuer}`);
      lines.push(`Valid: ${this.dateText(cert.notBeforeMs)} - ${this.dateText(cert.notAfterMs)}`);
      lines.push(`SHA-256: ${formatFingerprintLines(cert.fingerprintSha256).join(' ')}`);
    }
    if (this.probeResult?.discovery !== null && this.probeResult?.discovery !== undefined) {
      lines.push(`Server ID: ${this.probeResult.discovery.instanceId}`);
      lines.push(`Minimum version: ${this.probeResult.discovery.minimumClientVersion}`);
    }
    if (this.probeResult?.policy !== null && this.probeResult?.policy !== undefined &&
      this.probeResult.policy.policyBlockReasons.length > 0) {
      lines.push(`Reasons: ${this.probeResult.policy.policyBlockReasons.join(', ')}`);
    }
    if (cert !== null) {
      lines.push(UNCHECKED_FINGERPRINT_NOTE);
    }
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, lines.join('\n'));
      void board.setData(data);
      showAppToast(this.copy().actionCopied);
    } catch {
      // Ignore pasteboard unavailability.
    }
  }

  private copySignInAddress(): void {
    const url = this.account.lastSignInUrl ?? '';
    if (url.length === 0) {
      return;
    }
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, url);
      void board.setData(data);
      showAppToast(this.copy().actionCopied);
    } catch {
      // Ignore pasteboard unavailability.
    }
  }

  private toggleDetails(): void {
    const next = !this.detailsExpanded;
    if (this.store.reduceMotion) {
      this.detailsExpanded = next;
      return;
    }
    this.getUIContext().animateTo({
      duration: 200,
      curve: Curve.EaseOut,
    }, (): void => {
      this.detailsExpanded = next;
    });
  }

  private toggleNoFingerprint(): void {
    const next = !this.noFingerprintExpanded;
    if (this.store.reduceMotion) {
      this.noFingerprintExpanded = next;
      return;
    }
    this.getUIContext().animateTo({
      duration: 180,
      curve: Curve.EaseOut,
    }, (): void => {
      this.noFingerprintExpanded = next;
    });
  }

  private handleOpenAlreadyAdded(): void {
    if (this.alreadyAddedRecord === null) {
      return;
    }
    const target = this.alreadyAddedRecord;
    const res = instanceStore.switchInstance(target.id);
    if (res.ok) {
      this.onFinished('server');
    } else {
      this.inlineAddressError = this.copy().errorManagedLock;
    }
  }

  private confirmRemoveDifferentServer(): void {
    const target = this.probeResult?.existing;
    if (target === null || target === undefined || this.instanceState.managedLocked) {
      return;
    }
    const c = this.copy();
    try {
      const id = target.id;
      showAppAlert(this.getUIContext(), {
        title: formatInstanceTemplate(c.serverRemoveDialogTitle, 'server', target.name),
        message: c.serverRemoveDialogMessage,
        autoCancel: true,
        primaryButton: {
          value: c.serverCancel,
          action: (): void => {},
        },
        secondaryButton: {
          value: c.serverRemoveConfirm,
          fontColor: this.palette().danger,
          action: (): void => {
            void instanceStore.removeCompanyServer(id).then((removed: boolean): void => {
              // Removing it takes a few seconds, and the user may have left before.
              if (removed && !this.isClosed) {
                this.onBack();
              }
            });
          },
        },
      }, (): boolean => !this.isClosed && !this.instanceState.managedLocked && this.probeResult?.existing?.id === id,
        (): void => this.confirmRemoveDifferentServer());
    } catch {
      // Never remove a server if the confirmation dialog cannot be presented.
    }
  }

  private handleUnchangedDone(): void {
    if (this.probeResult !== null) {
      instanceStore.acknowledgeUnchangedCertificate(this.probeResult, Date.now());
    }
    this.onBack();
  }

  private handleConfirm(): void {
    if (!this.canTapPrimaryConfirm() || this.probeResult === null) {
      return;
    }
    this.confirming = true;
    this.confirmError = '';
    try {
      const wasCertChanged = this.isCertChanged();
      const result = instanceStore.confirmAndSelectCompanyServer(
        this.probeResult,
        this.itFingerprintInput,
        Date.now(),
      );
      if (!result.ok || result.record === null) {
        this.confirmError = this.formatConfirmError(result.error);
        if (this.confirmError.length === 0) {
          void this.runProbe();
        }
        return;
      }
      this.trustedRecord = result.record;
      if (this.isReverify || wasCertChanged) {
        this.onFinished('server');
      } else {
        this.step = 'signInNotice';
        void this.launchCompanySignIn();
      }
    } finally {
      this.confirming = false;
    }
  }

  private formatConfirmError(error: string): string {
    const c = this.copy();
    switch (error) {
      case 'managed_locked':
      case 'managed_policy_corrupted':
        return c.errorManagedLock;
      case 'limit_reached':
        return c.errorLimitReached;
      case 'invalid_record':
      case 'probe_incomplete':
        return c.errorNotCompanyServer;
      default:
        return '';
    }
  }

  private certHostDisplay(cert: ParsedCertificate): string {
    if (cert.sanDnsNames.length > 0) {
      return cert.sanDnsNames[0];
    }
    if (cert.sanIpAddresses.length > 0) {
      return cert.sanIpAddresses[0];
    }
    return cert.subjectCommonName.length > 0 ? cert.subjectCommonName : this.currentServerHost();
  }

  private signInService(): string {
    const discovery = this.probeResult?.discovery ?? null;
    const oidc = discovery !== null ? findOidcProvider(discovery) : null;
    return oidc !== null ? oidc.issuer : '';
  }

  private matchLabel(): string {
    const c = this.copy();
    switch (this.fingerprintStatus()) {
      case 'matched':
        return c.certMatchOk;
      case 'mismatched':
        return c.certMatchMismatch;
      case 'invalid':
        // Wait until the user pauses typing or blurs the input before showing "Invalid format".
        return this.fingerprintValidationSettled ? c.certMatchInvalid : '';
      default:
        // Never flash "Invalid format" while the user is still typing partial hex ('incomplete').
        return '';
    }
  }

  private matchLabels(): string[] {
    const label = this.matchLabel();
    return label.length > 0 ? [label] : [];
  }

  private matchTone(): BadgeTone {
    const status = this.fingerprintStatus();
    return status === 'matched' ? 'success' : (status === 'mismatched' ? 'danger' : 'warning');
  }

  private step3Model(): Step3SignInViewModel {
    return resolveStep3SignInView({
      accountStatus: this.account.status,
      accountError: this.account.error,
      signInTimedOut: this.signInTimedOut,
      signInAttempted: this.signInAttempted,
      personalAllowed: this.instanceState.personalAllowed,
      updatesAllowed: this.instanceState.updatesAllowed,
      serverName: this.currentServerName(),
      loginHost: this.signInHostDisplay(),
      minimumVersion: this.trustedRecord?.minimumClientVersion ?? '0.0.0',
      currentVersion: getAppVersionName(),
      hasBrowserUrl: (this.account.lastSignInUrl ?? '').length > 0,
      fallbackErrorMessage: accountMessage(this.account, this.isZh()),
    }, this.strings.language);
  }

  private runStep3PrimaryAction(action: Step3PrimaryAction): void {
    if (action === 'openAgain' || action === 'tryAgain') {
      void this.launchCompanySignIn();
    } else if (action === 'copyUrl') {
      this.copySignInAddress();
    } else if (action === 'checkUpdates') {
      this.clearSignInTimers();
      this.onOpenUpdates();
    } else if (action === 'backToMyComputer') {
      this.leaveForMyComputer();
    } else if (action === 'done') {
      this.clearSignInTimers();
      this.onFinished('later');
    }
  }

  private runStep3SecondaryAction(action: Step3SecondaryAction): void {
    if (action === 'backToVerify') {
      if (this.account.status === 'signingIn') {
        accountSession.cancel();
      }
      this.clearSignInTimers();
      this.signInTimedOut = false;
      this.step = 'verify';
    } else if (action === 'tryAgain') {
      void this.launchCompanySignIn();
    } else if (action === 'notNow' || action === 'done') {
      if (this.account.status === 'signingIn') {
        accountSession.cancel();
      }
      this.clearSignInTimers();
      this.onFinished('later');
    } else if (action === 'backToMyComputer') {
      this.leaveForMyComputer();
    }
  }

  private unchangedText(): string {
    const text = formatInstanceTemplate(
      this.copy().certUnchangedBody, 'checked', this.dateText(this.previousTrustedCert()?.trustedAtMs ?? Date.now()),
    );
    return formatInstanceTemplate(text, 'expiry', this.certExpiry());
  }

  private systemTrustedText(): string {
    const text = formatInstanceTemplate(
      this.copy().certSystemTrustedNote, 'issuer', this.activeCertificate()?.issuer ?? '',
    );
    return formatInstanceTemplate(text, 'date', this.certExpiry());
  }

  private hostAndDatesText(): string {
    const text = formatInstanceTemplate(this.copy().certHostValiditySummary, 'host', this.currentServerHost());
    return formatInstanceTemplate(text, 'date', this.certExpiry());
  }

  private details(): DetailItem[] {
    const c = this.copy();
    const discovery = this.probeResult?.discovery ?? null;
    const reasons = this.probeResult?.policy?.policyBlockReasons ?? [];
    const cert = this.activeCertificate();
    const items: DetailItem[] = [];
    if (discovery !== null) {
      items.push({ label: c.detailServerIdLabel, value: discovery.instanceId, mono: true });
    }
    if (cert !== null) {
      const validity = `${this.dateText(cert.notBeforeMs)} – ${this.dateText(cert.notAfterMs)}`;
      const fingerprint = formatFingerprintLines(cert.fingerprintSha256).join(' ');
      items.push({ label: c.detailIssuerLabel, value: cert.issuer, mono: false });
      items.push({ label: c.detailValidityLabel, value: validity, mono: false });
      items.push({ label: c.detailFullFingerprintLabel, value: fingerprint, mono: true });
    }
    if (this.signInService().length > 0) {
      items.push({ label: c.detailSignInServiceLabel, value: this.signInService(), mono: true });
    }
    if (discovery !== null) {
      items.push({ label: c.detailMinVersionLabel, value: discovery.minimumClientVersion, mono: true });
    }
    if (reasons.length > 0) {
      items.push({ label: c.detailReasonCodeLabel, value: reasons.join(', '), mono: true });
    }
    return items;
  }

  private fingerprintSourceText(): string {
    const c = this.copy();
    switch (this.itFingerprintSource) {
      case 'company':
        return c.gateCompanyFilledIn;
      case 'scanned':
        return c.certSourceScanned;
      default:
        return c.certSourcePasted;
    }
  }

  private browserHelpText(): string {
    const c = this.copy();
    return this.browserMayWarn() ? `${c.dockBrowserNote}\n${c.signInBrowserErrorHelp}` : c.signInBrowserErrorHelp;
  }

  private teamDecidesRecovery(): boolean {
    return this.probeResult?.discovery?.recovery === 'company-optional';
  }

  private isTrustingNewCert(): boolean {
    return this.isReverify || this.isCertChanged();
  }

  private hasDock(): boolean {
    if (this.step === 'address') {
      return !this.hasFixedAddress();
    }
    return this.step === 'verify' && !this.isFullPageProblem() && this.activeCertificate() !== null;
  }

  private dockNotes(): string[] {
    const c = this.copy();
    if (this.step === 'address') {
      return [c.step1DockNote];
    }
    if (this.isUnchangedReverify()) {
      return [];
    }
    return this.browserMayWarn() && !this.isTrustingNewCert()
      ? [c.dockReassuranceNote, c.dockBrowserNote]
      : [c.dockReassuranceNote];
  }

  private dockPrimaryLabel(): string {
    const c = this.copy();
    if (this.step === 'address') {
      if (this.probing) {
        return c.actionConnecting;
      }
      if (this.alreadyAddedRecord !== null) {
        return formatInstanceTemplate(c.actionOpenServer, 'server', this.alreadyAddedRecord.name);
      }
      const unreachable = this.probeResult?.error === 'network' || this.probeResult?.error === 'timeout';
      return this.inlineAddressError.length > 0 && unreachable ? c.actionTryAgain : c.actionNext;
    }
    if (this.isUnchangedReverify()) {
      return c.actionDone;
    }
    return this.isTrustingNewCert() ? c.dockPrimaryTrustNewCert : c.dockPrimaryTrustAndSignIn;
  }

  private dockSecondaryLabel(): string {
    if (this.step === 'verify' && this.isUnchangedReverify()) {
      return '';
    }
    return this.step === 'verify' && this.isCertChanged() ? this.copy().actionNotNow : this.copy().serverCancel;
  }

  private isDockPrimaryEnabled(): boolean {
    if (this.step === 'address') {
      return !this.probing && this.addressInput.trim().length > 0;
    }
    return this.isUnchangedReverify() || this.canTapPrimaryConfirm();
  }

  private runDockPrimary(): void {
    if (this.step === 'address') {
      if (this.alreadyAddedRecord !== null) {
        this.handleOpenAlreadyAdded();
      } else {
        void this.runProbe();
      }
    } else if (this.isUnchangedReverify()) {
      this.handleUnchangedDone();
    } else {
      this.handleConfirm();
    }
  }

  /** What it replaces is gone at once, so that the two never overlap. */
  private fadeIn(): TransitionEffect {
    return this.store.reduceMotion
      ? TransitionEffect.IDENTITY
      : TransitionEffect.asymmetric(
        TransitionEffect.OPACITY.animation({ duration: 180, curve: Curve.EaseOut }),
        TransitionEffect.IDENTITY,
      );
  }

  // ---------- Shared pieces ----------

  /** The app may read the clipboard after a tap on the system's own paste button, and at no other time. */
  @Builder
  private PasteAction(withIcon: boolean, onPaste: () => void) {
    PasteButton(withIcon
      ? { icon: PasteIconStyle.LINES, text: PasteDescription.PASTE, buttonType: ButtonType.Normal }
      : { text: PasteDescription.PASTE, buttonType: ButtonType.Normal })
      .fontSize(this.ts(13))
      .fontWeight(FontWeight.Medium)
      .fontColor(this.palette().primaryInk)
      .iconSize(14)
      .iconColor(this.palette().primaryInk)
      .textIconSpace(4)
      .backgroundColor(this.palette().subtle)
      .borderRadius(10)
      .height(42)
      .padding({ left: 11, right: 11 })
      .onClick((_event: ClickEvent, result: PasteButtonOnClickResult): void => {
        if (result === PasteButtonOnClickResult.SUCCESS) {
          onPaste();
        }
      });
  }

  @Builder
  private MatchBadge() {
    ForEach(this.matchLabels(), (label: string) => {
      Row() {
        StatusBadge({
          label: label,
          tone: this.matchTone(),
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .transition(this.fadeIn());
    }, (label: string): string => label);
  }

  @Builder
  private CardDivider() {
    Divider().color(this.palette().lineSubtle).strokeWidth(0.5).margin({ left: 14 });
  }

  @Builder
  private CopyDetailsButton() {
    YuyuButton({
      text: this.copy().actionCopyDetails,
      icon: 'copy',
      buttonStyle: 'ghost',
      palette: this.palette(),
      textSizeIndex: this.store.textSizeIndex,
      onTap: (): void => this.copyVerificationDetails(),
    });
  }

  @Builder
  private DockNotes() {
    Column({ space: 4 }) {
      ForEach(this.dockNotes(), (note: string) => {
        Text(note)
          .fontSize(this.ts(12.5))
          .lineHeight(this.ts(18))
          .fontColor(this.palette().ink3)
          .textAlign(TextAlign.Center)
          .width('100%');
      }, (note: string): string => note);
    }
    .width('100%');
  }

  // ---------- Step 1: Enter Address ----------

  @Builder
  private AddressCard() {
    Column({ space: 10 }) {
      Text(this.copy().addressCardTitle)
        .fontSize(this.ts(13))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette().ink3)
        .width('100%');

      Text(this.copy().addressFieldLabel)
        .fontSize(this.ts(14))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette().ink)
        .width('100%');

      TextInput({
        text: this.addressInput,
        placeholder: this.copy().addressFieldPlaceholder,
      })
        .type(InputType.URL)
        .width('100%')
        .height(44)
        .fontSize(this.ts(14.5))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette().ink)
        .placeholderColor(this.palette().faint)
        .backgroundColor(this.palette().subtle)
        .borderRadius(11)
        .padding({ left: 12, right: 12 })
        .defaultFocus(true)
        .enabled(!this.probing)
        .enterKeyType(EnterKeyType.Next)
        .onChange((val: string): void => {
          // The field also reports the text it was given, which must not clear the reason shown below it.
          if (val === this.addressInput) {
            return;
          }
          this.addressInput = val;
          this.inlineAddressError = '';
          this.alreadyAddedRecord = null;
          this.cameraDeniedNote = false;
        })
        .onSubmit((): void => {
          if (this.isDockPrimaryEnabled()) {
            this.runDockPrimary();
          }
        });

      Text(this.copy().addressHelper)
        .fontSize(this.ts(12.5))
        .lineHeight(this.ts(18))
        .fontColor(this.palette().ink3)
        .width('100%');

      if (this.inlineAddressError.length > 0) {
        Text(this.inlineAddressError)
          .fontSize(this.ts(13.5))
          .lineHeight(this.ts(19.5))
          .fontColor(this.alreadyAddedRecord !== null ? this.palette().ink : this.palette().danger)
          .width('100%');
      }

      if (this.cameraDeniedNote) {
        Row({ space: 8 }) {
          Text(this.copy().errorCameraPermission)
            .fontSize(this.ts(13))
            .lineHeight(this.ts(18.5))
            .fontColor(this.palette().ink)
            .layoutWeight(1);
          this.PasteAction(false, (): void => {
            void this.pasteIntoAddress();
          });
        }
        .width('100%')
        .padding(10)
        .borderRadius(10)
        .backgroundColor(this.palette().warningTint)
        .alignItems(VerticalAlign.Center);
      }

      Divider().color(this.palette().lineSubtle).strokeWidth(0.5).margin({ top: 4 });

      Row({ space: 8 }) {
        Text(this.copy().addressHaveConfigOrQr)
          .fontSize(this.ts(13))
          .fontColor(this.palette().ink3)
          .layoutWeight(1);

        if (!this.cameraDeniedNote) {
          this.PasteAction(true, (): void => {
            void this.pasteIntoAddress();
          });
        }

        if (canScanQr()) {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 4 }) {
              YuyuIcon({ icon: 'scan', iconSize: 14, tint: this.palette().primaryInk });
              Text(this.copy().actionScanQr)
                .fontSize(this.ts(13))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette().primaryInk);
            }
          }
          .height(42)
          .padding({ left: 11, right: 11 })
          .borderRadius(10)
          .backgroundColor(this.palette().subtle)
          .enabled(!this.probing)
          .onClick((): void => {
            void this.scanServerQr();
          });
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette().card)
    .border({ width: 0.5, color: this.palette().line });
  }

  @Builder
  private ConnectingCard() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        TurnDots({
          phase: 'fetch',
          color: this.palette().ink3,
          dotGridSize: 16,
          reduceMotion: this.store.reduceMotion,
        });
        Column({ space: 2 }) {
          Text(formatInstanceTemplate(this.copy().loadingConnectingTo, 'host', this.currentServerHost()))
            .fontSize(this.ts(14.5))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette().ink);
          if (this.slowConnecting) {
            Text(formatInstanceTemplate(this.copy().loadingStillWaiting, 'host', this.currentServerHost()))
              .fontSize(this.ts(12.5))
              .fontColor(this.palette().ink3);
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
      }
      .width('100%');

      Column({ space: 8 }) {
        Column().width('36%').height(13).borderRadius(6).backgroundColor(this.palette().subtle);
        Column().width('100%').height(18).borderRadius(7).backgroundColor(this.palette().subtle);
        Column().width('82%').height(18).borderRadius(7).backgroundColor(this.palette().subtle);
        Column().width('58%').height(13).borderRadius(6).backgroundColor(this.palette().subtle);
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .accessibilityLevel('no');
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette().card)
    .border({ width: 0.5, color: this.palette().line });
  }

  // ---------- Step 2: Unchanged Re-check View ----------

  @Builder
  private UnchangedCard() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        YuyuIcon({ icon: 'shield-check', iconSize: 22, tint: this.palette().success });
        Text(this.copy().certUnchangedTitle)
          .fontSize(this.ts(17))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette().ink)
          .layoutWeight(1);
        StatusBadge({
          label: this.copy().certMatchOk,
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Text(this.unchangedText())
        .fontSize(this.ts(14))
        .lineHeight(this.ts(20))
        .fontColor(this.palette().ink2)
        .width('100%');

      Divider().color(this.palette().lineSubtle).strokeWidth(0.5);

      Text(this.copy().certFingerprintFromServer)
        .fontSize(this.ts(12.5))
        .fontColor(this.palette().ink3)
        .width('100%');
      FingerprintGroups({
        hex: this.serverFingerprint(),
        groupsPerRow: this.fingerprintGroupsPerRow(),
        palette: this.palette(),
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    .width('100%')
    .padding(16)
    .borderRadius(16)
    .backgroundColor(this.palette().card)
    .border({ width: 0.5, color: this.palette().line });
  }

  // ---------- Step 2: Full-Page Problem Screens ----------

  @Builder
  private ProblemPage() {
    ProblemCard({
      icon: this.problemView().icon,
      tone: this.problemView().tone,
      title: this.problemView().title,
      body: this.problemView().body,
      nextStep: this.problemView().nextStep,
      palette: this.palette(),
      textSizeIndex: this.store.textSizeIndex,
    });

    Column({ space: 10 }) {
      YuyuButton({
        text: this.problemActionLabel(this.problemView().primary),
        buttonStyle: this.problemView().primary === 'removeServer' ? 'danger' : 'primary',
        enabledState: this.isProblemActionEnabled(this.problemView().primary),
        palette: this.palette(),
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => this.runProblemAction(this.problemView().primary),
      });
      if (this.problemView().secondary !== 'none') {
        YuyuButton({
          text: this.problemActionLabel(this.problemView().secondary),
          buttonStyle: 'subtle',
          enabledState: this.isProblemActionEnabled(this.problemView().secondary),
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.runProblemAction(this.problemView().secondary),
        });
      }
    }
    .width('100%');

    if (this.activeCertificate() !== null) {
      this.DetailsCard();
      this.CopyDetailsButton();
    }
  }

  // ---------- Step 2: Certificate Changed (aligned diff, zero bypass checkbox) ----------

  @Builder
  private ChangedFingerprintsCard() {
    Column({ space: 12 }) {
      Column({ space: 5 }) {
        Text(this.copy().problemCertPrevLabel)
          .fontSize(this.ts(12.5))
          .fontColor(this.palette().ink3)
          .width('100%');
        FingerprintGroups({
          hex: this.previousTrustedCert()?.fingerprintSha256 ?? '',
          muted: true,
          groupsPerRow: this.fingerprintGroupsPerRow(),
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .width('100%');

      Column({ space: 5 }) {
        Text(this.copy().problemCertNowLabel)
          .fontSize(this.ts(12.5))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().danger)
          .width('100%');
        FingerprintGroups({
          hex: this.serverFingerprint(),
          compareHex: this.previousTrustedCert()?.fingerprintSha256 ?? '',
          groupsPerRow: this.fingerprintGroupsPerRow(),
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .width('100%');

      Divider().color(this.palette().lineSubtle).strokeWidth(0.5);

      this.ItFingerprintBlock();
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette().card)
    .border({ width: 0.5, color: this.palette().line });
  }

  // ---------- Step 2: Normal Verification Cards ----------

  @Builder
  private ServerSummaryCard() {
    Column({ space: 0 }) {
      Text(this.copy().serverCardTitle)
        .fontSize(this.ts(13))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette().ink3)
        .width('100%')
        .padding({ left: 4, right: 4, bottom: 6 });

      Column({ space: 0 }) {
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(this.copy().addressFieldLabel)
              .fontSize(this.ts(12.5))
              .fontColor(this.palette().ink3);
            Text(this.probeResult?.origin ?? '')
              .fontSize(this.ts(14.5))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette().ink)
              .wordBreak(WordBreak.BREAK_ALL);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          if (!this.hasFixedAddress()) {
            Text(this.copy().addressChangeAction)
              .fontSize(this.ts(13.5))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette().control)
              .padding({ left: 12, right: 14 })
              .height(44)
              .margin({ right: -14 })
              .onClick((): void => this.returnToAddress());
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 10 })
        .alignItems(VerticalAlign.Center);

        if (this.probeResult !== null && this.probeResult.discovery !== null) {
          this.CardDivider();
          Column({ space: 3 }) {
            Row({ space: 14 }) {
              Text(this.copy().serverCompanyLabel)
                .fontSize(this.ts(13.5))
                .fontColor(this.palette().ink3);
              Text(this.probeResult.discovery.name)
                .fontSize(this.ts(15))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette().ink)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .textAlign(TextAlign.End)
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Top);
            Text(this.isTrustedBySystem() ? this.copy().serverNameNoteTrusted : this.copy().serverNameNoteFingerprint)
              .fontSize(this.ts(12.5))
              .lineHeight(this.ts(18))
              .fontColor(this.palette().ink3)
              .width('100%');
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 });

          this.CardDivider();
          Column({ space: 3 }) {
            Text(this.copy().serverSignInValue)
              .fontSize(this.ts(14.5))
              .fontColor(this.palette().ink)
              .width('100%');
            if (this.signInService().length > 0) {
              Text(displayHostOfOrigin(this.signInService()))
                .fontSize(this.ts(12.5))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette().ink2)
                .maxLines(2)
                .wordBreak(WordBreak.BREAK_ALL)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%');
            }
            Text(this.copy().serverSignInSeparateNote)
              .fontSize(this.ts(12.5))
              .fontColor(this.palette().ink3)
              .width('100%');
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 });
        }
      }
      .width('100%')
      .borderRadius(16)
      .backgroundColor(this.palette().card)
      .border({ width: 0.5, color: this.palette().line });
    }
    .width('100%');
  }

  @Builder
  private FingerprintField() {
    TextInput({
      text: this.itFingerprintInput,
      placeholder: this.copy().certItFingerprintPlaceholder,
    })
      .width('100%')
      .height(42)
      .fontSize(this.ts(13.5))
      .fontFamily(MONO_FONT_FAMILY)
      .fontColor(this.palette().ink)
      .placeholderColor(this.palette().faint)
      .backgroundColor(this.palette().subtle)
      .borderRadius(10)
      .padding({ left: 10, right: 10 })
      .enterKeyType(EnterKeyType.Done)
      .onPaste((content: string, event: PasteEvent): void => this.systemPasteFingerprint(content, event))
      .onChange((val: string): void => this.typeFingerprint(val))
      .onBlur((): void => {
        this.clearFingerprintValidateTimer();
        this.fingerprintValidationSettled = true;
        this.announceFingerprintMatchIfChanged();
      })
      .onSubmit((): void => {
        this.clearFingerprintValidateTimer();
        this.fingerprintValidationSettled = true;
        if (this.canTapPrimaryConfirm()) {
          this.handleConfirm();
        }
      });
  }

  @Builder
  private FingerprintTools() {
    this.PasteAction(false, (): void => {
      void this.pasteIntoFingerprint();
    });

    if (canScanQr()) {
      Button({ type: ButtonType.Normal }) {
        YuyuIcon({ icon: 'scan', iconSize: 16, tint: this.palette().primaryInk });
      }
      .width(42)
      .height(42)
      .borderRadius(10)
      .backgroundColor(this.palette().subtle)
      .accessibilityText(this.copy().actionScanQr)
      .onClick((): void => {
        void this.scanFingerprintQr();
      });
    }
  }

  @Builder
  private ItFingerprintBlock() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(this.isCertChanged() ? this.copy().problemCertNewItLabel : this.copy().certItFingerprintLabel)
          .fontSize(this.ts(13.5))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().ink)
          .layoutWeight(1);
        this.MatchBadge();
      }
      .width('100%')
      .constraintSize({ minHeight: 24 })
      .alignItems(VerticalAlign.Center);

      if (this.itFingerprintSource !== 'typed') {
        FingerprintGroups({
          hex: this.itFingerprintInput,
          compareHex: this.fingerprintStatus() === 'mismatched' ? this.serverFingerprint() : '',
          groupsPerRow: this.fingerprintGroupsPerRow(),
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
        });
        Row({ space: 8 }) {
          Text(this.fingerprintSourceText())
            .fontSize(this.ts(12.5))
            .fontColor(this.palette().ink3)
            .layoutWeight(1);
          if (this.itFingerprintSource !== 'company') {
            this.FingerprintTools();
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      } else if (this.shouldStackDock()) {
        this.FingerprintField();
        Row({ space: 8 }) {
          this.FingerprintTools();
        }
        .width('100%');
      } else {
        Row({ space: 8 }) {
          Column() {
            this.FingerprintField();
          }
          .layoutWeight(1);
          this.FingerprintTools();
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }

      if (this.fingerprintNote.length > 0) {
        Text(this.fingerprintNoteText())
          .fontSize(this.ts(13))
          .lineHeight(this.ts(18.5))
          .fontColor(this.palette().ink)
          .width('100%')
          .padding(10)
          .borderRadius(10)
          .backgroundColor(this.palette().warningTint);
      }

      if (this.fingerprintStatus() === 'mismatched') {
        Text(this.copy().certMatchMismatchHint)
          .fontSize(this.ts(13))
          .lineHeight(this.ts(18.5))
          .fontColor(this.palette().danger)
          .width('100%');
      } else if (this.itFingerprintSource !== 'company') {
        Text(this.copy().certItFingerprintHelper)
          .fontSize(this.ts(12.5))
          .lineHeight(this.ts(18))
          .fontColor(this.palette().ink3)
          .width('100%');
      }

      if (!this.isCertChanged() && this.itFingerprintSource !== 'company') {
        Row({ space: 4 }) {
          Text(this.copy().certNoFingerprintToggle)
            .fontSize(this.ts(12.5))
            .fontColor(this.palette().control);
          YuyuIcon({
            icon: this.noFingerprintExpanded ? 'chevron-up' : 'chevron-down',
            iconSize: 12,
            tint: this.palette().control,
          });
        }
        .alignSelf(ItemAlign.Start)
        .height(24)
        .responseRegion({ x: 0, y: -10, width: '100%', height: 44 })
        .accessibilityGroup(true)
        .onClick((): void => {
          this.toggleNoFingerprint();
        });

        if (this.noFingerprintExpanded) {
          Text(this.copy().certNoFingerprintAnswer)
            .fontSize(this.ts(12.5))
            .lineHeight(this.ts(18))
            .fontColor(this.palette().ink2)
            .width('100%');
        }
      }
    }
    .width('100%');
  }

  @Builder
  private SystemTrustedCard() {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        YuyuIcon({ icon: 'shield-check', iconSize: 19, tint: this.palette().success });
        Text(this.copy().certSystemTrustedTitle)
          .fontSize(this.ts(15))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().ink)
          .layoutWeight(1);
        StatusBadge({
          label: this.copy().certHostValidityOk,
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Text(this.systemTrustedText())
        .fontSize(this.ts(13.5))
        .lineHeight(this.ts(19))
        .fontColor(this.palette().ink2)
        .width('100%');
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette().card)
    .border({ width: 0.5, color: this.palette().line })
    .accessibilityGroup(true);
  }

  @Builder
  private FingerprintCheckCard() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'shield', iconSize: 17, tint: this.palette().iconInk });
        Text(this.copy().certSelfSignedNote)
          .fontSize(this.ts(13))
          .lineHeight(this.ts(18.5))
          .fontColor(this.palette().ink2)
          .layoutWeight(1);
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .alignItems(VerticalAlign.Top);

      this.CardDivider();

      Column({ space: 6 }) {
        Text(this.copy().certFingerprintFromServer)
          .fontSize(this.ts(12.5))
          .fontColor(this.palette().ink3)
          .width('100%');
        FingerprintGroups({
          hex: this.serverFingerprint(),
          groupsPerRow: this.fingerprintGroupsPerRow(),
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 12, bottom: 12 });

      this.CardDivider();

      Column() {
        this.ItFingerprintBlock();
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 12, bottom: 12 });

      this.CardDivider();

      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(this.copy().certHostValidityLabel)
            .fontSize(this.ts(12.5))
            .fontColor(this.palette().ink3);
          Text(this.hostAndDatesText())
            .fontSize(this.ts(13.5))
            .lineHeight(this.ts(19))
            .fontColor(this.palette().ink);
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        StatusBadge({
          label: this.copy().certHostValidityOk,
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
        });
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .alignItems(VerticalAlign.Center);
    }
    .width('100%')
    .borderRadius(16)
    .backgroundColor(this.palette().card)
    .border({ width: 0.5, color: this.palette().line });
  }

  @Builder
  private CertificateCard() {
    Column({ space: 0 }) {
      Text(this.copy().certCardTitle)
        .fontSize(this.ts(13))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette().ink3)
        .width('100%')
        .padding({ left: 4, right: 4, bottom: 6 });

      if (this.isTrustedBySystem()) {
        this.SystemTrustedCard();
      } else {
        this.FingerprintCheckCard();
      }
    }
    .width('100%');
  }

  @Builder
  private InternetPolicyCard() {
    Column({ space: 6 }) {
      Row({ space: 6 }) {
        Text(this.copy().policyInternetTitle)
          .fontSize(this.ts(13))
          .fontColor(this.palette().ink3)
          .layoutWeight(1);
        Text(this.copy().policyInternetOff)
          .fontSize(this.ts(14))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette().ink);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Text(this.copy().policyInternetOffLine1)
        .fontSize(this.ts(13))
        .lineHeight(this.ts(18.5))
        .fontColor(this.palette().ink)
        .width('100%');

      Text(this.copy().policyInternetOffLine2)
        .fontSize(this.ts(12.5))
        .lineHeight(this.ts(18))
        .fontColor(this.palette().ink3)
        .width('100%');
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette().card)
    .border({ width: 0.5, color: this.palette().line })
    .accessibilityGroup(true);
  }

  @Builder
  private RecoveryPolicyCard() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        Text(this.copy().policyRecoveryTitle)
          .fontSize(this.ts(13))
          .fontColor(this.palette().ink3)
          .layoutWeight(1);
        Text(this.teamDecidesRecovery() ? this.copy().policyRecoveryTeamDecides : this.copy().policyRecoveryMembersOnly)
          .fontSize(this.ts(14))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette().ink);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Text(
        this.teamDecidesRecovery()
          ? this.copy().policyRecoveryTeamDecidesLine1
          : this.copy().policyRecoveryMembersOnlyLine1,
      )
        .fontSize(this.ts(13.5))
        .lineHeight(this.ts(19))
        .fontColor(this.palette().ink)
        .width('100%');

      Text(
        this.teamDecidesRecovery()
          ? this.copy().policyRecoveryTeamDecidesLine2
          : this.copy().policyRecoveryMembersOnlyLine2,
      )
        .fontSize(this.ts(12.5))
        .lineHeight(this.ts(18))
        .fontColor(this.palette().ink2)
        .width('100%');

      Divider().color(this.palette().lineSubtle).strokeWidth(0.5);

      Column({ space: 2 }) {
        Text(this.copy().policyPersonalNotIncludedTitle)
          .fontSize(this.ts(13))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().ink)
          .width('100%');
        Text(this.copy().policyPersonalNotIncludedBody)
          .fontSize(this.ts(12.5))
          .lineHeight(this.ts(18))
          .fontColor(this.palette().ink3)
          .width('100%');
      }
      .width('100%');
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette().card)
    .border({ width: 0.5, color: this.palette().line })
    .accessibilityGroup(true);
  }

  @Builder
  private PolicyCards() {
    this.InternetPolicyCard();
    if (this.probeResult !== null && this.probeResult.discovery !== null) {
      this.RecoveryPolicyCard();
    }
  }

  @Builder
  private DetailsCard() {
    Column({ space: 0 }) {
      Row({ space: 8 }) {
        Text(this.detailsExpanded ? this.copy().actionHideDetails : this.copy().actionShowDetails)
          .fontSize(this.ts(14))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().ink2)
          .layoutWeight(1);
        YuyuIcon({
          icon: this.detailsExpanded ? 'chevron-up' : 'chevron-down',
          iconSize: 15,
          tint: this.palette().ink3,
        });
      }
      .width('100%')
      .constraintSize({ minHeight: 44 })
      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .accessibilityGroup(true)
      .onClick((): void => {
        this.toggleDetails();
      });

      if (this.detailsExpanded) {
        Divider().color(this.palette().lineSubtle).strokeWidth(0.5);
        Column({ space: 8 }) {
          ForEach(this.details(), (item: DetailItem) => {
            DetailRow({
              label: item.label,
              value: item.value,
              mono: item.mono,
              palette: this.palette(),
              textSizeIndex: this.store.textSizeIndex,
            });
          }, (item: DetailItem): string => `${item.label}:${item.value}`);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 10, bottom: 12 });
      }
    }
    .width('100%')
    .borderRadius(16)
    .backgroundColor(this.palette().card)
    .border({ width: 0.5, color: this.palette().line });
  }

  // ---------- Step 3: Browser Sign-in ----------

  @Builder
  private SignInCard() {
    Column({ space: 12 }) {
      if (this.step3Model().iconKind === 'dots') {
        TurnDots({
          phase: 'fetch',
          color: this.palette().ink3,
          dotGridSize: 24,
          reduceMotion: this.store.reduceMotion,
        });
      } else {
        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({
            icon: this.step3Model().iconKind === 'neutral' ? 'info' : 'alert',
            iconSize: 24,
            tint: this.step3Model().iconKind === 'danger'
              ? this.palette().danger
              : (this.step3Model().iconKind === 'warning' ? this.palette().warning : this.palette().ink2),
          });
        }
        .width(48)
        .height(48)
        .borderRadius(24)
        .backgroundColor(
          this.step3Model().iconKind === 'danger'
            ? this.palette().dangerTint
            : (this.step3Model().iconKind === 'warning' ? this.palette().warningTint : this.palette().subtle),
        );
      }

      Text(this.step3Model().title)
        .fontSize(this.ts(18))
        .fontWeight(FontWeight.Bold)
        .fontColor(this.palette().ink)
        .textAlign(TextAlign.Center);

      Text(this.step3Model().body)
        .fontSize(this.ts(14.5))
        .lineHeight(this.ts(21))
        .fontColor(this.palette().ink2)
        .textAlign(TextAlign.Center);

      if (this.step3Model().reassuranceNote.length > 0) {
        Text(this.step3Model().reassuranceNote)
          .fontSize(this.ts(13))
          .lineHeight(this.ts(19))
          .fontColor(this.palette().ink3)
          .textAlign(TextAlign.Center);
      }

      // Delayed 60-second troubleshooting disclosure while waiting on browser sign-in
      if (this.step3Model().allowBrowserHelpToggle && this.showBrowserHelp) {
        Row({ space: 4 }) {
          Text(this.copy().signInBrowserErrorToggle)
            .fontSize(this.ts(13))
            .fontColor(this.palette().control);
          YuyuIcon({
            icon: this.browserErrorExpanded ? 'chevron-up' : 'chevron-down',
            iconSize: 12,
            tint: this.palette().control,
          });
        }
        .height(24)
        .responseRegion({ x: 0, y: -10, width: '100%', height: 44 })
        .accessibilityGroup(true)
        .onClick((): void => {
          this.toggleBrowserErrorHelp();
        });

        if (this.browserErrorExpanded) {
          Text(this.browserHelpText())
            .fontSize(this.ts(13))
            .lineHeight(this.ts(18.5))
            .fontColor(this.palette().ink2)
            .width('100%');
        }
      }
    }
    .width('100%')
    .padding(20)
    .borderRadius(16)
    .backgroundColor(this.palette().card)
    .border({ width: 0.5, color: this.palette().line })
    .alignItems(HorizontalAlign.Center);
  }

  @Builder
  private SignInButtons() {
    Column({ space: 10 }) {
      YuyuButton({
        text: this.step3Model().primaryLabel,
        buttonStyle: this.step3Model().primaryIsSecondaryStyle ? 'subtle' : 'primary',
        palette: this.palette(),
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => this.runStep3PrimaryAction(this.step3Model().primaryAction),
      });

      if (this.step3Model().secondaryAction !== 'none') {
        YuyuButton({
          text: this.step3Model().secondaryLabel,
          buttonStyle: 'subtle',
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => this.runStep3SecondaryAction(this.step3Model().secondaryAction),
        });
      }
    }
    .width('100%');
  }

  // ---------- Page ----------

  @Builder
  private VerifyContent() {
    if (this.isFullPageProblem()) {
      this.ProblemPage();
    } else if (this.isUnchangedReverify()) {
      this.UnchangedCard();
      this.DetailsCard();
    } else if (this.isCertChanged()) {
      ProblemCard({
        title: formatInstanceTemplate(this.copy().problemCertChangedTitle, 'server', this.currentServerName()),
        body: this.copy().problemCertChangedBody,
        nextStep: this.copy().problemCertChangedHint,
        palette: this.palette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      this.ChangedFingerprintsCard();
      this.DetailsCard();
      this.CopyDetailsButton();
    } else if (this.activeCertificate() !== null) {
      if (this.isWideLayout()) {
        Row({ space: 14 }) {
          Column({ space: 14 }) {
            this.ServerSummaryCard();
            this.CertificateCard();
            this.DetailsCard();
          }
          .layoutWeight(3);

          Column({ space: 14 }) {
            this.PolicyCards();
          }
          .layoutWeight(2);
        }
        .width('100%')
        .alignItems(VerticalAlign.Top);
      } else {
        this.ServerSummaryCard();
        this.CertificateCard();
        this.PolicyCards();
        this.DetailsCard();
      }
    }
  }

  build() {
    Column({ space: 0 }) {
      PageTitleBar({
        title: this.headerTitle(),
        subtitle: this.headerSubtitle(),
        backLabel: this.strings.back,
        palette: this.palette(),
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        showBackButton: true,
        topInset: this.applyTopInset ? this.topInset : 0,
        onBack: (): void => this.handleStepBack(),
      });

      Scroll() {
        Column({ space: 16 }) {
          if (this.step === 'address') {
            Column({ space: 16 }) {
              if (!this.hasFixedAddress()) {
                this.AddressCard();
              }
              if (this.probing) {
                this.ConnectingCard();
              }
            }
            .width('100%')
            .transition(this.fadeIn());
          } else if (this.step === 'signInNotice') {
            Column({ space: 16 }) {
              this.SignInCard();
              this.SignInButtons();
            }
            .width('100%')
            .transition(this.fadeIn());
          } else {
            Column({ space: 16 }) {
              this.VerifyContent();
            }
            .width('100%')
            .transition(this.fadeIn());
          }

          if (this.hasDock() && this.shouldStackDock()) {
            this.DockNotes();
          }
        }
        .width('100%')
        .constraintSize({ maxWidth: this.isWideLayout() ? 860 : 560 })
        .padding({ left: 16, right: 16, top: 14, bottom: 28 });
      }
      .layoutWeight(1)
      .width('100%')
      .align(Alignment.Top)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);

      if (this.hasDock()) {
        Column() {
          Column({ space: 10 }) {
            if (this.confirmError.length > 0) {
              Text(this.confirmError)
                .fontSize(this.ts(13))
                .lineHeight(this.ts(18.5))
                .fontColor(this.palette().danger)
                .textAlign(TextAlign.Center)
                .width('100%');
            } else if (!this.shouldStackDock() && this.dockNotes().length > 0) {
              this.DockNotes();
            }

            DockButtons({
              primaryLabel: this.dockPrimaryLabel(),
              secondaryLabel: this.dockSecondaryLabel(),
              primaryEnabled: this.isDockPrimaryEnabled(),
              stacked: this.shouldStackDock(),
              palette: this.palette(),
              textSizeIndex: this.store.textSizeIndex,
              onPrimary: (): void => this.runDockPrimary(),
              onSecondary: (): void => this.onBack(),
            });
          }
          .width('100%')
          .constraintSize({ maxWidth: this.isWideLayout() ? 860 : 560 });
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 12, bottom: 16 + this.bottomInset })
        .backgroundColor(this.palette().card)
        .border({ width: { top: 0.5 }, color: this.palette().line });
      }
    }
    .width('100%')
    .height('100%')
    .alignItems(HorizontalAlign.Center)
    .backgroundColor(this.palette().desk);
  }
}
