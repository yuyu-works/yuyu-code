// What a plugin lets agents do without asking, and the servers elsewhere it brings, as digests that
// travel with a synced plugin. Another computer installs the version it finds then, so without them
// it could not tell that this version does more than the user agreed to.

import { createHash } from 'node:crypto'
import { allowanceKey } from '@shared/plugin-allowances'
import type { PluginContents } from '@shared/plugins'
import type { PluginAccessDigests } from './store'

function digest(...parts: (string | null)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/** One digest for each of both, in a fixed order. A server without a digest of its own fits none. */
export function agreedAccessOf(
  { allows = [], servers }: Pick<PluginContents, 'allows' | 'servers'>,
  digests: Pick<PluginAccessDigests, 'servers'> | null,
): string[] {
  const remote = servers.filter(({ type }) => type !== 'stdio')
  return [
    ...allows.map((allowance) => digest('allows', allowanceKey(allowance))),
    ...remote.map(({ name }) => digest('server', name, digests?.servers[name] ?? null)),
  ].sort()
}
