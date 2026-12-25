import type { BuildRecord } from './release-files.mjs'
import type { Outside } from './release.mjs'

export const RUN: string
export function throwawayKeys(): {
  pem: string
  nodePem: string
  marketKey: string
  keys: Record<'release' | 'sources' | 'harnesses', { current: string; next: string }>
}
export function makeBlockMap(installer: string): Promise<unknown>
export function makeBuild(
  folder: string,
  build: { version: string; commit: string },
): Promise<{ parts: string; record: BuildRecord }>
export function makeStandIns(run: {
  commit: string
  version: string
  zips: Record<string, string>
}): {
  state: {
    run: Record<string, unknown>
    compare: string
    tags: { ref: string; object: { sha: string } }[]
    assets: Record<number, { name: string }[]>
    releases: {
      id: number
      tag_name: string
      draft?: boolean
      prerelease?: boolean
      latest?: boolean
    }[]
  }
  outside: Outside
}
