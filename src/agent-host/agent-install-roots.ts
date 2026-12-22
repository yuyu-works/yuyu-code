import { lstat, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { HostSettings } from '@shared/settings'

export const INSTALL_FOLDER = 'yuyu-harnesses'
export const ROOT_MARKER = '.yuyu-managed'

export function installRoots(fallback: string, config: HostSettings['agentInstall']): string[] {
  if (!config) return [fallback]
  return [...new Set([config.location ?? fallback, ...config.previous, fallback])]
}

export async function readableRoots(
  roots: string[],
  fallback: string,
  id: string,
): Promise<string[]> {
  const owned = await Promise.all(
    roots.map((root) => root === fallback || ownsInstallRoot(root, id)),
  )
  return roots.filter((_, i) => owned[i])
}

/** A removable drive can return under the same name with unrelated files. */
export async function ownsInstallRoot(root: string, id?: string): Promise<boolean> {
  try {
    if (path.relative(root, await realpath(root)) !== '') return false
    if ((await readFile(path.join(root, ROOT_MARKER), 'utf8')) !== INSTALL_FOLDER) return false
    if (!id) return true
    const info = await lstat(path.join(root, id)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    return !info || info.isDirectory()
  } catch {
    return false
  }
}
