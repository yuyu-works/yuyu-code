import { HOME_BOTS_COLLAPSED_KEY, HOME_PINNED_COLLAPSED_KEY } from '@yuyu/kit';
import { deleteAppearancePref, loadStoredStringPref, writeAppearancePref } from '../../state/AppearancePrefs';
import type { AppStore } from '../../state/AppStore';
import type { HomeMode } from './YuyuHomeModel';

const MODES_KEY: string = 'homeListModes';
const IMPORT_KEY: string = 'homeListFoldsImported';
interface SavedModes {
  owner: string;
  modes: Record<string, HomeMode>;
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
    const saved: SavedModes = { owner: store.workflowOwner(), modes };
    const raw = JSON.stringify(saved);
    writeAppearancePref(MODES_KEY, raw);
    if (loadStoredStringPref(MODES_KEY) !== raw) return true;
  }
  writeAppearancePref(IMPORT_KEY, '1');
  return changed;
}

export function saveModes(owner: string, modes: Record<string, HomeMode>): void {
  if (!Object.keys(modes).length) {
    deleteAppearancePref(MODES_KEY);
    return;
  }
  const saved: SavedModes = { owner, modes };
  writeAppearancePref(MODES_KEY, JSON.stringify(saved));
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

// Also run when a server changes or a computer is forgotten before Home has mounted.
export function forgetHomeModes(owner?: string, host?: string): void {
  if (!owner || !host) {
    deleteAppearancePref(MODES_KEY);
    return;
  }
  const modes = readModes(owner);
  const kept: Record<string, HomeMode> = {};
  for (const key of Object.keys(modes)) {
    if (hostOf(key) !== host) kept[key] = modes[key];
  }
  saveModes(owner, kept);
}
