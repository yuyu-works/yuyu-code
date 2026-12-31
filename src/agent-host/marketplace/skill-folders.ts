// The folders of the skills Kettu keeps, on disk: writing the files of one that came with a sync, and
// settling what a crash left of a change that was moving them.

import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, realpath, rm, rmdir, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { HostError } from '../errors'
import { t } from '../i18n'
import { moveIntoEmpty, placeState, recoverFolders, replacedName } from '../replace-folder'

// A failed rollback can leave the only local edit here, even when an editor has
// already recreated the target. Ordinary replacement recovery would discard it.
export function checkingName(name: string): string | null {
  return /^\.checking-[0-9a-f-]{36}-([a-z0-9-]+)$/.exec(name)?.[1] ?? null
}

const WEEK = 7 * 24 * 60 * 60 * 1000
const REMOVE = { recursive: true, force: true } as const
const skillKey = (dir: string) => dir.replace(/-[a-f0-9]{16}$/, '')

// Keep the whole swap outside the skills store. Older hosts sweep unknown directories there.
// The incoming folder disappears on publication, so a completed backup is never mistaken
// for an interrupted change just because the user later removes the installed folder.
export class SkillHistory {
  private sequence = 0

  constructor(
    private readonly store: string,
    private readonly held: Set<string>,
    private readonly now: () => number,
  ) {}

  private async root(): Promise<string> {
    const store = await realpath(this.store).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return this.store
    })
    return path.join(path.dirname(store), 'skill-history')
  }

  async swap(
    dir: string,
    publish: (partial: string, aside: string) => Promise<boolean>,
  ): Promise<void> {
    const root = await this.root()
    await mkdir(root, { recursive: true, mode: 0o700 })
    if (!(await lstat(root)).isDirectory()) throw new Error('Invalid skill history folder')
    // Disambiguate successive saves on file systems with coarse timestamps.
    this.sequence = Math.max(this.now(), this.sequence + 1)
    const folder = path.join(root, `${this.sequence}-${randomUUID()}-${dir}`)
    const previous = path.join(folder, 'previous')
    this.held.add(folder)
    try {
      await mkdir(folder)
      try {
        const replaced = await publish(path.join(folder, 'incoming'), previous)
        if (!replaced) {
          await rmdir(folder).catch(() => {})
          return
        }
      } catch (error) {
        // moveFolders keeps both paths held if it cannot undo the move.
        if (!this.held.has(previous)) await rm(folder, REMOVE).catch(() => {})
        throw error
      }
      const at = new Date(this.now())
      await utimes(folder, at, at).catch(() => {})
    } finally {
      this.held.delete(folder)
    }
    await this.prune(skillKey(dir)).catch(() => {})
  }

  private async entries(key?: string, removing = false) {
    const root = await this.root()
    const info = await lstat(root).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (!info?.isDirectory()) return []
    const entries = await readdir(root, { withFileTypes: true })
    return entries
      .flatMap((entry) => {
        const match = /^(\d+)-[0-9a-f-]{36}-([a-z0-9-]+)$/.exec(entry.name)
        if (!entry.isDirectory() || !match) return []
        const dir = match[2]!
        const id = skillKey(dir)
        if (key && key !== id) return []
        const folder = path.join(root, entry.name)
        const previous = path.join(folder, 'previous')
        if (!removing && (this.held.has(folder) || this.held.has(previous))) return []
        return [{ dir, id, folder, previous, at: Number(match[1]) }]
      })
      .sort((a, b) => b.at - a.at)
  }

  async prune(key?: string): Promise<void> {
    const counts = new Map<string, number>()
    for (const { id, folder, previous } of await this.entries(key)) {
      const old = await lstat(previous).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      const count = (counts.get(id) ?? 0) + (old ? 1 : 0)
      counts.set(id, count)
      if (old && count <= 3 && this.now() - (await lstat(folder)).mtimeMs < WEEK) continue
      await rm(folder, REMOVE)
    }
  }

  async remove(key: string): Promise<boolean> {
    const entries = await this.entries(key, true)
    for (const { folder } of entries) await rm(folder, REMOVE)
    return entries.length > 0
  }

  async recover(kept: Set<string>): Promise<void> {
    const seen = new Set<string>()
    for (const { dir, folder, previous, at } of await this.entries()) {
      this.sequence = Math.max(this.sequence, at)
      if (!kept.has(dir) || seen.has(dir)) continue
      const target = path.join(this.store, dir)
      if ((await placeState(target)) !== 'empty' || (await placeState(previous)) !== 'folder')
        continue
      seen.add(dir)
      if ((await placeState(path.join(folder, 'incoming'))) !== 'folder') continue
      try {
        await moveIntoEmpty(previous, target)
      } catch {
        // Leave the only copy for the next start even if the target is still busy.
        this.held.add(previous)
      }
    }
  }
}

async function recoverCheckedSkills(store: string, kept: Set<string>): Promise<void> {
  if (!kept.size) return
  const entries = await readdir(store, { withFileTypes: true }).catch(() => [])
  const newest = new Map<string, { previous: string; at: number }>()
  for (const entry of entries) {
    const name = checkingName(entry.name)
    if (!name || !kept.has(name) || !entry.isDirectory()) continue
    const folder = path.join(store, entry.name)
    const previous = path.join(folder, 'previous')
    if ((await placeState(previous)) !== 'folder') continue
    const at = (await lstat(folder)).mtimeMs
    if (at > (newest.get(name)?.at ?? -1)) newest.set(name, { previous, at })
  }
  for (const [name, { previous }] of newest) {
    const target = path.join(store, name)
    if ((await placeState(target)) !== 'empty') continue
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
