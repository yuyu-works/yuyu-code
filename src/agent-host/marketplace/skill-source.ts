// A pull publishes the local source digest with the incoming files in one folder swap.
// Keep it beside the skill so it is never part of the skill's files or the next upload.

import { lstat, open, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { MarketSkill } from '@shared/marketplace'
import { t } from '../i18n'
import { writeFileAtomic } from '../storage'
import { SKILL_FILE, SKILL_MD_BYTES } from './skill-catalog'

const SOURCE_DIGEST = '.local-source'

/** An archive, or a folder inside one, that a skill was added from. */
const ARCHIVE_ORIGIN = /\.zip(?:[\\/]|$)/i

// A pull needs a baseline for any external path. The UI still skips unavailable archives.
export async function sourceState(
  store: string,
  skill: MarketSkill,
  pulling = false,
): Promise<'none' | 'there' | 'missing'> {
  if (skill.source !== 'local') return 'none'
  const inStore = path.relative(store, path.resolve(skill.origin))
  if (!inStore.startsWith('..') && !path.isAbsolute(inStore)) return 'none'
  try {
    if ((await stat(skill.origin)).isDirectory()) return 'there'
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
  }
  return !pulling && ARCHIVE_ORIGIN.test(skill.origin) ? 'none' : 'missing'
}

export function saveDigest(root: string, digest: string): Promise<void> {
  return writeFileAtomic(path.join(root, SOURCE_DIGEST), digest, 0o600)
}

function missing(error: NodeJS.ErrnoException): null {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
  throw error
}

/** The start of a file, which holds a SKILL.md's frontmatter; null when it is no file. */
export async function readText(file: string): Promise<string | null> {
  let handle
  try {
    handle = await open(file, 'r')
    if (!(await handle.stat()).isFile()) return null
    const buffer = Buffer.alloc(SKILL_MD_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, SKILL_MD_BYTES, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } catch {
    return null
  } finally {
    await handle?.close()
  }
}

export async function readDigest(folder: string): Promise<string | null> {
  const root = path.dirname(folder)
  const file = path.join(root, SOURCE_DIGEST)
  const info = await lstat(file).catch(missing)
  if (!info) return null
  const saved = info.isFile() && info.size <= 64 ? await readFile(file, 'utf8') : ''
  if (saved !== 'pending' && !/^[0-9a-f]{64}$/.test(saved)) {
    throw new Error(t('artifacts.officeUnreadable', { path: SOURCE_DIGEST }))
  }
  return saved
}

/** Only a missing record calls for the original comparison with the installed files or copy. */
export async function matchesSyncedSource(
  folder: string,
  digest: string,
  locked: boolean,
): Promise<boolean | 'pending' | null> {
  const root = path.dirname(folder)
  const saved = await readDigest(folder)
  if (!saved) return null
  if (saved === 'pending' && !locked) return 'pending'

  // Only a wholly removed folder can be rebuilt. A damaged copy can still hold newer files.
  const filePath = path.join(folder, SKILL_FILE)
  const main = await lstat(filePath).catch(missing)
  if (!main?.isFile() || !(await readText(filePath))) {
    if (!main && !(await lstat(folder).catch(missing))) return false
    throw new Error(t('artifacts.officeUnreadable', { path: SKILL_FILE }))
  }
  if (saved !== 'pending') return saved === digest
  // Record the first successful read after an offline pull inside the folder change queue.
  await saveDigest(root, digest)
  return true
}
