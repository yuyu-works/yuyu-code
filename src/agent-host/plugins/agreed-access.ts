// What a plugin lets agents do without asking, the servers it brings, which are elsewhere or run
// here by a command, and its native code, as digests that travel with a synced plugin. Another
// computer installs the version it finds then, so without them it could not tell that this version
// does more than the user agreed to.

import { createHash } from 'node:crypto'
import { allowanceKey } from '@shared/plugin-allowances'
import type { PluginContents } from '@shared/plugins'
import { allowsServerCheck } from './allowances'
import type { PluginAccessDigests } from './store'

function digest(...parts: (string | null)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

/**
 * One digest for each of them, in a fixed order. Without `digests`, as of a package that could not
 * be read, its servers fit none and native code is left out, so the other computer agrees to
 * neither.
 */
export function agreedAccessOf(
  { allows = [], servers }: Pick<PluginContents, 'allows' | 'servers'>,
  digests: PluginAccessDigests | null,
): string[] {
  return [
    ...allows.map((allowance) => digest('allows', allowanceKey(allowance))),
    ...allows.filter(allowsServerCheck).map((item) => digest('check', allowanceKey(item))),
    ...servers.map(({ name }) => digest('server', name, digests?.servers[name] ?? null)),
    ...(digests?.native ? [digest('native', digests.native)] : []),
  ].sort()
}
