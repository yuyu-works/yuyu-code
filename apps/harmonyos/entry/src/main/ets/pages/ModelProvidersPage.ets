// Model Providers management page (`g11-computers`): each provider with its key, addresses, balance and
// models, and the agents it is on for.

import { common } from '@kit.AbilityKit';
import type {
  AgentProviderBindingConfig,
  AgentProvidersConfig,
  DiscoveredConfigProvider,
  HostModelProvider,
  HostSummary,
  ProviderCategory,
  ProviderEndpoints,
  ProviderModel,
  ProviderPreset,
  ProviderSyncModelsResult,
  ProviderTestResult,
  RichAgentStatus,
} from '@yuyu/kit';
import {
  consoleInText,
  formatProviderBalance,
  formatProviderCompactPrice,
  formatProviderContextTokens,
  presetConsoleName,
  presetDescription,
  presetDisplayName,
  PROVIDER_CONTEXT_PRESETS,
  providerEnabledModelCount,
} from '@yuyu/kit';
import type { AppStore, HostEventUnsubscribe } from '../state/AppStore';
import { friendlyErrorWords, friendlyServiceErrorWords } from '../state/ErrorWords';
import type { HostWireEvent } from '../state/LiveSessions';
import {
  addModelEdit,
  addressEdit,
  addressFields,
  firstSyncPicks,
  modelEdit,
  ProviderEdit,
  providerSaveQueue,
  ProviderSaveOutcome,
  readProviderNow,
  rebasedAddresses,
  removeProviderNow,
  saveProviderEdit,
  saveProviderKey,
  saveProviderSync,
  settingEdit,
  syncGoneModels,
  toggledPick,
  WaitingProviderEdit,
  withWaitingEdits,
} from '../state/ProviderEdits';
import type { ProviderAddressFields, ProviderSyncGone, ProviderSyncPicks } from '../state/ProviderEdits';
import {
  changedProviderModels,
  createModelProvider,
  discoverConfigProviders,
  filterPresetsByCategory,
  importDiscoveredProvider,
  listAllAgentProviders,
  listModelProviders,
  listProviderPresets,
  PRESET_PICKER_CATEGORIES,
  ProvidersRpcCaller,
  refreshModelProviderBalance,
  syncModelProviderModels,
  testModelProvider,
} from '../state/ProvidersProtocol';
import type { ThemePalette } from '../theme/Palette';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import { classifyHostLoadFailure, hostLoadFailureReason, hostSettingsLoadFailedTitle } from '../yuyu/YuyuServerCopy';
import type { HostLoadFailure } from '../yuyu/YuyuServerCopy';
import type { AppLanguage } from '../theme/Strings';
import { MONO_FONT_FAMILY, scaledFont } from '../theme/Typography';
import { HostIcon } from '../components/HostIcon';
import { YuyuIcon } from '../components/YuyuIcon';
import { ProviderMark } from '../components/ProviderMark';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import {
  agentsTakingProviders,
  ProviderAgentPicks,
  ProviderAgentsSection,
  reachesProvider,
  switchProviderForAgents,
} from '../components/ProviderAgents';
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY, TOP_INSET_KEY } from '../entryability/EntryAbility';
import { BackArrow } from '../components/BackStep';
import { Scrim } from '../components/Scrim';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

/** Shown for the moment between a provider's removal and the page leaving it. */
const NO_PROVIDER: HostModelProvider = {
  id: '', name: '', category: 'custom', enabled: false, hasKey: false, endpoints: {}, models: [],
};

@Component
export struct ModelProvidersPage {
  @StorageProp(TOP_INSET_KEY) topInset: number = 0;
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;

  @ObjectLink @Watch('syncOnline') store: AppStore;
  @Prop hostId: string;
  @Prop palette: ThemePalette;
  @Prop lang: AppLanguage = 'en';
  @Prop isDark: boolean = false;
  @Prop textScaleIndex: number = 2;
  onBack: () => void = () => {};
  onOpenAgent?: (agentId: string) => void;

  @State viewMode: 'list' | 'detail' | 'wizard' = 'list';
  @State loading: boolean = false;
  @State loadError: string = '';
  @State loaded: boolean = false;
  @State loadFailure: HostLoadFailure | null = null;
  private loadSeq: number = 0;
  private wasOnline: boolean = false;
  private alive: boolean = false;
  private unsubConn: (() => void) | null = null;
  /** What the computer last said, with the changes on their way to it. */
  @State providers: HostModelProvider[] = [];
  private confirmed: HostModelProvider[] = [];
  private waiting: WaitingProviderEdit[] = [];
  private closed: boolean = false;
  @State presets: ProviderPreset[] = [];
  @State discovered: DiscoveredConfigProvider[] = [];
  /** What each agent uses; `agentConfigsRead` is false until it is known. */
  @State agentConfigs: Record<string, AgentProvidersConfig> = {};
  @State agentConfigsRead: boolean = false;
  @State changingAgents: string[] = [];
  @State importingId: string = '';

  // Detail state
  @State selectedId: string = '';
  @State apiKeyDraft: string = '';
  @State endpointAnthropic: string = '';
  @State endpointChat: string = '';
  @State endpointResponses: string = '';
  /** The addresses the fields were filled with, to tell which ones were typed over. */
  private endpointsShown: ProviderAddressFields = { anthropic: '', openaiChat: '', openaiResponses: '' };
  @State savingDetail: boolean = false;
  /** Why the last change was not saved. */
  @State saveProblem: string = '';
  @State testingConnection: boolean = false;
  @State testResult: ProviderTestResult | null = null;
  @State refreshingBalance: boolean = false;
  @State syncingModels: boolean = false;
  @State syncDiff: ProviderSyncModelsResult | null = null;
  @State syncPicks: ProviderSyncPicks = { add: [], remove: [] };
  @State syncSheetOpen: boolean = false;
  @State addModelSheetOpen: boolean = false;
  @State newModelId: string = '';
  @State newModelName: string = '';
  @State newModelContext: number = 200000;
  @State contextPickerModelId: string = '';
  @State contextSheetOpen: boolean = false;
  @State removeConfirmOpen: boolean = false;

  // 3-step Wizard state
  @State wizardStep: number = 1;
  @State wizardPreset: ProviderPreset | null = null;
  @State wizardPresetQuery: string = '';
  @State wizardName: string = '';
  @State wizardApiKey: string = '';
  @State wizardAnthropic: string = '';
  @State wizardChat: string = '';
  @State wizardResponses: string = '';
  @State wizardModels: ProviderModel[] = [];
  @State wizardCustomModelId: string = '';
  @State wizardSubmitting: boolean = false;
  /** The agents to turn the new provider on for; none until the user picks them. */
  @State wizardAgents: string[] = [];

  private unsubEvents: HostEventUnsubscribe | null = null;
  private rereading: boolean = false;
  private configsChanged: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
    this.unsubEvents = this.store.onHostEvent((hostId: string, ev: HostWireEvent): void => {
      if (hostId !== this.hostId) return;
      if (ev.type === 'providers.changed') void this.rereadProviders();
      if (ev.type === 'agentProviders.changed') void this.rereadAgentConfigs();
    });
    this.unsubConn = this.store.onHostConnectionChange((changedHostId: string): void => {
      if (changedHostId.length === 0 || changedHostId === this.hostId) {
        this.syncOnline();
      }
    });
    this.syncOnline();
    void this.store.refreshHostAgents(this.hostId);
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.closed = true;
    this.unsubEvents?.();
    this.unsubEvents = null;
    if (this.unsubConn !== null) {
      this.unsubConn();
      this.unsubConn = null;
    }
  }

  private agents(): RichAgentStatus[] {
    const _rev = this.store.hostAdminRevision;
    void _rev;
    return agentsTakingProviders(this.store.hostRichAgentsByHost[this.hostId] ?? []);
  }

  private host(): HostSummary | undefined {
    for (let i = 0; i < this.store.hosts.length; i++) {
      if (this.store.hosts[i].id === this.hostId) return this.store.hosts[i];
    }
    return undefined;
  }

  private isOnline(): boolean {
    const _rev = this.store.hostConnectionRev;
    void _rev;
    return this.store.isHostConnected(this.hostId);
  }

  syncOnline(): void {
    if (!this.alive) return;
    const online = this.isOnline();
    if (online && !this.wasOnline) {
      this.wasOnline = true;
      void this.reloadAll('ifClean');
    } else if (!online) {
      this.wasOnline = false;
      if (this.loading) {
        this.loadSeq++;
        this.loading = false;
      }
    }
  }

  private rpc(): ProvidersRpcCaller {
    return (method: string, params: Object | null): Promise<Object | null> =>
      this.store.requestHost(this.hostId, method, params);
  }

  private selectedProvider(): HostModelProvider | undefined {
    for (let i = 0; i < this.providers.length; i++) {
      if (this.providers[i].id === this.selectedId) return this.providers[i];
    }
    return undefined;
  }

  /**
   * The provider on the page. A builder has to read it here: one handed over as its parameter stays
   * as it was when the page opened.
   */
  private detail(): HostModelProvider {
    return this.selectedProvider() ?? NO_PROVIDER;
  }

  private modelOn(modelId: string): boolean {
    return this.detail().models.some((m: ProviderModel): boolean => m.id === modelId && m.enabled);
  }

  private showProviders(): void {
    this.providers = withWaitingEdits(this.confirmed, this.waiting);
  }

  /** Runs one change after those before it, then shows what the computer has. */
  private change(
    p: HostModelProvider,
    work: () => Promise<ProviderSaveOutcome>,
    modelId: string = '',
  ): Promise<boolean> {
    this.saveProblem = '';
    return providerSaveQueue(this.hostId).run(async (): Promise<boolean> => {
      const outcome = await work();
      this.settle(p, outcome, modelId);
      return outcome.problem === undefined;
    });
  }

  /** Changes a provider's settings, addresses or models; the page shows the change right away. */
  private saveEdit(p: HostModelProvider, edit: ProviderEdit, modelId: string = ''): Promise<boolean> {
    const item: WaitingProviderEdit = { providerId: p.id, edit };
    this.waiting = this.waiting.concat([item]);
    this.showProviders();
    return this.change(p, async (): Promise<ProviderSaveOutcome> => {
      const outcome = await saveProviderEdit(this.rpc(), p.id, edit);
      this.waiting = this.waiting.filter((w: WaitingProviderEdit): boolean => w !== item);
      return outcome;
    }, modelId);
  }

  private settle(p: HostModelProvider, outcome: ProviderSaveOutcome, modelId: string): void {
    if (outcome.problem === 'provider-gone') {
      this.dropProvider(p.id);
    } else if (outcome.provider !== undefined) {
      this.showLatest(outcome.provider);
    } else {
      this.showProviders();
    }
    if (outcome.problem === undefined) return;
    const text = this.problemText(p, outcome, modelId);
    if (this.closed) {
      this.store.showToast(text, '', undefined, 'alert');
    } else if (this.viewMode === 'detail' && this.selectedId === p.id) {
      this.saveProblem = text;
    } else if (outcome.problem === 'provider-gone' && this.viewMode === 'list') {
      this.loadError = text;
    } else {
      this.store.showToast(text, '', undefined, 'alert');
    }
  }

  private showLatest(latest: HostModelProvider): void {
    this.confirmed = this.confirmed.map((c: HostModelProvider): HostModelProvider => c.id === latest.id ? latest : c);
    this.showProviders();
    if (latest.id === this.selectedId) this.refreshAddresses(latest);
  }

  /** Takes a provider the computer no longer has off the page. */
  private dropProvider(id: string): void {
    this.confirmed = this.confirmed.filter((c: HostModelProvider): boolean => c.id !== id);
    if (this.selectedId === id) {
      this.syncSheetOpen = false;
      this.addModelSheetOpen = false;
      this.contextSheetOpen = false;
      this.removeConfirmOpen = false;
      if (this.viewMode === 'detail') this.viewMode = 'list';
      this.selectedId = '';
    }
    this.showProviders();
  }

  private problemText(p: HostModelProvider, outcome: ProviderSaveOutcome, modelId: string): string {
    const t = providersThemesStrings(this.lang);
    const error = outcome.problem === 'unread'
      ? friendlyErrorWords(outcome.error ?? '', this.lang)
      : friendlyServiceErrorWords(outcome.error ?? '', this.lang, 'provider');
    switch (outcome.problem) {
      case 'unread':
        return t.providersSaveUnread.replace('{error}', error);
      case 'provider-gone':
        return t.providersSaveProviderGone.replace('{name}', p.name);
      case 'model-gone':
        return t.providersSaveModelGone.replace('{model}', modelId);
      case 'model-exists':
        return t.providersSaveModelExists.replace('{model}', modelId);
      case 'addresses-changed':
        return t.providersSaveAddressesChanged;
      default:
        return t.providersSaveFailed.replace('{error}', error);
    }
  }

  private async reloadAll(hydrateMode: 'none' | 'ifClean' | 'endpoints' = 'ifClean'): Promise<void> {
    if (!this.isOnline()) return;
    const seq = ++this.loadSeq;
    this.loading = true;
    this.loadFailure = null;
    try {
      const r = this.rpc();
      // In the queue, so that a list read before a save never replaces what the save answered.
      await providerSaveQueue(this.hostId).run(async (): Promise<void> => {
        const list = await listModelProviders(r);
        if (this.closed || seq !== this.loadSeq) return;
        this.confirmed = list;
        this.loadError = '';
        this.loaded = true;
        this.showProviders();
        const cur = this.selectedProvider();
        if (cur !== undefined) {
          if (hydrateMode === 'endpoints') {
            this.fillAddresses(addressFields(cur.endpoints));
            this.endpointsShown = addressFields(cur.endpoints);
          } else if (hydrateMode === 'ifClean') {
            this.refreshAddresses(cur);
          }
        } else if (this.selectedId.length > 0) {
          this.dropProvider(this.selectedId);
        }
      });
      if (seq !== this.loadSeq) return;
      const pres = await listProviderPresets(r).catch((): ProviderPreset[] => []);
      const disc = await discoverConfigProviders(r).catch((): DiscoveredConfigProvider[] => []);
      await this.readAgentConfigs().catch((): void => {});
      if (seq === this.loadSeq) {
        this.presets = pres;
        this.discovered = disc.filter((d: DiscoveredConfigProvider): boolean => d.alreadyImported !== true);
      }
    } catch (err) {
      if (seq === this.loadSeq) {
        this.loadFailure = classifyHostLoadFailure(err);
      }
    } finally {
      if (seq === this.loadSeq) {
        this.loading = false;
      }
    }
  }

  /** Shows what was changed on the computer, and keeps what is being typed or still saved here. */
  private async rereadProviders(): Promise<void> {
    if (this.rereading) return;
    this.rereading = true;
    try {
      await providerSaveQueue(this.hostId).run(async (): Promise<void> => {
        this.rereading = false;
        if (this.closed || !this.isOnline()) return;
        this.confirmed = await listModelProviders(this.rpc());
        this.loadError = '';
        this.showProviders();
        const cur = this.selectedProvider();
        if (cur !== undefined) {
          this.refreshAddresses(cur);
        } else if (this.selectedId.length > 0) {
          this.dropProvider(this.selectedId);
        }
      });
    } catch {
      // The page keeps what it shows; the next change or a pull reads it again.
    }
  }

  private async rereadAgentConfigs(): Promise<void> {
    if (this.closed) return;
    // A switch being changed here shows the new choice before the computer has it.
    this.configsChanged = this.changingAgents.length > 0;
    if (this.configsChanged) return;
    try {
      await this.readAgentConfigs();
    } catch {
      // As above.
    }
  }

  private async readAgentConfigs(): Promise<void> {
    this.agentConfigs = await listAllAgentProviders(this.rpc());
    this.agentConfigsRead = true;
  }

  private async readAgentConfigsAgain(): Promise<void> {
    try {
      await this.readAgentConfigs();
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    }
  }

  /** The configurations with some agents' replaced. */
  private mergedConfigs(changed: Record<string, AgentProvidersConfig>): Record<string, AgentProvidersConfig> {
    const next: Record<string, AgentProvidersConfig> = {};
    const kept = Object.keys(this.agentConfigs);
    for (let i = 0; i < kept.length; i++) next[kept[i]] = this.agentConfigs[kept[i]];
    const ids = Object.keys(changed);
    for (let i = 0; i < ids.length; i++) next[ids[i]] = changed[ids[i]];
    return next;
  }

  private async useProvider(p: HostModelProvider, agents: RichAgentStatus[], on: boolean): Promise<void> {
    const ids = agents.map((a: RichAgentStatus): string => a.id);
    const before: Record<string, AgentProvidersConfig> = {};
    const shown: Record<string, AgentProvidersConfig> = {};
    for (let i = 0; i < ids.length; i++) {
      const config: AgentProvidersConfig = this.agentConfigs[ids[i]] ?? { bindings: [] };
      before[ids[i]] = config;
      const bindings = config.bindings.filter((b: AgentProviderBindingConfig): boolean => b.providerId !== p.id);
      if (on) bindings.push({ providerId: p.id });
      shown[ids[i]] = {
        bindings,
        defaultSelection: config.defaultSelection,
        officialDisabled: config.officialDisabled,
      };
    }
    this.agentConfigs = this.mergedConfigs(shown);
    this.changingAgents = this.changingAgents.concat(ids);
    let changed: Record<string, AgentProvidersConfig> = {};
    let failure = '';
    try {
      const result = await switchProviderForAgents(this.rpc(), p, on, agents, this.lang);
      changed = result.configs;
      failure = result.failure;
    } catch (err) {
      failure = (err as Error).message;
    }
    this.agentConfigs = this.mergedConfigs(before);
    this.agentConfigs = this.mergedConfigs(changed);
    this.changingAgents = this.changingAgents.filter((id: string): boolean => !ids.includes(id));
    if (failure.length > 0) this.store.showToast(failure, '', undefined, 'alert');
    void this.store.refreshAgentProviders(this.hostId);
    if (this.configsChanged) void this.rereadAgentConfigs();
  }

  private hydrateDetailDrafts(p: HostModelProvider): void {
    this.apiKeyDraft = '';
    this.fillAddresses(addressFields(p.endpoints));
    this.endpointsShown = addressFields(p.endpoints);
  }

  private typedAddresses(): ProviderAddressFields {
    return {
      anthropic: this.endpointAnthropic,
      openaiChat: this.endpointChat,
      openaiResponses: this.endpointResponses,
    };
  }

  private fillAddresses(fields: ProviderAddressFields): void {
    this.endpointAnthropic = fields.anthropic;
    this.endpointChat = fields.openaiChat;
    this.endpointResponses = fields.openaiResponses;
  }

  /** Shows the computer's addresses, but for the ones being typed. */
  private refreshAddresses(p: HostModelProvider): void {
    const next = addressFields(p.endpoints);
    this.fillAddresses(rebasedAddresses(this.typedAddresses(), this.endpointsShown, next));
    this.endpointsShown = next;
  }

  private openDetail(p: HostModelProvider): void {
    this.selectedId = p.id;
    this.testResult = null;
    this.syncDiff = null;
    this.saveProblem = '';
    this.hydrateDetailDrafts(p);
    this.viewMode = 'detail';
  }

  private startWizard(): void {
    this.wizardStep = 1;
    this.wizardPreset = null;
    this.wizardPresetQuery = '';
    this.wizardAgents = [];
    this.wizardName = '';
    this.wizardApiKey = '';
    this.wizardAnthropic = '';
    this.wizardChat = '';
    this.wizardResponses = '';
    this.wizardModels = [];
    this.wizardCustomModelId = '';
    this.viewMode = 'wizard';
  }

  private chooseWizardPreset(preset: ProviderPreset | null): void {
    this.wizardPreset = preset;
    this.wizardName = preset === null ? '' : presetDisplayName(preset, this.lang);
    this.wizardAnthropic = preset?.endpoints.anthropic ?? '';
    this.wizardChat = preset?.endpoints.openaiChat ?? '';
    this.wizardResponses = preset?.endpoints.openaiResponses ?? '';
    this.wizardModels = preset?.defaultModels.slice() ?? [];
    this.wizardStep = 2;
  }

  private wizardEndpoints(): ProviderEndpoints {
    const out: ProviderEndpoints = {};
    if (this.wizardAnthropic.trim().length > 0) out.anthropic = this.wizardAnthropic.trim();
    if (this.wizardChat.trim().length > 0) out.openaiChat = this.wizardChat.trim();
    if (this.wizardResponses.trim().length > 0) out.openaiResponses = this.wizardResponses.trim();
    if (this.wizardPreset?.endpoints.gemini !== undefined) out.gemini = this.wizardPreset.endpoints.gemini;
    return out;
  }

  /** The agents that can reach a provider at the addresses typed so far. */
  private wizardAgentChoices(): RichAgentStatus[] {
    const draft: HostModelProvider = {
      id: '', name: '', category: 'custom', enabled: true, hasKey: false, endpoints: this.wizardEndpoints(), models: [],
    };
    return this.agents().filter((a: RichAgentStatus): boolean => reachesProvider(draft, a));
  }

  private async importDiscovered(item: DiscoveredConfigProvider): Promise<void> {
    if (this.importingId.length > 0) return;
    this.importingId = `${item.agentId}:${item.id}`;
    try {
      await importDiscoveredProvider(this.rpc(), item, this.discoveredName(item));
      this.store.showToast(providersThemesStrings(this.lang).providersImported, '', undefined, 'check');
      await this.reloadAll();
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    } finally {
      this.importingId = '';
    }
  }

  private async runConnectionTest(p: HostModelProvider): Promise<void> {
    if (this.testingConnection) return;
    if (p.keyUnconfirmed === true) {
      this.testResult = { ok: false, error: providersThemesStrings(this.lang).providersKeyUnconfirmed };
      return;
    }
    this.testingConnection = true;
    this.testResult = null;
    try {
      this.testResult = await testModelProvider(this.rpc(), p.id);
    } catch (err) {
      this.testResult = { ok: false, error: (err as Error).message };
    } finally {
      this.testingConnection = false;
    }
  }

  private async saveApiKey(p: HostModelProvider): Promise<void> {
    const key = this.apiKeyDraft.trim();
    if (key.length === 0 || this.savingDetail) return;
    this.savingDetail = true;
    if (await this.change(p, (): Promise<ProviderSaveOutcome> => saveProviderKey(this.rpc(), p.id, key))) {
      if (this.selectedId === p.id && this.apiKeyDraft.trim() === key) this.apiKeyDraft = '';
      this.store.showToast(providersThemesStrings(this.lang).providersKeySet, '', undefined, 'check');
    }
    this.savingDetail = false;
  }

  private savedAddresses(): string[] {
    const ep = this.detail().endpoints;
    const all: string[] = [];
    for (const url of [ep.anthropic, ep.openaiChat, ep.openaiResponses, ep.gemini]) {
      if (url !== undefined && !all.includes(url)) all.push(url);
    }
    return all;
  }

  private keyStatus(p: HostModelProvider): string {
    const t = providersThemesStrings(this.lang);
    if (!p.hasKey) return t.providersKeyMissing;
    return p.keyUnconfirmed === true ? t.providersKeyNotUsed : t.providersKeySet;
  }

  private keyInUse(p: HostModelProvider): boolean {
    return p.hasKey && p.keyUnconfirmed !== true;
  }

  private clearKey(p: HostModelProvider): void {
    void this.change(p, (): Promise<ProviderSaveOutcome> => saveProviderKey(this.rpc(), p.id, null));
  }

  private async saveEndpoints(p: HostModelProvider): Promise<void> {
    if (this.savingDetail) return;
    this.savingDetail = true;
    const typed = this.typedAddresses();
    const shown = this.endpointsShown;
    const saved = await this.change(p, async (): Promise<ProviderSaveOutcome> => {
      const outcome = await saveProviderEdit(this.rpc(), p.id, addressEdit(typed, shown));
      // Saved, so the fields follow the computer again, which may write an address its own way.
      if (outcome.problem === undefined && this.selectedId === p.id) this.endpointsShown = typed;
      return outcome;
    });
    if (saved) this.store.showToast(providersThemesStrings(this.lang).save, '', undefined, 'check');
    this.savingDetail = false;
  }

  private async refreshBalance(p: HostModelProvider): Promise<void> {
    if (this.refreshingBalance) return;
    this.refreshingBalance = true;
    try {
      await refreshModelProviderBalance(this.rpc(), p.id);
      await providerSaveQueue(this.hostId).run(async (): Promise<void> => {
        const latest = await readProviderNow(this.rpc(), p.id);
        if (latest !== undefined) this.showLatest(latest);
      });
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    } finally {
      this.refreshingBalance = false;
    }
  }

  private async updateModelContext(p: HostModelProvider, modelId: string, contextWindow: number): Promise<void> {
    this.contextSheetOpen = false;
    await this.saveEdit(p, modelEdit(modelId, { contextWindow }), modelId);
  }

  private async addCustomModel(p: HostModelProvider): Promise<void> {
    const id = this.newModelId.trim();
    if (id.length === 0) return;
    const name = this.newModelName.trim();
    const model: ProviderModel = {
      id,
      name: name.length > 0 ? name : undefined,
      enabled: true,
      contextWindow: this.newModelContext,
      custom: true,
    };
    this.addModelSheetOpen = false;
    if (await this.saveEdit(p, addModelEdit(model), id) && this.newModelId.trim() === id) {
      this.newModelId = '';
      this.newModelName = '';
    }
  }

  private async runSyncModels(p: HostModelProvider): Promise<void> {
    if (this.syncingModels) return;
    if (p.keyUnconfirmed === true) {
      this.store.showToast(providersThemesStrings(this.lang).providersKeyUnconfirmed, '', undefined, 'alert');
      return;
    }
    this.syncingModels = true;
    try {
      const diff = await syncModelProviderModels(this.rpc(), p.id);
      // Another provider may be open by now, and these are not its models.
      if (this.selectedId !== p.id) return;
      this.syncPicks = firstSyncPicks(diff);
      this.syncDiff = diff;
      if (diff.added.length === 0 && diff.removed.length === 0) {
        this.store.showToast(providersThemesStrings(this.lang).providersSyncNone, '', undefined, 'check');
      } else {
        this.syncSheetOpen = true;
      }
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    } finally {
      this.syncingModels = false;
    }
  }

  private async applySyncDiff(p: HostModelProvider): Promise<void> {
    const diff = this.syncDiff;
    if (diff === null || !this.hasSyncPicks()) return;
    const picks = this.syncPicks;
    this.syncSheetOpen = false;
    this.syncDiff = null;
    await this.change(p, (): Promise<ProviderSaveOutcome> => saveProviderSync(this.rpc(), p.id, diff, picks));
  }

  private async confirmRemoveProvider(p: HostModelProvider): Promise<void> {
    this.removeConfirmOpen = false;
    await this.change(p, async (): Promise<ProviderSaveOutcome> => {
      const outcome = await removeProviderNow(this.rpc(), p.id);
      if (outcome.problem !== 'provider-gone') return outcome;
      this.dropProvider(p.id);
      return {};
    });
  }

  private async finishWizard(): Promise<void> {
    if (this.wizardSubmitting || this.wizardName.trim().length === 0) return;
    this.wizardSubmitting = true;
    try {
      const agents = this.wizardAgentChoices()
        .filter((a: RichAgentStatus): boolean => this.wizardAgents.includes(a.id));
      const created = await createModelProvider(this.rpc(), {
        name: this.wizardName.trim(),
        preset: this.wizardPreset ?? undefined,
        apiKey: this.wizardApiKey.trim().length > 0 ? this.wizardApiKey.trim() : undefined,
        endpoints: this.wizardEndpoints(),
        models: this.wizardModels,
        followPresetUpdates: this.wizardPreset !== null,
      });
      if (created !== undefined && agents.length > 0) await this.useProvider(created, agents, true);
      await this.reloadAll('none');
      if (created !== undefined) {
        this.openDetail(created);
      } else {
        this.viewMode = 'list';
      }
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    } finally {
      this.wizardSubmitting = false;
    }
  }

  private presetsInCategory(cat: ProviderCategory): ProviderPreset[] {
    return filterPresetsByCategory(this.presets, cat, this.wizardPresetQuery);
  }

  private presetFor(id?: string): ProviderPreset | undefined {
    return this.presets.find((preset: ProviderPreset): boolean => preset.id === id);
  }

  private discoveredName(item: DiscoveredConfigProvider): string {
    const preset = this.presetFor(item.presetId);
    return preset === undefined ? item.name : presetDisplayName(preset, this.lang);
  }

  private pageTitle(): string {
    const words = providersThemesStrings(this.lang);
    if (this.viewMode === 'detail') return this.selectedProvider()?.name ?? words.providersTitle;
    if (this.viewMode !== 'wizard') return words.providersTitle;
    return this.wizardStep > 1 && this.wizardPreset !== null
      ? presetDisplayName(this.wizardPreset, this.lang) : words.providersWizardTitle;
  }

  private keyPreset(): ProviderPreset | undefined {
    return this.viewMode === 'wizard' ? this.wizardPreset ?? undefined : this.presetFor(this.detail().presetId);
  }

  private keyUrl(): string {
    const address = this.keyPreset()?.apiKeyUrl ?? '';
    return address.toLowerCase().startsWith('https://') ? address : '';
  }

  private keyLinkText(): string {
    const preset = this.keyPreset();
    if (preset === undefined) return '';
    const name = consoleInText(presetConsoleName(preset, this.lang), this.lang);
    return yuyuUiCopy(this.lang).providerGetKey.replace('{console}', () => name);
  }

  @Builder
  private KeyLink() {
    if (this.keyUrl().length > 0) {
      Text(this.keyLinkText())
        .fontSize(scaledFont(13, this.textScaleIndex))
        .fontColor(this.palette.control)
        .width('100%')
        .padding({ top: 4, bottom: 4 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .onClick(() => {
          const context = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
          openGuardedExternalLink(context, this.keyUrl(), this.lang, { appLinkingOnly: false });
        })
    }
  }

  private hasSyncPicks(): boolean {
    return this.syncPicks.add.length + this.syncPicks.remove.length > 0;
  }

  private syncGone(): ProviderSyncGone[] {
    return this.syncDiff === null ? [] : syncGoneModels(this.syncDiff, this.detail().models);
  }

  @Builder
  private SyncPickMark(on: boolean) {
    Row() {
      if (on) {
        YuyuIcon({ icon: 'check', iconSize: 13, tint: this.palette.onFill })
      }
    }
    .width(20)
    .height(20)
    .justifyContent(FlexAlign.Center)
    .borderRadius(6)
    .backgroundColor(on ? this.palette.control : Color.Transparent)
    .border({ width: on ? 0 : 1.5, color: this.palette.faint })
  }

  @Builder
  private SyncPickText(name: string, note: string) {
    Column({ space: 2 }) {
      Text(name)
        .fontSize(scaledFont(14, this.textScaleIndex))
        .fontColor(this.palette.ink)
        .width('100%')
      if (note.length > 0) {
        Text(note)
          .fontSize(scaledFont(12, this.textScaleIndex))
          .fontColor(this.palette.ink3)
          .width('100%')
      }
    }
    .layoutWeight(1)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private SyncDiffSheet() {
    Column({ space: 14 }) {
      Text(providersThemesStrings(this.lang).providersSyncDiffTitle)
        .fontSize(scaledFont(17, this.textScaleIndex))
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .width('100%')

      if (this.syncDiff !== null) {
        Scroll() {
          Column({ space: 8 }) {
            if (this.syncDiff.added.length > 0) {
              Text(providersThemesStrings(this.lang).providersSyncNew)
                .fontSize(scaledFont(12.5, this.textScaleIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .width('100%')
              // The pick is in the key, as a row keeps the values it was built with.
              ForEach(this.syncDiff.added, (m: ProviderModel) => {
                Row({ space: 10 }) {
                  this.SyncPickMark(this.syncPicks.add.includes(m.id))
                  this.SyncPickText(m.name ?? m.id, '')
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 10, bottom: 10 })
                .borderRadius(8)
                .backgroundColor(this.palette.subtle)
                .accessibilityGroup(true)
                .accessibilityChecked(this.syncPicks.add.includes(m.id))
                .onClick(() => {
                  this.syncPicks = { add: toggledPick(this.syncPicks.add, m.id), remove: this.syncPicks.remove };
                })
              }, (m: ProviderModel) => `add-${m.id}-${this.syncPicks.add.includes(m.id)}`)
            }

            if (this.syncDiff.removed.length > 0) {
              Column({ space: 2 }) {
                Text(providersThemesStrings(this.lang).providersSyncGone)
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .width('100%')
                Text(providersThemesStrings(this.lang).providersSyncGoneHint)
                  .fontSize(scaledFont(12, this.textScaleIndex))
                  .fontColor(this.palette.ink3)
                  .width('100%')
              }
              .width('100%')
              .margin({ top: this.syncDiff.added.length > 0 ? 8 : 0 })
              ForEach(this.syncGone(), (gone: ProviderSyncGone) => {
                Row({ space: 10 }) {
                  this.SyncPickMark(this.syncPicks.remove.includes(gone.id))
                  this.SyncPickText(gone.name, gone.byHand ? providersThemesStrings(this.lang).providersSyncByHand : '')
                }
                .width('100%')
                .padding({ left: 10, right: 10, top: 10, bottom: 10 })
                .borderRadius(8)
                .backgroundColor(this.palette.subtle)
                .accessibilityGroup(true)
                .accessibilityChecked(this.syncPicks.remove.includes(gone.id))
                .onClick(() => {
                  this.syncPicks = { add: this.syncPicks.add, remove: toggledPick(this.syncPicks.remove, gone.id) };
                })
              }, (gone: ProviderSyncGone) =>
                `rem-${gone.id}-${gone.name}-${gone.byHand}-${this.syncPicks.remove.includes(gone.id)}`)
            }
          }
          .width('100%')
        }
        .layoutWeight(1)
        .align(Alignment.Top)

        Row({ space: 10 }) {
          Button(providersThemesStrings(this.lang).cancel)
            .layoutWeight(1)
            .height(42)
            .borderRadius(12)
            .fontColor(this.palette.ink)
            .backgroundColor(this.palette.subtle)
            .onClick(() => { this.syncSheetOpen = false; })
          Button(providersThemesStrings(this.lang).providersSyncApply)
            .layoutWeight(1)
            .height(42)
            .borderRadius(12)
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .enabled(this.hasSyncPicks())
            .opacity(this.hasSyncPicks() ? 1 : 0.45)
            .onClick(() => {
              const p = this.selectedProvider();
              if (p !== undefined) void this.applySyncDiff(p);
            })
        }
        .width('100%')
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 20, right: 20, top: 20, bottom: Math.max(24, this.bottomInset + 16) })
    .backgroundColor(this.palette.card)
  }

  @Builder
  private AddModelSheet() {
    Column({ space: 14 }) {
      Text(providersThemesStrings(this.lang).providersAddModel)
        .fontSize(scaledFont(17, this.textScaleIndex))
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .width('100%')

      TextInput({
        text: this.newModelId,
        placeholder: providersThemesStrings(this.lang).providersModelIdPlaceholder,
      })
        .height(42)
        .fontSize(scaledFont(14, this.textScaleIndex))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink)
        .placeholderColor(this.palette.faint)
        .backgroundColor(this.palette.subtle)
        .borderRadius(10)
        .onChange((v: string) => { this.newModelId = v; })

      TextInput({
        text: this.newModelName,
        placeholder: providersThemesStrings(this.lang).providersModelNamePlaceholder,
      })
        .height(42)
        .fontSize(scaledFont(14, this.textScaleIndex))
        .fontColor(this.palette.ink)
        .placeholderColor(this.palette.faint)
        .backgroundColor(this.palette.subtle)
        .borderRadius(10)
        .onChange((v: string) => { this.newModelName = v; })

      Text(providersThemesStrings(this.lang).providersContextTitle)
        .fontSize(scaledFont(13, this.textScaleIndex))
        .fontColor(this.palette.ink2)
        .width('100%')

      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(PROVIDER_CONTEXT_PRESETS, (ctxVal: number) => {
          Button(formatProviderContextTokens(ctxVal))
            .fontSize(scaledFont(13, this.textScaleIndex))
            .fontColor(this.newModelContext === ctxVal ? this.palette.onFill : this.palette.ink)
            .backgroundColor(this.newModelContext === ctxVal ? this.palette.control : this.palette.subtle)
            .borderRadius(999)
            .height(32)
            .padding({ left: 12, right: 12 })
            .margin({ right: 8, bottom: 8 })
            .onClick(() => { this.newModelContext = ctxVal; })
        }, (ctxVal: number) => `${ctxVal}`)
      }
      .width('100%')

      Button(providersThemesStrings(this.lang).add)
        .width('100%')
        .height(44)
        .borderRadius(12)
        .fontColor(this.palette.onFill)
        .backgroundColor(this.palette.control)
        .enabled(this.newModelId.trim().length > 0)
        .onClick(() => {
          const p = this.selectedProvider();
          if (p !== undefined) void this.addCustomModel(p);
        })
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 20, bottom: Math.max(24, this.bottomInset + 16) })
    .backgroundColor(this.palette.card)
  }

  @Builder
  private ContextPickerSheet() {
    Column({ space: 14 }) {
      Text(providersThemesStrings(this.lang).providersContextTitle)
        .fontSize(scaledFont(17, this.textScaleIndex))
        .fontWeight(600)
        .fontColor(this.palette.ink)
        .width('100%')

      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(PROVIDER_CONTEXT_PRESETS, (ctxVal: number) => {
          Button(formatProviderContextTokens(ctxVal))
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontColor(this.palette.control)
            .backgroundColor(this.palette.primaryBg)
            .borderRadius(999)
            .height(36)
            .padding({ left: 14, right: 14 })
            .margin({ right: 8, bottom: 8 })
            .onClick(() => {
              const p = this.selectedProvider();
              if (p !== undefined && this.contextPickerModelId.length > 0) {
                void this.updateModelContext(p, this.contextPickerModelId, ctxVal);
              }
            })
        }, (ctxVal: number) => `pick-${ctxVal}`)
      }
      .width('100%')
    }
    .width('100%')
    .padding({ left: 20, right: 20, top: 20, bottom: Math.max(24, this.bottomInset + 16) })
    .backgroundColor(this.palette.card)
  }

  @Builder
  private ListBody() {
    Scroll() {
      Column({ space: 14 }) {
        if (!this.isOnline()) {
          Text(providersThemesStrings(this.lang).offlineHint)
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontColor(this.palette.ink2)
            .width('100%')
            .padding(16)
            .borderRadius(14)
            .backgroundColor(this.palette.card)
        } else {
          Column({ space: 14 }) {
          if (this.loadFailure !== null) {
            if (this.loadFailure.kind === 'older') {
              Row({ space: 10 }) {
                YuyuIcon({ icon: 'info', iconSize: 18, tint: this.palette.ink3 })
                Text(hostAdminStrings(this.lang).olderHostNotice)
                  .fontSize(scaledFont(14, this.textScaleIndex))
                  .fontColor(this.palette.ink2)
                  .layoutWeight(1)
              }
              .width('100%')
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
            } else {
              Column({ space: 8 }) {
                Row({ space: 8 }) {
                  YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.dangerStrong })
                  Text(hostSettingsLoadFailedTitle('providers', this.lang))
                    .fontSize(scaledFont(14, this.textScaleIndex))
                    .fontWeight(600)
                    .fontColor(this.palette.dangerStrong)
                    .layoutWeight(1)
                }
                .width('100%')
                Text(hostLoadFailureReason(this.loadFailure, this.lang, undefined, this.store.hostById(this.hostId)?.name))
                  .fontSize(scaledFont(13, this.textScaleIndex))
                  .fontColor(this.palette.ink2)
                  .width('100%')
                Row() {
                  Button(hostAdminStrings(this.lang).retry)
                    .height(34)
                    .padding({ left: 14, right: 14 })
                    .fontSize(scaledFont(13, this.textScaleIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.ink)
                    .backgroundColor(this.palette.card)
                    .border({ width: 0.5, color: this.palette.line })
                    .borderRadius(10)
                    .enabled(!this.loading)
                    .onClick((): void => { void this.reloadAll(); })
                }
                .width('100%')
              }
              .alignItems(HorizontalAlign.Start)
              .width('100%')
              .padding(14)
              .borderRadius(14)
              .backgroundColor(this.palette.dangerTint)
              .border({ width: 0.5, color: this.palette.dangerBorder })
            }
          }

          if (this.discovered.length > 0) {
            Column({ space: 8 }) {
              Text(providersThemesStrings(this.lang).providersDiscoveredTitle)
                .fontSize(scaledFont(12.5, this.textScaleIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.palette.ink3)
                .padding({ left: 4 })

              Column() {
                ForEach(this.discovered, (d: DiscoveredConfigProvider, idx: number) => {
                  if (idx > 0) {
                    Divider().color(this.palette.lineSubtle).margin({ left: 16 })
                  }
                  Row({ space: 10 }) {
                    ProviderMark({
                      palette: this.palette, name: this.discoveredName(d), presetId: d.presetId ?? '',
                      icon: this.presetFor(d.presetId)?.icon ?? '',
                    })
                    Column({ space: 2 }) {
                      Text(this.discoveredName(d))
                        .fontSize(scaledFont(15, this.textScaleIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                      Text(d.source)
                        .fontSize(scaledFont(12, this.textScaleIndex))
                        .fontFamily(MONO_FONT_FAMILY)
                        .fontColor(this.palette.ink3)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1)

                    Button() {
                      if (this.importingId === `${d.agentId}:${d.id}`) {
                        TurnDots({ phase: 'fetch', color: this.palette.onFill, dotGridSize: 13 })
                      } else {
                        Text(providersThemesStrings(this.lang).providersImport)
                          .fontSize(scaledFont(13, this.textScaleIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.onFill)
                      }
                    }
                    .height(32)
                    .padding({ left: 14, right: 14 })
                    .borderRadius(999)
                    .backgroundColor(this.palette.control)
                    .onClick(() => { void this.importDiscovered(d); })
                  }
                  .width('100%')
                  .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                }, (d: DiscoveredConfigProvider) =>
                  JSON.stringify([d.agentId, d.id, d.presetId, this.discoveredName(d), d.source]))
              }
              .width('100%')
              .borderRadius(16)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })

              Text(providersThemesStrings(this.lang).providersDiscoveredFooter)
                .fontSize(scaledFont(12, this.textScaleIndex))
                .fontColor(this.palette.ink3)
                .padding({ left: 4 })
            }
            .width('100%')
            .alignItems(HorizontalAlign.Start)
          }

          if ((this.loading || (!this.loaded && this.loadFailure === null)) && this.providers.length === 0) {
            Row({ space: 10 }) {
              TurnDots({ phase: 'fetch', color: this.palette.ink3, dotGridSize: 14 })
              Text(providersThemesStrings(this.lang).loading)
                .fontSize(scaledFont(14, this.textScaleIndex))
                .fontColor(this.palette.ink2)
            }
            .width('100%')
            .justifyContent(FlexAlign.Center)
            .padding(28)
          } else if (this.loaded && this.providers.length === 0 && this.loadFailure === null) {
            Column({ space: 10 }) {
              YuyuIcon({ icon: 'plug', iconSize: 28, tint: this.palette.ink3 })
              Text(providersThemesStrings(this.lang).providersEmptyTitle)
                .fontSize(scaledFont(15.5, this.textScaleIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink)
              Text(providersThemesStrings(this.lang).providersEmptyBody)
                .fontSize(scaledFont(13.5, this.textScaleIndex))
                .fontColor(this.palette.ink2)
                .textAlign(TextAlign.Center)
              Button(providersThemesStrings(this.lang).providersAdd)
                .fontSize(scaledFont(14, this.textScaleIndex))
                .fontColor(this.palette.onFill)
                .backgroundColor(this.palette.control)
                .borderRadius(10)
                .height(40)
                .padding({ left: 18, right: 18 })
                .onClick(() => this.startWizard())
            }
            .width('100%')
            .padding(24)
            .borderRadius(16)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
          } else if (this.providers.length > 0) {
            Column() {
              ForEach(this.providers, (p: HostModelProvider, idx: number) => {
                if (idx > 0) {
                  Divider().color(this.palette.lineSubtle).margin({ left: 16 })
                }
                Row({ space: 12 }) {
                  ProviderMark({
                    palette: this.palette, name: p.name, icon: p.icon ?? '',
                    presetId: p.presetId ?? '', local: p.category === 'local',
                  })
                  Column({ space: 4 }) {
                    Row({ space: 6 }) {
                      Text(p.name)
                        .fontSize(scaledFont(15.5, this.textScaleIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                      if (!p.enabled) {
                        Text(providersThemesStrings(this.lang).disabled)
                          .fontSize(scaledFont(11, this.textScaleIndex))
                          .fontColor(this.palette.ink3)
                          .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                          .borderRadius(999)
                          .backgroundColor(this.palette.subtle)
                      }
                    }

                    Column({ space: 2 }) {
                      Text(this.keyInUse(p) && p.keyHint !== undefined
                        ? `${this.keyStatus(p)} (${p.keyHint})` : this.keyStatus(p))
                        .fontSize(scaledFont(12, this.textScaleIndex))
                        .fontColor(this.keyInUse(p) ? this.palette.success : this.palette.warning)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .width('100%')
                      Text(providersThemesStrings(this.lang).providersEnabledModels
                        .replace('{n}', `${providerEnabledModelCount(p)}`))
                        .fontSize(scaledFont(12, this.textScaleIndex))
                        .fontColor(this.palette.ink3)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .width('100%')
                    }
                    .width('100%')
                    .alignItems(HorizontalAlign.Start)
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1)

                  if (formatProviderBalance(p.balance).length > 0) {
                    Text(formatProviderBalance(p.balance))
                      .fontSize(scaledFont(12.5, this.textScaleIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink2)
                      .padding({ left: 8, right: 8, top: 4, bottom: 4 })
                      .borderRadius(8)
                      .backgroundColor(this.palette.subtle)
                  }

                  YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 })
                }
                .width('100%')
                .padding({ left: 16, right: 14, top: 14, bottom: 14 })
                .onClick(() => this.openDetail(p))
              }, (p: HostModelProvider) => JSON.stringify([
                p.id, p.name, p.icon, p.presetId, p.category, p.enabled, p.hasKey, p.keyHint, p.keyUnconfirmed,
                p.balance, p.endpoints, providerEnabledModelCount(p),
              ]))
            }
            .width('100%')
            .borderRadius(16)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
          }
          }
          .width('100%')
        }
      }
      .padding({ left: 16, right: 16, top: 6, bottom: Math.max(28, this.bottomInset + 20) })
    }
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  private DetailBody() {
    Scroll() {
      Column({ space: 14 }) {
        // Test connection banner if run
        if (this.testResult !== null) {
          Row({ space: 8 }) {
            YuyuIcon({
              icon: this.testResult.ok ? 'check-circle' : 'alert',
              iconSize: 16,
              tint: this.testResult.ok ? this.palette.success : this.palette.danger,
            })
            Text(this.testResult.ok
              ? providersThemesStrings(this.lang).providersTestOk.replace('{ms}', `${this.testResult.latencyMs ?? 0}`)
              : (this.testResult.error ?? providersThemesStrings(this.lang).providersTestFailed))
              .fontSize(scaledFont(13.5, this.textScaleIndex))
              .fontColor(this.testResult.ok ? this.palette.success : this.palette.danger)
              .layoutWeight(1)
          }
          .width('100%')
          .padding(12)
          .borderRadius(12)
          .backgroundColor(this.testResult.ok ? this.palette.successTint : this.palette.dangerTint)
        }

        // Enable + Follow preset updates
        Column() {
          Row() {
            Text(providersThemesStrings(this.lang).enabled)
              .fontSize(scaledFont(15, this.textScaleIndex))
              .fontColor(this.palette.ink)
              .layoutWeight(1)
            Toggle({ type: ToggleType.Switch, isOn: this.detail().enabled })
              .selectedColor(this.palette.switchOn)
              .onChange((isOn: boolean) => {
                // Also called when the page itself moves the switch.
                if (isOn !== this.detail().enabled) void this.saveEdit(this.detail(), settingEdit({ enabled: isOn }));
              })
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 12, bottom: 12 })

          if (this.detail().presetId !== undefined) {
            Divider().color(this.palette.lineSubtle).margin({ left: 16 })
            Row({ space: 12 }) {
              Column({ space: 2 }) {
                Text(providersThemesStrings(this.lang).providersFollowPreset)
                  .fontSize(scaledFont(15, this.textScaleIndex))
                  .fontColor(this.palette.ink)
                Text(providersThemesStrings(this.lang).providersFollowPresetSub)
                  .fontSize(scaledFont(12, this.textScaleIndex))
                  .fontColor(this.palette.ink3)
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)
              Toggle({ type: ToggleType.Switch, isOn: this.detail().followPresetUpdates === true })
                .selectedColor(this.palette.switchOn)
                .onChange((isOn: boolean) => {
                  if (isOn !== (this.detail().followPresetUpdates === true)) {
                    void this.saveEdit(this.detail(), settingEdit({ followPresetUpdates: isOn }));
                  }
                })
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 12, bottom: 12 })
          }
        }
        .width('100%')
        .borderRadius(16)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })

        // API Key section
        Column({ space: 10 }) {
          Row() {
            Text(providersThemesStrings(this.lang).providersApiKeySection)
              .fontSize(scaledFont(13.5, this.textScaleIndex))
              .fontWeight(600)
              .fontColor(this.palette.ink)
              .layoutWeight(1)
            Text(this.keyInUse(this.detail())
              ? (this.detail().keyHint ?? this.keyStatus(this.detail())) : this.keyStatus(this.detail()))
              .fontSize(scaledFont(12.5, this.textScaleIndex))
              .fontFamily(this.keyInUse(this.detail()) && this.detail().keyHint !== undefined ? MONO_FONT_FAMILY : '')
              .fontColor(this.keyInUse(this.detail()) ? this.palette.success : this.palette.warning)
          }
          .width('100%')

          if (this.detail().keyUnconfirmed === true) {
            Column({ space: 8 }) {
              Text(providersThemesStrings(this.lang).providersKeyUnconfirmed)
                .fontSize(scaledFont(13.5, this.textScaleIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink)
                .width('100%')
              Text(providersThemesStrings(this.lang).providersKeyUnconfirmedBody)
                .fontSize(scaledFont(12.5, this.textScaleIndex))
                .fontColor(this.palette.ink2)
                .width('100%')
              ForEach(this.savedAddresses(), (url: string) => {
                Text(url)
                  .fontSize(scaledFont(12, this.textScaleIndex))
                  .fontFamily(MONO_FONT_FAMILY)
                  .fontColor(this.palette.ink)
                  .wordBreak(WordBreak.BREAK_ALL)
                  .width('100%')
              }, (url: string) => url)
            }
            .width('100%')
            .padding(12)
            .borderRadius(12)
            .backgroundColor(this.palette.warningTint)
          }

          TextInput({
            text: this.apiKeyDraft,
            placeholder: providersThemesStrings(this.lang).providersApiKeyPlaceholder,
          })
            .type(InputType.Password)
            .height(42)
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .onChange((v: string) => { this.apiKeyDraft = v; })
          this.KeyLink()

          Row({ space: 10 }) {
            Button(this.detail().hasKey
              ? providersThemesStrings(this.lang).providersReplaceKey
              : providersThemesStrings(this.lang).providersSetKey)
              .layoutWeight(1)
              .height(38)
              .borderRadius(10)
              .fontSize(scaledFont(14, this.textScaleIndex))
              .fontColor(this.palette.onFill)
              .backgroundColor(this.palette.control)
              .enabled(this.apiKeyDraft.trim().length > 0 && !this.savingDetail)
              .onClick(() => { void this.saveApiKey(this.detail()); })

            if (this.detail().hasKey) {
              Button(providersThemesStrings(this.lang).providersClearKey)
                .height(38)
                .padding({ left: 14, right: 14 })
                .borderRadius(10)
                .fontSize(scaledFont(13.5, this.textScaleIndex))
                .fontColor(this.palette.danger)
                .backgroundColor(this.palette.dangerTint)
                .onClick(() => { this.clearKey(this.detail()); })
            }
          }
          .width('100%')
        }
        .width('100%')
        .padding(16)
        .borderRadius(16)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })

        // Endpoints section
        Column({ space: 10 }) {
          Text(providersThemesStrings(this.lang).providersEndpointsSection)
            .fontSize(scaledFont(13.5, this.textScaleIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink)
            .width('100%')

          Text(providersThemesStrings(this.lang).providersAnthropicEndpoint)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
          TextInput({ text: this.endpointAnthropic, placeholder: 'https://api.anthropic.com' })
            .height(40)
            .fontSize(scaledFont(13, this.textScaleIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .onChange((v: string) => { this.endpointAnthropic = v; })

          Text(providersThemesStrings(this.lang).providersChatEndpoint)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
          TextInput({ text: this.endpointChat, placeholder: 'https://api.openai.com/v1/chat/completions' })
            .height(40)
            .fontSize(scaledFont(13, this.textScaleIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .onChange((v: string) => { this.endpointChat = v; })

          Text(providersThemesStrings(this.lang).providersResponsesEndpoint)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontColor(this.palette.ink3)
            .width('100%')
          TextInput({ text: this.endpointResponses, placeholder: 'https://api.openai.com/v1/responses' })
            .height(40)
            .fontSize(scaledFont(13, this.textScaleIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink)
            .placeholderColor(this.palette.faint)
            .backgroundColor(this.palette.subtle)
            .borderRadius(10)
            .onChange((v: string) => { this.endpointResponses = v; })

          Button(providersThemesStrings(this.lang).save)
            .width('100%')
            .height(38)
            .borderRadius(10)
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontColor(this.palette.onFill)
            .backgroundColor(this.palette.control)
            .enabled(!this.savingDetail)
            .onClick(() => { void this.saveEndpoints(this.detail()); })
        }
        .width('100%')
        .padding(16)
        .borderRadius(16)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })

        // Balance card
        if (this.detail().balance !== undefined) {
          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text(providersThemesStrings(this.lang).providersBalanceSection)
                .fontSize(scaledFont(13, this.textScaleIndex))
                .fontColor(this.palette.ink3)
              Text(formatProviderBalance(this.detail().balance) || this.detail().balance?.error || '–')
                .fontSize(scaledFont(17, this.textScaleIndex))
                .fontWeight(600)
                .fontColor(this.palette.ink)
            }
            .alignItems(HorizontalAlign.Start)
            .layoutWeight(1)

            Button() {
              if (this.refreshingBalance) {
                TurnDots({ phase: 'fetch', color: this.palette.control, dotGridSize: 13 })
              } else {
                Text(providersThemesStrings(this.lang).providersBalanceRefresh)
                  .fontSize(scaledFont(13, this.textScaleIndex))
                  .fontColor(this.palette.control)
              }
            }
            .height(34)
            .padding({ left: 12, right: 12 })
            .borderRadius(999)
            .backgroundColor(this.palette.primaryBg)
            .onClick(() => { void this.refreshBalance(this.detail()); })
          }
          .width('100%')
          .padding(16)
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
        }

        if (this.agents().length > 0) {
          ProviderAgentsSection({
            provider: this.detail(),
            agents: this.agents(),
            configs: this.agentConfigs,
            configsRead: this.agentConfigsRead,
            changing: this.changingAgents,
            palette: this.palette,
            lang: this.lang,
            isDark: this.isDark,
            textScaleIndex: this.textScaleIndex,
            onUse: (agents: RichAgentStatus[], on: boolean): void => { void this.useProvider(this.detail(), agents, on); },
            onRead: (): void => { void this.readAgentConfigsAgain(); },
          })
        }

        // Models section
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            Text(providersThemesStrings(this.lang).providersModelsSection)
              .fontSize(scaledFont(13.5, this.textScaleIndex))
              .fontWeight(600)
              .fontColor(this.palette.ink)
              .layoutWeight(1)

            Button() {
              if (this.syncingModels) {
                TurnDots({ phase: 'fetch', color: this.palette.control, dotGridSize: 13 })
              } else {
                Text(providersThemesStrings(this.lang).providersSyncModels)
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontColor(this.palette.control)
              }
            }
            .height(30)
            .padding({ left: 10, right: 10 })
            .borderRadius(999)
            .backgroundColor(this.palette.primaryBg)
            .onClick(() => { void this.runSyncModels(this.detail()); })

            Button(providersThemesStrings(this.lang).providersAddModel)
              .fontSize(scaledFont(12.5, this.textScaleIndex))
              .fontColor(this.palette.control)
              .backgroundColor(this.palette.primaryBg)
              .borderRadius(999)
              .height(30)
              .padding({ left: 10, right: 10 })
              .onClick(() => { this.addModelSheetOpen = true; })
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 14, bottom: 4 })

          ForEach(this.detail().models, (m: ProviderModel, idx: number) => {
            if (idx > 0) {
              Divider().color(this.palette.lineSubtle).margin({ left: 16 })
            }
            Row({ space: 10 }) {
              Column({ space: 3 }) {
                Text(m.name ?? m.id)
                  .fontSize(scaledFont(14.5, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                Row({ space: 6 }) {
                  Text(m.id)
                    .fontSize(scaledFont(11.5, this.textScaleIndex))
                    .fontFamily(MONO_FONT_FAMILY)
                    .fontColor(this.palette.ink3)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .flexShrink(1)
                  if (formatProviderCompactPrice(m.pricing).length > 0) {
                    Text(formatProviderCompactPrice(m.pricing))
                      .fontSize(scaledFont(11.5, this.textScaleIndex))
                      .fontColor(this.palette.ink3)
                  }
                }
                .width('100%')
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1)

              Button(formatProviderContextTokens(m.contextWindow) || yuyuUiCopy(this.lang).providerContextShort)
                .fontSize(scaledFont(11.5, this.textScaleIndex))
                .fontColor(this.palette.ink2)
                .backgroundColor(this.palette.subtle)
                .borderRadius(8)
                .height(26)
                .padding({ left: 8, right: 8 })
                .onClick(() => {
                  this.contextPickerModelId = m.id;
                  this.contextSheetOpen = true;
                })

              Toggle({ type: ToggleType.Switch, isOn: this.modelOn(m.id) })
                .selectedColor(this.palette.switchOn)
                .onChange((isOn: boolean) => {
                  if (isOn !== this.modelOn(m.id)) {
                    void this.saveEdit(this.detail(), modelEdit(m.id, { enabled: isOn }), m.id);
                  }
                })
            }
            .width('100%')
            .padding({ left: 16, right: 14, top: 10, bottom: 10 })
          }, (m: ProviderModel) => JSON.stringify([m.id, m.name, m.contextWindow, m.pricing]))
        }
        .width('100%')
        .padding({ bottom: 6 })
        .borderRadius(16)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })

        // Remove provider button
        Button(providersThemesStrings(this.lang).remove)
          .width('100%')
          .height(44)
          .borderRadius(14)
          .fontSize(scaledFont(15, this.textScaleIndex))
          .fontColor(this.palette.danger)
          .backgroundColor(this.palette.dangerTint)
          .onClick(() => { this.removeConfirmOpen = true; })
      }
      .padding({ left: 16, right: 16, top: 6, bottom: Math.max(28, this.bottomInset + 20) })
    }
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  @Builder
  private WizardBody() {
    Scroll() {
      Column({ space: 14 }) {
        // Step indicator
        Row({ space: 6 }) {
          Text(`1 · ${providersThemesStrings(this.lang).providersWizardStep1}`)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontWeight(this.wizardStep === 1 ? 600 : FontWeight.Normal)
            .fontColor(this.wizardStep === 1 ? this.palette.control : this.palette.ink3)
          Text('›').fontColor(this.palette.ink3)
          Text(`2 · ${providersThemesStrings(this.lang).providersWizardStep2}`)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontWeight(this.wizardStep === 2 ? 600 : FontWeight.Normal)
            .fontColor(this.wizardStep === 2 ? this.palette.control : this.palette.ink3)
          Text('›').fontColor(this.palette.ink3)
          Text(`3 · ${providersThemesStrings(this.lang).providersWizardStep3}`)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontWeight(this.wizardStep === 3 ? 600 : FontWeight.Normal)
            .fontColor(this.wizardStep === 3 ? this.palette.control : this.palette.ink3)
        }
        .width('100%')

        if (this.wizardStep === 1) {
          Row({ space: 8 }) {
            YuyuIcon({ icon: 'search', iconSize: 15, tint: this.palette.ink3 })
            TextInput({
              text: this.wizardPresetQuery,
              placeholder: yuyuUiCopy(this.lang).searchPresets,
            })
              .fontSize(scaledFont(14, this.textScaleIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(Color.Transparent)
              .layoutWeight(1)
              .constraintSize({ minHeight: 38 })
              .padding({ top: 6, bottom: 6 })
              .onChange((v: string) => { this.wizardPresetQuery = v; })
          }
          .width('100%')
          .constraintSize({ minHeight: 40 })
          .padding({ left: 12, right: 12, top: 2, bottom: 2 })
          .borderRadius(12)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })

          ForEach(PRESET_PICKER_CATEGORIES, (cat: ProviderCategory) => {
            if (this.presetsInCategory(cat).length > 0) {
              Column({ space: 6 }) {
                Text(cat === 'builtin'
                  ? providersThemesStrings(this.lang).providersCategoryBuiltin
                  : cat === 'aggregator'
                    ? providersThemesStrings(this.lang).providersCategoryAggregator
                    : providersThemesStrings(this.lang).providersCategoryLocal)
                  .fontSize(scaledFont(12.5, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3)
                  .padding({ left: 4 })

                Column() {
                  ForEach(this.presetsInCategory(cat), (pr: ProviderPreset, idx: number) => {
                    if (idx > 0) {
                      Divider().color(this.palette.lineSubtle).margin({ left: 16 })
                    }
                    Row({ space: 12 }) {
                      ProviderMark({
                        palette: this.palette, name: presetDisplayName(pr, this.lang), icon: pr.icon ?? '',
                        presetId: pr.id, local: pr.category === 'local',
                      })
                      Column({ space: 2 }) {
                        Text(presetDisplayName(pr, this.lang))
                          .fontSize(scaledFont(15, this.textScaleIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink)
                        if ((presetDescription(pr, this.lang) ?? '').length > 0) {
                          Text(presetDescription(pr, this.lang) ?? '')
                            .fontSize(scaledFont(12.5, this.textScaleIndex))
                            .fontColor(this.palette.ink3)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                        }
                      }
                      .alignItems(HorizontalAlign.Start)
                      .layoutWeight(1)
                      YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 })
                    }
                    .width('100%')
                    .padding({ left: 16, right: 14, top: 13, bottom: 13 })
                    .onClick(() => this.chooseWizardPreset(pr))
                  }, (pr: ProviderPreset) => JSON.stringify([
                    pr.id, pr.icon, presetDisplayName(pr, this.lang), presetDescription(pr, this.lang),
                  ]))
                }
                .width('100%')
                .borderRadius(16)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
            }
          }, (cat: ProviderCategory) => `${cat}:${this.lang}`)

          // Custom provider entry
          Row() {
            Text(providersThemesStrings(this.lang).providersCategoryCustom)
              .fontSize(scaledFont(15, this.textScaleIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.control)
              .layoutWeight(1)
            YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.control })
          }
          .width('100%')
          .padding({ left: 16, right: 14, top: 14, bottom: 14 })
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .onClick(() => this.chooseWizardPreset(null))
        } else if (this.wizardStep === 2) {
          Column({ space: 10 }) {
            TextInput({
              text: this.wizardName,
              placeholder: providersThemesStrings(this.lang).providersNamePlaceholder,
            })
              .height(42)
              .fontSize(scaledFont(14.5, this.textScaleIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .onChange((v: string) => { this.wizardName = v; })

            TextInput({
              text: this.wizardApiKey,
              placeholder: providersThemesStrings(this.lang).providersApiKeyPlaceholder,
            })
              .type(InputType.Password)
              .height(42)
              .fontSize(scaledFont(14, this.textScaleIndex))
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .onChange((v: string) => { this.wizardApiKey = v; })
            this.KeyLink()

            TextInput({
              text: this.wizardAnthropic,
              placeholder: providersThemesStrings(this.lang).providersAnthropicEndpoint,
            })
              .height(40)
              .fontSize(scaledFont(13, this.textScaleIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .onChange((v: string) => { this.wizardAnthropic = v; })

            TextInput({
              text: this.wizardChat,
              placeholder: providersThemesStrings(this.lang).providersChatEndpoint,
            })
              .height(40)
              .fontSize(scaledFont(13, this.textScaleIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .onChange((v: string) => { this.wizardChat = v; })

            TextInput({
              text: this.wizardResponses,
              placeholder: providersThemesStrings(this.lang).providersResponsesEndpoint,
            })
              .height(40)
              .fontSize(scaledFont(13, this.textScaleIndex))
              .fontFamily(MONO_FONT_FAMILY)
              .fontColor(this.palette.ink)
              .placeholderColor(this.palette.faint)
              .backgroundColor(this.palette.subtle)
              .borderRadius(10)
              .onChange((v: string) => { this.wizardResponses = v; })

            Row({ space: 10 }) {
              Button(providersThemesStrings(this.lang).providersBack)
                .layoutWeight(1)
                .height(42)
                .borderRadius(12)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .onClick(() => { this.wizardStep = 1; })
              Button(providersThemesStrings(this.lang).providersNext)
                .layoutWeight(1)
                .height(42)
                .borderRadius(12)
                .fontColor(this.palette.onFill)
                .backgroundColor(this.palette.control)
                .enabled(this.wizardName.trim().length > 0 && Object.keys(this.wizardEndpoints()).length > 0)
                .onClick(() => { this.wizardStep = 3; })
            }
            .width('100%')
          }
          .width('100%')
          .padding(16)
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
        } else {
          if (this.wizardAgentChoices().length > 0) {
            ProviderAgentPicks({
              agents: this.wizardAgentChoices(),
              picked: this.wizardAgents,
              palette: this.palette,
              lang: this.lang,
              isDark: this.isDark,
              textScaleIndex: this.textScaleIndex,
              onPicked: (ids: string[]): void => { this.wizardAgents = ids; },
            })
          }
          Column({ space: 10 }) {
            Row({ space: 8 }) {
              TextInput({
                text: this.wizardCustomModelId,
                placeholder: providersThemesStrings(this.lang).providersModelIdPlaceholder,
              })
                .layoutWeight(1)
                .height(40)
                .fontSize(scaledFont(13.5, this.textScaleIndex))
                .fontFamily(MONO_FONT_FAMILY)
                .fontColor(this.palette.ink)
                .placeholderColor(this.palette.faint)
                .backgroundColor(this.palette.subtle)
                .borderRadius(10)
                .onChange((v: string) => { this.wizardCustomModelId = v; })
              Button(providersThemesStrings(this.lang).add)
                .height(40)
                .padding({ left: 14, right: 14 })
                .borderRadius(10)
                .fontColor(this.palette.onFill)
                .backgroundColor(this.palette.control)
                .enabled(this.wizardCustomModelId.trim().length > 0)
                .onClick(() => {
                  const id = this.wizardCustomModelId.trim();
                  if (id.length === 0) return;
                  const next = this.wizardModels.slice();
                  next.push({ id, enabled: true, custom: true });
                  this.wizardModels = next;
                  this.wizardCustomModelId = '';
                })
            }
            .width('100%')

            ForEach(this.wizardModels, (m: ProviderModel) => {
              Row() {
                Text(m.name ?? m.id)
                  .fontSize(scaledFont(14.5, this.textScaleIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1)
                Toggle({ type: ToggleType.Switch, isOn: m.enabled })
                  .selectedColor(this.palette.switchOn)
                  .onChange((isOn: boolean) => {
                    this.wizardModels = changedProviderModels(this.wizardModels, m.id, { enabled: isOn });
                  })
              }
              .width('100%')
              .padding({ top: 6, bottom: 6 })
            }, (m: ProviderModel) => `wiz-${m.id}-${m.enabled}`)

            Row({ space: 10 }) {
              Button(providersThemesStrings(this.lang).providersBack)
                .layoutWeight(1)
                .height(42)
                .borderRadius(12)
                .fontColor(this.palette.ink)
                .backgroundColor(this.palette.subtle)
                .onClick(() => { this.wizardStep = 2; })
              Button() {
                if (this.wizardSubmitting) {
                  TurnDots({ phase: 'fetch', color: this.palette.onFill, dotGridSize: 14 })
                } else {
                  Text(providersThemesStrings(this.lang).providersFinish)
                    .fontSize(scaledFont(15, this.textScaleIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.onFill)
                }
              }
              .layoutWeight(1)
              .height(42)
              .borderRadius(12)
              .backgroundColor(this.palette.control)
              .enabled(!this.wizardSubmitting)
              .onClick(() => { void this.finishWizard(); })
            }
            .width('100%')
          }
          .width('100%')
          .padding(16)
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
        }
      }
      .padding({ left: 16, right: 16, top: 6, bottom: Math.max(28, this.bottomInset + 20) })
    }
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }

  private goBack(): void {
    if (this.viewMode === 'list') this.onBack();
    else this.viewMode = 'list';
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column() {
        // Top Bar
        Row({ space: 10 }) {
          Button({ type: ButtonType.Circle }) {
            BackArrow({ icon: 'chevron-left', iconSize: 18, tint: this.palette.ink, onBack: (): void => this.goBack() })
          }
          .width(36)
          .height(36)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
          .accessibilityGroup(true)
          .accessibilityRole(AccessibilityRoleType.BUTTON)
          .accessibilityText(this.lang === 'zh-CN' ? '返回' : 'Back')
          .onClick((): void => this.goBack())

          if (this.viewMode === 'detail' && this.selectedProvider() !== undefined) {
            ProviderMark({
              palette: this.palette, name: this.detail().name, icon: this.detail().icon ?? '',
              presetId: this.detail().presetId ?? '', local: this.detail().category === 'local',
            })
          } else if (this.viewMode === 'wizard' && this.wizardStep > 1 && this.wizardPreset !== null) {
            ProviderMark({
              palette: this.palette, name: this.pageTitle(), icon: this.wizardPreset?.icon ?? '',
              presetId: this.wizardPreset?.id ?? '', local: this.wizardPreset?.category === 'local',
            })
          }
          Column({ space: 2 }) {
            Text(this.pageTitle())
              .fontSize(scaledFont(17, this.textScaleIndex))
              .fontWeight(600)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
            if (this.host() !== undefined) {
              Row({ space: 5 }) {
                HostIcon({ platform: (this.host() as HostSummary).platform, iconSize: 12, tint: this.palette.ink3 })
                Text((this.host() as HostSummary).name)
                  .fontSize(scaledFont(12, this.textScaleIndex))
                  .fontColor(this.palette.ink3)
              }
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)

          if (this.viewMode === 'list' && this.isOnline()) {
            Button({ type: ButtonType.Circle }) {
              if (this.loading) {
                TurnDots({ phase: 'fetch', color: this.palette.ink2, dotGridSize: 13 })
              } else {
                YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.ink2 })
                  .accessibilityLevel('no-hide-descendants')
              }
            }
            .width(36)
            .height(36)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .responseRegion({ x: -6, y: -6, width: 48, height: 48 })
            .accessibilityRole(AccessibilityRoleType.BUTTON)
            .accessibilityText(this.lang === 'zh-CN' ? '刷新' : 'Refresh')
            .enabled(!this.loading)
            .onClick(() => { void this.reloadAll(); })

            if (this.loaded && this.loadFailure?.kind !== 'older') {
              Button() {
                Row({ space: 4 }) {
                  YuyuIcon({ icon: 'plus', iconSize: 14, tint: this.palette.onFill })
                  Text(providersThemesStrings(this.lang).add)
                    .fontSize(scaledFont(13, this.textScaleIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.onFill)
                }
              }
              .height(34)
              .padding({ left: 12, right: 12 })
              .borderRadius(17)
              .backgroundColor(this.palette.control)
              .onClick(() => this.startWizard())
            }
          } else if (this.viewMode === 'detail' && this.selectedProvider() !== undefined) {
            Button() {
              if (this.testingConnection) {
                TurnDots({ phase: 'fetch', color: this.palette.control, dotGridSize: 13 })
              } else {
                Text(providersThemesStrings(this.lang).providersTestConnection)
                  .fontSize(scaledFont(13, this.textScaleIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.control)
              }
            }
            .height(34)
            .padding({ left: 12, right: 12 })
            .borderRadius(17)
            .backgroundColor(this.palette.primaryBg)
            .onClick(() => {
              const p = this.selectedProvider();
              if (p !== undefined) void this.runConnectionTest(p);
            })
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 8, bottom: 10 })

        if (this.viewMode === 'list') {
          this.ListBody()
        } else if (this.viewMode === 'wizard') {
          this.WizardBody()
        } else if (this.selectedProvider() !== undefined) {
          if (this.saveProblem.length > 0) {
            Row({ space: 8 }) {
              YuyuIcon({ icon: 'alert', iconSize: 16, tint: this.palette.danger })
              Text(this.saveProblem)
                .fontSize(scaledFont(13, this.textScaleIndex))
                .fontColor(this.palette.danger)
                .layoutWeight(1)
            }
            .width('92%')
            .padding(12)
            .margin({ bottom: 8 })
            .borderRadius(12)
            .backgroundColor(this.palette.dangerTint)
            .onClick(() => { this.saveProblem = ''; })
          }
          this.DetailBody()
        }
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk)

      Column().width(0).height(0).bindSheet($$this.syncSheetOpen, this.SyncDiffSheet, {
        height: SheetSize.MEDIUM,
        dragBar: true,
        backgroundColor: this.palette.card,
        showClose: false,
      })
      Column().width(0).height(0).bindSheet($$this.addModelSheetOpen, this.AddModelSheet, {
        height: SheetSize.MEDIUM,
        dragBar: true,
        backgroundColor: this.palette.card,
        showClose: false,
      })
      Column().width(0).height(0).bindSheet($$this.contextSheetOpen, this.ContextPickerSheet, {
        height: SheetSize.FIT_CONTENT,
        dragBar: true,
        backgroundColor: this.palette.card,
        showClose: false,
      })

      if (this.removeConfirmOpen && this.selectedProvider() !== undefined) {
        Scrim({ tint: this.palette.scrim, onBack: () => { this.removeConfirmOpen = false; } });

        Column({ space: 14 }) {
          Text(providersThemesStrings(this.lang).providersRemoveConfirmTitle)
            .fontSize(scaledFont(16.5, this.textScaleIndex))
            .fontWeight(600)
            .fontColor(this.palette.ink)
          Text(providersThemesStrings(this.lang).providersRemoveConfirmBody
            .replace('{name}', (this.selectedProvider() as HostModelProvider).name))
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontColor(this.palette.ink2)
          Row({ space: 10 }) {
            Button(providersThemesStrings(this.lang).cancel)
              .layoutWeight(1)
              .height(40)
              .borderRadius(10)
              .fontColor(this.palette.ink)
              .backgroundColor(this.palette.subtle)
              .onClick(() => { this.removeConfirmOpen = false; })
            Button(providersThemesStrings(this.lang).remove)
              .layoutWeight(1)
              .height(40)
              .borderRadius(10)
              .fontColor('#FFFFFF')
              .backgroundColor(this.palette.danger)
              .onClick(() => {
                const p = this.selectedProvider();
                if (p !== undefined) void this.confirmRemoveProvider(p);
              })
          }
          .width('100%')
        }
        .width('86%')
        .padding(20)
        .borderRadius(18)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })
      }
    }
    .width('100%')
    .height('100%')
  }
}
