// Disk-backed offline cache for Kettu theme packages on HarmonyOS NEXT.
// Stores per-device theme selection, cached host themes, active theme snapshot, and local copies
// of applicable package assets (backgrounds, .ttf/.otf fonts, notification audio) under filesDir
// so chosen themes apply cleanly on cold launch and offline before any computer connects.

import { fileIo } from '@kit.CoreFileKit';
import {
  HostThemes,
  InstalledTheme,
  isValidThemeId,
  KETTU_THEME_BUILTIN_ID,
  normalizeThemeAssetPath,
  parseThemeOptionsMap,
  parseThemeSelection,
  parseThemeSnapshotJson,
  serializeThemeOptionsMap,
  serializeThemeSelection,
  serializeThemeSnapshot,
  ThemeOptionValues,
  ThemeSelectionRecord,
  utf8Decode,
  utf8Encode,
} from '@yuyu/kit';

export interface DiskCachedThemesState {
  selection: ThemeSelectionRecord;
  hostThemesRaw: string | null;
  activeSnapshot: InstalledTheme | null;
  optionValuesByTheme: Record<string, ThemeOptionValues>;
  cacheError: string | null;
}

const CACHE_SUBDIR: string = 'themes-cache';
const SELECTION_FILE: string = 'selection.json';
const HOST_THEMES_FILE: string = 'host-themes.json';
const OPTIONS_FILE: string = 'theme-options.json';
const PACKAGES_SUBDIR: string = 'packages';
const SNAPSHOT_FILE: string = 'installed-theme.json';

class ThemeCacheStore {
  private rootDir: string = '';

  initialize(filesDir: string): void {
    const trimmed = filesDir.trim();
    if (trimmed.length === 0) return;
    const clean = trimmed.endsWith('/') ? trimmed.slice(0, trimmed.length - 1) : trimmed;
    this.rootDir = `${clean}/${CACHE_SUBDIR}`;
    this.ensureDir(this.rootDir);
  }

  isInitialized(): boolean {
    return this.rootDir.length > 0;
  }

  rootDirectory(): string {
    return this.rootDir;
  }

  loadState(): DiskCachedThemesState {
    const defaultSel: ThemeSelectionRecord = {
      selectedId: KETTU_THEME_BUILTIN_ID,
      updatedAt: 0,
    };
    if (this.rootDir.length === 0) {
      return {
        selection: defaultSel,
        hostThemesRaw: null,
        activeSnapshot: null,
        optionValuesByTheme: {},
        cacheError: null,
      };
    }

    const selText = this.readTextFile(`${this.rootDir}/${SELECTION_FILE}`);
    const selection = selText !== null ? parseThemeSelection(selText) : defaultSel;
    const hostThemesRaw = this.readTextFile(`${this.rootDir}/${HOST_THEMES_FILE}`);
    const optionsRaw = this.readTextFile(`${this.rootDir}/${OPTIONS_FILE}`);
    const optionValuesByTheme: Record<string, ThemeOptionValues> = optionsRaw !== null
      ? parseThemeOptionsMap(optionsRaw)
      : {};

    let activeSnapshot: InstalledTheme | null = null;
    let cacheError: string | null = null;
    if (selection.selectedId !== KETTU_THEME_BUILTIN_ID && isValidThemeId(selection.selectedId)) {
      const snapPath = this.snapshotPath(selection.selectedId);
      if (snapPath !== null && this.fileExists(snapPath)) {
        const snapText = this.readTextFile(snapPath);
        if (snapText === null) {
          cacheError = 'Cached theme snapshot could not be read.';
        } else {
          const parsed = parseThemeSnapshotJson(snapText);
          activeSnapshot = parsed.theme;
          cacheError = parsed.error;
        }
      }
    }

    return {
      selection,
      hostThemesRaw,
      activeSnapshot,
      optionValuesByTheme,
      cacheError,
    };
  }

  saveOptionValuesMap(map: Record<string, ThemeOptionValues>): void {
    if (this.rootDir.length === 0) return;
    this.ensureDir(this.rootDir);
    this.writeTextAtomic(`${this.rootDir}/${OPTIONS_FILE}`, serializeThemeOptionsMap(map));
  }

  saveSelection(selection: ThemeSelectionRecord): void {
    if (this.rootDir.length === 0) return;
    this.ensureDir(this.rootDir);
    this.writeTextAtomic(`${this.rootDir}/${SELECTION_FILE}`, serializeThemeSelection(selection));
  }

  saveHostThemes(themes: HostThemes): void {
    if (this.rootDir.length === 0) return;
    this.ensureDir(this.rootDir);
    try {
      this.writeTextAtomic(`${this.rootDir}/${HOST_THEMES_FILE}`, JSON.stringify(themes));
    } catch {
      // Best-effort offline cache write.
    }
  }

  saveThemeSnapshot(theme: InstalledTheme): void {
    const snapPath = this.snapshotPath(theme.id);
    if (snapPath === null) return;
    const dir = this.packageDir(theme.id);
    if (dir === null) return;
    this.ensureDir(dir);
    this.writeTextAtomic(snapPath, serializeThemeSnapshot(theme));
  }

  saveAssetBytes(themeId: string, assetPath: string, bytes: Uint8Array): string | null {
    const target = this.assetFilePath(themeId, assetPath);
    if (target === null || bytes.byteLength === 0) return null;
    const parent = this.parentDir(target);
    if (parent.length > 0) this.ensureDir(parent);
    if (this.writeBytesAtomic(target, bytes)) {
      return target;
    }
    return null;
  }

  cachedAssetPath(themeId: string, assetPath: string): string | null {
    const target = this.assetFilePath(themeId, assetPath);
    if (target === null) return null;
    try {
      const stat = fileIo.statSync(target);
      return stat.size > 0 ? target : null;
    } catch {
      return null;
    }
  }

  cachedAssetsMap(themeId: string, assetPaths: ReadonlyArray<string>): Record<string, string> {
    const out: Record<string, string> = {};
    if (this.rootDir.length === 0 || !isValidThemeId(themeId)) return out;
    for (let i = 0; i < assetPaths.length; i++) {
      const norm = normalizeThemeAssetPath(assetPaths[i]);
      if (norm === null) continue;
      const local = this.cachedAssetPath(themeId, norm);
      if (local !== null) {
        out[norm] = local;
      }
    }
    return out;
  }

  removeThemePackage(themeId: string): void {
    const dir = this.packageDir(themeId);
    if (dir === null) return;
    try {
      if (fileIo.accessSync(dir)) {
        fileIo.rmdirSync(dir);
      }
    } catch {
      // Best-effort cleanup of removed package directory.
    }
  }

  private packageDir(themeId: string): string | null {
    if (this.rootDir.length === 0 || !isValidThemeId(themeId)) return null;
    return `${this.rootDir}/${PACKAGES_SUBDIR}/${themeId}`;
  }

  private snapshotPath(themeId: string): string | null {
    const dir = this.packageDir(themeId);
    return dir !== null ? `${dir}/${SNAPSHOT_FILE}` : null;
  }

  private assetFilePath(themeId: string, assetPath: string): string | null {
    const dir = this.packageDir(themeId);
    const norm = normalizeThemeAssetPath(assetPath);
    if (dir === null || norm === null) return null;
    return `${dir}/${norm}`;
  }

  private parentDir(filePath: string): string {
    const idx = filePath.lastIndexOf('/');
    return idx > 0 ? filePath.slice(0, idx) : '';
  }

  private fileExists(filePath: string): boolean {
    try {
      return fileIo.accessSync(filePath);
    } catch {
      return false;
    }
  }

  private ensureDir(dirPath: string): void {
    if (dirPath.length === 0) return;
    try {
      if (fileIo.accessSync(dirPath)) return;
    } catch {
      // Directory does not exist yet.
    }
    const parent = this.parentDir(dirPath);
    if (parent.length > 0 && parent !== dirPath) {
      this.ensureDir(parent);
    }
    try {
      fileIo.mkdirSync(dirPath);
    } catch {
      // Ignore EEXIST race.
    }
  }

  private readTextFile(filePath: string): string | null {
    try {
      if (!fileIo.accessSync(filePath)) return null;
      const stat = fileIo.statSync(filePath);
      if (stat.size <= 0 || stat.size > 8 * 1024 * 1024) return null;
      const file = fileIo.openSync(filePath, fileIo.OpenMode.READ_ONLY);
      try {
        const buf = new ArrayBuffer(stat.size);
        const readLen = fileIo.readSync(file.fd, buf);
        return utf8Decode(new Uint8Array(buf, 0, readLen));
      } finally {
        fileIo.closeSync(file);
      }
    } catch {
      return null;
    }
  }

  private writeTextAtomic(filePath: string, content: string): boolean {
    return this.writeBytesAtomic(filePath, utf8Encode(content));
  }

  private writeBytesAtomic(filePath: string, bytes: Uint8Array): boolean {
    const tmpPath = `${filePath}.tmp`;
    try {
      const parent = this.parentDir(filePath);
      if (parent.length > 0) this.ensureDir(parent);
      const file = fileIo.openSync(
        tmpPath,
        fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.WRITE_ONLY,
      );
      try {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        fileIo.writeSync(file.fd, copy.buffer);
      } finally {
        fileIo.closeSync(file);
      }
      fileIo.renameSync(tmpPath, filePath);
      return true;
    } catch {
      try {
        fileIo.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup errors.
      }
      return false;
    }
  }
}

export const themeCacheStore: ThemeCacheStore = new ThemeCacheStore();
