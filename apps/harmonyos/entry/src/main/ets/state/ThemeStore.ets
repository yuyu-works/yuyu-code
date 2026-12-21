// Live Theme Package Store for Kettu on HarmonyOS NEXT.
// - Stores this device's own chosen theme ID independently in disk-backed ThemeCacheStore
// - Caches the chosen theme manifest and applicable package assets (backgrounds, .ttf/.otf fonts,
//   notification audio) locally so it applies cleanly offline and on cold launch
// - Applies color tokens, clamped radii, fonts, backgrounds, sounds, and single-mode pinning
// - Syncs with v0.1.67 host theme RPCs (`themes.get`, `themes.installMarketplace`, `themes.add`,
//   `themes.replace`, `themes.remove`, `themes.asset`, `themes.changed`)
// - Recovers cleanly to the built-in Kettu palette with a visible notice if a chosen theme breaks.

import { UIContext } from '@kit.ArkUI';
import { i18n } from '@kit.LocalizationKit';
import type {
  FailedPluginTheme,
  FailedThemeEntry,
  HostSummary,
  HostThemes,
  InstalledTheme,
  ResolvedTheme,
  ResolvedThemeBackground,
  ThemeBackgroundRegion,
  ThemeColorModePreference,
  ThemeInstallResponse,
  ThemeManifest,
  ThemeMarketplaceSource,
  ThemeMode,
  ThemeOptionValue,
  ThemeOptionValues,
  ThemeSelectionRecord,
} from '@yuyu/kit';
import {
  applicableThemeAssetPaths,
  applyThemeOptions,
  decodeBase64,
  formatThemeLoadFailure,
  KETTU_THEME_BUILTIN_ID,
  KETTU_THEME_MAX_BYTES,
  manifestOfInstalledTheme,
  parseThemeOptionsMap,
  resolvedColorModeIsDark,
  resolveTheme,
  resolveThemeOptionValues,
  resolveThemeRawColors,
  serializeThemeOptionsMap,
  THEME_PACKAGE_MAX_BYTES,
  themePinnedMode,
} from '@yuyu/kit';
import type { AppStore } from './AppStore';
import {
  APPEARANCE_KEY_CACHED_THEMES,
  APPEARANCE_KEY_READING_FONT,
  APPEARANCE_KEY_SELECTED_THEME_ID,
  APPEARANCE_KEY_THEME_OPTIONS,
  APPEARANCE_KEY_THEME_OVERRIDES,
  APPEARANCE_KEY_THEME_SOURCE_HOST,
  loadAppearancePrefs,
  loadStoredStringPref,
  writeAppearancePref,
} from './AppearancePrefs';
import {
  appStoreFallbackError,
  builtinThemeDisplayName,
  effectiveAppLanguageTag,
} from './LanguagePreferenceSync';
import { themeCacheStore } from './ThemeCacheStore';
import {
  addCustomThemeJson,
  addCustomThemeZip,
  fetchHostThemes,
  fetchThemeAsset,
  installMarketplaceTheme,
  parseHostThemes,
  parseInstalledTheme,
  parseThemesChangedEvent,
  removeInstalledTheme,
  replaceConflictTheme,
  ThemesRpcCaller,
} from './ThemesProtocol';
import {
  applyPaletteThemeOverrides,
  clearPaletteThemeOverrides,
  PaletteThemeOverrides,
} from '../theme/Palette';
import { themeFontRegistrar } from '../theme/ThemeFontRegistrar';
import { themeSoundPlayer } from '../theme/ThemeSoundPlayer';
import { normalizeReadingFontChoice, setActiveReadingFont } from '../theme/Typography';

export const THEME_REVISION_KEY: string = 'kettu.themeRevision';
export const THEME_ASSETS_REVISION_KEY: string = 'kettu.themeAssetsRevision';
export const THEME_SELECTED_ID_KEY: string = 'kettu.selectedThemeId';
export const THEME_SELECTED_NAME_KEY: string = 'kettu.selectedThemeName';
export const THEME_SOURCE_HOST_KEY: string = 'kettu.themeSourceHost';
export const THEME_PINNED_MODE_KEY: string = 'kettu.themePinnedMode';
export const THEME_BROKEN_NAME_KEY: string = 'kettu.themeBrokenName';

export interface BrokenThemeNotice {
  id: string;
  name: string;
  reason: string;
  marketplace?: ThemeMarketplaceSource;
}

export class ThemeStore {
  installed: InstalledTheme[] = [];
  failed: FailedThemeEntry[] = [];
  failedPlugins: FailedPluginTheme[] = [];
  activeSnapshot: InstalledTheme | null = null;
  brokenActiveTheme: BrokenThemeNotice | null = null;
  selectedId: string = KETTU_THEME_BUILTIN_ID;
  selectedName: string = 'Yuyu Code';
  pinnedMode: ThemeMode | null = null;
  sourceHostId: string = '';
  sourceHostName: string = '';
  loading: boolean = false;
  error: string = '';
  cachedAssets: Record<string, string> = {};
  optionValuesByTheme: Record<string, ThemeOptionValues> = {};

  private initialized: boolean = false;
  private language: string = 'en';
  private revision: number = 0;
  private assetsRevision: number = 0;
  private assetSyncSeq: number = 0;

  /**
   * Restores cached themes, per-device selection, active theme snapshot, cached local assets,
   * and reading font preference at app startup before any host connects.
   */
  initialize(filesDir?: string): void {
    if (filesDir !== undefined && filesDir.length > 0 && !themeCacheStore.isInitialized()) {
      themeCacheStore.initialize(filesDir);
      // If initialize() ran earlier before filesDir was provided, reload from disk cache now.
      this.initialized = false;
    }
    if (this.initialized) return;
    this.initialized = true;
    this.language = this.resolveCurrentLanguage();

    const savedFont = loadStoredStringPref(APPEARANCE_KEY_READING_FONT, 'system');
    setActiveReadingFont(normalizeReadingFontChoice(savedFont));

    const disk = themeCacheStore.loadState();
    let selection: ThemeSelectionRecord = disk.selection;

    if (disk.hostThemesRaw !== null && disk.hostThemesRaw.length > 0) {
      try {
        const parsed = parseHostThemes(JSON.parse(disk.hostThemesRaw) as Object);
        this.installed = this.filterNonBuiltin(parsed.installed);
        this.failed = parsed.failed;
        this.failedPlugins = parsed.failedPlugins;
      } catch {
        this.installed = [];
      }
    }

    // One-time migration from legacy AppearancePrefs JSON cache if disk cache is empty.
    if (this.installed.length === 0) {
      const legacyCached = loadStoredStringPref(APPEARANCE_KEY_CACHED_THEMES, '');
      if (legacyCached.length > 0) {
        try {
          const parsedArr = JSON.parse(legacyCached) as Object[];
          if (Array.isArray(parsedArr)) {
            const restored: InstalledTheme[] = [];
            for (let i = 0; i < parsedArr.length; i++) {
              const t = parseInstalledTheme(parsedArr[i]);
              if (t !== undefined && !t.builtin && t.id !== KETTU_THEME_BUILTIN_ID) {
                restored.push(t);
              }
            }
            this.installed = restored;
            if (restored.length > 0 && themeCacheStore.isInitialized()) {
              themeCacheStore.saveHostThemes(this.currentHostThemesRecord());
            }
          }
        } catch {
          this.installed = [];
        }
      }
    }

    if (selection.selectedId === KETTU_THEME_BUILTIN_ID) {
      const legacyId = loadStoredStringPref(APPEARANCE_KEY_SELECTED_THEME_ID, KETTU_THEME_BUILTIN_ID);
      if (legacyId.length > 0 && legacyId !== KETTU_THEME_BUILTIN_ID) {
        selection = {
          selectedId: legacyId,
          sourceHostName: loadStoredStringPref(APPEARANCE_KEY_THEME_SOURCE_HOST, '') || undefined,
          updatedAt: Date.now(),
        };
        if (themeCacheStore.isInitialized()) {
          themeCacheStore.saveSelection(selection);
        }
      }
    }

    this.selectedId = selection.selectedId;
    this.sourceHostId = selection.sourceHostId ?? '';
    this.sourceHostName = selection.sourceHostName ?? loadStoredStringPref(APPEARANCE_KEY_THEME_SOURCE_HOST, '');
    this.activeSnapshot = disk.activeSnapshot;
    this.optionValuesByTheme = Object.keys(disk.optionValuesByTheme).length > 0
      ? disk.optionValuesByTheme
      : parseThemeOptionsMap(loadStoredStringPref(APPEARANCE_KEY_THEME_OPTIONS, ''));
    this.brokenActiveTheme = null;

    if (disk.cacheError !== null && this.selectedId !== KETTU_THEME_BUILTIN_ID) {
      this.brokenActiveTheme = {
        id: this.selectedId,
        name: this.selectedId,
        reason: disk.cacheError,
      };
    }

    this.applyCurrentSelection();
  }

  attachUIContext(ctx: UIContext): void {
    themeFontRegistrar.attachUIContext(ctx);
  }

  activeInstalledTheme(): InstalledTheme | null {
    if (this.selectedId === KETTU_THEME_BUILTIN_ID || this.brokenActiveTheme !== null) {
      return null;
    }
    const found = this.findInstalled(this.selectedId);
    if (found !== undefined) return found;
    if (this.activeSnapshot !== null && this.activeSnapshot.id === this.selectedId) {
      return this.activeSnapshot;
    }
    return null;
  }

  effectiveIsDark(userPreference: ThemeColorModePreference, systemIsDark: boolean): boolean {
    return resolvedColorModeIsDark(userPreference, systemIsDark, this.pinnedMode);
  }

  optionValuesFor(themeId: string): ThemeOptionValues {
    const stored = this.optionValuesByTheme[themeId];
    if (stored === undefined) return {};
    const copy: ThemeOptionValues = {};
    const keys = Object.keys(stored);
    for (let i = 0; i < keys.length; i++) copy[keys[i]] = stored[keys[i]];
    return copy;
  }

  resolvedOptionValuesFor(theme: InstalledTheme | null | undefined): ThemeOptionValues {
    if (theme === null || theme === undefined) return {};
    const manifest = manifestOfInstalledTheme(theme);
    return resolveThemeOptionValues(manifest, this.optionValuesByTheme[theme.id]);
  }

  effectiveManifestFor(theme: InstalledTheme | null | undefined): ThemeManifest | null {
    const base = manifestOfInstalledTheme(theme);
    if (base === null || theme === null || theme === undefined) return null;
    return applyThemeOptions(base, this.optionValuesByTheme[theme.id]);
  }

  setThemeOption(themeId: string, optionId: string, value: ThemeOptionValue): void {
    this.initialize();
    if (themeId.length === 0 || themeId === KETTU_THEME_BUILTIN_ID) return;
    const nextMap: Record<string, ThemeOptionValues> = {};
    const ids = Object.keys(this.optionValuesByTheme);
    for (let i = 0; i < ids.length; i++) {
      nextMap[ids[i]] = this.optionValuesByTheme[ids[i]];
    }
    const existing = this.optionValuesFor(themeId);
    existing[optionId] = value;
    nextMap[themeId] = existing;
    this.optionValuesByTheme = nextMap;
    this.persistOptionValues();
    if (this.selectedId === themeId) {
      this.applyCurrentSelection();
    } else {
      this.publishState();
    }
  }

  resetThemeOptions(themeId: string): void {
    this.initialize();
    if (themeId.length === 0 || this.optionValuesByTheme[themeId] === undefined) return;
    const nextMap: Record<string, ThemeOptionValues> = {};
    const ids = Object.keys(this.optionValuesByTheme);
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] !== themeId) nextMap[ids[i]] = this.optionValuesByTheme[ids[i]];
    }
    this.optionValuesByTheme = nextMap;
    this.persistOptionValues();
    if (this.selectedId === themeId) {
      this.applyCurrentSelection();
    } else {
      this.publishState();
    }
  }

  resolvedBackground(
    region: ThemeBackgroundRegion,
    dark: boolean,
    reduceTransparency: boolean,
    reduceMotion: boolean,
  ): ResolvedThemeBackground | undefined {
    const active = this.activeInstalledTheme();
    if (active === null) return undefined;
    const mode: ThemeMode = this.pinnedMode ?? (dark ? 'dark' : 'light');
    const resolved = resolveTheme(active, mode, reduceTransparency, reduceMotion, this.optionValuesByTheme[active.id]);
    if (region === 'window') return resolved.backgrounds.window;
    if (region === 'sidebar') return resolved.backgrounds.sidebar;
    if (region === 'thread') return resolved.backgrounds.thread;
    return resolved.backgrounds.composer;
  }

  cachedAssetLocalPath(assetPath: string): string | null {
    const local = this.cachedAssets[assetPath];
    return local !== undefined && local.length > 0 ? local : null;
  }

  pickConnectedHost(store: AppStore, preferredHostId?: string): HostSummary | undefined {
    if (preferredHostId !== undefined && preferredHostId.length > 0 && store.isHostConnected(preferredHostId)) {
      for (let i = 0; i < store.hosts.length; i++) {
        if (store.hosts[i].id === preferredHostId) return store.hosts[i];
      }
    }
    if (store.selectedHostId !== null && store.selectedHostId.length > 0 && store.isHostConnected(store.selectedHostId)) {
      for (let i = 0; i < store.hosts.length; i++) {
        if (store.hosts[i].id === store.selectedHostId) return store.hosts[i];
      }
    }
    for (let i = 0; i < store.hosts.length; i++) {
      if (store.isHostConnected(store.hosts[i].id)) return store.hosts[i];
    }
    return undefined;
  }

  private makeRpc(store: AppStore, hostId: string): ThemesRpcCaller {
    return (method: string, params: Object | null): Promise<Object | null> =>
      store.requestHost(hostId, method, params);
  }

  async refresh(store: AppStore, preferredHostId?: string): Promise<void> {
    this.initialize();
    const host = this.pickConnectedHost(store, preferredHostId);
    if (host === undefined) {
      this.error = '';
      this.publishState();
      return;
    }
    this.loading = true;
    this.error = '';
    try {
      const result = await fetchHostThemes(this.makeRpc(store, host.id));
      this.applyHostThemes(host.id, host.name, result, store);
    } catch (err) {
      this.error = (err as Error).message;
    } finally {
      this.loading = false;
      this.publishState();
    }
  }

  /** Returns the currently active non-builtin InstalledTheme snapshot, or null when using Kettu default. */
  activeTheme(): InstalledTheme | null {
    if (this.selectedId === KETTU_THEME_BUILTIN_ID) return null;
    if (this.activeSnapshot !== null && this.activeSnapshot.id === this.selectedId) {
      return this.activeSnapshot;
    }
    return this.findInstalled(this.selectedId) ?? null;
  }

  /** Handles live `themes.changed` host wire events. */
  handleHostWireEvent(store: AppStore, hostId: string, eventType: string, raw: Object | null | undefined): boolean {
    const parsed = parseThemesChangedEvent(eventType, raw);
    if (parsed === null) return false;
    const host = store.hostById(hostId);
    const hostName = host !== undefined ? host.name : this.sourceHostName;
    this.applyHostThemes(hostId, hostName, parsed, store);
    return true;
  }

  applyHostThemes(hostId: string, hostName: string, result: HostThemes, store?: AppStore): void {
    this.initialize();
    this.installed = this.filterNonBuiltin(result.installed);
    this.failed = result.failed;
    this.failedPlugins = result.failedPlugins;
    this.sourceHostId = hostId;
    this.sourceHostName = hostName;

    themeCacheStore.saveHostThemes(this.currentHostThemesRecord());
    writeAppearancePref(APPEARANCE_KEY_THEME_SOURCE_HOST, hostName);
    this.persistLegacyInstalledList();

    if (this.selectedId !== KETTU_THEME_BUILTIN_ID) {
      const failedEntry = this.findFailed(this.selectedId);
      if (failedEntry !== undefined) {
        this.brokenActiveTheme = {
          id: failedEntry.id,
          name: this.activeSnapshot?.id === failedEntry.id ? this.activeSnapshot.name : failedEntry.id,
          reason: formatThemeLoadFailure(failedEntry.failure),
          marketplace: failedEntry.marketplace ?? this.activeSnapshot?.marketplace,
        };
      } else {
        const match = this.findInstalled(this.selectedId);
        if (match !== undefined) {
          this.brokenActiveTheme = null;
          this.activeSnapshot = match;
          themeCacheStore.saveThemeSnapshot(match);
          if (store !== undefined) {
            void this.syncAssetsForTheme(store, hostId, match);
          }
        }
      }
    }

    this.applyCurrentSelection();
  }

  selectTheme(themeId: string, store?: AppStore, hostId?: string): void {
    this.initialize();
    if (themeId.length === 0 || themeId === KETTU_THEME_BUILTIN_ID) {
      this.resetToDefault();
      return;
    }
    const found = this.findInstalled(themeId) ??
      (this.activeSnapshot !== null && this.activeSnapshot.id === themeId ? this.activeSnapshot : undefined);
    if (found === undefined) {
      const failedEntry = this.findFailed(themeId);
      if (failedEntry !== undefined) {
        this.selectedId = themeId;
        this.brokenActiveTheme = {
          id: themeId,
          name: themeId,
          reason: formatThemeLoadFailure(failedEntry.failure),
          marketplace: failedEntry.marketplace,
        };
        this.persistSelection();
        this.applyCurrentSelection();
        return;
      }
      this.resetToDefault();
      return;
    }
    this.selectedId = found.id;
    this.activeSnapshot = found;
    this.brokenActiveTheme = null;
    themeCacheStore.saveThemeSnapshot(found);
    this.persistSelection();
    this.applyCurrentSelection();

    if (store !== undefined) {
      const targetHost = this.pickConnectedHost(store, hostId ?? this.sourceHostId);
      if (targetHost !== undefined) {
        void this.syncAssetsForTheme(store, targetHost.id, found);
      }
    }
  }

  /** Updates localized built-in theme display name when the active app language changes. */
  refreshLanguage(language: string): void {
    const next = effectiveAppLanguageTag(language, language);
    this.language = next;
    if (this.activeInstalledTheme() === null) {
      const displayName = builtinThemeDisplayName(next);
      if (this.selectedName !== displayName) {
        this.selectedName = displayName;
        this.publishState();
      }
    }
  }

  private resolveCurrentLanguage(): string {
    let sysLang = 'en';
    try {
      sysLang = i18n.System.getSystemLanguage();
    } catch {
      sysLang = 'en';
    }
    return effectiveAppLanguageTag(loadAppearancePrefs().language, sysLang);
  }

  resetToDefault(): void {
    this.initialize();
    this.selectedId = KETTU_THEME_BUILTIN_ID;
    this.selectedName = builtinThemeDisplayName(this.language);
    this.activeSnapshot = null;
    this.brokenActiveTheme = null;
    this.pinnedMode = null;
    this.cachedAssets = {};
    this.persistSelection();
    writeAppearancePref(APPEARANCE_KEY_THEME_OVERRIDES, '');
    clearPaletteThemeOverrides();
    themeFontRegistrar.clear();
    themeSoundPlayer.clear();
    this.publishState();
  }

  async installFromMarketplace(
    store: AppStore,
    hostId: string,
    listingId: string,
    update: boolean = false,
    use: boolean = true,
  ): Promise<ThemeInstallResponse> {
    this.initialize();
    const host = this.pickConnectedHost(store, hostId.length > 0 ? hostId : this.sourceHostId);
    if (host === undefined) {
      return { ok: false, status: 'failed', error: appStoreFallbackError('no_connected_computer', this.language) };
    }
    const res = await installMarketplaceTheme(this.makeRpc(store, host.id), listingId, update, use);
    if (res.ok && res.status === 'installed') {
      await this.refresh(store, host.id);
      const targetId = res.id ?? this.findInstalledByListingId(listingId)?.id;
      if (targetId !== undefined && (use || res.show === true || this.selectedId === targetId)) {
        this.selectTheme(targetId, store, host.id);
      }
    }
    return res;
  }

  async importCustomJson(
    store: AppStore,
    fileName: string,
    jsonText: string,
    autoApply: boolean = true,
    hostId?: string,
  ): Promise<ThemeInstallResponse> {
    this.initialize();
    const trimmed = jsonText.trim();
    if (trimmed.length === 0) {
      return { ok: false, status: 'failed', error: appStoreFallbackError('theme_json_empty', this.language) };
    }
    if (trimmed.length > KETTU_THEME_MAX_BYTES) {
      return { ok: false, status: 'failed', error: appStoreFallbackError('theme_json_too_large', this.language) };
    }
    const host = this.pickConnectedHost(store, hostId ?? this.sourceHostId);
    if (host === undefined) {
      return { ok: false, status: 'failed', error: appStoreFallbackError('no_connected_computer', this.language) };
    }
    const cleanFile = fileName.trim().length > 0 ? fileName.trim() : 'theme.json';
    const res = await addCustomThemeJson(this.makeRpc(store, host.id), cleanFile, trimmed);
    if (res.ok && !res.conflict) {
      await this.refresh(store, host.id);
      const targetId = res.id ?? res.theme?.id;
      if ((autoApply || res.show === true) && targetId !== undefined) {
        this.selectTheme(targetId, store, host.id);
      }
    }
    return res;
  }

  async importCustomZip(
    store: AppStore,
    fileName: string,
    zipBase64: string,
    autoApply: boolean = true,
    hostId?: string,
  ): Promise<ThemeInstallResponse> {
    this.initialize();
    if (zipBase64.length === 0) {
      return { ok: false, status: 'failed', error: appStoreFallbackError('theme_zip_empty', this.language) };
    }
    const estimated = Math.floor((zipBase64.length * 3) / 4);
    if (estimated > THEME_PACKAGE_MAX_BYTES + 4) {
      return { ok: false, status: 'failed', error: appStoreFallbackError('theme_zip_too_large', this.language) };
    }
    const host = this.pickConnectedHost(store, hostId ?? this.sourceHostId);
    if (host === undefined) {
      return { ok: false, status: 'failed', error: appStoreFallbackError('no_connected_computer', this.language) };
    }
    const cleanFile = fileName.trim().length > 0 ? fileName.trim() : 'theme.zip';
    const res = await addCustomThemeZip(this.makeRpc(store, host.id), cleanFile, zipBase64);
    if (res.ok && !res.conflict) {
      await this.refresh(store, host.id);
      const targetId = res.id ?? res.theme?.id;
      if ((autoApply || res.show === true) && targetId !== undefined) {
        this.selectTheme(targetId, store, host.id);
      }
    }
    return res;
  }

  async confirmReplaceConflict(
    store: AppStore,
    token: string,
    autoApply: boolean = true,
    hostId?: string,
  ): Promise<ThemeInstallResponse> {
    this.initialize();
    const host = this.pickConnectedHost(store, hostId ?? this.sourceHostId);
    if (host === undefined) {
      return { ok: false, status: 'failed', error: appStoreFallbackError('no_connected_computer', this.language) };
    }
    const res = await replaceConflictTheme(this.makeRpc(store, host.id), token);
    if (res.ok) {
      await this.refresh(store, host.id);
      const targetId = res.id ?? res.theme?.id;
      if ((autoApply || res.show === true) && targetId !== undefined) {
        this.selectTheme(targetId, store, host.id);
      }
    }
    return res;
  }

  async removeTheme(store: AppStore, themeId: string, hostId?: string): Promise<boolean> {
    this.initialize();
    if (themeId === KETTU_THEME_BUILTIN_ID) return false;
    const host = this.pickConnectedHost(store, hostId ?? this.sourceHostId);
    if (host !== undefined) {
      await removeInstalledTheme(this.makeRpc(store, host.id), themeId);
    }
    const nextInstalled: InstalledTheme[] = [];
    for (let i = 0; i < this.installed.length; i++) {
      if (this.installed[i].id !== themeId) nextInstalled.push(this.installed[i]);
    }
    this.installed = nextInstalled;

    const nextFailed: FailedThemeEntry[] = [];
    for (let i = 0; i < this.failed.length; i++) {
      if (this.failed[i].id !== themeId) nextFailed.push(this.failed[i]);
    }
    this.failed = nextFailed;

    if (this.optionValuesByTheme[themeId] !== undefined) {
      const nextOpts: Record<string, ThemeOptionValues> = {};
      const oKeys = Object.keys(this.optionValuesByTheme);
      for (let i = 0; i < oKeys.length; i++) {
        if (oKeys[i] !== themeId) nextOpts[oKeys[i]] = this.optionValuesByTheme[oKeys[i]];
      }
      this.optionValuesByTheme = nextOpts;
      this.persistOptionValues();
    }

    themeCacheStore.removeThemePackage(themeId);
    themeCacheStore.saveHostThemes(this.currentHostThemesRecord());
    this.persistLegacyInstalledList();

    if (this.selectedId === themeId) {
      this.resetToDefault();
    } else {
      this.publishState();
    }
    return true;
  }

  findInstalled(themeId: string): InstalledTheme | undefined {
    for (let i = 0; i < this.installed.length; i++) {
      const it = this.installed[i];
      if (it.id === themeId || it.catalogId === themeId || it.marketplace?.listingId === themeId) {
        return it;
      }
    }
    return undefined;
  }

  findInstalledByListingId(listingId: string): InstalledTheme | undefined {
    for (let i = 0; i < this.installed.length; i++) {
      if (this.installed[i].marketplace?.listingId === listingId) {
        return this.installed[i];
      }
    }
    return undefined;
  }

  findFailed(themeId: string): FailedThemeEntry | undefined {
    for (let i = 0; i < this.failed.length; i++) {
      if (this.failed[i].id === themeId) return this.failed[i];
    }
    return undefined;
  }

  private filterNonBuiltin(items: ReadonlyArray<InstalledTheme>): InstalledTheme[] {
    const out: InstalledTheme[] = [];
    for (let i = 0; i < items.length; i++) {
      if (!items[i].builtin && items[i].id !== KETTU_THEME_BUILTIN_ID) {
        out.push(items[i]);
      }
    }
    return out;
  }

  private currentHostThemesRecord(): HostThemes {
    return {
      installed: this.installed.slice(),
      themes: this.installed.slice(),
      failed: this.failed.slice(),
      failedPlugins: this.failedPlugins.slice(),
    };
  }

  private applyCurrentSelection(): void {
    const active = this.activeInstalledTheme();
    if (active === null) {
      this.selectedName = builtinThemeDisplayName(this.language);
      this.pinnedMode = null;
      this.cachedAssets = {};
      clearPaletteThemeOverrides();
      themeFontRegistrar.clear();
      themeSoundPlayer.clear();
      this.publishState();
      return;
    }

    const baseManifest = manifestOfInstalledTheme(active);
    const optionValues = this.optionValuesByTheme[active.id];
    const manifest = applyThemeOptions(baseManifest, optionValues);
    this.selectedName = manifest?.name ?? active.name ?? active.id;
    this.pinnedMode = themePinnedMode(manifest);

    const lightResolved: ResolvedTheme = resolveTheme(active, 'light', false, false, optionValues);
    const darkResolved: ResolvedTheme = resolveTheme(active, 'dark', false, false, optionValues);
    const lightRaw = manifest !== null ? resolveThemeRawColors(manifest, 'light') : active.theme.light;
    const darkRaw = manifest !== null ? resolveThemeRawColors(manifest, 'dark') : active.theme.dark;

    const overrides: PaletteThemeOverrides = {
      themeId: active.id,
      themeName: this.selectedName,
      light: lightRaw,
      dark: darkRaw,
      lightRadii: lightResolved.radii,
      darkRadii: darkResolved.radii,
    };
    applyPaletteThemeOverrides(overrides);

    const paths = applicableThemeAssetPaths(baseManifest);
    const localAssets = themeCacheStore.cachedAssetsMap(active.id, paths);
    this.cachedAssets = localAssets;
    themeFontRegistrar.apply(active.id, lightResolved.fonts, localAssets);
    themeSoundPlayer.apply(lightResolved.sounds, localAssets);
    this.publishState();
  }

  private async syncAssetsForTheme(store: AppStore, hostId: string, theme: InstalledTheme): Promise<void> {
    const manifest = manifestOfInstalledTheme(theme);
    const needed = applicableThemeAssetPaths(manifest);
    if (needed.length === 0) return;

    const seq = ++this.assetSyncSeq;
    const rpc = this.makeRpc(store, hostId);
    let downloadedAny = false;

    for (let i = 0; i < needed.length; i++) {
      if (seq !== this.assetSyncSeq || this.selectedId !== theme.id) return;
      const assetPath = needed[i];
      if (themeCacheStore.cachedAssetPath(theme.id, assetPath) !== null) {
        continue;
      }
      try {
        const payload = await fetchThemeAsset(rpc, theme.id, assetPath);
        if (payload === null) continue;
        const bytes = decodeBase64(payload.dataBase64);
        if (bytes === null || bytes.byteLength === 0) continue;
        const saved = themeCacheStore.saveAssetBytes(theme.id, assetPath, bytes);
        if (saved !== null) {
          downloadedAny = true;
        }
      } catch {
        // Skip unavailable or unsupported host asset cleanly.
      }
    }

    if (downloadedAny && seq === this.assetSyncSeq && this.selectedId === theme.id) {
      const localAssets = themeCacheStore.cachedAssetsMap(theme.id, needed);
      this.cachedAssets = localAssets;
      const resolved = resolveTheme(theme, 'light', false, false, this.optionValuesByTheme[theme.id]);
      themeFontRegistrar.apply(theme.id, resolved.fonts, localAssets);
      themeSoundPlayer.apply(resolved.sounds, localAssets);
      this.assetsRevision += 1;
      this.publishState();
    }
  }

  private persistOptionValues(): void {
    themeCacheStore.saveOptionValuesMap(this.optionValuesByTheme);
    writeAppearancePref(APPEARANCE_KEY_THEME_OPTIONS, serializeThemeOptionsMap(this.optionValuesByTheme));
  }

  private persistSelection(): void {
    const rec: ThemeSelectionRecord = {
      selectedId: this.selectedId,
      sourceHostId: this.sourceHostId.length > 0 ? this.sourceHostId : undefined,
      sourceHostName: this.sourceHostName.length > 0 ? this.sourceHostName : undefined,
      updatedAt: Date.now(),
    };
    themeCacheStore.saveSelection(rec);
    writeAppearancePref(APPEARANCE_KEY_SELECTED_THEME_ID, this.selectedId);
  }

  private persistLegacyInstalledList(): void {
    try {
      writeAppearancePref(APPEARANCE_KEY_CACHED_THEMES, JSON.stringify(this.installed));
    } catch {
      // Best-effort fallback preference write.
    }
  }

  private publishState(): void {
    this.revision += 1;
    try {
      AppStorage.setOrCreate(THEME_SELECTED_ID_KEY, this.selectedId);
      AppStorage.setOrCreate(THEME_SELECTED_NAME_KEY, this.selectedName);
      AppStorage.setOrCreate(THEME_SOURCE_HOST_KEY, this.sourceHostName);
      AppStorage.setOrCreate(THEME_PINNED_MODE_KEY, this.pinnedMode ?? '');
      AppStorage.setOrCreate(THEME_BROKEN_NAME_KEY, this.brokenActiveTheme !== null ? this.brokenActiveTheme.name : '');
      AppStorage.setOrCreate(THEME_ASSETS_REVISION_KEY, this.assetsRevision);
      AppStorage.setOrCreate(THEME_REVISION_KEY, this.revision);
    } catch {
      // Ignore outside UI ability runtime.
    }
  }
}

export const themeStore: ThemeStore = new ThemeStore();
