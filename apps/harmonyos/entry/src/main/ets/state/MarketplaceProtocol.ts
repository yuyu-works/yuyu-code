// Wire protocol builders for Marketplace discovery, installation, management, and publishing RPCs.
// Matches Kettu origin/dev src/shared/agent-host.ts and src/shared/remote/host-admin.ts.

import type {
  MarketplaceItemKind,
  MarketplaceInstalledItem,
  MarketplaceInstalledSummary,
  MarketplaceVisibility,
} from '../../../../../yuyu_kit/src/main/ets/model/MarketplaceModels';
import type { KeptMarketSkill, ParsedSkillUpdateInfo } from '../../../../../yuyu_kit/src/main/ets/model/MarketplaceRedesign';
import type { InstalledYuyuPlugin } from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import type {
  PluginSetting,
  PluginSettingOption,
} from '../../../../../yuyu_kit/src/main/ets/model/BotModelsV2';

type WireObject = Record<string, unknown>;

export interface CommunityQueryOptions {
  q?: string;
  kind?: MarketplaceItemKind;
  publisher?: string;
  cursor?: string;
  refresh?: boolean;
}

export interface ListingChangePayload {
  name?: string;
  description?: string;
  about?: string;
  visibility?: MarketplaceVisibility;
}

/** Maps internal MarketplaceItemKind to wire PublishKind for `market.community`. */
export function toWirePublishKind(kind: MarketplaceItemKind): string {
  if (kind === 'plugin') return 'agent-plugin';
  if (kind === 'mcp') return 'mcp-server';
  return kind;
}

export function buildCommunityQueryParams(opts: CommunityQueryOptions): Object {
  const out: WireObject = {};
  if (opts.q !== undefined && opts.q.trim().length > 0) {
    out.q = opts.q.trim().substring(0, 100);
  }
  if (opts.kind !== undefined) {
    out.kind = toWirePublishKind(opts.kind);
  }
  if (opts.publisher !== undefined && opts.publisher.trim().length > 0) {
    out.publisher = opts.publisher.trim().replace(/^@/, '');
  }
  if (opts.cursor !== undefined && opts.cursor.length > 0) {
    out.cursor = opts.cursor;
  }
  if (opts.refresh === true) {
    out.refresh = true;
  }
  return out as Object;
}

export function buildListingIdParams(id: string): Object {
  const out: WireObject = { id };
  return out as Object;
}

export function buildAddCommunityWorkflowParams(id: string, approve: boolean = true): Object {
  const out: WireObject = { id, approve };
  return out as Object;
}

export function buildReportCommunityParams(id: string, message: string): Object {
  const out: WireObject = { id, message };
  return out as Object;
}

export function buildAddCatalogSkillParams(id: string): Object {
  const out: WireObject = { source: { kind: 'catalog', id } };
  return out as Object;
}

export function buildAddCommunitySkillParams(id: string): Object {
  const out: WireObject = { source: { kind: 'kettu', id } };
  return out as Object;
}

export function buildAddGitHubSkillParams(url: string): Object {
  const out: WireObject = { source: { kind: 'github', url } };
  return out as Object;
}

export function skillUpdateParams(item: MarketplaceInstalledItem): Object | null {
  if (item.sourceLabel === 'kettu' && item.listingId) return buildAddCommunitySkillParams(item.listingId);
  if (item.sourceLabel === 'catalog') return buildAddCatalogSkillParams(item.id);
  if (item.sourceLabel !== 'github' || !item.origin) return null;
  let url = item.origin.trim();
  // Older installations saved the repository URL without the skill's subfolder.
  const parts = item.id.substring('github:'.length).split('/');
  if (item.id.startsWith('github:') && parts.length > 2 && /^https:\/\/github\.com\/[^/]+\/[^/]+\/?$/i.test(url)) {
    const repo = url.replace(/\/$/, '').replace(/\.git$/, '');
    if (repo.toLowerCase() !== `https://github.com/${parts[0]}/${parts[1]}`.toLowerCase() ||
      parts.some((part: string): boolean => !part || part === '.' || part === '..' || part.includes('\\'))) return null;
    url = repo + '/tree/HEAD/' + parts.slice(2).map((part: string): string => encodeURIComponent(part)).join('/');
  }
  return buildAddGitHubSkillParams(url);
}

export function batchPlugin(item: MarketplaceInstalledItem, plugins: InstalledYuyuPlugin[]): InstalledYuyuPlugin | undefined {
  if (!item.availableUpdateRevision) return undefined;
  return plugins.find((p: InstalledYuyuPlugin): boolean => p.id === item.id &&
    !p.updateError && p.held === undefined && p.availableUpdate?.revision === item.availableUpdateRevision);
}

export function marketBatchUpdates(
  installed: MarketplaceInstalledSummary, plugins: InstalledYuyuPlugin[], skills: Record<string, ParsedSkillUpdateInfo>,
  ready: (kind: MarketplaceItemKind) => boolean = (): boolean => true,
): MarketplaceInstalledItem[] {
  return installed.items.filter((item: MarketplaceInstalledItem): boolean => {
    if (item.builtIn || item.external || !ready(item.kind)) return false;
    const unread = installed.unread;
    if (item.kind === 'plugin') return !unread?.plugins && batchPlugin(item, plugins) !== undefined;
    if (item.kind !== 'skill' || skillUpdateParams(item) === null) return false;
    const listing = item.listingId;
    const community = item.hasUpdate === true && unread?.community !== null &&
      (!listing || !unread?.community.includes(listing));
    const check = skills[item.id];
    return community || (check?.hasUpdate === true && !check.error && unread?.skills !== null &&
      !unread?.skills.includes(item.id));
  });
}

export function buildAddLocalSkillParams(path: string): Object {
  const out: WireObject = { source: { kind: 'local', path } };
  return out as Object;
}

export function buildSkillFilesParams(
  id: string,
  kind: 'installed' | 'builtin' | 'local' = 'installed',
  path?: string,
): Object {
  const out: WireObject = { id, kind };
  if (path !== undefined && path.length > 0) out.path = path;
  return out as Object;
}

export function buildImportExternalSkillParams(
  path: string,
  agents: 'all' | string[] = 'all',
  conflict: 'check' | 'replace' | 'rename' = 'replace',
  newName?: string,
): Object {
  const out: WireObject = { path, agents, conflict };
  if (newName !== undefined && newName.length > 0) out.newName = newName;
  return out as Object;
}

export function buildSetSkillTerminalParams(agentId: string, on: boolean): Object {
  const out: WireObject = { agentId, on };
  return out as Object;
}

export function encodeKeptSkillForPut(skill: KeptMarketSkill): Object {
  const base: WireObject = {};
  if (skill.raw !== undefined && typeof skill.raw === 'object' && skill.raw !== null) {
    const rawObj = skill.raw as WireObject;
    const keys = Object.keys(rawObj);
    for (let i = 0; i < keys.length; i++) {
      base[keys[i]] = rawObj[keys[i]];
    }
  }
  base.id = skill.id;
  base.name = skill.name;
  base.description = skill.description;
  base.source = skill.source;
  base.origin = skill.origin;
  base.version = skill.version;
  base.agents = skill.agents;
  base.on = skill.on;
  return base as Object;
}

export function buildSkillEditPutParams(skills: KeptMarketSkill[]): Object {
  const encoded: Object[] = [];
  for (let i = 0; i < skills.length; i++) {
    encoded.push(encodeKeptSkillForPut(skills[i]));
  }
  return {
    patch: {
      marketplace: {
        skillsEdit: {
          put: encoded,
        },
      },
    },
  };
}

export function buildSkillEditRemoveParams(skillIds: string[]): Object {
  return {
    patch: {
      marketplace: {
        skillsEdit: {
          remove: skillIds,
        },
      },
    },
  };
}

export function buildLegacySkillsFullPatchParams(skills: KeptMarketSkill[]): Object {
  const encoded: Object[] = [];
  for (let i = 0; i < skills.length; i++) {
    encoded.push(encodeKeptSkillForPut(skills[i]));
  }
  return buildRawLegacySkillsFullPatchParams(encoded);
}

export function buildRawLegacySkillsFullPatchParams(entries: Object[]): Object {
  return {
    patch: {
      marketplace: {
        skills: entries,
      },
    },
  };
}

export function buildDisabledBuiltinSkillsPatchParams(disabledNames: string[]): Object {
  return {
    patch: {
      marketplace: {
        disabledBuiltinSkills: disabledNames,
      },
    },
  };
}

export function buildPluginInspectCommunityParams(id: string): Object {
  return { source: { kind: 'kettu', id } };
}

export function buildPluginInspectGitHubParams(url: string): Object {
  return { source: { kind: 'github', url } };
}

export function buildPluginInspectLocalParams(path: string): Object {
  return { source: { kind: 'local', path } };
}

export function buildPluginTokenParams(token: string): Object {
  return { token };
}

export function buildPluginToolAgentsParams(pluginId: string, agents: 'all' | string[]): Object {
  return { pluginId, agents };
}

export function buildPluginIdOnlyParams(pluginId: string): Object {
  return { pluginId };
}

export function buildBundleCommitParams(token: string, values: Record<string, string>): Object {
  return { token, values };
}

export function buildWorkflowEnabledParams(workflowId: string, enabled: boolean): Object {
  return { workflowId, enabled };
}

export function localBundleReview(path: string): Object {
  return { path, review: true };
}

/** The host recognizes a local reinstall before it normalizes the source to manual. */
export function localBundleRegistration(entry: Object): Object {
  return { ...(entry as WireObject), source: 'registry' };
}

export function buildPathParams(path: string): Object {
  return { path };
}

export function buildCheckFolderParams(path: string, draftId?: string): Object {
  const out: WireObject = { path };
  if (draftId !== undefined && draftId.length > 0) out.draftId = draftId;
  return out as Object;
}

export function buildPublishFolderParams(
  path: string,
  visibility: 'public' | 'private',
  notes?: string,
  handle?: string,
  draftId?: string,
): Object {
  const out: WireObject = { path, visibility };
  if (notes !== undefined && notes.trim().length > 0) out.notes = notes.trim();
  if (handle !== undefined && handle.trim().length > 0) out.handle = handle.trim().replace(/^@/, '');
  if (draftId !== undefined && draftId.length > 0) out.draftId = draftId;
  return out as Object;
}

export function buildSetPublisherParams(handle: string): Object {
  return { handle: handle.trim().replace(/^@/, '') };
}

export function buildUpdateListingParams(id: string, change: ListingChangePayload): Object {
  const patch: WireObject = {};
  if (change.name !== undefined) patch.name = change.name;
  if (change.description !== undefined) patch.description = change.description;
  if (change.about !== undefined) patch.about = change.about;
  if (change.visibility !== undefined) patch.visibility = change.visibility;
  return { id, change: patch };
}

export function buildWithdrawVersionParams(id: string, version: string): Object {
  return { id, version };
}

export function buildVersionFilesParams(id: string, version: string): Object {
  return { id, version };
}

/** Encodes a newly installed MCP server into a lossless wire payload for `settings.update` (`mcpEdit.put`). */
export function buildNewMcpServerEntry(
  id: string,
  name: string,
  title: string,
  source: 'registry' | 'kettu' | 'manual',
  version: string | null,
  specRaw: Object,
  agents: 'all' | string[],
  terminal?: boolean,
  previous?: Object | null,
): Object {
  if (previous && id.startsWith('local-mcpb:')) {
    return { ...(previous as WireObject), title, version, spec: specRaw };
  }
  const out: WireObject = {
    id,
    name,
    title,
    source,
    version,
    spec: specRaw,
    agents,
    on: true,
  };
  if (typeof terminal === 'boolean') {
    out.terminal = terminal;
  }
  return out as Object;
}

export function buildRawMcpEditPutParams(entries: Object[]): Object {
  return {
    patch: {
      marketplace: {
        mcpEdit: {
          put: entries,
        },
      },
    },
  };
}

export function buildRawLegacyMcpFullPatchParams(entries: Object[]): Object {
  return {
    patch: {
      marketplace: {
        mcp: entries,
      },
    },
  };
}

export interface ParsedLocalizedPluginField {
  text: string;
  map?: Record<string, string>;
}

function asWireObj(raw: unknown): WireObject | undefined {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as WireObject) : undefined;
}

function mergeStringMap(target: Record<string, string>, raw: unknown): void {
  const o = asWireObj(raw);
  if (o === undefined) return;
  const keys = Object.keys(o);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const v = o[k];
    if (typeof v === 'string' && v.trim().length > 0) {
      target[k] = v.trim();
    }
  }
}

/**
 * Parses a plugin setting field that may be either a plain string or a localized object
 * (`{ en, 'zh-CN', ... }`), optionally merged with a legacy sidecar map (`titles` / `descriptions`).
 */
export function parsePluginSettingLocalizedField(
  rawField: unknown,
  legacyMapRaw: unknown,
  fallback: string = '',
): ParsedLocalizedPluginField {
  const map: Record<string, string> = {};
  let directText = '';
  if (typeof rawField === 'string') {
    directText = rawField.trim();
  } else {
    mergeStringMap(map, rawField);
  }
  mergeStringMap(map, legacyMapRaw);

  const mapKeys = Object.keys(map);
  if (directText.length === 0 && mapKeys.length > 0) {
    directText = map['en'] ?? map['zh-CN'] ?? map[mapKeys[0]] ?? '';
  }
  const text = directText.length > 0 ? directText : fallback;
  return mapKeys.length > 0 ? { text, map } : { text };
}

/** Parses one plugin setting declaration, supporting localized objects on title, description, and options[].title. */
export function parsePluginSettingEntry(raw: unknown): PluginSetting | undefined {
  const item = asWireObj(raw);
  if (item === undefined) return undefined;
  const key = typeof item.key === 'string' ? item.key.trim() : '';
  if (key.length === 0) return undefined;

  const titleField = parsePluginSettingLocalizedField(item.title, item.titles, key);
  const descField = parsePluginSettingLocalizedField(item.description, item.descriptions, '');

  const options: PluginSettingOption[] = [];
  if (Array.isArray(item.options)) {
    for (let j = 0; j < item.options.length; j++) {
      const opt = asWireObj(item.options[j]);
      if (opt === undefined) continue;
      const val = typeof opt.value === 'string' ? opt.value : '';
      const optTitle = parsePluginSettingLocalizedField(opt.title, opt.titles, val);
      options.push({
        value: val,
        title: optTitle.text,
        titles: optTitle.map,
      });
    }
  }

  const setting: PluginSetting = {
    key,
    type: typeof item.type === 'string' && item.type.trim().length > 0 ? item.type.trim() : 'string',
    title: titleField.text,
    titles: titleField.map,
    description: descField.text.length > 0 ? descField.text : undefined,
    descriptions: descField.map,
    options: options.length > 0 ? options : undefined,
    required: typeof item.required === 'boolean' ? item.required : undefined,
  };
  if (typeof item.default === 'string') {
    setting.defaultText = item.default;
  } else if (typeof item.default === 'boolean') {
    setting.defaultBool = item.default;
  }
  return setting;
}

/** Parses a plugin's `settings` array with full multi-language object compatibility. */
export function parsePluginSettingsList(raw: unknown): PluginSetting[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginSetting[] = [];
  for (let i = 0; i < raw.length; i++) {
    const parsed = parsePluginSettingEntry(raw[i]);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}
