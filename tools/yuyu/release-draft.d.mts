import type { Outside } from './release.mjs'

type GitHub = Pick<Outside, 'api' | 'send' | 'upload'>

export function checkRelease(folder: string, version: string): Promise<string[]>
export function findRelease(
  version: string,
  api: GitHub['api'],
): Promise<{
  id: number
  draft: boolean
  prerelease: boolean
  target_commitish: string
} | null>
export function checkAssets(id: number, files: string[], api: GitHub['api']): Promise<void>
export function draftRelease(
  source: { version: string; commit: string },
  files: string[],
  notes: string,
  outside: GitHub,
): Promise<void>
