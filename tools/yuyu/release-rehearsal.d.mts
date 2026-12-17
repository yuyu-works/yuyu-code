import type { BuildRecord } from './release-files.mjs'

export const RUN: string
export function throwawayKeys(): {
  pem: string
  nodePem: string
  keys: Record<'release' | 'sources' | 'harnesses', { current: string; next: string }>
}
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
  }
  outside: { api: (route: string, file?: string) => Promise<unknown> }
}
