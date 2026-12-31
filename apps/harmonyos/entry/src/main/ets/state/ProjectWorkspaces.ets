// Where each project's last session was started from this device, for a computer set to remember it.

import type { NewSessionWorkspace } from '@yuyu/kit';
import { loadStoredStringPref, writeAppearancePref } from './AppearancePrefs';

const KEY = 'project-workspaces';

function saved(): Record<string, string> {
  try {
    const all = JSON.parse(loadStoredStringPref(KEY, '{}')) as Record<string, string>;
    if (all !== null && typeof all === 'object' && !Array.isArray(all)) return all;
  } catch { /* No readable preference. */ }
  return {};
}

/** `owner` is the server and the account in use, as `AppStore.workflowOwner` writes them. */
export function projectWorkspace(owner: string, hostId: string, path: string): string | undefined {
  const last: string | undefined = saved()[JSON.stringify([owner, hostId, path])];
  return typeof last === 'string' ? last : undefined;
}

export function keepProjectWorkspace(owner: string, hostId: string, path: string, picked: NewSessionWorkspace): void {
  const all = saved();
  all[JSON.stringify([owner, hostId, path])] = picked;
  writeAppearancePref(KEY, JSON.stringify(all));
}
