/** A string catalog, as far as the check for keys with one symbol reads it. */
export interface StringTable {
  strings: Record<string, { extractionState?: string }>
}

export const IOS: string
export const CATALOGS: string[]
export function brand(text: string, chinese?: boolean): string
export function brandCatalogs(options?: { check?: boolean }): number
export function sameSymbolKeys(catalog: StringTable): string[][]
