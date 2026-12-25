import type * as UpdateSources from '../../src/main/update-sources'
import type { ReleaseChannelsPolicy } from '../../src/main/update-sources'

type Client = Pick<
  typeof UpdateSources,
  'SOURCES_URL' | 'BUILT_IN_SOURCES' | 'resolveChannelTarget' | 'verifyUpdateFile'
> & {
  parseSourceList(body: string, minSerial: number): UpdateSources.SourceListResult
}

export interface World {
  client: Client
  fetch: typeof fetch
  now: () => number
  key: string | undefined
  say: (text: string) => void
  write: (text: string) => void
}

export const EXTRA_SOURCES: readonly UpdateSources.UpdateSource[]
export function listSources(client: Client): UpdateSources.UpdateSource[]
export function change(
  rollout: ReleaseChannelsPolicy | null,
  action: string,
  value?: string,
  percent?: string,
): ReleaseChannelsPolicy | null
export function nextSerial(last: number, now: number): number
export function main(args: string[], world: World): Promise<void>
