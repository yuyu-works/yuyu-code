// Host Memory Management Page:
// - Enable/disable toggle via memory.setEnabled
// - Pluggable memoryBackend provider switcher (Default provider + collapsible Per-layer routing)
// - Scope tabs: Global / Projects / Bots with clickable external source pill & E2EE Cloud Sync boundary note
// - Debounced `memory.query` search (with semantic search indicator) & `Load more` pagination
// - Capability & readOnly pruning across Add / Edit / Delete / Move to Global
// - Non-silent degraded guide card (needs_setup / disabled / error / missing)
// - Import from local agent files via MemoryImportSheet

import {
  botFaceKey,
  botMemoryScope,
  buildDefaultMemoryProviderUpdate,
  buildLayerMemoryOverrideUpdate,
  buildResetMemoryLayerToBuiltinUpdate,
  BUILTIN_MEMORY_BACKEND_ID,
  canUpdateMemoryEntry,
  canWriteMemoryLayer,
  countMemoryLayerOverrides,
  formatMemoryLayerList,
  getMemoryLayerOverride,
  globalMemoryScope,
  hasAnySemanticSearchLayer,
  isMemoryLayerDegraded,
  isMemoryLayerExternal,
  MEMORY_QUERY_DEFAULT_LIMIT,
  memoryBackendDisplayName,
  memoryBackendInfoById,
  memoryBackendPluginId,
  memoryBackendsForLayer,
  projectMemoryScope,
  resolveMemoryLayerStatus,
  resolveMemoryProvidersConfig,
} from '@yuyu/kit';
import type {
  BotView,
  MemoryEntry,
  MemoryLayer,
  MemoryLayerBackendState,
  MemoryLayerBackendStatus,
  MemoryOverview,
  MemoryProject,
  MemoryProvidersConfig,
  MemoryQueryMode,
  MemoryScope,
  PluginMemoryBackendInfo,
} from '@yuyu/kit';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import type { HostWireEvent } from '../state/LiveSessions';
import type { AppStore } from '../state/AppStore';
import { friendlyErrorWords } from '../state/ErrorWords';
import type { ThemePalette } from '../theme/Palette';
import { providersThemesStrings } from '../theme/ProvidersThemesStrings';
import type { YuyuStrings } from '../theme/Strings';
import { hostAdminStrings } from '../theme/HostAdminStrings';
import { scaledFont } from '../theme/Typography';
import { YuyuIcon } from '../components/YuyuIcon';
import { MemoryImportSheet } from '../components/MemoryImportSheet';
import {
  MemoryDegradedGuideCard,
  memoryLayerFullLabel,
  memoryLayerShortLabel,
  MemoryReadOnlyPill,
  MemorySemanticBadge,
  MemorySourcePill,
  memoryPickerStateLabel,
  memoryStateSuffix,
  memoryStatusInk,
  memoryStatusTint,
} from '../components/MemoryProviderParts';
import { HostSwitch } from '../components/HostSwitch';
import { PageTitleBar } from '../components/PageTitleBar';
import { showAppToast } from '../components/ToastOverlay';
import { formatAppActionFailure } from '../state/ActionFeedback';
import type { BotActionError } from '../state/BotActionFeedback';
import { TurnDots } from '../components/TurnDots';
import { MemoryEntryPage } from './MemoryEntryPage';
import { BOTTOM_INSET_KEY } from '../entryability/EntryAbility';

const FOLLOW_DEFAULT_SENTINEL: string = '__follow_default__';
const SEARCH_DEBOUNCE_MS: number = 250;

type ProviderPickerTarget = 'default' | MemoryLayer;

interface ProviderPickerOption {
  key: string;
  value: string;
  label: string;
  subtitle: string;
  state: MemoryLayerBackendState | null;
  selected: boolean;
}

@Component
export struct HostMemoryPage {
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop @Watch('changeHost') hostId: string = '';
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  onBrowseMemoryPlugins: (hostId: string) => void = () => {};
  onOpenPlugin: (hostId: string, pluginId: string) => void = () => {};

  @State loading: boolean = true;
  @State loadingEntries: boolean = false;
  @State loadingMore: boolean = false;
  @State savingProviders: boolean = false;
  @State overview: MemoryOverview | null = null;
  @State activeTab: MemoryLayer = 'global';
  @State selectedProjectPath: string = '';
  @State selectedBotId: string = '';
  @State entries: MemoryEntry[] = [];
  @State hasMoreEntries: boolean = false;
  @State queryMode: MemoryQueryMode | undefined = undefined;
  @State searchQuery: string = '';
  @State perLayerExpanded: boolean = false;
  @State providerPickerOpen: boolean = false;
  @State providerPickerTarget: ProviderPickerTarget = 'default';
  @State showImportSheet: boolean = false;
  @State editingEntry: MemoryEntry | null = null;
  @State creatingNew: boolean = false;
  @State errorText: string = '';

  private initializedExpansion: boolean = false;
  private searchTimerId: number = -1;
  private entriesLoadGen: number = 0;

  @State writingMemory: boolean = false;
  @State overviewReady: boolean = false;
  private overviewSeq: number = 0;
  private visit: number = 0;
  private stopMemory: () => void = () => {};
  private stopConnection: () => void = () => {};

  private changeHost(): void {
    this.visit++;
    this.overview = null;
    this.entriesLoadGen++;
    void this.reloadAll();
  }

  aboutToAppear(): void {
    this.stopMemory = this.store.onHostEvent((id: string, event: HostWireEvent): void => {
      if (id === this.hostId && event.type === 'memory.changed') void this.reloadAll(this.overview === null);
    });
    this.stopConnection = this.store.onHostConnectionChange((id: string): void => {
      if (id !== '' && id !== this.hostId) return;
      // Invalidate old reads. A late write receipt still belongs to this visit after a fast reconnect.
      this.overviewSeq++;
      this.overviewReady = false;
      if (this.store.hostOnline(this.hostId)) void this.reloadAll(this.overview === null);
    });
    void this.reloadAll();
  }

  aboutToDisappear(): void {
    this.visit++;
    this.overviewSeq++;
    this.stopMemory();
    this.stopConnection();
    this.clearSearchTimer();
    this.entriesLoadGen++;
  }

  private clearSearchTimer(): void {
    if (this.searchTimerId >= 0) {
      clearTimeout(this.searchTimerId);
      this.searchTimerId = -1;
    }
  }

  private hostBots(): BotView[] {
    return this.store.bots.filter((b: BotView): boolean => b.hostId === this.hostId);
  }

  private availableBackends(): PluginMemoryBackendInfo[] {
    return this.overview?.availableBackends ?? [];
  }

  private providersConfig(): MemoryProvidersConfig {
    return resolveMemoryProvidersConfig(this.overview);
  }

  private layerStatus(layer: MemoryLayer): MemoryLayerBackendStatus {
    return resolveMemoryLayerStatus(this.overview, layer);
  }

  private activeLayerStatus(): MemoryLayerBackendStatus {
    return this.layerStatus(this.activeTab);
  }

  private backendLabel(backendId: string): string {
    const s = hostAdminStrings(this.strings.language);
    return memoryBackendDisplayName(backendId, this.availableBackends(), s.memoryProviderBuiltinOption);
  }

  private backendLabelWithState(backendId: string, state: MemoryLayerBackendState): string {
    const base = this.backendLabel(backendId);
    if (backendId === BUILTIN_MEMORY_BACKEND_ID || state === 'ready') return base;
    const suffix = memoryStateSuffix(state, hostAdminStrings(this.strings.language));
    return suffix.length > 0 ? `${base} (${suffix})` : base;
  }

  private currentScope(): MemoryScope {
    if (this.activeTab === 'project' && this.selectedProjectPath.length > 0) {
      return projectMemoryScope(this.selectedProjectPath);
    }
    if (this.activeTab === 'bot' && this.selectedBotId.length > 0) {
      return botMemoryScope(this.selectedBotId);
    }
    return globalMemoryScope();
  }

  private hasSelectedTarget(): boolean {
    if (this.activeTab === 'global') return true;
    if (this.activeTab === 'project') return this.selectedProjectPath.length > 0;
    return this.selectedBotId.length > 0;
  }

  private canCreateInActiveScope(): boolean {
    if (!this.hasSelectedTarget()) return false;
    return canWriteMemoryLayer(this.activeLayerStatus());
  }

  private showsSemanticSearch(): boolean {
    if (this.queryMode === 'semantic') return true;
    return hasAnySemanticSearchLayer(this.overview);
  }

  private openBackendPluginPage(backendId: string): void {
    const pluginId = memoryBackendPluginId(backendId, this.availableBackends());
    if (pluginId !== null && pluginId.length > 0) {
      this.onOpenPlugin(this.hostId, pluginId);
    } else {
      this.onBrowseMemoryPlugins(this.hostId);
    }
  }

  private checking(field?: string): string {
    return this.store.hostSwitchStatus(this.hostId, 'memory', field);
  }

  private async reloadAll(entries: boolean = true): Promise<void> {
    const seq = ++this.overviewSeq;
    const id = this.hostId;
    this.overviewReady = false;
    if (entries) this.loading = true;
    this.errorText = '';
    try {
      const ov = await this.store.memoryOverview(id, (): boolean => seq === this.overviewSeq && id === this.hostId);
      if (seq !== this.overviewSeq || id !== this.hostId) return;
      if (this.checking() !== '') return;
      this.overview = ov;
      this.overviewReady = true;
      if (!entries) return;
      if (!this.initializedExpansion) {
        this.initializedExpansion = true;
        this.perLayerExpanded = countMemoryLayerOverrides(resolveMemoryProvidersConfig(ov)) > 0;
      }
      if (this.selectedProjectPath.length === 0 && ov.projects.length > 0) {
        this.selectedProjectPath = ov.projects[0].path;
      }
      const bots = this.hostBots();
      if (this.selectedBotId.length === 0 && bots.length > 0) {
        this.selectedBotId = bots[0].id;
      }
      await this.loadScopeEntries(false);
    } catch (err) {
      if (seq !== this.overviewSeq || this.checking() !== '') return;
      this.errorText = friendlyErrorWords(err, this.strings.language, hostAdminStrings(this.strings.language).hostOfflineNotice);
    } finally {
      if (seq === this.overviewSeq) this.loading = false;
    }
  }

  private async loadScopeEntries(append: boolean): Promise<void> {
    const status = this.activeLayerStatus();
    if (isMemoryLayerDegraded(status)) {
      this.entries = [];
      this.hasMoreEntries = false;
      this.queryMode = undefined;
      return;
    }
    if (!this.hasSelectedTarget()) {
      this.entries = [];
      this.hasMoreEntries = false;
      this.queryMode = undefined;
      return;
    }

    const gen = ++this.entriesLoadGen;
    const scope = this.currentScope();
    if (append) {
      this.loadingMore = true;
    } else {
      this.loadingEntries = true;
    }

    try {
      if (isMemoryLayerExternal(status)) {
        const offset = append ? this.entries.length : 0;
        const query = this.searchQuery.trim();
        const page = await this.store.queryMemory(
          this.hostId,
          scope,
          query.length > 0 ? query : undefined,
          offset,
          MEMORY_QUERY_DEFAULT_LIMIT,
        );
        if (gen !== this.entriesLoadGen) return;
        if (append) {
          const merged = this.entries.slice();
          for (let i = 0; i < page.items.length; i++) {
            const candidate = page.items[i];
            let exists = false;
            for (let j = 0; j < merged.length; j++) {
              if (merged[j].id === candidate.id) {
                exists = true;
                break;
              }
            }
            if (!exists) merged.push(candidate);
          }
          this.entries = merged;
        } else {
          this.entries = page.items;
        }
        this.hasMoreEntries = page.hasMore;
        this.queryMode = page.mode;
      } else {
        const list = await this.store.listMemory(this.hostId, scope);
        if (gen !== this.entriesLoadGen) return;
        this.entries = list;
        this.hasMoreEntries = false;
        this.queryMode = 'keyword';
      }
    } catch (err) {
      if (gen !== this.entriesLoadGen) return;
      this.errorText = friendlyErrorWords(err, this.strings.language, hostAdminStrings(this.strings.language).hostOfflineNotice);
    } finally {
      if (gen === this.entriesLoadGen) {
        this.loadingEntries = false;
        this.loadingMore = false;
      }
    }
  }

  private handleSearchInput(val: string): void {
    this.searchQuery = val;
    if (!isMemoryLayerExternal(this.activeLayerStatus())) return;
    this.clearSearchTimer();
    this.searchTimerId = setTimeout((): void => {
      this.searchTimerId = -1;
      void this.loadScopeEntries(false);
    }, SEARCH_DEBOUNCE_MS);
  }

  private displayedEntries(): MemoryEntry[] {
    if (isMemoryLayerExternal(this.activeLayerStatus())) {
      return this.entries;
    }
    const q = this.searchQuery.trim().toLowerCase();
    if (q.length === 0) return this.entries;
    return this.entries.filter((e: MemoryEntry): boolean =>
      e.title.toLowerCase().includes(q) ||
      e.description.toLowerCase().includes(q) ||
      e.body.toLowerCase().includes(q));
  }

  private enabledValue(bot: boolean): boolean | undefined {
    return bot ? this.overview?.botEnabled : this.overview?.enabled;
  }

  @Builder
  private MemorySwitch(bot: boolean) {
    if (this.checking(bot ? 'botEnabled' : 'enabled') !== '') {
      Text(this.checking(bot ? 'botEnabled' : 'enabled'))
        .fontSize(scaledFont(13, this.store.textSizeIndex)).fontColor(this.palette.ink2)
        .constraintSize({ maxWidth: '45%' })
        .onClick((): void => {
          if (this.store.hostOnline(this.hostId)) void this.reloadAll(this.overview === null);
        });
    } else {
      HostSwitch({
        on: this.enabledValue(bot) === true,
        usable: this.overviewReady && !this.writingMemory && this.checking() === '',
        palette: this.palette,
        language: this.strings.language,
        current: (): boolean => this.enabledValue(bot) === true,
        change: (isOn: boolean): Promise<void> => this.toggleEnabled(isOn, bot),
      });
    }
  }

  private async toggleEnabled(next: boolean, bot: boolean = false): Promise<void> {
    const current = this.enabledValue(bot);
    if (!this.overviewReady || this.writingMemory || this.checking() !== '' ||
      current === undefined || current === next) return;
    const id = this.hostId;
    const visit = this.visit;
    this.writingMemory = true;
    try {
      if (bot) await this.store.setBotMemoryEnabled(id, next);
      else await this.store.setMemoryEnabled(id, next);
      if (visit !== this.visit || id !== this.hostId || !this.store.hostOnline(id)) return;
      await this.reloadAll(false);
      if (visit !== this.visit || id !== this.hostId || this.checking() !== '') return;
      if (!this.overviewReady || this.enabledValue(bot) !== next) throw new Error(yuyuUiCopy(this.strings.language).saveFailed);
    } catch (error) {
      if (visit !== this.visit || id !== this.hostId || this.checking() !== '') return;
      if (bot && error instanceof Error) throw error;
      throw new Error(formatAppActionFailure(
        next ? 'host_memory_enable' : 'host_memory_disable', error as BotActionError, this.strings.language,
      ));
    } finally {
      this.writingMemory = false;
    }
  }

  private async applyProvidersConfig(nextConfig: MemoryProvidersConfig, toastText?: string): Promise<void> {
    if (this.savingProviders) return;
    this.savingProviders = true;
    try {
      await this.store.setMemoryProviders(this.hostId, nextConfig);
      if (toastText !== undefined && toastText.length > 0) {
        showAppToast(toastText, '', undefined, 'check-circle');
      }
      await this.reloadAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showAppToast(msg, '', undefined, 'alert');
    } finally {
      this.savingProviders = false;
    }
  }

  private async selectProviderOption(value: string): Promise<void> {
    this.providerPickerOpen = false;
    const current = this.providersConfig();
    const backends = this.availableBackends();
    const s = hostAdminStrings(this.strings.language);

    if (this.providerPickerTarget === 'default') {
      const update = buildDefaultMemoryProviderUpdate(current, value, backends);
      if (update.routedPartial !== null) {
        this.perLayerExpanded = true;
        const layersText = formatMemoryLayerList(
          update.routedPartial.layers,
          s.memoryProviderLayerGlobal,
          s.memoryProviderLayerProject,
          s.memoryProviderLayerBot,
          this.strings.language,
        );
        const defaultName = this.backendLabel(update.next.defaultBackend);
        const toast = s.memoryProviderRoutedPartialToast
          .replace('{name}', update.routedPartial.backend.name)
          .replace('{layers}', layersText)
          .replace('{defaultName}', defaultName);
        await this.applyProvidersConfig(update.next, toast);
      } else {
        await this.applyProvidersConfig(update.next);
      }
      return;
    }

    const layer = this.providerPickerTarget;
    const nextOverride = value === FOLLOW_DEFAULT_SENTINEL ? null : value;
    const nextConfig = buildLayerMemoryOverrideUpdate(current, layer, nextOverride);
    await this.applyProvidersConfig(nextConfig);
  }

  private async resetLayerToBuiltin(layer: MemoryLayer): Promise<void> {
    const s = hostAdminStrings(this.strings.language);
    const nextConfig = buildResetMemoryLayerToBuiltinUpdate(
      this.providersConfig(),
      layer,
      this.availableBackends(),
    );
    const toast = s.memoryDegradedSwitchedBuiltinToast.replace('{layer}', memoryLayerFullLabel(layer, s));
    await this.applyProvidersConfig(nextConfig, toast);
  }

  private pickerTitle(): string {
    const s = hostAdminStrings(this.strings.language);
    if (this.providerPickerTarget === 'default') return s.memoryProviderDefaultLabel;
    return memoryLayerFullLabel(this.providerPickerTarget, s);
  }

  private pickerOptions(): ProviderPickerOption[] {
    const s = hostAdminStrings(this.strings.language);
    const config = this.providersConfig();
    const backends = this.availableBackends();
    const out: ProviderPickerOption[] = [];

    if (this.providerPickerTarget === 'default') {
      out.push({
        key: 'default-builtin',
        value: BUILTIN_MEMORY_BACKEND_ID,
        label: s.memoryProviderBuiltinOption,
        subtitle: '',
        state: null,
        selected: config.defaultBackend === BUILTIN_MEMORY_BACKEND_ID,
      });
      for (let i = 0; i < backends.length; i++) {
        const b = backends[i];
        const label = b.name;
        const layersText = formatMemoryLayerList(
          b.layers,
          s.memoryProviderLayerGlobal,
          s.memoryProviderLayerProject,
          s.memoryProviderLayerBot,
          this.strings.language,
        );
        out.push({
          key: `default-${b.id}`,
          value: b.id,
          label,
          subtitle: s.memoryProviderSupportsLayers.replace('{layers}', layersText),
          state: b.state,
          selected: config.defaultBackend === b.id,
        });
      }
      return out;
    }

    const layer = this.providerPickerTarget;
    const currentOverride = getMemoryLayerOverride(config.layerOverrides, layer);
    const isFollowing = currentOverride === undefined || currentOverride === null || currentOverride.length === 0;
    const defaultInfo = memoryBackendInfoById(backends, config.defaultBackend);
    const effectiveDefaultForLayer = (config.defaultBackend !== BUILTIN_MEMORY_BACKEND_ID &&
      defaultInfo !== null &&
      defaultInfo.layers.indexOf(layer) < 0)
      ? BUILTIN_MEMORY_BACKEND_ID
      : config.defaultBackend;
    const defaultLabel = this.backendLabel(effectiveDefaultForLayer);

    out.push({
      key: `${layer}-follow`,
      value: FOLLOW_DEFAULT_SENTINEL,
      label: s.memoryProviderFollowDefault.replace('{name}', defaultLabel),
      subtitle: '',
      state: null,
      selected: isFollowing,
    });
    out.push({
      key: `${layer}-builtin`,
      value: BUILTIN_MEMORY_BACKEND_ID,
      label: s.memoryProviderBuiltinOption,
      subtitle: '',
      state: null,
      selected: !isFollowing && currentOverride === BUILTIN_MEMORY_BACKEND_ID,
    });

    const compatible = memoryBackendsForLayer(backends, layer);
    for (let i = 0; i < compatible.length; i++) {
      const b = compatible[i];
      const label = b.name;
      out.push({
        key: `${layer}-${b.id}`,
        value: b.id,
        label,
        subtitle: b.description ?? '',
        state: b.state,
        selected: !isFollowing && currentOverride === b.id,
      });
    }
    return out;
  }

  private perLayerRowSummary(layer: MemoryLayer): string {
    const s = hostAdminStrings(this.strings.language);
    const config = this.providersConfig();
    const ov = getMemoryLayerOverride(config.layerOverrides, layer);
    if (ov === undefined || ov === null || ov.length === 0) {
      const st = this.layerStatus(layer);
      return s.memoryProviderFollowDefault.replace('{name}', this.backendLabel(st.backendId));
    }
    const st = this.layerStatus(layer);
    return this.backendLabelWithState(ov, st.state);
  }

  private defaultProviderSummary(): string {
    const config = this.providersConfig();
    if (config.defaultBackend === BUILTIN_MEMORY_BACKEND_ID) {
      return hostAdminStrings(this.strings.language).memoryProviderBuiltinOption;
    }
    const info = memoryBackendInfoById(this.availableBackends(), config.defaultBackend);
    const state: MemoryLayerBackendState = info !== null ? info.state : 'missing';
    return this.backendLabelWithState(config.defaultBackend, state);
  }

  private defaultProviderState(): MemoryLayerBackendState | null {
    const config = this.providersConfig();
    if (config.defaultBackend === BUILTIN_MEMORY_BACKEND_ID) return null;
    const info = memoryBackendInfoById(this.availableBackends(), config.defaultBackend);
    return info !== null ? info.state : 'missing';
  }

  @Builder
  private ScopePill(tab: MemoryLayer, label: string) {
    Button(label)
      .height(32)
      .padding({ left: 12, right: 12 })
      .fontSize(scaledFont(13, this.store.textSizeIndex))
      .fontWeight(this.activeTab === tab ? 600 : FontWeight.Normal)
      .fontColor(this.activeTab === tab ? this.palette.onFill : this.palette.ink2)
      .backgroundColor(this.activeTab === tab ? this.palette.control : this.palette.subtle)
      .borderRadius(16)
      .onClick((): void => {
        if (this.activeTab === tab) return;
        this.activeTab = tab;
        this.clearSearchTimer();
        void this.loadScopeEntries(false);
      });
  }

  @Builder
  private PerLayerRow(layer: MemoryLayer, isFirst: boolean) {
    Column({ space: 6 }) {
      if (!isFirst) {
        Divider().color(this.palette.lineSubtle).margin({ left: 14 });
      }
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text(memoryLayerShortLabel(layer, hostAdminStrings(this.strings.language)))
            .fontSize(scaledFont(14, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.ink);
          if (isMemoryLayerExternal(this.layerStatus(layer))) {
            Text(this.perLayerRowSummary(layer))
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(memoryStatusInk(this.layerStatus(layer).state, this.palette))
              .padding({ left: 7, right: 7, top: 1.5, bottom: 1.5 })
              .backgroundColor(memoryStatusTint(this.layerStatus(layer).state, this.palette))
              .borderRadius(999)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          } else {
            Text(this.perLayerRowSummary(layer))
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);

        YuyuIcon({ icon: 'chevron-right', iconSize: 13, tint: this.palette.ink3 });
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 10, bottom: isMemoryLayerExternal(this.layerStatus(layer)) && this.layerStatus(layer).overridden ? 4 : 10 })
      .onClick((): void => {
        if (this.savingProviders) return;
        this.providerPickerTarget = layer;
        this.providerPickerOpen = true;
      });

      if (this.layerStatus(layer).overridden && isMemoryLayerExternal(this.layerStatus(layer))) {
        Text(hostAdminStrings(this.strings.language).memoryProviderSyncBoundaryShort
          .replace('{provider}', this.backendLabel(this.layerStatus(layer).backendId)))
          .fontSize(scaledFont(11.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding({ left: 14, right: 14, bottom: 10 })
          .width('100%');
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start);
  }

  @Builder
  private ProviderPickerModal() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        Text(this.pickerTitle())
          .fontSize(scaledFont(17, this.store.textSizeIndex))
          .fontWeight(FontWeight.Bold)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Button(hostAdminStrings(this.strings.language).close)
          .height(30)
          .padding({ left: 12, right: 12 })
          .borderRadius(15)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .backgroundColor(this.palette.subtle)
          .onClick((): void => { this.providerPickerOpen = false; });
      }
      .width('100%');

      Column({ space: 0 }) {
        ForEach(this.pickerOptions(), (opt: ProviderPickerOption, idx: number) => {
          Column() {
            if (idx > 0) {
              Divider().color(this.palette.lineSubtle).margin({ left: 14 });
            }
            Row({ space: 10 }) {
              Column({ space: 2 }) {
                Row({ space: 6 }) {
                  Text(opt.label)
                    .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                    .fontWeight(opt.selected ? FontWeight.Medium : FontWeight.Normal)
                    .fontColor(this.palette.ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                    .layoutWeight(1);
                  if (opt.state !== null) {
                    Text(memoryPickerStateLabel(opt.state, this.strings.language))
                      .fontSize(scaledFont(11, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(memoryStatusInk(opt.state, this.palette))
                      .padding({ left: 6.5, right: 6.5, top: 1.5, bottom: 1.5 })
                      .backgroundColor(memoryStatusTint(opt.state, this.palette))
                      .borderRadius(999)
                      .maxLines(1);
                  }
                }
                .width('100%')
                .alignItems(VerticalAlign.Center);

                if (opt.subtitle.length > 0) {
                  Text(opt.subtitle)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontColor(this.palette.ink3)
                    .maxLines(2)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
              }
              .alignItems(HorizontalAlign.Start)
              .layoutWeight(1);

              if (opt.selected) {
                YuyuIcon({ icon: 'check', iconSize: 16, tint: this.palette.control });
              }
            }
            .width('100%')
            .padding({ left: 14, right: 14, top: 12, bottom: 12 })
            .onClick((): void => { void this.selectProviderOption(opt.value); });
          }
        }, (opt: ProviderPickerOption): string => `${opt.key}:${opt.selected}`);
      }
      .width('100%')
      .borderRadius(14)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .clip(true);
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 16, bottom: 28 + this.bottomInset })
    .backgroundColor(this.palette.desk);
  }

  @Builder
  private ImportModal() {
    MemoryImportSheet({
      store: this.store,
      hostId: this.hostId,
      overview: this.overview,
      palette: this.palette,
      language: this.strings.language,
      textSizeIndex: this.store.textSizeIndex,
      onClose: (): void => { this.showImportSheet = false; },
      onImported: (): void => { void this.reloadAll(); },
    });
  }

  build() {
    if (this.creatingNew || this.editingEntry !== null) {
      MemoryEntryPage({
        store: this.store,
        hostId: this.hostId,
        scope: this.currentScope(),
        initialEntry: this.editingEntry,
        layerStatus: this.activeLayerStatus(),
        globalLayerStatus: this.layerStatus('global'),
        providerName: this.backendLabel(this.activeLayerStatus().backendId),
        isExternalProvider: isMemoryLayerExternal(this.activeLayerStatus()),
        palette: this.palette,
        isDark: this.isDark,
        strings: this.strings,
        onBack: (): void => {
          this.creatingNew = false;
          this.editingEntry = null;
        },
        onSaved: (): void => { void this.reloadAll(); },
      });
    } else {
      Column() {
        PageTitleBar({
          title: hostAdminStrings(this.strings.language).memoryTitle,
          backLabel: hostAdminStrings(this.strings.language).back,
          palette: this.palette,
          isDark: this.isDark,
          textStep: this.store.textSizeIndex,
          onBack: (): void => this.onBack(),
        });

        Scroll() {
          Column({ space: 14 }) {
            // Enable switch + Memory provider lightweight row (when no memory plugins installed)
            Column() {
              Row() {
                Text(hostAdminStrings(this.strings.language).memoryEnabledToggle)
                  .fontSize(scaledFont(15, this.store.textSizeIndex))
                  .fontColor(this.palette.ink)
                  .layoutWeight(1);
                this.MemorySwitch(false);
              }
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .width('100%');

              if (this.overview?.botEnabled !== undefined || this.checking('botEnabled') !== '') {
                Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(this.strings.language === 'zh-CN' ? 'Bot 记忆' : 'Bot memory')
                      .fontSize(scaledFont(15, this.store.textSizeIndex)).fontColor(this.palette.ink);
                    Text(this.strings.language === 'zh-CN' ? '适用于这台电脑上的所有 Bot。' : 'Applies to all Bots on this computer.')
                      .fontSize(scaledFont(12, this.store.textSizeIndex)).fontColor(this.palette.ink3);
                  }.alignItems(HorizontalAlign.Start).layoutWeight(1);
                  this.MemorySwitch(true);
                }.padding({ left: 14, right: 14, top: 10, bottom: 10 }).width('100%');
              }

              if (this.overview?.enabled === true && this.availableBackends().length === 0) {
                Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(hostAdminStrings(this.strings.language).memoryProviderRowTitle)
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink);
                    Text(hostAdminStrings(this.strings.language).memoryProviderUsingBuiltin)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);

                  Button(hostAdminStrings(this.strings.language).memoryProviderBrowsePlugins, { type: ButtonType.Normal })
                    .height(30)
                    .padding({ left: 10, right: 10 })
                    .borderRadius(15)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.palette.control)
                    .backgroundColor(this.palette.controlTint)
                    .onClick((): void => this.onBrowseMemoryPlugins(this.hostId));
                }
                .padding({ left: 14, right: 14, top: 10, bottom: 12 })
                .alignItems(VerticalAlign.Center)
                .width('100%');
              }
            }
            .borderRadius(14)
            .backgroundColor(this.palette.card)
            .border({ width: 0.5, color: this.palette.line })
            .width('100%');

            // Installed memory plugins: Default provider + collapsible Per-layer provider card
            if (this.overview?.enabled === true && this.availableBackends().length > 0) {
              Column({ space: 0 }) {
                // Default provider selector
                Column({ space: 8 }) {
                  Row({ space: 10 }) {
                    Column({ space: 2 }) {
                      Text(hostAdminStrings(this.strings.language).memoryProviderDefaultLabel)
                        .fontSize(scaledFont(14.5, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink);
                      Text(hostAdminStrings(this.strings.language).memoryProviderDefaultHint)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontColor(this.palette.ink3);
                    }
                    .alignItems(HorizontalAlign.Start)
                    .layoutWeight(1);
                  }
                  .width('100%');

                  Row({ space: 8 }) {
                    Text(this.defaultProviderSummary())
                      .fontSize(scaledFont(14, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.defaultProviderState() !== null
                        ? memoryStatusInk(this.defaultProviderState() as MemoryLayerBackendState, this.palette)
                        : this.palette.ink)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .layoutWeight(1);
                    YuyuIcon({ icon: 'chevron-down', iconSize: 14, tint: this.palette.ink3 });
                  }
                  .width('100%')
                  .padding({ left: 12, right: 12, top: 10, bottom: 10 })
                  .borderRadius(10)
                  .backgroundColor(this.palette.subtle)
                  .border({ width: 0.5, color: this.palette.line })
                  .alignItems(VerticalAlign.Center)
                  .onClick((): void => {
                    if (this.savingProviders) return;
                    this.providerPickerTarget = 'default';
                    this.providerPickerOpen = true;
                  });

                  Row({ space: 8 }) {
                    if (this.providersConfig().defaultBackend !== BUILTIN_MEMORY_BACKEND_ID) {
                      Button(hostAdminStrings(this.strings.language).memoryProviderConfigurePlugin, { type: ButtonType.Normal })
                        .height(30)
                        .padding({ left: 10, right: 10 })
                        .borderRadius(15)
                        .fontSize(scaledFont(12, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.control)
                        .backgroundColor(this.palette.controlTint)
                        .onClick((): void => this.openBackendPluginPage(this.providersConfig().defaultBackend));
                    }
                    Button(hostAdminStrings(this.strings.language).memoryProviderMorePlugins, { type: ButtonType.Normal })
                      .height(30)
                      .padding({ left: 10, right: 10 })
                      .borderRadius(15)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.palette.ink2)
                      .backgroundColor(this.palette.subtle)
                      .onClick((): void => this.onBrowseMemoryPlugins(this.hostId));
                  }
                  .width('100%');
                }
                .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                .width('100%');

                Divider().color(this.palette.lineSubtle);

                // Collapsible Per-layer provider header
                Row({ space: 8 }) {
                  Column({ space: 2 }) {
                    Row({ space: 6 }) {
                      Text(hostAdminStrings(this.strings.language).memoryProviderPerLayerLabel)
                        .fontSize(scaledFont(14, this.store.textSizeIndex))
                        .fontWeight(FontWeight.Medium)
                        .fontColor(this.palette.ink);
                      if (countMemoryLayerOverrides(this.providersConfig()) > 0) {
                        Text((countMemoryLayerOverrides(this.providersConfig()) === 1
                          ? hostAdminStrings(this.strings.language).memoryProviderOverrideCountOne
                          : hostAdminStrings(this.strings.language).memoryProviderOverrideCountMany)
                          .replace('{n}', String(countMemoryLayerOverrides(this.providersConfig()))))
                          .fontSize(scaledFont(11, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.ink2)
                          .padding({ left: 7, right: 7, top: 2, bottom: 2 })
                          .borderRadius(999)
                          .backgroundColor(this.palette.subtle);
                      }
                    }
                    .alignItems(VerticalAlign.Center);

                    Text(hostAdminStrings(this.strings.language).memoryProviderPerLayerHint)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.palette.ink3);
                  }
                  .alignItems(HorizontalAlign.Start)
                  .layoutWeight(1);

                  YuyuIcon({
                    icon: this.perLayerExpanded ? 'chevron-up' : 'chevron-down',
                    iconSize: 14,
                    tint: this.palette.ink3,
                  });
                }
                .width('100%')
                .padding({ left: 14, right: 14, top: 10, bottom: 10 })
                .alignItems(VerticalAlign.Center)
                .onClick((): void => {
                  this.perLayerExpanded = !this.perLayerExpanded;
                });

                if (this.perLayerExpanded) {
                  Divider().color(this.palette.lineSubtle);
                  this.PerLayerRow('global', true);
                  this.PerLayerRow('project', false);
                  this.PerLayerRow('bot', false);
                }
              }
              .borderRadius(14)
              .backgroundColor(this.palette.card)
              .border({ width: 0.5, color: this.palette.line })
              .width('100%');
            }

            Row({ space: 8 }) {
              this.ScopePill('global', hostAdminStrings(this.strings.language).memoryScopeGlobal);
              this.ScopePill('project', hostAdminStrings(this.strings.language).memoryScopeProjects);
              this.ScopePill('bot', hostAdminStrings(this.strings.language).memoryScopeBots);
              Blank();
              Button(hostAdminStrings(this.strings.language).memoryImportAction)
                .height(32).padding({ left: 10, right: 10 }).borderRadius(16)
                .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                .fontColor(this.palette.control).backgroundColor(this.palette.controlTint)
                .onClick((): void => { this.showImportSheet = true; });
            }
            .width('100%');

            // Active layer external source pill (clickable to open plugin settings)
            if (isMemoryLayerExternal(this.activeLayerStatus())) {
              Row({ space: 8 }) {
                Text(memoryLayerFullLabel(this.activeTab, hostAdminStrings(this.strings.language)))
                  .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.palette.ink3);
                Blank();
                MemorySourcePill({
                  providerName: this.backendLabel(this.activeLayerStatus().backendId),
                  state: this.activeLayerStatus().state,
                  statusText: this.activeLayerStatus().statusText ?? '',
                  palette: this.palette,
                  language: this.strings.language,
                  textSizeIndex: this.store.textSizeIndex,
                  onTap: (): void => this.openBackendPluginPage(this.activeLayerStatus().backendId),
                });
              }
              .width('100%')
              .alignItems(VerticalAlign.Center);
            }

            // Sub-picker for Projects or Bots
            if (this.activeTab === 'project' && (this.overview?.projects.length ?? 0) > 0) {
              Scroll() {
                Row({ space: 6 }) {
                  ForEach(this.overview?.projects ?? [], (proj: MemoryProject) => {
                    Button(proj.countUnknown === true ? proj.name : `${proj.name} (${proj.count})`)
                      .height(28).padding({ left: 10, right: 10 }).borderRadius(14)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.selectedProjectPath === proj.path ? this.palette.onFill : this.palette.ink2)
                      .backgroundColor(this.selectedProjectPath === proj.path ? this.palette.inkFill : this.palette.subtle)
                      .onClick((): void => {
                        this.selectedProjectPath = proj.path;
                        void this.loadScopeEntries(false);
                      });
                  }, (proj: MemoryProject): string => `${proj.path}:${proj.count}:${proj.countUnknown === true}`);
                }
              }
              .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%');
            } else if (this.activeTab === 'bot' && this.hostBots().length > 0) {
              Scroll() {
                Row({ space: 6 }) {
                  ForEach(this.hostBots(), (bot: BotView) => {
                    Button(bot.name)
                      .height(28).padding({ left: 10, right: 10 }).borderRadius(14)
                      .fontSize(scaledFont(12, this.store.textSizeIndex))
                      .fontColor(this.selectedBotId === bot.id ? this.palette.onFill : this.palette.ink2)
                      .backgroundColor(this.selectedBotId === bot.id ? this.palette.inkFill : this.palette.subtle)
                      .onClick((): void => {
                        this.selectedBotId = bot.id;
                        void this.loadScopeEntries(false);
                      });
                  }, (bot: BotView): string => `${bot.id}:${botFaceKey(bot)}`);
                }
              }
              .scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%');
            }

            // Degraded active layer: render centered guide card (never silently revert to built-in)
            if (!this.loading && isMemoryLayerDegraded(this.activeLayerStatus())) {
              MemoryDegradedGuideCard({
                providerName: this.backendLabel(this.activeLayerStatus().backendId),
                status: this.activeLayerStatus(),
                busy: this.savingProviders,
                palette: this.palette,
                language: this.strings.language,
                textSizeIndex: this.store.textSizeIndex,
                onOpenPluginSettings: (): void => this.openBackendPluginPage(this.activeLayerStatus().backendId),
                onSwitchToBuiltin: (): void => { void this.resetLayerToBuiltin(this.activeTab); },
              });
            } else {
              // Search + Semantic badge + New button row
              Row({ space: 8 }) {
                Row({ space: 6 }) {
                  YuyuIcon({ icon: 'search', iconSize: 14, tint: this.palette.ink3 });
                  TextInput({
                    text: this.searchQuery,
                    placeholder: this.showsSemanticSearch()
                      ? hostAdminStrings(this.strings.language).memorySemanticSearchPlaceholder
                      : hostAdminStrings(this.strings.language).memorySearchPlaceholder,
                  })
                    .constraintSize({ minHeight: 38 })
                    .backgroundColor(Color.Transparent)
                    .padding({ top: 6, bottom: 6 })
                    .fontSize(scaledFont(14, this.store.textSizeIndex))
                    .fontColor(this.palette.ink)
                    .placeholderColor(this.palette.faint)
                    .layoutWeight(1)
                    .onChange((val: string): void => this.handleSearchInput(val));
                  if (this.showsSemanticSearch()) {
                    MemorySemanticBadge({
                      palette: this.palette,
                      language: this.strings.language,
                      textSizeIndex: this.store.textSizeIndex,
                    });
                  }
                }
                .height(38)
                .padding({ left: 10, right: 8 })
                .borderRadius(12)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .alignItems(VerticalAlign.Center)
                .layoutWeight(1);

                if (this.canCreateInActiveScope()) {
                  Button(`+ ${hostAdminStrings(this.strings.language).add}`)
                    .height(38).padding({ left: 12, right: 12 }).borderRadius(12)
                    .fontSize(scaledFont(13.5, this.store.textSizeIndex)).fontWeight(600)
                    .fontColor(this.palette.onFill).backgroundColor(this.palette.control)
                    .onClick((): void => { this.creatingNew = true; });
                }
              }
              .width('100%');

              if (this.loading || (this.loadingEntries && this.entries.length === 0)) {
                Row() {
                  TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 20 });
                }
                .padding({ top: 32 }).justifyContent(FlexAlign.Center).width('100%');
              } else if (this.errorText.length > 0) {
                Text(this.errorText).fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.palette.dangerStrong).width('100%');
              } else if (this.displayedEntries().length === 0) {
                Text(hostAdminStrings(this.strings.language).memoryEmpty)
                  .fontSize(scaledFont(14, this.store.textSizeIndex))
                  .fontColor(this.palette.ink3)
                  .padding({ top: 24, bottom: 24 })
                  .width('100%');
              } else {
                Column() {
                  ForEach(this.displayedEntries(), (entry: MemoryEntry, idx: number) => {
                    Column() {
                      if (idx > 0) Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                      Row({ space: 10 }) {
                        Column({ space: 3 }) {
                          Row({ space: 6 }) {
                            Text(entry.title)
                              .fontSize(scaledFont(15, this.store.textSizeIndex))
                              .fontWeight(FontWeight.Medium)
                              .fontColor(this.palette.ink)
                              .maxLines(1)
                              .textOverflow({ overflow: TextOverflow.Ellipsis })
                              .layoutWeight(1);
                            if (entry.readOnly === true || !canUpdateMemoryEntry(this.activeLayerStatus(), entry)) {
                              MemoryReadOnlyPill({
                                palette: this.palette,
                                language: this.strings.language,
                                textSizeIndex: this.store.textSizeIndex,
                              });
                            }
                          }
                          .width('100%')
                          .alignItems(VerticalAlign.Center);

                          if (entry.description.length > 0) {
                            Text(entry.description)
                              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
                              .fontColor(this.palette.ink3)
                              .maxLines(2)
                              .textOverflow({ overflow: TextOverflow.Ellipsis });
                          }
                        }
                        .alignItems(HorizontalAlign.Start)
                        .layoutWeight(1);
                        YuyuIcon({ icon: 'chevron-right', iconSize: 14, tint: this.palette.ink3 });
                      }
                      .padding({ left: 14, right: 14, top: 12, bottom: 12 })
                      .width('100%')
                      .onClick((): void => { this.editingEntry = entry; });
                    }
                  }, (entry: MemoryEntry): string => `${entry.id}:${entry.updatedAt}:${entry.readOnly === true}`);

                  if (this.hasMoreEntries) {
                    Divider().color(this.palette.lineSubtle).margin({ left: 14 });
                    Row() {
                      if (this.loadingMore) {
                        TurnDots({ phase: 'read', color: this.palette.ink3, dotGridSize: 16 });
                      } else {
                        Text(hostAdminStrings(this.strings.language).memoryLoadMore)
                          .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.palette.control);
                      }
                    }
                    .width('100%')
                    .justifyContent(FlexAlign.Center)
                    .padding({ top: 12, bottom: 12 })
                    .onClick((): void => {
                      if (!this.loadingMore) void this.loadScopeEntries(true);
                    });
                  }
                }
                .borderRadius(14)
                .backgroundColor(this.palette.card)
                .border({ width: 0.5, color: this.palette.line })
                .width('100%');
              }
            }

            // E2EE Cloud Sync boundary footnote for external layer, or built-in Cloud Sync footer
            Text(isMemoryLayerExternal(this.activeLayerStatus())
              ? hostAdminStrings(this.strings.language).memoryProviderSyncBoundaryNote
                  .replace('{provider}', this.backendLabel(this.activeLayerStatus().backendId))
              : providersThemesStrings(this.strings.language).memoryCloudSyncFooter)
              .fontSize(scaledFont(12, this.store.textSizeIndex))
              .fontColor(this.palette.ink3)
              .padding({ left: 4, right: 4 })
              .width('100%');
          }
          .padding({ left: 16, right: 16, top: 12, bottom: 32 + this.bottomInset })
          .width('100%');
        }
        .align(Alignment.Top)
        .layoutWeight(1)
        .scrollBar(BarState.Off);

        Column().width(0).height(0).bindSheet($$this.providerPickerOpen, this.ProviderPickerModal, {
          height: SheetSize.FIT_CONTENT,
          dragBar: true,
          showClose: false,
          backgroundColor: this.palette.desk,
        });
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.palette.desk)
      .bindSheet($$this.showImportSheet, this.ImportModal, {
        height: SheetSize.LARGE,
        dragBar: true,
        showClose: false,
        backgroundColor: this.palette.desk,
      });
    }
  }
}
