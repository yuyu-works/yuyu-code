import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

/** Pi's changelog, in the package the program belongs to; null when it is not found there. */
export async function readChangelog(cli: string): Promise<string | null> {
  let dir = path.dirname(await realpath(cli).catch(() => cli))
  for (let up = 0; up < 5; up++) {
    try {
      const manifest = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as {
        name?: unknown
      }
      if (typeof manifest.name === 'string' && manifest.name.endsWith('pi-coding-agent')) {
        return await readFile(path.join(dir, 'CHANGELOG.md'), 'utf8')
      }
    } catch {
      // Not the package's folder.
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}
