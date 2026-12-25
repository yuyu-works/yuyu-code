// Model Providers management page (`g11-computers`) — 1:1 parity with mobile hi-fi & iOS PR #222.
// Enforces the one-way architecture principle: providers manage endpoints, keys, and models only;
// agents choose which providers they use ("Used in agents" is strictly read-only reverse navigation).

import type {
  AgentProviderBinding,
  DiscoveredConfigProvider,
  HostModelProvider,
  HostSummary,
  ProviderCategory,
  ProviderModel,
  ProviderPreset,
  ProviderSyncModelsResult,
  ProviderTestResult,
} from '@yuyu/kit';
import {
  agentsUsingProvider,
  formatProviderBalance,
  formatProviderCompactPrice,
  formatProviderContextTokens,
  PROVIDER_CONTEXT_PRESETS,
  providerEnabledModelCount,
} from '@yuyu/kit';
import type { AppStore } from '../state/AppStore';
import {
  applyModelProviderSync,
  clearModelProviderKey,
  createModelProvider,
  discoverConfigProviders,
  filterPresetsByCategory,
  importDiscoveredProvider,
  listAgentProviderBindings,
  listModelProviders,
  listProviderPresets,
  PRESET_PICKER_CATEGORIES,
  ProvidersRpcCaller,
  refreshModelProviderBalance,
  removeModelProvider,
  setModelProviderKey,
  syncModelProviderModels,
  testModelProvider,
  updateModelProvider,
  withModelContext,
  withModelEnabled,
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
import { TurnDots } from '../components/TurnDots';
import { BOTTOM_INSET_KEY, TOP_INSET_KEY } from '../entryability/EntryAbility';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';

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
  @State loaded: boolean = false;
  @State loadFailure: HostLoadFailure | null = null;
  private loadSeq: number = 0;
  private wasOnline: boolean = false;
  private alive: boolean = false;
  private unsubConn: (() => void) | null = null;
  @State providers: HostModelProvider[] = [];
  @State presets: ProviderPreset[] = [];
  @State discovered: DiscoveredConfigProvider[] = [];
  @State bindings: AgentProviderBinding[] = [];
  @State importingId: string = '';

  // Detail state
  @State selectedId: string = '';
  @State apiKeyDraft: string = '';
  @State endpointAnthropic: string = '';
  @State endpointChat: string = '';
  @State endpointResponses: string = '';
  @State savingDetail: boolean = false;
  @State testingConnection: boolean = false;
  @State testResult: ProviderTestResult | null = null;
  @State refreshingBalance: boolean = false;
  @State syncingModels: boolean = false;
  @State syncDiff: ProviderSyncModelsResult | null = null;
  @State syncSheetOpen: boolean = false;
  // What Apply does: every new model unless turned off, and only the missing ones the user picks.
  @State syncAdd: string[] = [];
  @State syncRemove: string[] = [];
  @State addModelSheetOpen: boolean = false;
  @State newModelId: string = '';
  @State newModelName: string = '';
  @State newModelContext: number = 200000;
  @State contextPickerModelId: string = '';
  @State contextSheetOpen: boolean = false;
  @State removeConfirmOpen: boolean = false;

  // 3-step Wizard state
  @State wizardStep: number = 1;
  @State wizardPresetId: string = '';
  @State wizardPresetQuery: string = '';
  @State wizardCategory: ProviderCategory = 'custom';
  @State wizardName: string = '';
  @State wizardApiKey: string = '';
  @State wizardAnthropic: string = '';
  @State wizardChat: string = '';
  @State wizardResponses: string = '';
  @State wizardModels: ProviderModel[] = [];
  @State wizardCustomModelId: string = '';
  @State wizardSubmitting: boolean = false;

  aboutToAppear(): void {
    this.alive = true;
    this.unsubConn = this.store.onHostConnectionChange((changedHostId: string): void => {
      if (changedHostId.length === 0 || changedHostId === this.hostId) {
        this.syncOnline();
      }
    });
    this.syncOnline();
  }

  aboutToDisappear(): void {
    this.alive = false;
    if (this.unsubConn !== null) {
      this.unsubConn();
      this.unsubConn = null;
    }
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

  private async reloadAll(hydrateMode: 'none' | 'ifClean' | 'endpoints' = 'ifClean'): Promise<void> {
    if (!this.isOnline()) return;
    const seq = ++this.loadSeq;
    this.loading = true;
    this.loadFailure = null;
    try {
      const r = this.rpc();
      const list = await listModelProviders(r);
      const pres = await listProviderPresets(r).catch((): ProviderPreset[] => []);
      const disc = await discoverConfigProviders(r).catch((): DiscoveredConfigProvider[] => []);
      const binds = await listAgentProviderBindings(r).catch((): AgentProviderBinding[] => []);
      if (seq === this.loadSeq) {
        const prev = this.selectedProvider();
        const dirty = this.hasUnsavedDetailDrafts(prev);
        this.providers = list;
        this.loaded = true;
        this.presets = pres;
        this.discovered = disc.filter((d: DiscoveredConfigProvider): boolean => !d.alreadyImported);
        this.bindings = binds;
        const cur = this.selectedProvider();
        if (cur !== undefined) {
          if (hydrateMode === 'endpoints') {
            this.hydrateEndpointDrafts(cur);
          } else if (hydrateMode === 'ifClean' && !dirty) {
            this.hydrateDetailDrafts(cur);
          }
        }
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

  private hasUnsavedDetailDrafts(p: HostModelProvider | undefined): boolean {
    if (this.apiKeyDraft.length > 0) return true;
    if (p === undefined) return false;
    return this.endpointAnthropic !== (p.endpoints.anthropic ?? '') ||
      this.endpointChat !== (p.endpoints.openaiChat ?? '') ||
      this.endpointResponses !== (p.endpoints.openaiResponses ?? '');
  }

  private hydrateEndpointDrafts(p: HostModelProvider): void {
    this.endpointAnthropic = p.endpoints.anthropic ?? '';
    this.endpointChat = p.endpoints.openaiChat ?? '';
    this.endpointResponses = p.endpoints.openaiResponses ?? '';
  }

  private hydrateDetailDrafts(p: HostModelProvider): void {
    this.apiKeyDraft = '';
    this.hydrateEndpointDrafts(p);
  }

  private openDetail(p: HostModelProvider): void {
    this.selectedId = p.id;
    this.testResult = null;
    this.syncDiff = null;
    this.hydrateDetailDrafts(p);
    this.viewMode = 'detail';
  }

  private startWizard(): void {
    this.wizardStep = 1;
    this.wizardPresetId = '';
    this.wizardPresetQuery = '';
    this.wizardCategory = 'custom';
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
    if (preset === null) {
      this.wizardPresetId = '';
      this.wizardCategory = 'custom';
      this.wizardName = '';
      this.wizardAnthropic = '';
      this.wizardChat = '';
      this.wizardResponses = '';
      this.wizardModels = [];
    } else {
      this.wizardPresetId = preset.id;
      this.wizardCategory = preset.category;
      this.wizardName = preset.name;
      this.wizardAnthropic = preset.endpoints.anthropic ?? '';
      this.wizardChat = preset.endpoints.openaiChat ?? '';
      this.wizardResponses = preset.endpoints.openaiResponses ?? '';
      this.wizardModels = preset.defaultModels.slice();
    }
    this.wizardStep = 2;
  }

  private async importDiscovered(item: DiscoveredConfigProvider): Promise<void> {
    if (this.importingId.length > 0) return;
    this.importingId = `${item.agentId}:${item.id}`;
    try {
      await importDiscoveredProvider(this.rpc(), item);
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
    this.testingConnection = true;
    this.testResult = null;
    try {
      let modelId: string | undefined = undefined;
      for (let i = 0; i < p.models.length; i++) {
        if (p.models[i].enabled) {
          modelId = p.models[i].id;
          break;
        }
      }
      this.testResult = await testModelProvider(this.rpc(), p.id, modelId);
    } catch (err) {
      this.testResult = { ok: false, error: (err as Error).message };
    } finally {
      this.testingConnection = false;
    }
  }

  private async toggleFollowPreset(p: HostModelProvider, follow: boolean): Promise<void> {
    try {
      await updateModelProvider(this.rpc(), p.id, { followPresetUpdates: follow });
      await this.reloadAll();
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    }
  }

  private async saveApiKey(p: HostModelProvider): Promise<void> {
    const key = this.apiKeyDraft.trim();
    if (key.length === 0 || this.savingDetail) return;
    this.savingDetail = true;
    try {
      await setModelProviderKey(this.rpc(), p.id, key);
      this.apiKeyDraft = '';
      this.store.showToast(providersThemesStrings(this.lang).providersKeySet, '', undefined, 'check');
      await this.reloadAll();
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    } finally {
      this.savingDetail = false;
    }
  }

  private async clearKey(p: HostModelProvider): Promise<void> {
    if (this.savingDetail) return;
    this.savingDetail = true;
    try {
      await clearModelProviderKey(this.rpc(), p.id);
      await this.reloadAll();
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    } finally {
      this.savingDetail = false;
    }
  }

  private async saveEndpoints(p: HostModelProvider): Promise<void> {
    if (this.savingDetail) return;
    this.savingDetail = true;
    try {
      await updateModelProvider(this.rpc(), p.id, {
        endpoints: {
          anthropic: this.endpointAnthropic.trim().length > 0 ? this.endpointAnthropic.trim() : undefined,
          openaiChat: this.endpointChat.trim().length > 0 ? this.endpointChat.trim() : undefined,
          openaiResponses: this.endpointResponses.trim().length > 0 ? this.endpointResponses.trim() : undefined,
          gemini: p.endpoints.gemini,
        },
      });
      this.store.showToast(providersThemesStrings(this.lang).save, '', undefined, 'check');
      await this.reloadAll('endpoints');
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    } finally {
      this.savingDetail = false;
    }
  }

  private async refreshBalance(p: HostModelProvider): Promise<void> {
    if (this.refreshingBalance) return;
    this.refreshingBalance = true;
    try {
      await refreshModelProviderBalance(this.rpc(), p.id);
      await this.reloadAll();
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    } finally {
      this.refreshingBalance = false;
    }
  }

  private async toggleModel(p: HostModelProvider, modelId: string, enabled: boolean): Promise<void> {
    try {
      await updateModelProvider(this.rpc(), p.id, { models: withModelEnabled(p.models, modelId, enabled) });
      await this.reloadAll();
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    }
  }

  private async updateModelContext(p: HostModelProvider, modelId: string, contextWindow: number): Promise<void> {
    try {
      await updateModelProvider(this.rpc(), p.id, { models: withModelContext(p.models, modelId, contextWindow) });
      this.contextSheetOpen = false;
      await this.reloadAll();
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    }
  }

  private async addCustomModel(p: HostModelProvider): Promise<void> {
    const id = this.newModelId.trim();
    if (id.length === 0) return;
    const nextModels = p.models.slice();
    nextModels.push({
      id,
      name: this.newModelName.trim().length > 0 ? this.newModelName.trim() : undefined,
      enabled: true,
      contextWindow: this.newModelContext,
    });
    try {
      await updateModelProvider(this.rpc(), p.id, { models: nextModels });
      this.newModelId = '';
      this.newModelName = '';
      this.addModelSheetOpen = false;
      await this.reloadAll();
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    }
  }

  private async runSyncModels(p: HostModelProvider): Promise<void> {
    if (this.syncingModels) return;
    this.syncingModels = true;
    try {
      this.syncDiff = await syncModelProviderModels(this.rpc(), p.id);
      this.syncAdd = this.syncDiff.added.map((m: ProviderModel): string => m.id);
      this.syncRemove = [];
      if (this.syncDiff.added.length === 0 && this.syncDiff.missing.length === 0) {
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
    if (this.syncDiff === null) return;
    const add = this.syncDiff.added.filter((m: ProviderModel): boolean => this.syncAdd.includes(m.id));
    try {
      await applyModelProviderSync(this.rpc(), p.id, add, this.syncRemove);
      this.syncSheetOpen = false;
      this.syncDiff = null;
      await this.reloadAll();
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    }
  }

  private async confirmRemoveProvider(p: HostModelProvider): Promise<void> {
    this.removeConfirmOpen = false;
    try {
      await removeModelProvider(this.rpc(), p.id);
      this.selectedId = '';
      this.viewMode = 'list';
      await this.reloadAll();
    } catch (err) {
      this.store.showToast((err as Error).message, '', undefined, 'alert');
    }
  }

  private async finishWizard(): Promise<void> {
    if (this.wizardSubmitting || this.wizardName.trim().length === 0) return;
    this.wizardSubmitting = true;
    try {
      const created = await createModelProvider(this.rpc(), {
        name: this.wizardName.trim(),
        presetId: this.wizardPresetId.length > 0 ? this.wizardPresetId : undefined,
        category: this.wizardCategory,
        apiKey: this.wizardApiKey.trim().length > 0 ? this.wizardApiKey.trim() : undefined,
        endpoints: {
          anthropic: this.wizardAnthropic.trim().length > 0 ? this.wizardAnthropic.trim() : undefined,
          openaiChat: this.wizardChat.trim().length > 0 ? this.wizardChat.trim() : undefined,
          openaiResponses: this.wizardResponses.trim().length > 0 ? this.wizardResponses.trim() : undefined,
        },
        models: this.wizardModels,
        followPresetUpdates: this.wizardPresetId.length > 0,
      });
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

  private picked(ids: string[], id: string, on: boolean): string[] {
    const rest = ids.filter((other: string): boolean => other !== id);
    return on ? rest.concat([id]) : rest;
  }

  @Builder
  private SyncRow(sign: string, label: string, tint: string, on: boolean, choose: (on: boolean) => void) {
    Row({ space: 8 }) {
      Text(sign)
        .fontSize(scaledFont(13, this.textScaleIndex))
        .fontWeight(FontWeight.Bold)
        .fontColor(tint)
      Text(label)
        .fontSize(scaledFont(14, this.textScaleIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1)
      Toggle({ type: ToggleType.Checkbox, isOn: on })
        .selectedColor(this.palette.control)
        .onChange((isOn: boolean): void => choose(isOn))
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 4, bottom: 4 })
    .borderRadius(8)
    .backgroundColor(this.palette.subtle)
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
          Column({ space: 10 }) {
            ForEach(this.syncDiff.added, (m: ProviderModel) => {
              this.SyncRow('+', m.name ?? m.id, this.palette.added, this.syncAdd.includes(m.id), (on: boolean): void => {
                this.syncAdd = this.picked(this.syncAdd, m.id, on);
              })
            }, (m: ProviderModel) => `add-${m.id}`)

            if (this.syncDiff.missing.length > 0) {
              Text(yuyuUiCopy(this.lang).providerModelsMissing)
                .fontSize(scaledFont(12.5, this.textScaleIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
            }
            ForEach(this.syncDiff.missing, (id: string) => {
              this.SyncRow('−', id, this.palette.removed, this.syncRemove.includes(id), (on: boolean): void => {
                this.syncRemove = this.picked(this.syncRemove, id, on);
              })
            }, (id: string) => `rem-${id}`)
          }
          .width('100%')
        }
        .constraintSize({ maxHeight: 240 })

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
            .fontColor('#FFFFFF')
            .backgroundColor(this.palette.control)
            .enabled(this.syncAdd.length + this.syncRemove.length > 0)
            .onClick(() => {
              const p = this.selectedProvider();
              if (p !== undefined) void this.applySyncDiff(p);
            })
        }
        .width('100%')
      }
    }
    .width('100%')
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
            .fontColor(this.newModelContext === ctxVal ? '#FFFFFF' : this.palette.ink)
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
        .fontColor('#FFFFFF')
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
                    Column({ space: 2 }) {
                      Text(d.name)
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
                        TurnDots({ phase: 'fetch', color: '#FFFFFF', dotGridSize: 13 })
                      } else {
                        Text(providersThemesStrings(this.lang).providersImport)
                          .fontSize(scaledFont(13, this.textScaleIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor('#FFFFFF')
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
                }, (d: DiscoveredConfigProvider) => `${d.agentId}:${d.id}`)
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
              TurnDots({ phase: 'fetch', color: this.palette.fox, dotGridSize: 14 })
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
                .fontColor('#FFFFFF')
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
                  Column({ space: 4 }) {
                    Row({ space: 6 }) {
                      Text(p.name)
                        .fontSize(scaledFont(15.5, this.textScaleIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink)
                    }

                    Column({ space: 2 }) {
                      Text(p.hasKey
                        ? (p.keyHint !== undefined ? `${providersThemesStrings(this.lang).providersKeySet} (${p.keyHint})` : providersThemesStrings(this.lang).providersKeySet)
                        : providersThemesStrings(this.lang).providersKeyMissing)
                        .fontSize(scaledFont(12, this.textScaleIndex))
                        .fontColor(p.hasKey ? this.palette.success : this.palette.warning)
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
              }, (p: HostModelProvider) => p.id)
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
  private DetailBody(p: HostModelProvider) {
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

        if (p.presetId !== undefined) {
          Column() {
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
              Toggle({ type: ToggleType.Switch, isOn: p.followPresetUpdates === true })
                .selectedColor(this.palette.switchOn)
                .onChange((isOn: boolean) => { void this.toggleFollowPreset(p, isOn); })
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 12, bottom: 12 })
          }
          .width('100%')
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
        }

        // API Key section
        Column({ space: 10 }) {
          Row() {
            Text(providersThemesStrings(this.lang).providersApiKeySection)
              .fontSize(scaledFont(13.5, this.textScaleIndex))
              .fontWeight(600)
              .fontColor(this.palette.ink)
              .layoutWeight(1)
            Text(p.hasKey ? (p.keyHint ?? providersThemesStrings(this.lang).providersKeySet) : providersThemesStrings(this.lang).providersKeyMissing)
              .fontSize(scaledFont(12.5, this.textScaleIndex))
              .fontFamily(p.keyHint !== undefined ? MONO_FONT_FAMILY : '')
              .fontColor(p.hasKey ? this.palette.success : this.palette.warning)
          }
          .width('100%')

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

          Row({ space: 10 }) {
            Button(p.hasKey
              ? providersThemesStrings(this.lang).providersReplaceKey
              : providersThemesStrings(this.lang).providersSetKey)
              .layoutWeight(1)
              .height(38)
              .borderRadius(10)
              .fontSize(scaledFont(14, this.textScaleIndex))
              .fontColor('#FFFFFF')
              .backgroundColor(this.palette.control)
              .enabled(this.apiKeyDraft.trim().length > 0 && !this.savingDetail)
              .onClick(() => { void this.saveApiKey(p); })

            if (p.hasKey) {
              Button(providersThemesStrings(this.lang).providersClearKey)
                .height(38)
                .padding({ left: 14, right: 14 })
                .borderRadius(10)
                .fontSize(scaledFont(13.5, this.textScaleIndex))
                .fontColor(this.palette.danger)
                .backgroundColor(this.palette.dangerTint)
                .onClick(() => { void this.clearKey(p); })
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

          Text(providersThemesStrings(this.lang).providersCodexResponsesHint)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontColor(this.palette.warning)
            .width('100%')

          Button(providersThemesStrings(this.lang).save)
            .width('100%')
            .height(38)
            .borderRadius(10)
            .fontSize(scaledFont(14, this.textScaleIndex))
            .fontColor('#FFFFFF')
            .backgroundColor(this.palette.control)
            .enabled(!this.savingDetail)
            .onClick(() => { void this.saveEndpoints(p); })
        }
        .width('100%')
        .padding(16)
        .borderRadius(16)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })

        // Balance card
        if (p.balance !== undefined) {
          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text(providersThemesStrings(this.lang).providersBalanceSection)
                .fontSize(scaledFont(13, this.textScaleIndex))
                .fontColor(this.palette.ink3)
              Text(formatProviderBalance(p.balance) || p.balance.error || '–')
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
            .onClick(() => { void this.refreshBalance(p); })
          }
          .width('100%')
          .padding(16)
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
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
            .onClick(() => { void this.runSyncModels(p); })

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

          ForEach(p.models, (m: ProviderModel, idx: number) => {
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
                    .constraintSize({ maxWidth: 160 })
                  if (formatProviderCompactPrice(m.pricing).length > 0) {
                    Text(formatProviderCompactPrice(m.pricing))
                      .fontSize(scaledFont(11.5, this.textScaleIndex))
                      .fontColor(this.palette.ink3)
                  }
                }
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

              Toggle({ type: ToggleType.Switch, isOn: m.enabled })
                .selectedColor(this.palette.switchOn)
                .onChange((isOn: boolean) => { void this.toggleModel(p, m.id, isOn); })
            }
            .width('100%')
            .padding({ left: 16, right: 14, top: 10, bottom: 10 })
          }, (m: ProviderModel) => m.id)
        }
        .width('100%')
        .padding({ bottom: 6 })
        .borderRadius(16)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line })

        // Used in agents (strictly one-way read-only reverse navigation!)
        Column({ space: 6 }) {
          Text(providersThemesStrings(this.lang).providersUsedInSection)
            .fontSize(scaledFont(12.5, this.textScaleIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink3)
            .padding({ left: 4 })

          Column() {
            if (agentsUsingProvider(p.id, this.bindings).length === 0) {
              Text(providersThemesStrings(this.lang).providersUsedInNone)
                .fontSize(scaledFont(14, this.textScaleIndex))
                .fontColor(this.palette.ink3)
                .width('100%')
                .padding(14)
            } else {
              ForEach(agentsUsingProvider(p.id, this.bindings), (b: AgentProviderBinding, idx: number) => {
                if (idx > 0) {
                  Divider().color(this.palette.lineSubtle).margin({ left: 16 })
                }
                Row() {
                  Text(b.agentName)
                    .fontSize(scaledFont(15, this.textScaleIndex))
                    .fontColor(this.palette.ink)
                    .layoutWeight(1)
                  if (b.defaultProviderId === p.id) {
                    Text(providersThemesStrings(this.lang).defaultLabel)
                      .fontSize(scaledFont(12, this.textScaleIndex))
                      .fontColor(this.palette.control)
                      .margin({ right: 6 })
                  }
                  if (this.onOpenAgent !== undefined) {
                    YuyuIcon({ icon: 'chevron-right', iconSize: 15, tint: this.palette.ink3 })
                  }
                }
                .width('100%')
                .padding({ left: 16, right: 14, top: 13, bottom: 13 })
                .onClick(() => {
                  if (this.onOpenAgent !== undefined) this.onOpenAgent(b.agentId);
                })
              }, (b: AgentProviderBinding) => b.agentId)
            }
          }
          .width('100%')
          .borderRadius(16)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })

          Text(providersThemesStrings(this.lang).providersUsedInFooter)
            .fontSize(scaledFont(12, this.textScaleIndex))
            .fontColor(this.palette.ink3)
            .padding({ left: 4 })
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)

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
              .height(36)
              .padding(0)
              .onChange((v: string) => { this.wizardPresetQuery = v; })
          }
          .width('100%')
          .height(40)
          .padding({ left: 12, right: 12 })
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
                    Row() {
                      Column({ space: 2 }) {
                        Text(pr.name)
                          .fontSize(scaledFont(15, this.textScaleIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink)
                        if (pr.description !== undefined) {
                          Text(pr.description)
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
                  }, (pr: ProviderPreset) => pr.id)
                }
                .width('100%')
                .borderRadius(16)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
            }
          }, (cat: ProviderCategory) => cat)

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
                .fontColor('#FFFFFF')
                .backgroundColor(this.palette.control)
                .enabled(this.wizardName.trim().length > 0)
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
                .fontColor('#FFFFFF')
                .backgroundColor(this.palette.control)
                .enabled(this.wizardCustomModelId.trim().length > 0)
                .onClick(() => {
                  const id = this.wizardCustomModelId.trim();
                  if (id.length === 0) return;
                  const next = this.wizardModels.slice();
                  next.push({ id, enabled: true });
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
                    this.wizardModels = withModelEnabled(this.wizardModels, m.id, isOn);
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
                  TurnDots({ phase: 'fetch', color: '#FFFFFF', dotGridSize: 14 })
                } else {
                  Text(providersThemesStrings(this.lang).providersFinish)
                    .fontSize(scaledFont(15, this.textScaleIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor('#FFFFFF')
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
    .scrollBar(BarState.Off)
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column() {
        // Top Bar
        Row({ space: 10 }) {
          Button({ type: ButtonType.Circle }) {
            YuyuIcon({ icon: 'chevron-left', iconSize: 18, tint: this.palette.ink })
          }
          .width(36)
          .height(36)
          .backgroundColor(this.palette.card)
          .border({ width: 0.5, color: this.palette.line })
          .onClick(() => {
            if (this.viewMode === 'list') {
              this.onBack();
            } else {
              this.viewMode = 'list';
            }
          })

          Column({ space: 2 }) {
            Text(this.viewMode === 'wizard'
              ? providersThemesStrings(this.lang).providersWizardTitle
              : this.viewMode === 'detail' && this.selectedProvider() !== undefined
                ? (this.selectedProvider() as HostModelProvider).name
                : providersThemesStrings(this.lang).providersTitle)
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
                TurnDots({ phase: 'fetch', color: this.palette.control, dotGridSize: 13 })
              } else {
                YuyuIcon({ icon: 'refresh', iconSize: 16, tint: this.palette.ink2 })
              }
            }
            .width(34)
            .height(34)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .enabled(!this.loading)
            .onClick(() => { void this.reloadAll(); })

            if (this.loaded && this.loadFailure?.kind !== 'older') {
              Button() {
                Row({ space: 4 }) {
                  YuyuIcon({ icon: 'plus', iconSize: 14, tint: '#FFFFFF' })
                  Text(providersThemesStrings(this.lang).add)
                    .fontSize(scaledFont(13, this.textScaleIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor('#FFFFFF')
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
          this.DetailBody(this.selectedProvider() as HostModelProvider)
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
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor(this.palette.scrim)
          .onClick(() => { this.removeConfirmOpen = false; })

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
