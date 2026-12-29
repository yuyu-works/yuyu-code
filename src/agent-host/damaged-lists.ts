// File readers that keep the valid rows must account for every row they leave out.
import type { DamagedFile } from './damaged-original'
import type { JsonFile, LogFn } from './storage'

export type ListParser<T> = (
  data: Record<string, unknown>,
  damaged: (record: unknown) => void,
) => T | string | Promise<T | string>

// Direct callers such as settings validation can parse a list without reporting damage.
export type SyncParser<T> = (
  data: Record<string, unknown>,
  damaged?: (record: unknown) => void,
) => T | string

export type ReportDamage = (damage: DamagedFile) => Promise<boolean>

export type OpenList<T> = (dir: string, log: LogFn, onDamaged?: ReportDamage) => JsonFile<T>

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
