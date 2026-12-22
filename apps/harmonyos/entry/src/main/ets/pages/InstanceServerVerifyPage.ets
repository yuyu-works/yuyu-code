// Full-page Add Company Server & Certificate Verification flow (y1-journeys.md v1, D-29):
// - Step 1 ("address"): Enter company server address (or paste setup text / scan QR)
// - Step 2 ("verify"): Read-only server summary ("Change" returns to Step 1), full-page certificate
//   check (4 groups/row on phones, 8 groups/row on tablets, mismatch diff highlighting on cert
//   change, zero bypass checkbox), policy cards ("Internet use · Off", "Who can recover · Members
//   only / Each team decides"), collapsed-by-default "Details", sticky bottom dock.
// - Step 3 ("signInNotice"): Clear HarmonyOS sign-in notice per y1-journeys §12 (plus optional
//   try-in-browser action once cloud allows yuyu-harmonyos).
// - Full-page problem states (§6): cert changed, hostname mismatch, expired, not valid yet,
//   upgrade required (426), company settings paused, missing safety feature, different server.

import { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  AccountViewState,
  CertificateEvaluationResult,
  displayHostOfOrigin,
  evaluateCertificateTrust,
  formatCertificateDate,
  formatFingerprintLines,
  initialAccountState,
  ParsedCertificate,
  SavedInstanceRecord,
  TrustedCertificateRecord,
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
  yuyuInstanceCopy,
} from '../yuyu/YuyuInstanceText';
import type { YuyuInstanceCopy } from '../yuyu/YuyuInstanceText';

type VerifyFlowStep = 'address' | 'verify' | 'signInNotice';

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
  onTrusted: (record: SavedInstanceRecord, shouldSignIn: boolean) => void = () => {};

  @State private step: VerifyFlowStep = 'address';
  @State private addressInput: string = '';
  @State private itFingerprintInput: string = '';
  @State private probing: boolean = false;
  @State private slowConnecting: boolean = false;
  @State private probeResult: CompanyServerProbeOutcome | null = null;
  @State private trustedRecord: SavedInstanceRecord | null = null;
  @State private detailsExpanded: boolean = false;
  @State private noFingerprintExpanded: boolean = false;
  @State private browserErrorExpanded: boolean = false;
  @State private confirming: boolean = false;
  @State private inlineAddressError: string = '';
  @State private cameraDeniedNote: boolean = false;
  private slowTimer: number = -1;

  aboutToAppear(): void {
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
    this.clearSlowTimer();
  }

  private onAccountChanged(): void {
    if (this.step === 'signInNotice' && this.account.status === 'signedIn' && this.trustedRecord !== null) {
      this.onTrusted(this.trustedRecord, false);
    }
  }

  private signInHostDisplay(): string {
    if (this.trustedRecord !== null && this.trustedRecord.oidcIssuer.length > 0) {
      return displayHostOfOrigin(this.trustedRecord.oidcIssuer);
    }
    return this.currentServerHost();
  }

  private async launchCompanySignIn(): Promise<void> {
    if (this.account.status === 'signingIn') {
      accountSession.cancel();
    }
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
    return this.windowWidthVp >= 540 && this.store.textSizeIndex < 3 ? 8 : 4;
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
      hostname: displayHostOfOrigin(origin),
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

  private headerSubtitle(): string {
    const c = this.copy();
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
    if (this.probeResult !== null && this.probeResult.error === 'instance_id_changed') {
      return true;
    }
    if (this.probeResult?.policy !== null && this.probeResult?.policy !== undefined && this.probeResult.policy.policyBlocked) {
      return true;
    }
    return false;
  }

  private handleStepBack(): void {
    if (this.step === 'signInNotice') {
      if (this.trustedRecord !== null) {
        this.onTrusted(this.trustedRecord, false);
      } else {
        this.onBack();
      }
      return;
    }
    if (this.step === 'verify' && !this.isReverify) {
      this.step = 'address';
      return;
    }
    this.onBack();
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
      this.addressInput = text;
      this.inlineAddressError = '';
      this.cameraDeniedNote = false;
    } catch {
      this.inlineAddressError = this.copy().errorClipboardEmpty;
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
      this.itFingerprintInput = text;
    } catch {
      showAppToast(this.copy().errorClipboardEmpty);
    }
  }

  private async scanServerQr(): Promise<void> {
    this.cameraDeniedNote = false;
    const ctx = this.getUIContext().getHostContext() as common.Context | undefined;
    const outcome = await scanRawQrDetailed(ctx);
    if (outcome.status === 'ok' && outcome.rawValue.length > 0) {
      this.addressInput = outcome.rawValue;
      this.inlineAddressError = '';
      void this.runProbe();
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
      this.itFingerprintInput = outcome.rawValue;
    } else if (outcome.status === 'permission_denied') {
      showAppToast(this.copy().errorCameraPermission);
    }
  }

  private async runProbe(): Promise<void> {
    if (this.probing) {
      return;
    }
    this.inlineAddressError = '';
    this.cameraDeniedNote = false;
    const trimmed = this.addressInput.trim();
    if (trimmed.length === 0) {
      this.inlineAddressError = this.copy().errorNotUrl;
      return;
    }
    this.probing = true;
    this.slowConnecting = false;
    this.probeResult = null;
    this.clearSlowTimer();
    this.slowTimer = setTimeout((): void => {
      if (this.probing) {
        this.slowConnecting = true;
      }
    }, 10000);
    try {
      const outcome = await instanceStore.probeCompanyServer(trimmed, Date.now());
      this.probeResult = outcome;
      if (outcome.ok || outcome.certificate !== null || outcome.error === 'instance_id_changed') {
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
    switch (code) {
      case 'not_https':
        return c.errorHttpNotAllowed;
      case 'official_domain':
        return c.errorOfficialAddress;
      case 'managed_locked':
        return c.errorManagedLock;
      case 'redirect_refused':
        return c.errorRedirectRefused;
      case 'network':
        return this.isOffline()
          ? c.errorDeviceOffline
          : formatInstanceTemplate(c.errorUnreachableHost, 'host', host.length > 0 ? host : this.addressInput.trim());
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

  private handleConfirm(): void {
    if (!this.canTapPrimaryConfirm() || this.probeResult === null) {
      return;
    }
    this.confirming = true;
    try {
      const wasCertChanged = this.isCertChanged();
      const result = instanceStore.confirmAndSelectCompanyServer(
        this.probeResult,
        this.itFingerprintInput,
        Date.now(),
      );
      if (!result.ok || result.record === null) {
        this.inlineAddressError = this.copy().errorNotCompanyServer;
        return;
      }
      this.trustedRecord = result.record;
      if (this.isReverify || wasCertChanged) {
        this.onTrusted(result.record, false);
      } else {
        // Per y1-journeys §4: enter Step 3 browser sign-in flow immediately after trusting the server.
        this.browserErrorExpanded = false;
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

  private itMatchPillLabel(evalRes: CertificateEvaluationResult): string {
    const c = this.copy();
    switch (evalRes.userFingerprintStatus) {
      case 'matched':
        return c.certMatchOk;
      case 'mismatched':
        return c.certMatchMismatch;
      case 'incomplete':
        return c.certMatchInvalid;
      default:
        return '';
    }
  }

  private itMatchPillFg(evalRes: CertificateEvaluationResult): string {
    const p = this.palette();
    switch (evalRes.userFingerprintStatus) {
      case 'matched':
        return p.ok;
      case 'mismatched':
        return p.dangerStrong;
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

  @Builder
  private Pill(label: string, fg: string, bg: string) {
    Text(label)
      .fontSize(this.ts(12))
      .fontWeight(FontWeight.Medium)
      .fontColor(fg)
      .padding({ left: 9, right: 9, top: 3, bottom: 3 })
      .borderRadius(999)
      .backgroundColor(bg)
      .maxLines(1);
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
                    ? this.palette().dangerStrong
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
          .width('100%')
          .height(44)
          .fontSize(this.ts(14.5))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette().ink)
          .placeholderColor(this.palette().faint)
          .backgroundColor(this.palette().subtle)
          .borderRadius(11)
          .padding({ left: 12, right: 12 })
          .enabled(!this.probing)
          .enterKeyType(EnterKeyType.Next)
          .onChange((val: string): void => {
            this.addressInput = val;
            this.inlineAddressError = '';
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
            .fontColor(this.palette().dangerStrong)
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

      // Layout-matched loading skeleton (y1-journeys §2)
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

  // ---------- Step 2: Full-Page Problem Screens (§6) ----------

  @Builder
  private FullPageProblemView() {
    Column({ space: 16 }) {
      if (this.probeResult !== null && this.probeResult.error === 'instance_id_changed') {
        this.ProblemCard(
          'alert',
          this.palette().dangerStrong,
          this.palette().dangerTint,
          this.palette().dangerBorder,
          formatInstanceTemplate(this.copy().problemDifferentServerTitle, 'host', this.currentServerHost()),
          this.copy().problemDifferentServerBody,
          '',
        );
      } else if (this.liveEvaluation() !== null && this.liveEvaluation()!.hardBlockReason === 'managed_certificate_mismatch') {
        this.ProblemCard(
          'x-circle',
          this.palette().dangerStrong,
          this.palette().dangerTint,
          this.palette().dangerBorder,
          formatInstanceTemplate(this.copy().problemCertChangedTitle, 'server', this.currentServerName()),
          this.copy().problemCertChangedBody,
          '',
        );
      } else if (this.liveEvaluation() !== null && !this.liveEvaluation()!.hostnameValid && this.activeCertificate() !== null) {
        this.ProblemCard(
          'x-circle',
          this.palette().dangerStrong,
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
          this.palette().dangerStrong,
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
          this.palette().dangerStrong,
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
          this.copy().problemUpgradeCompanyManaged,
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

      if (this.activeCertificate() !== null && this.probeResult !== null) {
        this.DetailsDisclosure(this.activeCertificate()!, this.probeResult);
      }

      Row({ space: 10 }) {
        if (!this.isReverify) {
          Column() {
            YuyuButton({
              text: this.copy().addressChangeAction,
              buttonStyle: 'subtle',
              palette: this.palette(),
              textSizeIndex: this.store.textSizeIndex,
              onTap: (): void => {
                this.step = 'address';
              },
            });
          }
          .layoutWeight(1);
        }
        Column() {
          YuyuButton({
            text: this.probeResult?.policy?.policyBlocked === true
              ? this.copy().actionCheckAgain
              : this.copy().actionTryAgain,
            buttonStyle: 'primary',
            palette: this.palette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => {
              void this.runProbe();
            },
          });
        }
        .layoutWeight(1);
      }
      .width('100%');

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

  // ---------- Step 2: Certificate Changed View (§6, zero bypass checkbox, aligned diff) ----------

  @Builder
  private CertificateChangedView(
    previous: TrustedCertificateRecord,
    current: ParsedCertificate,
    evalRes: CertificateEvaluationResult,
  ) {
    Column({ space: 14 }) {
      Column({ space: 8 }) {
        Row({ space: 8 }) {
          YuyuIcon({ icon: 'alert', iconSize: 20, tint: this.palette().dangerStrong });
          Text(formatInstanceTemplate(this.copy().problemCertChangedTitle, 'server', this.currentServerName()))
            .fontSize(this.ts(17))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette().dangerStrong)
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
            .fontColor(this.palette().dangerStrong)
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

  // ---------- Step 2: Normal Verification Cards (§3) ----------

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
                this.step = 'address';
              });
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .alignItems(VerticalAlign.Center);

        if (outcome.discovery !== null) {
          Divider().color(this.palette().lineSubtle).strokeWidth(0.5).margin({ left: 14 });
          // Company (server name only; UUID lives inside Details)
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
          // Sign-in method
          Column({ space: 3 }) {
            Row({ space: 8 }) {
              Text(this.copy().serverSignInValue)
                .fontSize(this.ts(14.5))
                .fontColor(this.palette().ink)
                .layoutWeight(1);
              if (outcome.discovery.identityProviders.length > 0) {
                Text(displayHostOfOrigin(outcome.discovery.identityProviders[0].issuer))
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
          .onChange((val: string): void => {
            this.itFingerprintInput = val;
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

      if (evalRes.userFingerprintStatus === 'mismatched') {
        Text(this.copy().certMatchMismatchHint)
          .fontSize(this.ts(13))
          .lineHeight(this.ts(18.5))
          .fontColor(this.palette().dangerStrong)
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
            YuyuIcon({ icon: 'shield-check', iconSize: 19, tint: this.palette().ok });
            Text(this.copy().certSystemTrustedTitle)
              .fontSize(this.ts(15))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette().ink)
              .layoutWeight(1);
            this.Pill(this.copy().certHostValidityOk, this.palette().ok, this.palette().successTint);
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

            this.Pill(this.copy().certHostValidityOk, this.palette().ok, this.palette().successTint);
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
          .fontColor(teamDecides ? this.palette().warning : this.palette().ink);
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
    .backgroundColor(teamDecides ? this.palette().warningTint : this.palette().card)
    .border({ width: teamDecides ? 1 : 0.5, color: teamDecides ? this.palette().warning : this.palette().line })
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
            if (outcome.discovery.identityProviders.length > 0) {
              this.DetailRow(this.copy().detailSignInServiceLabel, outcome.discovery.identityProviders[0].issuer, true);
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

  // ---------- Step 3: Browser Sign-in (§4) ----------

  @Builder
  private Step3SignInNoticeView() {
    Column({ space: 16 }) {
      Column({ space: 12 }) {
        if (this.account.status === 'signingIn') {
          TurnDots({
            phase: 'fetch',
            color: this.palette().control,
            dotGridSize: 24,
            reduceMotion: this.store.reduceMotion,
          });
        } else {
          Stack({ alignContent: Alignment.Center }) {
            YuyuIcon({
              icon: this.account.error.length > 0 ? 'alert' : 'shield-check',
              iconSize: 24,
              tint: this.account.error.length > 0 ? this.palette().dangerStrong : this.palette().ok,
            });
          }
          .width(48)
          .height(48)
          .borderRadius(24)
          .backgroundColor(this.account.error.length > 0 ? this.palette().dangerTint : this.palette().successTint);
        }

        Text(
          this.account.error === 'account_disabled'
            ? formatInstanceTemplate(this.copy().accountCompanyDisabledTitle, 'server', this.currentServerName())
            : (this.account.error === 'group_not_allowed'
              ? formatInstanceTemplate(this.copy().accountCompanyGroupNotAllowedTitle, 'server', this.currentServerName())
              : (this.account.error === 'client_upgrade_required'
                ? this.copy().problemUpgradeTitle
                : this.copy().signInBrowserTitle)),
        )
          .fontSize(this.ts(18))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette().ink)
          .textAlign(TextAlign.Center);

        Text(
          this.account.error === 'account_disabled'
            ? this.copy().accountCompanyDisabledBody
            : (this.account.error === 'group_not_allowed'
              ? this.copy().accountCompanyGroupNotAllowedBody
              : (this.account.error === 'provider_failed'
                ? this.copy().accountCompanyProviderFailedBody
                : (this.account.error === 'client_upgrade_required'
                  ? formatInstanceTemplate(
                    formatInstanceTemplate(
                      formatInstanceTemplate(this.copy().problemUpgradeBody, 'server', this.currentServerName()),
                      'minimum',
                      this.trustedRecord?.minimumClientVersion ?? '0.0.0',
                    ),
                    'current',
                    getAppVersionName(),
                  )
                  : (this.account.error.length > 0
                    ? accountMessage(this.account, this.strings.language === 'zh-CN')
                    : formatInstanceTemplate(this.copy().signInBrowserBody, 'login', this.signInHostDisplay()))))),
        )
          .fontSize(this.ts(14.5))
          .lineHeight(this.ts(21))
          .fontColor(this.account.error.length > 0 ? this.palette().dangerStrong : this.palette().ink2)
          .textAlign(TextAlign.Center);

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
      .width('100%')
      .padding(20)
      .borderRadius(16)
      .backgroundColor(this.palette().card)
      .border({ width: 0.5, color: this.palette().line })
      .alignItems(HorizontalAlign.Center);

      YuyuButton({
        text: this.account.status === 'signingIn'
          ? this.copy().signInOpenBrowserAgain
          : this.copy().actionTryAgain,
        buttonStyle: 'primary',
        palette: this.palette(),
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => {
          void this.launchCompanySignIn();
        },
      });

      YuyuButton({
        text: this.account.status === 'signingIn' ? this.copy().serverCancel : this.copy().actionDone,
        buttonStyle: 'subtle',
        palette: this.palette(),
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => {
          if (this.account.status === 'signingIn') {
            accountSession.cancel();
          }
          if (this.trustedRecord !== null) {
            this.onTrusted(this.trustedRecord, false);
          } else {
            this.onBack();
          }
        },
      });
    }
    .width('100%')
    .padding({ top: 12 });
  }

  build() {
    Column({ space: 0 }) {
      PageTitleBar({
        title: this.isCertChanged() ? this.copy().certChangedPageTitle : this.copy().addServerPageTitle,
        subtitle: this.step === 'signInNotice' ? '' : this.headerSubtitle(),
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

      // Sticky bottom dock (Step 1 or Step 2 non-problem)
      if (this.step === 'address') {
        Column({ space: 10 }) {
          Text(this.copy().step1DockNote)
            .fontSize(this.ts(12.5))
            .fontColor(this.palette().ink3)
            .textAlign(TextAlign.Center)
            .width('100%');

          Row({ space: 10 }) {
            Column() {
              YuyuButton({
                text: this.copy().serverCancel,
                buttonStyle: 'subtle',
                palette: this.palette(),
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => this.onBack(),
              });
            }
            .layoutWeight(1);

            Column() {
              YuyuButton({
                text: this.probing
                  ? this.copy().actionConnecting
                  : (this.inlineAddressError.length > 0 && this.probeResult?.error === 'network'
                    ? this.copy().actionTryAgain
                    : this.copy().actionNext),
                buttonStyle: 'primary',
                palette: this.palette(),
                enabledState: !this.probing && this.addressInput.trim().length > 0,
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => {
                  void this.runProbe();
                },
              });
            }
            .layoutWeight(2);
          }
          .width('100%');
        }
        .width('100%')
        .constraintSize({ maxWidth: this.isWideLayout() ? 860 : 560 })
        .padding({ left: 16, right: 16, top: 12, bottom: 16 + this.bottomInset })
        .backgroundColor(this.palette().card)
        .border({ width: { top: 0.5 }, color: this.palette().line });
      } else if (this.step === 'verify' && !this.isFullPageProblem() && this.activeCertificate() !== null) {
        Column({ space: 10 }) {
          Text(this.copy().dockReassuranceNote)
            .fontSize(this.ts(12.5))
            .fontColor(this.palette().ink3)
            .textAlign(TextAlign.Center)
            .width('100%');

          Row({ space: 10 }) {
            Column() {
              YuyuButton({
                text: this.isCertChanged() ? this.copy().actionNotNow : this.copy().serverCancel,
                buttonStyle: 'subtle',
                palette: this.palette(),
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => this.onBack(),
              });
            }
            .layoutWeight(1);

            Column() {
              YuyuButton({
                text: this.isCertChanged() || this.isReverify
                  ? this.copy().dockPrimaryTrustNewCert
                  : this.copy().dockPrimaryTrustAndSignIn,
                buttonStyle: 'primary',
                palette: this.palette(),
                enabledState: this.canTapPrimaryConfirm(),
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => this.handleConfirm(),
              });
            }
            .layoutWeight(2);
          }
          .width('100%');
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
