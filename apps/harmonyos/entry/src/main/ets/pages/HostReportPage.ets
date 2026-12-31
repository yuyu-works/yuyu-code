import { util } from '@kit.ArkTS';
import type { common } from '@kit.AbilityKit';
import { pasteboard } from '@kit.BasicServicesKit';
import {
  ACCOUNT_ORIGIN, AccountError, formatDiskBytes, IOS_PARITY_UI, isOutboundUrlAllowed, makePhoneReport, OFFICIAL_INSTANCE_ID,
  REPORT_MAX_SHOTS, REPORT_PATH, safeReportText, sameReportOwner, validReportId,
} from '@yuyu/kit';
import type {
  AccountViewState,
  PhoneReport,
  ReportOwner,
  DeviceReport,
  DeviceReportFile,
  HostSummary,
  RecordedSpan,
  ReportExtra,
  ReportRange,
  ReportRangeKind,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import type { ThemePalette } from '../theme/Palette';
import { accountScopeKey, accountSession, ACCOUNT_STATE_KEY } from '../state/AccountState';
import { instanceStore, INSTANCE_STATE_KEY } from '../state/InstanceStore';
import type { InstanceViewSnapshot } from '../state/InstanceStore';
import { getAppVersionName } from '../state/AppVersion';
import { maskReportShot, pickReportShots, savePhoneReport } from '../state/PhoneReportFiles';
import type { ReportShot } from '../state/PhoneReportFiles';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { formatReportSubmitError, phoneReportWords } from '../yuyu/YuyuReportText';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { HostIcon } from '../components/HostIcon';
import { YuyuIcon } from '../components/YuyuIcon';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import type { PhoneReportWords } from '../yuyu/YuyuReportText';
import { YuyuReportRange } from '../yuyu/parity/YuyuReportRange';
import { settingsGuard } from '../yuyu/parity/YuyuSettingsGuard';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

interface ComputerBundle {
  hostId: string;
  name: string;
  pairing: string;
  report: DeviceReport;
  receipt: string;
}

interface ReportSubmission {
  computer: ComputerBundle | null;
  receipt: string;
  checkFeedback: boolean;
  errorText: string;
  finish?: () => void;
}

interface ReportDraft {
  owner: ReportOwner;
  hostId: string;
  selectedHostId: string;
  description: string;
  rangeKind: ReportRangeKind;
  phoneRangeKind?: ReportRangeKind;
  previewAt?: number;
  extras: ReportExtra;
  extrasPairing?: string;
  includeLog: boolean;
  includeComputer: boolean;
  shots: ReportShot[];
  approved: ReportShot[];
  checking: number;
  candidate: string;
  draftGuard?: () => boolean;
  previewGuard?: () => boolean;
  draftError: string;
  phone: PhoneReport | null;
  computer: ComputerBundle | null;
  keptForPairing?: string | null;
  checkFeedback: boolean;
  saved: boolean;
  errorText: string;
  pending?: ReportSubmission;
}

interface ReportReceipt {
  owner: ReportOwner;
  hostId: string;
  id: string;
  computerReceipt: string;
}

// A covered route holds either an unfinished draft or just its confirmation.
export interface ReportRoute {
  reportDraft?: ReportDraft;
  reportReceipt?: ReportReceipt;
}

export function reportServiceAllowed(store: AppStore, instanceState: InstanceViewSnapshot | undefined): boolean {
  if (instanceState !== undefined && (!instanceState.initialized || instanceState.gate !== '' ||
    instanceState.activeId !== OFFICIAL_INSTANCE_ID)) return false;
  const scope = accountScopeKey();
  if (instanceStore.activeScopeKey() !== scope || scope !== OFFICIAL_INSTANCE_ID) return false;
  const policy = instanceStore.activePolicy();
  if (policy.mode !== 'hosted' || policy.instanceId !== OFFICIAL_INSTANCE_ID ||
    policy.origin !== ACCOUNT_ORIGIN || policy.isPrivateInstance || policy.policyBlocked || policy.onboardingPending ||
    !policy.allowCloudSync || !policy.allowPublicSharing || !policy.allowOfficialAccount ||
    !isOutboundUrlAllowed(policy.origin + REPORT_PATH, 'account_api', policy).allowed) return false;
  // A summary defaults to enabled. Only an explicit setting can authorize a report,
  // and switching to phone-only must not bypass another computer's cloud prohibition.
  return store.hosts.every((h: HostSummary): boolean =>
    store.cloudEnabledByHost[h.id] === true && h.cloudEnabled !== false);
}

@Component
export struct HostReportPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop recordedFrom: number = 0;
  @Prop recordedTo: number = 0;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  reportRoute: () => ReportRoute | undefined = () => undefined;

  @State description: string = '';
  @State rangeKind: ReportRangeKind = IOS_PARITY_UI ? 'today' : 'hour';
  @State private phoneRangeKind: ReportRangeKind = 'hour';
  @State private previewAt: number = 0;
  @State private extrasPairing: string = '';
  @State extraTitles: boolean = !IOS_PARITY_UI;
  @State extraMessages: boolean = false;
  @State extraVerbose: boolean = !IOS_PARITY_UI;
  @State extraDumps: boolean = !IOS_PARITY_UI;
  @State building: boolean = false;
  @State sending: boolean = false;
  @State private computer: ComputerBundle | null = null;
  @State private keptForPairing: string | null = null;
  @State submitted: ReportReceipt | null = null;
  @State errorText: string = '';
  @State selectedHostId: string = '';

  @State phone: PhoneReport | null = null;
  @State includeLog: boolean = true;
  @State includeComputer: boolean = false;
  @State shots: ReportShot[] = [];
  @State checking: number = -1;
  @State processing: boolean = false;
  @State saved: boolean = false;
  @State candidate: string = '';
  @State draftError: string = '';
  @State drafting: boolean = false;
  @State assistantAvailable: boolean = false;
  @State assistantConsent: boolean = false;
  @State checkFeedback: boolean = false;
  @State closed: boolean = false;
  @StorageProp(ACCOUNT_STATE_KEY) @Watch('checkOwner') accountState: AccountViewState | undefined = undefined;
  @StorageProp(INSTANCE_STATE_KEY) @Watch('checkOwner') instanceState: InstanceViewSnapshot | undefined = undefined;
  private owner: ReportOwner = { scope: '', generation: -1 };
  private revision: number = 0;
  private draftRevision: number = 0;
  private draftGuard?: () => boolean;
  private previewGuard?: () => boolean;
  private approved: ReportShot[] = [];
  private pending: ReportSubmission | undefined = undefined;
  private imageHeight: number = 0;

  aboutToAppear(): void {
    this.owner = this.currentOwner();
    const route = this.reportRoute();
    const draft = route?.reportDraft;
    const receipt = route?.reportReceipt;
    if (route) {
      route.reportDraft = undefined;
      route.reportReceipt = undefined;
    }
    if (receipt && receipt.hostId === this.hostId && sameReportOwner(receipt.owner, this.owner)) {
      this.finishSubmission(receipt.id, receipt.computerReceipt);
      return;
    }
    if (draft && draft.hostId === this.hostId && sameReportOwner(draft.owner, this.owner)) {
      this.selectedHostId = draft.selectedHostId;
      this.description = draft.description;
      this.rangeKind = draft.rangeKind;
      if (IOS_PARITY_UI) {
        this.phoneRangeKind = draft.phoneRangeKind ?? 'hour';
        this.extrasPairing = draft.extrasPairing ?? '';
        this.previewAt = draft.previewAt ?? 0;
        this.draftGuard = draft.draftGuard;
        this.previewGuard = draft.previewGuard;
        this.keptForPairing = draft.keptForPairing ?? null;
      }
      this.extraTitles = draft.extras.titles;
      this.extraMessages = draft.extras.messages;
      this.extraVerbose = draft.extras.verbose;
      this.extraDumps = draft.extras.dumps;
      this.includeLog = draft.includeLog;
      this.includeComputer = draft.includeComputer;
      this.shots = draft.shots;
      this.approved = draft.approved;
      this.checking = draft.checking;
      this.candidate = !IOS_PARITY_UI || this.draftGuard?.() ? draft.candidate : '';
      this.draftError = draft.draftError;
      this.phone = draft.phone;
      this.computer = draft.computer;
      this.checkFeedback = draft.checkFeedback;
      this.saved = draft.saved;
      this.errorText = draft.errorText;
      if (this.phone !== null) void this.checkAssistant();
      const pending = draft.pending;
      if (pending) {
        const revision = this.revision;
        this.pending = pending;
        this.sending = true;
        pending.finish = (): void => {
          this.pending = undefined;
          this.sending = false;
          if (!this.current() || revision !== this.revision) return;
          this.computer = pending.computer;
          this.checkFeedback = pending.checkFeedback;
          this.errorText = pending.errorText;
          if (pending.receipt) this.finishSubmission(pending.receipt, this.computerReceipt());
        };
      }
      return;
    }
    if (this.hasRecordedSpan()) {
      this.rangeKind = 'span';
      if (IOS_PARITY_UI) this.phoneRangeKind = 'span';
    }
    if (this.hostId.length > 0) {
      if (this.store.isHostConnected(this.hostId)) {
        this.selectedHostId = this.hostId;
        this.includeComputer = !IOS_PARITY_UI && this.mayContactHost();
      }
    } else {
      const online = this.onlineHosts();
      const preferred = IOS_PARITY_UI ? online.find(h => h.id === this.store.selectedHostId) : undefined;
      this.selectedHostId = preferred?.id ?? online[0]?.id ?? '';
    }
  }

  aboutToDisappear(): void {
    const route = !this.closed && sameReportOwner(this.owner, this.currentOwner()) ? this.reportRoute() : undefined;
    const pending = this.pending;
    if (pending) pending.finish = undefined;
    if (route && this.submitted !== null) {
      route.reportDraft = undefined;
      route.reportReceipt = this.submitted;
    } else if (route) {
      const savedDraft: ReportDraft = {
        owner: this.owner, hostId: this.hostId, selectedHostId: this.selectedHostId,
        description: this.description, rangeKind: this.rangeKind, extras: this.selectedExtras(),
        includeLog: this.includeLog, includeComputer: this.includeComputer,
        shots: this.shots.slice(), approved: this.approved.slice(), checking: this.checking,
        candidate: this.candidate, draftError: this.draftError,
        phone: this.phone, computer: this.computer,
        checkFeedback: this.checkFeedback, saved: this.saved, errorText: this.errorText, pending,
      };
      if (IOS_PARITY_UI) {
        savedDraft.phoneRangeKind = this.phoneRangeKind;
        savedDraft.extrasPairing = this.extrasPairing;
        savedDraft.previewAt = this.previewAt;
        savedDraft.draftGuard = this.draftGuard;
        savedDraft.previewGuard = this.previewGuard;
        savedDraft.keptForPairing = this.keptForPairing;
      }
      route.reportDraft = savedDraft;
      // A late receipt still belongs to the bundle sent before this route was covered.
      if (pending) {
        pending.finish = (): void => {
          const draft = route.reportDraft;
          if (!draft || draft.pending !== pending) return;
          if (pending.receipt) {
            route.reportReceipt = {
              owner: draft.owner, hostId: draft.hostId, id: pending.receipt,
              computerReceipt: pending.computer?.receipt ?? '',
            };
            route.reportDraft = undefined;
            return;
          }
          draft.pending = undefined;
          draft.computer = pending.computer;
          draft.checkFeedback = pending.checkFeedback;
          draft.errorText = pending.errorText;
        };
      }
    }
    this.discard();
  }

  private discard(): void {
    this.closed = true;
    this.invalidate();
    this.checkFeedback = false;
    this.draftRevision++;
    this.description = '';
    this.draftError = '';
    this.candidate = '';
    this.shots = [];
    this.approved = [];
    this.checking = -1;
    this.submitted = null;
  }

  private currentOwner(): ReportOwner {
    return { scope: accountScopeKey(), generation: accountSession.sessionGeneration };
  }

  private checkOwner(): void {
    if (!this.closed && !sameReportOwner(this.owner, this.currentOwner())) this.discard();
  }

  private current(): boolean {
    this.checkOwner();
    return !this.closed;
  }

  private words(): PhoneReportWords {
    return phoneReportWords(this.strings.language);
  }

  private onlineHosts(): HostSummary[] {
    return this.store.hosts.filter((h: HostSummary): boolean => this.store.isHostConnected(h.id));
  }

  private computerLabel(name: string): string {
    // Keep local names distinguishable in the picker without including a network suffix in a report.
    return safeReportText(name.replace(/^([a-z0-9-]+)\.(?:local|localdomain|lan|internal|home\.arpa)$/i, '$1'));
  }

  private hostName(): string {
    return this.computerLabel(this.store.hostById(this.selectedHostId)?.name ?? '');
  }

  private builtReport(): DeviceReport | null {
    return this.computer?.report ?? null;
  }

  private computerReceipt(): string {
    return this.computer?.receipt ?? this.submitted?.computerReceipt ?? '';
  }

  private bundleName(): string {
    return IOS_PARITY_UI && this.computer !== null ? this.computer.name : this.hostName();
  }

  private previousPairing(): boolean {
    const bundle = this.computer;
    return IOS_PARITY_UI && bundle !== null && bundle.receipt.length > 0 &&
      bundle.pairing !== this.store.hostPairingKey(bundle.hostId);
  }

  private needsReferenceChoice(): boolean {
    return this.previousPairing() && this.keptForPairing !== this.store.hostPairingKey(this.selectedHostId);
  }

  private chooseReference(keep: boolean): void {
    if (this.busy() || !this.current() || !this.previousPairing()) return;
    const valid = this.guard(this.selectedHostId);
    if (!valid()) return;
    if (keep) {
      // Confirm only the link to the original receipt, never a new source for the bundle.
      this.keptForPairing = this.store.hostPairingKey(this.selectedHostId);
      if (this.phone !== null && !this.previewGuard?.()) this.invalidatePhone();
    } else {
      this.includeComputer = false;
      this.invalidate();
    }
  }

  private selectHost(id: string): void {
    if (this.busy() || !this.current() || this.selectedHostId === id) return;
    this.invalidate();
    this.selectedHostId = id;
    this.includeComputer = false;
    this.draftError = '';
    this.candidate = '';
    this.draftRevision++;
    this.drafting = false;
  }

  private hasRecordedSpan(): boolean {
    return this.recordedFrom > 0 && this.recordedTo > this.recordedFrom;
  }

  private permitted(): boolean {
    return !this.closed && sameReportOwner(this.owner, this.currentOwner()) &&
      reportServiceAllowed(this.store, this.instanceState);
  }

  private mayContactHost(): boolean {
    return this.permitted() && this.selectedHostId.length > 0 && this.store.isHostConnected(this.selectedHostId);
  }

  private cloudEnabled(): boolean {
    return this.permitted() && accountSession.state.status === 'signedIn' &&
      (this.accountState === undefined || this.accountState.status === 'signedIn') &&
      (!this.includeComputer || (this.computerReceipt().length > 0
        ? this.store.hostById(this.selectedHostId) !== undefined : this.mayContactHost()));
  }

  private busy(): boolean {
    return this.building || this.sending || this.processing;
  }

  private invalidate(): void {
    this.computer = null;
    this.keptForPairing = null;
    this.invalidatePhone();
  }

  private invalidatePhone(): void {
    this.previewGuard = undefined;
    this.previewAt = 0;
    this.assistantAvailable = false;
    this.assistantConsent = false;
    this.revision++;
    this.phone = null;
    if (this.computerReceipt().length === 0) this.computer = null;
    this.errorText = '';
    this.saved = false;
  }

  private guard(id: string): () => boolean {
    if (IOS_PARITY_UI) return settingsGuard(this.store, id);
    return (): boolean => true;
  }

  private async draft(): Promise<void> {
    if (!this.current() || this.drafting || this.busy() || !this.mayContactHost()) return;
    const id = this.selectedHostId;
    const valid = this.guard(id);
    if (!valid()) return;
    if (IOS_PARITY_UI) this.draftGuard = valid;
    const request = ++this.draftRevision;
    const allowed = (): boolean => this.current() && this.draftRevision === request &&
      this.selectedHostId === id && valid() && this.mayContactHost();
    this.candidate = '';
    this.errorText = '';
    this.drafting = true;
    try {
      const reply = await this.store.draftHostProblemReport(id, this.strings.language, this.draftError, allowed);
      if (allowed()) this.candidate = safeReportText(reply);
    } catch {
      // A refusal, timeout or older computer leaves the editor untouched.
    } finally {
      if (this.current() && request === this.draftRevision) {
        this.drafting = false;
        if (this.candidate.length === 0) this.errorText = this.words().noDraft;
      }
    }
  }

  private adoptDraft(): void {
    if (this.busy() || !this.current() || !this.mayContactHost() || this.candidate.length === 0) return;
    if (IOS_PARITY_UI && !this.draftGuard?.()) {
      this.candidate = '';
      this.errorText = this.words().noDraft;
      return;
    }
    this.description = this.description.trim().length > 0 ? this.description + '\n\n' + this.candidate : this.candidate;
    this.candidate = '';
    if (this.previousPairing()) this.invalidatePhone();
    else this.invalidate();
  }

  private async addShots(): Promise<void> {
    if (this.busy() || !this.current() || this.shots.length >= REPORT_MAX_SHOTS) return;
    this.processing = true;
    this.errorText = '';
    try {
      const shots = await pickReportShots(this.getUIContext().getHostContext() as common.UIAbilityContext,
        REPORT_MAX_SHOTS - this.shots.length, (): boolean => this.current());
      if (!this.current() || shots.length === 0) return;
      this.invalidatePhone();
      this.checking = this.shots.length;
      this.shots = this.shots.concat(shots);
    } catch (err) {
      if (this.current()) {
        this.errorText = err instanceof Error && err.message === 'image_too_large' ?
          this.words().photoTooLarge : this.words().photoFailed;
      }
    } finally {
      this.processing = false;
    }
  }

  private reviewShot(index: number): void {
    if (this.busy() || !this.current()) return;
    this.checking = index;
  }

  private async maskShot(stripe: number): Promise<void> {
    if (this.busy() || !this.current() || this.checking < 0) return;
    const index = this.checking;
    this.invalidatePhone();
    this.processing = true;
    this.approved = this.approved.filter((item: ReportShot): boolean => item !== this.shots[index]);
    try {
      const shot = await maskReportShot(this.shots[index], stripe);
      if (this.current()) this.shots = this.shots.map((old: ReportShot, i: number): ReportShot => i === index ? shot : old);
    } catch {
      if (this.current()) {
        this.dropShot(index);
        this.errorText = this.words().maskFailed;
      }
    } finally {
      this.processing = false;
    }
  }

  private confirmShot(): void {
    if (this.busy() || !this.current() || this.checking < 0) return;
    const shot = this.shots[this.checking];
    if (!this.approved.includes(shot)) this.approved.push(shot);
    this.checking = this.shots.findIndex((s: ReportShot): boolean => !this.approved.includes(s));
  }

  private removeShot(index: number): void {
    if (this.busy() || !this.current()) return;
    this.invalidatePhone();
    this.dropShot(index);
  }

  private dropShot(index: number): void {
    this.approved = this.approved.filter((item: ReportShot): boolean => item !== this.shots[index]);
    this.shots = this.shots.filter((_item: ReportShot, i: number): boolean => i !== index);
    this.checking = this.shots.findIndex((s: ReportShot): boolean => !this.approved.includes(s));
  }

  private chooseRange(kind: ReportRangeKind, phone: boolean): void {
    if (!this.current() || this.busy() || (kind === 'span' && !this.hasRecordedSpan())) return;
    if (phone) {
      if (!this.includeLog || this.phoneRangeKind === kind) return;
      this.phoneRangeKind = kind;
      this.invalidatePhone();
    } else {
      if (!this.includeComputer || this.previousPairing() || this.rangeKind === kind) return;
      this.rangeKind = kind;
      this.invalidate();
    }
  }

  private selectedRange(phone: boolean = false): ReportRange {
    const kind = IOS_PARITY_UI && phone ? this.phoneRangeKind : this.rangeKind;
    if (kind === 'span' && this.hasRecordedSpan()) {
      const span: RecordedSpan = { from: this.recordedFrom, to: this.recordedTo };
      return { kind: 'span', from: span.from, to: span.to };
    }
    return { kind: kind === 'twoDays' || kind === 'today' ? kind : 'hour' };
  }

  // An opt-in belongs to one pairing, even if the computer is added again with the same ID.
  private bindExtras(): void {
    if (!IOS_PARITY_UI) return;
    const pairing = this.store.hostPairingKey(this.selectedHostId);
    if (this.extrasPairing === pairing) return;
    this.extrasPairing = pairing;
    this.extraTitles = false;
    this.extraMessages = false;
    this.extraVerbose = false;
    this.extraDumps = false;
  }

  private selectedExtras(): ReportExtra {
    if (IOS_PARITY_UI && (!this.includeComputer || this.extrasPairing !== this.store.hostPairingKey(this.selectedHostId))) {
      return { titles: false, messages: false, verbose: false, dumps: false };
    }
    return {
      titles: this.extraTitles,
      messages: this.extraMessages,
      verbose: this.extraVerbose,
      dumps: this.extraDumps,
    };
  }

  private async checkAssistant(): Promise<void> {
    const revision = this.revision;
    const allowed = (): boolean => revision === this.revision && this.phone !== null && this.cloudEnabled();
    if (!allowed()) return;
    const supported = await accountSession.supportsReportAssistant(allowed);
    if (allowed()) this.assistantAvailable = supported;
  }

  private async buildBundle(): Promise<void> {
    if (this.busy() || !this.current() || this.description.trim().length === 0) return;
    if (this.shots.some((s: ReportShot): boolean => !this.approved.includes(s))) {
      this.errorText = this.words().review;
      return;
    }
    const valid = this.guard(this.includeComputer ? this.selectedHostId : '');
    if (!valid()) return;
    this.invalidatePhone();
    this.building = true;
    const revision = this.revision;
    const id = this.selectedHostId;
    const current = (): boolean => this.current() && this.revision === revision && this.selectedHostId === id;
    const allowed = (): boolean => current() && valid() && this.includeComputer && this.mayContactHost();
    try {
      const range = this.selectedRange();
      const now = Date.now();
      const log = this.includeLog ? this.store.phoneReportLog.text(this.owner, this.selectedRange(true), now) : '';
      const phone = makePhoneReport(this.description, log, this.shots.map((shot: ReportShot): Uint8Array => shot.bytes));
      if (this.includeComputer && this.computerReceipt().length === 0) {
        if (phone.description.length > 9979) {
          this.errorText = this.words().tooLong;
          return;
        }
        if (!allowed()) throw new Error('offline');
        const pairing = IOS_PARITY_UI ? this.store.hostPairingKey(id) : '';
        const name = IOS_PARITY_UI ? this.hostName() : '';
        const host = await this.store.buildHostProblemReport(id, phone.description, range, this.selectedExtras(), undefined, allowed);
        if (!allowed() || !host.ref || host.ref.length > 100) throw new Error('offline');
        this.computer = { hostId: id, name, pairing, report: host, receipt: '' };
      }
      if (current() && valid()) {
        if (IOS_PARITY_UI) {
          this.previewAt = now;
          this.previewGuard = valid;
        }
        this.phone = phone;
        void this.checkAssistant();
      }
    } catch (err) {
      if (current()) {
        this.errorText = err instanceof Error && err.message === 'report_too_large' ? this.words().tooLong :
          this.includeComputer ? this.words().hostFailed : yuyuUiCopy(this.strings.language).reportBuildFailed;
      }
    } finally {
      this.building = false;
    }
  }

  private async saveBundle(): Promise<void> {
    if (this.busy() || !this.current() || this.phone === null) return;
    const revision = this.revision;
    const current = (): boolean => this.current() && revision === this.revision;
    this.processing = true;
    this.saved = false;
    this.errorText = '';
    try {
      const saved = await savePhoneReport(this.getUIContext().getHostContext() as common.UIAbilityContext,
        this.phone.bytes, current);
      if (current()) this.saved = saved;
    } catch {
      if (current()) this.errorText = this.words().saveFailed;
    } finally {
      this.processing = false;
    }
  }

  private async submitBundle(): Promise<void> {
    if (this.busy() || !this.current() || this.checkFeedback || !this.cloudEnabled() ||
      this.phone === null || this.submitted !== null) return;
    const valid = this.guard(this.includeComputer ? this.selectedHostId : '');
    if (IOS_PARITY_UI && (!this.previewGuard?.() || !valid())) {
      this.invalidatePhone();
      this.errorText = this.words().previewAgain;
      return;
    }
    if (this.needsReferenceChoice()) return;
    const phone = this.phone;
    const id = this.selectedHostId;
    const revision = this.revision;
    const current = (): boolean => this.current() && revision === this.revision && id === this.selectedHostId;
    const allowed = (): boolean => current() && valid() && this.cloudEnabled() && !this.needsReferenceChoice();
    const language = this.strings.language;
    const assistantConsent = this.assistantAvailable && this.assistantConsent;
    const pending: ReportSubmission = {
      computer: this.computer, receipt: '', checkFeedback: false, errorText: '',
    };
    this.pending = pending;
    this.sending = true;
    this.errorText = '';
    try {
      if (this.includeComputer && this.computerReceipt().length === 0) {
        const bundle = this.computer;
        if (!bundle?.report.ref || !allowed()) return;
        const sent = await this.store.submitHostProblemReport(id, bundle.report.ref, allowed);
        if (!validReportId(sent.id)) throw new Error('invalid_request');
        pending.computer = {
          hostId: bundle.hostId, name: bundle.name, pairing: bundle.pairing, report: bundle.report, receipt: sent.id,
        };
        if (!current()) return;
        this.computer = pending.computer;
        if (!valid()) {
          this.invalidatePhone();
          this.errorText = this.words().previewAgain;
          return;
        }
      }
      if (!allowed()) return;
      const receipt = await accountSession.submitReport(phone, getAppVersionName(), this.computerReceipt(), allowed,
        assistantConsent, this.assistantAvailable ? util.generateRandomUUID().toLowerCase() : '');
      if (typeof receipt !== 'string' || !validReportId(receipt)) throw new AccountError('report_unconfirmed');
      pending.receipt = receipt;
      if (current()) this.finishSubmission(receipt, this.computerReceipt());
    } catch (err) {
      pending.checkFeedback = err instanceof AccountError && err.code === 'report_unconfirmed';
      if (!pending.checkFeedback) {
        pending.errorText = formatReportSubmitError(err, language, yuyuUiCopy(language).reportSendFailed);
      }
      if (current()) {
        if (pending.checkFeedback) this.assistantConsent = false;
        this.checkFeedback = pending.checkFeedback;
        this.errorText = pending.errorText;
      }
    } finally {
      this.pending = undefined;
      this.sending = false;
      pending.finish?.();
      pending.finish = undefined;
    }
  }

  private finishSubmission(receipt: string, computerReceipt: string): void {
    this.submitted = { owner: this.owner, hostId: this.hostId, id: receipt, computerReceipt };
    this.draftRevision++;
    this.drafting = false;
    this.description = '';
    this.draftError = '';
    this.candidate = '';
    this.phone = null;
    this.computer = null;
    this.keptForPairing = null;
    this.shots = [];
    this.approved = [];
    this.checking = -1;
  }

  private copyText(val: string): void {
    if (!this.current() || !validReportId(val)) return;
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, val);
      void board.setData(data).then((): void => {
        showAppToast(hostAdminStrings(this.strings.language).copied, '', undefined, 'copy');
      }).catch((): void => {});
    } catch {
      // Clipboard unavailable.
    }
  }

  @Builder
  private RangePill(kind: ReportRangeKind, label: () => string) {
    Button(label())
      .height(30)
      .padding({ left: 10, right: 10 })
      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
      .fontWeight(this.rangeKind === kind ? 600 : FontWeight.Normal)
      .fontColor(this.rangeKind === kind ? this.palette.onFill : this.palette.ink2)
      .backgroundColor(this.rangeKind === kind ? this.palette.control : this.palette.subtle)
      .borderRadius(15)
      .onClick((): void => {
        if (this.rangeKind === kind) return;
        this.rangeKind = kind;
        this.invalidate();
      });
  }

  @Builder
  private ExtraToggle(label: () => string, value: () => boolean, onChange: (next: boolean) => void,
    phoneOnly: boolean = false) {
    Row() {
      Text(label())
        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      Toggle({ type: ToggleType.Switch, isOn: value() })
        .selectedColor(this.palette.switchOn)
        .onChange((isOn: boolean): void => {
          if (isOn === value()) return;
          onChange(isOn);
          if (phoneOnly) this.invalidatePhone();
          else this.invalidate();
        });
    }
    .padding({ left: 14, right: 14, top: 8, bottom: 8 })
    .width('100%');
  }

  @Builder
  private Photos() {
    Column({ space: 8 }) {
      Text(this.words().shots + ' ' + this.shots.length.toString() + ' / 4')
        .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink)
      Text(this.words().inspect)
        .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink2)
      ForEach(this.shots, (shot: ReportShot, index: number) => {
        Row({ space: 10 }) {
          Image(this.shots[index].preview).width(64).height(64).objectFit(ImageFit.Contain).borderRadius(8)
            .onClick((): void => this.reviewShot(index))
          Text(formatDiskBytes(this.shots[index].bytes.length)).layoutWeight(1)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink2)
          Button(this.words().remove)
            .fontSize(scaledFont(13, this.store.textSizeIndex))
            .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.subtle)
            .onClick((): void => this.removeShot(index))
        }.width('100%')
      }, (_shot: ReportShot, index: number): string => index.toString())
      if (this.checking >= 0 && this.checking < this.shots.length) {
        Text(this.words().cover).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
        Image(this.shots[this.checking].preview)
          .width('100%').aspectRatio(this.shots[this.checking].width / this.shots[this.checking].height)
          .objectFit(ImageFit.Fill)
          .onAreaChange((_old: Area, next: Area): void => { this.imageHeight = Number(next.height); })
          .onClick((event: ClickEvent): void => {
            if (this.imageHeight > 0) void this.maskShot(event.y / this.imageHeight);
          })
        Button(this.words().checked).width('100%').height(42).borderRadius(12)
          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.control)
          .backgroundColor(this.palette.controlTint)
          .onClick((): void => this.confirmShot())
      }
      if (this.shots.length < REPORT_MAX_SHOTS) {
        Button(this.words().add).width('100%').height(42).borderRadius(12)
          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.control)
          .backgroundColor(this.palette.controlTint)
          .onClick((): void => { void this.addShots(); })
      }
    }
    .width('100%').alignItems(HorizontalAlign.Start).padding(14).borderRadius(14)
    .backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.line })
  }

  @Builder
  private DraftControls() {
    Column({ space: 8 }) {
      Text(this.words().agent.replace('{host}', this.hostName()))
        .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink2)
      TextArea({ text: this.draftError, placeholder: this.words().error })
        .height(72).backgroundColor(this.palette.card).borderRadius(14).padding(12)
        .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
        .placeholderColor(this.palette.ink2)
        .border({ width: 0.5, color: this.palette.line }).enabled(!this.drafting)
        .onChange((value: string): void => {
          if (value === this.draftError) return;
          this.draftError = value;
          this.candidate = '';
        })
      Button(this.drafting ? hostAdminStrings(this.strings.language).loading :
        this.words().draft.replace('{host}', this.hostName()))
        .width('100%').height(42).borderRadius(12).enabled(!this.drafting)
        .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.control)
        .backgroundColor(this.palette.controlTint).onClick((): void => { void this.draft(); })
      if (this.candidate.length > 0) {
        Text(this.candidate).fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
        Row({ space: 8 }) {
          Button(this.words().use).fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
            .onClick((): void => this.adoptDraft())
          Button(this.words().dismiss).fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle)
            .onClick((): void => { this.candidate = ''; })
        }
      }
      if (!IOS_PARITY_UI) {
        this.ComputerLogToggle();
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private ComputerLogToggle() {
    this.ExtraToggle((): string => this.words().computerLog.replace('{host}', this.bundleName()),
      (): boolean => this.includeComputer, (v: boolean): void => {
        this.includeComputer = v;
        this.extrasPairing = '';
      });
  }

  @Builder
  private ComputerReference() {
    Row({ space: 8 }) {
      Text(this.words().receipt + ' · ' + this.computerReceipt())
        .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink).flexShrink(1)
      YuyuIcon({ icon: 'copy', iconSize: 15, tint: this.palette.control })
    }
    .constraintSize({ minHeight: 44 }).accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityText((this.strings.language === 'zh-CN' ? '复制编号 ' : 'Copy ID ') + this.computerReceipt())
    .onClick((): void => this.copyText(this.computerReceipt()))
  }

  @Builder
  private PreviousComputer() {
    Column({ space: 8 }) {
      Text(this.words().previousPairing.replace('{host}', this.bundleName()))
        .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
      this.ComputerReference()
      if (this.needsReferenceChoice()) {
        Button(this.words().keepReference).width('100%').constraintSize({ minHeight: 44 })
          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.control)
          .backgroundColor(this.palette.controlTint).onClick((): void => this.chooseReference(true))
      }
      Button(this.words().removeReference).width('100%').constraintSize({ minHeight: 44 })
        .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
        .backgroundColor(this.palette.subtle).onClick((): void => this.chooseReference(false))
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private LogRanges() {
    if (this.includeLog) {
      YuyuReportRange({
        language: this.strings.language, palette: this.palette, textSizeIndex: this.store.textSizeIndex,
        phone: true, recorded: this.hasRecordedSpan(), range: this.selectedRange(true), previewAt: this.previewAt,
        onChoose: (kind: ReportRangeKind): void => this.chooseRange(kind, true),
      })
    }
    if (this.previousPairing()) {
      this.PreviousComputer()
    } else {
      if (this.mayContactHost() || this.includeComputer) {
        this.ComputerLogToggle();
      }
      if (this.includeComputer) {
        YuyuReportRange({
          language: this.strings.language, palette: this.palette, textSizeIndex: this.store.textSizeIndex,
          recorded: this.hasRecordedSpan(), range: this.selectedRange(),
          onChoose: (kind: ReportRangeKind): void => this.chooseRange(kind, false),
        })
      }
    }
  }

  @Builder
  private Preview() {
    if (this.phone !== null) {
      Column({ space: 10 }) {
        Text(this.words().phone + ' · ' + formatDiskBytes(this.phone.bytes.length))
          .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink)
        Text(this.phone.description)
          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
        ForEach(this.phone.files, (file: DeviceReportFile) => {
          Text(file.name + ' · ' + formatDiskBytes(file.size))
            .fontSize(scaledFont(12, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2)
        }, (file: DeviceReportFile): string => file.name + '-' + file.size.toString())
        if (this.includeLog) {
          Text(this.phone.log.length > 0 ? this.phone.log : this.words().logUnavailable)
            .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink2)
        }
        if (this.builtReport() !== null) {
          Divider().color(this.palette.lineSubtle)
          Text(this.words().computer + ' · ' + this.bundleName() + ' · ' + formatDiskBytes(this.builtReport()!.size))
            .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
          ForEach(this.builtReport()!.files, (file: DeviceReportFile) => {
            Row({ space: 6 }) {
              Text(safeReportText(file.name)).layoutWeight(1).maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .fontSize(scaledFont(12, this.store.textSizeIndex)).fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink2)
              Text(formatDiskBytes(file.size)).fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3)
            }.width('100%')
          }, (_file: DeviceReportFile, i: number): string => i.toString())
          if (this.computerReceipt().length > 0) {
            this.ComputerReference()
            if (!this.checkFeedback) {
              Text(this.words().partial).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
            }
          }
        }
        Button(this.words().save).width('100%').height(44).borderRadius(12)
          .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(600)
          .fontColor(this.palette.control).backgroundColor(this.palette.controlTint).enabled(!this.busy())
          .onClick((): void => { void this.saveBundle(); })
        if (this.saved) {
          Text(this.words().saved).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
        }
        if (this.checkFeedback) {
          Text(this.words().uncertain).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink)
          Button(this.words().feedbackChecked).width('100%').height(44).borderRadius(12)
            .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(600)
            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint).enabled(!this.busy())
            .onClick((): void => {
              this.assistantConsent = false;
              this.checkFeedback = false;
            })
        } else if (this.cloudEnabled() && !this.needsReferenceChoice()) {
          if (this.assistantAvailable) {
            Row({ space: 8 }) {
              Text(this.words().assistant)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.assistantConsent })
                .accessibilityText(this.words().assistant)
                .selectedColor(this.palette.switchOn).enabled(!this.busy())
                .onChange((on: boolean): void => { this.assistantConsent = on; })
            }.width('100%')
            Text(this.words().assistantHint)
              .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
          }
          Text(this.words().destination).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
          Button(this.computerReceipt().length > 0 ? this.words().retry : hostAdminStrings(this.strings.language).reportSendAction)
            .width('100%').height(44).borderRadius(12)
            .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(600)
            .fontColor(this.palette.onFill).backgroundColor(this.palette.control).enabled(!this.busy())
            .onClick((): void => { void this.submitBundle(); })
        }
      }
      .alignItems(HorizontalAlign.Start).padding(14).borderRadius(14)
      .backgroundColor(this.palette.card).border({ width: 0.5, color: this.palette.line }).width('100%')
    }
  }

  build() {
    Column() {
      PageTitleBar({
        title: hostAdminStrings(this.strings.language).reportTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => { this.discard(); this.onBack(); },
      });

      Scroll() {
        Column({ space: 16 }) {
          if (this.closed) {
            Text(this.words().changed).fontColor(this.palette.ink)
          } else if (this.submitted !== null) {
            // Submitted confirmation card
            Column({ space: 12 }) {
              YuyuIcon({ icon: 'check-circle', iconSize: 36, tint: this.palette.success });
              Text(hostAdminStrings(this.strings.language).reportSentTitle)
                .fontSize(scaledFont(18, this.store.textSizeIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink);
              Row({ space: 8 }) {
                Text(`${hostAdminStrings(this.strings.language).reportSentIdLabel}: ${this.submitted.id}`)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.control);
                YuyuIcon({ icon: 'copy', iconSize: 15, tint: this.palette.control });
              }
              .padding({ left: 12, right: 12, top: 8, bottom: 8 })
              .borderRadius(10)
              .backgroundColor(this.palette.controlTint)
              .onClick((): void => this.copyText(this.submitted?.id ?? ''));

              if (this.computerReceipt().length > 0) {
                this.ComputerReference()
              }
              Button(hostAdminStrings(this.strings.language).done)
                .width('100%').height(44).borderRadius(14)
                .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                .onClick((): void => { this.discard(); this.onBack(); });
            }
            .padding(20)
            .borderRadius(16)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .alignItems(HorizontalAlign.Center)
            .width('100%');
          } else {
            if (!this.cloudEnabled()) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'info', iconSize: 16, tint: this.palette.warning });
                Text(this.words().localOnly)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink2)
                  .layoutWeight(1);
              }
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.palette.warningTint)
              .width('100%');
            }

            Column({ space: 16 }) {
              if ((!IOS_PARITY_UI || this.permitted()) &&
                (this.onlineHosts().length > 0 || this.selectedHostId.length > 0)) {
                Column({ space: 6 }) {
                  Text(IOS_PARITY_UI ? this.words().draftComputer : this.strings.navHosts)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(600)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 4 });
                  Scroll() {
                    Row({ space: 8 }) {
                      Button(this.words().phoneOnly).height(32).borderRadius(16)
                        .fontSize(scaledFont(13, this.store.textSizeIndex))
                        .fontColor(this.selectedHostId.length === 0 ? this.palette.onFill : this.palette.ink)
                        .backgroundColor(this.selectedHostId.length === 0 ? this.palette.control : this.palette.card)
                        .onClick((): void => this.selectHost(''))
                      ForEach(this.onlineHosts(), (h: HostSummary) => {
                        Row({ space: 6 }) {
                          HostIcon({
                            platform: h.platform,
                            iconSize: 14,
                            tint: this.selectedHostId === h.id ? this.palette.onFill : this.palette.ink2,
                          });
                          Text(this.computerLabel(h.name))
                            .fontSize(scaledFont(13, this.store.textSizeIndex))
                            .fontColor(this.selectedHostId === h.id ? this.palette.onFill : this.palette.ink);
                        }
                        .height(32)
                        .padding({ left: 10, right: 12 })
                        .borderRadius(16)
                        .backgroundColor(this.selectedHostId === h.id ? this.palette.control : this.palette.card)
                        .border({ width: 0.5, color: this.palette.line })
                        .onClick((): void => {
                          this.selectHost(h.id);
                        });
                      }, (h: HostSummary): string => h.id + this.computerLabel(h.name));
                    }
                  }
                  .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%');
                }
                .alignItems(HorizontalAlign.Start)
                .width('100%');
              }

              // Description input
              Column({ space: 6 }) {
                Text(hostAdminStrings(this.strings.language).reportDescriptionLabel)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(600)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 });

                TextArea({
                  text: this.description,
                  placeholder: hostAdminStrings(this.strings.language).reportDescriptionPlaceholder,
                })
                  .height(110)
                  .borderRadius(14)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.line })
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .placeholderColor(this.palette.ink2)
                  .padding(12)
                  .onChange((val: string): void => {
                    if (val === this.description) return;
                    this.description = val;
                    if (this.previousPairing()) this.invalidatePhone();
                    else this.invalidate();
                  });
              }
              .alignItems(HorizontalAlign.Start)
              .width('100%');

              if (this.mayContactHost()) {
                this.DraftControls()
              } else if (!IOS_PARITY_UI && this.includeComputer) {
                this.ComputerLogToggle();
              }
              this.Photos()
              this.ExtraToggle((): string => this.words().log, (): boolean => this.includeLog,
                (v: boolean): void => { this.includeLog = v; }, true);

              if (IOS_PARITY_UI) {
                this.LogRanges();
              } else {
                // Log time range
                Column({ space: 8 }) {
                  Text(hostAdminStrings(this.strings.language).reportTimeRangeLabel)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(600)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 4 });

                  Scroll() {
                    Row({ space: 8 }) {
                      if (this.hasRecordedSpan()) {
                        this.RangePill('span', (): string => hostAdminStrings(this.strings.language).reportRangeRecorded);
                      }
                      this.RangePill('hour', (): string => hostAdminStrings(this.strings.language).reportRangeHour);
                      this.RangePill('today', (): string => hostAdminStrings(this.strings.language).reportRangeToday);
                      this.RangePill('twoDays', (): string => hostAdminStrings(this.strings.language).reportRangeTwoDays);
                    }
                  }
                  .scrollable(ScrollDirection.Horizontal)
                  .scrollBar(BarState.Off)
                  .width('100%');
                }
                .alignItems(HorizontalAlign.Start)
                .width('100%');
              }

              if (this.includeComputer && !this.previousPairing()) {
                Column({ space: 8 }) {
                  Text(hostAdminStrings(this.strings.language).reportExtrasLabel)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                    .fontWeight(600)
                    .fontColor(this.palette.ink3)
                    .padding({ left: 4 });

                  Column() {
                    this.ExtraToggle((): string => hostAdminStrings(this.strings.language).reportExtraTitles,
                      (): boolean => this.selectedExtras().titles,
                      (v: boolean): void => { this.bindExtras(); this.extraTitles = v; });
                    Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                    this.ExtraToggle((): string => hostAdminStrings(this.strings.language).reportExtraMessages,
                      (): boolean => this.selectedExtras().messages,
                      (v: boolean): void => { this.bindExtras(); this.extraMessages = v; });
                    Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                    this.ExtraToggle((): string => hostAdminStrings(this.strings.language).reportExtraVerbose,
                      (): boolean => this.selectedExtras().verbose,
                      (v: boolean): void => { this.bindExtras(); this.extraVerbose = v; });
                    Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                    this.ExtraToggle((): string => hostAdminStrings(this.strings.language).reportExtraDumps,
                      (): boolean => this.selectedExtras().dumps,
                      (v: boolean): void => { this.bindExtras(); this.extraDumps = v; });
                  }
                  .borderRadius(14)
                  .backgroundColor(this.palette.card)
                  .border({ width: 0.5, color: this.palette.line })
                  .width('100%');
                }
                .alignItems(HorizontalAlign.Start)
                .width('100%');
              }
            }.width('100%').enabled(!this.busy())

            if (this.errorText.length > 0) {
              Text(this.errorText)
                .fontSize(scaledFont(13, this.store.textSizeIndex))
                .fontColor(this.palette.dangerStrong)
                .width('100%');
            }

            if (this.phone === null) {
              Button(this.building ? hostAdminStrings(this.strings.language).loading : this.words().prepare)
                .width('100%').height(46).borderRadius(14)
                .fontSize(scaledFont(15, this.store.textSizeIndex)).fontWeight(600)
                .fontColor(this.description.trim().length > 0 ? this.palette.onFill : '#FFFFFF')
                .backgroundColor(this.description.trim().length > 0 ? this.palette.control : this.palette.disabled)
                .enabled(this.description.trim().length > 0 && !this.busy())
                .onClick((): void => { void this.buildBundle(); });
            } else {
              this.Preview()
            }

            if (this.busy()) {
              Row() {
                TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 18 });
              }
              .justifyContent(FlexAlign.Center)
              .width('100%');
            }
          }
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
        .width('100%');
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
