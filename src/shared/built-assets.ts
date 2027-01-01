import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

/** Desktop archive index targets must stay relative POSIX paths inside the three asset roots. */
export function isBuiltAssetPath(file: unknown): file is string {
  return (
    typeof file === 'string' &&
    /^(renderer|web|viewers)\//.test(file) &&
    !/[\\:]/.test(file) &&
    !file.includes('\0') &&
    !file.split('/').some((part) => !part || part === '.' || part === '..')
  )
}

/** Parse and validate one `desktop-assets.json` index with the same rules used at runtime. */
export function parseBuiltAssetIndex(text: string): Map<string, string> {
  const raw: unknown = JSON.parse(text)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid desktop asset index')
  }
  const files = new Map<string, string>()
  for (const [name, file] of Object.entries(raw)) {
    if (!isBuiltAssetPath(file)) {
      throw new Error(`Invalid desktop asset: ${name}`)
    }
    files.set(name, file)
  }
  return files
}

/** Only the desktop archive shares bytes across builds. Never resolve a request as a path. */
export async function builtAssets(root: string): Promise<Map<string, string>> {
  const out = path.dirname(root)
  const files = new Map<string, string>()
  if (path.basename(path.dirname(out)) === 'app.asar') {
    const text = await readFile(path.join(root, 'desktop-assets.json'), 'utf8')
    for (const [name, file] of parseBuiltAssetIndex(text)) {
      files.set(name, path.join(out, file))
    }
    return files
  }
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    files.set(path.relative(root, file).split(path.sep).join('/'), file)
  }
  return files
}
