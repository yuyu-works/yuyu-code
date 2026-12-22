// Wire protocol parsers and RPC wrappers for Kettu theme packages (`themes.*`),
// aligned with Kettu v0.1.67 host-admin contracts.

import type {
  FailedPluginTheme,
  FailedThemeEntry,
  HostThemes,
  InstalledTheme,
  YuyuThemeDefinition,
  ThemeAssetPayload,
  ThemeBackground,
  ThemeBackgroundFit,
  ThemeBackgrounds,
  ThemeFileError,
  ThemeFontFace,
  ThemeFonts,
  ThemeIcons,
  ThemeInstallResponse,
  ThemeLoadFailure,
  ThemeManifest,
  ThemeMarketplaceSource,
  ThemeMode,
  ThemePluginSource,
  ThemeSounds,
  ThemeValueTokenMap,
  ThemeVariant,
  ThemeWindowStyle,
} from '../../../../../yuyu_kit/src/main/ets/model/ThemePackage';
import {
  formatThemeFileError,
  KETTU_THEME_BUILTIN_ID,
  parseThemeOptionsWire,
} from '../../../../../yuyu_kit/src/main/ets/model/ThemePackage';

export type ThemesRpcCaller = (method: string, params: Object | null) => Promise<Object | null>;

type WireObject = Record<string, unknown>;

function obj(v: unknown): WireObject | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireObject) : undefined;
}

function str(v: unknown, fallback: string = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function optNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function bool(v: unknown, fallback: boolean = false): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function optBool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] === 'string' && (v[i] as string).length > 0) out.push(v[i] as string);
  }
  return out;
}

function strMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = obj(v);
  if (raw === undefined) return out;
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (typeof raw[k] === 'string' && (raw[k] as string).trim().length > 0) {
      out[k] = (raw[k] as string).trim();
    }
  }
  return out;
}

function parseValueTokens(v: unknown): ThemeValueTokenMap | undefined {
  const raw = obj(v);
  if (raw === undefined) return undefined;
  const out: ThemeValueTokenMap = {};
  const keys = Object.keys(raw);
  let count = 0;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const val = raw[k];
    if (typeof val === 'number' && Number.isFinite(val)) {
      out[k] = val;
      count++;
    } else if (typeof val === 'string' && val.trim().length > 0) {
      out[k] = val.trim();
      count++;
    }
  }
  return count > 0 ? out : undefined;
}

function parseBackground(v: unknown): ThemeBackground | undefined {
  const raw = obj(v);
  if (raw === undefined) return undefined;
  const src = optStr(raw['src']);
  if (src === undefined) return undefined;
  const bg: ThemeBackground = { src };
  const fit = optStr(raw['fit']);
  if (fit === 'cover' || fit === 'contain' || fit === 'fill' || fit === 'tile') {
    bg.fit = fit as ThemeBackgroundFit;
  }
  const pos = optStr(raw['position']);
  if (pos !== undefined) bg.position = pos;
  const overlay = optStr(raw['overlay']);
  if (overlay !== undefined) bg.overlay = overlay;
  const ovOp = optNum(raw['overlayOpacity']);
  if (ovOp !== undefined) bg.overlayOpacity = ovOp;
  const blur = optNum(raw['blur']);
  if (blur !== undefined) bg.blur = blur;
  const op = optNum(raw['opacity']);
  if (op !== undefined) bg.opacity = op;
  return bg;
}

function parseBackgrounds(v: unknown): ThemeBackgrounds | undefined {
  const raw = obj(v);
  if (raw === undefined) return undefined;
  const out: ThemeBackgrounds = {};
  const w = parseBackground(raw['window']);
  const s = parseBackground(raw['sidebar']);
  const t = parseBackground(raw['thread']);
  const c = parseBackground(raw['composer']);
  if (w !== undefined) out.window = w;
  if (s !== undefined) out.sidebar = s;
  if (t !== undefined) out.thread = t;
  if (c !== undefined) out.composer = c;
  if (w === undefined && s === undefined && t === undefined && c === undefined) return undefined;
  return out;
}

function parseWindowStyle(v: unknown): ThemeWindowStyle | undefined {
  const raw = obj(v);
  if (raw === undefined) return undefined;
  const mat = optStr(raw['material']);
  const op = optNum(raw['opacity']);
  if (mat === undefined && op === undefined) return undefined;
  const out: ThemeWindowStyle = {};
  if (mat !== undefined) out.material = mat;
  if (op !== undefined) out.opacity = op;
  return out;
}

function parseIcons(v: unknown): ThemeIcons | undefined {
  const raw = obj(v);
  if (raw === undefined) return undefined;
  const out: ThemeIcons = {};
  let any = false;
  const app = optStr(raw['app']);
  const tray = optStr(raw['tray']);
  if (app !== undefined) { out.app = app; any = true; }
  if (tray !== undefined) { out.tray = tray; any = true; }
  const ui = strMap(raw['ui']);
  const files = strMap(raw['files']);
  const folders = strMap(raw['folders']);
  if (Object.keys(ui).length > 0) { out.ui = ui; any = true; }
  if (Object.keys(files).length > 0) { out.files = files; any = true; }
  if (Object.keys(folders).length > 0) { out.folders = folders; any = true; }
  return any ? out : undefined;
}

function parseFonts(v: unknown): ThemeFonts | undefined {
  const raw = obj(v);
  if (raw === undefined) return undefined;
  const out: ThemeFonts = {};
  let any = false;
  const ui = optStr(raw['ui']);
  const prose = optStr(raw['prose']);
  const code = optStr(raw['code']);
  const heading = optStr(raw['heading']);
  if (ui !== undefined) { out.ui = ui; any = true; }
  if (prose !== undefined) { out.prose = prose; any = true; }
  if (code !== undefined) { out.code = code; any = true; }
  if (heading !== undefined) { out.heading = heading; any = true; }
  const rawFaces = raw['faces'];
  if (Array.isArray(rawFaces)) {
    const faces: ThemeFontFace[] = [];
    for (let i = 0; i < rawFaces.length; i++) {
      const f = obj(rawFaces[i]);
      if (f === undefined) continue;
      const family = optStr(f['family']);
      const src = optStr(f['src']);
      if (family === undefined || src === undefined) continue;
      const face: ThemeFontFace = { family, src };
      const weight = optStr(f['weight']) ?? (typeof f['weight'] === 'number' ? String(f['weight']) : undefined);
      if (weight !== undefined) face.weight = weight;
      const style = optStr(f['style']);
      if (style === 'normal' || style === 'italic' || style === 'oblique') {
        face.style = style;
      }
      faces.push(face);
    }
    if (faces.length > 0) {
      out.faces = faces;
      any = true;
    }
  }
  return any ? out : undefined;
}

function parseSounds(v: unknown): ThemeSounds | undefined {
  const map = strMap(v);
  return Object.keys(map).length > 0 ? map : undefined;
}

function parseVariant(raw: unknown): ThemeVariant | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const colorsObj = obj(o['colors']);
  const colors = colorsObj !== undefined
    ? strMap(colorsObj)
    : (obj(o['tokens']) !== undefined && o['colors'] === undefined && !hasValueTokenKeys(o['tokens'])
      ? strMap(o['tokens'])
      : strMap(o));
  const variant: ThemeVariant = { colors };
  const tokens = o['colors'] !== undefined ? parseValueTokens(o['tokens']) : undefined;
  if (tokens !== undefined) variant.tokens = tokens;
  const code = optStr(o['code']);
  if (code !== undefined) variant.code = code;
  const backgrounds = parseBackgrounds(o['backgrounds']);
  if (backgrounds !== undefined) variant.backgrounds = backgrounds;
  const win = parseWindowStyle(o['window']);
  if (win !== undefined) variant.window = win;
  const icons = parseIcons(o['icons']);
  if (icons !== undefined) variant.icons = icons;
  return variant;
}

function hasValueTokenKeys(v: unknown): boolean {
  const rec = obj(v);
  if (rec === undefined) return false;
  const keys = Object.keys(rec);
  for (let i = 0; i < keys.length; i++) {
    const val = rec[keys[i]];
    if (typeof val === 'number') return true;
    if (keys[i].startsWith('radius') || keys[i].startsWith('blur') || keys[i].startsWith('elevation')) {
      return true;
    }
  }
  return false;
}

function extractVariantMap(o: WireObject, mode: ThemeMode): Record<string, string> {
  const direct = obj(o[mode]);
  if (direct !== undefined) {
    const nestedColors = obj(direct['colors']) ?? obj(direct['tokens']) ?? direct;
    return strMap(nestedColors);
  }
  const tokensObj = obj(o['tokens']) ?? obj(o['colors']) ?? obj(o['variants']);
  if (tokensObj !== undefined) {
    const v = obj(tokensObj[mode]);
    if (v !== undefined) return strMap(v);
  }
  return {};
}

function parseMarketplaceSource(v: unknown): ThemeMarketplaceSource | undefined {
  const o = obj(v);
  if (o === undefined) return undefined;
  const listingId = optStr(o['listingId']);
  const version = optStr(o['version']);
  if (listingId === undefined || version === undefined) return undefined;
  const out: ThemeMarketplaceSource = { listingId, version };
  const handle = optStr(o['handle']);
  if (handle !== undefined) out.handle = handle;
  const official = optBool(o['official']);
  if (official !== undefined) out.official = official;
  return out;
}

function parsePluginSource(v: unknown): ThemePluginSource | undefined {
  const o = obj(v);
  if (o === undefined) return undefined;
  const id = optStr(o['id']);
  if (id === undefined) return undefined;
  return { id, title: optStr(o['title']) ?? id };
}

export function parseThemeFileError(v: unknown): ThemeFileError | undefined {
  const o = obj(v);
  if (o === undefined) return undefined;
  const code = optStr(o['code']);
  if (code === undefined) return undefined;
  const out: ThemeFileError = { code };
  const path = optStr(o['path']);
  if (path !== undefined) out.path = path;
  const variant = optStr(o['variant']);
  if (variant === 'light' || variant === 'dark') out.variant = variant;
  const asset = optStr(o['asset']);
  if (asset !== undefined) out.asset = asset;
  const rule = optStr(o['rule']);
  if (rule !== undefined) out.rule = rule;
  const file = optStr(o['file']);
  if (file !== undefined) out.file = file;
  const line = optNum(o['line']);
  if (line !== undefined) out.line = line;
  return out;
}

function parseThemeLoadFailure(v: unknown): ThemeLoadFailure {
  const o = obj(v);
  if (o === undefined) return { code: 'unreadable' };
  const code = str(o['code']);
  if (code === 'missing') return { code: 'missing' };
  if (code === 'invalid') {
    return { code: 'invalid', error: parseThemeFileError(o['error']) };
  }
  return { code: 'unreadable' };
}

export function parseThemeManifest(raw: unknown, fallbackName: string = ''): ThemeManifest | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const name = optStr(o['name']) ?? fallbackName;
  if (name.length === 0) return undefined;

  const fmtNum = optNum(o['format']) ?? optNum(o['kettuTheme']);
  const format: 1 | 2 = fmtNum === 1 ? 1 : 2;

  const manifest: ThemeManifest = { format, name };
  const author = optStr(o['author']);
  if (author !== undefined) manifest.author = author;
  const version = optStr(o['version']);
  if (version !== undefined) manifest.version = version;
  const license = optStr(o['license']);
  if (license !== undefined) manifest.license = license;
  const description = optStr(o['description']);
  if (description !== undefined) manifest.description = description;
  const preview = optStr(o['preview']);
  if (preview !== undefined) manifest.preview = preview;
  const fonts = parseFonts(o['fonts']);
  if (fonts !== undefined) manifest.fonts = fonts;

  // Distinguish format-2 top-level value tokens from legacy `{ tokens: { light, dark } }`.
  const rawTokens = obj(o['tokens']);
  const isLegacyVariantTokens = rawTokens !== undefined &&
    (obj(rawTokens['light']) !== undefined || obj(rawTokens['dark']) !== undefined);
  if (!isLegacyVariantTokens) {
    const valTokens = parseValueTokens(o['tokens']);
    if (valTokens !== undefined) manifest.tokens = valTokens;
  }

  const backgrounds = parseBackgrounds(o['backgrounds']);
  if (backgrounds !== undefined) manifest.backgrounds = backgrounds;
  const win = parseWindowStyle(o['window']);
  if (win !== undefined) manifest.window = win;
  const icons = parseIcons(o['icons']);
  if (icons !== undefined) manifest.icons = icons;
  const sounds = parseSounds(o['sounds']);
  if (sounds !== undefined) manifest.sounds = sounds;
  const customFontFamilies: string[] = [];
  if (fonts?.faces !== undefined) {
    for (let i = 0; i < fonts.faces.length; i++) {
      customFontFamilies.push(fonts.faces[i].family);
    }
  }
  const options = parseThemeOptionsWire(o['options'], customFontFamilies);
  if (options !== undefined && options.length > 0) manifest.options = options;

  if (o['light'] !== undefined) {
    const lv = parseVariant(o['light']);
    if (lv !== undefined) manifest.light = lv;
  } else if (isLegacyVariantTokens && rawTokens !== undefined && obj(rawTokens['light']) !== undefined) {
    manifest.light = { colors: strMap(rawTokens['light']) };
  }

  if (o['dark'] !== undefined) {
    const dv = parseVariant(o['dark']);
    if (dv !== undefined) manifest.dark = dv;
  } else if (isLegacyVariantTokens && rawTokens !== undefined && obj(rawTokens['dark']) !== undefined) {
    manifest.dark = { colors: strMap(rawTokens['dark']) };
  }

  return manifest;
}

export function parseThemeDefinition(raw: unknown, fallbackId: string = ''): YuyuThemeDefinition | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const id = str(o['id']) || fallbackId;
  if (id.length === 0) return undefined;
  const manifest = parseThemeManifest(o, str(o['name']) || id);
  const hasLight = manifest !== undefined ? manifest.light !== undefined : obj(o['light']) !== undefined;
  const hasDark = manifest !== undefined ? manifest.dark !== undefined : obj(o['dark']) !== undefined;
  return {
    id,
    name: manifest?.name ?? (str(o['name']) || id),
    author: manifest?.author ?? optStr(o['author']),
    description: manifest?.description ?? optStr(o['description']),
    version: manifest?.version ?? optStr(o['version']),
    license: manifest?.license,
    format: manifest?.format,
    preview: manifest?.preview,
    fonts: manifest?.fonts,
    tokens: manifest?.tokens,
    backgrounds: manifest?.backgrounds,
    window: manifest?.window,
    icons: manifest?.icons,
    sounds: manifest?.sounds,
    options: manifest?.options,
    light: manifest?.light !== undefined ? manifest.light.colors : extractVariantMap(o, 'light'),
    dark: manifest?.dark !== undefined ? manifest.dark.colors : extractVariantMap(o, 'dark'),
    lightVariant: manifest?.light,
    darkVariant: manifest?.dark,
    hasLight,
    hasDark,
  };
}

export function parseInstalledTheme(raw: unknown): InstalledTheme | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const inner = obj(o['theme']) ?? obj(o['definition']) ?? o;
  const id = str(o['id']) || str(inner['id']);
  if (id.length === 0) return undefined;
  const def = parseThemeDefinition(inner, id) ?? {
    id,
    name: str(o['name']) || id,
    light: extractVariantMap(o, 'light'),
    dark: extractVariantMap(o, 'dark'),
  };
  const manifest = parseThemeManifest(o['manifest'] ?? inner, def.name || id);
  const builtin = bool(o['builtin'], id === KETTU_THEME_BUILTIN_ID);
  const marketplace = parseMarketplaceSource(o['marketplace']);
  const plugin = parsePluginSource(o['plugin']);
  const catalog = optStr(o['catalog']) ?? optStr(o['catalogId']);
  const defaultSource = builtin
    ? 'builtin'
    : (marketplace !== undefined ? 'marketplace' : (plugin !== undefined ? 'plugin' : 'file'));

  return {
    id,
    name: optStr(o['name']) ?? manifest?.name ?? def.name ?? id,
    author: optStr(o['author']) ?? manifest?.author ?? def.author,
    description: optStr(o['description']) ?? manifest?.description ?? def.description,
    version: optStr(o['version']) ?? marketplace?.version ?? manifest?.version ?? def.version,
    source: str(o['source']) || defaultSource,
    builtin,
    catalogId: catalog,
    updateAvailable: optBool(o['updateAvailable']),
    installedAt: optNum(o['installedAt']),
    theme: def,
    manifest,
    ignored: strArray(o['ignored']),
    marketplace,
    plugin,
    hasCss: optBool(o['hasCss']),
    assets: strArray(o['assets']),
  };
}

export function parseHostThemes(raw: unknown): HostThemes {
  const o = obj(raw) ?? {};
  const arr = Array.isArray(raw) ? raw : (o['installed'] ?? o['themes']);
  const installed: InstalledTheme[] = [];
  if (Array.isArray(arr)) {
    for (let i = 0; i < arr.length; i++) {
      const t = parseInstalledTheme(arr[i]);
      if (t !== undefined) installed.push(t);
    }
  }

  const failed: FailedThemeEntry[] = [];
  const rawFailed = o['failed'];
  if (Array.isArray(rawFailed)) {
    for (let i = 0; i < rawFailed.length; i++) {
      const f = obj(rawFailed[i]);
      if (f === undefined) continue;
      const id = optStr(f['id']);
      if (id === undefined) continue;
      failed.push({
        id,
        failure: parseThemeLoadFailure(f['failure']),
        marketplace: parseMarketplaceSource(f['marketplace']),
      });
    }
  }

  const failedPlugins: FailedPluginTheme[] = [];
  const rawFailedPlugins = o['failedPlugins'];
  if (Array.isArray(rawFailedPlugins)) {
    for (let i = 0; i < rawFailedPlugins.length; i++) {
      const fp = obj(rawFailedPlugins[i]);
      if (fp === undefined) continue;
      const id = optStr(fp['id']);
      const plugin = parsePluginSource(fp['plugin']);
      if (id === undefined || plugin === undefined) continue;
      failedPlugins.push({
        id,
        plugin,
        failure: parseThemeLoadFailure(fp['failure']),
      });
    }
  }

  return {
    activeId: optStr(o['activeId']) ?? optStr(o['themeId']),
    themes: installed,
    installed,
    failed,
    failedPlugins,
  };
}

/** Decodes a `themes.changed` host event payload into `HostThemes`, or null for unrelated events. */
export function parseThemesChangedEvent(eventType: string, raw: unknown): HostThemes | null {
  if (eventType !== 'themes.changed') return null;
  const rec = obj(raw);
  if (rec === undefined) return null;
  const inner = rec['themes'] !== undefined ? rec['themes'] : rec;
  return parseHostThemes(inner);
}

export function formatMarketplaceThemeErrorCode(code: string, language: string = 'en'): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (code === 'unreachable') {
    return zh ? '无法连接市场服务。' : 'Could not reach the Marketplace service.';
  }
  if (code === 'mismatch') {
    return zh ? '下载的主题包完整性校验失败。' : 'Downloaded theme package failed integrity verification.';
  }
  if (code === 'cloud-off') {
    return zh ? '此电脑已关闭鱼鱼 Code 云服务。' : 'Yuyu Code services are turned off on this computer.';
  }
  if (code === 'not-found') {
    return zh ? '找不到此市场主题条目。' : 'This theme listing could not be found.';
  }
  if (code === 'taken-down') {
    return zh ? '此主题已下架，无法安装。' : 'This theme was taken down and cannot be installed.';
  }
  if (code === 'signed-out') {
    return zh ? '请先在此电脑上登录鱼鱼 Code 后再安装此主题。' : 'Sign in to Yuyu Code on this computer to install this theme.';
  }
  if (code === 'unreadable') {
    return zh ? '无法读取主题文件。' : 'Theme file could not be read.';
  }
  return zh ? `主题安装失败（${code}）。` : `Theme install failed (${code}).`;
}

export function formatThemeInstallError(
  res: ThemeInstallResponse,
  language: string = 'en',
  fallback?: string,
): string {
  if (res.marketplaceErrorCode !== undefined && res.marketplaceErrorCode.length > 0) {
    return formatMarketplaceThemeErrorCode(res.marketplaceErrorCode, language);
  }
  if (res.fileError !== undefined) {
    return formatThemeFileError(res.fileError, language);
  }
  if (res.error !== undefined && res.error.trim().length > 0 && res.error !== 'Theme install failed.') {
    return res.error;
  }
  if (fallback !== undefined && fallback.length > 0) {
    return fallback;
  }
  return language.toLowerCase().startsWith('zh') ? '主题安装失败。' : 'Theme install failed.';
}

export function parseThemeInstallResponse(raw: unknown, language: string = 'en'): ThemeInstallResponse {
  const o = obj(raw) ?? {};
  const status = optStr(o['status']);

  // v0.1.67 discriminated result (`ThemeInstallResult` / `ThemeMarketplaceInstallResult`)
  if (status === 'installed') {
    return {
      ok: true,
      status: 'installed',
      id: optStr(o['id']),
      ignored: strArray(o['ignored']),
      show: optBool(o['show']),
      theme: parseInstalledTheme(o['theme'] ?? o['installed']),
    };
  }
  if (status === 'conflict') {
    const token = optStr(o['token']) ?? optStr(o['conflictToken']);
    return {
      ok: false,
      status: 'conflict',
      conflict: true,
      conflictToken: token,
      existingName: optStr(o['installedName']) ?? optStr(o['name']) ?? optStr(o['existingName']),
    };
  }
  if (status === 'cancelled') {
    return { ok: false, status: 'cancelled' };
  }
  if (status === 'failed') {
    const errObj = parseThemeFileError(o['error']);
    const errStr = optStr(o['error']);
    const marketCodes: ReadonlyArray<string> = [
      'unreachable', 'mismatch', 'cloud-off', 'not-found', 'taken-down', 'signed-out', 'unreadable',
    ];
    const zh = language.toLowerCase().startsWith('zh');
    let errorMsg = errStr ?? (zh ? '主题安装失败。' : 'Theme install failed.');
    let marketplaceErrorCode: string | undefined = undefined;
    if (errObj !== undefined) {
      if (marketCodes.indexOf(errObj.code) >= 0) {
        marketplaceErrorCode = errObj.code;
        errorMsg = formatMarketplaceThemeErrorCode(errObj.code, language);
      } else {
        errorMsg = formatThemeFileError(errObj, language);
      }
    }
    return {
      ok: false,
      status: 'failed',
      file: optStr(o['file']),
      fileError: errObj,
      marketplaceErrorCode,
      error: errorMsg,
    };
  }

  // Legacy response shape compatibility
  const conflictToken = optStr(o['conflictToken']) ?? optStr(o['token']);
  const conflict = bool(o['conflict'], conflictToken !== undefined && !bool(o['ok'], true));
  const theme = parseInstalledTheme(o['theme'] ?? o['installed']);
  const ok = bool(o['ok'], theme !== undefined && !conflict);
  return {
    ok,
    status: conflict ? 'conflict' : (ok ? 'installed' : 'failed'),
    id: theme?.id ?? optStr(o['id']),
    theme,
    conflict,
    conflictToken,
    existingName: optStr(o['existingName']) ?? optStr(o['existingTitle']) ?? optStr(o['installedName']),
    error: optStr(o['error']),
  };
}

export function parseThemeAssetPayload(raw: unknown): ThemeAssetPayload | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const mimeType = optStr(o['mimeType']);
  const dataBase64 = optStr(o['dataBase64']);
  if (mimeType === undefined || dataBase64 === undefined) return null;
  return { mimeType, dataBase64 };
}

export async function fetchHostThemes(rpc: ThemesRpcCaller): Promise<HostThemes> {
  return parseHostThemes(await rpc('themes.get', null));
}

export async function installMarketplaceTheme(
  rpc: ThemesRpcCaller,
  listingId: string,
  update: boolean = false,
  use: boolean = false,
): Promise<ThemeInstallResponse> {
  const params: WireObject = { listingId, update, use };
  return parseThemeInstallResponse(await rpc('themes.installMarketplace', params as Object));
}

export async function addCustomThemeJson(
  rpc: ThemesRpcCaller,
  file: string,
  text: string,
): Promise<ThemeInstallResponse> {
  const params: WireObject = { file, text };
  return parseThemeInstallResponse(await rpc('themes.add', params as Object));
}

export async function addCustomThemeZip(
  rpc: ThemesRpcCaller,
  file: string,
  zipBase64: string,
): Promise<ThemeInstallResponse> {
  const params: WireObject = { file, zipBase64 };
  return parseThemeInstallResponse(await rpc('themes.add', params as Object));
}

export async function replaceConflictTheme(
  rpc: ThemesRpcCaller,
  token: string,
): Promise<ThemeInstallResponse> {
  const params: WireObject = { token };
  return parseThemeInstallResponse(await rpc('themes.replace', params as Object));
}

export async function removeInstalledTheme(rpc: ThemesRpcCaller, id: string): Promise<void> {
  const params: WireObject = { id };
  await rpc('themes.remove', params as Object);
}

export async function fetchThemeAsset(
  rpc: ThemesRpcCaller,
  id: string,
  asset: string,
): Promise<ThemeAssetPayload | null> {
  const params: WireObject = { id, asset };
  return parseThemeAssetPayload(await rpc('themes.asset', params as Object));
}
