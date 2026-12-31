// A pull publishes the local source digest with the incoming files in one folder swap.
// Keep it beside the skill so it is never part of the skill's files or the next upload.

import { lstat, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { MarketSkill } from '@shared/marketplace'
import { t } from '../i18n'
import { writeFileAtomic } from '../storage'
import { SKILL_FILE } from './skill-catalog'

const SOURCE_DIGEST = '.local-source'

/** An archive, or a folder inside one, that a skill was added from. */
const ARCHIVE_ORIGIN = /\.zip(?:[\\/]|$)/i

/** A missing path with a .zip component could be an offline folder or an unpacked archive. */
export async function sourceState(
  store: string,
  skill: MarketSkill,
): Promise<'none' | 'there' | 'missing' | 'unknown'> {
  if (skill.source !== 'local') return 'none'
  const inStore = path.relative(store, path.resolve(skill.origin))
  if (!inStore.startsWith('..') && !path.isAbsolute(inStore)) return 'none'
  try {
    if ((await stat(skill.origin)).isDirectory()) return 'there'
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'ENOENT') return ARCHIVE_ORIGIN.test(skill.origin) ? 'unknown' : 'missing'
    if (code !== 'ENOTDIR') throw error
  }
  return ARCHIVE_ORIGIN.test(skill.origin) ? 'none' : 'missing'
}

export async function hasSourceDigest(folder: string): Promise<boolean> {
  return (await lstat(path.join(path.dirname(folder), SOURCE_DIGEST)).catch(missing)) !== null
}

export function saveSourceDigest(root: string, digest: string): Promise<void> {
  return writeFileAtomic(path.join(root, SOURCE_DIGEST), digest, 0o600)
}

function missing(error: NodeJS.ErrnoException): null {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
  throw error
}

/** Only a missing record calls for the original comparison with the installed files or copy. */
export async function matchesSyncedSource(
  folder: string,
  digest: string,
  locked: boolean,
): Promise<boolean | 'pending' | null> {
  const root = path.dirname(folder)
  const file = path.join(root, SOURCE_DIGEST)
  const info = await lstat(file).catch(missing)
  if (!info) return null
  const saved = info.isFile() && info.size <= 64 ? await readFile(file, 'utf8') : ''
  if (saved !== 'pending' && !/^[0-9a-f]{64}$/.test(saved)) {
    throw new Error(t('artifacts.officeUnreadable', { path: SOURCE_DIGEST }))
  }
  if (saved === 'pending' && !locked) return 'pending'

  // Only a wholly removed folder can be rebuilt. A damaged copy can still hold newer files.
  const main = await lstat(path.join(folder, SKILL_FILE)).catch(missing)
  if (!main?.isFile()) {
    if (!main && !(await lstat(folder).catch(missing))) return false
    throw new Error(t('artifacts.officeUnreadable', { path: SKILL_FILE }))
  }
  if (saved !== 'pending') return saved === digest
  // Record the first successful read after an offline pull inside the folder change queue.
  await saveSourceDigest(root, digest)
  return true
}
