// File readers that keep the valid rows must account for every row they leave out.
import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { DamagedFile } from './damaged-original'

export type ListParser<T> = (
  data: Record<string, unknown>,
  damaged: (record: unknown) => void,
) => T | string | Promise<T | string>

export type ReportDamage = (damage: DamagedFile) => Promise<boolean>

export function readable<T>(
  list: unknown[],
  valid: (item: unknown) => item is T,
  damaged?: (item: unknown) => void,
): T[] {
  return list.filter((item): item is T => {
    if (valid(item)) return true
    damaged?.(item)
    return false
  })
}

/** The first rewrite reads cleanly on the next start. Only the copy still tells of the loss. */
export async function hasDamagedCopy(file: string): Promise<boolean> {
  const prefix = path.basename(file) + '.corrupt-'
  try {
    return (await readdir(path.dirname(file))).some((name) => name.startsWith(prefix))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}
