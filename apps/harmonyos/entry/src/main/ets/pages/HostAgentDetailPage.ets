// Individual Agent & Provider management page (1:1 port of AgentPage.swift & ProviderPages.swift):
// - Enable toggle, Display name, Badge color picker, Program path
// - Account sign-out & refresh
// - API key status & AgentKeySheet
// - Providers list with API key / provider actions
// - Auto-compact, and Claude Code's prompt cache
// - Install / Update / Reinstall / Uninstall / Task Log sheet / Remove added agent

import { showAppAlert } from '../state/AppAlert';
import { pasteboard } from '@kit.BasicServicesKit';
import { vibrator } from '@kit.SensorServiceKit';
import {
  AGENT_DOT_COLORS,
  AGY_AUTO_COMPACT_MAX_PERCENT,
  AGY_AUTO_COMPACT_MIN_PERCENT,
  SINCE_KETTU_0_1_109,
  agyAutoCompactPatch,
  antigravityAutoCompactThreshold,
  hostSupportsAgyAutoCompact,
  isAgentNameTooLong,
  manualSetupHint,
  picksFullAccess,
  wordedText,
  normalizedAgentName,
} from '@yuyu/kit';
import type {
  AgentDotColor,
  AgentProviderAccount,
  AgentProviderInfo,
  AgentProviderMethod,
  AutoCompactThresholdPatch,
  ConfigChoice,
  ClaudeSettings,
  HostSignal,
  HostSettings,
  RichAgentStatus,
  SessionConfig,
} from '@yuyu/kit';
import { agentLoginNote, agentSubscriptionCard } from '../state/AgentSubscription';
import { SUBSCRIPTION_DATES, subscriptionRisk } from '../state/UsageSubscriptions';
import type { SubscriptionChange } from '../state/UsageSubscriptions';
import type { UsageLimitsCard, UsageLimitsPlace } from '../state/UsageLimitsModel';
import { formattedPlanPercent, usageLimitsFullest } from '../state/UsageLimitsModel';
import { usageLimitsShortName, usageLimitsText } from '../state/UsageLimitsFormat';
import { UsageSubscriptionPanel } from '../components/UsageSubscriptionPanel';
import type { AppStore } from '../state/AppStore';
import type { AgentStartOptions } from '../state/BotProtocol';
import { securityLock } from '../state/SecurityLockStore';
import { fullAccessVerifyPrompt } from '../yuyu/YuyuNewBotText';
import { startModeChoices, takesStartMode } from '../state/HostAgentsProtocol';
import { PROMPT_CACHE_TTLS, compactLabel, compactSteps, parseCompactInput } from '../state/AgentSettingsModel';
import type { AutoCompactSettings } from '../state/SessionInfoModel';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { YuyuStrings } from '../theme/Strings';
import { agentUpdateLabel, hostAdminStrings } from '../theme/HostAdminStrings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { AgentKeySheet, HarnessLogSheet, retryAgentTask } from '../components/AgentKeySheet';
import { AgentCompactCard, AgentSwitch } from '../components/AgentSettingsControls';
import { CodexDeviceSignInSheet } from '../components/CodexDeviceSignInSheet';
import { YuyuIcon } from '../components/YuyuIcon';
import { ProviderMark } from '../components/ProviderMark';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast, toastFailure } from '../components/ToastOverlay';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';
import { yuyuAgentText } from '../yuyu/YuyuAgentText';
import { codexSignInText } from '../yuyu/YuyuCodexSignInText';
import { rpcFailureWords } from '../yuyu/YuyuServerCopy';

const AGY_COMPACT: AutoCompactSettings = {
  unit: 'percent', min: AGY_AUTO_COMPACT_MIN_PERCENT, max: AGY_AUTO_COMPACT_MAX_PERCENT,
};

/** One of a few values to pick from. */
@Component
struct AgentChoice {
  @Prop label: string = '';
  @Prop chosen: boolean = false;
  @Prop usable: boolean = true;
  @Prop palette: ThemePalette;
  @Prop textStep: number = 2;
  onChoose: () => void = () => {};

  build() {
    Button(this.label)
      .constraintSize({ minHeight: 30 }).padding({ left: 12, right: 12, top: 4, bottom: 4 }).borderRadius(15)
      .margin({ right: 6, bottom: 6 })
      .fontSize(scaledFont(12.5, this.textStep))
      .fontColor(this.chosen ? this.palette.onFill : this.palette.ink2)
      .backgroundColor(this.chosen ? this.palette.control : this.palette.subtle)
      .enabled(this.usable)
      .onClick((): void => this.onChoose());
  }
}

@Component
struct AgentSaveButton {
  @Prop label: string = '';
  @Prop usable: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textStep: number = 2;
  onSave: () => void = () => {};

  build() {
    Button(this.label)
      .height(40).padding({ left: 14, right: 14 }).borderRadius(10)
      .fontSize(scaledFont(13.5, this.textStep)).fontWeight(600)
      .fontColor(this.usable ? this.palette.onFill : this.palette.ink3)
      .backgroundColor(this.usable ? this.palette.control : this.palette.subtle)
      .enabled(this.usable)
      .onClick((): void => this.onSave());
  }
}

@Component
export struct HostAgentDetailPage {
  private closed: boolean = false;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop hostId: string = '';
  @Prop agentId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};

  onOpenLimits: (hostId: string, agentId: string) => void = () => {};
  onOpenAgent: (agentId: string) => void = () => {};
  @State private choosingAccount: boolean = false;
  @State private checkingPlan: boolean = false;
  @State private checkFailed: boolean = false;
  private preparedPlans: boolean = false;

  @State nameDraft: string = '';
  @State nameTouched: boolean = false;
  @State renameBusy: boolean = false;
  @State renameError: string = '';
  @State loadingAgent: boolean = false;
  @State binaryDraft: string = '';
  @State binaryTouched: boolean = false;
  @State showKeySheet: boolean = false;
  @State keyTargetProviderId: string = '';
  @State keyTargetTitle: string = '';
  @State keyTargetEnv: string = '';
  @State showLogSheet: boolean = false;
  @State showCodexSignInSheet: boolean = false;
  @State confirmRemove: string = '';
  @State compactDraft: string = '';
  @State compactError: string = '';
  @State autoCompact: AutoCompactSettings | null = null;
  @State claudeSettings: ClaudeSettings | null = null;
  @State busy: boolean = false;
  @State emailCopied: boolean = false;
  private emailCopyTimer: number = -1;
  private extrasLoaded: boolean = false;

  aboutToAppear(): void {
    this.closed = false;
    this.syncFromAgent(true);
    if (this.online()) {
      if (this.store.hostSettingsByHost[this.hostId] === undefined) void this.store.refreshHostSettings(this.hostId);
      if (this.agent() === undefined) {
        this.loadingAgent = true;
      }
      void this.store.refreshHostAgents(this.hostId).finally((): void => {
        this.loadingAgent = false;
        this.syncFromAgent(false);
      });
    }
  }

  private hostSignal(): HostSignal {
    return this.store.hostSignal(this.store.hostById(this.hostId));
  }

  private online(): boolean {
    return this.hostSignal() === 'connected';
  }

  private syncFromAgent(forceName: boolean): void {
    const a = this.agent();
    if (a === undefined) return;
    if (SUBSCRIPTION_DATES && a.subscription && !this.preparedPlans && this.online()) {
      this.preparedPlans = true;
      this.store.ensureOverviewUsageLimits();
    }
    if (forceName || !this.nameTouched) {
      this.nameDraft = a.name;
    }
    if (!this.binaryTouched) this.binaryDraft = a.binary ?? '';
    if (!this.extrasLoaded && this.online()) {
      this.extrasLoaded = true;
      void this.store.refreshAgentOptions(this.hostId);
      void this.store.refreshHostSettings(this.hostId);
      if (a.supportsClaudeSettings) {
        void this.store.fetchHostClaudeSettings(this.hostId, this.agentId).then((cs?: ClaudeSettings): void => {
          if (cs !== undefined) this.claudeSettings = cs;
        }).catch((): void => {});
      }
      if (!this.isAntigravityAgent()) {
        void this.store.fetchHostAutoCompact(this.hostId, this.agentId).then((ac?: AutoCompactSettings): void => {
          if (ac !== undefined) this.autoCompact = ac;
        }).catch((): void => {});
      }
    }
  }

  aboutToDisappear(): void {
    this.closed = true;
    if (this.emailCopyTimer !== -1) {
      clearTimeout(this.emailCopyTimer);
      this.emailCopyTimer = -1;
    }
  }

  private accountEmail(): string {
    return (this.agent()?.account?.email ?? '').trim();
  }

  private copyAccountEmail(email: string): void {
    const trimmed = email.trim();
    if (trimmed.length === 0) return;
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, trimmed);
      void board.setData(data).then((): void => {
        this.emailCopied = true;
        if (this.emailCopyTimer !== -1) {
          clearTimeout(this.emailCopyTimer);
        }
        this.emailCopyTimer = setTimeout((): void => {
          this.emailCopied = false;
          this.emailCopyTimer = -1;
        }, 1500);
        try {
          vibrator.startVibration(
            { type: 'preset', effectId: 'haptic.effect.soft', count: 1 },
            { id: 0, usage: 'touch' },
          ).catch((): void => {});
        } catch {
        }
        showAppToast(hostAdminStrings(this.strings.language).copied, '', undefined, 'copy');
      }).catch((): void => {});
    } catch {
    }
  }

  private hostName(): string {
    return this.store.hostById(this.hostId)?.name ?? this.hostId;
  }

  private offersCodexDeviceSignIn(): boolean {
    const _provRev = this.store.providersRevision;
    void _provRev;
    return this.store.offersCodexDeviceSignInFor(this.hostId, this.agent());
  }

  private isSignInExpired(agent: RichAgentStatus | undefined): boolean {
    if (!agent) return false;
    return agent.signIn === 'expired' ||
      agent.credentialExpired === true ||
      (agent.signIn === 'required' && (agent.account !== undefined || (SUBSCRIPTION_DATES && !!agent.subscription)));
  }

  private providerTakesKey(prov: AgentProviderInfo): boolean {
    return prov.methods === undefined || prov.methods.some((m: AgentProviderMethod): boolean => m.type === 'key');
  }

  private providerNeedsSignIn(prov: AgentProviderInfo): boolean {
    return prov.accounts.length > 0 &&
      prov.accounts.every((a: AgentProviderAccount): boolean => a.needsAuth === true);
  }

  private shouldShowAccountSection(agent: RichAgentStatus | undefined): boolean {
    if (!agent) return false;
    return (SUBSCRIPTION_DATES && (agent.subscription !== undefined || agent.credentialExpired === true)) ||
      agent.account !== undefined ||
      agent.supportsLogout ||
      this.offersCodexDeviceSignIn() ||
      agent.signIn === 'required' ||
      agent.signIn === 'expired';
  }

  private agent(): RichAgentStatus | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    const list = this.store.hostRichAgentsByHost[this.hostId] ?? [];
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === this.agentId) return list[i];
    }
    return undefined;
  }

  private canSaveName(): boolean {
    const a = this.agent();
    if (a === undefined || !this.online() || this.renameBusy || this.busy) return false;
    const cleaned = normalizedAgentName(this.nameDraft);
    return cleaned !== null && cleaned !== a.name;
  }

  private async submitRename(): Promise<void> {
    const a = this.agent();
    const cleaned = normalizedAgentName(this.nameDraft);
    if (a === undefined || cleaned === null || cleaned === a.name || !this.online() || this.renameBusy) return;
    this.renameBusy = true;
    this.renameError = '';
    try {
      await this.store.renameHostAgent(this.hostId, this.agentId, cleaned);
      this.nameDraft = cleaned;
      this.nameTouched = false;
      showAppToast(hostAdminStrings(this.strings.language).agentRenamed, '', undefined, 'check-circle');
    } catch (err) {
      const detail = err instanceof Error && err.message.trim().length > 0
        ? err.message.trim()
        : hostAdminStrings(this.strings.language).agentRenameFailed;
      this.renameError = detail;
      showAppToast(detail);
    } finally {
      this.renameBusy = false;
    }
  }

  /** Runs a change and says why when the computer refuses it. */
  private async change(action: () => Promise<void>): Promise<boolean> {
    if (this.busy || !this.online()) return false;
    this.busy = true;
    try {
      await action();
      return true;
    } catch (err) {
      showAppToast(rpcFailureWords(err, this.strings.language, yuyuAgentText(this.strings.language).changeFailed));
      return false;
    } finally {
      this.busy = false;
    }
  }

  private uninstallTarget(): string {
    return JSON.stringify([this.hostId, this.agentId, this.agent()?.harnessId ?? '']);
  }

  private async confirmUninstallHarness(): Promise<void> {
    const hostId = this.hostId;
    const agentId = this.agentId;
    const agent = this.agent();
    if (this.closed || agent === undefined || agent.registered !== false || agent.custom || !agent.supportsUninstall ||
      this.confirmRemove !== this.uninstallTarget()) return;
    this.confirmRemove = '';
    const programErrors: string[] = [];
    const done = await this.change(async (): Promise<void> => {
      const err = await this.store.uninstallHostAgent(hostId, agentId);
      if (err !== undefined && err.length > 0) programErrors.push(err);
    });
    if (!done || this.closed || this.hostId !== hostId || this.agentId !== agentId) return;
    if (programErrors.length > 0) {
      showAppToast(programErrors[0], '', undefined, 'alert');
    }
    this.onBack();
  }

  private harnessName(): string {
    return this.agent()?.harnessName ?? this.agent()?.name ?? '';
  }

  private canSaveBinary(): boolean {
    const path = this.binaryDraft.trim();
    return this.online() && !this.busy && path.length > 0 && path !== (this.agent()?.binary ?? '');
  }

  private async saveBinary(): Promise<void> {
    const a = this.agent();
    if (a === undefined || !this.canSaveBinary()) return;
    const saved = await this.change(async (): Promise<void> => {
      await this.store.setHostAgentBinary(this.hostId, a.harnessId ?? a.id, this.binaryDraft.trim());
    });
    if (!saved || this.closed) return;
    this.binaryTouched = false;
    this.syncFromAgent(false);
    showAppToast(hostAdminStrings(this.strings.language).save, '', undefined, 'check-circle');
  }

  /** The permission modes the agent itself lists; none until it has been started once, or when it takes no default. */
  private startModeOption(): SessionConfig | undefined {
    const rawHarness = this.agent()?.harnessId;
    const tilde = this.agentId.indexOf('~');
    const harness = rawHarness !== undefined && rawHarness.length > 0
      ? rawHarness
      : (tilde >= 0 ? this.agentId.substring(0, tilde) : this.agentId);
    if (!takesStartMode(harness, this.hostVersion())) return undefined;
    const settings = this.store.hostSettingsByHost[this.hostId];
    if (settings?.startModes === undefined) return undefined;
    if (harness === 'pi' && settings.agents?.pi?.permissionModes !== true) return undefined;
    const options = (this.store.agentOptionsByHost[this.hostId] ?? [])
      .find((o: AgentStartOptions): boolean => o.agentId === this.agentId);
    return options?.config.find((c: SessionConfig): boolean =>
      c.category === 'mode' && (c.type === undefined || c.type === 'select') && typeof c.value !== 'boolean');
  }

  private modes(): ConfigChoice[] {
    const settings = this.store.hostSettingsByHost[this.hostId];
    if (settings?.startModes === undefined) return [];
    const options = (this.store.agentOptionsByHost[this.hostId] ?? [])
      .find((o: AgentStartOptions): boolean => o.agentId === this.agentId);
    return startModeChoices(settings, options, this.hostVersion());
  }

  /** Label for a stored start mode outside `modes()`, so it stays visible instead of looking blank or Default. */
  private storedUnlistedStartModeLabel(): string {
    const stored = this.startMode();
    if (stored.length === 0) return '';
    if (this.modes().some((choice: ConfigChoice): boolean => choice.value === stored)) return '';
    const raw = this.startModeOption()?.choices.find((choice: ConfigChoice): boolean => choice.value === stored);
    return raw !== undefined ? wordedText(raw.nameMessage, raw.name, this.strings.language) : stored;
  }

  /** Empty when new sessions start in the agent's own mode. */
  private startMode(): string {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostSettingsByHost[this.hostId]?.startModes?.[this.agentId] ?? '';
  }

  private setStartMode(mode: string): void {
    const id = this.hostId;
    const agentId = this.agentId;
    const before = this.store.hostSettingsByHost[id];
    const generation = this.store.hostConnectionGeneration(id);
    const current = (): boolean => !this.closed && !securityLock.snapshot().locked && this.online() &&
      id === this.hostId && agentId === this.agentId && generation === this.store.hostConnectionGeneration(id) &&
      before !== undefined && before === this.store.hostSettingsByHost[id] && this.modes().length > 0 &&
      (mode === '' || this.modes().some((choice: ConfigChoice): boolean => choice.value === mode));
    if (!current() || mode === this.startMode()) return;
    void this.change(async (): Promise<void> => {
      if (mode.length > 0 && picksFullAccess(this.startModeOption(), mode, this.startMode(), agentId) &&
        !await securityLock.mayChooseFullAccess(fullAccessVerifyPrompt(this.strings.language))) return;
      if (!current()) return;
      const startModes: Record<string, string | null> = {};
      startModes[agentId] = mode.length > 0 ? mode : null;
      await this.store.updateHostSettingsPatch(id, { startModes });
    });
  }

  private async savePromptCache(value?: string): Promise<void> {
    await this.change(async (): Promise<void> => {
      const next = await this.store.setHostPromptCacheTtl(this.hostId, this.agentId, value);
      if (next !== undefined) this.claudeSettings = next;
    });
  }

  private isAntigravityAgent(): boolean {
    const harness = this.agent()?.harnessId;
    if (harness !== undefined && harness.length > 0) return harness === 'antigravity';
    return this.agentId === 'antigravity' || this.agentId.startsWith('antigravity~');
  }

  private hostSettings(): HostSettings | undefined {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return this.store.hostSettingsByHost[this.hostId];
  }

  private hostVersion(): string | undefined {
    const summaryVersion = (this.store.hostById?.(this.hostId)?.version ?? '').trim();
    if (summaryVersion.length > 0) return summaryVersion;
    const _rev = this.store.hostAdminRevision;
    void _rev;
    const detailsVersion = (this.store.hostDetailsByHost?.[this.hostId]?.version ?? '').trim();
    return detailsVersion.length > 0 ? detailsVersion : undefined;
  }

  private agyAutoCompactSupported(): boolean {
    const settings = this.hostSettings();
    return settings !== undefined && hostSupportsAgyAutoCompact(this.hostVersion(), settings, SINCE_KETTU_0_1_109);
  }

  private agyAutoCompactThreshold(): number | null {
    return antigravityAutoCompactThreshold(this.hostSettings());
  }

  private agyAutoCompactValues(): number[] {
    const steps = compactSteps(AGY_COMPACT);
    const current = this.agyAutoCompactThreshold();
    if (current !== null && !steps.includes(current)) steps.push(current);
    return steps;
  }

  private agyAutoCompactLine(): string {
    const current = this.agyAutoCompactThreshold();
    const copy = hostAdminStrings(this.strings.language);
    if (current === null) return copy.agentAgyCompactOffLine;
    return copy.agentAgyCompactAtLine.replace('{percent}', compactLabel('percent', current));
  }

  private agyAutoCompactUsable(): boolean {
    return this.online() && !this.busy && this.agyAutoCompactSupported();
  }

  private async setAgyAutoCompact(value: AutoCompactThresholdPatch): Promise<void> {
    if (!this.agyAutoCompactSupported()) return;
    const current = this.agyAutoCompactThreshold();
    if ((value === false && current === null) || (typeof value === 'number' && current === value)) {
      this.compactDraft = '';
      this.compactError = '';
      return;
    }
    const saved = await this.change(async (): Promise<void> => {
      await this.store.updateHostSettingsPatch(this.hostId, agyAutoCompactPatch(value));
    });
    if (saved) {
      this.compactDraft = '';
      this.compactError = '';
    }
  }

  private saveAgyCompactDraft(): void {
    if (!this.agyAutoCompactSupported()) return;
    const value = parseCompactInput(AGY_COMPACT, this.compactDraft);
    if (value === undefined) {
      this.compactError = hostAdminStrings(this.strings.language).agentCompactRange
        .replace('{min}', compactLabel('percent', AGY_AUTO_COMPACT_MIN_PERCENT))
        .replace('{max}', compactLabel('percent', AGY_AUTO_COMPACT_MAX_PERCENT));
      return;
    }
    void this.setAgyAutoCompact(value);
  }

  @Builder
  private AgyAutoCompactSection() {
    Column({ space: 8 }) {
      Text(hostAdminStrings(this.strings.language).agentAutoCompact)
        .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
      Text(this.agyAutoCompactLine())
        .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.palette.ink2);
      Text(hostAdminStrings(this.strings.language).agentAgyCompactDesc)
        .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
      Flex({ wrap: FlexWrap.Wrap }) {
        AgentChoice({
          label: hostAdminStrings(this.strings.language).agentCompactOff,
          chosen: this.agyAutoCompactThreshold() === null,
          usable: this.agyAutoCompactUsable(), palette: this.palette, textStep: this.store.textSizeIndex,
          onChoose: (): void => { void this.setAgyAutoCompact(false); },
        });
        ForEach(this.agyAutoCompactValues(), (value: number) => {
          AgentChoice({
            label: compactLabel('percent', value),
            chosen: this.agyAutoCompactThreshold() === value,
            usable: this.agyAutoCompactUsable(), palette: this.palette, textStep: this.store.textSizeIndex,
            onChoose: (): void => { void this.setAgyAutoCompact(value); },
          });
        }, (value: number): string => `${value}`);
      }.width('100%');
      Row({ space: 8 }) {
        TextInput({
          text: this.compactDraft,
          placeholder: hostAdminStrings(this.strings.language).agentCompactTypePercent,
        })
          .placeholderColor(this.palette.faint)
          .height(40).borderRadius(10).backgroundColor(this.palette.subtle).layoutWeight(1)
          .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink)
          .enabled(this.agyAutoCompactUsable())
          .onChange((v: string): void => { this.compactDraft = v; this.compactError = ''; });
        AgentSaveButton({
          label: hostAdminStrings(this.strings.language).save,
          usable: this.compactDraft.trim().length > 0 && this.agyAutoCompactUsable(),
          palette: this.palette, textStep: this.store.textSizeIndex,
          onSave: (): void => this.saveAgyCompactDraft(),
        });
      }.width('100%');
      if (this.compactError.length > 0) {
        Text(this.compactError)
          .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.dangerStrong);
      }
    }
    .alignItems(HorizontalAlign.Start)
    .padding(14).borderRadius(14).backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line }).width('100%');
  }

  private async saveCompact(model?: string, value?: number): Promise<void> {
    const next = await this.store.setHostAutoCompact(this.hostId, this.agentId, model, value);
    if (next !== undefined) this.autoCompact = next;
  }

  private accountLabel(): string {
    return [this.agent()?.name ?? '', this.accountEmail(), this.agentId].filter((s: string): boolean => !!s).join(' · ');
  }

  private setDefault(): void {
    const hostId = this.hostId;
    const agentId = this.agentId;
    void this.change((): Promise<void> => this.store.setHostDefaultAgent(hostId, agentId, (): boolean =>
      !this.closed && this.hostId === hostId && this.agentId === agentId));
  }

  private confirmRemoveAgent(): void {
    const copy = yuyuAgentText(this.strings.language);
    const hostId = this.hostId;
    const agentId = this.agentId;
    const open = (): boolean => !this.closed && this.hostId === hostId && this.agentId === agentId;
    const current = this.store.hostAccountGuard(hostId, agentId, open);
    showAppAlert(this.getUIContext(), {
      title: copy.removeTitle.replace('{name}', this.accountLabel()),
      message: copy.removeMessage.replace('{host}', this.hostName()),
      primaryButton: { value: hostAdminStrings(this.strings.language).cancel, action: (): void => {} },
      secondaryButton: {
        value: hostAdminStrings(this.strings.language).remove,
        fontColor: this.palette.dangerStrong,
        action: (): void => {
          void this.change((): Promise<void> => this.store.removeHostAgent(hostId, agentId, current))
            .then((removed: boolean): void => {
              if (removed && open()) this.onBack();
            });
        },
      },
    }, current, (): void => {});
  }

  private promptCacheLabel(value: string): string {
    const copy = yuyuAgentText(this.strings.language);
    return value === '5m' ? copy.cacheFiveMinutes : value === '1h' ? copy.cacheOneHour : copy.auto;
  }

  @Builder
  private KeySheetModal() {
    AgentKeySheet({
      title: this.keyTargetTitle,
      envName: this.keyTargetEnv,
      palette: this.palette,
      language: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onSave: async (key: string): Promise<void> => {
        await this.store.setHostAgentApiKey(
          this.hostId,
          this.agentId,
          key,
          this.keyTargetProviderId.length > 0 ? this.keyTargetProviderId : undefined,
        );
        showAppToast(hostAdminStrings(this.strings.language).save, '', undefined, 'check-circle');
      },
      onClose: (): void => { this.showKeySheet = false; },
    });
  }

  @Builder
  private CodexSignInSheetModal() {
    CodexDeviceSignInSheet({
      store: this.store,
      hostId: this.hostId,
      hostName: this.hostName(),
      agentId: this.agentId,
      agentName: this.agent()?.name ?? this.agentId,
      signal: this.hostSignal(),
      palette: this.palette,
      language: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onSignedIn: (): void => {
        void this.store.refreshHostAgents(this.hostId).finally((): void => {
          this.syncFromAgent(false);
        });
      },
      onClose: (): void => { this.showCodexSignInSheet = false; },
    });
  }

  private setupHint(): string {
    const agent = this.agent();
    return agent ? manualSetupHint(agent, this.strings.language) : '';
  }

  private updateLabel(): string {
    const agent = this.agent();
    return agent ? `${agentUpdateLabel(agent, this.strings.language)} ${agent.latestVersion ?? ''}` : '';
  }

  @Builder
  private LogSheetModal() {
    // The open log keeps its last lines when the task ends, without a cancel action.
    if (this.agent() !== undefined) {
      HarnessLogSheet({
        agentName: this.agent()?.name ?? '',
        task: this.agent()?.task,
        palette: this.palette,
        language: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        onCancelTask: (): Promise<void> => this.store.cancelHostAgentTask(this.hostId, this.agentId),
        onRetry: async (): Promise<void> => {
          const ag = this.agent();
          if (ag !== undefined) await retryAgentTask(this.store, this.hostId, ag);
        },
        onClose: (): void => { this.showLogSheet = false; },
      });
    }
  }

  private t(en: string, zh: string): string {
    return usageLimitsText(this.strings.language, en, zh);
  }

  private plan(initial: RichAgentStatus): UsageLimitsCard {
    return agentSubscriptionCard(this.agent() ?? initial, this.hostId, this.hostName(), this.online(), this.store.usageLimitHosts);
  }

  private async checkPlan(): Promise<void> {
    if (!this.online() || this.checkingPlan) return;
    this.checkingPlan = true;
    this.checkFailed = false;
    try {
      await this.store.refreshUsageLimit(this.hostId, this.agentId);
      if (!this.closed) await this.store.refreshHostAgents(this.hostId);
    } catch {
      if (!this.closed) this.checkFailed = true;
    } finally {
      if (!this.closed) this.checkingPlan = false;
    }
  }

  private alternatives(): RichAgentStatus[] {
    const current = this.agent();
    return (this.store.hostRichAgentsByHost[this.hostId] ?? []).filter((other: RichAgentStatus): boolean =>
      other.id !== this.agentId && other.harnessId === current?.harnessId && other.enabled && other.available &&
      !other.hidden && !other.officialDisabled && other.subscription !== undefined &&
      other.subscription.stoppedAt === undefined && other.signIn === 'signed-in' && !this.isSignInExpired(other) &&
      (other.account?.id && current?.account?.id ? other.account.id !== current.account.id :
        other.account?.email !== current?.account?.email));
  }

  @Builder
  private Subscription(initial: RichAgentStatus | undefined) {
    if (initial !== undefined) {
      UsageSubscriptionPanel({
        embedded: true, onSwitch: () => { this.choosingAccount = !this.choosingAccount; },
        card: this.plan(initial), language: this.strings.language, palette: this.palette, textSizeIndex: this.store.textSizeIndex,
        loginNote: agentLoginNote(this.strings.language, this.offersCodexDeviceSignIn(), this.hostName()),
        now: Date.now(), refreshing: this.checkingPlan, onRefresh: (): void => { void this.checkPlan(); },
        onSave: (key: string, change: SubscriptionChange, retry?: UsageLimitsPlace[]) =>
          this.store.saveUsageSubscription(key, change, retry),
      });
      if (this.checkFailed) {
        Text(this.t('Couldn’t check the plan. Try again.', '检查失败，请重试。'))
          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.dangerStrong);
      }
      if (this.agent()?.subscription?.stoppedAt !== undefined || subscriptionRisk(this.plan(initial), Date.now()) === 'soon') {
        if (this.choosingAccount) {
          if (this.offersCodexDeviceSignIn()) {
            Button(this.t('Sign in with another account', '用另一个账号登录'))
              .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.control)
              .backgroundColor(this.palette.card).constraintSize({ minHeight: 44 }).enabled(this.online())
              .onClick((): void => { this.showCodexSignInSheet = true; });
          } else {
            Text(this.t(`Sign in with another account on ${this.hostName()}.`, `到 ${this.hostName()} 上换个账号登录。`))
              .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink);
          }
          ForEach(this.alternatives(), (other: RichAgentStatus) => {
            Button(this.t(`View ${other.name}`, `查看${other.name}`))
              .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.control)
              .backgroundColor(this.palette.card).constraintSize({ minHeight: 44 })
              .onClick((): void => { this.onOpenAgent(other.id); });
          }, (other: RichAgentStatus): string => other.id + '/' + this.store.hostAdminRevision);
        }
      }
    }
  }

  @Builder
  private Enabled() {
    Row() {
      Text(hostAdminStrings(this.strings.language).agentEnabledLabel)
        .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
      AgentSwitch({
        store: this.store, hostId: this.hostId, agentId: this.agentId, agentName: this.agent()?.name ?? '',
        on: this.agent()?.enabled === true, usable: this.online() && !this.busy,
        palette: this.palette, language: this.strings.language,
      });
    }.width('100%');
    if (this.agent()?.registered !== false && this.agent() !== undefined) {
      Text(yuyuAgentText(this.strings.language).viewing.replace('{name}', this.accountLabel())).fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.palette.ink2).width('100%').margin({ top: 6 });
      if (this.store.hostSettingsByHost[this.hostId]?.general.defaultAgent !== undefined &&
        this.store.canSetHostDefaultAgent(this.hostId, this.agentId)) {
        if (this.store.configuredStartAgentId(this.hostId) === this.agentId) {
          Text(yuyuAgentText(this.strings.language).defaultLabel)
            .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint).padding(6).borderRadius(8).margin({ top: 8 });
        } else {
          Button(yuyuAgentText(this.strings.language).setDefault)
            .width('100%').constraintSize({ minHeight: 44 }).borderRadius(12).margin({ top: 8 })
            .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.control)
            .backgroundColor(this.palette.controlTint).enabled(this.online() && !this.busy)
            .accessibilityText(yuyuAgentText(this.strings.language).setDefault + ' ' + this.accountLabel())
            .onClick((): void => this.setDefault());
        }
      }
      if (!SUBSCRIPTION_DATES) {
        this.RemoveAccount();
      }
    }
  }

  @Builder
  private RemoveAccount() {
    Button(yuyuAgentText(this.strings.language).removeAccount)
      .width('100%').constraintSize({ minHeight: 44 }).borderRadius(12).margin({ top: 8 })
      .fontSize(scaledFont(14, this.store.textSizeIndex))
      .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
      .accessibilityText(yuyuAgentText(this.strings.language).removeAccount + ' ' + this.accountLabel())
      .enabled(this.online() && !this.busy && this.store.hostSettingsByHost[this.hostId]?.disabledAgents !== undefined)
      .onClick((): void => this.confirmRemoveAgent());
  }

  @Builder
  private DeviceLogin() {
    if (this.offersCodexDeviceSignIn()) {
      Divider().color(this.palette.lineSubtle);
      Button(codexSignInText(this.strings.language).buttonLabel)
        .width('100%').height(40).borderRadius(10)
        .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600)
        .fontColor(this.online() && !this.busy ? this.palette.onFill : this.palette.ink3)
        .backgroundColor(this.online() && !this.busy ? this.palette.control : this.palette.subtle)
        .enabled(this.online() && !this.busy)
        .onClick((): void => { this.showCodexSignInSheet = true; });
      Text(codexSignInText(this.strings.language).securityNote)
        .fontSize(scaledFont(12, this.store.textSizeIndex))
        .fontColor(this.palette.ink3)
        .width('100%');
    }
  }

  @Builder
  private SignOut() {
    if (this.agent()?.account?.signedIn && this.agent()?.supportsLogout) {
      Button(hostAdminStrings(this.strings.language).agentSignOut)
        .width('100%').height(38).borderRadius(10)
        .fontSize(scaledFont(13.5, this.store.textSizeIndex))
        .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
        .onClick((): void => toastFailure(
          this.store.logoutHostAgent(this.hostId, this.agentId), this.strings.language));
    }
  }

  private quota(): string {
    if (this.agent()?.subscription?.stoppedAt !== undefined || this.isSignInExpired(this.agent())) return '';
    const cards = this.store.usageLimits.cards.filter(card => !card.provider &&
      card.places.some(place => place.hostId === this.hostId && place.agentId === this.agentId));
    const item = usageLimitsFullest(cards, Date.now())?.window;
    if (!item) return '';
    return usageLimitsShortName(item.limit, this.strings.language) + ' ' +
      formattedPlanPercent(item.percent, this.store.planLimitDisplayMode, item.reached);
  }

  private refreshHeight(): number {
    return Math.max(30, scaledFont(30, this.store.textSizeIndex));
  }

  @Builder
  private PlanAccount() {
    Column() {
      this.Subscription(this.agent());
      Column({ space: 4 }) {
        Divider().color(this.palette.lineSubtle);
        Row({ space: 12 }) {
          Column({ space: 2 }) {
            Text(this.agent()?.account?.label ?? this.agent()?.account?.plan ??
              hostAdminStrings(this.strings.language).agentNotSignedIn)
              .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
            if (this.accountEmail()) {
              Row({ space: 6 }) {
                Text(this.accountEmail()).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink3)
                  .flexShrink(1);
                YuyuIcon({ icon: this.emailCopied ? 'check' : 'copy', iconSize: 14,
                  tint: this.emailCopied ? this.palette.success : this.palette.ink3 });
              }.accessibilityGroup(true).onClick((): void => this.copyAccountEmail(this.accountEmail()));
            }
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          Button(hostAdminStrings(this.strings.language).refresh)
            .height(this.refreshHeight()).padding({ left: 10, right: 10 }).borderRadius(this.refreshHeight() / 2)
            .responseRegion({ x: 0, y: (this.refreshHeight() - 44) / 2, width: '100%', height: 44 })
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
            .enabled(this.online() && !this.busy)
            .onClick((): void => toastFailure(
              this.store.refreshHostAgentAccount(this.hostId, this.agentId), this.strings.language));
        }.width('100%').padding({ top: 6, bottom: 6 });
        this.DeviceLogin();
        Divider().color(this.palette.lineSubtle);
        Row({ space: 5 }) {
          Text(this.t('View limits for this account', '看这个账号的额度'))
            .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink).layoutWeight(1);
          if (this.quota()) {
            Text(this.quota()).fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontColor(this.palette.ink2);
          }
          YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.ink3 });
        }.width('100%').constraintSize({ minHeight: 44 }).accessibilityGroup(true)
          .onClick((): void => this.onOpenLimits(this.hostId, this.agentId));
        this.SignOut();
      }.width('100%').padding({ left: 14, right: 14, bottom: 14 });
    }.width('100%').backgroundColor(this.palette.card).borderRadius(18).clip(true)
      .border({ width: 1, color: this.palette.lineSubtle });
    Text(this.t(`Dates and email are stored only on ${this.hostName()}.`, `日期和邮箱只存在 ${this.hostName()} 上。`))
      .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink3).padding({ left: 4, right: 4 });
  }

  @Builder
  private PlainAccount() {
    Column({ space: 10 }) {
      if (SUBSCRIPTION_DATES && this.isSignInExpired(this.agent())) {
        Text(agentLoginNote(this.strings.language, this.offersCodexDeviceSignIn(), this.hostName()))
          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink)
          .width('100%').padding(12).borderRadius(12).backgroundColor(this.palette.attTint);
      }
      Row() {
        Column({ space: 2 }) {
          Text(this.agent()?.account?.signedIn && this.agent()?.signIn !== 'required' &&
            this.agent()?.signIn !== 'expired' && (!SUBSCRIPTION_DATES || !this.agent()?.credentialExpired)
            ? (this.agent()?.account?.label ?? hostAdminStrings(this.strings.language).agentSignedIn)
            : hostAdminStrings(this.strings.language).agentNotSignedIn)
            .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink);
          if (this.agent()?.account?.plan !== undefined) {
            Text(this.agent()?.account?.plan ?? '').fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
          }
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);

        Button(hostAdminStrings(this.strings.language).refresh)
          .height(30).padding({ left: 10, right: 10 }).borderRadius(15)
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
          .enabled(this.online() && !this.busy)
          .onClick((): void => toastFailure(
            this.store.refreshHostAgentAccount(this.hostId, this.agentId), this.strings.language));
      }.width('100%');

      if (this.accountEmail().length > 0) {
        Divider().color(this.palette.lineSubtle);
        Row({ space: 10 }) {
          Text(hostAdminStrings(this.strings.language).agentEmail)
            .fontSize(scaledFont(14.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink);
          Row({ space: 6 }) {
            Text(this.accountEmail())
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .fontColor(this.palette.ink2)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .textAlign(TextAlign.End)
              .layoutWeight(1);
            YuyuIcon({
              icon: this.emailCopied ? 'check' : 'copy',
              iconSize: 14,
              tint: this.emailCopied ? this.palette.success : this.palette.ink3,
            });
          }
          .alignItems(VerticalAlign.Center)
          .layoutWeight(1);
        }
        .width('100%')
        .padding({ top: 6, bottom: 6, left: 4, right: 4 })
        .borderRadius(8)
        .stateStyles({
          pressed: { .backgroundColor(this.palette.hover) },
          normal: { .backgroundColor(Color.Transparent) },
        })
        .onClick((): void => {
          this.copyAccountEmail(this.accountEmail());
        });
      }

      if (SUBSCRIPTION_DATES && (this.agent()?.account || this.isSignInExpired(this.agent()))) {
        Button(this.t('View limits for this account', '看这个账号的额度'))
          .width('100%').constraintSize({ minHeight: 44 })
          .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.control)
          .backgroundColor(this.palette.controlTint)
          .onClick((): void => this.onOpenLimits(this.hostId, this.agentId));
      }

      this.DeviceLogin();
      this.SignOut();
    }
    .padding(14).borderRadius(14).backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line }).width('100%');
  }

  @Builder
  private Account() {
    if (this.shouldShowAccountSection(this.agent())) {
      Column({ space: 10 }) {
        Text(hostAdminStrings(this.strings.language).agentAccountSection)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
          .fontColor(this.palette.ink3).padding({ left: 4 });
        if (SUBSCRIPTION_DATES && this.agent()?.subscription) {
          this.PlanAccount();
        } else {
          this.PlainAccount();
        }
      }
      .alignItems(HorizontalAlign.Start).width('100%');
    }
  }

  build() {
    Column() {
      PageTitleBar({
        title: this.agent()?.name ?? hostAdminStrings(this.strings.language).agentDetailTitle,
        backLabel: hostAdminStrings(this.strings.language).back,
        palette: this.palette,
        isDark: this.isDark,
        textStep: this.store.textSizeIndex,
        onBack: (): void => this.onBack(),
      });

      Scroll() {
        Column({ space: 16 }) {
          if (this.agent() === undefined) {
            Column({ space: 8 }) {
              Text(this.loadingAgent
                ? hostAdminStrings(this.strings.language).loading
                : hostAdminStrings(this.strings.language).agentNotFound)
                .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
            }
            .padding(16)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%')
            .alignItems(HorizontalAlign.Start);
          } else {
            // Expired sign-in warning banner
            if (!SUBSCRIPTION_DATES && this.isSignInExpired(this.agent())) {
              Row({ space: 8 }) {
                YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.warning });
                Text(providersThemesStrings(this.strings.language).agentExpiredBanner)
                  .fontSize(scaledFont(13, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
              }
              .padding(12)
              .borderRadius(12)
              .backgroundColor(this.palette.warningTint)
              .width('100%');
            }

            if (SUBSCRIPTION_DATES) {
              Column() {
                this.Enabled();
              }.padding(14).borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line }).width('100%');
              this.Account();
            }

            Column({ space: 12 }) {
              if (!SUBSCRIPTION_DATES) {
                this.Enabled();
                Divider().color(this.palette.lineSubtle);
              }

              Column({ space: 6 }) {
                Row() {
                  Text(hostAdminStrings(this.strings.language).agentRenameAction)
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3).layoutWeight(1);
                  if (this.agent()?.harnessName !== undefined && this.agent()?.harnessName !== this.agent()?.name) {
                    Text(this.agent()?.harnessName ?? '')
                      .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  }
                }.width('100%');
                Row({ space: 8 }) {
                  TextInput({ text: this.nameDraft })
                    .height(40).borderRadius(10).backgroundColor(this.palette.subtle)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontColor(this.palette.ink)
                    .enabled(this.online() && !this.renameBusy)
                    .layoutWeight(1)
                    .onChange((v: string): void => {
                      this.nameDraft = v;
                      this.nameTouched = true;
                      this.renameError = '';
                    });
                  Button(this.renameBusy
                    ? hostAdminStrings(this.strings.language).loading
                    : hostAdminStrings(this.strings.language).save)
                    .height(40).padding({ left: 14, right: 14 }).borderRadius(10)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontWeight(600)
                    .fontColor(this.canSaveName() ? this.palette.onFill : this.palette.ink3)
                    .backgroundColor(this.canSaveName() ? this.palette.control : this.palette.subtle)
                    .enabled(this.canSaveName())
                    .onClick((): void => { void this.submitRename(); });
                }.width('100%');
                if (isAgentNameTooLong(this.nameDraft)) {
                  Text(hostAdminStrings(this.strings.language).agentNameTooLong)
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.dangerStrong);
                } else if (this.renameError.length > 0) {
                  Text(this.renameError)
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.dangerStrong);
                }
              }.alignItems(HorizontalAlign.Start).width('100%');

              // The host colors only the agents added beside a harness's own.
              if (this.agent()?.added) {
                Column({ space: 6 }) {
                  Text(hostAdminStrings(this.strings.language).agentColorLabel)
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  Row({ space: 8 }) {
                    ForEach(AGENT_DOT_COLORS, (c: AgentDotColor) => {
                      Stack() {
                        Column().width(22).height(22).borderRadius(11).backgroundColor(c.hex);
                        if (this.agent()?.color === c.hex) {
                          YuyuIcon({ icon: 'check', iconSize: 12, tint: '#FFFFFF' });
                        }
                      }
                      .width(26).height(26).borderRadius(13)
                      .onClick((): void => {
                        void this.change(async (): Promise<void> => {
                          await this.store.setHostAgentColor(this.hostId, this.agentId, c.id);
                        });
                      });
                    }, (c: AgentDotColor): string => c.id);
                  }
                }.alignItems(HorizontalAlign.Start).width('100%');
              }

              if (this.agent()?.takesProgram) {
                Column({ space: 6 }) {
                  Text(hostAdminStrings(this.strings.language).agentBinaryPath)
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  Row({ space: 8 }) {
                    TextInput({ text: this.binaryDraft, placeholder: this.agent()?.program ?? yuyuAgentText(this.strings.language).binaryHint })
                      .placeholderColor(this.palette.faint)
                      .height(40).borderRadius(10).backgroundColor(this.palette.subtle).layoutWeight(1)
                      .fontFamily(MONO_FONT_FAMILY).fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink)
                      .enabled(this.online() && !this.busy)
                      .onChange((v: string): void => {
                        if (v === this.binaryDraft) return;
                        this.binaryDraft = v;
                        this.binaryTouched = v.trim() !== (this.agent()?.binary ?? '');
                      });
                    AgentSaveButton({
                      label: hostAdminStrings(this.strings.language).save, usable: this.canSaveBinary(),
                      palette: this.palette, textStep: this.store.textSizeIndex,
                      onSave: (): void => { void this.saveBinary(); },
                    });
                  }.width('100%');
                  Text(hostAdminStrings(this.strings.language).agentBinaryNote.replace('{harness}', this.harnessName()))
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                }.alignItems(HorizontalAlign.Start).width('100%');
              }

              if (this.modes().length > 0) {
                Column({ space: 6 }) {
                  Text(providersThemesStrings(this.strings.language).agentModePickerLabel)
                    .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  Flex({ wrap: FlexWrap.Wrap }) {
                    AgentChoice({
                      label: this.strings.language === 'zh-CN' ? '默认' : 'Default',
                      chosen: this.startMode().length === 0,
                      usable: this.online() && !this.busy, palette: this.palette, textStep: this.store.textSizeIndex,
                      onChoose: (): void => this.setStartMode(''),
                    });
                    ForEach(this.modes(), (mode: ConfigChoice) => {
                      AgentChoice({
                        label: wordedText(mode.nameMessage, mode.name, this.strings.language),
                        chosen: this.startMode() === mode.value,
                        usable: this.online() && !this.busy, palette: this.palette, textStep: this.store.textSizeIndex,
                        onChoose: (): void => this.setStartMode(mode.value),
                      });
                    }, (mode: ConfigChoice): string => mode.value);
                    if (this.storedUnlistedStartModeLabel().length > 0) {
                      AgentChoice({
                        label: this.storedUnlistedStartModeLabel(),
                        chosen: true,
                        usable: this.online() && !this.busy, palette: this.palette, textStep: this.store.textSizeIndex,
                        onChoose: (): void => {},
                      });
                    }
                  }.width('100%');
                }.alignItems(HorizontalAlign.Start).width('100%');
              }
            }
            .padding(14).borderRadius(14).backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line }).width('100%');

            if (!SUBSCRIPTION_DATES) {
              this.Account();
            }

            // API key section
            if (this.agent()?.supportsApiKey || this.agent()?.apiKey !== undefined) {
              Column({ space: 8 }) {
                Text(hostAdminStrings(this.strings.language).agentApiKeySection)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                  .fontColor(this.palette.ink3).padding({ left: 4 });
                Row({ space: 8 }) {
                  Column({ space: 2 }) {
                    Text(this.agent()?.apiKey?.set
                      ? (this.agent()?.apiKey?.hint ?? hostAdminStrings(this.strings.language).agentApiKeySet)
                      : hostAdminStrings(this.strings.language).agentApiKeyUnset)
                      .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.ink);
                    if (this.agent()?.apiKey?.env !== undefined) {
                      Text(this.agent()?.apiKey?.env ?? '').fontSize(scaledFont(11.5, this.store.textSizeIndex))
                        .fontFamily(MONO_FONT_FAMILY).fontColor(this.palette.ink3);
                    }
                  }.alignItems(HorizontalAlign.Start).layoutWeight(1);

                  Button(hostAdminStrings(this.strings.language).agentSetApiKey)
                    .height(32).padding({ left: 10, right: 10 }).borderRadius(12)
                    .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                    .onClick((): void => {
                      const agent = this.agent();
                      if (!agent) return;
                      this.keyTargetProviderId = '';
                      this.keyTargetTitle = `${agent.name} · ${hostAdminStrings(this.strings.language).agentApiKeySection}`;
                      this.keyTargetEnv = agent.apiKey?.env ?? '';
                      this.showKeySheet = true;
                    });

                  if (this.agent()?.apiKey?.set) {
                    Button(hostAdminStrings(this.strings.language).agentClearApiKey)
                      .height(32).padding({ left: 10, right: 10 }).borderRadius(12)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
                      .onClick((): void => toastFailure(
                        this.store.clearHostAgentApiKey(this.hostId, this.agentId), this.strings.language));
                  }
                }
                .padding(14).borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line }).width('100%');
              }
              .alignItems(HorizontalAlign.Start).width('100%');
            }

            // Providers section
            if ((this.agent()?.providers.length ?? 0) > 0) {
              Column({ space: 8 }) {
                Text(hostAdminStrings(this.strings.language).agentProvidersSection)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600)
                  .fontColor(this.palette.ink3).padding({ left: 4 });
                Column() {
                  ForEach(this.agent()?.providers ?? [], (prov: AgentProviderInfo, idx: number) => {
                    Column() {
                      if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                      Row({ space: 8 }) {
                        ProviderMark({ palette: this.palette, name: prov.name, presetId: prov.id })
                        Column({ space: 2 }) {
                          Text(prov.name).fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontWeight(FontWeight.Medium).fontColor(this.palette.ink);
                          Text(prov.connected
                            ? hostAdminStrings(this.strings.language).connected
                            : (this.providerNeedsSignIn(prov) || !this.providerTakesKey(prov)
                              ? hostAdminStrings(this.strings.language).agentNotSignedIn
                              : hostAdminStrings(this.strings.language).agentApiKeyUnset))
                            .fontSize(scaledFont(12, this.store.textSizeIndex))
                            .fontColor(prov.connected ? this.palette.success : this.palette.ink3);
                        }.alignItems(HorizontalAlign.Start).layoutWeight(1);

                        if (this.providerTakesKey(prov)) {
                          Button(hostAdminStrings(this.strings.language).agentSetApiKey)
                            .height(30).padding({ left: 10, right: 10 }).borderRadius(12)
                            .fontSize(scaledFont(12, this.store.textSizeIndex))
                            .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                            .onClick((): void => {
                              this.keyTargetProviderId = prov.id;
                              this.keyTargetTitle = prov.name;
                              this.keyTargetEnv = prov.apiKey?.env ?? '';
                              this.showKeySheet = true;
                            });
                        }
                      }
                      .padding({ left: 14, right: 14, top: 11, bottom: 11 }).width('100%');
                    }
                  }, (prov: AgentProviderInfo): string => `${prov.id}:${prov.name}:${prov.connected}:${this.providerTakesKey(prov)}:${this.providerNeedsSignIn(prov)}`);
                }
                .borderRadius(14).backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line }).width('100%');
              }
              .alignItems(HorizontalAlign.Start).width('100%');
            }

            if (this.isAntigravityAgent() && this.agyAutoCompactSupported()) {
              this.AgyAutoCompactSection();
            } else if (this.autoCompact !== null) {
              Column() {
                AgentCompactCard({
                  settings: this.autoCompact,
                  palette: this.palette,
                  language: this.strings.language,
                  textSizeIndex: this.store.textSizeIndex,
                  usable: this.online() && !this.busy,
                  onSave: (model?: string, value?: number): Promise<void> => this.saveCompact(model, value),
                });
              }
              .padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }

            if (this.claudeSettings !== null) {
              Column({ space: 8 }) {
                Text(yuyuAgentText(this.strings.language).promptCache)
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontWeight(600).fontColor(this.palette.ink3);
                Row({ space: 6 }) {
                  ForEach([''].concat(PROMPT_CACHE_TTLS), (ttl: string) => {
                    Button(this.promptCacheLabel(ttl))
                      .height(30).padding({ left: 12, right: 12 }).borderRadius(15)
                      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                      .fontColor((this.claudeSettings?.promptCacheTtl ?? '') === ttl ? this.palette.onFill : this.palette.ink2)
                      .backgroundColor((this.claudeSettings?.promptCacheTtl ?? '') === ttl ? this.palette.control : this.palette.subtle)
                      .enabled(this.online() && !this.busy)
                      .onClick((): void => { void this.savePromptCache(ttl.length > 0 ? ttl : undefined); });
                  }, (ttl: string): string => ttl);
                }.width('100%');
                Text(yuyuAgentText(this.strings.language).nextSession)
                  .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
              }
              .alignItems(HorizontalAlign.Start)
              .padding(14).borderRadius(14).backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line }).width('100%');
            }

            // Harness Install / Update / Task Log / Uninstall
            Column({ space: 8 }) {
              if (this.agent()?.task !== undefined) {
                Row({ space: 8 }) {
                  if (this.agent()?.task?.status === 'running') {
                    TurnDots({ phase: 'chase', color: this.palette.ink3, dotGridSize: 16 });
                  }
                  Text(hostAdminStrings(this.strings.language).agentViewTaskLog)
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontColor(this.palette.control).layoutWeight(1);
                  YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.control });
                }
                .padding(12).borderRadius(12).backgroundColor(this.palette.controlTint).width('100%')
                .onClick((): void => { this.showLogSheet = true; });
              }

              if (this.agent()?.manualSetup !== undefined) {
                Text(this.setupHint())
                  .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2);
              } else if (this.agent()?.installed === false && !this.agent()?.custom) {
                Button(hostAdminStrings(this.strings.language).agentInstallAction)
                  .width('100%').height(42).borderRadius(12)
                  .fontSize(scaledFont(14.5, this.store.textSizeIndex)).fontWeight(600)
                  .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                  .onClick((): void => { toastFailure(this.store.installHostAgentMethod(this.hostId, this.agentId), this.strings.language); });
              } else if (this.agent()?.updateOnOwnPage) {
                Row({ space: 8 }) {
                  Button(this.updateLabel())
                    .height(40).borderRadius(12).layoutWeight(1)
                    .fontSize(scaledFont(14, this.store.textSizeIndex)).fontWeight(600)
                    .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                    .onClick((): void => { toastFailure(this.store.updateHostAgent(this.hostId, this.agentId), this.strings.language); });
                  if (this.agent()?.updateAvailable) {
                    Button(hostAdminStrings(this.strings.language).agentSkipUpdate)
                      .height(40).padding({ left: 12, right: 12 }).borderRadius(12)
                      .fontSize(scaledFont(13, this.store.textSizeIndex))
                      .fontColor(this.palette.ink2).backgroundColor(this.palette.subtle)
                      .onClick((): void => { void this.change((): Promise<void> => this.store.skipHostAgentUpdate(this.hostId, this.agentId)); });
                  }
                }.width('100%');
              }

              if (this.agent()?.registered === false && !this.agent()?.custom && this.agent()?.supportsUninstall) {
                if (this.confirmRemove === this.uninstallTarget()) {
                  Row({ space: 10 }) {
                    Button(hostAdminStrings(this.strings.language).cancel)
                      .height(38).borderRadius(10).layoutWeight(1)
                      .fontColor(this.palette.ink).backgroundColor(this.palette.subtle)
                      .onClick((): void => { this.confirmRemove = ''; });
                    Button(hostAdminStrings(this.strings.language).agentUninstallAction)
                      .height(38).borderRadius(10).layoutWeight(1)
                      .fontColor('#FFFFFF').backgroundColor(this.palette.dangerStrong)
                      .enabled(this.online() && !this.busy)
                      .onClick((): void => { void this.confirmUninstallHarness(); });
                  }.width('100%');
                } else {
                  Button(hostAdminStrings(this.strings.language).agentUninstallAction)
                    .width('100%').height(40).borderRadius(12)
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.dangerStrong).backgroundColor(this.palette.dangerTint)
                    .enabled(this.online() && !this.busy)
                    .onClick((): void => { this.confirmRemove = this.uninstallTarget(); });
                }
              }
            }
            .width('100%');
            if (SUBSCRIPTION_DATES && this.agent()?.registered !== false && this.agent() !== undefined) {
              this.RemoveAccount();
            }
          }
        }
        .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
        .width('100%');
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .scrollBar(BarState.Off);

      Column().width(0).height(0).bindSheet($$this.showKeySheet, this.KeySheetModal, {
        height: SheetSize.FIT_CONTENT,
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
      Column().width(0).height(0).bindSheet(this.showLogSheet && this.agent() !== undefined, this.LogSheetModal, {
        height: SheetSize.LARGE,
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.desk,
        onDisappear: (): void => { this.showLogSheet = false; },
      });
      Column().width(0).height(0).bindSheet($$this.showCodexSignInSheet, this.CodexSignInSheetModal, {
        detents: [SheetSize.MEDIUM, SheetSize.LARGE],
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.desk,
        onDisappear: (): void => { this.showCodexSignInSheet = false; },
      });
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.palette.desk);
  }
}
