import { HOME_BOTS_COLLAPSED_KEY, HOME_PINNED_COLLAPSED_KEY, ownerOrdersTransition, parseBotChatOrder } from '@yuyu/kit';
import type { BotChatOrder } from '@yuyu/kit';
import { deleteAppearancePref, loadStoredStringPref, writeAppearancePref } from '../../state/AppearancePrefs';
import type { AppStore } from '../../state/AppStore';
import type { HomeMode } from './YuyuHomeModel';

const MODES_KEY: string = 'homeListModes';
const IMPORT_KEY: string = 'homeListFoldsImported';
const BOT_CHAT_ORDER_KEY: string = 'homeBotChatOrders';
interface SavedModes {
  owner: string;
  modes: Record<string, HomeMode>;
}
interface SavedBotChatOrders {
  owner: string;
  orders: Record<string, Object>;
}

export function validMode(mode: string): boolean {
  return mode === 'closed' || mode === 'closedShort' || mode === 'short' || mode === 'full';
}

export function hostOf(key: string): string {
  if (key.startsWith('host:') && !key.includes('/')) return key.substring(5);
  if (!key.startsWith('bot:') && !key.startsWith('project:')) return '';
  const slash = key.indexOf('/');
  return slash > 0 && slash < key.length - 1 ? key.substring(key.indexOf(':') + 1, slash) : '';
}

export function sectionKey(key: string): boolean {
  return key === 'bots' || key === 'pinned' || key === 'projects';
}

// Classic folds have no owner. Import them once on this device, never again after
// switching servers or forgetting a computer, and leave the original keys intact.
export function importHomeFolds(store: AppStore, modes: Record<string, HomeMode>): boolean {
  if (loadStoredStringPref(IMPORT_KEY) === '1') return false;
  const hosts = new Set<string>(store.sessionCardHosts().map(h => h.id));
  let changed = false;
  const take = (key: string, open: boolean): void => {
    if (modes[key] !== undefined) return;
    modes[key] = open ? 'full' : 'closed';
    changed = true;
  };
  for (const key of Object.keys(store.homeFolds)) {
    if ((key.startsWith('host:') || key.startsWith('project:')) && hosts.has(hostOf(key))) {
      take(key, store.homeFolds[key]);
    }
  }
  // Only flat layout still has a single Bots section. Never fold each Bot separately.
  if (AppStorage.get<boolean>(HOME_BOTS_COLLAPSED_KEY)) take('bots', false);
  if (AppStorage.get<boolean>(HOME_PINNED_COLLAPSED_KEY)) take('pinned', false);
  if (changed) {
    const raw = saveModes(store.workflowOwner(), modes);
    if (loadStoredStringPref(MODES_KEY) !== raw) return true;
  }
  writeAppearancePref(IMPORT_KEY, '1');
  return changed;
}

export function saveModes(owner: string, modes: Record<string, HomeMode>): string {
  if (!Object.keys(modes).length) {
    deleteAppearancePref(MODES_KEY);
    return '';
  }
  const saved: SavedModes = { owner, modes };
  const raw = JSON.stringify(saved);
  writeAppearancePref(MODES_KEY, raw);
  return raw;
}

export function readModes(owner: string): Record<string, HomeMode> {
  const modes: Record<string, HomeMode> = {};
  const raw = loadStoredStringPref(MODES_KEY);
  if (!raw) return modes;
  try {
    const saved = JSON.parse(raw) as SavedModes;
    if (saved.owner === owner) {
      for (const key of Object.keys(saved.modes)) {
        if ((sectionKey(key) || hostOf(key)) && validMode(saved.modes[key])) modes[key] = saved.modes[key];
      }
    } else deleteAppearancePref(MODES_KEY);
  } catch {
    deleteAppearancePref(MODES_KEY);
  }
  return modes;
}

let chatOrderRevision: number = 0;

export function botChatOrdersRevision(): number {
  return chatOrderRevision;
}

function parseSavedOrdersObject(rawOrders: Record<string, Object> | undefined): Record<string, BotChatOrder> {
  const orders: Record<string, BotChatOrder> = {};
  if (rawOrders === undefined || rawOrders === null || typeof rawOrders !== 'object' || Array.isArray(rawOrders)) {
    return orders;
  }
  for (const key of Object.keys(rawOrders)) {
    const slash = key.indexOf('/');
    if (slash <= 0 || slash >= key.length - 1) continue;
    const parsed = parseBotChatOrder(rawOrders[key]);
    if (parsed !== undefined) orders[key] = parsed;
  }
  return orders;
}

interface LoadedBotChatOrders {
  storedOwner: string;
  orders: Record<string, BotChatOrder>;
}

function loadRawBotChatOrders(): LoadedBotChatOrders | undefined {
  const raw = loadStoredStringPref(BOT_CHAT_ORDER_KEY);
  if (!raw) return undefined;
  try {
    const saved = JSON.parse(raw) as SavedBotChatOrders;
    if (typeof saved.owner !== 'string') {
      deleteAppearancePref(BOT_CHAT_ORDER_KEY);
      return undefined;
    }
    return { storedOwner: saved.owner, orders: parseSavedOrdersObject(saved.orders) };
  } catch {
    deleteAppearancePref(BOT_CHAT_ORDER_KEY);
    return undefined;
  }
}

export function saveBotChatOrders(owner: string, orders: Record<string, BotChatOrder>): string {
  if (!Object.keys(orders).length) {
    deleteAppearancePref(BOT_CHAT_ORDER_KEY);
    chatOrderRevision++;
    return '';
  }
  // Preserve a previously known signed-in owner if login info is transiently unreadable on startup.
  const existing = loadRawBotChatOrders();
  const effectiveOwner = existing !== undefined && ownerOrdersTransition(existing.storedOwner, owner) === 'hold'
    ? existing.storedOwner : owner;
  const raw = JSON.stringify({ owner: effectiveOwner, orders });
  writeAppearancePref(BOT_CHAT_ORDER_KEY, raw);
  chatOrderRevision++;
  return raw;
}

export function isHoldingBotChatOrders(owner: string): boolean {
  const loaded = loadRawBotChatOrders();
  if (loaded === undefined) return false;
  return ownerOrdersTransition(loaded.storedOwner, owner) === 'hold';
}

export function readBotChatOrders(owner: string, allowMutate: boolean = true): Record<string, BotChatOrder> {
  const loaded = loadRawBotChatOrders();
  if (loaded === undefined) return {};
  const transition = ownerOrdersTransition(loaded.storedOwner, owner);
  if (transition === 'same') return loaded.orders;
  if (transition === 'adopt') {
    if (allowMutate && Object.keys(loaded.orders).length > 0) {
      writeAppearancePref(BOT_CHAT_ORDER_KEY, JSON.stringify({ owner, orders: loaded.orders }));
    }
    return loaded.orders;
  }
  if (transition === 'hold') {
    // Cold start with unreadable login info is not an account switch: keep orders without wiping disk.
    return loaded.orders;
  }
  if (allowMutate) deleteAppearancePref(BOT_CHAT_ORDER_KEY);
  return {};
}

export function forgetBotChatOrder(owner: string, hostId: string, botId: string): void {
  if (!owner || !hostId || !botId) return;
  const target = hostId + '/' + botId;
  const orders = readBotChatOrders(owner, false);
  if (orders[target] === undefined) return;
  const kept: Record<string, BotChatOrder> = {};
  for (const key of Object.keys(orders)) {
    if (key !== target) kept[key] = orders[key];
  }
  saveBotChatOrders(owner, kept);
}

/**
 * Prunes stored chat orders for Bots that vanished from `hostId` right when `bots.list`
 * finishes loading, so Home never needs to inspect the full `store.bots` list on every tick.
 */
export function pruneBotChatOrdersForHost(owner: string, hostId: string, liveBotIds: Set<string>): boolean {
  if (!owner || !hostId) return false;
  const orders = readBotChatOrders(owner, false);
  const prefix = hostId + '/';
  const kept: Record<string, BotChatOrder> = {};
  let removed = false;
  for (const key of Object.keys(orders)) {
    if (key.startsWith(prefix) && !liveBotIds.has(key.substring(prefix.length))) {
      removed = true;
    } else {
      kept[key] = orders[key];
    }
  }
  if (!removed) return false;
  saveBotChatOrders(owner, kept);
  return true;
}

// Also run when a server changes or a computer is forgotten before Home has mounted.
export function forgetHomeModes(owner?: string, host?: string): void {
  if (!owner || !host) {
    deleteAppearancePref(MODES_KEY);
    deleteAppearancePref(BOT_CHAT_ORDER_KEY);
    chatOrderRevision++;
    return;
  }
  const modes = readModes(owner);
  const kept: Record<string, HomeMode> = {};
  for (const key of Object.keys(modes)) {
    if (hostOf(key) !== host) kept[key] = modes[key];
  }
  saveModes(owner, kept);
  const orders = readBotChatOrders(owner, false);
  const keptOrders: Record<string, BotChatOrder> = {};
  let orderChanged = false;
  const prefix = host + '/';
  for (const key of Object.keys(orders)) {
    if (key.startsWith(prefix)) orderChanged = true;
    else keptOrders[key] = orders[key];
  }
  if (orderChanged) saveBotChatOrders(owner, keptOrders);
}
