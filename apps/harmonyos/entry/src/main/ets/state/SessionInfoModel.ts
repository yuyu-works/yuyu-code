// Wire parsers and formatting helpers for Session info (`ContextSheet`), ported from Kettu for iOS.

import {
  billedSessionCost,
  formatSessionCost,
} from '../../../../../yuyu_kit/src/main/ets/model/DomainModels';
import type { SessionTokenTotals, SessionUsage } from '../../../../../yuyu_kit/src/main/ets/model/DomainModels';
import {
  builtinYuyuContextToolTitle,
  displayYuyuToolTitle,
  isBuiltinYuyuContextServer,
  yuyuShownName,
} from '../../../../../yuyu_kit/src/main/ets/yuyu/YuyuBrand';
import { usageLimitsPlanTier } from './UsageLimitsModel';
import type { UsageLimitsAgent } from './UsageLimitsModel';
import { UsageFormat } from '../components/UsageFormat';

export interface ContextCategory {
  name: string;
  tokens: number;
  share?: number;
}

export interface ContextListItem {
  name: string;
  detail?: string;
  tokens: string;
}

export interface ContextList {
  name: string;
  items: ContextListItem[];
}

export interface ContextBreakdown {
  model?: string;
  used: number;
  size: number;
  autoCompactWindow?: number;
  categories: ContextCategory[];
  lists: ContextList[];
  observedAt: number;
}

export interface ContextEstimateItem {
  name: string;
  tokens?: number;
}

export interface ContextEstimates {
  skills?: ContextEstimateItem[];
  mcpServers?: ContextEstimateItem[];
}

export interface AutoCompactRow {
  model: string;
  name?: string;
  value?: number;
  other?: string;
}

export interface AutoCompactSettings {
  unit: string;
  min: number;
  max: number;
  all?: number;
  allOther?: string;
  models?: AutoCompactRow[];
  file?: string;
}

export interface ModelRequestsOverview {
  source: string;
  requests?: number;
  costUsd?: number;
}

export type SessionMcpRunStateKind = 'running' | 'idle' | 'starting' | 'needs-sign-in' | 'by-agent' | 'error' | 'other';

export interface SessionMcpRunState {
  kind: SessionMcpRunStateKind;
  instances: number;
  reason: string;
  /** Its saved keys were given for another address or command: the computer asks before it uses them. */
  held?: boolean;
}

export interface SessionMcpServer {
  serverId: string;
  name: string;
  title: string;
  site?: string;
  state: SessionMcpRunState;
  tools?: number;
  tokens?: number;
  off: boolean;
  routed: boolean;
  project: boolean;
  heldChangeCount: number;
}

export type SessionMcpAction = 'reconnect' | 'off' | 'on';

type WireRecord = Record<string, Object | null | undefined>;

function asRecord(value: Object | null | undefined): WireRecord | null {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as WireRecord;
}

function asString(value: Object | null | undefined): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: Object | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function parseContextBreakdown(raw: Object | null | undefined): ContextBreakdown | null {
  const row = asRecord(raw);
  if (!row) return null;
  const used = asNumber(row.used);
  const size = asNumber(row.size);
  if (used === undefined || size === undefined) return null;
  const categories: ContextCategory[] = [];
  if (Array.isArray(row.categories)) {
    for (const item of row.categories as Array<Object | null | undefined>) {
      const cat = asRecord(item);
      const tokens = asNumber(cat?.tokens);
      const name = asString(cat?.name);
      if (cat && name.length > 0 && tokens !== undefined) {
        const entry: ContextCategory = { name, tokens: Math.max(0, Math.round(tokens)) };
        const share = asNumber(cat.share);
        if (share !== undefined) entry.share = share;
        categories.push(entry);
      }
    }
  }
  const lists: ContextList[] = [];
  if (Array.isArray(row.lists)) {
    for (const item of row.lists as Array<Object | null | undefined>) {
      const group = asRecord(item);
      const name = asString(group?.name);
      if (!group || name.length === 0 || !Array.isArray(group.items)) continue;
      const items: ContextListItem[] = [];
      for (const rawItem of group.items as Array<Object | null | undefined>) {
        const entry = asRecord(rawItem);
        const itemName = asString(entry?.name);
        if (!entry || itemName.length === 0) continue;
        const detail = asString(entry.detail);
        items.push({ name: itemName, detail: detail.length > 0 ? detail : undefined, tokens: asString(entry.tokens) });
      }
      lists.push({ name, items });
    }
  }
  const model = asString(row.model);
  const rawCompact = asNumber(row.autoCompactWindow);
  const autoCompactWindow = rawCompact !== undefined && rawCompact > 0 ? Math.round(rawCompact) : undefined;
  return {
    model: model.length > 0 ? model : undefined,
    used: Math.max(0, Math.round(used)),
    size: Math.max(0, Math.round(size)),
    autoCompactWindow,
    categories,
    lists,
    observedAt: asNumber(row.observedAt) ?? 0,
  };
}

function parseEstimateItems(value: Object | null | undefined): ContextEstimateItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: ContextEstimateItem[] = [];
  for (const rawItem of value as Array<Object | null | undefined>) {
    const row = asRecord(rawItem);
    const name = asString(row?.name);
    if (!row || name.length === 0) continue;
    const tokens = asNumber(row.tokens);
    result.push({ name, tokens: tokens !== undefined ? Math.max(0, Math.round(tokens)) : undefined });
  }
  return result;
}

export function parseContextEstimates(raw: Object | null | undefined): ContextEstimates | null {
  const row = asRecord(raw);
  if (!row) return null;
  const skills = parseEstimateItems(row.skills);
  const mcpServers = parseEstimateItems(row.mcpServers);
  if (skills === undefined && mcpServers === undefined) return null;
  return { skills, mcpServers };
}

export function parseAutoCompactSettings(raw: Object | null | undefined): AutoCompactSettings | null {
  const row = asRecord(raw);
  if (!row) return null;
  const unit = asString(row.unit);
  if (unit.length === 0) return null;
  const models: AutoCompactRow[] = [];
  let hasModels = false;
  if (Array.isArray(row.models)) {
    hasModels = true;
    for (const rawItem of row.models as Array<Object | null | undefined>) {
      const item = asRecord(rawItem);
      const model = asString(item?.model);
      if (!item || model.length === 0) continue;
      const value = asNumber(item.value);
      const name = asString(item.name);
      const other = asString(item.other);
      models.push({
        model,
        name: name.length > 0 ? name : undefined,
        value: value !== undefined ? Math.round(value) : undefined,
        other: other.length > 0 ? other : undefined,
      });
    }
  }
  const all = asNumber(row.all);
  const allOther = asString(row.allOther);
  const file = asString(row.file);
  return {
    unit,
    min: asNumber(row.min) ?? 0,
    max: asNumber(row.max) ?? 0,
    all: all !== undefined ? Math.round(all) : undefined,
    allOther: allOther.length > 0 ? allOther : undefined,
    models: hasModels ? models : undefined,
    file: file.length > 0 ? file : undefined,
  };
}

export function parseModelRequestsOverview(raw: Object | null | undefined): ModelRequestsOverview | null {
  const row = asRecord(raw);
  if (!row) return null;
  const source = asString(row.source);
  const requests = asNumber(row.requests);
  const costUsd = asNumber(row.costUsd);
  if (source.length === 0 && requests === undefined && costUsd === undefined) return null;
  return {
    source,
    requests: requests !== undefined ? Math.max(0, Math.round(requests)) : undefined,
    costUsd,
  };
}

export function parseSessionMcpServers(raw: Object | null | undefined): SessionMcpServer[] {
  if (!Array.isArray(raw)) return [];
  const servers: SessionMcpServer[] = [];
  for (const item of raw as Array<Object | null | undefined>) {
    const row = asRecord(item);
    const serverId = asString(row?.serverId);
    const name = asString(row?.name);
    if (!row || serverId.length === 0 || name.length === 0) continue;
    const rawState = asRecord(row.state);
    const stateName = asString(rawState?.state);
    let kind: SessionMcpRunStateKind = 'other';
    if (stateName === 'running' || stateName === 'idle' || stateName === 'starting' ||
      stateName === 'needs-sign-in' || stateName === 'by-agent' || stateName === 'error') {
      kind = stateName;
    }
    const state: SessionMcpRunState = {
      kind,
      instances: asNumber(rawState?.instances) ?? 1,
      reason: asString(rawState?.reason),
    };
    if (kind === 'error' && rawState?.held === true) state.held = true;
    const rawChanges = asRecord(row.changes);
    const project = row.project === true;
    const addedCount = rawChanges !== null && Array.isArray(rawChanges.added) ? (rawChanges.added as Array<Object>).length : 0;
    const changedCount = rawChanges !== null && Array.isArray(rawChanges.changed) ? (rawChanges.changed as Array<Object>).length : 0;
    const wireCount = addedCount + changedCount;
    const explicitCount = asNumber(rawChanges?.count);
    const totalCount = wireCount > 0 ? wireCount : Math.max(0, Math.round(explicitCount ?? 0));
    const holds = rawChanges?.guard === 'hold' || rawChanges?.holds === true;
    const heldChangeCount = project && holds ? totalCount : 0;
    const tools = asNumber(row.tools);
    const tokens = asNumber(row.tokens);
    const title = asString(row.title) || name;
    const site = asString(row.site);
    servers.push({
      serverId,
      name,
      title,
      site: site.length > 0 ? site : undefined,
      state,
      tools: tools !== undefined ? Math.max(0, Math.round(tools)) : undefined,
      tokens: tokens !== undefined ? Math.max(0, Math.round(tokens)) : undefined,
      off: row.off === true,
      routed: row.routed === true,
      project,
      heldChangeCount,
    });
  }
  return servers;
}

const CONTEXT_SOURCE_ORDER: string[] = [
  'messages', 'memory files', 'system tools', 'mcp tools', 'system prompt', 'skills',
];

const CONTEXT_SOURCE_COLORS_LIGHT: string[] = [
  '#2A78D6', '#EB6834', '#1BAF7A', '#EDA100', '#7E8792', '#A3AAB3', '#C5CAD1',
];

const CONTEXT_SOURCE_COLORS_DARK: string[] = [
  '#3987E5', '#D95926', '#199E70', '#C98500', '#8A939E', '#69727D', '#4F5761',
];

export function contextBreakdownSources(breakdown: ContextBreakdown): ContextCategory[] {
  const filtered = breakdown.categories.filter((cat: ContextCategory): boolean => {
    const lower = cat.name.toLowerCase();
    return cat.tokens > 0 && lower !== 'free space' && lower !== 'autocompact buffer';
  });
  return filtered.map((cat: ContextCategory, index: number): [ContextCategory, number] => [cat, index])
    .sort((a: [ContextCategory, number], b: [ContextCategory, number]): number => {
      const ra = CONTEXT_SOURCE_ORDER.indexOf(a[0].name.toLowerCase());
      const rb = CONTEXT_SOURCE_ORDER.indexOf(b[0].name.toLowerCase());
      const oa = ra >= 0 ? ra : CONTEXT_SOURCE_ORDER.length;
      const ob = rb >= 0 ? rb : CONTEXT_SOURCE_ORDER.length;
      return oa !== ob ? oa - ob : a[1] - b[1];
    })
    .map((pair: [ContextCategory, number]): ContextCategory => pair[0]);
}

export function contextBreakdownBuffer(breakdown: ContextBreakdown): number {
  const found = breakdown.categories.find((cat: ContextCategory): boolean => cat.name.toLowerCase() === 'autocompact buffer');
  return found ? found.tokens : 0;
}

export function contextBreakdownList(breakdown: ContextBreakdown, categoryName: string): ContextList | null {
  const target = categoryName.toLowerCase();
  const found = breakdown.lists.find((list: ContextList): boolean => list.name.toLowerCase() === target && list.items.length > 0);
  return found ?? null;
}

export interface ContextListItemDisplay {
  name: string;
  detail?: string;
}

/** Formats one context breakdown list row: MCP lists check server name first before inferring from tool name. */
export function formatContextListItem(
  item: ContextListItem,
  listName: string,
  language: string,
): ContextListItemDisplay {
  const chinese = language.toLowerCase().startsWith('zh');
  const lowerList = listName.toLowerCase();
  const rawDetail = (item.detail ?? '').trim();
  if (lowerList === 'skills') {
    return { name: item.name, detail: undefined };
  }
  if (lowerList === 'mcp tools') {
    if (rawDetail.length > 0) {
      if (isBuiltinYuyuContextServer(rawDetail)) {
        const rawTool = item.name
          .replace(/^mcp__kettu(?:-kettu(?:-\d+)?)?__/, '')
          .replace(/^kettu(?:-kettu(?:-\d+)?)?[ \t]*[:：][ \t]*/, '');
        return { name: builtinYuyuContextToolTitle(rawTool, chinese), detail: undefined };
      }
      return { name: item.name, detail: rawDetail };
    }
    if (isBuiltinYuyuContextServer(item.name.trim())) {
      return { name: yuyuShownName(chinese), detail: undefined };
    }
    return { name: displayYuyuToolTitle(item.name, chinese), detail: undefined };
  }
  return { name: item.name, detail: rawDetail.length > 0 ? rawDetail : undefined };
}

export function contextSourceColor(name: string, isDark: boolean): string {
  const colors = isDark ? CONTEXT_SOURCE_COLORS_DARK : CONTEXT_SOURCE_COLORS_LIGHT;
  const index = CONTEXT_SOURCE_ORDER.indexOf(name.toLowerCase());
  return colors[index >= 0 ? index : 5];
}

export function contextBufferStripeColor(isDark: boolean): string {
  return isDark ? CONTEXT_SOURCE_COLORS_DARK[6] : CONTEXT_SOURCE_COLORS_LIGHT[6];
}

export function contextPieColorKey(share: number): 'green' | 'blue' | 'orange' | 'red' {
  const percent = Math.round(share * 100);
  if (percent >= 95) return 'red';
  if (percent >= 80) return 'orange';
  if (percent >= 50) return 'blue';
  return 'green';
}

export function contextCategoryLabel(reported: string, language: string): string {
  const zh = language.startsWith('zh');
  switch (reported.toLowerCase()) {
    case 'system prompt': return zh ? '系统提示词' : 'System prompt';
    case 'system tools': return zh ? '系统工具' : 'System tools';
    case 'mcp tools': return zh ? 'MCP 工具' : 'MCP tools';
    case 'custom agents': return zh ? '自定义智能体' : 'Custom agents';
    case 'memory files': return zh ? '记忆文件' : 'Memory files';
    case 'skills': return 'Skills';
    case 'messages': return zh ? '消息' : 'Messages';
    default: return reported;
  }
}

export function formatAutoCompactLine(
  settings: AutoCompactSettings | null,
  modelValue: string | undefined,
  language: string,
): string | null {
  if (!settings) return null;
  const matched = modelValue ? settings.models?.find((row: AutoCompactRow): boolean => row.model === modelValue)?.value : undefined;
  const value = matched !== undefined ? matched : settings.all;
  if (value === undefined) return null;
  const zh = language.startsWith('zh');
  if (settings.unit === 'percent') {
    return zh ? `用到 ${value}% 时自动压缩` : `Auto-compacts at ${value}% full`;
  }
  if (settings.unit === 'tokens' || settings.unit === 'trigger' || settings.unit === 'window') {
    const count = UsageFormat.count(value, language);
    return zh ? `到 ${count} 时自动压缩` : `Auto-compacts at ${count}`;
  }
  const count = UsageFormat.count(value, language);
  return zh ? `剩余 ${count} 时自动压缩` : `Auto-compacts with ${count} left`;
}

export function formatSessionTokenLine(tokens: SessionTokenTotals, language: string): string {
  const zh = language.startsWith('zh');
  const input = tokens.input + (tokens.cacheRead ?? 0) + (tokens.cacheWrite ?? 0);
  const parts: string[] = [zh ? `${UsageFormat.count(input, language)} 输入` : `${UsageFormat.count(input, language)} in`];
  if ((tokens.cacheRead ?? 0) > 0) {
    parts.push(zh ? `${UsageFormat.count(tokens.cacheRead ?? 0, language)} 缓存` : `${UsageFormat.count(tokens.cacheRead ?? 0, language)} cached`);
  }
  parts.push(zh ? `${UsageFormat.count(tokens.output, language)} 输出` : `${UsageFormat.count(tokens.output, language)} out`);
  return parts.join(' · ');
}

/** Whether the agent is billed through a fixed subscription plan rather than pay-as-you-go rates. */
export function isSubscribedSessionAccount(agent: UsageLimitsAgent | null | undefined): boolean {
  const account = agent?.account;
  if (account === null || account === undefined || account.kind !== 'account') return false;
  if (usageLimitsPlanTier(account) !== null) return true;
  return account.tier !== null && account.tier !== undefined && account.tier.trim().length > 0;
}

/** Formats the "This session" cost header: billed cost (all currencies) or API-price estimate fallback. */
export function formatSessionCostLabel(
  usage: SessionUsage | undefined,
  subscribed: boolean,
  overviewCostUsd: number | undefined,
  language: string,
): string {
  const billed = billedSessionCost(usage, subscribed);
  if (billed !== undefined) {
    return formatSessionCost(billed);
  }
  if (overviewCostUsd !== undefined && Number.isFinite(overviewCostUsd) && overviewCostUsd >= 0) {
    const usd = UsageFormat.usd(overviewCostUsd);
    return language.startsWith('zh') ? `${usd}（按 API 价格）` : `${usd} at API prices`;
  }
  return '';
}

export function formatMcpTokensPerTurn(tokens: number): string {
  return `${(tokens / 1000).toFixed(1)}k`;
}

export function formatSpeedSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

export function estimateTokenSum(items: ContextEstimateItem[] | undefined): number {
  if (!items) return 0;
  let total = 0;
  for (const item of items) {
    if (item.tokens !== undefined && item.tokens > 0) total += item.tokens;
  }
  return total;
}

const MCP_TILE_HUES: string[] = ['#2F6BFF', '#8B5CF6', '#14B8A6', '#F59E0B', '#EC4899', '#64748B'];

export function mcpServerHue(serverId: string): string {
  let hash = 2166136261;
  for (let i = 0; i < serverId.length; i++) {
    hash ^= serverId.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return MCP_TILE_HUES[hash % MCP_TILE_HUES.length];
}
