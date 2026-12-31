import { parseKeptMarketSkill } from '@yuyu/kit';
import type { MarketplaceInstalledItem, TaskNeedSummary } from '@yuyu/kit';
import { accountScopeKey, accountSession } from '../../state/AccountState';
import type { AppStore } from '../../state/AppStore';
import { batchPlugin, marketBatchUpdates, skillUpdateParams } from '../../state/MarketplaceProtocol';
import { securityLock } from '../../state/SecurityLockStore';
import { canRetryNeed, stoppedNeed } from './YuyuLibraryModel';
import type { LibraryItem, LibraryRead } from './YuyuLibraryModel';

export function libraryOwner(store: AppStore): string {
  return JSON.stringify([accountScopeKey(), accountSession.sessionGeneration, store.workflowOwner()]);
}

export interface LibraryRetry {
  hostId: string;
  taskId: string;
  stepId: string;
  title: string;
  need: TaskNeedSummary;
  key: string;
}

export function libraryRetry(store: AppStore, read: LibraryRead | undefined, taskId: string,
  stepId: string): LibraryRetry | undefined {
  if (securityLock.isLocked || !read?.retryStep || read.tasks !== 'ready' || !store.hostOnline(read.hostId)) return undefined;
  const id = read.hostId;
  const host = store.hosts.find(h => h.id === id);
  const task = store.tasks.find(t => t.hostId === id && t.id === taskId);
  const view = store.taskViewFor(id, taskId);
  if (!host || !task || task.archivedAt !== undefined || task.status !== 'running' ||
    view?.summary.updatedAt !== task.updatedAt) return undefined;
  const need = stoppedNeed(view);
  if (!need || need.stepId !== stepId || !canRetryNeed(need, Date.now())) return undefined;
  return { hostId: id, taskId, stepId, need, title: host.name + ' · ' + task.title,
    key: JSON.stringify([securityLock.lockCount, id, read.revision, taskId, task.updatedAt, need]) };
}

interface UpdateOffer {
  key: string;
  label: string;
  plugin: boolean;
}

export interface LibraryBatch {
  hostId: string;
  revision?: number;
  name: string;
  offers: UpdateOffer[];
}

interface SkillRepositoryRefresh {
  id: string;
  refresh: boolean;
}

function offerKey(item: MarketplaceInstalledItem, latest?: string | null): string {
  return JSON.stringify([item.kind, item.id, item.sourceLabel, item.origin, item.listingId, item.version,
    item.availableUpdateRevision, item.updateVersion, latest]);
}

// Keep only what was shown in the confirmation. A refresh may remove offers but cannot add any.
export function libraryBatches(items: LibraryItem[]): LibraryBatch[] {
  const batches: LibraryBatch[] = [];
  for (const row of items) {
    let batch = batches.find(b => b.hostId === row.hostId);
    if (!batch) {
      batch = { hostId: row.hostId, revision: row.revision, name: row.host, offers: [] };
      batches.push(batch);
    }
    const key = offerKey(row.item, row.latest);
    if (batch.revision !== row.revision || batch.offers.some(offer => offer.key === key)) continue;
    const version = row.item.updateVersion || row.latest || row.item.availableUpdateRevision;
    batch.offers.push({ key, label: row.item.name + (version ? ' → ' + version : ''), plugin: row.item.kind === 'plugin' });
  }
  return batches;
}

function currentItem(store: AppStore, read: LibraryRead | undefined, key: string): MarketplaceInstalledItem | undefined {
  if (!read?.installed || read.market !== 'ready' || !read.skills) return undefined;
  const skills = read.skills;
  const items = marketBatchUpdates(read.installed, store.hostPlugins(read.hostId), skills);
  return items.find(item => offerKey(item, item.kind === 'skill' ? skills[item.id]?.latest : undefined) === key);
}

async function updateItem(store: AppStore, id: string, item: MarketplaceInstalledItem,
  canSend: () => boolean, ready: () => Promise<void>, verified?: (hostId: string) => boolean): Promise<boolean> {
  if (item.kind === 'plugin') {
    const plugin = batchPlugin(item, store.hostPlugins(id));
    if (!plugin) return false;
    await store.applyHostPluginUpdate(id, plugin, canSend, verified);
    const after = store.hostPlugins(id).find(p => p.id === item.id);
    return after !== undefined && !after.updateError && after.revision === item.availableUpdateRevision;
  }
  const params = skillUpdateParams(item);
  if (!params || item.kind !== 'skill') return false;
  if (item.sourceLabel === 'catalog') {
    const repo: SkillRepositoryRefresh = { id: item.id.split(':')[0], refresh: true };
    await store.requestHost(id, 'market.skillRepository', repo, undefined, canSend, 'noReplay');
    await ready();
    if (!canSend()) return false;
  }
  const result = await store.requestHost(id, 'market.addSkill', params, undefined, canSend, 'noReplay');
  const kept = parseKeptMarketSkill(result);
  return kept?.id === item.id && !!kept.version && kept.version !== item.version;
}

export async function updateLibraryComputer(store: AppStore, batch: LibraryBatch,
  read: () => LibraryRead | undefined, ready: () => Promise<void>, verified?: (hostId: string) => boolean): Promise<number> {
  let updated = 0;
  for (const offer of batch.offers) {
    try {
      // An earlier write can emit a change event and start another read of the same computer.
      await ready();
      const row = read();
      if (!row) break;
      const item = currentItem(store, row, offer.key);
      if (!item) continue;
      const canSend = (): boolean => currentItem(store, read(), offer.key) !== undefined;
      if (await updateItem(store, batch.hostId, item, canSend, ready, verified) && read()) updated++;
    } catch {
      // Count only verified writes. Never repeat an unanswered request.
    }
  }
  return updated;
}
