import type {
  HostSummary, InstalledTheme, InstalledYuyuPlugin, KeptMarketSkill, MarketplaceDiscoverItem, McpLibraryServer,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { checkedMarketSkills, isMarketplaceHostOnline } from '../../../../../yuyu_kit/src/main/ets/index';
import { buildMcpEditRemoveParams, mcpInstallServers } from './McpProtocol';
import { buildPluginIdOnlyParams, buildSkillEditRemoveParams } from './MarketplaceProtocol';
import type { PluginTarget } from './PluginInstallBatch';
import { installMarketplaceTheme, parseHostThemes, removeInstalledTheme, replaceConflictTheme } from './ThemesProtocol';
import { HostCallError, HostRequestNotStarted } from './HostSessions';

export interface MarketGuardStore {
  hosts: HostSummary[];
  hostWriteGuard(hostId: string): () => boolean;
}

interface MarketComputers extends MarketGuardStore {
  refreshHostPlugins(hostId: string, requireFresh?: boolean): Promise<InstalledYuyuPlugin[]>;
  requestHost(hostId: string, method: string, params?: Object | null, onStart?: (cancel: () => void) => void,
    current?: () => boolean, mode?: 'noReplay'): Promise<Object | null>;
}

// Capture the pairing and connection before showing the choice, not after the preceding write.
export function marketHostGuard(store: MarketGuardStore, id: string): () => boolean {
  try {
    const allowed = store.hostWriteGuard(id);
    return (): boolean => allowed() && store.hosts.some((host: HostSummary): boolean =>
      host.id === id && host.connection !== 'offline' && isMarketplaceHostOnline(host));
  } catch {
    return (): boolean => false;
  }
}

export function marketInstallFailure(error: Error): string {
  // A disconnect can reach the call before the connection observer invalidates the batch.
  if (error instanceof HostCallError ? error.code === 'offline' : error.message === 'offline') return 'unconfirmed';
  if (error instanceof HostCallError) return error.code === 'forbidden' ? 'denied' : 'failed';
  if (error instanceof HostRequestNotStarted) return 'failed';
  return 'unconfirmed';
}

export interface MarketInstallation {
  id: string;
  theme?: InstalledTheme;
  plugin?: InstalledYuyuPlugin;
}

// A matching local id blocks a second install, but only the original source authorizes removal.
export async function marketInstalledId(store: MarketComputers, host: string, item: MarketplaceDiscoverItem,
  serverId: string = ''): Promise<string> {
  return (await readMarketInstallation(store, host, item, serverId, true))?.id ?? '';
}

// Never infer absence from a missing or partially decoded list.
export async function readMarketInstallation(store: MarketComputers, host: string, item: MarketplaceDiscoverItem,
  serverId: string = '', includeCollisions: boolean = false): Promise<MarketInstallation | null> {
  if (item.kind === 'plugin') {
    const plugins = await store.refreshHostPlugins(host, true);
    const plugin = plugins.find((p: InstalledYuyuPlugin): boolean =>
      p.source.kind === 'kettu' && p.source.id === item.id);
    return plugin ? { id: plugin.id, plugin } : null;
  }
  if (item.kind === 'theme') {
    const raw = await store.requestHost(host, 'themes.get', null);
    const fields = raw as Record<string, Object> | null;
    const list = fields?.['installed'] ?? fields?.['themes'];
    const themes = parseHostThemes(raw).installed;
    if (!Array.isArray(list) || themes.length !== list.length) throw new Error('Invalid theme list');
    const theme = themes.find((t: InstalledTheme): boolean =>
      !t.builtin && !t.plugin && t.marketplace?.listingId === item.id);
    return theme ? { id: theme.id, theme } : null;
  }
  const settings = await store.requestHost(host, 'settings.get', null);
  const id = item.source === 'community' ? 'kettu:' + item.id : serverId || item.id;
  if (id.startsWith('plugin:')) return null;
  if (item.kind === 'skill') {
    const skills = checkedMarketSkills(settings);
    if (!skills) throw new Error('Invalid skill list');
    const source = item.source === 'community' ? 'kettu' : 'catalog';
    return skills.some((skill: KeptMarketSkill): boolean =>
      skill.id === id && (includeCollisions || skill.source === source)) ? { id } : null;
  }
  const servers = mcpInstallServers(settings);
  if (!servers) throw new Error('Invalid MCP server list');
  const source = item.source === 'community' ? 'kettu' : 'registry';
  return servers.some((server: McpLibraryServer): boolean =>
    server.id === id && (includeCollisions || server.source === source)) ? { id } : null;
}

export async function removeMarketInstallation(store: MarketComputers, host: string, item: MarketplaceDiscoverItem,
  installation: MarketInstallation, current: () => boolean): Promise<void> {
  const rpc = (method: string, params: Object | null): Promise<Object | null> =>
    store.requestHost(host, method, params, undefined, current, 'noReplay');
  const id = installation.id;
  if (!current()) throw new HostRequestNotStarted('offline');
  if (item.kind === 'theme') {
    await removeInstalledTheme(rpc, id);
  } else if (item.kind === 'plugin') {
    await rpc('plugins.uninstall', buildPluginIdOnlyParams(id));
  } else if (item.kind === 'skill' || item.kind === 'mcp') {
    // Patch only this entry. A full settings write could drop a concurrent edit on another computer.
    await rpc('settings.update', item.kind === 'skill' ? buildSkillEditRemoveParams([id]) : buildMcpEditRemoveParams([id]));
  }
}

export async function installTargetTheme(store: MarketComputers, host: string, listing: string,
  current: () => boolean, confirm: (name: string) => Promise<boolean>): Promise<string> {
  const rpc = (method: string, params: Object | null): Promise<Object | null> =>
    store.requestHost(host, method, params, undefined, current, 'noReplay');
  // Do not switch the active theme, or fall back to a different connected computer.
  let answer = await installMarketplaceTheme(rpc, listing, false, false);
  if (answer.status === 'conflict' && answer.conflictToken) {
    if (!current() || !await confirm(answer.existingName ?? '') || !current()) return 'failed';
    answer = await replaceConflictTheme(rpc, answer.conflictToken);
  }
  return answer.status === 'installed' ? 'done' : 'failed';
}

export function canChooseTarget(target: PluginTarget): boolean {
  return target.status === '' || target.status === 'failed' || target.status === 'denied' ||
    target.status === 'stopped';
}

export function canRetryTarget(target: PluginTarget): boolean {
  return target.status === 'failed' || target.status === 'denied' || target.status === 'unconfirmed' ||
    target.status === 'unreadable';
}
