import { deleteAppearancePref, loadStoredStringPref, writeAppearancePref } from '../../state/AppearancePrefs';
import type { HomeMode } from './YuyuHomeModel';

const MODES_KEY: string = 'homeListModes';
interface SavedModes {
  owner: string;
  modes: Record<string, HomeMode>;
}

export function validMode(mode: string): boolean {
  return mode === 'closed' || mode === 'closedShort' || mode === 'short' || mode === 'full';
}

export function hostOf(key: string): string {
  if (!key.startsWith('bot:') && !key.startsWith('project:')) return '';
  const slash = key.indexOf('/');
  return slash > 0 && slash < key.length - 1 ? key.substring(key.indexOf(':') + 1, slash) : '';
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
        if (hostOf(key) && validMode(saved.modes[key])) modes[key] = saved.modes[key];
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
