// A pull publishes the local source digest with the incoming files in one folder swap.
// Keep it beside the skill so it is never part of the skill's files or the next upload.

import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { t } from '../i18n'
import { writeFileAtomic } from '../storage'
import { SKILL_FILE } from './skill-catalog'

const SOURCE_DIGEST = '.local-source'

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
  if (saved === 'pending') {
    // The source was offline during the pull. Take the first successful read as the baseline,
    // rechecking the record in the folder change queue before writing it.
    if (!locked) return 'pending'
    await saveSourceDigest(root, digest)
  } else {
    if (!/^[0-9a-f]{64}$/.test(saved)) {
      throw new Error(t('artifacts.officeUnreadable', { path: SOURCE_DIGEST }))
    }
    if (saved !== digest) return false
  }
  return (await lstat(path.join(folder, SKILL_FILE)).catch(missing))?.isFile() === true
}
