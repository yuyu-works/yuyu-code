// The folders of the skills Kettu keeps, on disk: writing the files of one that came with a sync, and
// settling what a crash left of a change that was moving them.

import { randomUUID } from 'node:crypto'
import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { HostError } from '../errors'
import { t } from '../i18n'
import {
  moveIntoEmpty,
  placeState,
  recoverFolders,
  replacedName,
  replacedPath,
} from '../replace-folder'

// A failed rollback can leave the only local edit here, even when an editor has
// already recreated the target. Ordinary replacement recovery would discard it.
export function checkingName(name: string): string | null {
  return /^\.checking-[0-9a-f-]{36}-([a-z0-9-]+)$/.exec(name)?.[1] ?? null
}

export async function skillSwap(
  target: string,
  guarded: boolean,
): Promise<{ pending?: string; partial: string; aside: string }> {
  const store = await realpath(path.dirname(target))
  const id = randomUUID()
  if (!guarded) {
    return { partial: path.join(store, `.partial-${id}`), aside: replacedPath(target) }
  }
  const pending = path.join(store, `.checking-${id}-${path.basename(target)}`)
  await mkdir(pending)
  return { pending, partial: path.join(pending, 'incoming'), aside: path.join(pending, 'previous') }
}

async function recoverCheckedSkills(store: string, kept: Set<string>): Promise<void> {
  if (!kept.size) return
  const entries = await readdir(store, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const name = checkingName(entry.name)
    if (!name || !kept.has(name) || !entry.isDirectory()) continue
    const previous = path.join(store, entry.name, 'previous')
    const target = path.join(store, name)
    if ((await placeState(previous)) !== 'folder' || (await placeState(target)) !== 'empty')
      continue
    // Never clean up a competing save. A failed restore can be tried again on restart.
    await moveIntoEmpty(previous, target).catch(() => {})
  }
}

/** Writes a synced skill's files as the new folder `dir`, and nothing outside it. */
export async function writeSyncedFiles(
  dir: string,
  files: readonly { path: string; data: Buffer }[],
): Promise<void> {
  await mkdir(dir, { recursive: true })
  const root = await realpath(dir)
  for (const file of files) {
    const target = path.resolve(root, ...file.path.split('/'))
    const outside = (): HostError =>
      new HostError('invalid_params', t('marketSkills.outside', { path: file.path }))
    if (!target.startsWith(root + path.sep)) throw outside()
    await mkdir(path.dirname(target), { recursive: true })
    const parent = await realpath(path.dirname(target))
    if (parent !== root && !parent.startsWith(root + path.sep)) throw outside()
    await writeFile(target, file.data, { mode: 0o644 })
  }
}

/**
 * Puts back the folders of kept skills that a change was moving when the host stopped, and removes
 * the old copies of those that are in place.
 */
export async function recoverSkillFolders(
  store: string,
  rollbackStore: string,
  skills: readonly { id: string; dir: string; version: string | null }[],
  rollbacks: Readonly<Record<string, { previous: { version: string | null } }>>,
): Promise<void> {
  const kept = new Set(skills.map((skill) => skill.dir))
  await recoverCheckedSkills(store, kept)
  await recoverFolders(store, (name) => kept.has(name))
  const backups = await readdir(rollbackStore).catch((): string[] => [])
  for (const { id, dir, version } of skills) {
    if (!backups.includes(dir)) continue
    const target = path.join(store, dir)
    if ((await placeState(target)) !== 'empty') continue
    // An update moves the skill to where its backup goes. That is what is there when no other
    // version is recorded, or when the backup before is still aside.
    const recorded = rollbacks[id]
    const aside = backups.some((name) => replacedName(name) === dir)
    if (recorded && recorded.previous.version !== version && !aside) continue
    const backup = path.join(rollbackStore, dir)
    if ((await placeState(backup)) === 'folder') await moveIntoEmpty(backup, target)
  }
  await recoverFolders(rollbackStore)
}
