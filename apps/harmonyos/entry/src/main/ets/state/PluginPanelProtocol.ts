// Pure TS protocol models, wire builders, parsers & opened-panel store for Format-1 Plugin Panels:
// - `plugins.list` (views with `pane: true`, state, icon, missing required settings)
// - `plugins.viewData` & `plugins.viewAction` (list / detail / form / actions / error / unsupported)
// Ported 1:1 from Kettu for iOS PluginViewTypes.swift + HostClient+Plugins.swift + PluginPanelIcon.swift.

type WireObject = Record<string, unknown>;

function obj(v: unknown): WireObject | undefined {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireObject) : undefined;
}

function str(v: unknown, fallback: string = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function strMap(v: unknown): Record<string, string> {
  const o = obj(v);
  if (o === undefined) return {};
  const out: Record<string, string> = {};
  const keys = Object.keys(o);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (typeof o[k] === 'string') out[k] = o[k] as string;
  }
  return out;
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] === 'string') out.push(v[i] as string);
  }
  return out;
}

export function pickLocalizedPluginText(
  texts: Record<string, string> | undefined,
  fallback: string,
  locale: string,
): string {
  if (texts !== undefined) {
    const exact = texts[locale];
    if (exact !== undefined && exact.length > 0) return exact;
    const dash = locale.indexOf('-');
    const shortTag = dash > 0 ? locale.slice(0, dash) : locale;
    const shortHit = texts[shortTag];
    if (shortHit !== undefined && shortHit.length > 0) return shortHit;
    const enHit = texts['en'];
    if (enHit !== undefined && enHit.length > 0) return enHit;
  }
  return fallback;
}

// MARK: - Format-1 Plugin View Content Types

export type PluginViewTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export function parsePluginViewTone(raw: unknown): PluginViewTone {
  if (raw === 'info' || raw === 'success' || raw === 'warning' || raw === 'danger') {
    return raw;
  }
  return 'neutral';
}

export interface PluginViewBadge {
  text: string;
  tone: PluginViewTone;
}

export interface PluginViewField {
  label: string;
  value: string;
  mono: boolean;
}

export interface PluginViewOpenTarget {
  view: string;
  params: Record<string, string>;
}

export interface PluginViewAction {
  id: string;
  label: string;
  icon?: string;
  description?: string;
  primary: boolean;
  destructive: boolean;
  confirm?: string;
  disabled: boolean;
  open?: PluginViewOpenTarget;
}

export interface PluginViewRow {
  id: string;
  title: string;
  subtitle?: string;
  mono: boolean;
  icon?: string;
  badges: PluginViewBadge[];
  end?: string;
  actions: PluginViewAction[];
}

export interface PluginViewEmptyState {
  title: string;
  description?: string;
}

export interface PluginListContent {
  kind: 'list';
  scope: string[];
  actions: PluginViewAction[];
  rows: PluginViewRow[];
  truncated: boolean;
  empty?: PluginViewEmptyState;
}

export interface PluginDetailContent {
  kind: 'detail';
  scope: string[];
  actions: PluginViewAction[];
  title?: string;
  subtitle?: string;
  icon?: string;
  badges: PluginViewBadge[];
  fields: PluginViewField[];
  body?: string;
}

export interface PluginFormValue {
  kind: 'bool' | 'string';
  boolValue?: boolean;
  stringValue?: string;
}

export interface PluginFormChoiceOption {
  value: string;
  label: string;
}

export interface PluginFormField {
  type: 'switch' | 'choice' | 'text';
  key: string;
  label: string;
  description?: string;
  boolValue: boolean;
  stringValue: string;
  options: PluginFormChoiceOption[];
  placeholder?: string;
  maxLength: number;
  required: boolean;
}

export interface PluginFormContent {
  kind: 'form';
  scope: string[];
  actions: PluginViewAction[];
  fields: PluginFormField[];
  submit: PluginViewAction;
}

export interface PluginActionsContent {
  kind: 'actions';
  scope: string[];
  text?: string;
  actions: PluginViewAction[];
}

export interface PluginUnsupportedContent {
  kind: 'unsupported';
  rawKind: string;
  scope: string[];
}

export type PluginViewContent =
  | PluginListContent
  | PluginDetailContent
  | PluginFormContent
  | PluginActionsContent
  | PluginUnsupportedContent;

export type PluginViewErrorCode =
  | 'not_found'
  | 'disabled'
  | 'crashed'
  | 'timeout'
  | 'unavailable'
  | 'failed'
  | 'invalid'
  | 'request_failed'
  | 'other';

export interface PluginViewError {
  code: PluginViewErrorCode;
  rawCode: string;
  detail?: string;
}

export interface PluginViewResult {
  ok: boolean;
  view?: PluginViewContent;
  error?: PluginViewError;
}

export interface PluginViewActionResult {
  ok: boolean;
  notice?: string;
  open?: PluginViewOpenTarget;
  error?: PluginViewError;
}

// MARK: - Plugin Panel ID & Manifest Declarations (`plugins.list`)

export interface PluginPanelID {
  pluginId: string;
  viewId: string;
  rawValue: string;
}

export function formatPluginPanelId(pluginId: string, viewId: string): string {
  return `${pluginId}/${viewId}`;
}

export function parsePluginPanelId(raw: string): PluginPanelID | null {
  const slash = raw.indexOf('/');
  if (slash <= 0 || slash >= raw.length - 1) return null;
  const pluginId = raw.slice(0, slash);
  const viewId = raw.slice(slash + 1);
  if (pluginId.length === 0 || viewId.length === 0) return null;
  return { pluginId, viewId, rawValue: raw };
}

export interface PluginViewDecl {
  id: string;
  kind: string;
  pane: boolean;
  title: string;
  titles: Record<string, string>;
  description?: string;
  descriptions: Record<string, string>;
}

export type PluginPanelState = 'ready' | 'needs-setup' | 'disabled' | 'error';

export interface InstalledPluginPanelMeta {
  id: string;
  enabled: boolean;
  state: PluginPanelState;
  name: string;
  title: string;
  titles: Record<string, string>;
  icon?: string;
  views: PluginViewDecl[];
  missingRequiredSettings: string[];
}

export interface PluginPanelEntry {
  id: string;
  pluginId: string;
  viewId: string;
  plugin: InstalledPluginPanelMeta;
  view: PluginViewDecl;
  needsSetup: boolean;
}

export function pluginPanelTitle(plugin: InstalledPluginPanelMeta, locale: string): string {
  return pickLocalizedPluginText(plugin.titles, plugin.title || plugin.name || plugin.id, locale);
}

export function pluginViewDeclTitle(view: PluginViewDecl, locale: string): string {
  return pickLocalizedPluginText(view.titles, view.title || view.id, locale);
}

export function pluginViewDeclDescription(view: PluginViewDecl, locale: string): string | undefined {
  const picked = pickLocalizedPluginText(view.descriptions, view.description ?? '', locale);
  return picked.length > 0 ? picked : undefined;
}

export function listPluginPanelEntries(plugins: InstalledPluginPanelMeta[]): PluginPanelEntry[] {
  const out: PluginPanelEntry[] = [];
  for (let i = 0; i < plugins.length; i++) {
    const plugin = plugins[i];
    if (!plugin.enabled) continue;
    for (let j = 0; j < plugin.views.length; j++) {
      const view = plugin.views[j];
      if (!view.pane) continue;
      out.push({
        id: formatPluginPanelId(plugin.id, view.id),
        pluginId: plugin.id,
        viewId: view.id,
        plugin,
        view,
        needsSetup: plugin.state === 'needs-setup',
      });
    }
  }
  return out;
}

// MARK: - Parsers

function parseBadges(raw: unknown): PluginViewBadge[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginViewBadge[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const text = str(o.text);
    if (text.length === 0) continue;
    out.push({ text, tone: parsePluginViewTone(o.tone) });
  }
  return out;
}

function parseOpenTarget(raw: unknown): PluginViewOpenTarget | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const view = str(o.view);
  if (view.length === 0) return undefined;
  return { view, params: strMap(o.params) };
}

function parseAction(raw: unknown): PluginViewAction | null {
  const o = obj(raw);
  if (o === undefined) return null;
  const id = str(o.id);
  const label = str(o.label);
  if (id.length === 0 || label.length === 0) return null;
  return {
    id,
    label,
    icon: optStr(o.icon),
    description: optStr(o.description),
    primary: o.primary === true,
    destructive: o.destructive === true,
    confirm: optStr(o.confirm),
    disabled: o.disabled === true,
    open: parseOpenTarget(o.open),
  };
}

function parseActions(raw: unknown): PluginViewAction[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginViewAction[] = [];
  for (let i = 0; i < raw.length; i++) {
    const a = parseAction(raw[i]);
    if (a !== null) out.push(a);
  }
  return out;
}

function parseRows(raw: unknown): PluginViewRow[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginViewRow[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const id = str(o.id);
    const title = str(o.title);
    if (id.length === 0 || title.length === 0) continue;
    out.push({
      id,
      title,
      subtitle: optStr(o.subtitle),
      mono: o.mono === true,
      icon: optStr(o.icon),
      badges: parseBadges(o.badges),
      end: optStr(o.end),
      actions: parseActions(o.actions),
    });
  }
  return out;
}

function parseDetailFields(raw: unknown): PluginViewField[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginViewField[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const label = str(o.label);
    if (label.length === 0) continue;
    out.push({
      label,
      value: str(o.value),
      mono: o.mono === true,
    });
  }
  return out;
}

function parseFormFields(raw: unknown): PluginFormField[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginFormField[] = [];
  for (let i = 0; i < raw.length; i++) {
    const o = obj(raw[i]);
    if (o === undefined) continue;
    const key = str(o.key);
    const label = str(o.label);
    if (key.length === 0 || label.length === 0) continue;
    const rawType = str(o.type);
    if (rawType === 'switch') {
      out.push({
        type: 'switch',
        key,
        label,
        description: optStr(o.description),
        boolValue: o.value === true,
        stringValue: '',
        options: [],
        maxLength: 0,
        required: false,
      });
    } else if (rawType === 'choice') {
      const options: PluginFormChoiceOption[] = [];
      if (Array.isArray(o.options)) {
        for (let k = 0; k < o.options.length; k++) {
          const opt = obj(o.options[k]);
          if (opt === undefined) continue;
          const val = str(opt.value);
          const lbl = str(opt.label) || val;
          if (val.length > 0) options.push({ value: val, label: lbl });
        }
      }
      out.push({
        type: 'choice',
        key,
        label,
        description: optStr(o.description),
        boolValue: false,
        stringValue: str(o.value),
        options,
        maxLength: 0,
        required: false,
      });
    } else {
      const maxLen = typeof o.maxLength === 'number' && Number.isFinite(o.maxLength)
        ? Math.max(1, Math.round(o.maxLength))
        : 500;
      out.push({
        type: 'text',
        key,
        label,
        description: optStr(o.description),
        boolValue: false,
        stringValue: str(o.value),
        options: [],
        placeholder: optStr(o.placeholder),
        maxLength: maxLen,
        required: o.required === true,
      });
    }
  }
  return out;
}

export function parsePluginViewError(raw: unknown): PluginViewError | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const rawCode = str(o.code, 'other');
  const code: PluginViewErrorCode =
    rawCode === 'not_found' ||
    rawCode === 'disabled' ||
    rawCode === 'crashed' ||
    rawCode === 'timeout' ||
    rawCode === 'unavailable' ||
    rawCode === 'failed' ||
    rawCode === 'invalid' ||
    rawCode === 'request_failed'
      ? rawCode
      : 'other';
  return { code, rawCode, detail: optStr(o.detail) };
}

export function parsePluginViewContent(raw: unknown): PluginViewContent | undefined {
  const o = obj(raw);
  if (o === undefined) return undefined;
  const kind = str(o.kind);
  const scope = strArray(o.scope);
  if (kind === 'list') {
    const emptyObj = obj(o.empty);
    const empty: PluginViewEmptyState | undefined = emptyObj !== undefined && str(emptyObj.title).length > 0
      ? { title: str(emptyObj.title), description: optStr(emptyObj.description) }
      : undefined;
    return {
      kind: 'list',
      scope,
      actions: parseActions(o.actions),
      rows: parseRows(o.rows),
      truncated: o.truncated === true,
      empty,
    };
  }
  if (kind === 'detail') {
    return {
      kind: 'detail',
      scope,
      actions: parseActions(o.actions),
      title: optStr(o.title),
      subtitle: optStr(o.subtitle),
      icon: optStr(o.icon),
      badges: parseBadges(o.badges),
      fields: parseDetailFields(o.fields),
      body: optStr(o.body),
    };
  }
  if (kind === 'form') {
    const submit = parseAction(o.submit) ?? {
      id: 'submit',
      label: '',
      primary: true,
      destructive: false,
      disabled: false,
    };
    return {
      kind: 'form',
      scope,
      actions: parseActions(o.actions),
      fields: parseFormFields(o.fields),
      submit,
    };
  }
  if (kind === 'actions') {
    return {
      kind: 'actions',
      scope,
      text: optStr(o.text),
      actions: parseActions(o.actions),
    };
  }
  if (kind.length > 0) {
    return { kind: 'unsupported', rawKind: kind, scope };
  }
  return undefined;
}

export function parsePluginViewResult(raw: unknown): PluginViewResult {
  const o = obj(raw);
  if (o === undefined) {
    return { ok: false, error: { code: 'invalid', rawCode: 'invalid' } };
  }
  const ok = o.ok === true;
  return {
    ok,
    view: ok ? parsePluginViewContent(o.view) : undefined,
    error: parsePluginViewError(o.error),
  };
}

export function parsePluginViewActionResult(raw: unknown): PluginViewActionResult {
  const o = obj(raw);
  if (o === undefined) {
    return { ok: false, error: { code: 'invalid', rawCode: 'invalid' } };
  }
  return {
    ok: o.ok === true,
    notice: optStr(o.notice),
    open: parseOpenTarget(o.open),
    error: parsePluginViewError(o.error),
  };
}

/** Parses `plugins.list` response directly to extract plugin view declarations (`pane: true`), icons & setup state. */
export function parseInstalledPluginsWithViews(raw: unknown, locale: string = 'en'): InstalledPluginPanelMeta[] {
  const root = obj(raw);
  const rawList = Array.isArray(raw) ? raw : (root !== undefined && Array.isArray(root.plugins) ? root.plugins : []);
  const out: InstalledPluginPanelMeta[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const p = obj(rawList[i]);
    if (p === undefined) continue;
    const id = str(p.id);
    if (id.length === 0) continue;
    const enabled = p.enabled !== false;
    const contents = obj(p.contents) ?? p;
    const name = str(contents.name, id);
    const rawTitle = contents.title;
    let title = name;
    let titles = strMap(contents.titles);
    if (typeof rawTitle === 'string' && rawTitle.length > 0) {
      title = rawTitle;
    } else if (obj(rawTitle) !== undefined) {
      titles = strMap(rawTitle);
      title = pickLocalizedPluginText(titles, name, locale);
    }
    const icon = optStr(contents.icon);
    const views: PluginViewDecl[] = [];
    const rawViews = contents.views;
    if (Array.isArray(rawViews)) {
      for (let j = 0; j < rawViews.length; j++) {
        const v = obj(rawViews[j]);
        if (v === undefined) continue;
        const vid = str(v.id);
        if (vid.length === 0) continue;
        const vRawTitle = v.title;
        let vTitle = vid;
        let vTitles = strMap(v.titles);
        if (typeof vRawTitle === 'string' && vRawTitle.length > 0) {
          vTitle = vRawTitle;
        } else if (obj(vRawTitle) !== undefined) {
          vTitles = strMap(vRawTitle);
          vTitle = pickLocalizedPluginText(vTitles, vid, locale);
        }
        const vRawDesc = v.description;
        let vDesc: string | undefined;
        let vDescs = strMap(v.descriptions);
        if (typeof vRawDesc === 'string' && vRawDesc.length > 0) {
          vDesc = vRawDesc;
        } else if (obj(vRawDesc) !== undefined) {
          vDescs = strMap(vRawDesc);
          const picked = pickLocalizedPluginText(vDescs, '', locale);
          if (picked.length > 0) vDesc = picked;
        }
        views.push({
          id: vid,
          kind: str(v.kind, 'list'),
          pane: v.pane === true,
          title: vTitle,
          titles: vTitles,
          description: vDesc,
          descriptions: vDescs,
        });
      }
    }

    // Determine missing required settings & setup state
    const valuesObj = obj(p.values) ?? {};
    const secretsSet = new Set<string>(strArray(p.secretsSet));
    const missingRequired: string[] = [];
    if (Array.isArray(contents.settings)) {
      for (let s = 0; s < contents.settings.length; s++) {
        const setting = obj(contents.settings[s]);
        if (setting === undefined || setting.required !== true) continue;
        const key = str(setting.key);
        if (key.length === 0) continue;
        const isSecret = setting.secret === true || setting.type === 'secret';
        let hasValue = false;
        if (isSecret) {
          hasValue = secretsSet.has(key);
        } else {
          const val = valuesObj[key];
          hasValue = typeof val === 'string' ? val.trim().length > 0 : val !== undefined && val !== null;
        }
        if (!hasValue) {
          const sTitle = typeof setting.title === 'string'
            ? setting.title
            : pickLocalizedPluginText(strMap(setting.titles ?? setting.title), str(setting.label, key), locale);
          missingRequired.push(sTitle);
        }
      }
    }

    const rawState = str(p.state);
    let state: PluginPanelState = 'ready';
    if (!enabled || rawState === 'disabled') {
      state = 'disabled';
    } else if (rawState === 'needs-setup' || rawState === 'needsSetup' || missingRequired.length > 0) {
      state = 'needs-setup';
    } else if (rawState === 'error' || rawState === 'crashed') {
      state = 'error';
    }

    out.push({
      id,
      enabled,
      state,
      name,
      title,
      titles,
      icon,
      views,
      missingRequiredSettings: missingRequired,
    });
  }
  return out;
}

// MARK: - Wire Request Builders

export function buildPluginViewDataParams(
  pluginId: string,
  viewId: string,
  params?: Record<string, string>,
): Object {
  const out: WireObject = { pluginId, viewId };
  if (params !== undefined && Object.keys(params).length > 0) {
    out.params = params;
  }
  return out;
}

export function buildPluginViewActionParams(
  pluginId: string,
  viewId: string,
  action: string,
  params?: Record<string, string>,
  row?: string,
  values?: Record<string, PluginFormValue>,
): Object {
  const out: WireObject = { pluginId, viewId, action };
  if (params !== undefined && Object.keys(params).length > 0) {
    out.params = params;
  }
  if (row !== undefined && row.length > 0) {
    out.row = row;
  }
  if (values !== undefined) {
    const keys = Object.keys(values);
    if (keys.length > 0) {
      const encoded: Record<string, boolean | string> = {};
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const v = values[k];
        encoded[k] = v.kind === 'bool' ? (v.boolValue === true) : (v.stringValue ?? '');
      }
      out.values = encoded;
    }
  }
  return out;
}

// MARK: - Format-1 Icon Name Mapper (strictly mapped to YuyuIconData / SessionIconData keys)

export function pluginViewIconKey(name: string | undefined): string | null {
  if (name === undefined || name.length === 0) return null;
  switch (name) {
    case 'alert': return 'alert';
    case 'bell': return 'bell';
    case 'branch': return 'branch';
    case 'bug': return 'bug';
    case 'calendar': return 'calendar';
    case 'chart': return 'usage';
    case 'check': return 'check';
    case 'clock': return 'clock';
    case 'code': return 'terminal';
    case 'comment': return 'chat';
    case 'database': return 'database';
    case 'file': return 'file';
    case 'flag': return 'pin';
    case 'folder': return 'folder';
    case 'globe': return 'globe';
    case 'info': return 'info';
    case 'link': return 'link';
    case 'list': return 'task-daily';
    case 'lock': return 'lock';
    case 'mail': return 'chat';
    case 'play': return 'play';
    case 'plus': return 'plus';
    case 'pull-request': return 'pr';
    case 'reload': return 'refresh';
    case 'rocket': return 'sparkles';
    case 'search': return 'search';
    case 'settings': return 'settings';
    case 'sparkles': return 'sparkles';
    case 'star': return 'star';
    case 'tag': return 'layers';
    case 'tool': return 'wrench';
    case 'trash': return 'trash';
    case 'user': return 'user';
    default: return null;
  }
}

// MARK: - Per-Host Opened Plugin Panels Store

const openedPanelIdsByHost: Map<string, Set<string>> = new Map();

export function getOpenedPluginPanelIds(hostId: string, available: PluginPanelEntry[]): Set<string> {
  const stored = openedPanelIdsByHost.get(hostId);
  if (stored !== undefined) {
    return new Set<string>(stored);
  }
  const defaults = new Set<string>();
  for (let i = 0; i < available.length; i++) {
    if (!available[i].needsSetup) {
      defaults.add(available[i].id);
    }
  }
  return defaults;
}

export function getOpenedPluginPanelEntries(hostId: string, available: PluginPanelEntry[]): PluginPanelEntry[] {
  const ids = getOpenedPluginPanelIds(hostId, available);
  return available.filter((e: PluginPanelEntry): boolean => ids.has(e.id));
}

export function markPluginPanelOpened(hostId: string, panelId: string, available: PluginPanelEntry[]): void {
  const next = getOpenedPluginPanelIds(hostId, available);
  next.add(panelId);
  openedPanelIdsByHost.set(hostId, next);
}

export function removeOpenedPluginPanel(hostId: string, panelId: string, available: PluginPanelEntry[]): void {
  const next = getOpenedPluginPanelIds(hostId, available);
  next.delete(panelId);
  openedPanelIdsByHost.set(hostId, next);
}

// MARK: - Plugin links in replies

export interface PluginLinkDecl {
  id: string;
  patterns: string[];
}

interface PluginLinkSource {
  pluginId: string;
  title: string;
  links: PluginLinkDecl[];
}

export interface PluginLinkTarget {
  pluginId: string;
  title: string;
  link: string;
  url: string;
}

export interface PluginLinkCard {
  title: string;
  subtitle: string;
  body: string;
  badges: PluginViewBadge[];
  fields: PluginViewField[];
}

export interface PluginLinkResult {
  card?: PluginLinkCard;
  error?: string;
}

// Keep in sync with networkDomain and parseLinkPattern in the host.
const LINK_DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function linkParts(path: string): string[] {
  const parts = path.length > 1 ? path.slice(1).split('/') : [];
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

function validLinkPattern(pattern: string): boolean {
  if (pattern.length > 200 || !pattern.startsWith('https://') || /[?#\s\\]/.test(pattern)) return false;
  const slash = pattern.indexOf('/', 8);
  const domain = pattern.slice(8, slash < 0 ? pattern.length : slash).toLowerCase();
  if (!LINK_DOMAIN.test(domain.startsWith('*.') ? domain.slice(2) : domain)) return false;
  const parts = slash < 0 ? [] : linkParts(pattern.slice(slash));
  if (parts.length > 12) return false;
  const names = new Set<string>();
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === '**') return i === parts.length - 1;
    if (part === '*') continue;
    if (/^\{[a-z][a-zA-Z0-9_]{0,31}\}$/.test(part)) {
      if (names.has(part) || names.size >= 8) return false;
      names.add(part);
    } else if (part === '.' || part === '..' || !/^[A-Za-z0-9._~%:@!$&'()+,;=-]{1,100}$/.test(part)) {
      return false;
    }
  }
  return true;
}

export function parsePluginLinks(raw: Object[]): PluginLinkDecl[] {
  const links: PluginLinkDecl[] = [];
  for (const value of raw) {
    const row = obj(value);
    const id = str(row?.id);
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(id)) continue;
    const patterns = strArray(row?.patterns).filter(validLinkPattern);
    if (patterns.length > 0) links.push({ id, patterns });
  }
  return links;
}

function matchesPluginPattern(pattern: string, host: string, path: string[]): boolean {
  const slash = pattern.indexOf('/', 8);
  const domain = pattern.slice(8, slash < 0 ? pattern.length : slash).toLowerCase();
  if (domain.startsWith('*.') ? !host.endsWith(domain.slice(1)) : host !== domain) return false;
  const parts = slash < 0 ? [] : linkParts(pattern.slice(slash));
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === '**') return true;
    if (!path[i] || (part !== '*' && !part.startsWith('{') && part !== path[i])) return false;
  }
  return path.length === parts.length;
}

export function matchPluginLink(sources: PluginLinkSource[], url: string): PluginLinkTarget | undefined {
  if (url.length > 2048) return undefined;
  // Never strip credentials or a non-default port to make an authority match.
  const match = /^https:\/\/([a-z0-9.-]+)(?::443)?(\/[^?#]*)?(?:[?#].*)?$/i.exec(url);
  if (!match || /[\s\\\x00-\x1f]/.test(url)) return undefined;
  const host = match[1].toLowerCase();
  if (!LINK_DOMAIN.test(host)) return undefined;
  const path = linkParts(match[2] ?? '');
  if (path.some((part: string): boolean => /^(?:\.|%2e){1,2}$/i.test(part))) return undefined;
  for (const source of sources) {
    for (const link of source.links) {
      if (link.patterns.some((rule: string): boolean => validLinkPattern(rule) && matchesPluginPattern(rule, host, path))) {
        return { pluginId: source.pluginId, title: source.title, link: link.id, url };
      }
    }
  }
  return undefined;
}

const LINK_CARD_TITLE_MAX: number = 200;
const LINK_CARD_SUBTITLE_MAX: number = 300;
const LINK_CARD_BODY_MAX: number = 400;
const LINK_CARD_BADGES_MAX: number = 4;
const LINK_CARD_BADGE_MAX: number = 40;
const LINK_CARD_FIELDS_MAX: number = 4;
const LINK_CARD_FIELD_LABEL_MAX: number = 80;
const LINK_CARD_FIELD_VALUE_MAX: number = 200;

function clipCardText(raw: unknown, max: number): string {
  return str(raw).trim().slice(0, max).trim();
}

export function parsePluginLinkResult(raw: Object | null): PluginLinkResult {
  const result = obj(raw);
  if (result?.ok === false) return { error: str(obj(result.error)?.code) || 'invalid' };
  const card = obj(result?.card);
  const title = clipCardText(card?.title, LINK_CARD_TITLE_MAX);
  if (result?.ok !== true || !card || !title) return { error: 'invalid' };
  const badges: PluginViewBadge[] = [];
  for (const badge of parseBadges(card.badges)) {
    const text = clipCardText(badge.text, LINK_CARD_BADGE_MAX);
    if (text.length === 0) continue;
    badges.push({ text, tone: badge.tone });
    if (badges.length >= LINK_CARD_BADGES_MAX) break;
  }
  const fields: PluginViewField[] = [];
  for (const field of parseDetailFields(card.fields)) {
    const label = clipCardText(field.label, LINK_CARD_FIELD_LABEL_MAX);
    const value = clipCardText(field.value, LINK_CARD_FIELD_VALUE_MAX);
    if (label.length === 0 || value.length === 0) continue;
    fields.push({ label, value, mono: field.mono });
    if (fields.length >= LINK_CARD_FIELDS_MAX) break;
  }
  return { card: {
    title,
    subtitle: clipCardText(card.subtitle, LINK_CARD_SUBTITLE_MAX),
    body: clipCardText(card.body, LINK_CARD_BODY_MAX),
    badges,
    fields,
  } };
}
