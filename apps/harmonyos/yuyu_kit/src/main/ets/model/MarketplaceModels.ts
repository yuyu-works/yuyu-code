
import { mcpCheckFailure } from './McpLibraryModels';
import type { McpCheck } from './McpLibraryModels';
import type { HostSummary } from './DomainModels';
import { YUYU_CHINESE_NAME, YUYU_MARKET_PUBLISHER, YUYU_NAME } from '../yuyu/YuyuBrand';

export type MarketplaceSpace = 'discover' | 'installed' | 'published';

export type MarketplaceCategory = 'all' | 'plugin' | 'skill' | 'mcp' | 'workflow' | 'theme';

export type MarketplaceItemKind = 'plugin' | 'skill' | 'mcp' | 'workflow' | 'theme';

export type MarketThemePart =
  | 'colors'
  | 'fonts'
  | 'shape'
  | 'type'
  | 'density'
  | 'components'
  | 'background'
  | 'icons'
  | 'sounds'
  | 'code'
  | 'css';

export const MARKET_THEME_PARTS: ReadonlyArray<MarketThemePart> = [
  'colors',
  'fonts',
  'shape',
  'type',
  'density',
  'components',
  'background',
  'icons',
  'sounds',
  'code',
  'css',
];

export interface MarketThemePreviewImage {
  url: string;
  sha256: string | null;
  type: string | null;
}

export interface MarketThemeSummary {
  modes: ('light' | 'dark')[];
  previewLight: Record<string, string>;
  previewDark: Record<string, string>;
  image: MarketThemePreviewImage | null;
  parts: MarketThemePart[];
  contrastLight: number;
  contrastDark: number;
  css: boolean;
}

export type MarketplaceTrustLevel = 'official' | 'verified' | 'community';

export type MarketplaceActionVerb = 'install' | 'connect' | 'setup' | 'installed';

export type MarketplaceInstalledStatus =
  | 'ready'
  | 'running'
  | 'needs_setup'
  | 'needs_sign_in'
  | 'needs_review'
  | 'update_available'
  | 'error'
  | 'off'
  | 'external';

export type MarketplaceReviewStatus =
  | 'published'
  | 'in_review'
  | 'not_approved'
  | 'only_me'
  | 'unlisted'
  | 'taken_down';

export type MarketplaceVisibility = 'public' | 'private' | 'unlisted';

export interface MarketplaceLocalizedCopy {
  name?: string;
  description?: string;
}

/** One structured group of items a plugin or listing adds. */
export interface MarketplaceAddsGroup {
  label: string;
  items: string[];
}

/** One published version entry from `market.published`. */
export interface MarketplacePublishedVersion {
  version: string;
  notes: string;
  status: string;
  bytes: number;
  files: number;
  checks: MarketplaceVersionCheck[];
  agent: string | null;
  session: string | null;
  refusalReason: string | null;
  refusalAt: string | null;
  publishedAt: string;
}

/** One automated check result stored on a published version. */
export interface MarketplaceVersionCheck {
  check: string;
  target: string | null;
  result: 'passed' | 'skipped';
  note: string | null;
}

export interface MarketplaceDiscoverItem {
  id: string;
  kind: MarketplaceItemKind;
  source: 'community' | 'skills-catalog' | 'mcp-registry';
  name: string;
  description: string;
  publisher: string;
  slug: string;
  official: boolean;
  trust: MarketplaceTrustLevel;
  version: string | null;
  installs: number | null;
  updatedAt: string;
  visibility: MarketplaceVisibility;
  iconDataUrl: string | null;
  locales: Record<string, MarketplaceLocalizedCopy>;
  steps: string[];
  waits: string[];
  addsSummary: string[];
  platformHint: string | null;
  actionVerb: MarketplaceActionVerb;
  installed: boolean;
  repositoryUrl: string | null;
  websiteUrl: string | null;
  license: string | null;
  allowedTools: string[];
  runsHint: string | null;
  category?: string | null;
  brand?: string | null;
  sectionId?: string | null;
  specType?: 'http' | 'sse' | 'stdio' | null;
  oauthFlow?: 'browser' | 'device' | null;
  hasInputs?: boolean;
  specRaw?: Object | null;
  addsGroups?: MarketplaceAddsGroup[];
  themeSummary?: MarketThemeSummary | null;
  themeImageDataUrl?: string | null;
}

export interface MarketplaceCommunityDirectoryResult {
  signedIn: boolean;
  items: MarketplaceDiscoverItem[];
  yours: MarketplaceDiscoverItem[];
  next: string | null;
  error: string | null;
}

export type MarketplaceAttentionKind =
  | 'sign_in_expired'
  | 'connection_error'
  | 'tools_changed'
  | 'found_elsewhere'
  | 'script_disabled'
  | 'needs_setup'
  | 'keys_held'
  | 'update_needs_approval'
  | 'needs_approval';

export interface MarketplaceInstalledItem {
  id: string;
  kind: MarketplaceItemKind;
  name: string;
  description: string;
  sourceLabel: string;
  publisher: string;
  version: string | null;
  enabled: boolean;
  builtIn: boolean;
  external: boolean;
  status: MarketplaceInstalledStatus;
  statusDetail: string | null;
  /** The installed snapshot survives language changes. Host messages have no translation. */
  mcpFailureZh?: string;
  needsAttention: boolean;
  attentionReason: string | null;
  attentionKind?: MarketplaceAttentionKind;
  iconDataUrl: string | null;
  locales: Record<string, MarketplaceLocalizedCopy>;
  toolCount: number | null;
  stepCount: number | null;
  updateVersion: string | null;
  listingId: string | null;
  origin: string | null;
  agents?: 'all' | string[];
  isProblem?: boolean;
  hasUpdate?: boolean;
  availableUpdateRevision?: string;
  changedToolsCount?: number;
}

export interface MarketplaceCategoryCounts {
  all: number;
  plugin: number;
  skill: number;
  mcp: number;
  workflow: number;
  theme: number;
}

export interface MarketplaceAttentionCounts {
  pluginSetup: number;
  pluginUpdate: number;
  pluginError: number;
  mcpAuth: number;
  mcpKeys: number;
  mcpToolsChanged: number;
  mcpError: number;
  mcpFound: number;
  skillFound: number;
  workflowApproval: number;
  updatesAvailable: number;
}

// A null check list means the entire request failed. Otherwise only the listed IDs need a retry.
interface InstalledReadIssues {
  plugins: boolean;
  ownPlugins: boolean;
  skills: string[] | null;
  community: string[] | null;
}

export interface MarketplaceInstalledSummary {
  unread?: InstalledReadIssues;
  items: MarketplaceInstalledItem[];
  attentionCount: number;
  problemCount: number;
  attentionCounts: MarketplaceAttentionCounts;
  installedListingIds: string[];
  installedFingerprints: string[];
  counts: MarketplaceCategoryCounts;
}

export interface MarketplacePublishedItem {
  id: string;
  kind: MarketplaceItemKind;
  name: string;
  description: string;
  handle: string;
  slug: string;
  official: boolean;
  visibility: MarketplaceVisibility;
  reviewStatus: MarketplaceReviewStatus;
  reviewDetail: string | null;
  currentVersion: string | null;
  latestVersion: string | null;
  installsTotal: number;
  installsWeek: number;
  updatedAt: string;
  iconDataUrl: string | null;
  locales: Record<string, MarketplaceLocalizedCopy>;
  isDraft: boolean;
  about?: string;
  installsDays?: number[];
  versions?: MarketplacePublishedVersion[];
  draftId?: string | null;
  draftPath?: string | null;
  draftSessionId?: string | null;
  draftSessionTitle?: string | null;
  draftAgentId?: string | null;
  originPath?: string | null;
  originSessions?: Record<string, string>;
  installable?: boolean;
}

export interface MarketplaceAccount {
  name: string | null;
  email: string;
  publishing: boolean;
}

export function marketplaceAccount(raw: Object | null | undefined): MarketplaceAccount | null {
  const rec = asRecord(asRecord(raw)?.['account']);
  if (rec === null || typeof rec['email'] !== 'string') return null;
  const name = asOptionalString(rec['name']);
  const email = rec['email'].trim();
  if (!name && !email) return null;
  return { name, email, publishing: rec['publishing'] === true };
}

export function sameMarketplaceAccount(a: MarketplaceAccount | null, b: MarketplaceAccount | null): boolean {
  if (a === null || b === null) return false;
  if (!a.email || !b.email) return a.email === b.email && a.name === b.name;
  return a.email.toLowerCase() === b.email.toLowerCase();
}

export interface MarketplacePublishedResult {
  account: MarketplaceAccount | null;
  signedIn: boolean;
  accountName: string | null;
  accountEmail: string | null;
  publisherHandle: string | null;
  publisherSince: string | null;
  storageBytes: number;
  storageLimit: number;
  items: MarketplacePublishedItem[];
  drafts: MarketplacePublishedItem[];
  error: string | null;
}

export interface MarketplaceLocalizedText {
  title: string;
  description: string;
}

export interface MarketplaceInstalledRawSources {
  unread?: InstalledReadIssues;
  ownPlugins?: Object | null;
  skillUpdates?: Object | null;
  mcpStatus?: Object | null;
  settings?: Object | null;
  plugins?: Object | null;
  skills?: Object | null;
  workflows?: Object | null;
  communityInstalled?: Object | null;
  connections?: Object | null;
  mcpChecks?: Object | null;
  mcpKeys?: Object | null;
  mcpDiscovery?: Object | null;
  mcpToolChanges?: Object | null;
  themes?: Object | null;
}

export interface StandingEntry {
  state: string;
  current: string | null;
}

interface McpSpecSummary {
  verb: MarketplaceActionVerb;
  runsHint: string | null;
  specType: 'http' | 'sse' | 'stdio' | null;
  oauthFlow: 'browser' | 'device' | null;
  hasInputs: boolean;
}

interface PublishedReviewState {
  status: MarketplaceReviewStatus;
  detail: string | null;
  latestVersion: string | null;
}

const DISPLAY_TITLE_CASED: Record<string, string> = {
  ai: 'AI',
  api: 'API',
  aws: 'AWS',
  claude: 'Claude',
  codex: 'Codex',
  css: 'CSS',
  docx: 'DOCX',
  github: 'GitHub',
  gitlab: 'GitLab',
  html: 'HTML',
  ios: 'iOS',
  json: 'JSON',
  lsp: 'LSP',
  mcp: 'MCP',
  md: 'MD',
  pdf: 'PDF',
  pptx: 'PPTX',
  pr: 'PR',
  sdk: 'SDK',
  sql: 'SQL',
  ui: 'UI',
  url: 'URL',
  xlsx: 'XLSX',
};

const OFFICIAL_SKILL_PUBLISHERS: ReadonlyArray<string> = [
  'anthropic',
  'openai',
  'vercel labs',
  'vercel-labs',
  'cloudflare',
  'supabase',
  'prisma',
  'expo',
  'yuyu',
  YUYU_MARKET_PUBLISHER,
  'kettu',
  'kettu-labs',
];

export const MARKETPLACE_SPACES: ReadonlyArray<MarketplaceSpace> = ['discover', 'installed', 'published'];

export const MARKETPLACE_CATEGORIES: ReadonlyArray<MarketplaceCategory> = [
  'all',
  'plugin',
  'skill',
  'mcp',
  'workflow',
  'theme',
];

// ============================================================================
// ============================================================================

type WireRecord = Record<string, unknown>;

function asRecord(value: unknown): WireRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as WireRecord
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asStringArray(value: unknown): string[] {
  const raw = asArray(value);
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const text = asTrimmedString(raw[i]);
    if (text.length > 0) out.push(text);
  }
  return out;
}

function asSafeIconDataUrl(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('data:image/')) return trimmed;
    return null;
  }
  const rec = asRecord(value);
  if (rec !== null) {
    const dataUrl = asTrimmedString(rec['dataUrl']) || asTrimmedString(rec['data']) || asTrimmedString(rec['url']);
    if (dataUrl.startsWith('data:image/')) return dataUrl;
  }
  return null;
}

export function formatMarketplaceDisplayTitle(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) return '';
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(trimmed)) return trimmed;
  const parts = trimmed.split(/[-_]+/);
  const words: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const word = parts[i];
    if (word.length === 0) continue;
    const cased = DISPLAY_TITLE_CASED[word];
    if (cased !== undefined) {
      words.push(cased);
    } else if (words.length === 0) {
      words.push(word.charAt(0).toUpperCase() + word.substring(1));
    } else {
      words.push(word);
    }
  }
  return words.length > 0 ? words.join(' ') : trimmed;
}

export function normalizeMarketplaceKind(rawKind: unknown): MarketplaceItemKind {
  const lower = asTrimmedString(rawKind).toLowerCase();
  if (lower === 'plugin' || lower === 'agent-plugin' || lower === 'plugins' || lower === 'kettu-plugin') {
    return 'plugin';
  }
  if (lower === 'skill' || lower === 'skills') {
    return 'skill';
  }
  if (lower === 'mcp' || lower === 'mcp-server' || lower === 'mcp_server' || lower === 'server') {
    return 'mcp';
  }
  if (lower === 'workflow' || lower === 'workflows') {
    return 'workflow';
  }
  if (lower === 'theme' || lower === 'themes') {
    return 'theme';
  }
  return 'plugin';
}

function parsePreviewTokenMap(raw: unknown): Record<string, string> {
  const rec = asRecord(raw);
  const out: Record<string, string> = {};
  if (rec === null) return out;
  const keys = Object.keys(rec);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = asTrimmedString(rec[k]);
    if (v.length > 0) out[k] = v;
  }
  return out;
}

/** Decodes `MarketThemeSummary` from a Marketplace listing without downloading the package. */
export function parseMarketThemeSummary(raw: unknown): MarketThemeSummary | null {
  const rec = asRecord(raw);
  if (rec === null) return null;

  const rawModes = asArray(rec['modes']);
  const modes: ('light' | 'dark')[] = [];
  for (let i = 0; i < rawModes.length; i++) {
    const m = asTrimmedString(rawModes[i]).toLowerCase();
    if ((m === 'light' || m === 'dark') && modes.indexOf(m) < 0) {
      modes.push(m);
    }
  }

  const previewRec = asRecord(rec['preview']);
  const previewLight = previewRec !== null ? parsePreviewTokenMap(previewRec['light']) : {};
  const previewDark = previewRec !== null ? parsePreviewTokenMap(previewRec['dark']) : {};

  if (modes.length === 0) {
    if (Object.keys(previewLight).length > 0) modes.push('light');
    if (Object.keys(previewDark).length > 0) modes.push('dark');
    if (modes.length === 0) {
      modes.push('light');
      modes.push('dark');
    }
  }

  let image: MarketThemePreviewImage | null = null;
  const imgRec = asRecord(rec['image']);
  if (imgRec !== null) {
    const url = asTrimmedString(imgRec['url']);
    if (url.length > 0) {
      image = {
        url,
        sha256: asOptionalString(imgRec['sha256']),
        type: asOptionalString(imgRec['type']),
      };
    }
  }

  const rawParts = asArray(rec['parts']);
  const parts: MarketThemePart[] = [];
  for (let i = 0; i < rawParts.length; i++) {
    const p = asTrimmedString(rawParts[i]).toLowerCase();
    for (let j = 0; j < MARKET_THEME_PARTS.length; j++) {
      if (MARKET_THEME_PARTS[j] === p && parts.indexOf(MARKET_THEME_PARTS[j]) < 0) {
        parts.push(MARKET_THEME_PARTS[j]);
        break;
      }
    }
  }

  const contrastRec = asRecord(rec['contrast']);
  const cLight = contrastRec !== null ? (asFiniteNumber(contrastRec['light']) ?? 0) : 0;
  const cDark = contrastRec !== null ? (asFiniteNumber(contrastRec['dark']) ?? 0) : 0;
  const css = rec['css'] === true || parts.indexOf('css') >= 0;

  return {
    modes,
    previewLight,
    previewDark,
    image,
    parts,
    contrastLight: Math.max(0, Math.round(cLight)),
    contrastDark: Math.max(0, Math.round(cDark)),
    css,
  };
}

/** Returns the pinned mode for a single-mode Marketplace theme summary, or null if dual-mode. */
export function marketThemePinnedMode(summary: MarketThemeSummary | null | undefined): 'light' | 'dark' | null {
  if (summary === null || summary === undefined) return null;
  if (summary.modes.length === 1) return summary.modes[0];
  return null;
}

/** Returns preview token colors for `mode`, falling back to the single available mode if pinned. */
export function marketThemePreviewColors(
  summary: MarketThemeSummary | null | undefined,
  mode: 'light' | 'dark',
): Record<string, string> {
  if (summary === null || summary === undefined) return {};
  if (mode === 'light') {
    return Object.keys(summary.previewLight).length > 0 ? summary.previewLight : summary.previewDark;
  }
  return Object.keys(summary.previewDark).length > 0 ? summary.previewDark : summary.previewLight;
}

/** Returns the total failing contrast pair count across modes for amber warning badges. */
export function marketThemeTotalContrastIssues(summary: MarketThemeSummary | null | undefined): number {
  if (summary === null || summary === undefined) return 0;
  return summary.contrastLight + summary.contrastDark;
}

function normalizeVisibility(raw: unknown): MarketplaceVisibility {
  const lower = asTrimmedString(raw).toLowerCase();
  if (lower === 'private' || lower === 'only_me' || lower === 'only-me') return 'private';
  if (lower === 'unlisted') return 'unlisted';
  return 'public';
}

export function parseMarketplaceLocales(raw: Object | null | undefined): Record<string, MarketplaceLocalizedCopy> {
  const rec = asRecord(raw);
  const out: Record<string, MarketplaceLocalizedCopy> = {};
  if (rec === null) return out;

  const localesObj = asRecord(rec['locales']);
  if (localesObj !== null) {
    const keys = Object.keys(localesObj);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const entry = asRecord(localesObj[key]);
      if (entry === null) continue;
      const name = asOptionalString(entry['name']) ?? asOptionalString(entry['title']);
      const description = asOptionalString(entry['description']) ?? asOptionalString(entry['summary']);
      if (name === null && description === null) continue;
      const copy: MarketplaceLocalizedCopy = {};
      if (name !== null) copy.name = name;
      if (description !== null) copy.description = description;
      out[key] = copy;
    }
  }

  const nameZh = asOptionalString(rec['nameZh']);
  const descZh = asOptionalString(rec['descriptionZh']);
  if ((nameZh !== null || descZh !== null) && out['zh-CN'] === undefined && out['zh'] === undefined) {
    const zhCopy: MarketplaceLocalizedCopy = {};
    if (nameZh !== null) zhCopy.name = nameZh;
    if (descZh !== null) zhCopy.description = descZh;
    out['zh-CN'] = zhCopy;
  }

  return out;
}

interface LocaleTagParts {
  normalized: string;
  language: string;
  script: string | null;
  region: string | null;
}

interface LocaleCandidate<T> {
  rawKey: string;
  parts: LocaleTagParts;
  value: T;
}

function isAsciiLetters(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (!((code >= 65 && code <= 90) || (code >= 97 && code <= 122))) return false;
  }
  return true;
}

function isAsciiDigits(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  return true;
}

function parseLocaleTag(raw: string | null | undefined): LocaleTagParts | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim().replace(/_/g, '-');
  if (trimmed.length === 0) return null;
  const rawSegments = trimmed.split('-');
  const segments: string[] = [];
  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i].trim().toLowerCase();
    if (seg.length > 0) segments.push(seg);
  }
  if (segments.length === 0 || !isAsciiLetters(segments[0])) return null;
  const language = segments[0];
  let script: string | null = null;
  let region: string | null = null;
  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i];
    if (script === null && seg.length === 4 && isAsciiLetters(seg)) {
      script = seg;
    } else if (
      region === null &&
      ((seg.length === 2 && isAsciiLetters(seg)) || (seg.length === 3 && isAsciiDigits(seg)))
    ) {
      region = seg;
    }
  }
  if (script === null) {
    if (language === 'zh') {
      script = (region === 'tw' || region === 'hk' || region === 'mo') ? 'hant' : 'hans';
    } else if (language === 'en') {
      script = 'latn';
    }
  }
  return {
    normalized: segments.join('-'),
    language,
    script,
    region,
  };
}

function closestLocaleCandidate<T>(
  candidates: ReadonlyArray<LocaleCandidate<T>>,
  wanted: LocaleTagParts,
): LocaleCandidate<T> | null {
  let best: LocaleCandidate<T> | null = null;
  let bestRank = 999;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (candidate.parts.language !== wanted.language) continue;
    const scriptPenalty = candidate.parts.script === wanted.script ? 0 : 4;
    const regionPenalty = candidate.parts.region === null ? 0 : (candidate.parts.region === 'us' ? 1 : 2);
    const rank = scriptPenalty + regionPenalty;
    if (
      best === null ||
      rank < bestRank ||
      (rank === bestRank && (
        candidate.parts.normalized < best.parts.normalized ||
        (candidate.parts.normalized === best.parts.normalized && candidate.rawKey < best.rawKey)
      ))
    ) {
      best = candidate;
      bestRank = rank;
    }
  }
  return best;
}

/**
 * Picks a locale entry in the desktop `pickLocalized` fallback order:
 * exact tag (case/underscore-insensitive) -> same language (same script first) -> optional English -> null.
 */
export function pickLocaleEntry<T>(
  locales: Record<string, T> | null | undefined,
  language: string | undefined,
  fallbackToEnglish: boolean = true,
): T | null {
  if (locales === null || locales === undefined || language === undefined) return null;
  const wanted = parseLocaleTag(language);
  if (wanted === null) return null;
  const keys = Object.keys(locales);
  if (keys.length === 0) return null;

  const trimmed = language.trim();
  const candidates: LocaleCandidate<T>[] = [];
  for (let i = 0; i < keys.length; i++) {
    const rawKey = keys[i];
    const value = locales[rawKey];
    if (value === undefined || value === null) continue;
    const parts = parseLocaleTag(rawKey);
    if (parts === null) continue;
    candidates.push({ rawKey, parts, value });
  }
  if (candidates.length === 0) return null;

  let exact: LocaleCandidate<T> | null = null;
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (candidate.parts.normalized !== wanted.normalized) continue;
    if (candidate.rawKey === trimmed) return candidate.value;
    if (exact === null || candidate.rawKey < exact.rawKey) {
      exact = candidate;
    }
  }
  if (exact !== null) return exact.value;

  const sameLanguage = closestLocaleCandidate<T>(candidates, wanted);
  if (sameLanguage !== null) return sameLanguage.value;

  if (fallbackToEnglish && wanted.language !== 'en') {
    const english = closestLocaleCandidate<T>(candidates, {
      normalized: 'en',
      language: 'en',
      script: 'latn',
      region: null,
    });
    if (english !== null) return english.value;
  }
  return null;
}

export function resolveMarketplaceLocalizedText(
  name: string,
  description: string,
  locales: Record<string, MarketplaceLocalizedCopy>,
  language: string,
): MarketplaceLocalizedText {
  const picked = pickLocaleEntry(locales, language, false);
  const localizedName = picked !== null && picked.name !== undefined && picked.name.trim().length > 0
    ? picked.name.trim()
    : name;
  const localizedDesc = picked !== null && picked.description !== undefined && picked.description.trim().length > 0
    ? picked.description.trim()
    : description;
  return {
    title: localizedName,
    description: localizedDesc,
  };
}

export function isMarketplaceHostOnline(host: HostSummary | undefined): boolean {
  if (host === undefined) return false;
  const signal = host.signal ?? (host.connection !== 'offline' ? 'connected' : 'offline');
  return signal === 'connected';
}

export function resolveMarketplaceHostId(
  hosts: ReadonlyArray<HostSummary>,
  preferredHostId: string,
): string {
  if (hosts.length === 0) return '';
  if (preferredHostId.length > 0) {
    for (let i = 0; i < hosts.length; i++) {
      if (hosts[i].id === preferredHostId) return hosts[i].id;
    }
  }
  for (let i = 0; i < hosts.length; i++) {
    if (isMarketplaceHostOnline(hosts[i])) return hosts[i].id;
  }
  return hosts[0].id;
}

function parseSemverParts(version: string): number[] | null {
  const clean = version.trim().replace(/^v/i, '');
  const main = clean.split('-')[0];
  const segments = main.split('.');
  if (segments.length < 3) return null;
  const major = Number(segments[0]);
  const minor = Number(segments[1]);
  const patch = Number(segments[2]);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null;
  return [major, minor, patch];
}

export function compareMarketplaceVersions(a: string, b: string): number {
  const left = a.trim().split('+')[0];
  const right = b.trim().split('+')[0];
  const pa = parseSemverParts(left);
  const pb = parseSemverParts(right);
  if (pa === null || pb === null) return a.localeCompare(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  const aDash = left.indexOf('-');
  const bDash = right.indexOf('-');
  if (aDash < 0 || bDash < 0) return aDash === bDash ? 0 : (aDash < 0 ? 1 : -1);
  const aPre = left.substring(aDash + 1).split('.');
  const bPre = right.substring(bDash + 1).split('.');
  for (let i = 0; i < Math.min(aPre.length, bPre.length); i++) {
    const x = aPre[i];
    const y = bPre[i];
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    // Numeric identifiers have no leading zeroes and may exceed Number's precision.
    if (xNumeric && x.length !== y.length) return x.length - y.length;
    return x < y ? -1 : 1;
  }
  return aPre.length - bPre.length;
}

export function normalizeMarketplaceFingerprint(raw: string): string {
  return raw.trim().toLowerCase().replace(/\/+$/, '');
}

function inspectMcpSpec(specObj: WireRecord | null): McpSpecSummary {
  if (specObj === null) {
    return { verb: 'install', runsHint: null, specType: null, oauthFlow: null, hasInputs: false };
  }
  const type = asTrimmedString(specObj['type']).toLowerCase();
  if (type === 'http' || type === 'sse') {
    const url = asOptionalString(specObj['url']);
    const oauth = asRecord(specObj['oauth']);
    const rawFlow = oauth !== null ? asTrimmedString(oauth['flow']).toLowerCase() : '';
    const oauthFlow: 'browser' | 'device' | null = oauth !== null
      ? (rawFlow === 'device' ? 'device' : 'browser')
      : null;
    const headers = asArray(specObj['headers']);
    let hasInputs = false;
    for (let i = 0; i < headers.length; i++) {
      const h = asRecord(headers[i]);
      if (h !== null && h['input'] === true) {
        hasInputs = true;
        break;
      }
    }
    const specType: 'http' | 'sse' = type === 'sse' ? 'sse' : 'http';
    if (oauthFlow !== null) {
      return { verb: 'connect', runsHint: url, specType, oauthFlow, hasInputs };
    }
    if (hasInputs) {
      return { verb: 'setup', runsHint: url, specType, oauthFlow: null, hasInputs: true };
    }
    return { verb: 'install', runsHint: url, specType, oauthFlow: null, hasInputs: false };
  }
  if (type === 'stdio') {
    const command = asTrimmedString(specObj['command']);
    const args = asStringArray(specObj['args']);
    const runs = command.length > 0
      ? (args.length > 0 ? `${command} ${args.join(' ')}` : command)
      : null;
    const env = asArray(specObj['env']);
    let hasInputs = false;
    for (let i = 0; i < env.length; i++) {
      const e = asRecord(env[i]);
      if (e !== null && e['input'] === true) {
        hasInputs = true;
        break;
      }
    }
    if (hasInputs) {
      return { verb: 'setup', runsHint: runs, specType: 'stdio', oauthFlow: null, hasInputs: true };
    }
    return { verb: 'install', runsHint: runs, specType: 'stdio', oauthFlow: null, hasInputs: false };
  }
  return { verb: 'install', runsHint: null, specType: null, oauthFlow: null, hasInputs: false };
}

function isOfficialSkillPublisher(publisher: string): boolean {
  const lower = publisher.trim().toLowerCase();
  for (let i = 0; i < OFFICIAL_SKILL_PUBLISHERS.length; i++) {
    if (OFFICIAL_SKILL_PUBLISHERS[i] === lower) return true;
  }
  return false;
}

function extractPlatformHint(rec: WireRecord): string | null {
  const single = asOptionalString(rec['platform']);
  if (single !== null) {
    const lower = single.toLowerCase();
    if (lower === 'darwin' || lower === 'macos') return 'macOS';
    if (lower === 'win32' || lower === 'windows') return 'Windows';
    if (lower === 'linux') return 'Linux';
    return single;
  }
  const platforms = asStringArray(rec['platforms']);
  if (platforms.length === 1) {
    const lower = platforms[0].toLowerCase();
    if (lower === 'darwin' || lower === 'macos') return 'macOS';
    if (lower === 'win32' || lower === 'windows') return 'Windows';
    if (lower === 'linux') return 'Linux';
    return platforms[0];
  }
  return null;
}

// ============================================================================
// ============================================================================

export function parseCommunityItem(raw: unknown): MarketplaceDiscoverItem | null {
  const rec = asRecord(raw);
  if (rec === null) return null;
  const id = asTrimmedString(rec['id']);
  const name = asTrimmedString(rec['name']) || asTrimmedString(rec['title']);
  if (id.length === 0 || name.length === 0) return null;

  const kind = normalizeMarketplaceKind(rec['kind']);
  const description = asTrimmedString(rec['description']);
  const handle = asTrimmedString(rec['handle']) || asTrimmedString(rec['publisher']) || asTrimmedString(rec['author']);
  const slug = asTrimmedString(rec['slug']);
  const lowerHandle = handle.toLowerCase();
  const official =
    rec['official'] === true ||
    lowerHandle === YUYU_MARKET_PUBLISHER ||
    lowerHandle === 'kettu-labs';
  const rawTrust = asTrimmedString(rec['trust']).toLowerCase();
  const trust: MarketplaceTrustLevel = official
    ? 'official'
    : (rawTrust === 'verified' ? 'verified' : 'community');

  const addsSummary: string[] = [];
  const addsGroups: MarketplaceAddsGroup[] = [];
  const rawAdds = asArray(rec['adds']);
  for (let i = 0; i < rawAdds.length; i++) {
    const addRec = asRecord(rawAdds[i]);
    if (addRec === null) continue;
    const label = asTrimmedString(addRec['label']);
    const items = asStringArray(addRec['items']);
    if (label.length > 0 && items.length > 0) {
      addsSummary.push(`${label}: ${items.length}`);
      addsGroups.push({ label, items });
    }
  }

  const serverSpec = asRecord(rec['server']);
  const defaultMcpInfo: McpSpecSummary = {
    verb: 'install',
    runsHint: null,
    specType: null,
    oauthFlow: null,
    hasInputs: false,
  };
  const mcpInfo: McpSpecSummary = kind === 'mcp' ? inspectMcpSpec(serverSpec) : defaultMcpInfo;

  const installs = asFiniteNumber(rec['installs']);
  return {
    id,
    kind,
    source: 'community',
    name,
    description,
    publisher: handle,
    slug,
    official,
    trust,
    version: asOptionalString(rec['version']),
    installs: installs !== null ? Math.max(0, Math.round(installs)) : null,
    updatedAt: asTrimmedString(rec['updatedAt']),
    visibility: normalizeVisibility(rec['visibility']),
    iconDataUrl: asSafeIconDataUrl(rec['icon']),
    locales: parseMarketplaceLocales(rec),
    steps: asStringArray(rec['steps']),
    waits: asStringArray(rec['waits']),
    addsSummary,
    platformHint: extractPlatformHint(rec),
    actionVerb: mcpInfo.verb,
    installed: false,
    repositoryUrl: asOptionalString(rec['repository']),
    websiteUrl: asOptionalString(rec['website']),
    license: asOptionalString(rec['license']),
    allowedTools: asStringArray(rec['allowedTools']),
    runsHint: mcpInfo.runsHint,
    category: asOptionalString(rec['category']),
    brand: null,
    sectionId: null,
    specType: mcpInfo.specType,
    oauthFlow: mcpInfo.oauthFlow,
    hasInputs: mcpInfo.hasInputs,
    specRaw: serverSpec !== null ? (serverSpec as Object) : null,
    addsGroups,
    themeSummary: parseMarketThemeSummary(rec['theme']),
    themeImageDataUrl: asSafeIconDataUrl(rec['themeImage']),
  };
}

export function parseMarketplaceCommunityDirectory(
  raw: Object | null | undefined,
  previousCursor: string | null = null,
): MarketplaceCommunityDirectoryResult | null {
  const rec = asRecord(raw);
  if (rec === null) return null;

  const hasItems = Array.isArray(rec['items']);
  const hasSignedIn = typeof rec['signedIn'] === 'boolean';
  if (!hasItems && !hasSignedIn) return null;

  const signedIn = hasSignedIn ? rec['signedIn'] === true : false;
  const rawItems = asArray(rec['items']);
  const rawYours = asArray(rec['yours']);

  const items: MarketplaceDiscoverItem[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const parsed = parseCommunityItem(rawItems[i]);
    if (parsed !== null) items.push(parsed);
  }

  const yours: MarketplaceDiscoverItem[] = [];
  for (let i = 0; i < rawYours.length; i++) {
    const parsed = parseCommunityItem(rawYours[i]);
    if (parsed !== null) yours.push(parsed);
  }

  const rawNext = asOptionalString(rec['next']);
  const next = rawNext !== null && rawNext !== previousCursor ? rawNext : null;
  const error = asOptionalString(rec['error']);

  return {
    signedIn,
    items,
    yours,
    next,
    error,
  };
}

export function parseMarketplaceSkillsCatalog(raw: Object | null | undefined): MarketplaceDiscoverItem[] {
  const rec = asRecord(raw);
  if (rec === null) return [];
  const catalog = asArray(rec['catalog']);
  const out: MarketplaceDiscoverItem[] = [];
  for (let i = 0; i < catalog.length; i++) {
    const item = asRecord(catalog[i]);
    if (item === null) continue;
    const id = asTrimmedString(item['id']);
    const rawName = asTrimmedString(item['name']);
    if (id.length === 0 || rawName.length === 0) continue;
    const publisher = asTrimmedString(item['publisher']);
    const official = item['official'] === true || isOfficialSkillPublisher(publisher);
    const rawTrust = asTrimmedString(item['trust']).toLowerCase();
    const trust: MarketplaceTrustLevel = official
      ? 'official'
      : (rawTrust === 'verified' ? 'verified' : 'community');

    out.push({
      id,
      kind: 'skill',
      source: 'skills-catalog',
      name: formatMarketplaceDisplayTitle(rawName),
      description: asTrimmedString(item['description']),
      publisher,
      slug: rawName,
      official,
      trust,
      version: asOptionalString(item['version']),
      installs: null,
      updatedAt: '',
      visibility: 'public',
      iconDataUrl: null,
      locales: parseMarketplaceLocales(item),
      steps: [],
      waits: [],
      addsSummary: [],
      platformHint: null,
      actionVerb: 'install',
      installed: false,
      repositoryUrl: asOptionalString(item['repository']),
      websiteUrl: null,
      license: asOptionalString(item['license']),
      allowedTools: asStringArray(item['allowedTools']),
      runsHint: asOptionalString(item['path']),
      category: asOptionalString(item['category']),
      brand: null,
      sectionId: null,
      specType: null,
      oauthFlow: null,
      hasInputs: false,
      specRaw: null,
      addsGroups: [],
    });
  }
  return out;
}

export function parseMarketplaceMcpCatalog(raw: Object | null | undefined): MarketplaceDiscoverItem[] {
  const rec = asRecord(raw);
  if (rec === null) return [];

  const servers: unknown[] = [];
  const serverSections: (string | null)[] = [];
  const sections = asArray(rec['sections']);
  if (sections.length > 0) {
    for (let i = 0; i < sections.length; i++) {
      const section = asRecord(sections[i]);
      if (section === null) continue;
      const sectionId = asOptionalString(section['id']);
      const list = asArray(section['items']);
      for (let j = 0; j < list.length; j++) {
        servers.push(list[j]);
        serverSections.push(sectionId);
      }
    }
  } else if (Array.isArray(rec['items'])) {
    const list = asArray(rec['items']);
    for (let i = 0; i < list.length; i++) {
      servers.push(list[i]);
      serverSections.push(null);
    }
  }

  const seen = new Set<string>();
  const out: MarketplaceDiscoverItem[] = [];
  for (let i = 0; i < servers.length; i++) {
    const item = asRecord(servers[i]);
    if (item === null) continue;
    const id = asTrimmedString(item['id']);
    const title = asTrimmedString(item['title']) || asTrimmedString(item['name']);
    if (id.length === 0 || title.length === 0 || seen.has(id)) continue;
    seen.add(id);

    const publisher = asTrimmedString(item['publisher']);
    const official = item['official'] === true;
    const specObj = asRecord(item['spec']);
    const mcpInfo = inspectMcpSpec(specObj);
    const secId = serverSections[i] ?? null;
    out.push({
      id,
      kind: 'mcp',
      source: 'mcp-registry',
      name: title,
      description: asTrimmedString(item['description']),
      publisher,
      slug: id,
      official,
      trust: official ? 'official' : 'community',
      version: asOptionalString(item['version']),
      installs: null,
      updatedAt: asTrimmedString(item['updated']),
      visibility: 'public',
      iconDataUrl: null,
      locales: parseMarketplaceLocales(item),
      steps: [],
      waits: [],
      addsSummary: [],
      platformHint: null,
      actionVerb: mcpInfo.verb,
      installed: false,
      repositoryUrl: asOptionalString(item['repository']),
      websiteUrl: asOptionalString(item['website']),
      license: null,
      allowedTools: [],
      runsHint: mcpInfo.runsHint,
      category: secId,
      brand: asOptionalString(item['brand']),
      sectionId: secId,
      specType: mcpInfo.specType,
      oauthFlow: mcpInfo.oauthFlow,
      hasInputs: mcpInfo.hasInputs,
      specRaw: specObj !== null ? (specObj as Object) : null,
      addsGroups: [],
    });
  }
  return out;
}

function isDiscoverItemInstalled(item: MarketplaceDiscoverItem, fingerprints: Set<string>): boolean {
  if (fingerprints.size === 0) return false;
  const candidates: string[] = [
    item.id,
    `kettu:${item.id}`,
    item.slug,
    item.name,
  ];
  if (item.runsHint !== null && item.runsHint.length > 0) {
    candidates.push(item.runsHint);
  }
  for (let i = 0; i < candidates.length; i++) {
    const fp = normalizeMarketplaceFingerprint(candidates[i]);
    if (fp.length > 0 && fingerprints.has(fp)) return true;
  }
  return false;
}

export function mergeDiscoverItems(
  communityYours: ReadonlyArray<MarketplaceDiscoverItem>,
  communityItems: ReadonlyArray<MarketplaceDiscoverItem>,
  catalogSkills: ReadonlyArray<MarketplaceDiscoverItem>,
  catalogMcp: ReadonlyArray<MarketplaceDiscoverItem>,
  installedFingerprints: ReadonlyArray<string>,
): MarketplaceDiscoverItem[] {
  const fpSet = new Set<string>();
  for (let i = 0; i < installedFingerprints.length; i++) {
    const fp = normalizeMarketplaceFingerprint(installedFingerprints[i]);
    if (fp.length > 0) fpSet.add(fp);
  }

  const seenIds = new Set<string>();
  const merged: MarketplaceDiscoverItem[] = [];
  const batches: ReadonlyArray<ReadonlyArray<MarketplaceDiscoverItem>> = [
    communityYours,
    communityItems,
    catalogSkills,
    catalogMcp,
  ];

  for (let b = 0; b < batches.length; b++) {
    const list = batches[b];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const dedupeKey = `${item.kind}:${item.id.toLowerCase()}`;
      if (seenIds.has(dedupeKey)) continue;
      seenIds.add(dedupeKey);
      const installed = isDiscoverItemInstalled(item, fpSet);
      merged.push({
        id: item.id,
        kind: item.kind,
        source: item.source,
        name: item.name,
        description: item.description,
        publisher: item.publisher,
        slug: item.slug,
        official: item.official,
        trust: item.trust,
        version: item.version,
        installs: item.installs,
        updatedAt: item.updatedAt,
        visibility: item.visibility,
        iconDataUrl: item.iconDataUrl,
        locales: item.locales,
        steps: item.steps,
        waits: item.waits,
        addsSummary: item.addsSummary,
        platformHint: item.platformHint,
        actionVerb: installed ? 'installed' : item.actionVerb,
        installed,
        repositoryUrl: item.repositoryUrl,
        websiteUrl: item.websiteUrl,
        license: item.license,
        allowedTools: item.allowedTools,
        runsHint: item.runsHint,
        category: item.category ?? null,
        brand: item.brand ?? null,
        sectionId: item.sectionId ?? null,
        specType: item.specType ?? null,
        oauthFlow: item.oauthFlow ?? null,
        hasInputs: item.hasInputs === true,
        specRaw: item.specRaw ?? null,
        addsGroups: item.addsGroups ?? [],
        themeSummary: item.themeSummary ?? null,
        themeImageDataUrl: item.themeImageDataUrl ?? null,
      });
    }
  }
  return merged;
}

export function filterDiscoverItems(
  items: ReadonlyArray<MarketplaceDiscoverItem>,
  category: MarketplaceCategory,
  query: string,
  language: string,
): MarketplaceDiscoverItem[] {
  const trimmedQuery = query.trim().toLowerCase();
  const terms = trimmedQuery.length > 0 ? trimmedQuery.split(/\s+/) : [];
  const out: MarketplaceDiscoverItem[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (category !== 'all' && item.kind !== category) continue;
    if (terms.length > 0) {
      const localized = resolveMarketplaceLocalizedText(item.name, item.description, item.locales, language);
      const haystack = [
        localized.title,
        localized.description,
        item.name,
        item.description,
        item.publisher,
        item.slug,
        item.kind,
        item.steps.join(' '),
      ].join(' ').toLowerCase();
      let matched = true;
      for (let t = 0; t < terms.length; t++) {
        if (terms[t].length > 0 && !haystack.includes(terms[t])) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
    }
    out.push(item);
  }
  return out;
}

export function marketplaceKindLabel(kind: MarketplaceItemKind, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (kind === 'plugin') return zh ? '\u63d2\u4ef6' : 'Plugin';
  if (kind === 'skill') return 'Skill';
  if (kind === 'mcp') return 'MCP';
  if (kind === 'theme') return zh ? '\u4e3b\u9898' : 'Theme';
  return 'Workflow';
}

export function formatDiscoverFactLine(item: MarketplaceDiscoverItem, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  const parts: string[] = [marketplaceKindLabel(item.kind, language)];
  if (item.publisher.length > 0) {
    parts.push(item.publisher);
  }
  if (item.platformHint !== null && item.platformHint.length > 0) {
    parts.push(item.platformHint);
  } else if (item.kind === 'workflow' && item.steps.length > 0) {
    parts.push(zh ? `${item.steps.length} 步` : `${item.steps.length} steps`);
  } else if (item.visibility === 'private') {
    parts.push(zh ? '仅自己' : 'Only me');
  }
  return parts.join(' · ');
}

// ============================================================================
// ============================================================================

function extractKettuListingId(id: string): string | null {
  if (!id.startsWith('kettu:')) return null;
  const rest = id.substring(6).trim();
  return rest.length > 0 ? rest : null;
}

export function parseCommunityStandings(raw: Object | null | undefined): Map<string, StandingEntry> {
  const result = new Map<string, StandingEntry>();
  const rec = asRecord(raw);
  if (rec === null) return result;
  const standings = asRecord(rec['standings']);
  if (standings === null) return result;
  const keys = Object.keys(standings);
  for (let i = 0; i < keys.length; i++) {
    const id = keys[i];
    const entry = asRecord(standings[id]);
    if (entry === null) continue;
    const state = asTrimmedString(entry['state']);
    if (state.length === 0) continue;
    result.set(id, {
      state,
      current: asOptionalString(entry['current']),
    });
  }
  return result;
}

function countPluginMissingSettings(pluginRec: WireRecord): number {
  const contents = asRecord(pluginRec['contents']);
  if (contents === null) return 0;
  const settings = asArray(contents['settings']);
  if (settings.length === 0) return 0;

  const values = asRecord(pluginRec['values']);
  const secretsSet = new Set<string>(asStringArray(pluginRec['secretsSet']));
  let missing = 0;
  for (let i = 0; i < settings.length; i++) {
    const setting = asRecord(settings[i]);
    if (setting === null || setting['required'] !== true) continue;
    const key = asTrimmedString(setting['key']);
    if (key.length === 0) continue;
    const type = asTrimmedString(setting['type']).toLowerCase();
    if (type === 'secret') {
      if (!secretsSet.has(key)) missing++;
    } else if (type === 'string' || type === 'url') {
      const val = values !== null ? values[key] : undefined;
      const def = setting['default'];
      const effective = typeof val === 'string' ? val : (typeof def === 'string' ? def : '');
      if (effective.trim().length === 0) missing++;
    }
  }
  return missing;
}

function installedSortRank(item: MarketplaceInstalledItem): number {
  if (item.kind === 'mcp' && item.builtIn) return 0;
  if (item.builtIn) return 1;
  if (item.needsAttention && !item.external) return 2;
  if (item.enabled && !item.external) return 3;
  if (!item.external) return 4;
  return 5;
}

// Keep a failed check for display without reviving offers omitted by a successful empty response.
function updateChecks(next: Object | null | undefined, previous: Object | null | undefined,
  field: string, failed: string[]): WireRecord | null {
  const entries = asRecord(asRecord(next)?.[field]);
  if (!entries) return null;
  const old = asRecord(asRecord(previous)?.[field]);
  const results: WireRecord = {};
  for (const id of Object.keys(entries)) {
    const item = asRecord(entries[id]);
    const valid = field === 'updates' ? typeof item?.['hasUpdate'] === 'boolean' && !item['error'] :
      item?.['state'] === 'gone' || item?.['state'] === 'taken-down' ||
      ((item?.['state'] === 'listed' || item?.['state'] === 'unlisted') && typeof item['current'] === 'string');
    if (valid) results[id] = entries[id];
    else {
      failed.push(id);
      if (old?.[id] !== undefined) results[id] = old[id];
    }
  }
  const result: WireRecord = {};
  result[field] = results;
  return result;
}

export interface InstalledRead {
  sources: MarketplaceInstalledRawSources;
  failed: MarketplaceCategory[];
}

// A host may return an empty list or fail to return a list at all. Only the former
// replaces the last successful read. Cache just the two relevant settings lists.
export function mergeInstalledSources(
  next: MarketplaceInstalledRawSources,
  last?: MarketplaceInstalledRawSources,
): InstalledRead {
  const failed: MarketplaceCategory[] = [];
  const read = (category: MarketplaceCategory, valid: boolean, value: Object | null | undefined,
    previous: Object | null | undefined): Object | null => {
    if (valid) return value ?? null;
    if (!failed.includes(category)) failed.push(category);
    return previous ?? null;
  };
  const market = asRecord(asRecord(next.settings)?.['marketplace']);
  const oldMarket = asRecord(asRecord(last?.settings)?.['marketplace']);
  const mcp = read('mcp', Array.isArray(market?.['mcp']), market?.['mcp'] as Object, oldMarket?.['mcp'] as Object);
  const skills = read('skill', Array.isArray(market?.['skills']), market?.['skills'] as Object, oldMarket?.['skills'] as Object);
  const lists: WireRecord = { mcp, skills };
  const settings: WireRecord = { marketplace: lists };
  const skillList = asRecord(next.skills);
  const localSkills: WireRecord = { own: skillList?.['own'], builtIn: skillList?.['builtIn'] };
  const themes = asRecord(next.themes);
  const pluginsRead = Array.isArray(next.plugins) || Array.isArray(asRecord(next.plugins)?.['plugins']);
  const ownRead = Array.isArray(asRecord(next.ownPlugins)?.['plugins']);
  const failedSkills: string[] = [];
  const failedListings: string[] = [];
  const updates = updateChecks(next.skillUpdates, last?.skillUpdates, 'updates', failedSkills);
  const standings = updateChecks(next.communityInstalled, last?.communityInstalled, 'standings', failedListings);
  const sources: MarketplaceInstalledRawSources = {
    settings,
    unread: { plugins: !pluginsRead, ownPlugins: !ownRead, skills: updates ? failedSkills : null,
      community: standings ? failedListings : null },
    plugins: read('plugin', pluginsRead, next.plugins, last?.plugins),
    ownPlugins: ownRead ? next.ownPlugins : last?.ownPlugins,
    skills: read('skill', Array.isArray(localSkills['own']), localSkills, last?.skills),
    workflows: read('workflow', Array.isArray(next.workflows) || Array.isArray(asRecord(next.workflows)?.['workflows']),
      next.workflows, last?.workflows),
    mcpStatus: read('mcp', Array.isArray(asRecord(next.mcpStatus)?.['servers']), next.mcpStatus, last?.mcpStatus),
    mcpDiscovery: read('mcp', Array.isArray(asRecord(next.mcpDiscovery)?.['servers']), next.mcpDiscovery, last?.mcpDiscovery),
    themes: read('theme', Array.isArray(next.themes) || Array.isArray(themes?.['installed'] ?? themes?.['themes']),
      next.themes, last?.themes),
    mcpChecks: next.mcpChecks ?? last?.mcpChecks,
    mcpKeys: next.mcpKeys,
    connections: next.connections ?? last?.connections,
    mcpToolChanges: next.mcpToolChanges ?? last?.mcpToolChanges,
    communityInstalled: standings ?? last?.communityInstalled,
    skillUpdates: updates ?? last?.skillUpdates,
  };
  return { sources, failed };
}

// An unreadable list cannot prove that a required header or environment input has a value.
export function missingMcpInputs(server: Object | undefined, saved: string[] | undefined): boolean | undefined {
  const spec = asRecord(asRecord(server)?.['spec']);
  if (!spec) return false;
  const fields = asArray(spec[spec['type'] === 'http' ? 'headers' : 'env']);
  for (const field of fields) {
    const input = asRecord(field);
    if (input?.['input'] !== true || input['required'] !== true) continue;
    if (saved === undefined) return undefined;
    if (!saved.includes(asTrimmedString(input['name']))) return true;
  }
  return false;
}

export function buildInstalledSummary(sources: MarketplaceInstalledRawSources): MarketplaceInstalledSummary {
  const items: MarketplaceInstalledItem[] = [];
  const fingerprints: string[] = [];
  const installedListingIds: string[] = [];
  const standings = parseCommunityStandings(sources.communityInstalled);

  const attention: MarketplaceAttentionCounts = {
    pluginSetup: 0,
    pluginUpdate: 0,
    pluginError: 0,
    mcpAuth: 0,
    mcpKeys: 0,
    mcpToolsChanged: 0,
    mcpError: 0,
    mcpFound: 0,
    skillFound: 0,
    workflowApproval: 0,
    updatesAvailable: 0,
  };

  const connectionsMap = asRecord(sources.connections);
  const checksMap = asRecord(sources.mcpChecks);
  const keyNames = asRecord(sources.mcpKeys);
  const toolChangesByServer = new Map<string, number>();
  const rawChanges = asArray(sources.mcpToolChanges);
  for (let i = 0; i < rawChanges.length; i++) {
    const ch = asRecord(rawChanges[i]);
    if (ch === null) continue;
    const sid = asTrimmedString(ch['serverId']) || asTrimmedString(ch['id']);
    if (sid.length > 0) {
      const hasLists = Array.isArray(ch['added']) || Array.isArray(ch['changed']) || Array.isArray(ch['removed']);
      const delta = hasLists
        ? (asArray(ch['added']).length + asArray(ch['changed']).length)
        : 1;
      if (delta > 0) {
        toolChangesByServer.set(sid, (toolChangesByServer.get(sid) ?? 0) + delta);
      }
    }
  }

  const mcpStatusRec = asRecord(sources.mcpStatus);
  if (mcpStatusRec !== null) {
    const servers = asArray(mcpStatusRec['servers']);
    for (let i = 0; i < servers.length; i++) {
      const srv = asRecord(servers[i]);
      if (srv === null) continue;
      const name = asTrimmedString(srv['name']) || 'kettu';
      const builtIn = srv['builtIn'] === true || name.toLowerCase() === 'kettu';
      const rawTitle = asTrimmedString(srv['title']);
      const title = builtIn && (rawTitle.length === 0 || rawTitle.toLowerCase() === 'kettu')
        ? YUYU_NAME
        : (rawTitle || YUYU_NAME);
      const running = srv['running'] === true;
      const error = asOptionalString(srv['error']);
      const tools = asArray(srv['tools']);

      const hasError = error !== null;
      if (hasError) attention.mcpError++;

      items.push({
        id: builtIn ? 'builtin:kettu-mcp' : `status-mcp:${name}`,
        kind: 'mcp',
        name: builtIn ? `${title} MCP` : title,
        description: builtIn
          ? `Built-in ${YUYU_NAME} MCP server for sessions, artifacts, browser, and workflows.`
          : '',
        sourceLabel: builtIn ? 'built-in' : 'host',
        publisher: YUYU_NAME,
        version: null,
        enabled: true,
        builtIn,
        external: false,
        status: hasError ? 'error' : (running ? 'running' : 'ready'),
        statusDetail: error,
        needsAttention: hasError,
        attentionReason: error,
        iconDataUrl: null,
        locales: builtIn
          ? {
            'zh-CN': {
              name: `${YUYU_CHINESE_NAME} 内置 MCP`,
              description: `${YUYU_CHINESE_NAME} 内置 MCP 服务器，为智能体提供会话、Artifacts、浏览器与工作流能力。`,
            },
            en: {
              name: `${YUYU_NAME} Built-in MCP`,
              description: `Built-in ${YUYU_NAME} MCP server for sessions, artifacts, browser, and workflows.`,
            },
          }
          : {},
        toolCount: tools.length,
        stepCount: null,
        updateVersion: null,
        listingId: null,
        origin: null,
      });
      fingerprints.push(name);
    }
  }

  const settingsRec = asRecord(sources.settings);
  const marketSettings = settingsRec !== null ? asRecord(settingsRec['marketplace']) : null;
  const keptMcpIds = new Set<string>();
  const keptSkillNames = new Set<string>();

  if (marketSettings !== null) {
    const mcpList = asArray(marketSettings['mcp']);
    for (let i = 0; i < mcpList.length; i++) {
      const srv = asRecord(mcpList[i]);
      if (srv === null) continue;
      const id = asTrimmedString(srv['id']);
      const name = asTrimmedString(srv['name']);
      const title = asTrimmedString(srv['title']) || formatMarketplaceDisplayTitle(name) || id;
      if (id.length === 0 && name.length === 0) continue;
      const itemId = id.length > 0 ? id : `mcp:${name}`;
      keptMcpIds.add(itemId);

      const enabled = srv['on'] !== false;
      const version = asOptionalString(srv['version']);
      const source = asTrimmedString(srv['source']) || 'registry';
      const listingId = extractKettuListingId(itemId);
      const spec = asRecord(srv['spec']);
      const specInfo = inspectMcpSpec(spec);

      const conn = connectionsMap !== null ? asRecord(connectionsMap[itemId]) : null;
      const connState = conn !== null ? asTrimmedString(conn['state']) : '';
      const check = checksMap !== null ? asRecord(checksMap[itemId]) : null;
      const checkState = check !== null ? asTrimmedString(check['state']) : '';
      const changedTools = toolChangesByServer.get(itemId) ?? 0;
      const missing = missingMcpInputs(srv, keyNames ? asStringArray(keyNames[itemId]) : undefined);

      let status: MarketplaceInstalledStatus = enabled ? 'ready' : 'off';
      let statusDetail: string | null = null;
      let mcpFailureZh: string | undefined = undefined;
      let needsAttention = false;
      let attentionReason: string | null = null;
      let attentionKind: MarketplaceAttentionKind | undefined = undefined;
      let updateVersion: string | null = null;

      if (enabled) {
        if (checkState === 'error' && check !== null && check['held'] === true) {
          status = 'needs_setup';
          needsAttention = true;
          attentionReason = 'Keys not confirmed';
          attentionKind = 'keys_held';
          attention.mcpKeys++;
        } else if (missing !== false) {
          status = 'needs_setup';
          needsAttention = missing === true;
          if (missing) attentionKind = 'needs_setup';
        } else if (connState === 'needs-reconnect' || checkState === 'needs-sign-in') {
          status = 'needs_sign_in';
          statusDetail = conn !== null ? asOptionalString(conn['reason']) : null;
          needsAttention = true;
          attentionReason = statusDetail ?? 'Sign-in expired';
          if (statusDetail === null) attentionKind = 'sign_in_expired';
          attention.mcpAuth++;
        } else if (connState === 'error' || checkState === 'error') {
          status = 'error';
          statusDetail = conn !== null ? asOptionalString(conn['message']) : null;
          if (statusDetail === null && check !== null && checkState === 'error') {
            const failure: McpCheck = {
              state: 'error',
              reason: asTrimmedString(check['reason']),
              detail: asTrimmedString(check['detail']),
              step: asTrimmedString(check['step']),
              seconds: asFiniteNumber(check['seconds']) ?? undefined,
              status: asFiniteNumber(check['status']) ?? undefined,
            };
            const command = spec !== null ? asTrimmedString(spec['command']) : '';
            const url = spec !== null ? asTrimmedString(spec['url']) : '';
            statusDetail = mcpCheckFailure(failure, command, url, 'en');
            mcpFailureZh = mcpCheckFailure(failure, command, url, 'zh');
          }
          needsAttention = true;
          attentionReason = statusDetail ?? 'Connection error';
          if (statusDetail === null) attentionKind = 'connection_error';
          attention.mcpError++;
        } else if (changedTools > 0) {
          status = 'needs_review';
          needsAttention = true;
          attentionReason = changedTools === 1 ? '1 tool changed' : `${changedTools} tools changed`;
          attentionKind = 'tools_changed';
          attention.mcpToolsChanged++;
        } else if (connState === 'connected' || checkState === 'connected') {
          status = 'running';
          statusDetail = conn !== null ? asOptionalString(conn['account']) : null;
        }
      }

      if (listingId !== null) {
        installedListingIds.push(listingId);
        const standing = standings.get(listingId);
        if (standing !== undefined && standing.current !== null && version !== null &&
          (standing.state === 'listed' || standing.state === 'unlisted') &&
          compareMarketplaceVersions(standing.current, version) > 0) {
          updateVersion = standing.current;
          if (!needsAttention && status !== 'needs_setup') {
            status = 'update_available';
            needsAttention = true;
            attentionReason = `v${standing.current}`;
          }
          attention.updatesAvailable++;
        }
      }

      const checkTools = check !== null ? asFiniteNumber(check['tools']) : null;
      const srvAgents: 'all' | string[] = srv['agents'] === 'all'
        ? 'all'
        : (Array.isArray(srv['agents']) ? asStringArray(srv['agents']) : 'all');
      const isProblem = status === 'needs_sign_in' || status === 'error' || status === 'needs_review' ||
        (status === 'needs_setup' && attentionKind !== undefined);
      items.push({
        id: itemId,
        kind: 'mcp',
        name: title,
        description: specInfo.runsHint ?? '',
        sourceLabel: source,
        publisher: source === 'kettu' ? `${YUYU_NAME} Marketplace` : source,
        version,
        enabled,
        builtIn: false,
        external: false,
        status,
        statusDetail,
        mcpFailureZh,
        needsAttention,
        attentionReason,
        attentionKind,
        iconDataUrl: null,
        locales: {},
        toolCount: checkTools !== null ? Math.max(0, Math.round(checkTools)) : null,
        stepCount: null,
        updateVersion,
        listingId,
        origin: specInfo.runsHint,
        agents: srvAgents,
        isProblem: isProblem || (updateVersion !== null && status !== 'needs_setup'),
        hasUpdate: updateVersion !== null,
        changedToolsCount: changedTools,
      });

      fingerprints.push(itemId);
      if (name.length > 0) fingerprints.push(name);
      if (specInfo.runsHint !== null) fingerprints.push(specInfo.runsHint);
    }

    const skillsList = asArray(marketSettings['skills']);
    for (let i = 0; i < skillsList.length; i++) {
      const sk = asRecord(skillsList[i]);
      if (sk === null) continue;
      const id = asTrimmedString(sk['id']);
      const rawName = asTrimmedString(sk['name']);
      if (id.length === 0 && rawName.length === 0) continue;
      const itemId = id.length > 0 ? id : `skill:${rawName}`;
      const enabled = sk['on'] !== false;
      const version = asOptionalString(sk['version']);
      const source = asTrimmedString(sk['source']) || 'catalog';
      const origin = asOptionalString(sk['origin']);
      const listingId = extractKettuListingId(itemId);

      if (rawName.length > 0) keptSkillNames.add(rawName.toLowerCase());

      let status: MarketplaceInstalledStatus = enabled ? 'ready' : 'off';
      let needsAttention = false;
      let attentionReason: string | null = null;
      let updateVersion: string | null = null;

      if (listingId !== null) {
        installedListingIds.push(listingId);
        const standing = standings.get(listingId);
        if (standing !== undefined && standing.current !== null && version !== null &&
          (standing.state === 'listed' || standing.state === 'unlisted') &&
          compareMarketplaceVersions(standing.current, version) > 0) {
          updateVersion = standing.current;
          status = 'update_available';
          needsAttention = true;
          attentionReason = `v${standing.current}`;
          attention.updatesAvailable++;
        }
      }

      const skAgents: 'all' | string[] = sk['agents'] === 'all'
        ? 'all'
        : (Array.isArray(sk['agents']) ? asStringArray(sk['agents']) : 'all');
      items.push({
        id: itemId,
        kind: 'skill',
        name: formatMarketplaceDisplayTitle(rawName || itemId),
        description: asTrimmedString(sk['description']),
        sourceLabel: source,
        publisher: origin ?? source,
        version,
        enabled,
        builtIn: false,
        external: false,
        status,
        statusDetail: null,
        needsAttention,
        attentionReason,
        iconDataUrl: null,
        locales: parseMarketplaceLocales(sk),
        toolCount: null,
        stepCount: null,
        updateVersion,
        listingId,
        origin,
        agents: skAgents,
        isProblem: false,
        hasUpdate: updateVersion !== null,
      });

      fingerprints.push(itemId);
      if (rawName.length > 0) fingerprints.push(rawName);
    }
  }

  const mcpDiscRec = asRecord(sources.mcpDiscovery);
  if (mcpDiscRec !== null) {
    const discovered = asArray(mcpDiscRec['servers']);
    for (let i = 0; i < discovered.length; i++) {
      const row = asRecord(discovered[i]);
      if (row === null) continue;
      const id = asTrimmedString(row['id']) || `found-mcp:${i}`;
      const name = asTrimmedString(row['name']);
      if (name.length === 0) continue;
      const existing = asStringArray(row['existing']);
      if (existing.length > 0 || keptMcpIds.has(id)) continue;

      const rowSources = asArray(row['sources']);
      const sourceLabels: string[] = [];
      for (let j = 0; j < rowSources.length; j++) {
        const s = asRecord(rowSources[j]);
        if (s === null) continue;
        const label = asTrimmedString(s['app']) || asTrimmedString(s['agentId']);
        if (label.length > 0 && !sourceLabels.includes(label)) sourceLabels.push(label);
      }

      attention.mcpFound++;
      items.push({
        id: `found-mcp:${id}`,
        kind: 'mcp',
        name: formatMarketplaceDisplayTitle(name),
        description: sourceLabels.length > 0 ? sourceLabels.join(', ') : '',
        sourceLabel: 'found-elsewhere',
        publisher: sourceLabels.join(', '),
        version: null,
        enabled: false,
        builtIn: false,
        external: true,
        status: 'external',
        statusDetail: sourceLabels.length > 0 ? sourceLabels.join(', ') : null,
        needsAttention: true,
        attentionReason: 'Found elsewhere',
        attentionKind: 'found_elsewhere',
        iconDataUrl: null,
        locales: {},
        toolCount: null,
        stepCount: null,
        updateVersion: null,
        listingId: null,
        origin: null,
      });
    }
  }

  const rawPluginsList = Array.isArray(sources.plugins)
    ? asArray(sources.plugins)
    : asArray(asRecord(sources.plugins)?.['plugins']);
  for (let i = 0; i < rawPluginsList.length; i++) {
    const p = asRecord(rawPluginsList[i]);
    if (p === null) continue;
    const id = asTrimmedString(p['id']);
    const contents = asRecord(p['contents']);
    const slug = asTrimmedString(p['name']) || asTrimmedString(contents?.['name']);
    const name = asTrimmedString(p['title']) || asTrimmedString(p['name']) ||
      asTrimmedString(contents?.['title']) || slug;
    if (id.length === 0 || name.length === 0) continue;

    const enabled = p['enabled'] !== false;
    const version = asOptionalString(p['version']) ?? asOptionalString(contents?.['version']);
    const origin = asOptionalString(p['origin']);
    const scriptState = asTrimmedString(p['scriptState']);
    const held = asRecord(p['held']);
    const available = held === null ? asRecord(p['availableUpdate']) : null;
    const revision = available?.['revision'];
    const missingCount = countPluginMissingSettings(p);
    const statusLine = asOptionalString(p['status']);
    const updateError = asOptionalString(p['updateError']);
    const listingId = asOptionalString(p['listingId']) ?? extractKettuListingId(id);

    let status: MarketplaceInstalledStatus = enabled ? 'ready' : 'off';
    let needsAttention = false;
    let attentionReason: string | null = null;
    let attentionKind: MarketplaceAttentionKind | undefined = undefined;
    const updateVersion = asOptionalString((held ?? available)?.['version']);

    if (enabled) {
      if (scriptState === 'disabled') {
        status = 'error';
        needsAttention = true;
        attentionReason = statusLine ?? 'Script disabled';
        if (statusLine === null) attentionKind = 'script_disabled';
        attention.pluginError++;
      } else if (missingCount > 0) {
        status = 'needs_setup';
        needsAttention = true;
        attentionReason = 'Needs setup';
        attentionKind = 'needs_setup';
        attention.pluginSetup++;
      } else if (updateError !== null) {
        status = 'error';
        needsAttention = true;
        attentionReason = updateError;
        attention.pluginError++;
      } else if (held !== null) {
        status = 'update_available';
        needsAttention = true;
        attentionReason = 'Update needs approval';
        attentionKind = 'update_needs_approval';
        attention.pluginUpdate++;
      } else if (available !== null) {
        status = 'update_available';
      } else if (scriptState === 'active') {
        status = 'running';
      }
    }

    if (listingId !== null) installedListingIds.push(listingId);

    const pluginIsProblem = enabled && (
      status === 'error' || status === 'needs_setup' || held !== null
    );
    items.push({
      id,
      kind: 'plugin',
      name,
      description: asTrimmedString(p['description']),
      sourceLabel: p['development'] === true ? 'dev' : (origin ?? 'plugin'),
      publisher: origin ?? asTrimmedString(p['publisher']),
      version,
      enabled,
      builtIn: false,
      external: false,
      status,
      statusDetail: statusLine,
      needsAttention,
      attentionReason,
      attentionKind,
      iconDataUrl: asSafeIconDataUrl(p['icon']),
      locales: parseMarketplaceLocales(p),
      toolCount: null,
      stepCount: null,
      updateVersion,
      listingId,
      origin,
      agents: 'all',
      isProblem: pluginIsProblem,
      hasUpdate: held !== null || available !== null,
      availableUpdateRevision: available === null ? undefined : (typeof revision === 'string' ? revision : ''),
    });

    fingerprints.push(id);
    fingerprints.push(name);
    if (slug.length > 0) fingerprints.push(slug);
    if (listingId !== null) fingerprints.push(listingId);
  }

  const skillsRec = asRecord(sources.skills);
  if (skillsRec !== null) {
    const builtIns = asArray(skillsRec['builtIn']);
    for (let i = 0; i < builtIns.length; i++) {
      const b = asRecord(builtIns[i]);
      if (b === null) continue;
      const rawName = asTrimmedString(b['name']);
      if (rawName.length === 0) continue;
      items.push({
        id: `builtin-skill:${rawName}`,
        kind: 'skill',
        name: formatMarketplaceDisplayTitle(rawName),
        description: asTrimmedString(b['description']),
        sourceLabel: 'built-in',
        publisher: YUYU_NAME,
        version: null,
        enabled: true,
        builtIn: true,
        external: false,
        status: 'ready',
        statusDetail: null,
        needsAttention: false,
        attentionReason: null,
        iconDataUrl: null,
        locales: parseMarketplaceLocales(b),
        toolCount: null,
        stepCount: null,
        updateVersion: null,
        listingId: null,
        origin: null,
      });
      fingerprints.push(rawName);
    }

    const ownSkills = asArray(skillsRec['own']);
    const seenExternalSkillKey = new Set<string>();
    for (let i = 0; i < ownSkills.length; i++) {
      const o = asRecord(ownSkills[i]);
      if (o === null) continue;
      const rawName = asTrimmedString(o['name']);
      if (rawName.length === 0) continue;
      const lowerName = rawName.toLowerCase();
      if (keptSkillNames.has(lowerName)) continue;
      const skillPath = asTrimmedString(o['path']);
      const dedupeKey = skillPath.length > 0 ? `${lowerName}@${skillPath.toLowerCase()}` : lowerName;
      if (seenExternalSkillKey.has(dedupeKey)) continue;
      seenExternalSkillKey.add(dedupeKey);

      const agentId = asTrimmedString(o['agentId']);
      attention.skillFound++;
      items.push({
        id: `external-skill:${dedupeKey}`,
        kind: 'skill',
        name: formatMarketplaceDisplayTitle(rawName),
        description: asTrimmedString(o['description']),
        sourceLabel: 'found-elsewhere',
        publisher: agentId,
        version: null,
        enabled: o['enabled'] !== false,
        builtIn: false,
        external: true,
        status: 'external',
        statusDetail: skillPath.length > 0 ? skillPath : (agentId.length > 0 ? agentId : null),
        needsAttention: false,
        attentionReason: null,
        iconDataUrl: null,
        locales: parseMarketplaceLocales(o),
        toolCount: null,
        stepCount: null,
        updateVersion: null,
        listingId: null,
        origin: skillPath.length > 0 ? skillPath : null,
      });
      fingerprints.push(rawName);
    }
  }

  const rawWorkflowList = Array.isArray(sources.workflows)
    ? asArray(sources.workflows)
    : asArray(asRecord(sources.workflows)?.['workflows']);
  for (let i = 0; i < rawWorkflowList.length; i++) {
    const wf = asRecord(rawWorkflowList[i]);
    if (wf === null) continue;
    const id = asTrimmedString(wf['id']);
    const workflowBody = asRecord(wf['workflow']);
    const name = asTrimmedString(wf['name']) || asTrimmedString(workflowBody?.['name']);
    if (id.length === 0 || name.length === 0) continue;

    const description = asTrimmedString(wf['description']) || asTrimmedString(workflowBody?.['description']);
    const locales = workflowBody !== null
      ? parseMarketplaceLocales(workflowBody)
      : parseMarketplaceLocales(wf);
    const stepsArr = asArray(workflowBody !== null ? workflowBody['steps'] : wf['steps']);
    const enabled = wf['enabled'] !== false && wf['hidden'] !== true;
    const approved = wf['approved'] !== false && wf['approval'] !== 'pending' && wf['approval'] !== 'changed';
    const originObj = asRecord(wf['origin']);
    const listingId = asOptionalString(originObj?.['listingId']) ?? asOptionalString(wf['listingId']);
    const version = asOptionalString(originObj?.['version']) ?? asOptionalString(wf['version']);

    let status: MarketplaceInstalledStatus = enabled ? 'ready' : 'off';
    let needsAttention = false;
    let attentionReason: string | null = null;
    let attentionKind: MarketplaceAttentionKind | undefined = undefined;
    let updateVersion: string | null = null;

    if (!approved) {
      status = 'needs_review';
      needsAttention = true;
      attentionReason = 'Needs approval';
      attentionKind = 'needs_approval';
      attention.workflowApproval++;
    } else if (listingId !== null) {
      installedListingIds.push(listingId);
      const standing = standings.get(listingId);
      if (standing !== undefined && standing.current !== null && version !== null &&
        (standing.state === 'listed' || standing.state === 'unlisted') &&
        compareMarketplaceVersions(standing.current, version) > 0) {
        updateVersion = standing.current;
        status = 'update_available';
        needsAttention = true;
        attentionKind = 'needs_approval';
        attention.workflowApproval++;
      }
    }

    items.push({
      id,
      kind: 'workflow',
      name,
      description,
      sourceLabel: listingId !== null ? 'marketplace' : 'local',
      publisher: asTrimmedString(originObj?.['handle']) || 'Yours',
      version,
      enabled,
      builtIn: false,
      external: false,
      status,
      statusDetail: null,
      needsAttention,
      attentionReason,
      attentionKind,
      iconDataUrl: null,
      locales,
      toolCount: null,
      stepCount: stepsArr.length > 0 ? stepsArr.length : null,
      updateVersion,
      listingId,
      origin: asOptionalString(wf['path']),
      agents: 'all',
      isProblem: !approved || updateVersion !== null,
      hasUpdate: updateVersion !== null,
    });

    fingerprints.push(id);
    fingerprints.push(name);
    if (listingId !== null) fingerprints.push(listingId);
  }

  // 7. Installed themes from themes.get (adds fingerprints & standings update checks)
  const rawThemesObj = asRecord(sources.themes);
  const rawThemesArr = Array.isArray(sources.themes)
    ? asArray(sources.themes)
    : asArray(rawThemesObj?.['installed'] ?? rawThemesObj?.['themes']);
  let installedThemesCount = 0;
  for (let i = 0; i < rawThemesArr.length; i++) {
    const t = asRecord(rawThemesArr[i]);
    if (t === null) continue;
    const id = asTrimmedString(t['id']);
    if (id.length === 0 || id === 'kettu' || t['builtin'] === true) continue;
    installedThemesCount++;
    const themeBody = asRecord(t['theme']);
    const name = asTrimmedString(themeBody?.['name']) || asTrimmedString(t['name']) || id;
    const mkt = asRecord(t['marketplace']);
    const listingId = asOptionalString(mkt?.['listingId']);
    const version = asOptionalString(mkt?.['version']) ?? asOptionalString(themeBody?.['version']) ?? asOptionalString(t['version']);
    fingerprints.push(id);
    if (name.length > 0) fingerprints.push(name);
    if (listingId !== null) {
      fingerprints.push(listingId);
      fingerprints.push(`kettu:${listingId}`);
      installedListingIds.push(listingId);
      const standing = standings.get(listingId);
      if (standing !== undefined && standing.current !== null && version !== null &&
        (standing.state === 'listed' || standing.state === 'unlisted') &&
        compareMarketplaceVersions(standing.current, version) > 0) {
        attention.updatesAvailable++;
      }
    }
  }

  // Stable sort so built-in MCP stays first, followed by attention, enabled, and external items.
  items.sort((a: MarketplaceInstalledItem, b: MarketplaceInstalledItem): number => {
    const ra = installedSortRank(a);
    const rb = installedSortRank(b);
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });

  const counts: MarketplaceCategoryCounts = {
    all: items.length,
    plugin: 0,
    skill: 0,
    mcp: 0,
    workflow: 0,
    theme: installedThemesCount,
  };
  let attentionCount = 0;
  let problemCount = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === 'plugin') counts.plugin++;
    else if (item.kind === 'skill') counts.skill++;
    else if (item.kind === 'mcp') counts.mcp++;
    else if (item.kind === 'workflow') counts.workflow++;
    else if (item.kind === 'theme') counts.theme++;
    if (item.needsAttention) attentionCount++;
    if (item.isProblem === true) problemCount++;
  }

  return {
    items,
    attentionCount,
    problemCount,
    attentionCounts: attention,
    installedListingIds,
    installedFingerprints: fingerprints,
    unread: sources.unread,
    counts,
  };
}

export function marketplaceAttentionReason(item: MarketplaceInstalledItem, language: string): string {
  if (item.mcpFailureZh && language.toLowerCase().startsWith('zh')) return item.mcpFailureZh;
  return item.attentionReason ?? item.statusDetail ?? '';
}

export function filterInstalledItems(
  items: ReadonlyArray<MarketplaceInstalledItem>,
  category: MarketplaceCategory,
  query: string,
  language: string,
): MarketplaceInstalledItem[] {
  const trimmed = query.trim().toLowerCase();
  const terms = trimmed.length > 0 ? trimmed.split(/\s+/) : [];
  const out: MarketplaceInstalledItem[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (category !== 'all' && item.kind !== category) continue;
    if (terms.length > 0) {
      const localized = resolveMarketplaceLocalizedText(item.name, item.description, item.locales, language);
      const haystack = [
        localized.title,
        localized.description,
        item.name,
        item.description,
        item.publisher,
        item.sourceLabel,
        item.kind,
        item.mcpFailureZh ? marketplaceAttentionReason(item, language) : item.statusDetail ?? '',
      ].join(' ').toLowerCase();
      let ok = true;
      for (let t = 0; t < terms.length; t++) {
        if (terms[t].length > 0 && !haystack.includes(terms[t])) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
    }
    out.push(item);
  }

  out.sort((a: MarketplaceInstalledItem, b: MarketplaceInstalledItem): number => {
    const aBuiltInMcp = a.kind === 'mcp' && a.builtIn ? 0 : 1;
    const bBuiltInMcp = b.kind === 'mcp' && b.builtIn ? 0 : 1;
    if (aBuiltInMcp !== bBuiltInMcp) return aBuiltInMcp - bBuiltInMcp;
    const ra = installedSortRank(a);
    const rb = installedSortRank(b);
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });
  return out;
}

export function formatAttentionBannerText(summary: MarketplaceInstalledSummary, language: string): string {
  if (summary.attentionCount <= 0) return '';
  const zh = language.toLowerCase().startsWith('zh');
  const c = summary.attentionCounts;
  const parts: string[] = [];

  if (c.pluginSetup > 0) {
    parts.push(zh
      ? `${c.pluginSetup} 个插件待配置`
      : (c.pluginSetup === 1 ? '1 plugin needs setup' : `${c.pluginSetup} plugins need setup`));
  }
  if (c.mcpAuth > 0) {
    parts.push(zh
      ? `${c.mcpAuth} 个 MCP 需重新连接`
      : (c.mcpAuth === 1 ? '1 MCP needs sign-in' : `${c.mcpAuth} MCP need sign-in`));
  }
  if (c.mcpKeys > 0) {
    parts.push(zh
      ? `${c.mcpKeys} 个 MCP 的密钥待确认`
      : (c.mcpKeys === 1 ? '1 MCP needs its keys confirmed' : `${c.mcpKeys} MCP need their keys confirmed`));
  }
  if (c.mcpToolsChanged > 0) {
    parts.push(zh ? `${c.mcpToolsChanged} 个 MCP 工具已变化` : `${c.mcpToolsChanged} MCP tools changed`);
  }
  if (c.mcpFound > 0) {
    parts.push(zh ? `发现 ${c.mcpFound} 个外部 MCP` : `${c.mcpFound} MCP found`);
  }
  if (c.workflowApproval > 0) {
    parts.push(zh
      ? `${c.workflowApproval} 个工作流待批准`
      : (c.workflowApproval === 1 ? '1 workflow awaiting approval' : `${c.workflowApproval} workflows awaiting approval`));
  }
  if (c.pluginUpdate + c.updatesAvailable > 0) {
    const n = c.pluginUpdate + c.updatesAvailable;
    parts.push(zh ? `${n} 项有更新` : (n === 1 ? '1 update available' : `${n} updates available`));
  }
  if (c.pluginError + c.mcpError > 0) {
    const n = c.pluginError + c.mcpError;
    parts.push(zh ? `${n} 项异常` : (n === 1 ? '1 issue' : `${n} issues`));
  }

  if (parts.length > 0) {
    return parts.slice(0, 2).join(' · ');
  }
  return zh
    ? `${summary.attentionCount} 项需要处理`
    : (summary.attentionCount === 1 ? '1 item needs attention' : `${summary.attentionCount} items need attention`);
}

// ============================================================================
// ============================================================================

function resolvePublishedReviewState(
  listing: WireRecord,
  visibility: MarketplaceVisibility,
): PublishedReviewState {
  const takenDown = asRecord(listing['takenDown']);
  if (takenDown !== null) {
    return {
      status: 'taken_down',
      detail: asOptionalString(takenDown['reason']),
      latestVersion: asOptionalString(listing['current']),
    };
  }

  const versions = asArray(listing['versions']);
  let heldVersion: string | null = null;
  let latestRefusedVersion: string | null = null;
  let latestRefusedReason: string | null = null;
  let highestLiveOrHeld: string | null = null;
  let highestVersion: string | null = asOptionalString(listing['current']);

  for (let i = 0; i < versions.length; i++) {
    const v = asRecord(versions[i]);
    if (v === null) continue;
    const ver = asTrimmedString(v['version']);
    const st = asTrimmedString(v['status']).toLowerCase();
    if (ver.length > 0 && (highestVersion === null || compareMarketplaceVersions(ver, highestVersion) > 0)) {
      highestVersion = ver;
    }
    if (st === 'live' || st === 'published') {
      if (ver.length > 0 && (highestLiveOrHeld === null || compareMarketplaceVersions(ver, highestLiveOrHeld) > 0)) {
        highestLiveOrHeld = ver;
      }
    } else if (st === 'held' || st === 'in_review' || st === 'pending' || st === 'pending_review') {
      if (ver.length > 0 && (heldVersion === null || compareMarketplaceVersions(ver, heldVersion) > 0)) {
        heldVersion = ver;
      }
      if (ver.length > 0 && (highestLiveOrHeld === null || compareMarketplaceVersions(ver, highestLiveOrHeld) > 0)) {
        highestLiveOrHeld = ver;
      }
    } else if (st === 'refused' || st === 'not_approved' || st === 'rejected') {
      if (ver.length > 0 && (latestRefusedVersion === null || compareMarketplaceVersions(ver, latestRefusedVersion) > 0)) {
        latestRefusedVersion = ver;
        const refusal = asRecord(v['refusal']);
        latestRefusedReason = asOptionalString(refusal?.['reason']) ?? asOptionalString(v['reason']);
      }
    }
  }

  const explicitStatus = asTrimmedString(listing['reviewStatus']).toLowerCase();
  if (explicitStatus === 'in_review' || explicitStatus === 'held') {
    return { status: 'in_review', detail: asOptionalString(listing['reviewReason']), latestVersion: highestVersion };
  }
  if (explicitStatus === 'not_approved' || explicitStatus === 'refused') {
    return { status: 'not_approved', detail: asOptionalString(listing['reviewReason']), latestVersion: highestVersion };
  }

  if (latestRefusedVersion !== null &&
    (highestLiveOrHeld === null || compareMarketplaceVersions(latestRefusedVersion, highestLiveOrHeld) > 0)) {
    return {
      status: 'not_approved',
      detail: latestRefusedReason,
      latestVersion: latestRefusedVersion,
    };
  }

  if (heldVersion !== null) {
    return {
      status: 'in_review',
      detail: null,
      latestVersion: heldVersion,
    };
  }

  if (visibility === 'private') {
    return { status: 'only_me', detail: null, latestVersion: highestVersion };
  }
  if (visibility === 'unlisted') {
    return { status: 'unlisted', detail: null, latestVersion: highestVersion };
  }
  return { status: 'published', detail: null, latestVersion: highestVersion };
}

function publishedReviewRank(item: MarketplacePublishedItem): number {
  if (item.isDraft) return 0;
  if (item.reviewStatus === 'not_approved' || item.reviewStatus === 'taken_down') return 1;
  if (item.reviewStatus === 'in_review') return 2;
  if (item.reviewStatus === 'published') return 3;
  if (item.reviewStatus === 'only_me') return 4;
  return 5;
}

export function parseMarketplacePublished(raw: Object | null | undefined): MarketplacePublishedResult | null {
  const rec = asRecord(raw);
  if (rec === null) return null;

  const accountRec = asRecord(rec['account']);
  const mineRec = asRecord(rec['mine']);
  const iconsRec = asRecord(rec['icons']);
  const error = asOptionalString(rec['error']);

  const keys = Object.keys(rec);
  const hasKnownShape = keys.includes('account')
    || keys.includes('mine')
    || Array.isArray(rec['listings'])
    || Array.isArray(rec['drafts']);
  if (!hasKnownShape) return null;

  const signedIn = accountRec !== null || (rec['signedIn'] === true) || (mineRec !== null && rec['account'] !== null);
  const publisherRec = mineRec !== null ? asRecord(mineRec['publisher']) : asRecord(rec['publisher']);
  const storageRec = mineRec !== null ? asRecord(mineRec['storage']) : asRecord(rec['storage']);

  const originsRec = asRecord(rec['origins']);
  const rawListings = mineRec !== null ? asArray(mineRec['listings']) : asArray(rec['listings']);
  const items: MarketplacePublishedItem[] = [];
  for (let i = 0; i < rawListings.length; i++) {
    const l = asRecord(rawListings[i]);
    if (l === null) continue;
    const id = asTrimmedString(l['id']);
    const name = asTrimmedString(l['name']) || asTrimmedString(l['title']);
    if (id.length === 0 || name.length === 0) continue;

    const visibility = normalizeVisibility(l['visibility']);
    const review = resolvePublishedReviewState(l, visibility);
    const installsRec = asRecord(l['installs']);
    const total = installsRec !== null
      ? (asFiniteNumber(installsRec['total']) ?? 0)
      : (asFiniteNumber(l['installs']) ?? 0);
    const week = installsRec !== null ? (asFiniteNumber(installsRec['week']) ?? 0) : 0;
    const installsDays: number[] = [];
    if (installsRec !== null && Array.isArray(installsRec['days'])) {
      const rawDays = installsRec['days'] as unknown[];
      for (let d = 0; d < rawDays.length; d++) {
        const val = asFiniteNumber(rawDays[d]);
        installsDays.push(val !== null ? Math.max(0, Math.round(val)) : 0);
      }
    }

    const parsedVersions: MarketplacePublishedVersion[] = [];
    const rawVers = asArray(l['versions']);
    for (let vIdx = 0; vIdx < rawVers.length; vIdx++) {
      const vObj = asRecord(rawVers[vIdx]);
      if (vObj === null) continue;
      const ver = asTrimmedString(vObj['version']);
      if (ver.length === 0) continue;
      const rawChecks = asArray(vObj['checks']);
      const checks: MarketplaceVersionCheck[] = [];
      for (let cIdx = 0; cIdx < rawChecks.length; cIdx++) {
        const cObj = asRecord(rawChecks[cIdx]);
        if (cObj === null) continue;
        const chkName = asTrimmedString(cObj['check']);
        if (chkName.length === 0) continue;
        checks.push({
          check: chkName,
          target: asOptionalString(cObj['target']),
          result: asTrimmedString(cObj['result']) === 'skipped' ? 'skipped' : 'passed',
          note: asOptionalString(cObj['note']),
        });
      }
      const refusalRec = asRecord(vObj['refusal']);
      parsedVersions.push({
        version: ver,
        notes: asTrimmedString(vObj['notes']),
        status: asTrimmedString(vObj['status']) || 'unknown',
        bytes: Math.max(0, Math.round(asFiniteNumber(vObj['bytes']) ?? 0)),
        files: Math.max(0, Math.round(asFiniteNumber(vObj['files']) ?? 0)),
        checks,
        agent: asOptionalString(vObj['agent']),
        session: asOptionalString(vObj['session']),
        refusalReason: asOptionalString(refusalRec?.['reason']) ?? asOptionalString(vObj['reason']),
        refusalAt: asOptionalString(refusalRec?.['at']),
        publishedAt: asTrimmedString(vObj['publishedAt']),
      });
    }

    const originRec = originsRec !== null ? asRecord(originsRec[id]) : null;
    const originPath = originRec !== null ? asOptionalString(originRec['path']) : null;
    const originSessions: Record<string, string> = {};
    const rawOriginSessions = originRec !== null ? asRecord(originRec['sessions']) : null;
    if (rawOriginSessions !== null) {
      const sKeys = Object.keys(rawOriginSessions);
      for (let sk = 0; sk < sKeys.length; sk++) {
        const sessId = asOptionalString(rawOriginSessions[sKeys[sk]]);
        if (sessId !== null) originSessions[sKeys[sk]] = sessId;
      }
    }

    const iconFromMap = iconsRec !== null ? asSafeIconDataUrl(iconsRec[id]) : null;
    const iconFromListing = asSafeIconDataUrl(l['icon']);

    items.push({
      id,
      kind: normalizeMarketplaceKind(l['kind']),
      name,
      description: asTrimmedString(l['description']),
      handle: asTrimmedString(l['handle']) || asTrimmedString(publisherRec?.['handle']),
      slug: asTrimmedString(l['slug']),
      official: l['official'] === true,
      visibility,
      reviewStatus: review.status,
      reviewDetail: review.detail,
      currentVersion: asOptionalString(l['current']) ?? asOptionalString(l['version']),
      latestVersion: review.latestVersion,
      installsTotal: Math.max(0, Math.round(total)),
      installsWeek: Math.max(0, Math.round(week)),
      updatedAt: asTrimmedString(l['updatedAt']),
      iconDataUrl: iconFromMap ?? iconFromListing,
      locales: parseMarketplaceLocales(l),
      isDraft: false,
      about: asTrimmedString(l['about']),
      installsDays,
      versions: parsedVersions,
      draftId: null,
      draftPath: null,
      draftSessionId: null,
      draftSessionTitle: null,
      draftAgentId: null,
      originPath,
      originSessions,
      installable: l['installable'] !== false,
    });
  }

  const rawDrafts = asArray(rec['drafts']);
  const drafts: MarketplacePublishedItem[] = [];
  for (let i = 0; i < rawDrafts.length; i++) {
    const d = asRecord(rawDrafts[i]);
    if (d === null) continue;
    const id = asTrimmedString(d['id']);
    const manifest = asRecord(d['manifest']);
    const name = asTrimmedString(manifest?.['name']) || asTrimmedString(d['name']);
    if (id.length === 0 || name.length === 0) continue;

    const draftErr = asOptionalString(d['error']);
    const visibility = normalizeVisibility(manifest?.['visibility']);
    drafts.push({
      id: `draft:${id}`,
      kind: normalizeMarketplaceKind(manifest?.['kind']),
      name,
      description: asTrimmedString(manifest?.['description']),
      handle: asTrimmedString(publisherRec?.['handle']),
      slug: asTrimmedString(manifest?.['slug']) || id,
      official: false,
      visibility,
      reviewStatus: draftErr !== null ? 'not_approved' : (visibility === 'private' ? 'only_me' : 'in_review'),
      reviewDetail: draftErr,
      currentVersion: asOptionalString(manifest?.['version']),
      latestVersion: asOptionalString(manifest?.['version']),
      installsTotal: 0,
      installsWeek: 0,
      updatedAt: '',
      iconDataUrl: null,
      locales: manifest !== null ? parseMarketplaceLocales(manifest) : {},
      isDraft: true,
      draftId: id,
      draftPath: asOptionalString(d['path']),
      draftSessionId: asOptionalString(d['sessionId']),
      draftSessionTitle: asOptionalString(d['sessionTitle']),
      draftAgentId: asOptionalString(d['agentId']),
    });
  }

  items.sort((a: MarketplacePublishedItem, b: MarketplacePublishedItem): number => {
    const ra = publishedReviewRank(a);
    const rb = publishedReviewRank(b);
    if (ra !== rb) return ra - rb;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return {
    signedIn,
    account: marketplaceAccount(raw),
    accountName: accountRec !== null ? asOptionalString(accountRec['name']) : null,
    accountEmail: accountRec !== null ? asOptionalString(accountRec['email']) : null,
    publisherHandle: publisherRec !== null ? asOptionalString(publisherRec['handle']) : null,
    publisherSince: publisherRec !== null ? asOptionalString(publisherRec['since']) : null,
    storageBytes: Math.max(0, Math.round(asFiniteNumber(storageRec?.['bytes']) ?? 0)),
    storageLimit: Math.max(0, Math.round(asFiniteNumber(storageRec?.['limit']) ?? 0)),
    items,
    drafts,
    error,
  };
}

export function filterPublishedItems(
  published: MarketplacePublishedResult | null,
  query: string,
  language: string,
): MarketplacePublishedItem[] {
  if (published === null) return [];
  const all = published.drafts.concat(published.items);
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return all;

  const terms = trimmed.split(/\s+/);
  const out: MarketplacePublishedItem[] = [];
  for (let i = 0; i < all.length; i++) {
    const item = all[i];
    const localized = resolveMarketplaceLocalizedText(item.name, item.description, item.locales, language);
    const haystack = [
      localized.title,
      localized.description,
      item.name,
      item.description,
      item.slug,
      item.handle,
      item.kind,
      item.reviewStatus,
      marketplaceReviewStatusLabel(item.reviewStatus, language),
      item.reviewDetail ?? '',
    ].join(' ').toLowerCase();
    let ok = true;
    for (let t = 0; t < terms.length; t++) {
      if (terms[t].length > 0 && !haystack.includes(terms[t])) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(item);
  }
  return out;
}

export function marketplaceReviewStatusLabel(status: MarketplaceReviewStatus, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (status === 'published') return zh ? '已发布' : 'Published';
  if (status === 'in_review') return zh ? '审核中' : 'In review';
  if (status === 'not_approved') return zh ? '未通过' : 'Not approved';
  if (status === 'only_me') return zh ? '仅自己' : 'Only me';
  if (status === 'unlisted') return zh ? '已下架' : 'Unlisted';
  return zh ? '已移除' : 'Taken down';
}
