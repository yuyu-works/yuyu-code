import type { common } from '@kit.AbilityKit';
import { AccountError, makePhoneReport, validReportId } from '@yuyu/kit';
import type { AccountViewState, PhoneReport } from '@yuyu/kit';
import { reportServiceAllowed } from '../pages/HostReportPage';
import { ACCOUNT_STATE_KEY, accountScopeKey, accountSession } from '../state/AccountState';
import type { AppStore } from '../state/AppStore';
import { getAppVersionName } from '../state/AppVersion';
import { crashReports, EXIT_KEEP_MS } from '../state/CrashReportStore';
import type { ExitDraft } from '../state/CrashReportStore';
import { INSTANCE_STATE_KEY } from '../state/InstanceStore';
import type { InstanceViewSnapshot } from '../state/InstanceStore';
import { savePhoneReport } from '../state/PhoneReportFiles';
import { emptySecuritySnapshot, SECURITY_LOCK_STATE_KEY, securityLock } from '../state/SecurityLockStore';
import type { SecurityLockSnapshot } from '../state/SecurityLockStore';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import type { ThemePalette } from '../theme/Palette';
import type { AppLanguage } from '../theme/Strings';
import { scaledFont } from '../theme/Typography';
import { exitReportWords, formatReportSubmitError, phoneReportWords } from '../yuyu/YuyuReportText';
import type { ExitReportWords } from '../yuyu/YuyuReportText';

function reason(draft: ExitDraft, words: ExitReportWords): string {
  return draft.kind === 'crash' ? words.crash : draft.kind === 'freeze' ? words.freeze : words.script;
}

function summary(draft: ExitDraft, words: ExitReportWords): string {
  const lines = [
    reason(draft, words) + (draft.detail ? ' · ' + draft.detail : ''),
    (draft.estimated ? words.reopened : words.exit) + ' · ' + new Date(draft.at).toISOString(),
    draft.api > 0 ? 'HarmonyOS API ' + draft.api.toString() : 'HarmonyOS',
  ];
  if (draft.version) lines.push(words.version + ' · ' + draft.version);
  return lines.join('\n');
}

@Component
export struct CrashReportCard {
  @ObjectLink store: AppStore;
  @Prop language: AppLanguage = 'en';
  @Prop palette: ThemePalette;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('contextChanged') account: AccountViewState | undefined = undefined;
  @StorageProp(INSTANCE_STATE_KEY) @Watch('contextChanged') instance: InstanceViewSnapshot | undefined = undefined;
  @StorageProp(SECURITY_LOCK_STATE_KEY) @Watch('contextChanged') security: SecurityLockSnapshot = emptySecuritySnapshot();
  @State drafts: ExitDraft[] = [];
  @State preview: PhoneReport | null = null;
  @State assistantAvailable: boolean = false;
  @State assistantConsent: boolean = false;
  @State confirming: boolean = false;
  @State checkFeedback: boolean = false;
  @State busy: boolean = false;
  @State message: string = '';
  @State receipt: string = '';
  private selected: string = '';
  private scope: string = '';
  private generation: number = -1;
  private locks: number = -1;
  private visible: boolean = false;
  private expiry: number = -1;
  private stopWatching?: () => void;

  aboutToAppear(): void {
    this.visible = true;
    this.stopWatching?.();
    this.stopWatching = crashReports.onSendChanged((id: string): void => this.syncSend(id));
    this.refresh();
  }

  aboutToDisappear(): void {
    this.stopWatching?.();
    this.stopWatching = undefined;
    this.visible = false;
    this.refresh();
  }

  private contextChanged(): void {
    if (!this.current() || (this.drafts.length === 0 && !this.receipt)) this.refresh();
  }

  private current(): boolean {
    return this.visible && !this.security.locked && !securityLock.isLocked &&
      this.locks === securityLock.lockCount && this.scope === accountScopeKey() &&
      this.generation === accountSession.sessionGeneration;
  }

  private refresh(): void {
    clearTimeout(this.expiry);
    this.scope = accountScopeKey();
    this.generation = accountSession.sessionGeneration;
    this.locks = securityLock.lockCount;
    this.selected = '';
    this.confirming = false;
    this.checkFeedback = false;
    this.assistantAvailable = false;
    this.assistantConsent = false;
    this.preview = null;
    this.message = '';
    this.receipt = '';
    this.busy = false;
    this.drafts = this.current() ? crashReports.list() : [];
    if (this.drafts.length > 0) {
      const end = this.drafts[this.drafts.length - 1].at + EXIT_KEEP_MS;
      this.expiry = setTimeout((): void => this.refresh(), Math.max(1, end - Date.now()));
    }
  }

  private syncSend(id: string): void {
    if (!this.current() || !this.drafts.some((draft: ExitDraft): boolean => draft.id === id)) return;
    this.drafts = crashReports.list();
    if (this.selected !== id) return;
    const draft = this.drafts.find((item: ExitDraft): boolean => item.id === id);
    if (!draft) {
      this.refresh();
      return;
    }
    this.confirming = false;
    this.busy = crashReports.isSending(id);
    this.checkFeedback = !this.busy && draft.checkFeedback;
  }

  private canSend(): boolean {
    return this.current() && this.account?.status === 'signedIn' && accountSession.state.status === 'signedIn' &&
      reportServiceAllowed(this.store, this.instance);
  }

  private words(): ExitReportWords {
    return exitReportWords(this.language);
  }

  private openDraft(draft: ExitDraft): void {
    if (!this.current() || this.busy || this.preview !== null) return;
    // This bundle is the complete preview. Never borrow photos, logs or text from the manual form.
    const phone = makePhoneReport(summary(draft, this.words()), '', []);
    if (!crashReports.markSeen(draft.id)) {
      this.message = this.words().storage;
      return;
    }
    this.selected = draft.id;
    this.preview = phone;
    void this.checkAssistant(this.preview);
    this.busy = crashReports.isSending(draft.id);
    this.checkFeedback = !this.busy && draft.checkFeedback;
    this.message = '';
    this.receipt = '';
  }

  private async checkAssistant(phone: PhoneReport): Promise<void> {
    const allowed = (): boolean => phone === this.preview && this.canSend();
    if (!allowed()) return;
    const supported = await accountSession.supportsReportAssistant(allowed);
    if (allowed()) this.assistantAvailable = supported;
  }

  private remove(): void {
    if (!this.confirming || !this.current() || this.busy) return;
    if (crashReports.remove(this.selected)) this.refresh();
    else this.message = this.words().storage;
  }

  private checked(): void {
    if (!this.current() || this.busy || !this.checkFeedback) return;
    if (crashReports.checked(this.selected)) {
      this.assistantConsent = false;
      this.checkFeedback = false;
      this.message = '';
    } else this.message = this.words().storage;
  }

  private async save(): Promise<void> {
    if (!this.current() || this.busy || this.preview === null) return;
    const phone = this.preview;
    const current = (): boolean => this.current() && phone === this.preview;
    this.busy = true;
    this.message = '';
    try {
      const saved = await savePhoneReport(this.getUIContext().getHostContext() as common.UIAbilityContext,
        phone.bytes, current);
      if (current() && saved) this.message = phoneReportWords(this.language).saved;
    } catch {
      if (current()) this.message = phoneReportWords(this.language).saveFailed;
    } finally {
      if (current()) this.busy = false;
    }
  }

  private async send(): Promise<void> {
    if (!this.canSend() || this.checkFeedback || this.busy || this.preview === null) return;
    const id = this.selected;
    const phone = this.preview;
    const allowed = (): boolean => phone === this.preview && this.canSend();
    const submissionId = this.assistantAvailable ? crashReports.submissionId(id, phone.description) : '';
    if ((this.assistantAvailable && !submissionId) || !crashReports.beginSend(id)) {
      this.message = this.words().storage;
      return;
    }
    this.busy = true;
    this.message = '';
    try {
      const receipt = await accountSession.submitReport(phone, getAppVersionName(), '', allowed,
        this.assistantAvailable && this.assistantConsent, submissionId);
      if (!validReportId(receipt)) throw new AccountError('report_unconfirmed');
      const showReceipt = this.current() && phone === this.preview;
      crashReports.finishSend(id, 'received');
      if (showReceipt) this.receipt = receipt;
    } catch (err) {
      const refused = err instanceof AccountError && ['report_quota_exceeded', 'report_too_large', 'reports_full',
        'rate_limited', 'invalid_request', 'policy_blocked'].includes(err.code);
      crashReports.finishSend(id, refused ? 'refused' : 'unknown');
      if (!this.current() || phone !== this.preview) return;
      if (refused) this.message = formatReportSubmitError(err, this.language, this.words().failed);
    }
  }

  @Builder
  private Preview() {
    if (this.preview !== null) {
      Text(this.preview.description)
        .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
      Column({ space: 10 }) {
        if (this.confirming) {
          Button(this.words().confirm).width('100%').height(44).borderRadius(12)
            .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.subtle)
            .onClick((): void => this.remove())
          Button(this.words().cancel).width('100%').height(44).borderRadius(12)
            .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
            .onClick((): void => { this.confirming = false; })
        } else {
          Button(phoneReportWords(this.language).save).width('100%').height(44).borderRadius(12)
            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
            .onClick((): void => { void this.save(); })
          if (this.busy && crashReports.isSending(this.selected)) {
            Text(this.words().sending)
              .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
          } else if (this.checkFeedback) {
            Text(phoneReportWords(this.language).uncertain)
              .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink)
            Button(phoneReportWords(this.language).feedbackChecked).width('100%').height(44).borderRadius(12)
              .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
              .onClick((): void => this.checked())
          } else if (this.canSend()) {
            if (this.assistantAvailable) {
              Row({ space: 8 }) {
                Text(phoneReportWords(this.language).assistant)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1)
                Toggle({ type: ToggleType.Switch, isOn: this.assistantConsent })
                  .accessibilityText(phoneReportWords(this.language).assistant)
                  .selectedColor(this.palette.switchOn)
                  .onChange((on: boolean): void => { this.assistantConsent = on; })
              }.width('100%')
              Text(phoneReportWords(this.language).assistantHint)
                .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
            }
            Text(phoneReportWords(this.language).destination)
              .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
            Button(hostAdminStrings(this.language).reportSendAction).width('100%').height(44).borderRadius(12)
              .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
              .onClick((): void => { void this.send(); })
          } else {
            Text(phoneReportWords(this.language).localOnly)
              .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
          }
          Row({ space: 8 }) {
            Button(this.words().back).layoutWeight(1).height(44).borderRadius(12)
              .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
              .onClick((): void => this.refresh())
            Button(this.words().remove).layoutWeight(1).height(44).borderRadius(12)
              .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.subtle)
              .onClick((): void => { this.confirming = true; })
          }.width('100%')
        }
      }.enabled(!this.busy).width('100%')
    }
  }

  build() {
    if (!this.security.locked && this.current() && (this.drafts.length > 0 || this.receipt.length > 0)) {
      Column({ space: 10 }) {
        if (this.receipt.length > 0) {
          Text(hostAdminStrings(this.language).reportSentTitle + ' · ' + this.receipt)
            .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink)
        }
        if (this.drafts.length > 0) {
          Text(this.words().title)
            .fontSize(scaledFont(16, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink)
          Text(this.words().about)
            .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
          if (this.preview !== null) {
            this.Preview()
          } else {
            ForEach(this.drafts, (draft: ExitDraft) => {
              Row({ space: 8 }) {
                Column({ space: 4 }) {
                  Text(reason(draft, this.words()))
                    .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink)
                  Text(new Date(draft.at).toLocaleString(this.language))
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink2)
                }.alignItems(HorizontalAlign.Start).layoutWeight(1)
                if (!draft.seen) {
                  Text(this.words().unread)
                    .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.control)
                }
              }.width('100%').padding({ top: 8, bottom: 8 })
              .onClick((): void => this.openDraft(draft))
            }, (draft: ExitDraft): string => draft.id + String(draft.seen) + String(draft.checkFeedback))
          }
        }
        if (this.message.length > 0) {
          Text(this.message).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink)
        }
      }
      .alignItems(HorizontalAlign.Start).padding(14).borderRadius(14)
      .backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.line }).width('100%')
    }
  }
}
