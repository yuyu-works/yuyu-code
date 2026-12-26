// Remote Desktop came as a plugin before it was part of the app. Whether the plugin was in use
// settles the switch once, as the settings load. What an installed copy left goes after that: its
// files, and its entry in the native plugins' registry.

import { rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  REMOTE_DESKTOP_ID,
  remoteDesktopSwitch,
  type RemoteDesktopSettings,
} from '@shared/remote-desktop'
import type { SettingsFile } from '@shared/settings'
import { readJsonFile, writeFileAtomic } from '../json-file'
import type { SettingsStore } from '../settings'

interface Registry {
  plugins?: Record<string, unknown>
}

const registryFile = (dir: string): string => join(dir, 'registry.json')

/** An absent registry has no plugins. Null means the registry could not be read. */
async function readRegistry(dir: string): Promise<Registry | null> {
  const read = await readJsonFile(registryFile(dir))
  if (read.kind === 'missing') return {}
  return read.kind === 'ok' && read.value && typeof read.value === 'object'
    ? (read.value as Registry)
    : null
}

/**
 * Whether the plugin was in use: the registry in `dir` has it installed and switched on, and its
 * files are there. An unreadable registry returns null so the switch stays off with a notice.
 */
export async function formerPluginWasOn(dir: string): Promise<boolean | null> {
  const registry = await readRegistry(dir)
  if (!registry) return null
  const entry = registry.plugins?.[REMOTE_DESKTOP_ID] as
    { installed?: unknown; enabled?: unknown } | undefined
  if (!entry?.installed || !entry.enabled) return false
  return stat(join(dir, REMOTE_DESKTOP_ID)).then(
    () => true,
    () => false,
  )
}

/**
 * The setting as Remote Desktop acts on it: off until the switch is settled, as while settings.json
 * could not be read.
 */
export function settledRemoteDesktop(settings: SettingsFile): RemoteDesktopSettings {
  return remoteDesktopSwitch(settings) === undefined
    ? { ...settings.remoteDesktop, enabled: false }
    : settings.remoteDesktop
}

/**
 * Removes what the plugin left, before the native plugins read their registry in `dir`. All of it
 * stays until the settled switch is on the disk, as nothing else tells how to settle it, and in an
 * app without the bundled program. What does not go now goes at a later start: once the native
 * plugins have read the registry, they save it as they know it.
 */
export async function retireFormerPlugin(
  dir: string,
  settings: Pick<SettingsStore, 'get' | 'readOnly' | 'flushWritten'>,
  hasBundledProgram: boolean,
): Promise<void> {
  if (!hasBundledProgram || settings.get().remoteDesktopVersion !== 1) return
  if (settings.readOnly || !(await settings.flushWritten())) return
  // Where an earlier build noted that it had turned the switch off.
  await rm(join(dirname(dir), `${REMOTE_DESKTOP_ID}.off`), { force: true })
  await rm(join(dir, REMOTE_DESKTOP_ID), { recursive: true, force: true })
  const registry = await readRegistry(dir)
  if (!registry?.plugins?.[REMOTE_DESKTOP_ID]) return
  const plugins = { ...registry.plugins }
  delete plugins[REMOTE_DESKTOP_ID]
  const content = `${JSON.stringify({ ...registry, plugins }, null, 2)}\n`
  await writeFileAtomic(registryFile(dir), content, 0o600)
}
