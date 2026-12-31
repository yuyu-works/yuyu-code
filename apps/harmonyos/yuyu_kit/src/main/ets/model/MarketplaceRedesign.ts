// Pure domain logic and wire decoders for the two-space Marketplace experience.
// Strict ArkTS compatible: no `any`, no object spread, no Node or DOM globals.

import type {
  MarketThemeSummary,
  MarketplaceAddsGroup,
  MarketplaceCategory,
  MarketplaceDiscoverItem,
  MarketplaceItemKind,
  MarketplacePublishedResult,
} from './MarketplaceModels';
import { parseHttpOrigin } from '../protocol/Relay';
import { visibleText } from './PermissionTarget';
import { YUYU_CHINESE_NAME, YUYU_MARKET_PUBLISHER, YUYU_NAME } from '../yuyu/YuyuBrand';
import {
  filterDiscoverItems,
  marketThemePinnedMode,
  marketThemeTotalContrastIssues,
  parseMarketThemeSummary,
  resolveMarketplaceLocalizedText,
} from './MarketplaceModels';
import {
  formatMemoryLayerList,
  isMemoryLayerValue,
  pickMemoryBackendText,
} from './MemoryModels';
import type {
  PluginMemoryBackendDecl,
  PluginMemoryCapabilities,
} from './MemoryModels';
import type { PluginAllowanceItem } from './HostAdminModels';
import type { MemoryLayer } from './ThreadRequestModels';

/** Top-level two-space segment ids: Discover and Installed. */
export type MarketplacePrimarySpace = 'discover' | 'installed';

/** Fixed two-space order for the segmented control. */
export const MARKETPLACE_PRIMARY_SPACES: ReadonlyArray<MarketplacePrimarySpace> = [
  'discover',
  'installed',
];

/** Single trust signal per row/card (D2): verified badge OR community install count, never both. */
export type MarketplaceTrustSignalKind = 'verified' | 'installs' | 'none';

export interface MarketplaceTrustSignal {
  kind: MarketplaceTrustSignalKind;
  installs: number | null;
}

/** Use-based Discover section identifier. */
export type DiscoverSectionId =
  | 'featured'
  | 'development'
  | 'design'
  | 'documents'
  | 'bots'
  | 'from_kettu'
  | 'community'
  | 'more';

export interface DiscoverSectionGroup {
  id: DiscoverSectionId;
  items: MarketplaceDiscoverItem[];
  totalCount: number;
  previewLimit: number;
}

/** Per-kind hit counts for Discover search results. */
export interface DiscoverSearchCounts {
  all: number;
  plugin: number;
  skill: number;
  mcp: number;
  workflow: number;
  theme: number;
}

/** How tapping Install on a Discover item should proceed. */
export type MarketplaceInstallMode =
  | 'one_tap_skill'
  | 'one_tap_workflow'
  | 'one_tap_theme'
  | 'plugin_consent'
  | 'mcp_bundle'
  | 'mcp_sheet';

/** One fact row inside the "Before you install" grouped list. */
export interface BeforeInstallFact {
  id: string;
  icon: string;
  title: string;
  subtitle: string;
  chips?: string[];
}

/** Parsed MCP spec input field from a catalog server or community listing. */
export interface DiscoverMcpInputField {
  name: string;
  title: string;
  description: string;
  secret: boolean;
  required: boolean;
  defaultValue: string;
  location: 'header' | 'env';
}

/** A listing's long description as shown, and whether it is English standing in for a missing translation. */
export interface MarketplaceShownAbout {
  text: string;
  englishFallback: boolean;
}

/** Parsed `market.communityListing` detail payload. */
export interface CommunityListingDetail {
  state: 'listed' | 'taken-down' | 'gone';
  id: string;
  name: string;
  handle: string;
  slug: string;
  kind: MarketplaceItemKind;
  description: string;
  about: string;
  /** The long description's translations, by locale. */
  aboutLocales: Record<string, string>;
  official: boolean;
  version: string | null;
  versions: string[];
  installs: number | null;
  updatedAt: string;
  iconDataUrl: string | null;
  addsGroups: MarketplaceAddsGroup[];
  serverId: string | null;
  serverTitle: string | null;
  serverVersion: string | null;
  serverRepository: string | null;
  serverWebsite: string | null;
  serverSpecRaw: Object | null;
  serverOauthFlow: 'browser' | 'device' | null;
  serverInputs: DiscoverMcpInputField[];
  hasBundle: boolean;
  bundleSize: number | null;
  mine: boolean;
  themeSummary?: MarketThemeSummary | null;
  themeImageDataUrl?: string | null;
}

/** One step inside a workflow preview fetched from `market.communityWorkflow`. */
export interface CommunityWorkflowStep {
  id: string;
  name: string;
  description: string;
  by: 'agent' | 'you';
  waitsForYou: boolean;
  differentAgent: boolean;
}

/** Parsed `market.communityWorkflow` payload. */
export interface CommunityWorkflowDetail {
  version: string;
  steps: CommunityWorkflowStep[];
  problem: string | null;
  worktree: boolean;
}

/** One item listed inside a `plugins.inspect` plan. */
export interface InspectedPluginNamedItem {
  name: string;
  title: string;
  description: string;
  path: string;
}

export interface InspectedServerTarget {
  name: string;
  command: boolean;
  target: string;
}

/** Parsed `plugins.inspect` response (`PluginPlan`). */
export interface InspectedPluginPlan {
  /** Complete wire contents, including fields the summary does not display. */
  consent: string | null;
  sourceKind: string;
  sourceValue: string;
  token: string;
  name: string;
  title: string;
  description: string;
  version: string | null;
  author: string | null;
  homepage: string | null;
  repository: string | null;
  license: string | null;
  iconDataUrl: string | null;
  skills: InspectedPluginNamedItem[];
  commands: InspectedPluginNamedItem[];
  roles: InspectedPluginNamedItem[];
  workflows: InspectedPluginNamedItem[];
  themes: InspectedPluginNamedItem[];
  templates: InspectedPluginNamedItem[];
  servers: string[];
  serverTargets: InspectedServerTarget[];
  incompleteServers: boolean;
  views: string[];
  mentions: string[];
  tools: string[];
  hasScript: boolean;
  memoryBackend?: PluginMemoryBackendDecl | null;
  permissions: string[];
  allows: PluginAllowanceItem[];
  native: boolean;
  nativePrograms: string[];
  nativeSource: string | null;
  replaces: string | null;
  blocked: string | null;
  warnings: string[];
}

/** One user_config input field from an `.mcpb` bundle plan. */
export interface BundleInputField {
  key: string;
  title: string;
  description: string;
  type: 'string' | 'number' | 'boolean' | 'directory' | 'file';
  secret: boolean;
  required: boolean;
  defaultValue: string;
  env: string | null;
  args: boolean;
}

/** Parsed `market.bundlePrepare` / `market.bundlePrepareLocal` response. */
export interface ParsedBundlePlan {
  serverId?: string | null;
  replaces?: string | null;
  token: string | null;
  name: string;
  version: string;
  type: string;
  runs: string;
  inputs: BundleInputField[];
  blocked: string | null;
  previous: Record<string, string>;
}

/** Parsed `market.skillFiles` response. */
export interface ParsedSkillFiles {
  name: string;
  description: string;
  skillMd: string;
  files: ParsedSkillFileEntry[];
  truncated: boolean;
}

export interface ParsedSkillFileEntry {
  path: string;
  size: number;
}

/** Stored skill entry in `settings.marketplace.skills`. */
export interface KeptMarketSkill {
  id: string;
  name: string;
  description: string;
  source: string;
  origin: string;
  version: string | null;
  agents: 'all' | string[];
  on: boolean;
  raw?: Object;
}

/** Parsed `market.checkFolder` response (`PublishPlan`). */
export interface ParsedPublishProblem {
  path: string | null;
  message: string;
}

export interface ParsedPublishPlan {
  hasAsk: boolean;
  name: string;
  slug: string;
  kind: MarketplaceItemKind;
  rawKind: string;
  description: string;
  listingId: string | null;
  version: string | null;
  previous: string | null;
  visibility: 'public' | 'private' | 'unlisted';
  notes: string;
  folder: string;
  manifest: string | null;
  fileCount: number;
  bytes: number;
  suggestedHandle: string | null;
  addsGroups: MarketplaceAddsGroup[];
  runs: string[];
  problems: ParsedPublishProblem[];
  convertible: string | null;
}

type WireRec = Record<string, unknown>;

function recOf(v: unknown): WireRec | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as WireRec) : null;
}

function arrOf(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function strOf(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function optStrOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function numOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function strListOf(v: unknown): string[] {
  const arr = arrOf(v);
  const out: string[] = [];
  for (let i = 0; i < arr.length; i++) {
    const s = strOf(arr[i]);
    if (s.length > 0) out.push(s);
  }
  return out;
}

function safeDataIcon(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    return t.startsWith('data:image/') ? t : null;
  }
  const r = recOf(v);
  if (r !== null) {
    const u = strOf(r['dataUrl']) || strOf(r['data']) || strOf(r['url']);
    return u.startsWith('data:image/') ? u : null;
  }
  return null;
}

function mapRawKind(raw: string): MarketplaceItemKind {
  const lower = raw.toLowerCase();
  if (lower === 'skill' || lower === 'skills') return 'skill';
  if (lower === 'mcp' || lower === 'mcp-server' || lower === 'mcp_server' || lower === 'server') return 'mcp';
  if (lower === 'workflow' || lower === 'workflows') return 'workflow';
  if (lower === 'theme' || lower === 'themes') return 'theme';
  return 'plugin';
}

// ---------------------------------------------------------------------------
// D2 trust signal & copy helpers
// ---------------------------------------------------------------------------

/** Returns true when a Discover item's publisher carries the blue verified badge. */
export function isVerifiedDiscoverItem(item: MarketplaceDiscoverItem): boolean {
  return item.official || item.trust === 'verified';
}

/**
 * Resolves the single trust signal shown on a Discover row or item header (D2):
 * - Verified/official publishers get the blue badge only.
 * - Non-verified community publishers get install count only (when available).
 * - Registry MCP servers never get install counts.
 */
export function resolveDiscoverTrustSignal(item: MarketplaceDiscoverItem): MarketplaceTrustSignal {
  if (isVerifiedDiscoverItem(item)) {
    return { kind: 'verified', installs: null };
  }
  if (item.source === 'community' && item.installs !== null && item.installs > 0) {
    return { kind: 'installs', installs: item.installs };
  }
  return { kind: 'none', installs: null };
}

/** Formats a compact install count such as "640 installs" or "1.2k installs". */
export function formatCompactInstalls(count: number, language: string): string {
  const safe = Math.max(0, Math.round(count));
  const zh = language.toLowerCase().startsWith('zh');
  let numText = String(safe);
  if (safe >= 1000000) {
    const m = (safe / 1000000).toFixed(1).replace(/\.0$/, '');
    numText = `${m}M`;
  } else if (safe >= 1000) {
    const k = (safe / 1000).toFixed(1).replace(/\.0$/, '');
    numText = `${k}k`;
  }
  if (zh) return `${numText} 次安装`;
  return safe === 1 ? '1 install' : `${numText} installs`;
}

/** Returns display name for an item kind matching the phone frames ("MCP server", "Plugin", "Skill", "Workflow"). */
export function formatItemKindFull(kind: MarketplaceItemKind, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  if (kind === 'plugin') return zh ? '\u63d2\u4ef6' : 'Plugin';
  if (kind === 'skill') return 'Skill';
  if (kind === 'mcp') return zh ? 'MCP \u670d\u52a1\u5668' : 'MCP server';
  if (kind === 'theme') return zh ? '\u4e3b\u9898' : 'Theme';
  return 'Workflow';
}

/** Formats publisher display text (prefixing community handles with `@` when appropriate). */
export function formatDiscoverPublisherName(item: MarketplaceDiscoverItem): string {
  const lowerPub = item.publisher.toLowerCase();
  if (item.official && (lowerPub === YUYU_MARKET_PUBLISHER || lowerPub === 'kettu-labs')) {
    return YUYU_NAME;
  }
  if (item.source === 'community' && !item.official && item.publisher.length > 0 && !item.publisher.startsWith('@')) {
    return `@${item.publisher}`;
  }
  return item.publisher;
}

/**
 * Formats the Discover row metadata line: `<publisher> · <kind>` (omitting `<kind>` inside a
 * kind-filtered list), appending `<N> installs` only for non-verified community listings (D2).
 */
export function formatDiscoverMetaLine(
  item: MarketplaceDiscoverItem,
  kindFiltered: boolean,
  language: string,
): string {
  const parts: string[] = [];
  const pub = formatDiscoverPublisherName(item);
  if (pub.length > 0) parts.push(pub);
  if (!kindFiltered) {
    parts.push(formatItemKindFull(item.kind, language));
  }
  const trust = resolveDiscoverTrustSignal(item);
  if (trust.kind === 'installs' && trust.installs !== null) {
    parts.push(formatCompactInstalls(trust.installs, language));
  }
  return parts.join(' · ');
}

/** Extracts a clean domain label from an HTTP(S) URL for sign-in prompts (e.g. "figma.com"). */
export function extractDomainLabel(rawUrl: string | null | undefined): string {
  if (rawUrl === null || rawUrl === undefined) return '';
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return '';
  const withoutScheme = trimmed.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  const slashIdx = withoutScheme.indexOf('/');
  const hostPort = slashIdx >= 0 ? withoutScheme.substring(0, slashIdx) : withoutScheme;
  const colonIdx = hostPort.indexOf(':');
  const host = (colonIdx >= 0 ? hostPort.substring(0, colonIdx) : hostPort).toLowerCase();
  if (host.startsWith('mcp.')) return host.substring(4);
  if (host.startsWith('api.')) return host.substring(4);
  if (host.startsWith('www.')) return host.substring(4);
  return host;
}

/** Formats a short calendar date such as "Nov 28" from an ISO timestamp. */
export function formatShortMarketDate(iso: string | null | undefined, language: string): string {
  if (iso === null || iso === undefined) return '';
  const trimmed = iso.trim();
  if (trimmed.length < 10) return '';
  const datePart = trimmed.substring(0, 10);
  const segs = datePart.split('-');
  if (segs.length !== 3) return '';
  const monthNum = parseInt(segs[1], 10);
  const dayNum = parseInt(segs[2], 10);
  if (!Number.isFinite(monthNum) || monthNum < 1 || monthNum > 12 || !Number.isFinite(dayNum)) {
    return '';
  }
  if (language.toLowerCase().startsWith('zh')) {
    return `${monthNum}月${dayNum}日`;
  }
  const months: ReadonlyArray<string> = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  return `${months[monthNum - 1]} ${dayNum}`;
}

// ---------------------------------------------------------------------------
// Discover use-based grouping & search counts
// ---------------------------------------------------------------------------

function mapItemToUseSection(item: MarketplaceDiscoverItem): DiscoverSectionId {
  if (item.kind === 'theme') {
    return item.official ? 'design' : 'community';
  }
  if (item.source === 'community' && !item.official) {
    return 'community';
  }
  const cat = (item.category ?? item.sectionId ?? '').toLowerCase();
  if (cat === 'design' || cat === 'frontend') return 'design';
  if (cat === 'data' || cat === 'documents' || cat === 'productivity') return 'documents';
  if (cat === 'bots' || cat === 'alerts' || cat === 'communication') return 'bots';
  if (item.kind === 'plugin' && item.addsGroups !== undefined) {
    for (let i = 0; i < item.addsGroups.length; i++) {
      const lbl = item.addsGroups[i].label.toLowerCase();
      if (lbl === 'channels' || lbl === 'botchannels' || lbl === 'bot_channels') {
        return 'bots';
      }
    }
  }
  if (
    cat === 'development' ||
    cat === 'backend' ||
    cat === 'security' ||
    cat === 'cloud' ||
    cat === 'automation' ||
    cat === 'research' ||
    cat === 'devtools'
  ) {
    return 'development';
  }
  if (item.kind === 'mcp' || item.kind === 'workflow' || item.kind === 'plugin' || item.kind === 'skill') {
    return 'development';
  }
  return 'more';
}

/** Computes per-kind search hit counts across the merged Discover catalog. */
export function computeDiscoverSearchCounts(
  items: ReadonlyArray<MarketplaceDiscoverItem>,
  query: string,
  language: string,
): DiscoverSearchCounts {
  const allMatches = filterDiscoverItems(items, 'all', query, language);
  const counts: DiscoverSearchCounts = {
    all: allMatches.length,
    plugin: 0,
    skill: 0,
    mcp: 0,
    workflow: 0,
    theme: 0,
  };
  for (let i = 0; i < allMatches.length; i++) {
    const k = allMatches[i].kind;
    if (k === 'plugin') counts.plugin++;
    else if (k === 'skill') counts.skill++;
    else if (k === 'mcp') counts.mcp++;
    else if (k === 'workflow') counts.workflow++;
    else if (k === 'theme') counts.theme++;
  }
  return counts;
}

/**
 * Organizes Discover items into honest use-based sections using only real catalog data:
 * - Workflow tab: "From Kettu" + "From the community".
 * - All tab: Featured (from real `featured` MCP section + official picks across kinds),
 *   Development, Design, Documents and data, Bots and alerts, From the community.
 * - Single non-workflow kind tab: same use groups filtered to that kind.
 */
export function buildDiscoverSections(
  items: ReadonlyArray<MarketplaceDiscoverItem>,
  category: MarketplaceCategory,
): DiscoverSectionGroup[] {
  const filtered: MarketplaceDiscoverItem[] = [];
  for (let i = 0; i < items.length; i++) {
    if (category === 'all' || items[i].kind === category) {
      filtered.push(items[i]);
    }
  }
  if (filtered.length === 0) return [];

  if (category === 'workflow' || category === 'theme') {
    const fromKettu: MarketplaceDiscoverItem[] = [];
    const fromCommunity: MarketplaceDiscoverItem[] = [];
    for (let i = 0; i < filtered.length; i++) {
      if (filtered[i].official) fromKettu.push(filtered[i]);
      else fromCommunity.push(filtered[i]);
    }
    const groups: DiscoverSectionGroup[] = [];
    if (fromKettu.length > 0) {
      groups.push({ id: 'from_kettu', items: fromKettu, totalCount: fromKettu.length, previewLimit: 8 });
    }
    if (fromCommunity.length > 0) {
      groups.push({ id: 'community', items: fromCommunity, totalCount: fromCommunity.length, previewLimit: 8 });
    }
    return groups;
  }

  const featuredItems: MarketplaceDiscoverItem[] = [];
  const featuredIds = new Set<string>();
  if (category === 'all') {
    // Pick up to one official/featured item per kind first so Featured reflects real catalog breadth.
    const kindsOrder: ReadonlyArray<MarketplaceItemKind> = ['mcp', 'plugin', 'skill', 'workflow', 'theme'];
    for (let k = 0; k < kindsOrder.length; k++) {
      const targetKind = kindsOrder[k];
      for (let i = 0; i < filtered.length; i++) {
        const it = filtered[i];
        if (it.kind !== targetKind) continue;
        const eligible = it.sectionId === 'featured' || it.official;
        if (!eligible || featuredIds.has(it.id)) continue;
        featuredIds.add(it.id);
        featuredItems.push(it);
        break;
      }
    }
    // Fill remaining slots (up to 4) from real `featured` catalog section items if present.
    for (let i = 0; i < filtered.length && featuredItems.length < 4; i++) {
      const it = filtered[i];
      if (it.sectionId === 'featured' && !featuredIds.has(it.id)) {
        featuredIds.add(it.id);
        featuredItems.push(it);
      }
    }
  }

  const buckets = new Map<DiscoverSectionId, MarketplaceDiscoverItem[]>();
  const bucketOrder: ReadonlyArray<DiscoverSectionId> = [
    'development',
    'design',
    'documents',
    'bots',
    'community',
    'more',
  ];
  for (let i = 0; i < bucketOrder.length; i++) {
    buckets.set(bucketOrder[i], []);
  }

  for (let i = 0; i < filtered.length; i++) {
    const it = filtered[i];
    const secId = mapItemToUseSection(it);
    const list = buckets.get(secId);
    if (list !== undefined) list.push(it);
  }

  const out: DiscoverSectionGroup[] = [];
  if (featuredItems.length > 0) {
    out.push({
      id: 'featured',
      items: featuredItems,
      totalCount: featuredItems.length,
      previewLimit: 4,
    });
  }
  for (let i = 0; i < bucketOrder.length; i++) {
    const secId = bucketOrder[i];
    const list = buckets.get(secId);
    if (list !== undefined && list.length > 0) {
      out.push({
        id: secId,
        items: list,
        totalCount: list.length,
        previewLimit: category === 'all' ? 3 : 6,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Install classification, unique MCP server name & "Before you install"
// ---------------------------------------------------------------------------

/** Classifies whether an item installs in one tap or requires a configuration/sign-in sheet. */
export function classifyMarketplaceInstallMode(
  item: MarketplaceDiscoverItem,
  detail: CommunityListingDetail | null,
): MarketplaceInstallMode {
  if (item.kind === 'skill') return 'one_tap_skill';
  if (item.kind === 'workflow') return 'one_tap_workflow';
  if (item.kind === 'theme') return 'one_tap_theme';
  if (item.kind === 'plugin') return 'plugin_consent';
  if (detail !== null && detail.hasBundle) return 'mcp_bundle';
  return 'mcp_sheet';
}

const VALID_MCP_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

/** Mirrors desktop `serverName(id, kept)` so newly installed MCP servers get clean, unique names. */
export function computeUniqueMcpServerName(id: string, existingNames: ReadonlyArray<string>): string {
  const slashParts = id.split('/');
  const last = slashParts[slashParts.length - 1] ?? id;
  const normalize = (text: string): string =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[^a-z0-9]+|[-_]+$/g, '');
  const stripped = last.replace(/^mcp[-_]?(server)?[-_]?|[-_]?mcp([-_]?server)?$/gi, '');
  const short = normalize(stripped);
  const candidate = (short.length > 0 ? short : normalize(last)).substring(0, 40);
  const base = VALID_MCP_NAME_RE.test(candidate) ? candidate : 'server';

  const taken = new Set<string>();
  taken.add('kettu');
  for (let i = 0; i < existingNames.length; i++) {
    taken.add(existingNames[i].toLowerCase());
  }
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const next = `${base}-${n}`;
    if (!taken.has(next)) return next;
  }
  return `${base}-${Date.now() % 10000}`;
}

/** Extracts user-fillable header/env fields from a raw MCP `spec` object. */
export function parseDiscoverMcpInputs(specRaw: Object | null | undefined): DiscoverMcpInputField[] {
  const spec = recOf(specRaw);
  if (spec === null) return [];
  const type = strOf(spec['type']).toLowerCase();
  const location: 'header' | 'env' = type === 'stdio' ? 'env' : 'header';
  const list = arrOf(location === 'env' ? spec['env'] : spec['headers']);
  const out: DiscoverMcpInputField[] = [];
  for (let i = 0; i < list.length; i++) {
    const entry = recOf(list[i]);
    if (entry === null || entry['input'] !== true) continue;
    const name = strOf(entry['name']);
    if (name.length === 0) continue;
    out.push({
      name,
      title: strOf(entry['title']) || name,
      description: strOf(entry['description']),
      secret: entry['secret'] === true,
      required: entry['required'] !== false,
      defaultValue: strOf(entry['default']),
      location,
    });
  }
  return out;
}

/** Builds honest "Before you install" rows derived strictly from real item metadata. */
export function buildBeforeYouInstallFacts(
  item: MarketplaceDiscoverItem,
  detail: CommunityListingDetail | null,
  pluginPlan: InspectedPluginPlan | null,
  workflowDetail: CommunityWorkflowDetail | null,
  hostName: string,
  language: string,
): BeforeInstallFact[] {
  const zh = language.toLowerCase().startsWith('zh');
  const computer = hostName.length > 0 ? hostName : (zh ? '你的电脑' : 'your computer');
  const facts: BeforeInstallFact[] = [];

  if (item.kind === 'theme') {
    const summary = detail?.themeSummary ?? item.themeSummary ?? null;
    const pinned = marketThemePinnedMode(summary);
    facts.push({
      id: 'theme_device_choice',
      icon: 'paint',
      title: zh ? '外观选择仅保存在此设备' : 'Appearance choice stays on this device',
      subtitle: zh
        ? `安装到 ${computer} 并在本地缓存，离线可用。`
        : `Installs to ${computer} and caches locally for offline use.`,
    });
    if (pinned !== null) {
      const modeName = zh
        ? (pinned === 'dark' ? '深色' : '浅色')
        : (pinned === 'dark' ? 'Dark' : 'Light');
      facts.push({
        id: 'theme_single_mode',
        icon: pinned === 'dark' ? 'moon' : 'sun',
        title: zh ? `仅支持${modeName}模式` : `${modeName} only`,
        subtitle: zh
          ? `启用后将外观锁定为${modeName}模式；切回默认主题后恢复原有设置。`
          : `Pins color mode to ${modeName} while active. Your saved setting returns when switching back.`,
      });
    }
    if (summary !== null && summary.css) {
      facts.push({
        id: 'theme_css',
        icon: 'info',
        title: zh ? '包含自定义 CSS（仅桌面端生效）' : 'Includes custom CSS (desktop only)',
        subtitle: zh
          ? '自定义 CSS 仅在桌面端生效；此应用会应用配色、圆角、字体与背景设置。'
          : 'Custom CSS applies on desktop only; this app applies mapped colors, radii, fonts, and backgrounds.',
      });
    }
    const contrastCount = marketThemeTotalContrastIssues(summary);
    if (contrastCount > 0) {
      facts.push({
        id: 'theme_contrast',
        icon: 'alert',
        title: zh
          ? `${contrastCount} 处低对比度配色`
          : `${contrastCount} low-contrast ${contrastCount === 1 ? 'pair' : 'pairs'}`,
        subtitle: zh
          ? '部分前景与背景配色对比度低于标准值，但仍可正常安装与使用。'
          : 'Some foreground and background pairs fall below standard contrast ratio; you can still install and use this theme.',
      });
    }
    return facts;
  }

  if (item.kind === 'skill') {
    facts.push({
      id: 'setup',
      icon: 'check',
      title: zh ? '无需额外配置' : 'Nothing to set up',
      subtitle: zh ? '不需要登录账号、密钥或令牌。' : 'No account, key or sign-in.',
    });
    if (item.allowedTools.length > 0) {
      facts.push({
        id: 'tools',
        icon: 'shield-check',
        title: zh ? '使用智能体工具' : 'Uses agent tools',
        subtitle: item.allowedTools.join(', '),
        chips: item.allowedTools.slice(),
      });
    } else {
      facts.push({
        id: 'instructions',
        icon: 'info',
        title: zh ? '仅包含提示指令' : 'Instructions only',
        subtitle: zh ? '不运行任何代码，也不申请额外工具权限。' : 'It runs no code and asks for no tools.',
      });
    }
    return facts;
  }

  if (item.kind === 'workflow') {
    facts.push({
      id: 'setup',
      icon: 'check',
      title: zh ? '无需额外配置' : 'Nothing to set up',
      subtitle: zh ? '仅在你为任务选用此工作流时运行。' : 'Runs only when you pick it for a task.',
    });
    if (workflowDetail !== null && workflowDetail.worktree) {
      facts.push({
        id: 'branch',
        icon: 'branch',
        title: zh ? '在独立新分支上工作' : 'Works on a new branch',
        subtitle: zh ? '不会直接改动你当前所在的分支。' : 'Your current branch is never changed.',
      });
    }
    const waitCount = workflowDetail !== null
      ? workflowDetail.steps.filter((s: CommunityWorkflowStep): boolean => s.waitsForYou).length
      : item.waits.length;
    if (waitCount > 0) {
      facts.push({
        id: 'waits',
        icon: 'user',
        title: zh ? `${waitCount} 处需要你确认` : (waitCount === 1 ? 'Stops once for your review' : `Stops ${waitCount} times for your review`),
        subtitle: zh ? '流程会在关键节点暂停，等你同意后再继续。' : 'Pauses for your approval before continuing.',
      });
    }
    return facts;
  }

  if (item.kind === 'plugin') {
    const perms = pluginPlan !== null ? pluginPlan.permissions : [];
    const hasScript = pluginPlan !== null && pluginPlan.hasScript;
    if (hasScript) {
      const domains: string[] = [];
      let hasCustomNetwork = false;
      for (let i = 0; i < perms.length; i++) {
        if (perms[i].startsWith('network:')) {
          const domain = perms[i].substring(8);
          if (domain.length > 0) {
            domains.push(domain);
          }
        } else if (perms[i] === 'network.custom') {
          hasCustomNetwork = true;
        }
      }
      let subtitle: string;
      if (domains.length > 0 && hasCustomNetwork) {
        subtitle = zh
          ? `仅可访问 ${domains.join(', ')}，以及你给它填的地址。`
          : `It can reach ${domains.join(', ')}, and the addresses you enter for it.`;
      } else if (domains.length > 0) {
        subtitle = zh
          ? `仅可访问 ${domains.join(', ')}。`
          : `It can reach ${domains.join(', ')} and nothing else.`;
      } else if (hasCustomNetwork) {
        subtitle = zh
          ? '仅可访问你给它填的地址。'
          : 'It can reach only the addresses you enter for it.';
      } else {
        subtitle = zh
          ? '仅能访问声明的权限范围。'
          : 'Reaches only what its declared permissions allow.';
      }
      facts.push({
        id: 'sandbox',
        icon: 'shield-check',
        title: zh ? `运行在${YUYU_CHINESE_NAME} 沙箱中` : `Runs in ${YUYU_NAME}'s sandbox`,
        subtitle,
      });
    } else {
      facts.push({
        id: 'package',
        icon: 'check',
        title: zh ? '纯内容插件包' : 'Content-only plugin',
        subtitle: zh ? '不包含可执行脚本。' : 'Runs no background script on your computer.',
      });
    }
    if (pluginPlan !== null && pluginPlan.memoryBackend !== undefined && pluginPlan.memoryBackend !== null) {
      const mb = pluginPlan.memoryBackend;
      const mbTitle = pickMemoryBackendText(mb.title, mb.id, language);
      const layerText = formatMemoryLayerList(
        mb.layers,
        zh ? '全局' : 'Global',
        zh ? '项目' : 'Project',
        'Bot',
        language,
      );
      facts.push({
        id: 'memory_backend',
        icon: 'database',
        title: zh ? `记忆提供方：${mbTitle}` : `Memory provider: ${mbTitle}`,
        subtitle: zh
          ? `支持${layerText}记忆，可在 设置 › 记忆 中启用`
          : `Supports ${layerText} memory; choose it in Settings › Memory`,
      });
    }
    if (pluginPlan !== null && pluginPlan.servers.length > 0) {
      facts.push({
        id: 'servers',
        icon: 'globe',
        title: zh ? `附带 ${pluginPlan.servers.length} 个 MCP 服务器` : `Includes ${pluginPlan.servers.length} MCP server${pluginPlan.servers.length === 1 ? '' : 's'}`,
        subtitle: pluginPlan.servers.join(', '),
      });
    }
    return facts;
  }

  // MCP server facts
  const oauthFlow = detail?.serverOauthFlow ?? item.oauthFlow ?? null;
  const specRaw = detail?.serverSpecRaw ?? item.specRaw ?? null;
  const inputs = detail !== null && detail.serverInputs.length > 0
    ? detail.serverInputs
    : parseDiscoverMcpInputs(specRaw);
  const specRec = recOf(specRaw);
  const specType = specRec !== null ? strOf(specRec['type']).toLowerCase() : (item.specType ?? '');
  const url = specRec !== null ? optStrOf(specRec['url']) : item.runsHint;
  const endpointDomain = extractDomainLabel(url);
  const websiteCandidate = detail?.serverWebsite ?? item.websiteUrl ?? null;
  const signInSite = extractDomainLabel(websiteCandidate).length > 0
    ? extractDomainLabel(websiteCandidate)
    : endpointDomain;

  if (oauthFlow === 'browser') {
    facts.push({
      id: 'oauth_browser',
      icon: 'key',
      title: zh ? `在 ${computer} 上登录 ${item.name}` : `You sign in to ${item.name} on ${computer}`,
      subtitle: signInSite.length > 0
        ? (zh
          ? `将在 ${computer} 的浏览器打开 ${signInSite}。${YUYU_CHINESE_NAME} 负责保管凭据，智能体不会看到。`
          : `${signInSite} opens in the browser there. ${YUYU_NAME} keeps the sign-in; agents never see it.`)
        : (zh
          ? `将在 ${computer} 的浏览器完成登录。${YUYU_CHINESE_NAME} 负责保管凭据，智能体不会看到。`
          : `Sign-in opens in the browser there. ${YUYU_NAME} keeps the sign-in; agents never see it.`),
    });
  } else if (oauthFlow === 'device') {
    facts.push({
      id: 'oauth_device',
      icon: 'key',
      title: zh ? `通过验证码登录 ${item.name}` : `You sign in to ${item.name} with a code`,
      subtitle: signInSite.length > 0
        ? (zh
          ? `在 ${signInSite} 输入简短验证码。${YUYU_CHINESE_NAME} 负责保管凭据，智能体不会看到。`
          : `Enter a short code at ${signInSite}. ${YUYU_NAME} keeps the sign-in; agents never see it.`)
        : (zh
          ? `在手机上即可输入验证码完成授权；${YUYU_CHINESE_NAME} 保管令牌，智能体不会看到。`
          : `Enter a short code to sign in. ${YUYU_NAME} keeps the sign-in; agents never see it.`),
    });
  } else if (inputs.length > 0) {
    facts.push({
      id: 'keys',
      icon: 'lock',
      title: zh ? `需要填写 ${inputs.length} 项密钥或参数` : `Asks for ${inputs.length} ${inputs.length === 1 ? 'key' : 'keys'}`,
      subtitle: zh
        ? `加密保存在 ${computer} 的系统安全存储中，不暴露给智能体。`
        : `Stored encrypted on ${computer}; never handed to agents.`,
    });
  } else {
    facts.push({
      id: 'no_signin',
      icon: 'check',
      title: zh ? '无需额外登录' : 'No sign-in required',
      subtitle: zh ? '安装后即可供选中的智能体使用。' : 'Ready for your selected agents right after install.',
    });
  }

  if (specType === 'http' || specType === 'sse') {
    facts.push({
      id: 'remote',
      icon: 'globe',
      title: zh ? '不在本机运行进程' : 'Nothing runs on your computer',
      subtitle: endpointDomain.length > 0
        ? (zh
          ? `智能体通过${YUYU_CHINESE_NAME} 访问 ${item.name}（${endpointDomain}）。`
          : `Agents reach ${item.name} through ${YUYU_NAME}, at ${endpointDomain}.`)
        : (zh ? `智能体通过${YUYU_CHINESE_NAME} 代理访问远程服务。` : `Agents reach the remote server through ${YUYU_NAME}.`),
    });
  } else if (detail !== null && detail.hasBundle) {
    facts.push({
      id: 'bundle',
      icon: 'computer',
      title: zh ? `在 ${computer} 上运行 MCP 包` : `Runs an MCP bundle on ${computer}`,
      subtitle: zh ? '下载前会校验 SHA-256 完整性，经你确认后才会运行。' : 'Checked for integrity before anything runs.',
    });
  } else if (specType === 'stdio') {
    facts.push({
      id: 'local_cmd',
      icon: 'computer',
      title: zh ? `在 ${computer} 上本地运行` : `Runs locally on ${computer}`,
      subtitle: item.runsHint !== null && item.runsHint.length > 0
        ? item.runsHint
        : (zh ? `由${YUYU_CHINESE_NAME} 按需启动本地命令进程。` : `Started on demand by ${YUYU_NAME} on that computer.`),
    });
  }

  return facts;
}

// ---------------------------------------------------------------------------
// Wire decoders for item detail, workflow preview, plugin plan, bundles & skills
// ---------------------------------------------------------------------------

/** Keeps only the translated long descriptions, so the names and lines the lists show are picked as before. */
function parseAboutLocales(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const locales = recOf(raw);
  if (locales === null) return out;
  const keys = Object.keys(locales);
  for (let i = 0; i < keys.length; i++) {
    const entry = recOf(locales[keys[i]]);
    const about = entry !== null ? strOf(entry['about']).trim() : '';
    if (about.length > 0) out[keys[i].toLowerCase()] = about;
  }
  return out;
}

function countMatches(text: string, pattern: RegExp): number {
  const found = text.match(pattern);
  return found !== null ? found.length : 0;
}

/** Whether an author's own text is already mostly in the script of `short`, a language without its region. */
function matchesLanguageScript(text: string, short: string): boolean {
  let count = 0;
  if (short === 'zh') {
    count = countMatches(text, /\p{Script=Han}/gu);
  } else if (short === 'ja') {
    count = countMatches(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  } else if (short === 'ko') {
    count = countMatches(text, /\p{Script=Hangul}/gu);
  }
  return count > 0 && count >= countMatches(text, /[A-Za-z]+/g);
}

/**
 * The long description in the reader's language, by the desktop's `resolveCommunityAbout` rule: this locale's, its
 * language's, English, then the author's own.
 */
export function resolveMarketplaceAbout(
  about: string,
  aboutLocales: Record<string, string>,
  language: string,
): MarketplaceShownAbout | null {
  const locale = language.trim().replace(/_/g, '-').toLowerCase();
  const short = locale.split('-')[0];
  const translated: string | undefined = aboutLocales[locale] ?? aboutLocales[short];
  if (translated !== undefined) return { text: translated, englishFallback: false };
  const foreign = locale.length > 0 && short !== 'en';
  const english: string | undefined = aboutLocales['en'];
  if (english !== undefined) return { text: english, englishFallback: foreign };
  const own = about.trim();
  if (own.length === 0) return null;
  return {
    text: own,
    englishFallback: foreign && countMatches(own, /[A-Za-z]+/g) > 0 && !matchesLanguageScript(own, short),
  };
}

/** Decodes `market.communityListing` response defensively. */
export function parseCommunityListingDetail(raw: Object | null | undefined): CommunityListingDetail | null {
  const rec = recOf(raw);
  if (rec === null) return null;
  const stateStr = strOf(rec['state']);
  const state: 'listed' | 'taken-down' | 'gone' =
    stateStr === 'taken-down' ? 'taken-down' : (stateStr === 'gone' ? 'gone' : 'listed');
  if (state !== 'listed') {
    return {
      state,
      id: '',
      name: '',
      handle: '',
      slug: '',
      kind: 'plugin',
      description: '',
      about: '',
      aboutLocales: {},
      official: false,
      version: null,
      versions: [],
      installs: null,
      updatedAt: '',
      iconDataUrl: null,
      addsGroups: [],
      serverId: null,
      serverTitle: null,
      serverVersion: null,
      serverRepository: null,
      serverWebsite: null,
      serverSpecRaw: null,
      serverOauthFlow: null,
      serverInputs: [],
      hasBundle: false,
      bundleSize: null,
      mine: false,
    };
  }

  const listing = recOf(rec['listing']);
  if (listing === null) return null;
  const id = strOf(listing['id']);
  const name = strOf(listing['name']) || strOf(listing['title']);
  if (id.length === 0 || name.length === 0) return null;

  const addsGroups: MarketplaceAddsGroup[] = [];
  const rawAdds = arrOf(listing['adds']);
  for (let i = 0; i < rawAdds.length; i++) {
    const a = recOf(rawAdds[i]);
    if (a === null) continue;
    const label = strOf(a['label']);
    const items = strListOf(a['items']);
    if (label.length > 0 && items.length > 0) {
      addsGroups.push({ label, items });
    }
  }

  const serverRec = recOf(rec['server']);
  const serverSpec = serverRec !== null ? recOf(serverRec['spec']) : recOf(listing['server']);
  const oauthRec = serverSpec !== null ? recOf(serverSpec['oauth']) : null;
  const rawFlow = oauthRec !== null ? strOf(oauthRec['flow']).toLowerCase() : '';
  const serverOauthFlow: 'browser' | 'device' | null = oauthRec !== null
    ? (rawFlow === 'device' ? 'device' : 'browser')
    : null;
  const bundleRec = recOf(rec['bundle']);

  const installsNum = numOf(listing['installs']);
  return {
    state: 'listed',
    id,
    name,
    handle: strOf(listing['handle']),
    slug: strOf(listing['slug']),
    kind: mapRawKind(strOf(listing['kind'])),
    description: strOf(listing['description']),
    about: strOf(listing['about']),
    aboutLocales: parseAboutLocales(listing['locales']),
    official: listing['official'] === true,
    version: optStrOf(listing['version']),
    versions: strListOf(listing['versions']),
    installs: installsNum !== null ? Math.max(0, Math.round(installsNum)) : null,
    updatedAt: strOf(listing['updatedAt']),
    iconDataUrl: safeDataIcon(rec['icon']) ?? safeDataIcon(listing['icon']),
    addsGroups,
    serverId: serverRec !== null ? optStrOf(serverRec['id']) : null,
    serverTitle: serverRec !== null ? optStrOf(serverRec['title']) : null,
    serverVersion: serverRec !== null ? optStrOf(serverRec['version']) : null,
    serverRepository: serverRec !== null ? optStrOf(serverRec['repository']) : null,
    serverWebsite: serverRec !== null ? optStrOf(serverRec['website']) : null,
    serverSpecRaw: serverSpec !== null ? (serverSpec as Object) : null,
    serverOauthFlow,
    serverInputs: parseDiscoverMcpInputs(serverSpec !== null ? (serverSpec as Object) : null),
    hasBundle: bundleRec !== null,
    bundleSize: bundleRec !== null ? numOf(bundleRec['size']) : null,
    mine: listing['mine'] === true,
    themeSummary: parseMarketThemeSummary(listing['theme']),
    themeImageDataUrl: safeDataIcon(rec['themeImage']) ?? safeDataIcon(listing['themeImage']),
  };
}

/** Decodes `market.communityWorkflow` response into renderable steps. */
export function parseCommunityWorkflowDetail(raw: Object | null | undefined): CommunityWorkflowDetail | null {
  const rec = recOf(raw);
  if (rec === null) return null;
  const version = strOf(rec['version']);
  const problem = optStrOf(rec['problem']);
  const wf = recOf(rec['workflow']);
  const steps: CommunityWorkflowStep[] = [];
  let worktree = false;

  if (wf !== null) {
    worktree = wf['worktree'] === true || strOf(wf['workspace']).toLowerCase() === 'worktree';
    const rawSteps = arrOf(wf['steps']);
    for (let i = 0; i < rawSteps.length; i++) {
      const s = recOf(rawSteps[i]);
      if (s === null) continue;
      const stepId = strOf(s['id']) || `step-${i}`;
      const stepName = strOf(s['name']) || stepId;
      const byRaw = strOf(s['by']).toLowerCase();
      const by: 'agent' | 'you' = byRaw === 'you' || byRaw === 'human' ? 'you' : 'agent';
      const waitsForYou = by === 'you' || s['review'] === true || s['wait'] === true;
      const differentAgent = s['differentAgent'] === true || s['freshAgent'] === true || s['agent'] === 'different';
      steps.push({
        id: stepId,
        name: stepName,
        description: strOf(s['description']) || strOf(s['summary']) || strOf(s['prompt']),
        by,
        waitsForYou,
        differentAgent,
      });
    }
  }

  return { version, steps, problem, worktree };
}

function parseNamedPluginItems(raw: unknown): InspectedPluginNamedItem[] {
  const list = arrOf(raw);
  const out: InspectedPluginNamedItem[] = [];
  for (let i = 0; i < list.length; i++) {
    const it = recOf(list[i]);
    if (it === null) continue;
    const name = strOf(it['name']);
    if (name.length === 0) continue;
    out.push({
      name,
      title: strOf(it['title']) || name,
      description: strOf(it['description']),
      path: strOf(it['path']),
    });
  }
  return out;
}

function parseRawStringMap(raw: unknown): Record<string, string> {
  const rec = recOf(raw);
  const out: Record<string, string> = {};
  if (rec === null) return out;
  const keys = Object.keys(rec);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = strOf(rec[k]);
    if (v.length > 0) out[k] = v;
  }
  return out;
}

function parseRawMemoryBackendDecl(raw: unknown): PluginMemoryBackendDecl | null {
  const rec = recOf(raw);
  if (rec === null) return null;
  const id = strOf(rec['id']);
  if (id.length === 0) return null;
  const rawLayers = arrOf(rec['layers']);
  const layers: MemoryLayer[] = [];
  for (let i = 0; i < rawLayers.length; i++) {
    const l = strOf(rawLayers[i]);
    if (isMemoryLayerValue(l)) {
      const layer = l as MemoryLayer;
      if (layers.indexOf(layer) < 0) layers.push(layer);
    }
  }
  if (layers.length === 0) return null;
  const capRec = recOf(rec['capabilities']);
  const capabilities: PluginMemoryCapabilities = {
    semanticSearch: capRec !== null && capRec['semanticSearch'] === true,
    write: capRec !== null && capRec['write'] === true,
    update: capRec !== null && capRec['update'] === true,
    delete: capRec !== null && capRec['delete'] === true,
    sessionContext: capRec !== null && capRec['sessionContext'] === true,
  };
  const title = parseRawStringMap(rec['title']);
  const description = parseRawStringMap(rec['description']);
  const decl: PluginMemoryBackendDecl = {
    id,
    title,
    layers,
    capabilities,
  };
  if (Object.keys(description).length > 0) {
    decl.description = description;
  }
  return decl;
}

function parsePluginAllowanceItems(raw: unknown): PluginAllowanceItem[] {
  const list = arrOf(raw);
  const out: PluginAllowanceItem[] = [];
  for (let i = 0; i < list.length; i++) {
    const it = recOf(list[i]);
    if (it === null) continue;
    const rawItem = strOf(it['item']);
    const item: 'skill' | 'command' = rawItem === 'command' ? 'command' : 'skill';
    const name = strOf(it['name']);
    const rawKind = strOf(it['kind']);
    const kind: 'tool' | 'field' | 'runs' | 'unknown' =
      rawKind === 'tool' || rawKind === 'field' || rawKind === 'runs' || rawKind === 'unknown'
        ? rawKind
        : 'unknown';
    const what = strOf(it['what']);
    const high = it['high'] === true || kind === 'unknown' || kind === 'runs';
    out.push({ item, name, kind, what, high });
  }
  return out;
}

function extractProgramLabel(raw: unknown): string {
  const p = recOf(raw);
  if (p === null) return '';
  const run = strOf(p['run']);
  const path = strOf(p['path']);
  const url = strOf(p['url']);
  const at = run.length > 0 ? run : (path.length > 0 ? path : url);
  if (at.length === 0) return '';
  const parts = at.split('/');
  const tail = parts.length > 0 ? parts[parts.length - 1] : at;
  if (run.length > 0 || path.length > 0) return tail;
  try {
    return decodeURIComponent(tail);
  } catch {
    return tail;
  }
}

export function orderedContents(value: Object | null): string {
  if (Array.isArray(value)) return '[' + value.map(orderedContents).join(',') + ']';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const record = value as Record<string, Object | null>;
  return '{' + Object.keys(record).sort().map((key: string): string =>
    JSON.stringify(key) + ':' + orderedContents(record[key])).join(',') + '}';
}

function completeConsent(c: WireRec): string | null {
  if (!strOf(c['name']) || !(typeof c['version'] === 'string' || c['version'] === null) ||
    !(c['script'] === null || recOf(c['script']) !== null)) return null;
  const lists = ['permissions', 'events', 'skills', 'commands', 'roles', 'workflows', 'themes',
    'templates', 'servers', 'tools', 'views', 'mentions', 'allows'];
  if (lists.some((key: string): boolean => !Array.isArray(c[key]))) return null;
  return orderedContents(c);
}

export function parseInspectedPluginPlan(raw: Object | null | undefined): InspectedPluginPlan | null {
  const rec = recOf(raw);
  if (rec === null) return null;
  const token = strOf(rec['token']);
  const c = recOf(rec['contents']);
  if (token.length === 0 || c === null) return null;

  const servers: string[] = [];
  const serverTargets: InspectedServerTarget[] = [];
  const rawServers = arrOf(c['servers']);
  for (let i = 0; i < rawServers.length; i++) {
    const s = recOf(rawServers[i]);
    if (s === null) continue;
    const n = strOf(s['name']);
    if (n.length === 0) continue;
    servers.push(n);
    const runs = strOf(s['runs']);
    if (runs.length === 0) continue;
    if (s['type'] === 'stdio') {
      serverTargets.push({ name: visibleText(n), command: true, target: visibleText(runs) });
    } else if (s['type'] === 'streamable-http' || s['type'] === 'sse') {
      const origin = parseHttpOrigin(runs);
      if (origin !== null) serverTargets.push({ name: visibleText(n), command: false, target: origin.host });
    }
  }

  const views: string[] = [];
  const rawViews = arrOf(c['views']);
  for (let i = 0; i < rawViews.length; i++) {
    const v = recOf(rawViews[i]);
    if (v === null) continue;
    const title = strOf(v['title']) || strOf(v['id']);
    if (title.length > 0) views.push(title);
  }

  const mentions: string[] = [];
  const rawMentions = arrOf(c['mentions']);
  for (let i = 0; i < rawMentions.length; i++) {
    const m = recOf(rawMentions[i]);
    if (m === null) continue;
    const label = strOf(m['title']) || strOf(m['prefix']) || strOf(m['source']);
    if (label.length > 0) mentions.push(label);
  }

  const tools: string[] = [];
  const rawTools = arrOf(c['tools']);
  for (let i = 0; i < rawTools.length; i++) {
    const t = recOf(rawTools[i]);
    if (t === null) continue;
    const label = strOf(t['name']);
    if (label.length > 0) tools.push(label);
  }

  const allows = parsePluginAllowanceItems(c['allows']);
  const programsRec = recOf(c['programs']);
  const plannedProgramRec = recOf(rec['program']);
  const nativePrograms: string[] = [];
  if (plannedProgramRec !== null) {
    const ownLabel = extractProgramLabel(plannedProgramRec['own']);
    if (ownLabel.length > 0) nativePrograms.push(ownLabel);
  }
  if (nativePrograms.length === 0 && programsRec !== null) {
    const rawProgs = arrOf(programsRec['programs']);
    for (let i = 0; i < rawProgs.length; i++) {
      const label = extractProgramLabel(rawProgs[i]);
      if (label.length > 0 && nativePrograms.indexOf(label) < 0) {
        nativePrograms.push(label);
      }
    }
  }
  const nativeSource = programsRec !== null ? optStrOf(programsRec['source']) : null;
  const hasNative = c['native'] === true || programsRec !== null || plannedProgramRec !== null || nativePrograms.length > 0;

  const source = recOf(rec['source']);
  const sourceKind = strOf(source?.['kind']);
  return {
    token,
    sourceKind,
    sourceValue: strOf(source?.[sourceKind === 'github' ? 'url' : 'id']),
    serverTargets,
    incompleteServers: serverTargets.length !== rawServers.length,
    consent: serverTargets.length === rawServers.length ? completeConsent(c) : null,
    name: strOf(c['name']),
    title: strOf(c['title']) || strOf(c['name']),
    description: strOf(c['description']),
    version: optStrOf(c['version']),
    author: optStrOf(c['author']),
    homepage: optStrOf(c['homepage']),
    repository: optStrOf(c['repository']),
    license: optStrOf(c['license']),
    iconDataUrl: safeDataIcon(c['icon']),
    skills: parseNamedPluginItems(c['skills']),
    commands: parseNamedPluginItems(c['commands']),
    roles: parseNamedPluginItems(c['roles']),
    workflows: parseNamedPluginItems(c['workflows']),
    themes: parseNamedPluginItems(c['themes']),
    templates: parseNamedPluginItems(c['templates']),
    servers,
    views,
    mentions,
    tools,
    hasScript: recOf(c['script']) !== null,
    memoryBackend: parseRawMemoryBackendDecl(c['memoryBackend']),
    permissions: strListOf(c['permissions']),
    allows,
    native: hasNative,
    nativePrograms,
    nativeSource,
    replaces: optStrOf(rec['replaces']),
    blocked: optStrOf(rec['blocked']),
    warnings: strListOf(c['warnings']),
  };
}

/** Decodes `market.bundlePrepare` / `market.bundlePrepareLocal` response. */
export function parseBundlePlan(raw: Object | null | undefined): ParsedBundlePlan | null {
  const rec = recOf(raw);
  if (rec === null) return null;
  const name = strOf(rec['name']);
  if (name.length === 0) return null;

  const inputs: BundleInputField[] = [];
  const rawInputs = arrOf(rec['inputs']);
  for (let i = 0; i < rawInputs.length; i++) {
    const it = recOf(rawInputs[i]);
    if (it === null) continue;
    const key = strOf(it['key']);
    if (key.length === 0) continue;
    const rawType = strOf(it['type']).toLowerCase();
    const type: 'string' | 'number' | 'boolean' | 'directory' | 'file' =
      rawType === 'number' || rawType === 'boolean' || rawType === 'directory' || rawType === 'file'
        ? rawType
        : 'string';
    inputs.push({
      key,
      title: strOf(it['title']) || key,
      description: strOf(it['description']),
      type,
      secret: it['secret'] === true,
      required: it['required'] === true,
      defaultValue: strOf(it['default']),
      env: optStrOf(it['env']),
      args: it['args'] === true,
    });
  }

  const previous: Record<string, string> = {};
  const prevRec = recOf(rec['previous']);
  if (prevRec !== null) {
    const keys = Object.keys(prevRec);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (typeof prevRec[k] === 'string') previous[k] = prevRec[k] as string;
    }
  }

  return {
    serverId: optStrOf(rec['serverId']),
    replaces: optStrOf(rec['replaces']),
    token: optStrOf(rec['token']),
    name,
    version: strOf(rec['version']),
    type: strOf(rec['type']) || 'node',
    runs: strOf(rec['runs']),
    inputs,
    blocked: optStrOf(rec['blocked']),
    previous,
  };
}

/** Decodes `market.skillFiles` response. */
export function parseSkillFilesResult(raw: Object | null | undefined): ParsedSkillFiles | null {
  const rec = recOf(raw);
  if (rec === null) return null;
  const skillMd = typeof rec['skillMd'] === 'string' ? (rec['skillMd'] as string) : '';
  const files: ParsedSkillFileEntry[] = [];
  const rawFiles = arrOf(rec['files']);
  for (let i = 0; i < rawFiles.length; i++) {
    const f = recOf(rawFiles[i]);
    if (f === null) continue;
    const path = strOf(f['path']);
    if (path.length === 0) continue;
    files.push({
      path,
      size: Math.max(0, Math.round(numOf(f['size']) ?? 0)),
    });
  }
  return {
    name: strOf(rec['name']),
    description: strOf(rec['description']),
    skillMd,
    files,
    truncated: rec['truncated'] === true,
  };
}

/** Parses `settings.marketplace.skills` into strongly typed `KeptMarketSkill` rows. */
export function parseKeptMarketSkillsFromSettings(rawSettings: Object | null | undefined): KeptMarketSkill[] {
  const s = recOf(rawSettings);
  const market = s !== null ? recOf(s['marketplace']) : null;
  if (market === null) return [];
  const list = arrOf(market['skills']);
  const out: KeptMarketSkill[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = parseKeptMarketSkill(list[i] as Object);
    if (item !== null) out.push(item);
  }
  return out;
}

export function checkedMarketSkills(settings: Object | null): KeptMarketSkill[] | null {
  const market = recOf(recOf(settings)?.['marketplace']);
  const rows = market?.['skills'];
  if (!Array.isArray(rows)) return null;
  const skills = parseKeptMarketSkillsFromSettings(settings);
  if (skills.length !== rows.length || new Set(skills.map(skill => skill.id)).size !== rows.length) return null;
  return skills;
}

/** Parses one `MarketSkill` object (such as the return value of `market.addSkill`). */
export function parseKeptMarketSkill(raw: Object | null | undefined): KeptMarketSkill | null {
  const rec = recOf(raw);
  if (rec === null) return null;
  const id = strOf(rec['id']);
  const name = strOf(rec['name']);
  if (id.length === 0 || name.length === 0) return null;
  const agents: 'all' | string[] = rec['agents'] === 'all'
    ? 'all'
    : (Array.isArray(rec['agents']) ? strListOf(rec['agents']) : 'all');
  return {
    id,
    name,
    description: strOf(rec['description']),
    source: strOf(rec['source']) || 'catalog',
    origin: strOf(rec['origin']),
    version: optStrOf(rec['version']),
    agents,
    on: rec['on'] !== false,
    raw: rec as Object,
  };
}

/** Parses `market.checkFolder` (`PublishPlan`) response. */
export function parsePublishPlan(raw: Object | null | undefined): ParsedPublishPlan | null {
  const rec = recOf(raw);
  if (rec === null) return null;
  const problems: ParsedPublishProblem[] = [];
  const rawProblems = arrOf(rec['problems']);
  for (let i = 0; i < rawProblems.length; i++) {
    const p = recOf(rawProblems[i]);
    if (p === null) continue;
    const msg = strOf(p['text']) || strOf(p['message']);
    if (msg.length === 0) continue;
    problems.push({
      path: optStrOf(p['path']),
      message: msg,
    });
  }
  const convertibleRec = recOf(rec['convertible']);
  const convertible = convertibleRec !== null
    ? optStrOf(convertibleRec['harness']) ?? optStrOf(convertibleRec['kind'])
    : optStrOf(rec['convertible']);

  const ask = recOf(rec['ask']);
  if (ask === null) {
    return {
      hasAsk: false,
      name: '',
      slug: '',
      kind: 'skill',
      rawKind: '',
      description: '',
      listingId: null,
      version: null,
      previous: null,
      visibility: 'public',
      notes: '',
      folder: '',
      manifest: null,
      fileCount: 0,
      bytes: 0,
      suggestedHandle: null,
      addsGroups: [],
      runs: [],
      problems,
      convertible,
    };
  }

  const itemRec = recOf(ask['item']);
  const rawKind = strOf(itemRec?.['kind']);
  const rawVis = strOf(ask['visibility']).toLowerCase();
  const visibility: 'public' | 'private' | 'unlisted' =
    rawVis === 'public' ? 'public' : (rawVis === 'unlisted' ? 'unlisted' : 'private');
  const pubRec = recOf(ask['publisher']);

  const addsGroups: MarketplaceAddsGroup[] = [];
  const rawAdds = arrOf(ask['adds']);
  for (let i = 0; i < rawAdds.length; i++) {
    const a = recOf(rawAdds[i]);
    if (a === null) continue;
    const label = strOf(a['label']);
    const items = strListOf(a['items']);
    if (label.length > 0 && items.length > 0) addsGroups.push({ label, items });
  }

  return {
    hasAsk: true,
    name: strOf(itemRec?.['name']),
    slug: strOf(itemRec?.['slug']),
    kind: mapRawKind(rawKind),
    rawKind,
    description: strOf(itemRec?.['description']),
    listingId: optStrOf(ask['listingId']),
    version: optStrOf(ask['version']),
    previous: optStrOf(ask['previous']),
    visibility,
    notes: strOf(ask['notes']),
    folder: strOf(ask['folder']),
    manifest: optStrOf(ask['manifest']),
    fileCount: arrOf(ask['files']).length,
    bytes: Math.max(0, Math.round(numOf(ask['bytes']) ?? 0)),
    suggestedHandle: optStrOf(pubRec?.['suggested']),
    addsGroups,
    runs: strListOf(ask['runs']),
    problems,
    convertible,
  };
}

/** Counts items on Your Page that require creator action (rejected/taken-down versions + pending drafts). */
export function countYourPageNeedsYou(published: MarketplacePublishedResult | null): number {
  if (published === null || !published.signedIn) return 0;
  let total = published.drafts.length;
  for (let i = 0; i < published.items.length; i++) {
    const st = published.items[i].reviewStatus;
    if (st === 'not_approved' || st === 'taken_down') {
      total++;
    }
  }
  return total;
}

export function resolveMarketplaceAvatarDisplayName(
  hostAccountName: string | null | undefined,
  localAccountName: string | null | undefined,
  hostEmail: string | null | undefined,
  localEmail: string | null | undefined,
  publisherHandle: string | null | undefined,
): string {
  const names: (string | null | undefined)[] = [hostAccountName, localAccountName];
  for (let i = 0; i < names.length; i++) {
    const raw = names[i];
    if (raw === null || raw === undefined) continue;
    const trimmed = raw.trim();
    if (trimmed.length > 0) return trimmed;
  }
  const emails: (string | null | undefined)[] = [hostEmail, localEmail];
  for (let i = 0; i < emails.length; i++) {
    const raw = emails[i];
    if (raw === null || raw === undefined) continue;
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    const at = trimmed.indexOf('@');
    const prefix = at > 0 ? trimmed.substring(0, at).trim() : trimmed;
    if (prefix.length > 0) return prefix;
  }
  if (publisherHandle !== null && publisherHandle !== undefined) {
    const handle = publisherHandle.trim().replace(/^@/, '');
    if (handle.length > 0) return `@${handle}`;
  }
  return '';
}

export function computeAvatarInitial(
  name: string | null | undefined,
  handle: string | null | undefined,
  email: string | null | undefined,
): string {
  const candidates: (string | null | undefined)[] = [name, handle, email];
  for (let i = 0; i < candidates.length; i++) {
    const raw = candidates[i];
    if (raw === null || raw === undefined) continue;
    const clean = raw.trim().replace(/^@/, '');
    if (clean.length > 0) return clean.substring(0, 1).toUpperCase();
  }
  return '';
}

/** Filters items for a specific publisher handle or publisher display name. */
export function filterItemsByPublisher(
  items: ReadonlyArray<MarketplaceDiscoverItem>,
  publisherQuery: string,
  language: string,
): MarketplaceDiscoverItem[] {
  const norm = publisherQuery.trim().replace(/^@/, '').toLowerCase();
  if (norm.length === 0) return [];
  const out: MarketplaceDiscoverItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const p = it.publisher.trim().replace(/^@/, '').toLowerCase();
    const display = formatDiscoverPublisherName(it).replace(/^@/, '').toLowerCase();
    if (p === norm || display === norm) {
      out.push(it);
    } else if (
      (norm === YUYU_MARKET_PUBLISHER || norm === 'kettu-labs') &&
      it.official &&
      (p === 'yuyu' || p === YUYU_MARKET_PUBLISHER || p === 'kettu' || p === 'kettu-labs')
    ) {
      out.push(it);
    }
  }
  // Keep deterministic title ordering inside publisher lists.
  out.sort((a: MarketplaceDiscoverItem, b: MarketplaceDiscoverItem): number => {
    const ta = resolveMarketplaceLocalizedText(a.name, a.description, a.locales, language).title;
    const tb = resolveMarketplaceLocalizedText(b.name, b.description, b.locales, language).title;
    return ta.localeCompare(tb);
  });
  return out;
}

// ---------------------------------------------------------------------------
// Decoders for skill terminal sync, built-in skills, external skills,
// harness own plugins, skill updates, version files, relative call time & fix prompt
// ---------------------------------------------------------------------------

/** One agent's managed symlink sync status from `market.skillTerminal`. */
export interface ParsedSkillTerminalRow {
  agentId: string;
  dir: string;
  on: boolean;
  syncedCount: number;
  conflicts: string[];
  error: string | null;
}

/** One Kettu built-in skill entry from `market.builtinSkills`. */
export interface ParsedBuiltinSkillInfo {
  name: string;
  description: string;
  enabled: boolean;
  group: string | null;
  disabledByGroup: boolean;
  skillMd: string;
  files: ParsedSkillFileEntry[];
}

/** One external skill discovered in an agent's own folder (`market.skills` -> `own`). */
export interface ParsedExternalSkill {
  id: string;
  name: string;
  description: string;
  agentId: string;
  path: string;
  enabled: boolean;
}

/** One read-only harness-native plugin from `market.ownPlugins`. */
export interface ParsedAgentOwnPlugin {
  id: string;
  harness: string;
  agentId: string;
  version: string | null;
  scope: string;
  enabled: boolean;
  projectPath: string | null;
}

/** Upstream update status for one installed skill (`market.checkSkillUpdates`). */
export interface ParsedSkillUpdateInfo {
  id: string;
  current: string | null;
  latest: string | null;
  hasUpdate: boolean;
  error: string | null;
}

/** One file entry returned by `market.versionFiles`. */
export interface ParsedVersionFile {
  path: string;
  size: number;
}

/** Decodes `market.skillTerminal` / `market.setSkillTerminal` response rows. */
export function parseSkillTerminalRows(raw: Object | null | undefined): ParsedSkillTerminalRow[] {
  const list = Array.isArray(raw) ? raw : arrOf(recOf(raw)?.['rows']);
  const out: ParsedSkillTerminalRow[] = [];
  for (let i = 0; i < list.length; i++) {
    const r = recOf(list[i]);
    if (r === null) continue;
    const agentId = strOf(r['agentId']);
    if (agentId.length === 0) continue;
    out.push({
      agentId,
      dir: strOf(r['dir']),
      on: r['on'] === true,
      syncedCount: Math.max(0, Math.round(numOf(r['syncedCount']) ?? 0)),
      conflicts: strListOf(r['conflicts']),
      error: optStrOf(r['error']),
    });
  }
  return out;
}

/** Decodes `market.builtinSkills` response. */
export function parseBuiltinSkillsResult(raw: Object | null | undefined): ParsedBuiltinSkillInfo[] {
  const rec = recOf(raw);
  const list = rec !== null ? arrOf(rec['skills']) : arrOf(raw);
  const out: ParsedBuiltinSkillInfo[] = [];
  for (let i = 0; i < list.length; i++) {
    const it = recOf(list[i]);
    if (it === null) continue;
    const name = strOf(it['name']);
    if (name.length === 0) continue;
    const files: ParsedSkillFileEntry[] = [];
    const rawFiles = arrOf(it['files']);
    for (let f = 0; f < rawFiles.length; f++) {
      const fe = recOf(rawFiles[f]);
      if (fe === null) continue;
      const p = strOf(fe['path']);
      if (p.length > 0) {
        files.push({ path: p, size: Math.max(0, Math.round(numOf(fe['size']) ?? 0)) });
      }
    }
    out.push({
      name,
      description: strOf(it['description']),
      enabled: it['enabled'] !== false,
      group: optStrOf(it['group']),
      disabledByGroup: it['disabledByGroup'] === true,
      skillMd: typeof it['skillMd'] === 'string' ? (it['skillMd'] as string) : '',
      files,
    });
  }
  return out;
}

/** Only standalone skills not yet in the library can be imported from agents. */
export function parseExternalSkillsFromMarketSkills(
  raw: Object | null | undefined,
  keptNames: ReadonlyArray<string> = [],
): ParsedExternalSkill[] {
  const rec = recOf(raw);
  if (rec === null) return [];
  const kept = new Set<string>();
  for (let i = 0; i < keptNames.length; i++) {
    kept.add(keptNames[i].trim().toLowerCase());
  }
  const own = arrOf(rec['own']);
  const seen = new Set<string>();
  const out: ParsedExternalSkill[] = [];
  for (let i = 0; i < own.length; i++) {
    const o = recOf(own[i]);
    if (o === null || strOf(o['plugin']).length > 0) continue;
    const name = strOf(o['name']);
    const path = strOf(o['path']);
    if (name.length === 0 || path.length === 0) continue;
    if (kept.has(name.toLowerCase())) continue;
    const key = `${name.toLowerCase()}@${path.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: key,
      name,
      description: strOf(o['description']),
      agentId: strOf(o['agentId']),
      path,
      enabled: o['enabled'] !== false,
    });
  }
  return out;
}

/** Decodes `market.ownPlugins` response into read-only harness plugin rows. */
export function parseAgentOwnPlugins(raw: Object | null | undefined): ParsedAgentOwnPlugin[] {
  const rec = recOf(raw);
  if (rec === null) return [];
  const list = arrOf(rec['plugins']);
  const out: ParsedAgentOwnPlugin[] = [];
  for (let i = 0; i < list.length; i++) {
    const p = recOf(list[i]);
    if (p === null) continue;
    const id = strOf(p['id']);
    if (id.length === 0) continue;
    out.push({
      id,
      harness: strOf(p['harness']) || 'agent',
      agentId: strOf(p['agentId']),
      version: optStrOf(p['version']),
      scope: strOf(p['scope']) || 'user',
      enabled: p['enabled'] !== false,
      projectPath: optStrOf(p['projectPath']),
    });
  }
  return out;
}

/** Decodes `market.checkSkillUpdates` response into a map by skill id. */
export function parseSkillUpdatesResult(raw: Object | null | undefined): Record<string, ParsedSkillUpdateInfo> {
  const out: Record<string, ParsedSkillUpdateInfo> = {};
  const rec = recOf(raw);
  const map = rec !== null ? recOf(rec['updates']) : null;
  if (map === null) return out;
  const keys = Object.keys(map);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const entry = recOf(map[k]);
    if (entry === null) continue;
    const id = strOf(entry['id']) || k;
    out[id] = {
      id,
      current: optStrOf(entry['current']),
      latest: optStrOf(entry['latest']),
      hasUpdate: entry['hasUpdate'] === true,
      error: optStrOf(entry['error']),
    };
  }
  return out;
}

/** Decodes `market.versionFiles` response into file rows. */
export function parseVersionFilesResult(raw: Object | null | undefined): ParsedVersionFile[] {
  const rec = recOf(raw);
  if (rec === null) return [];
  const list = arrOf(rec['files']);
  const out: ParsedVersionFile[] = [];
  for (let i = 0; i < list.length; i++) {
    const f = recOf(list[i]);
    if (f === null) continue;
    const path = strOf(f['path']) || strOf(f['name']);
    if (path.length === 0) continue;
    out.push({
      path,
      size: Math.max(0, Math.round(numOf(f['size']) ?? numOf(f['bytes']) ?? 0)),
    });
  }
  return out;
}

/** Formats a compact relative timestamp for an MCP server's latest recorded call. */
export function formatRelativeMcpCallTime(timestampMs: number, nowMs: number, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return zh ? '刚刚' : 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return zh ? `${mins} 分钟前` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return zh ? `${hrs} 小时前` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return zh ? `${days} 天前` : `${days}d ago`;
}

/** Builds a clear pre-filled session prompt for "Fix in a session" on a rejected listing. */
export function buildFixListingPrompt(
  name: string,
  reason: string | null,
  originPath: string | null,
  language: string,
): string {
  const zh = language.toLowerCase().startsWith('zh');
  const lines: string[] = [];
  if (zh) {
    lines.push(`请帮我修复 Marketplace 条目「${name}」的审核问题，并准备好重新发布。`);
    if (originPath !== null && originPath.length > 0) {
      lines.push(`本地文件夹路径：${originPath}`);
    }
    if (reason !== null && reason.length > 0) {
      lines.push(`审核拒绝原因：${reason}`);
    }
  } else {
    lines.push(`Help me fix the Marketplace review issue for "${name}" and prepare it to republish.`);
    if (originPath !== null && originPath.length > 0) {
      lines.push(`Folder path: ${originPath}`);
    }
    if (reason !== null && reason.length > 0) {
      lines.push(`Review feedback: ${reason}`);
    }
  }
  return lines.join('\n');
}
