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
  formatCertificateDate,
  formatFingerprintGroupsText,
  formatFingerprintLines,
  initialAccountState,
  OFFICIAL_INSTANCE_ID,
  parseCompanyServerInput,
  ParsedCertificate,
  SavedInstanceRecord,
  TrustedCertificateRecord,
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

type VerifyFlowStep = 'address' | 'verify' | 'signInNotice';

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
  onBack: () => void = () => {};
  onOpenUpdates: () => void = () => {};
  onTrusted: (record: SavedInstanceRecord, shouldSignIn: boolean) => void = () => {};

  @State private step: VerifyFlowStep = 'address';
  @State private addressInput: string = '';
  @State private itFingerprintInput: string = '';
  @State private itFingerprintSource: 'typed' | 'pasted' | 'scanned' = 'typed';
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
  private slowTimer: number = -1;
  private browserHelpTimer: number = -1;
  private signInTimeoutTimer: number = -1;
  private fingerprintValidateTimer: number = -1;
  private lastAnnouncedFingerprintStatus: string = '';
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
    if ((this.autoProbe || alert !== null) && this.addressInput.length > 0) {
      void this.runProbe();
    }
  }

  aboutToDisappear(): void {
    if (activeCertVerifyBackHandler === this.backHandler) {
      activeCertVerifyBackHandler = null;
    }
    this.clearSlowTimer();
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

  private announceFingerprintMatchIfChanged(): void {
    const evalRes = this.liveEvaluation();
    if (evalRes === null) {
      return;
    }
    const label = this.itMatchPillLabel(evalRes);
    const key = `${evalRes.userFingerprintStatus}:${label}`;
    if (label.length === 0 || key === this.lastAnnouncedFingerprintStatus) {
      return;
    }
    this.lastAnnouncedFingerprintStatus = key;
    try {
      const eventInfo: accessibility.EventInfo = new accessibility.EventInfo(
        'announceForAccessibilityNotInterrupt',
        YUYU_BUNDLE_NAME,
        'common',
      );
      eventInfo.textAnnouncedForAccessibility = label;
      void accessibility.sendAccessibilityEvent(eventInfo).catch((): void => {});
    } catch {
      // Accessibility service may be unavailable outside a device runtime.
    }
  }

  private onAccountChanged(): void {
    if (this.step !== 'signInNotice') {
      return;
    }
    if (this.account.status === 'signedIn' && this.trustedRecord !== null) {
      this.clearSignInTimers();
      this.onTrusted(this.trustedRecord, false);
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

  private currentServerName(): string {
    if (this.probeResult?.discovery !== null && this.probeResult?.discovery !== undefined &&
      this.probeResult.discovery.name.length > 0) {
      return this.probeResult.discovery.name;
    }
    if (this.probeResult?.existing !== null && this.probeResult?.existing !== undefined) {
      return this.probeResult.existing.name;
    }
    if (this.matchingCertAlert() !== null) {
      return this.matchingCertAlert()!.instanceName;
    }
    return this.currentServerHost();
  }

  private liveEvaluation(): CertificateEvaluationResult | null {
    const cert = this.activeCertificate();
    if (cert === null) {
      return null;
    }
    const origin = this.probeResult !== null && this.probeResult.origin.length > 0
      ? this.probeResult.origin
      : (this.matchingCertAlert()?.origin ?? this.addressInput.trim());
    const trustedBySystem = this.probeResult !== null ? this.probeResult.trustedBySystem : false;
    return evaluateCertificateTrust({
      certificate: cert,
      hostname: certificateHostOfOrigin(origin),
      nowMs: Date.now(),
      trustedBySystem,
      previous: this.previousTrustedCert(),
      userEnteredFingerprint: this.itFingerprintInput,
    });
  }

  private isCertChanged(): boolean {
    const evalRes = this.liveEvaluation();
    if (evalRes !== null && evalRes.changeStatus === 'changed') {
      return true;
    }
    const alert = this.matchingCertAlert();
    return alert !== null && alert.reason === 'certificate_changed';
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
    return c.addServerPageTitle;
  }

  private headerSubtitle(): string {
    const c = this.copy();
    if (this.step === 'signInNotice') {
      return this.currentServerName();
    }
    if (this.isReverify && !this.isCertChanged()) {
      return this.currentServerName();
    }
    if (this.step === 'address') {
      return c.statusNotConnected;
    }
    if (this.isCertChanged()) {
      return c.statusCertChanged;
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

  private isFullPageProblem(): boolean {
    const evalRes = this.liveEvaluation();
    if (evalRes !== null && evalRes.hardBlocked) {
      return true;
    }
    if (this.probeResult !== null) {
      const err = this.probeResult.error;
      if (err === 'instance_id_changed' || err === 'server_error' || err === 'invalid_certificate') {
        return true;
      }
      if (this.isReverify && (err === 'network' || err === 'timeout' || err === 'origin_mismatch')) {
        return true;
      }
    }
    if (this.probeResult?.policy !== null && this.probeResult?.policy !== undefined && this.probeResult.policy.policyBlocked) {
      return true;
    }
    return false;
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
    if (this.step === 'verify' && !this.isReverify) {
      this.confirmError = '';
      this.step = 'address';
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

  private async pasteIntoAddress(): Promise<void> {
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = await board.getData();
      const text = (data.getPrimaryText() ?? '').trim();
      if (text.length === 0) {
        this.inlineAddressError = this.copy().errorClipboardEmpty;
        return;
      }
      this.applyPastedOrScannedAddress(text);
    } catch {
      this.inlineAddressError = this.copy().errorClipboardEmpty;
    }
  }

  private applyPastedOrScannedFingerprint(raw: string, source: 'pasted' | 'scanned'): void {
    this.clearFingerprintValidateTimer();
    const extracted = extractFingerprintFromUserInput(raw);
    if (extracted !== null) {
      this.itFingerprintInput = formatFingerprintGroupsText(extracted);
      this.itFingerprintSource = source;
    } else {
      this.itFingerprintInput = raw.trim();
      this.itFingerprintSource = 'typed';
    }
    this.fingerprintValidationSettled = true;
    this.confirmError = '';
    this.announceFingerprintMatchIfChanged();
  }

  private async rePasteFingerprint(): Promise<void> {
    const previous = this.itFingerprintInput;
    this.itFingerprintInput = '';
    this.itFingerprintSource = 'typed';
    this.fingerprintValidationSettled = false;
    this.lastAnnouncedFingerprintStatus = '';
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = await board.getData();
      const text = (data.getPrimaryText() ?? '').trim();
      if (text.length === 0) {
        return;
      }
      const extracted = extractFingerprintFromUserInput(text);
      const formatted = extracted !== null ? formatFingerprintGroupsText(extracted) : text;
      if (formatted === previous) {
        return;
      }
      this.applyPastedOrScannedFingerprint(text, 'pasted');
    } catch {
      // Leave the field open for manual typing or QR scanning.
    }
  }

  private async pasteIntoFingerprint(): Promise<void> {
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = await board.getData();
      const text = (data.getPrimaryText() ?? '').trim();
      if (text.length === 0) {
        showAppToast(this.copy().errorClipboardEmpty);
        return;
      }
      this.applyPastedOrScannedFingerprint(text, 'pasted');
    } catch {
      showAppToast(this.copy().errorClipboardEmpty);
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
      this.applyPastedOrScannedFingerprint(outcome.rawValue, 'scanned');
    } else if (outcome.status === 'permission_denied') {
      showAppToast(this.copy().errorCameraPermission);
    }
  }

  private shouldEnterVerifyStep(outcome: CompanyServerProbeOutcome): boolean {
    if (outcome.ok) {
      return true;
    }
    const err = outcome.error;
    if (err === 'hostname_mismatch' || err === 'expired' || err === 'not_yet_valid' ||
      err === 'invalid_certificate' || err === 'instance_id_changed' || err === 'server_error') {
      return true;
    }
    if (this.isReverify && (err === 'network' || err === 'timeout' || err === 'origin_mismatch')) {
      return true;
    }
    return false;
  }

  private async runProbe(): Promise<void> {
    if (this.probing) {
      return;
    }
    this.inlineAddressError = '';
    this.confirmError = '';
    this.alreadyAddedRecord = null;
    this.cameraDeniedNote = false;
    const trimmed = this.addressInput.trim();
    if (trimmed.length === 0) {
      this.inlineAddressError = this.copy().errorNotUrl;
      return;
    }
    const isStayingOnVerify = this.step === 'verify';
    this.probing = true;
    this.slowConnecting = false;
    // Keep the current verification / problem screen visible while "Try again" runs so the page never blanks.
    if (!isStayingOnVerify) {
      this.probeResult = null;
    }
    this.clearSlowTimer();
    this.slowTimer = setTimeout((): void => {
      if (this.probing) {
        this.slowConnecting = true;
      }
    }, 10000);
    try {
      const outcome = await instanceStore.probeCompanyServer(trimmed, Date.now());
      this.probeResult = outcome;
      // Already-added healthy server on Step 1 -> stay on Step 1 and offer "Open {server}" directly.
      if (outcome.ok && outcome.existing !== null && !this.isReverify &&
        outcome.trust !== null && outcome.trust.changeStatus === 'unchanged' &&
        !outcome.trust.hardBlocked && outcome.policy?.policyBlocked !== true) {
        this.alreadyAddedRecord = outcome.existing;
        this.inlineAddressError = formatInstanceTemplate(this.copy().errorAlreadyAdded, 'server', outcome.existing.name);
        this.step = 'address';
        return;
      }
      if (this.shouldEnterVerifyStep(outcome)) {
        this.step = 'verify';
      } else {
        this.step = 'address';
        this.inlineAddressError = this.formatAddressError(outcome.error, outcome.origin);
      }
    } finally {
      this.clearSlowTimer();
      this.probing = false;
      this.slowConnecting = false;
    }
  }

  private formatAddressError(code: string, origin: string): string {
    const c = this.copy();
    const host = displayHostOfOrigin(origin.length > 0 ? origin : this.addressInput.trim());
    const shownHost = host.length > 0 ? host : this.addressInput.trim();
    switch (code) {
      case 'invalid_config':
        return c.errorBadConfigText;
      case 'has_path_or_query':
        return c.errorHasPath;
      case 'not_https':
        return c.errorHttpNotAllowed;
      case 'official_domain':
        return c.errorOfficialAddress;
      case 'managed_locked':
        return c.errorManagedLock;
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
    lines.push(`Server: ${this.currentServerName()} (${this.currentServerHost()})`);
    const cert = this.activeCertificate();
    if (cert !== null) {
      lines.push(`Fingerprint: ${formatFingerprintLines(cert.fingerprintSha256).join(' ')}`);
      lines.push(`Issuer: ${cert.issuer}`);
      lines.push(`Valid: ${formatCertificateDate(cert.notBeforeMs, this.strings.language === 'zh-CN')} - ${formatCertificateDate(cert.notAfterMs, this.strings.language === 'zh-CN')}`);
    }
    if (this.probeResult?.discovery !== null && this.probeResult?.discovery !== undefined) {
      lines.push(`Server ID: ${this.probeResult.discovery.instanceId}`);
      lines.push(`Minimum version: ${this.probeResult.discovery.minimumClientVersion}`);
    }
    if (this.probeResult?.policy !== null && this.probeResult?.policy !== undefined &&
      this.probeResult.policy.policyBlockReasons.length > 0) {
      lines.push(`Reasons: ${this.probeResult.policy.policyBlockReasons.join(', ')}`);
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
      this.onTrusted(target, false);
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
      this.getUIContext().showAlertDialog({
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
            void instanceStore.removeCompanyServer(target.id).then((removed: boolean): void => {
              if (removed) {
                this.onBack();
              }
            });
          },
        },
      });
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
        this.confirmError = result.error === 'managed_locked' || result.error === 'managed_policy_corrupted'
          ? this.copy().errorManagedLock
          : this.copy().errorNotCompanyServer;
        return;
      }
      this.trustedRecord = result.record;
      if (this.isReverify || wasCertChanged) {
        this.onTrusted(result.record, false);
      } else {
        this.step = 'signInNotice';
        void this.launchCompanySignIn();
      }
    } finally {
      this.confirming = false;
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

  private oidcIssuerOf(outcome: CompanyServerProbeOutcome): string {
    if (outcome.discovery === null) {
      return '';
    }
    const oidc = findOidcProvider(outcome.discovery);
    return oidc !== null ? oidc.issuer : '';
  }

  private itMatchPillLabel(evalRes: CertificateEvaluationResult): string {
    const c = this.copy();
    switch (evalRes.userFingerprintStatus) {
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

  private itMatchPillFg(evalRes: CertificateEvaluationResult): string {
    const p = this.palette();
    switch (evalRes.userFingerprintStatus) {
      case 'matched':
        return p.success;
      case 'mismatched':
        return p.danger;
      default:
        return p.warning;
    }
  }

  private itMatchPillBg(evalRes: CertificateEvaluationResult): string {
    const p = this.palette();
    switch (evalRes.userFingerprintStatus) {
      case 'matched':
        return p.successTint;
      case 'mismatched':
        return p.dangerTint;
      default:
        return p.warningTint;
    }
  }

  private step3Model(): Step3SignInViewModel {
    return resolveStep3SignInView({
      accountStatus: this.account.status,
      accountError: this.account.error,
      signInTimedOut: this.signInTimedOut,
      signInAttempted: this.signInAttempted,
      managedLocked: this.instanceState.managedLocked,
      serverName: this.currentServerName(),
      loginHost: this.signInHostDisplay(),
      minimumVersion: this.trustedRecord?.minimumClientVersion ?? '0.0.0',
      currentVersion: getAppVersionName(),
      hasBrowserUrl: (this.account.lastSignInUrl ?? '').length > 0,
      fallbackErrorMessage: accountMessage(this.account, this.strings.language === 'zh-CN'),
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
      this.clearSignInTimers();
      if (!this.instanceState.managedLocked) {
        instanceStore.switchInstance(OFFICIAL_INSTANCE_ID);
      }
      this.onBack();
    } else if (action === 'done') {
      this.clearSignInTimers();
      if (this.trustedRecord !== null) {
        this.onTrusted(this.trustedRecord, false);
      } else {
        this.onBack();
      }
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
      if (this.trustedRecord !== null) {
        this.onTrusted(this.trustedRecord, false);
      } else {
        this.onBack();
      }
    } else if (action === 'backToMyComputer') {
      this.clearSignInTimers();
      if (!this.instanceState.managedLocked) {
        instanceStore.switchInstance(OFFICIAL_INSTANCE_ID);
      }
      this.onBack();
    }
  }

  @Builder
  private Pill(label: string, fg: string, bg: string) {
    Text(label)
      .fontSize(this.ts(12))
      .fontWeight(FontWeight.Medium)
      .fontColor(fg)
      .padding({ left: 9, right: 9, top: 3, bottom: 3 })
      .borderRadius(999)
      .backgroundColor(bg)
      .maxLines(1)
      .accessibilityText(label);
  }

  @Builder
  private FingerprintBlock(hex: string, compareAgainstHex: string, muted: boolean) {
    Column({ space: 4 }) {
      ForEach(
        fingerprintGroupRows(hex, this.fingerprintGroupsPerRow()),
        (row: string[], rowIdx: number) => {
          Row({ space: 8 }) {
            ForEach(row, (group: string, colIdx: number) => {
              Text(group)
                .fontSize(this.ts(13.5))
                .fontFamily(MONO_FONT_FAMILY)
                .fontWeight(
                  compareAgainstHex.length > 0 &&
                    fingerprintHexGroups(compareAgainstHex)[rowIdx * this.fingerprintGroupsPerRow() + colIdx] !== group
                    ? FontWeight.Bold
                    : FontWeight.Medium,
                )
                .fontColor(
                  compareAgainstHex.length > 0 &&
                    fingerprintHexGroups(compareAgainstHex)[rowIdx * this.fingerprintGroupsPerRow() + colIdx] !== group
                    ? this.palette().danger
                    : (muted ? this.palette().ink2 : this.palette().ink),
                );
            }, (group: string, colIdx: number): string => `${rowIdx}-${colIdx}-${group}`);
          }
          .width('100%')
          .justifyContent(FlexAlign.Start);
        },
        (row: string[], rowIdx: number): string => `row-${rowIdx}-${row.join('')}`,
      );
    }
    .width('100%')
    .padding(10)
    .borderRadius(10)
    .backgroundColor(this.palette().codeBlock)
    .border({ width: 0.5, color: this.palette().line })
    .accessibilityGroup(true)
    .accessibilityText(fingerprintHexGroups(hex).join(', '));
  }

  // ---------- Step 1: Enter Address ----------

  @Builder
  private Step1AddressView() {
    Column({ space: 16 }) {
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
            this.addressInput = val;
            this.inlineAddressError = '';
            this.alreadyAddedRecord = null;
            this.cameraDeniedNote = false;
          })
          .onSubmit((): void => {
            if (!this.probing && this.addressInput.trim().length > 0) {
              void this.runProbe();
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
            Button({ type: ButtonType.Normal }) {
              Text(this.copy().actionPaste)
                .fontSize(this.ts(13))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette().primaryInk);
            }
            .height(32)
            .padding({ left: 12, right: 12 })
            .borderRadius(8)
            .backgroundColor(this.palette().primaryBg)
            .onClick((): void => {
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

          Button({ type: ButtonType.Normal }) {
            Row({ space: 4 }) {
              YuyuIcon({ icon: 'copy', iconSize: 13.5, tint: this.palette().ink2 });
              Text(this.copy().actionPaste)
                .fontSize(this.ts(13))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette().ink);
            }
          }
          .height(34)
          .padding({ left: 11, right: 11 })
          .borderRadius(9)
          .backgroundColor(this.palette().subtle)
          .enabled(!this.probing)
          .onClick((): void => {
            void this.pasteIntoAddress();
          });

          if (canScanQr()) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 4 }) {
                YuyuIcon({ icon: 'scan', iconSize: 13.5, tint: this.palette().ink2 });
                Text(this.copy().actionScanQr)
                  .fontSize(this.ts(13))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette().ink);
              }
            }
            .height(34)
            .padding({ left: 11, right: 11 })
            .borderRadius(9)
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

      // Layout-matched loading skeleton while connecting
      if (this.probing) {
        Column({ space: 10 }) {
          Row({ space: 10 }) {
            TurnDots({
              phase: 'fetch',
              color: this.palette().control,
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
    }
    .width('100%');
  }

  // ---------- Step 2: Unchanged Re-check View ----------

  @Builder
  private UnchangedReverifyView(cert: ParsedCertificate, outcome: CompanyServerProbeOutcome) {
    Column({ space: 14 }) {
      Column({ space: 10 }) {
        Row({ space: 10 }) {
          YuyuIcon({ icon: 'shield-check', iconSize: 22, tint: this.palette().success });
          Text(this.copy().certUnchangedTitle)
            .fontSize(this.ts(17))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette().ink)
            .layoutWeight(1);
          this.Pill(this.copy().certMatchOk, this.palette().success, this.palette().successTint);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Text(
          formatInstanceTemplate(
            formatInstanceTemplate(
              this.copy().certUnchangedBody,
              'checked',
              formatCertificateDate(
                this.previousTrustedCert()?.trustedAtMs ?? Date.now(),
                this.strings.language === 'zh-CN',
              ),
            ),
            'expiry',
            formatCertificateDate(cert.notAfterMs, this.strings.language === 'zh-CN'),
          ),
        )
          .fontSize(this.ts(14))
          .lineHeight(this.ts(20))
          .fontColor(this.palette().ink2)
          .width('100%');

        Divider().color(this.palette().lineSubtle).strokeWidth(0.5);

        Text(this.copy().certFingerprintFromServer)
          .fontSize(this.ts(12.5))
          .fontColor(this.palette().ink3)
          .width('100%');
        this.FingerprintBlock(cert.fingerprintSha256, '', false);
      }
      .width('100%')
      .padding(16)
      .borderRadius(16)
      .backgroundColor(this.palette().card)
      .border({ width: 0.5, color: this.palette().line });

      this.DetailsDisclosure(cert, outcome);
    }
    .width('100%');
  }

  // ---------- Step 2: Full-Page Problem Screens ----------

  @Builder
  private FullPageProblemView() {
    Column({ space: 16 }) {
      if (this.probeResult !== null && this.probeResult.error === 'instance_id_changed') {
        this.ProblemCard(
          'alert',
          this.palette().danger,
          this.palette().dangerTint,
          this.palette().dangerBorder,
          formatInstanceTemplate(this.copy().problemDifferentServerTitle, 'host', this.currentServerHost()),
          this.copy().problemDifferentServerBody,
          '',
        );
      } else if (this.probeResult !== null && this.probeResult.error === 'server_error') {
        this.ProblemCard(
          'alert',
          this.palette().danger,
          this.palette().dangerTint,
          this.palette().dangerBorder,
          formatInstanceTemplate(this.copy().problemServerErrorTitle, 'server', this.currentServerName()),
          this.copy().problemServerErrorBody,
          '',
        );
      } else if (this.isReverify && this.probeResult !== null &&
        (this.probeResult.error === 'network' || this.probeResult.error === 'timeout')) {
        this.ProblemCard(
          'alert',
          this.palette().danger,
          this.palette().dangerTint,
          this.palette().dangerBorder,
          formatInstanceTemplate(this.copy().problemOfflineServerTitle, 'server', this.currentServerName()),
          formatOfflineServerBody(
            this.probeResult.existing?.lastCheckedAtMs ?? 0,
            Date.now(),
            this.strings.language,
          ),
          this.copy().problemOfflineKeepsTrying,
        );
      } else if (this.isReverify && this.probeResult !== null && this.probeResult.error === 'origin_mismatch') {
        this.ProblemCard(
          'alert',
          this.palette().danger,
          this.palette().dangerTint,
          this.palette().dangerBorder,
          formatInstanceTemplate(this.copy().problemDifferentServerTitle, 'host', this.currentServerHost()),
          this.copy().errorAddressMismatch,
          '',
        );
      } else if (this.liveEvaluation() !== null && this.liveEvaluation()!.hardBlockReason === 'managed_certificate_mismatch') {
        this.ProblemCard(
          'x-circle',
          this.palette().danger,
          this.palette().dangerTint,
          this.palette().dangerBorder,
          formatInstanceTemplate(this.copy().problemCertChangedTitle, 'server', this.currentServerName()),
          this.copy().problemCertChangedBody,
          '',
        );
      } else if (this.liveEvaluation() !== null && !this.liveEvaluation()!.hostnameValid && this.activeCertificate() !== null) {
        this.ProblemCard(
          'x-circle',
          this.palette().danger,
          this.palette().dangerTint,
          this.palette().dangerBorder,
          this.copy().problemHostMismatchTitle,
          formatInstanceTemplate(
            formatInstanceTemplate(this.copy().problemHostMismatchBody, 'certHost', this.certHostDisplay(this.activeCertificate()!)),
            'host',
            this.currentServerHost(),
          ),
          '',
        );
      } else if (this.liveEvaluation() !== null && this.liveEvaluation()!.validityStatus === 'expired' && this.activeCertificate() !== null) {
        this.ProblemCard(
          'x-circle',
          this.palette().danger,
          this.palette().dangerTint,
          this.palette().dangerBorder,
          formatInstanceTemplate(this.copy().problemCertExpiredTitle, 'server', this.currentServerName()),
          formatInstanceTemplate(
            this.copy().problemCertExpiredBody,
            'date',
            formatCertificateDate(this.activeCertificate()!.notAfterMs, this.strings.language === 'zh-CN'),
          ),
          '',
        );
      } else if (this.liveEvaluation() !== null && this.liveEvaluation()!.validityStatus === 'not_yet_valid') {
        this.ProblemCard(
          'x-circle',
          this.palette().danger,
          this.palette().dangerTint,
          this.palette().dangerBorder,
          formatInstanceTemplate(this.copy().problemCertNotValidYetTitle, 'server', this.currentServerName()),
          this.copy().problemCertNotValidYetBody,
          '',
        );
      } else if (this.probeResult?.policy?.clientUpgradeRequired === true) {
        this.ProblemCard(
          'alert',
          this.palette().warning,
          this.palette().warningTint,
          this.palette().warning,
          this.copy().problemUpgradeTitle,
          formatInstanceTemplate(
            formatInstanceTemplate(
              formatInstanceTemplate(this.copy().problemUpgradeBody, 'server', this.currentServerName()),
              'minimum',
              this.probeResult.policy.minimumClientVersion,
            ),
            'current',
            getAppVersionName(),
          ),
          this.instanceState.managedLocked ? this.copy().problemUpgradeCompanyManaged : '',
        );
      } else if (this.probeResult?.policy?.policyBlockReasons.includes('policy_unsupported_capability') === true) {
        this.ProblemCard(
          'alert',
          this.palette().warning,
          this.palette().warningTint,
          this.palette().warning,
          this.copy().problemMissingFeatureTitle,
          this.copy().problemMissingFeatureBody,
          '',
        );
      } else {
        this.ProblemCard(
          'alert',
          this.palette().warning,
          this.palette().warningTint,
          this.palette().warning,
          formatInstanceTemplate(this.copy().problemSettingsPausedTitle, 'server', this.currentServerName()),
          this.copy().problemSettingsPausedBody,
          '',
        );
      }

      // Context-specific primary action first, then collapsed Details below
      if (this.probeResult !== null && this.probeResult.error === 'instance_id_changed') {
        Column({ space: 10 }) {
          if (!this.instanceState.managedLocked && this.probeResult.existing !== null) {
            YuyuButton({
              text: this.copy().serverRemoveAction,
              buttonStyle: 'danger',
              palette: this.palette(),
              textSizeIndex: this.store.textSizeIndex,
              onTap: (): void => {
                this.confirmRemoveDifferentServer();
              },
            });
          }
          YuyuButton({
            text: this.copy().actionNotNow,
            buttonStyle: 'subtle',
            palette: this.palette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.onBack(),
          });
        }
        .width('100%');
      } else if (this.liveEvaluation() !== null && !this.liveEvaluation()!.hostnameValid && !this.isReverify) {
        Column({ space: 10 }) {
          YuyuButton({
            text: this.copy().addressChangeAction,
            buttonStyle: 'primary',
            palette: this.palette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => {
              this.step = 'address';
            },
          });
          YuyuButton({
            text: this.probing ? this.copy().actionConnecting : this.copy().actionTryAgain,
            buttonStyle: 'subtle',
            enabledState: !this.probing,
            palette: this.palette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => {
              void this.runProbe();
            },
          });
        }
        .width('100%');
      } else if (this.probeResult?.policy?.clientUpgradeRequired === true ||
        this.probeResult?.policy?.policyBlockReasons.includes('policy_unsupported_capability') === true) {
        Column({ space: 10 }) {
          YuyuButton({
            text: this.instanceState.managedLocked
              ? (this.instanceState.policy.allowOfficialAccount
                ? this.copy().actionBackToMyComputer
                : (this.probing ? this.copy().actionConnecting : this.copy().actionCheckAgain))
              : this.copy().actionCheckUpdates,
            buttonStyle: 'primary',
            enabledState: !this.probing,
            palette: this.palette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => {
              if (this.instanceState.managedLocked) {
                if (this.instanceState.policy.allowOfficialAccount) {
                  instanceStore.switchInstance(OFFICIAL_INSTANCE_ID);
                  this.onBack();
                } else {
                  void this.runProbe();
                }
              } else {
                this.onOpenUpdates();
              }
            },
          });
        }
        .width('100%');
      } else {
        Column({ space: 10 }) {
          YuyuButton({
            text: this.probing
              ? this.copy().actionConnecting
              : (this.probeResult?.policy?.policyBlocked === true
                ? this.copy().actionCheckAgain
                : this.copy().actionTryAgain),
            buttonStyle: 'primary',
            enabledState: !this.probing,
            palette: this.palette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => {
              void this.runProbe();
            },
          });
          if (!this.isReverify) {
            YuyuButton({
              text: this.copy().addressChangeAction,
              buttonStyle: 'subtle',
              palette: this.palette(),
              textSizeIndex: this.store.textSizeIndex,
              onTap: (): void => {
                this.step = 'address';
              },
            });
          } else if (!this.instanceState.managedLocked) {
            YuyuButton({
              text: this.copy().actionBackToMyComputer,
              buttonStyle: 'subtle',
              palette: this.palette(),
              textSizeIndex: this.store.textSizeIndex,
              onTap: (): void => {
                instanceStore.switchInstance(OFFICIAL_INSTANCE_ID);
                this.onBack();
              },
            });
          }
        }
        .width('100%');
      }

      if (this.activeCertificate() !== null && this.probeResult !== null) {
        this.DetailsDisclosure(this.activeCertificate()!, this.probeResult);
      }

      YuyuButton({
        text: this.copy().actionCopyDetails,
        icon: 'copy',
        buttonStyle: 'ghost',
        compact: true,
        palette: this.palette(),
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => {
          this.copyVerificationDetails();
        },
      });
    }
    .width('100%');
  }

  @Builder
  private ProblemCard(
    icon: string,
    tint: string,
    bg: string,
    border: string,
    title: string,
    body: string,
    footnote: string,
  ) {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        YuyuIcon({ icon, iconSize: 20, tint });
        Text(title)
          .fontSize(this.ts(17))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette().ink)
          .layoutWeight(1);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Text(body)
        .fontSize(this.ts(14))
        .lineHeight(this.ts(20.5))
        .fontColor(this.palette().ink)
        .width('100%');

      if (footnote.length > 0) {
        Text(footnote)
          .fontSize(this.ts(13))
          .lineHeight(this.ts(18.5))
          .fontColor(this.palette().ink2)
          .width('100%');
      }
    }
    .width('100%')
    .padding(16)
    .borderRadius(16)
    .backgroundColor(bg)
    .border({ width: 1.5, color: border })
    .accessibilityGroup(true);
  }

  // ---------- Step 2: Certificate Changed View (aligned diff, zero bypass checkbox) ----------

  @Builder
  private CertificateChangedView(
    previous: TrustedCertificateRecord,
    current: ParsedCertificate,
    evalRes: CertificateEvaluationResult,
  ) {
    Column({ space: 14 }) {
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 20, tint: this.palette().danger });
          Text(formatInstanceTemplate(this.copy().problemCertChangedTitle, 'server', this.currentServerName()))
            .fontSize(this.ts(17))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette().danger)
            .layoutWeight(1);
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        Text(this.copy().problemCertChangedBody)
          .fontSize(this.ts(14))
          .lineHeight(this.ts(20))
          .fontColor(this.palette().ink)
          .width('100%');

        Text(this.copy().problemCertChangedHint)
          .fontSize(this.ts(13.5))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().ink)
          .width('100%');
      }
      .width('100%')
      .padding(14)
      .borderRadius(16)
      .backgroundColor(this.palette().dangerTint)
      .border({ width: 1.5, color: this.palette().dangerBorder })
      .accessibilityGroup(true);

      // Three aligned fingerprint sections: previous, current (diff-highlighted), new IT input
      Column({ space: 12 }) {
        Column({ space: 5 }) {
          Text(this.copy().problemCertPrevLabel)
            .fontSize(this.ts(12.5))
            .fontColor(this.palette().ink3)
            .width('100%');
          this.FingerprintBlock(previous.fingerprintSha256, '', true);
        }
        .width('100%');

        Column({ space: 5 }) {
          Text(this.copy().problemCertNowLabel)
            .fontSize(this.ts(12.5))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette().danger)
            .width('100%');
          this.FingerprintBlock(current.fingerprintSha256, previous.fingerprintSha256, false);
        }
        .width('100%');

        Divider().color(this.palette().lineSubtle).strokeWidth(0.5);

        this.ItFingerprintInputBlock(evalRes, this.copy().problemCertNewItLabel);
      }
      .width('100%')
      .padding(14)
      .borderRadius(16)
      .backgroundColor(this.palette().card)
      .border({ width: 0.5, color: this.palette().line });

      if (this.probeResult !== null) {
        this.DetailsDisclosure(current, this.probeResult);
      }

      YuyuButton({
        text: this.copy().actionCopyDetails,
        icon: 'copy',
        buttonStyle: 'ghost',
        compact: true,
        palette: this.palette(),
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => {
          this.copyVerificationDetails();
        },
      });
    }
    .width('100%');
  }

  // ---------- Step 2: Normal Verification Cards ----------

  @Builder
  private ServerSummaryCard(outcome: CompanyServerProbeOutcome) {
    Column({ space: 0 }) {
      Text(this.copy().serverCardTitle)
        .fontSize(this.ts(13))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette().ink3)
        .width('100%')
        .padding({ left: 4, right: 4, bottom: 6 });

      Column({ space: 0 }) {
        // Address + Change link
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(this.copy().addressFieldLabel)
              .fontSize(this.ts(12.5))
              .fontColor(this.palette().ink3);
            Text(outcome.origin)
              .fontSize(this.ts(14.5))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette().ink);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          if (!this.isReverify) {
            Text(this.copy().addressChangeAction)
              .fontSize(this.ts(13.5))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette().control)
              .padding({ left: 8, right: 4, top: 6, bottom: 6 })
              .onClick((): void => {
                this.confirmError = '';
                this.step = 'address';
              });
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .alignItems(VerticalAlign.Center);

        if (outcome.discovery !== null) {
          Divider().color(this.palette().lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          // Company (server name only; ID lives inside Details)
          Row({ space: 10 }) {
            Text(this.copy().serverCompanyLabel)
              .fontSize(this.ts(13.5))
              .fontColor(this.palette().ink3);
            Blank();
            Text(outcome.discovery.name)
              .fontSize(this.ts(15))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette().ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          .alignItems(VerticalAlign.Center);

          Divider().color(this.palette().lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          // Sign-in method (uses findOidcProvider, never assumes index 0)
          Column({ space: 3 }) {
            Row({ space: 8 }) {
              Text(this.copy().serverSignInValue)
                .fontSize(this.ts(14.5))
                .fontColor(this.palette().ink)
                .layoutWeight(1);
              if (this.oidcIssuerOf(outcome).length > 0) {
                Text(displayHostOfOrigin(this.oidcIssuerOf(outcome)))
                  .fontSize(this.ts(12.5))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette().ink3)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis });
              }
            }
            .width('100%');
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
  private ItFingerprintInputBlock(evalRes: CertificateEvaluationResult, label: string) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(label)
          .fontSize(this.ts(13.5))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette().ink)
          .layoutWeight(1);
        if (this.itMatchPillLabel(evalRes).length > 0) {
          this.Pill(
            this.itMatchPillLabel(evalRes),
            this.itMatchPillFg(evalRes),
            this.itMatchPillBg(evalRes),
          );
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      if (this.itFingerprintSource !== 'typed' &&
        (evalRes.userFingerprintStatus === 'matched' || evalRes.userFingerprintStatus === 'mismatched')) {
        this.FingerprintBlock(
          this.itFingerprintInput,
          evalRes.userFingerprintStatus === 'mismatched' ? (this.activeCertificate()?.fingerprintSha256 ?? '') : '',
          false,
        );
        Row({ space: 8 }) {
          Text(
            this.itFingerprintSource === 'scanned'
              ? this.copy().certSourceScanned
              : this.copy().certSourcePasted,
          )
            .fontSize(this.ts(12.5))
            .fontColor(this.palette().ink3)
            .layoutWeight(1);
          Text(this.copy().actionPasteAgain)
            .fontSize(this.ts(13))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette().control)
            .padding({ left: 6, top: 4, bottom: 4 })
            .onClick((): void => {
              void this.rePasteFingerprint();
            });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);
      } else {
        Row({ space: 8 }) {
          TextInput({
            text: this.itFingerprintInput,
            placeholder: this.copy().certItFingerprintPlaceholder,
          })
            .layoutWeight(1)
            .height(42)
            .fontSize(this.ts(13.5))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette().ink)
            .placeholderColor(this.palette().faint)
            .backgroundColor(this.palette().subtle)
            .borderRadius(10)
            .padding({ left: 10, right: 10 })
            .defaultFocus(true)
            .enterKeyType(EnterKeyType.Done)
            .onChange((val: string): void => {
              this.itFingerprintInput = val;
              this.itFingerprintSource = 'typed';
              this.confirmError = '';
              this.scheduleFingerprintValidation();
              this.announceFingerprintMatchIfChanged();
            })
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

          Button({ type: ButtonType.Normal }) {
            Text(this.copy().actionPaste)
              .fontSize(this.ts(13))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette().ink);
          }
          .height(42)
          .padding({ left: 11, right: 11 })
          .borderRadius(10)
          .backgroundColor(this.palette().subtle)
          .onClick((): void => {
            void this.pasteIntoFingerprint();
          });

          if (canScanQr()) {
            Button({ type: ButtonType.Normal }) {
              YuyuIcon({ icon: 'scan', iconSize: 16, tint: this.palette().ink });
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
        .width('100%')
        .alignItems(VerticalAlign.Center);
      }

      if (evalRes.userFingerprintStatus === 'mismatched') {
        Text(this.copy().certMatchMismatchHint)
          .fontSize(this.ts(13))
          .lineHeight(this.ts(18.5))
          .fontColor(this.palette().danger)
          .width('100%');
      } else {
        Text(this.copy().certItFingerprintHelper)
          .fontSize(this.ts(12.5))
          .lineHeight(this.ts(18))
          .fontColor(this.palette().ink3)
          .width('100%');
      }

      if (!this.isCertChanged()) {
        Column({ space: 4 }) {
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
          .padding({ top: 2, bottom: 2 })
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
        .width('100%')
        .alignItems(HorizontalAlign.Start);
      }
    }
    .width('100%');
  }

  @Builder
  private CertificateCard(cert: ParsedCertificate, evalRes: CertificateEvaluationResult) {
    Column({ space: 0 }) {
      Text(this.copy().certCardTitle)
        .fontSize(this.ts(13))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette().ink3)
        .width('100%')
        .padding({ left: 4, right: 4, bottom: 6 });

      if (evalRes.resultingTrustMode === 'system') {
        Column({ space: 8 }) {
          Row({ space: 10 }) {
            YuyuIcon({ icon: 'shield-check', iconSize: 19, tint: this.palette().success });
            Text(this.copy().certSystemTrustedTitle)
              .fontSize(this.ts(15))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette().ink)
              .layoutWeight(1);
            this.Pill(this.copy().certHostValidityOk, this.palette().success, this.palette().successTint);
          }
          .width('100%')
          .alignItems(VerticalAlign.Center);

          Text(
            formatInstanceTemplate(
              formatInstanceTemplate(this.copy().certSystemTrustedNote, 'issuer', cert.issuer),
              'date',
              formatCertificateDate(cert.notAfterMs, this.strings.language === 'zh-CN'),
            ),
          )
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
      } else {
        Column({ space: 0 }) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'shield', iconSize: 17, tint: this.palette().control });
            Text(this.copy().certSelfSignedNote)
              .fontSize(this.ts(13))
              .lineHeight(this.ts(18.5))
              .fontColor(this.palette().ink2)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 })
          .alignItems(VerticalAlign.Top);

          Divider().color(this.palette().lineSubtle).strokeWidth(0.5).margin({ left: 14 });

          Column({ space: 6 }) {
            Text(this.copy().certFingerprintFromServer)
              .fontSize(this.ts(12.5))
              .fontColor(this.palette().ink3)
              .width('100%');
            this.FingerprintBlock(cert.fingerprintSha256, '', false);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 });

          Divider().color(this.palette().lineSubtle).strokeWidth(0.5).margin({ left: 14 });

          Column() {
            this.ItFingerprintInputBlock(evalRes, this.copy().certItFingerprintLabel);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 });

          Divider().color(this.palette().lineSubtle).strokeWidth(0.5).margin({ left: 14 });

          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text(this.copy().certHostValidityLabel)
                .fontSize(this.ts(12.5))
                .fontColor(this.palette().ink3);
              Text(
                formatInstanceTemplate(
                  formatInstanceTemplate(this.copy().certHostValiditySummary, 'host', this.currentServerHost()),
                  'date',
                  formatCertificateDate(cert.notAfterMs, this.strings.language === 'zh-CN'),
                ),
              )
                .fontSize(this.ts(13.5))
                .lineHeight(this.ts(19))
                .fontColor(this.palette().ink);
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1);

            this.Pill(this.copy().certHostValidityOk, this.palette().success, this.palette().successTint);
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
  private RecoveryPolicyCard(teamDecides: boolean) {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        Text(this.copy().policyRecoveryTitle)
          .fontSize(this.ts(13))
          .fontColor(this.palette().ink3)
          .layoutWeight(1);
        Text(teamDecides ? this.copy().policyRecoveryTeamDecides : this.copy().policyRecoveryMembersOnly)
          .fontSize(this.ts(14))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette().ink);
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);

      Text(teamDecides ? this.copy().policyRecoveryTeamDecidesLine1 : this.copy().policyRecoveryMembersOnlyLine1)
        .fontSize(this.ts(13.5))
        .lineHeight(this.ts(19))
        .fontColor(this.palette().ink)
        .width('100%');

      Text(teamDecides ? this.copy().policyRecoveryTeamDecidesLine2 : this.copy().policyRecoveryMembersOnlyLine2)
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
  private DetailsDisclosure(cert: ParsedCertificate, outcome: CompanyServerProbeOutcome) {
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
      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
      .onClick((): void => {
        this.toggleDetails();
      });

      if (this.detailsExpanded) {
        Divider().color(this.palette().lineSubtle).strokeWidth(0.5);
        Column({ space: 8 }) {
          if (outcome.discovery !== null) {
            this.DetailRow(this.copy().detailServerIdLabel, outcome.discovery.instanceId, true);
          }
          this.DetailRow(this.copy().detailIssuerLabel, cert.issuer, false);
          this.DetailRow(
            this.copy().detailValidityLabel,
            `${formatCertificateDate(cert.notBeforeMs, this.strings.language === 'zh-CN')} – ${formatCertificateDate(cert.notAfterMs, this.strings.language === 'zh-CN')}`,
            true,
          );
          this.DetailRow(
            this.copy().detailFullFingerprintLabel,
            formatFingerprintLines(cert.fingerprintSha256).join(' '),
            true,
          );
          if (outcome.discovery !== null) {
            if (this.oidcIssuerOf(outcome).length > 0) {
              this.DetailRow(this.copy().detailSignInServiceLabel, this.oidcIssuerOf(outcome), true);
            }
            this.DetailRow(this.copy().detailMinVersionLabel, outcome.discovery.minimumClientVersion, true);
          }
          if (outcome.policy !== null && outcome.policy.policyBlockReasons.length > 0) {
            this.DetailRow(this.copy().detailReasonCodeLabel, outcome.policy.policyBlockReasons.join(', '), true);
          }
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

  @Builder
  private DetailRow(label: string, value: string, mono: boolean) {
    Column({ space: 2 }) {
      Text(label)
        .fontSize(this.ts(12))
        .fontColor(this.palette().ink3)
        .width('100%');
      if (mono) {
        Text(value)
          .fontSize(this.ts(13))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette().ink)
          .width('100%');
      } else {
        Text(value)
          .fontSize(this.ts(13))
          .fontColor(this.palette().ink)
          .width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  // ---------- Step 3: Browser Sign-in ----------

  @Builder
  private Step3SignInNoticeView() {
    Column({ space: 16 }) {
      Column({ space: 12 }) {
        if (this.step3Model().iconKind === 'dots') {
          TurnDots({
            phase: 'fetch',
            color: this.palette().control,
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
          Column({ space: 6 }) {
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
            .padding({ top: 4, bottom: 2 })
            .onClick((): void => {
              this.toggleBrowserErrorHelp();
            });

            if (this.browserErrorExpanded) {
              Text(this.copy().signInBrowserErrorHelp)
                .fontSize(this.ts(13))
                .lineHeight(this.ts(18.5))
                .fontColor(this.palette().ink2)
                .textAlign(TextAlign.Center)
                .width('100%');
            }
          }
          .width('100%')
          .alignItems(HorizontalAlign.Center);
        }
      }
      .width('100%')
      .padding(20)
      .borderRadius(16)
      .backgroundColor(this.palette().card)
      .border({ width: 0.5, color: this.palette().line })
      .alignItems(HorizontalAlign.Center);

      YuyuButton({
        text: this.step3Model().primaryLabel,
        buttonStyle: this.step3Model().primaryIsSecondaryStyle ? 'subtle' : 'primary',
        palette: this.palette(),
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => {
          this.runStep3PrimaryAction(this.step3Model().primaryAction);
        },
      });

      if (this.step3Model().secondaryAction !== 'none') {
        YuyuButton({
          text: this.step3Model().secondaryLabel,
          buttonStyle: 'subtle',
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.runStep3SecondaryAction(this.step3Model().secondaryAction);
          },
        });
      }
    }
    .width('100%')
    .padding({ top: 12 });
  }

  @Builder
  private DockButtons(
    secondaryLabel: string,
    onSecondary: () => void,
    primaryLabel: string,
    primaryEnabled: boolean,
    onPrimary: () => void,
  ) {
    if (this.shouldStackDock()) {
      Column({ space: 8 }) {
        YuyuButton({
          text: primaryLabel,
          buttonStyle: 'primary',
          palette: this.palette(),
          enabledState: primaryEnabled,
          textSizeIndex: this.store.textSizeIndex,
          onTap: onPrimary,
        });
        YuyuButton({
          text: secondaryLabel,
          buttonStyle: 'subtle',
          palette: this.palette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: onSecondary,
        });
      }
      .width('100%');
    } else {
      Row({ space: 10 }) {
        Column() {
          YuyuButton({
            text: secondaryLabel,
            buttonStyle: 'subtle',
            palette: this.palette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: onSecondary,
          });
        }
        .layoutWeight(1);

        Column() {
          YuyuButton({
            text: primaryLabel,
            buttonStyle: 'primary',
            palette: this.palette(),
            enabledState: primaryEnabled,
            textSizeIndex: this.store.textSizeIndex,
            onTap: onPrimary,
          });
        }
        .layoutWeight(2);
      }
      .width('100%');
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
            this.Step1AddressView();
          } else if (this.step === 'signInNotice') {
            this.Step3SignInNoticeView();
          } else if (this.isFullPageProblem()) {
            this.FullPageProblemView();
          } else if (this.isUnchangedReverify() && this.activeCertificate() !== null && this.probeResult !== null) {
            this.UnchangedReverifyView(this.activeCertificate()!, this.probeResult);
          } else if (this.isCertChanged() && this.previousTrustedCert() !== null &&
            this.activeCertificate() !== null && this.liveEvaluation() !== null) {
            this.CertificateChangedView(this.previousTrustedCert()!, this.activeCertificate()!, this.liveEvaluation()!);
          } else if (this.probeResult !== null && this.activeCertificate() !== null && this.liveEvaluation() !== null) {
            if (this.isWideLayout()) {
              Row({ space: 14 }) {
                Column({ space: 14 }) {
                  this.ServerSummaryCard(this.probeResult);
                  this.CertificateCard(this.activeCertificate()!, this.liveEvaluation()!);
                  this.DetailsDisclosure(this.activeCertificate()!, this.probeResult);
                }
                .layoutWeight(3);

                Column({ space: 14 }) {
                  this.InternetPolicyCard();
                  if (this.probeResult.discovery !== null) {
                    this.RecoveryPolicyCard(this.probeResult.discovery.recovery === 'company-optional');
                  }
                }
                .layoutWeight(2);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top);
            } else {
              this.ServerSummaryCard(this.probeResult);
              this.CertificateCard(this.activeCertificate()!, this.liveEvaluation()!);
              this.InternetPolicyCard();
              if (this.probeResult.discovery !== null) {
                this.RecoveryPolicyCard(this.probeResult.discovery.recovery === 'company-optional');
              }
              this.DetailsDisclosure(this.activeCertificate()!, this.probeResult);
            }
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

      // Sticky bottom dock
      if (this.step === 'address') {
        Column({ space: 10 }) {
          Text(this.copy().step1DockNote)
            .fontSize(this.ts(12.5))
            .fontColor(this.palette().ink3)
            .textAlign(TextAlign.Center)
            .width('100%');

          this.DockButtons(
            this.copy().serverCancel,
            (): void => this.onBack(),
            this.probing
              ? this.copy().actionConnecting
              : (this.alreadyAddedRecord !== null
                ? formatInstanceTemplate(this.copy().actionOpenServer, 'server', this.alreadyAddedRecord.name)
                : (this.inlineAddressError.length > 0 &&
                  (this.probeResult?.error === 'network' || this.probeResult?.error === 'timeout')
                  ? this.copy().actionTryAgain
                  : this.copy().actionNext)),
            !this.probing && this.addressInput.trim().length > 0,
            (): void => {
              if (this.alreadyAddedRecord !== null) {
                this.handleOpenAlreadyAdded();
              } else {
                void this.runProbe();
              }
            },
          );
        }
        .width('100%')
        .constraintSize({ maxWidth: this.isWideLayout() ? 860 : 560 })
        .padding({ left: 16, right: 16, top: 12, bottom: 16 + this.bottomInset })
        .backgroundColor(this.palette().card)
        .border({ width: { top: 0.5 }, color: this.palette().line });
      } else if (this.step === 'verify' && this.isUnchangedReverify()) {
        Column({ space: 10 }) {
          YuyuButton({
            text: this.copy().actionDone,
            buttonStyle: 'primary',
            palette: this.palette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => this.handleUnchangedDone(),
          });
        }
        .width('100%')
        .constraintSize({ maxWidth: this.isWideLayout() ? 860 : 560 })
        .padding({ left: 16, right: 16, top: 12, bottom: 16 + this.bottomInset })
        .backgroundColor(this.palette().card)
        .border({ width: { top: 0.5 }, color: this.palette().line });
      } else if (this.step === 'verify' && !this.isFullPageProblem() && this.activeCertificate() !== null) {
        Column({ space: 10 }) {
          if (this.confirmError.length > 0) {
            Text(this.confirmError)
              .fontSize(this.ts(13))
              .lineHeight(this.ts(18.5))
              .fontColor(this.palette().danger)
              .textAlign(TextAlign.Center)
              .width('100%');
          } else {
            Text(this.copy().dockReassuranceNote)
              .fontSize(this.ts(12.5))
              .fontColor(this.palette().ink3)
              .textAlign(TextAlign.Center)
              .width('100%');
          }

          this.DockButtons(
            this.isCertChanged() ? this.copy().actionNotNow : this.copy().serverCancel,
            (): void => this.onBack(),
            this.isCertChanged() || this.isReverify
              ? this.copy().dockPrimaryTrustNewCert
              : this.copy().dockPrimaryTrustAndSignIn,
            this.canTapPrimaryConfirm(),
            (): void => this.handleConfirm(),
          );
        }
        .width('100%')
        .constraintSize({ maxWidth: this.isWideLayout() ? 860 : 560 })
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
