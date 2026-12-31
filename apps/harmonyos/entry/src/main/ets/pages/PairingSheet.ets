// Pairing modal sheet supporting QR scan (@kit.ScanKit), pairing link & short code paste,
// account quick-connect, 6-digit verification code comparison (g13-system/confirm.html),
// structured failure guidance (g13-system/failed.html), and responsive foldable/tablet sizing.

import { scannedTeamInvite } from '../state/TeamState';
import { pasteboard } from '@kit.BasicServicesKit';
import { COMPACT_SPLIT_MIN_VP } from '@yuyu/kit';
import { WINDOW_WIDTH_KEY } from '../entryability/EntryAbility';
import type { AppStore, PairingMemberView, PairingPreview } from '../state/AppStore';
import { accountSession, openAccountDevices } from '../state/AccountState';
import { canScanQr, scanPairingQrDetailed } from '../state/PairingScanner';
import { securityLock } from '../state/SecurityLockStore';
import type { ThemePalette } from '../theme/Palette';
import { damagedPairingsStrings } from '../theme/DamagedPairingsStrings';
import type { YuyuStrings } from '../theme/Strings';
import { systemTabletStrings, SystemTabletStrings } from '../theme/SystemTabletStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import {
  pairFailConfirmationDetailText,
  pairFailConfirmationTitleText,
  pairFailGenericTagText, pairingText,
} from '../yuyu/YuyuPairingText';
import { YuyuButton } from '../components/YuyuControls';
import { yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { YuyuIcon } from '../components/YuyuIcon';
import { OwnRelayDiscoveryCard } from '../components/OwnRelayDiscoveryCard';
import { TurnDots } from '../components/TurnDots';

@Component
export struct PairingSheet {
  @StorageProp(WINDOW_WIDTH_KEY) windowWidthVp: number = 390;
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop strings: YuyuStrings;
  @Prop bottomInset: number = 0;
  @State linkInput: string = '';
  @State scanError: string = '';
  @Prop @Watch('consumeScanRequest') scanRequested: boolean = false;
  private scanning: boolean = false;
  // Order edits, scans and pastes by when they start, even if a scan is cancelled.
  private inputRevision: number = 0;
  private inputLookupId?: number;
  @State private expandedReview: number = -1;
  private shownReview: number = -1;
  private shownAt: number = 0;

  aboutToAppear(): void {
    this.consumeScanRequest();
  }

  private consumeScanRequest(): void {
    if (!this.scanRequested || !this.store.pairingScanRequested) return;
    this.store.pairingScanRequested = false;
    if (canScanQr()) void this.launchQrScanner();
  }

  private st(): SystemTabletStrings {
    return systemTabletStrings(this.strings.language);
  }

  private isZh(): boolean {
    return this.strings.language === 'zh-CN';
  }

  private isWideSheet(): boolean {
    return this.windowWidthVp >= COMPACT_SPLIT_MIN_VP;
  }

  private ts(base: number): number {
    return scaledFont(base, this.store.textSizeIndex);
  }

  private changeInput(value: string): void {
    this.inputLookupId = undefined;
    this.linkInput = value;
    this.scanError = '';
  }

  private submitInput(): Promise<boolean> {
    const result = this.store.submitPairingLink(this.linkInput);
    // A short code opens its review synchronously. Keep its ID, never a copy of the code.
    this.inputLookupId = this.store.pairing.preview?.id;
    return result;
  }

  private async launchQrScanner(): Promise<void> {
    const sheet = this.store.pairing;
    if (this.scanning || securityLock.isLocked || !sheet.active) return;
    const linkError = sheet.kind === 'link' && sheet.step === 'error' && sheet.failure === '';
    if (sheet.step !== 'input' && !linkError) return;
    const session = accountSession.sessionGeneration;
    const revision = ++this.inputRevision;
    this.scanning = true;
    this.scanError = '';
    try {
      const outcome = await scanPairingQrDetailed(this.getUIContext().getHostContext());
      if (this.store.pairing !== sheet || accountSession.sessionGeneration !== session ||
        securityLock.isLocked || this.inputRevision !== revision) return;
      if (outcome.status === 'invalid_payload' && scannedTeamInvite(outcome.rawValue)) {
        this.store.closePairingSheet();
        return;
      }
      if (outcome.status === 'ok') {
        this.changeInput(outcome.rawValue);
        await this.submitInput();
      } else if (outcome.status === 'cancelled' && sheet.expiredLookupId !== undefined &&
        sheet.expiredLookupId === this.inputLookupId) {
        this.changeInput('');
      } else if (outcome.status === 'permission_denied') {
        this.scanError = this.st().pairScanCameraDenied;
      } else if (outcome.status === 'invalid_payload') {
        this.scanError = this.st().pairScanInvalidQr;
      }
    } finally {
      this.scanning = false;
    }
  }

  private async pasteFromClipboard(): Promise<void> {
    const revision = ++this.inputRevision;
    try {
      const data = await pasteboard.getSystemPasteboard().getData();
      if (this.inputRevision !== revision) return;
      const text = data.getPrimaryText();
      if (text !== undefined && text !== null && text.trim().length > 0) {
        this.changeInput(text.trim());
      }
    } catch {
      // Clipboard empty or unavailable.
    }
  }

  private codeDigits(): string[] {
    const raw = (this.store.pairing.verificationCode ?? '').replace(/\D/g, '');
    const padded = raw.length === 6 ? raw : '------';
    const out: string[] = [];
    for (let i = 0; i < 6; i++) {
      out.push(padded.charAt(i));
    }
    return out;
  }

  private connectionFactLabel(): string {
    if (this.store.pairing.kind === 'account') {
      if (this.store.pairing.isOwnRelay === true) {
        return this.ownRelaySubtitle();
      }
      return this.st().pairConnOfficialRelay;
    }
    return this.st().pairConnLocalOrRelay;
  }

  private deviceLabel(): string {
    const custom = (this.store.chosenDeviceName ?? '').trim();
    if (custom.length > 0) {
      return custom;
    }
    return this.isZh() ? 'HarmonyOS 设备' : 'HarmonyOS device';
  }

  /** Localized failure reason for discovery or link pairing errors. */
  private failureText(): string {
    if (this.store.pairing.failure === 'company_relay' || this.store.pairing.errorMessage === 'company_relay') {
      return yuyuInstanceCopy(this.strings.language).ownRelayDenied;
    }
    if (this.store.pairing.failure === 'device_limit') {
      return this.st().onbDeviceLimitLead;
    }
    if (this.store.pairing.kind !== 'account') {
      if (this.store.pairing.errorMessage === 'invalid_link') {
        return this.strings.pairInvalidLink;
      }
      if (this.store.pairing.errorMessage === 'code_not_found') {
        return this.st().pairFailCodeExpiredDetail;
      }
      if (this.store.pairing.errorMessage === 'rate_limited') {
        return this.strings.pairRateLimited;
      }
      return this.strings.pairFailed;
    }
    const isOwn = this.store.pairing.isOwnRelay === true;
    switch (this.store.pairing.failure) {
      case 'signed_out':
        return isOwn ? this.strings.pfOwnUnreachable : this.strings.pfSignedOut;
      case 'wrong_account':
        return isOwn ? this.strings.pfOwnUnreachable : this.strings.pfWrongAccount;
      case 'host_offline':
        return isOwn ? this.strings.pfOwnHostOffline : this.strings.pfHostOffline;
      case 'unreachable':
        return isOwn ? this.strings.pfOwnUnreachable : this.strings.pfUnreachable;
      case 'confirmation_incomplete':
        return pairFailConfirmationDetailText(this.strings.language);
      case 'rejected':
        return this.st().pairFailRejectedDetail;
      case 'busy':
        return this.strings.pfBusy;
      case 'cooling_down':
        return this.strings.pfCoolingDown;
      case 'update_client':
        return this.strings.pfUpdateClient;
      case 'update_host':
        return this.strings.pfUpdateHost;
      case 'other_account':
        return this.strings.pfOtherAccount;
      case 'storage':
        return damagedPairingsStrings(this.strings.language).notStored;
      default:
        return this.strings.pfUnknown;
    }
  }

  private failureBadge(): string {
    if (this.store.pairing.errorMessage === 'code_not_found') {
      return this.st().pairFailCodeExpiredTag;
    }
    if (this.store.pairing.failure === 'rejected' || this.store.pairing.failure === 'confirmation_incomplete') {
      return this.st().pairFailRejectedTag;
    }
    if (this.store.pairing.failure === 'device_limit') {
      return this.st().pairFailDeviceLimitTag;
    }
    if (this.store.pairing.failure === 'unreachable') {
      return this.st().pairFailUnreachableTag;
    }
    return pairFailGenericTagText(this.strings.language);
  }

  private failureHeadline(): string {
    if (this.store.pairing.failure === 'confirmation_incomplete') {
      return pairFailConfirmationTitleText(this.strings.language);
    }
    if (this.store.pairing.errorMessage === 'code_not_found') {
      return this.st().pairFailCodeExpiredTitle;
    }
    if (this.store.pairing.failure === 'rejected') {
      return this.st().pairFailRejectedTitle;
    }
    if (this.store.pairing.failure === 'device_limit') {
      return this.st().pairFailDeviceLimitTitle;
    }
    return this.st().pairFailUnreachableTitle;
  }

  private ownRelaySubtitle(): string {
    const label = (this.store.pairing.ownRelayLabel ?? '').trim();
    return this.strings.pairViaOwnRelay.replace('%s', label.length > 0 ? label : this.strings.connOwnRelay);
  }

  @Builder
  private CodeDigitBox(index: number) {
    Text(this.codeDigits()[index])
      .fontFamily(MONO_FONT_FAMILY)
      .fontSize(26)
      .fontWeight(FontWeight.Bold)
      .fontColor(this.store.pairing.matched !== true ? this.palette.ink : this.palette.faint)
      .width(38)
      .height(48)
      .textAlign(TextAlign.Center)
      .backgroundColor(this.palette.subtle)
      .borderRadius(11)
      .border({ width: 0.5, color: this.store.pairing.matched !== true ? this.palette.lineStrong : this.palette.line });
  }

  @Builder
  private FactLine(icon: string, label: string, value: string) {
    Row({ space: 10 }) {
      YuyuIcon({ icon, iconSize: 16, tint: this.palette.ink3 });
      Text(label)
        .fontSize(this.ts(13.5))
        .fontColor(this.palette.ink3)
        .layoutWeight(1);
      Text(value)
        .fontSize(this.ts(13.5))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
    }
    .width('100%')
    .padding({ top: 6, bottom: 6 })
    .alignItems(VerticalAlign.Center);
  }

  private addExplanation(): string {
    if (this.store.pairing.failure === 'request_revoked') {
      return this.isZh() ? '上次登录已撤销。只有你想让这台电脑重新登录时，才点「添加」。' :
        'The previous sign-in was revoked. Choose Add only if you want to sign this computer in again.';
    }
    if (this.store.pairing.failure === 'request_expired') {
      return this.isZh() ? '上次请求已过期。请先核对账号里的设备，确认要重新申请后再点「添加」。' :
        'The previous request expired. Check your devices before choosing Add to request a new sign-in.';
    }
    return this.isZh() ? '添加会让这台电脑登录以下账号，可能占用一个设备名额。跳过也能保持配对。' :
      'Add signs this computer in to the account below and may use a device slot. Skip to keep it paired without signing in.';
  }

  private addFailure(): string {
    switch (this.store.pairing.failure) {
      case 'device_limit':
        return this.st().onbDeviceLimitLead;
      case 'device_conflict':
        return this.isZh() ? '设备信息冲突，请先到账号里核对这台电脑。' :
          'Device conflict. Check this computer in your account’s device list.';
      case 'invalid_request':
        return this.isZh() ? '登录请求无效，请检查电脑端版本。' : 'Invalid sign-in request. Check the app version on your computer.';
      case 'unconfirmed':
        return this.isZh() ? '未收到登录确认。请先在电脑上查看是否已经登录。' :
          'Sign-in was not confirmed. Check whether the computer is already signed in.';
      default:
        return this.isZh() ? '未能添加到账号。请在电脑上检查登录状态。' :
          'Could not add this computer. Check sign-in on the computer.';
    }
  }

  private relayLabels(preview: PairingPreview): string {
    const copy = pairingText(this.strings.language);
    const labels = preview.ownRelays.map(host => copy.ownRelay.replace('%s', host));
    if (preview.official) labels.unshift(copy.officialRelay);
    return labels.join('\n');
  }

  @Builder
  private Review(preview: PairingPreview) {
    Column({ space: 12 }) {
      Text(preview.code ? pairingText(this.strings.language).lookupTitle : pairingText(this.strings.language).targetTitle)
        .fontSize(this.ts(17))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink);
      Text(preview.code ? pairingText(this.strings.language).lookupNote : pairingText(this.strings.language).targetNote)
        .fontSize(this.ts(13.5))
        .fontColor(this.palette.ink2)
        .textAlign(TextAlign.Center);
      if (preview.code) {
        Text(preview.code)
          .fontFamily(MONO_FONT_FAMILY)
          .fontSize(this.ts(28))
          .fontColor(this.palette.ink);
      } else {
        Column({ space: 8 }) {
          if (preview.addresses.length > 0) {
            Text(pairingText(this.strings.language).address)
              .fontSize(this.ts(13))
              .fontColor(this.palette.ink2);
            Text(this.expandedReview === preview.id ? preview.addresses.join('\n') : preview.addresses[0])
              .fontFamily(MONO_FONT_FAMILY)
              .fontSize(this.ts(14))
              .fontColor(this.palette.ink);
            if (preview.addresses.length > 1) {
              Button(this.expandedReview === preview.id ? pairingText(this.strings.language).showLess :
                pairingText(this.strings.language).moreAddresses.replace('%d', String(preview.addresses.length - 1)))
                .fontSize(this.ts(13.5))
                .fontColor(this.palette.control)
                .backgroundColor(this.palette.card)
                .onClick((): void => {
                  this.expandedReview = this.expandedReview === preview.id ? -1 : preview.id;
                });
            }
          }
          if (preview.official || preview.ownRelays.length > 0) {
            Text(pairingText(this.strings.language).relay)
              .fontSize(this.ts(13))
              .fontColor(this.palette.ink2);
            Text(this.relayLabels(preview))
              .fontSize(this.ts(14))
              .fontColor(this.palette.ink);
          }
          Text(pairingText(this.strings.language).fingerprint)
            .fontSize(this.ts(13))
            .fontColor(this.palette.ink2);
          Text(preview.fingerprint)
            .fontFamily(MONO_FONT_FAMILY)
            .fontSize(this.ts(14))
            .fontColor(this.palette.ink);
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding(14)
        .borderRadius(14)
        .backgroundColor(this.palette.subtle);
        Text(preview.canConfirm ? pairingText(this.strings.language).fingerprintNote : pairingText(this.strings.language).noAddress)
          .fontSize(this.ts(13.5))
          .fontColor(this.palette.ink2)
          .textAlign(TextAlign.Center);
      }
      YuyuButton({
        text: preview.code ? pairingText(this.strings.language).lookup : pairingText(this.strings.language).pair,
        palette: this.palette,
        enabledState: preview.canConfirm,
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => {
          // A second tap on the previous action must not accept the newly displayed target.
          if (this.shownReview === preview.id && Date.now() - this.shownAt >= 500) {
            this.store.answerPairingReview(preview.id, true);
          }
        },
      });
      YuyuButton({
        text: this.st().onbCancel,
        palette: this.palette,
        buttonStyle: 'subtle',
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => this.store.answerPairingReview(preview.id, false),
      });
    }
    .width('100%')
    .onAppear((): void => {
      this.shownReview = preview.id;
      this.shownAt = Date.now();
    });
  }

  @Builder
  private DaemonAdd(decisionId: number) {
    Column({ space: 12 }) {
      Text(this.isZh() ? '将这台电脑添加到账号？' : 'Add this computer to your account?')
        .fontSize(this.ts(17))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink);
      Text(this.store.pairing.computerName ?? '')
        .fontSize(this.ts(16))
        .fontColor(this.palette.ink);
      Text(this.addExplanation())
        .fontSize(this.ts(13.5))
        .fontColor(this.palette.ink2)
        .textAlign(TextAlign.Center);
      Text(this.store.pairing.accountLabel ?? '')
        .fontSize(this.ts(14))
        .fontColor(this.palette.ink);
      YuyuButton({
        text: this.isZh() ? '添加' : 'Add',
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => this.store.answerDaemonAdd(decisionId, true),
      });
      YuyuButton({
        text: this.isZh() ? '跳过' : 'Skip',
        buttonStyle: 'subtle',
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => this.store.answerDaemonAdd(decisionId, false),
      });
    }
    .width('100%');
  }

  private memberStatus(member: PairingMemberView): string {
    const text = pairingText(this.strings.language);
    switch (member.phase) {
      case 'connecting': return text.connecting;
      case 'compare': return member.code;
      case 'waiting': return text.waiting;
      case 'saving': return text.saving;
      case 'added': return text.added;
      case 'failed':
        if (member.failure === 'company_relay') return yuyuInstanceCopy(this.strings.language).ownRelayDenied;
        if (member.failure === 'unconfirmed') return text.uncertain;
        if (member.failure === 'storage') return damagedPairingsStrings(this.strings.language).notStored;
        return member.failure === 'rejected' ? text.declined : text.interrupted;
    }
  }

  @Builder
  private GroupVerification() {
    if (this.store.pairing.verificationCode.length === 6) {
      Text(pairingText(this.strings.language).group)
        .fontSize(this.ts(15))
        .fontColor(this.palette.ink);
      Row({ space: 4 }) {
        this.CodeDigitBox(0);
        this.CodeDigitBox(1);
        this.CodeDigitBox(2);
        this.CodeDigitBox(3);
        this.CodeDigitBox(4);
        this.CodeDigitBox(5);
      }
      if (this.store.pairing.members?.some((item: PairingMemberView) => item.phase === 'compare')) {
        YuyuButton({
          text: pairingText(this.strings.language).match, icon: 'check',
          palette: this.palette, textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => { void this.store.confirmPairing(this.store.pairing.verificationCode); },
        });
      }
    }
    Text(pairingText(this.strings.language).compare)
      .fontSize(this.ts(13.5))
      .fontColor(this.palette.ink2)
      .width('100%');
    ForEach(this.store.pairing.members ?? [], (member: PairingMemberView) => {
      Column({ space: 8 }) {
        Text(member.name)
          .fontSize(this.ts(15))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Row({ space: 8 }) {
          if (member.phase === 'compare') {
            Text(member.code)
              .fontSize(20)
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .layoutWeight(1);
          } else {
            Text(this.memberStatus(member))
              .fontSize(this.ts(14))
              .fontColor(member.phase === 'failed' ? this.palette.dangerStrong : this.palette.ink2)
              .layoutWeight(1);
          }
          if (member.phase === 'compare' || member.phase === 'failed') {
            Button(member.phase === 'compare' ? this.st().pairCodesMatch : member.failure === 'unconfirmed'
              ? pairingText(this.strings.language).pairAgain : pairingText(this.strings.language).retry)
              .fontSize(this.ts(13.5))
              .fontColor(this.palette.control)
              .backgroundColor(this.palette.subtle)
              .onClick((): void => {
                if (member.phase === 'compare') void this.store.confirmPairingMember(member.attempt);
                else void this.store.retryPairingMember(member.attempt);
              });
          }
        }
        .width('100%');
      }
      .alignItems(HorizontalAlign.Start)
      .width('100%')
      .padding(12)
      .borderRadius(14)
      .border({ width: 0.5, color: this.palette.line });
    }, (member: PairingMemberView) => `${member.attempt}/${member.phase}/${member.failure}/${this.strings.language}`);
  }

  build() {
    Column({ space: 14 }) {
      // Sheet header
      Row() {
        Column({ space: 3 }) {
          Text(this.store.pairing.kind === 'account' ? this.strings.acctConnect : this.strings.pairTitle)
            .fontSize(this.ts(19))
            .fontWeight(FontWeight.Bold)
            .fontColor(this.palette.ink);
          if (this.store.pairing.kind === 'account' && this.store.pairing.isOwnRelay === true) {
            Row({ space: 5 }) {
              YuyuIcon({ icon: 'relay', iconSize: 13, tint: this.palette.ink3 });
              Text(this.ownRelaySubtitle())
                .fontSize(this.ts(12.5))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .alignItems(VerticalAlign.Center);
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        Stack({ alignContent: Alignment.Center }) {
          YuyuIcon({ icon: 'close', iconSize: 16, tint: this.palette.ink2 });
        }
        .width(34)
        .height(34)
        .borderRadius(17)
        .backgroundColor(this.palette.subtle)
        .responseRegion({ x: -7, y: -7, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.strings.nsClose)
        .onClick((): void => {
          this.store.closePairingSheet();
        });
      }
      .width('100%');

      Scroll() {
        Column({ space: 14 }) {
          if (this.store.pairing.members !== undefined) {
            this.GroupVerification();
          } else if (this.store.pairing.step === 'review' && this.store.pairing.preview !== undefined) {
            ForEach([this.store.pairing.preview], (preview: PairingPreview) => {
              this.Review(preview);
            }, (preview: PairingPreview): string => String(preview.id));
          } else if (this.store.pairing.step === 'resolving' || this.store.pairing.step === 'preparing') {
            TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 18, reduceMotion: this.store.reduceMotion });
            if (this.store.pairing.step === 'resolving') {
              Text(pairingText(this.strings.language).resolving)
                .fontSize(this.ts(17))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);
              Text(pairingText(this.strings.language).resolvingNote)
                .fontSize(this.ts(13.5))
                .fontColor(this.palette.ink2);
              YuyuButton({
                text: this.st().onbCancel,
                buttonStyle: 'subtle',
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => this.store.closePairingSheet(),
              });
            }
          } else if (this.store.pairing.step === 'daemonAdd') {
            this.DaemonAdd(this.store.pairing.decisionId ?? 0);
          } else if (this.store.pairing.step === 'adding') {
            TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 18, reduceMotion: this.store.reduceMotion });
            Text(this.isZh() ? '正在检查电脑登录状态…' : 'Checking computer sign-in…')
              .fontSize(this.ts(14))
              .fontColor(this.palette.ink2);
          } else if (this.store.pairing.step === 'connecting') {
            Column({ space: 14 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'computer', iconSize: 24, tint: this.palette.ink });
              }
              .width(56)
              .height(56)
              .borderRadius(28)
              .backgroundColor(this.palette.subtle);

              Text(this.st().pairConfirmTitle)
                .fontSize(this.ts(17))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);

              Text(this.st().pairConfirmDetailConnecting)
                .fontSize(this.ts(13.5))
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center);

              Row({ space: 8 }) {
                TurnDots({
                  phase: 'chase',
                  color: this.palette.ink3,
                  dotGridSize: 16,
                  reduceMotion: this.store.reduceMotion,
                });
                Text(this.st().pairConnectingComputer)
                  .fontSize(this.ts(13.5))
                  .fontColor(this.palette.ink3);
              }
              .margin({ top: 4 });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Center)
            .padding({ top: 10, bottom: 10 });
          } else if (this.store.pairing.step === 'verifying') {
            Column({ space: 12 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'computer', iconSize: 22, tint: this.palette.ink });
              }
              .width(52)
              .height(52)
              .borderRadius(26)
              .backgroundColor(this.palette.subtle);

              Text(this.st().pairConfirmTitle)
                .fontSize(this.ts(17))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);

              Text(this.st().pairConfirmDetailCode)
                .fontSize(this.ts(13.5))
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center);

              // Spaced 3+3 verification code tiles (g13-system/confirm.html)
              Row({ space: 6 }) {
                this.CodeDigitBox(0);
                this.CodeDigitBox(1);
                this.CodeDigitBox(2);
                Row().width(10);
                this.CodeDigitBox(3);
                this.CodeDigitBox(4);
                this.CodeDigitBox(5);
              }
              .justifyContent(FlexAlign.Center)
              .padding({ top: 6, bottom: 4 });

              Text(this.st().pairConfirmWarning)
                .fontSize(this.ts(12.5))
                .fontColor(this.palette.ink3)
                .textAlign(TextAlign.Center);

              if (
                this.store.pairing.kind === 'account' &&
                (this.store.pairing.targetPlatform ?? '').toLowerCase().includes('linux')
              ) {
                Text(this.strings.pairDiscoveryDaemonHint)
                  .fontSize(this.ts(12.5))
                  .fontColor(this.palette.ink3)
                  .textAlign(TextAlign.Center);
              }

              Row({ space: 8 }) {
                TurnDots({
                  phase: 'think',
                  color: this.palette.ink3,
                  dotGridSize: 15,
                  reduceMotion: this.store.reduceMotion,
                });
                Text(this.st().pairWaitingComputer)
                  .fontSize(this.ts(13.5))
                  .fontColor(this.palette.ink2);
              }
              .margin({ top: 2 });

              // Connection & encryption facts (g13-system/confirm.html)
              Column({ space: 2 }) {
                this.FactLine('phone', this.st().pairFactThisDevice, this.deviceLabel());
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                this.FactLine('relay', this.st().pairFactConnection, this.connectionFactLabel());
                Divider().color(this.palette.lineSubtle).strokeWidth(0.5);
                this.FactLine('lock', this.st().pairFactEncryption, this.st().pairFactEndToEnd);
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 6, bottom: 6 })
              .backgroundColor(this.palette.subtle)
              .borderRadius(14);

              Row({ space: 10 }) {
                Column() {
                  YuyuButton({
                    text: this.st().onbCancel,
                    buttonStyle: 'subtle',
                    palette: this.palette,
                    textSizeIndex: this.store.textSizeIndex,
                    onTap: (): void => this.store.closePairingSheet(),
                  });
                }
                .layoutWeight(1);

                if (this.store.pairing.matched === true) {
                  Row() {
                    TurnDots({
                      phase: 'chase',
                      color: this.palette.ink3,
                      dotGridSize: 18,
                      reduceMotion: this.store.reduceMotion,
                    });
                  }
                  .justifyContent(FlexAlign.Center)
                  .layoutWeight(1);
                } else {
                  Column() {
                    YuyuButton({
                      text: this.st().pairCodesMatch,
                      icon: 'check',
                      palette: this.palette,
                      textSizeIndex: this.store.textSizeIndex,
                      onTap: (): void => { void this.store.confirmPairing(); },
                    });
                  }
                  .layoutWeight(1);
                }
              }
              .width('100%')
              .margin({ top: 4 });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Center)
            .padding({ top: 6, bottom: 6 });
          } else if (this.store.pairing.step === 'paired') {
            Column({ space: 12 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'check', iconSize: 26, tint: this.palette.ok });
              }
              .width(56)
              .height(56)
              .borderRadius(28)
              .backgroundColor(this.palette.successTint);

              Text(this.st().pairAddedTitle)
                .fontSize(this.ts(18))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink);

              Text(this.store.pairing.failure.length > 0 ? this.addFailure() : this.st().pairAddedOneWayNote)
                .fontSize(this.ts(13))
                .fontColor(this.palette.ink3)
                .textAlign(TextAlign.Center);

              if (this.store.pairing.failure === 'device_conflict' || this.store.pairing.failure === 'device_limit') {
                YuyuButton({
                  text: this.st().onbManageDevices,
                  icon: 'external',
                  buttonStyle: 'subtle',
                  palette: this.palette,
                  textSizeIndex: this.store.textSizeIndex,
                  onTap: (): void => {
                    void openAccountDevices(this.getUIContext().getHostContext(), this.isZh()).catch((): void => {});
                  },
                });
              }
              YuyuButton({
                text: this.st().onbDone,
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => this.store.closePairingSheet(),
              });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Center)
            .padding({ top: 10, bottom: 8 });
          } else if (this.store.pairing.step === 'error' && this.store.pairing.failure === 'unconfirmed') {
            Text(pairingText(this.strings.language).uncertain)
              .fontSize(this.ts(15))
              .fontColor(this.palette.ink);
            YuyuButton({
              text: pairingText(this.strings.language).pairAgain,
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
              onTap: (): void => {
                if (this.store.pairing.kind === 'link') {
                  this.changeInput('');
                  this.store.openPairingSheet();
                } else if (this.store.pairing.retryAttempt !== undefined) {
                  void this.store.retryPairingMember(this.store.pairing.retryAttempt);
                }
              },
            });
          } else if (this.store.pairing.kind === 'account') {
            Column({ space: 12 }) {
              Stack({ alignContent: Alignment.Center }) {
                YuyuIcon({ icon: 'wifi-off', iconSize: 24, tint: this.palette.warning });
              }
              .width(54)
              .height(54)
              .borderRadius(27)
              .backgroundColor(this.palette.warningTint);

              Text(this.failureBadge())
                .fontSize(this.ts(12))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.warning)
                .padding({ left: 10, right: 10, top: 4, bottom: 4 })
                .backgroundColor(this.palette.warningTint)
                .borderRadius(999);

              Text(this.failureHeadline())
                .fontSize(this.ts(17))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink)
                .textAlign(TextAlign.Center);

              Text(this.failureText())
                .fontSize(this.ts(13.5))
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center);

              if (this.store.pairing.failure === 'device_limit') {
                YuyuButton({
                  text: this.st().onbManageDevices,
                  icon: 'external',
                  palette: this.palette,
                  textSizeIndex: this.store.textSizeIndex,
                  onTap: (): void => {
                    void openAccountDevices(this.getUIContext().getHostContext(), this.isZh()).catch((): void => {});
                  },
                });
              } else if (this.store.pairing.retryAttempt !== undefined) {
                YuyuButton({
                  text: pairingText(this.strings.language).retry,
                  palette: this.palette,
                  textSizeIndex: this.store.textSizeIndex,
                  onTap: (): void => {
                    const attempt = this.store.pairing.retryAttempt;
                    if (attempt !== undefined) void this.store.retryPairingMember(attempt);
                  },
                });
              }

              YuyuButton({
                text: this.st().onbCancel,
                buttonStyle: 'subtle',
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => this.store.closePairingSheet(),
              });
            }
            .width('100%')
            .alignItems(HorizontalAlign.Center)
            .padding({ top: 8, bottom: 8 });
          } else {
            // Path capsule (`Settings › Remote access › Add device`, g13-system/scanner.html)
            Row({ space: 6 }) {
              YuyuIcon({ icon: 'computer', iconSize: 14, tint: this.palette.ink3 });
              Text(this.st().pairPathHint)
                .fontSize(this.ts(12.5))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink2)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
            .padding({ left: 12, right: 12, top: 7, bottom: 7 })
            .backgroundColor(this.palette.subtle)
            .borderRadius(999);

            if (canScanQr()) {
              YuyuButton({
                text: this.strings.pairScanQr,
                icon: 'scan',
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => {
                  void this.launchQrScanner();
                },
              });
            }

            if (this.scanError.length > 0) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'camera', iconSize: 15, tint: this.palette.dangerStrong });
                Text(this.scanError)
                  .fontSize(this.ts(12.5))
                  .fontColor(this.palette.dangerStrong)
                  .layoutWeight(1);
              }
              .width('100%')
              .padding(10)
              .backgroundColor(this.palette.dangerTint)
              .borderRadius(12)
              .border({ width: 0.5, color: this.palette.dangerBorder })
              .alignItems(VerticalAlign.Top);
            }

            Row() {
              Text(this.strings.pairPasteLink)
                .fontSize(this.ts(13))
                .fontColor(this.palette.ink3)
                .layoutWeight(1);
              PasteButton({ text: PasteDescription.PASTE, buttonType: ButtonType.Normal })
                .fontSize(this.ts(12.5))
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
            .width('100%')
            .alignItems(VerticalAlign.Center);

            TextInput({ placeholder: this.strings.pairLinkPlaceholder, text: this.linkInput })
              .height(46)
              .fontFamily(MONO_FONT_FAMILY)
              .fontSize(this.ts(13.5))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .caretColor(this.palette.control)
              .backgroundColor(this.palette.subtle)
              .borderRadius(12)
              .padding({ left: 12, right: 12 })
              .onChange((val: string) => {
                this.inputRevision++;
                this.changeInput(val);
              });

            if (this.store.pairing.step === 'error') {
              Column({ space: 6 }) {
                Row({ space: 6 }) {
                  YuyuIcon({ icon: 'alert', iconSize: 15, tint: this.palette.dangerStrong });
                  Text(this.failureHeadline())
                    .fontSize(this.ts(13.5))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.dangerStrong);
                }
                Text(this.failureText())
                  .fontSize(this.ts(12.5))
                  .fontColor(this.palette.ink2);
                if (this.store.pairing.errorMessage !== 'invalid_link' &&
                  this.store.pairing.errorMessage !== 'code_not_found' &&
                  this.store.pairing.errorMessage !== 'rate_limited') {
                  Text(`• ${this.st().pairFailBulletLan}\n• ${this.st().pairFailBulletRemoteOff}`)
                    .fontSize(this.ts(12.5))
                    .lineHeight(this.ts(18))
                    .fontColor(this.palette.ink3);
                }
              }
              .width('100%')
              .padding(12)
              .backgroundColor(this.palette.dangerTint)
              .borderRadius(12)
              .border({ width: 0.5, color: this.palette.dangerBorder })
              .alignItems(HorizontalAlign.Start);
            }

            YuyuButton({
              text: this.store.pairing.step === 'error' ? this.st().onbTryAgain : this.strings.pairConnect,
              buttonStyle: 'inkFill',
              enabledState: this.linkInput.trim().length > 0,
              palette: this.palette,
              textSizeIndex: this.store.textSizeIndex,
              onTap: (): void => {
                void this.submitInput();
              },
            });

            Divider()
              .color(this.palette.lineSubtle)
              .strokeWidth(0.5);

            OwnRelayDiscoveryCard({
              store: this.store,
              palette: this.palette,
              strings: this.strings,
              compact: true,
              onSaved: (): void => {
                this.store.closePairingSheet();
              },
            });
          }
        }
        .width('100%');
      }
      .width('100%')
      .constraintSize({ maxHeight: this.isWideSheet() ? '76%' : '80%' })
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.Spring);
    }
    .width('100%')
    .constraintSize({ maxWidth: this.isWideSheet() ? 520 : '100%' })
    .margin(this.isWideSheet() ? { bottom: Math.max(24, this.bottomInset + 16), left: 20, right: 20 } : 0)
    .padding({
      left: 20,
      right: 20,
      top: 20,
      bottom: this.isWideSheet() ? 20 : 20 + this.bottomInset,
    })
    .backgroundColor(this.palette.card)
    .borderRadius(this.isWideSheet() ? 24 : { topLeft: 24, topRight: 24 })
    .border({ width: 0.5, color: this.palette.line })
    .shadow({ radius: 28, color: '#38000000', offsetY: -4 });
  }
}
