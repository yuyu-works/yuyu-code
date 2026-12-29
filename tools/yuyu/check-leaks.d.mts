export interface MobileKeys {
  swift: Set<string>
  kotlin: Set<string>
}

export interface RawNameReadsBaseline {
  files: Record<string, { reason: string; reads: Record<string, number> }>
}

export function sourceMatches(
  file: string,
  text: string,
  keys: MobileKeys,
  errors: string[],
): Record<string, number>

export function checkOwnCatalog(file: string, text: string, errors: string[]): boolean
export function checkMobileLiterals(
  file: string,
  text: string,
  keys: MobileKeys,
  errors: string[],
): void
export function isRawNameReadTarget(file: string): boolean
export function scanRawNameReads(file: string, text: string): Record<string, number>
export function rawNameHelperHint(file: string, field: string): string
export function compareRawNameReads(
  found: Record<string, Record<string, number>>,
  baseline: RawNameReadsBaseline,
): { added: string[]; gone: string[] }
export function shrinkRawNameReadsBaseline(
  found: Record<string, Record<string, number>>,
  baseline: RawNameReadsBaseline,
): RawNameReadsBaseline
