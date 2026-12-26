import type {
  HostSummary, InstalledTheme, KeptMarketSkill, MarketplaceDiscoverItem, McpLibraryServer,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { checkedMarketSkills, isMarketplaceHostOnline } from '../../../../../yuyu_kit/src/main/ets/index';
import { mcpInstallServers } from './McpProtocol';
import type { PluginTarget } from './PluginInstallBatch';
import { installMarketplaceTheme, parseHostThemes, replaceConflictTheme } from './ThemesProtocol';
import { HostCallError, HostRequestNotStarted } from './HostSessions';

export interface MarketGuardStore {
  hosts: HostSummary[];
  hostWriteGuard(hostId: string): () => boolean;
}

interface MarketComputers extends MarketGuardStore {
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
  if (error instanceof HostCallError) return error.code === 'forbidden' ? 'denied' : 'failed';
  if (error instanceof HostRequestNotStarted) return 'failed';
  return 'unconfirmed';
}

// Never infer absence from a missing or partially decoded list.
export async function marketInstalledId(store: MarketComputers, host: string, item: MarketplaceDiscoverItem,
  serverId: string = ''): Promise<string> {
  if (item.kind === 'theme') {
    const raw = await store.requestHost(host, 'themes.get', null);
    const fields = raw as Record<string, Object> | null;
    const list = fields?.['installed'] ?? fields?.['themes'];
    const themes = parseHostThemes(raw).installed;
    if (!Array.isArray(list) || themes.length !== list.length) throw new Error('Invalid theme list');
    return themes.find((theme: InstalledTheme): boolean =>
      !theme.builtin && !theme.plugin && theme.marketplace?.listingId === item.id)?.id ?? '';
  }
  const settings = await store.requestHost(host, 'settings.get', null);
  const id = item.source === 'community' ? 'kettu:' + item.id : serverId || item.id;
  if (item.kind === 'skill') {
    const skills = checkedMarketSkills(settings);
    if (!skills) throw new Error('Invalid skill list');
    return skills.find((skill: KeptMarketSkill): boolean => skill.id === id)?.id ?? '';
  }
  const servers = mcpInstallServers(settings);
  if (!servers) throw new Error('Invalid MCP server list');
  return servers.find((server: McpLibraryServer): boolean => server.id === id)?.id ?? '';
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
