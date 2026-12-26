// Restore the user's terminal settings only where the last edit is still in place.

import type { ConfigTakeover } from '../config-backup'
import { isObject } from '../settings-file'

const GROUPS = [
  [
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_CUSTOM_HEADERS',
    'apiKeyHelper',
  ],
  ['ANTHROPIC_MODEL'],
  ['ANTHROPIC_SMALL_FAST_MODEL'],
  ['CLAUDE_CODE_SUBAGENT_MODEL'],
  ['CLAUDE_CODE_MAX_CONTEXT_TOKENS'],
  ['CLAUDE_CODE_AUTO_COMPACT_WINDOW'],
] as const

type Field = (typeof GROUPS)[number][number]
type Settings = Record<string, unknown>
type Change = { path: string[]; value: unknown }

/** An absent key in either snapshot means the field was absent, distinct from null and ''. */
export function claudeTerminalEdit(
  settings: Settings,
  previous: ConfigTakeover | null | undefined,
  wrote?: Record<Field, unknown>,
  terminalEnabled = false,
): { changes: Change[]; takeover: ConfigTakeover | null } {
  const env = isObject(settings.env) ? settings.env : {}
  const current = (key: Field) => (key === 'apiKeyHelper' ? settings[key] : env[key])
  const legacy = previous === undefined && (!wrote || terminalEnabled)
  const sameAddress = previous?.own.ANTHROPIC_BASE_URL === previous?.wrote.ANTHROPIC_BASE_URL
  const own: Settings = {}
  const changes: Change[] = []
  const remaining = new Set(Object.keys(env))
  for (const group of GROUPS) {
    const intact = previous && group.every((key) => current(key) === previous.wrote[key])
    for (const key of group) {
      const value = current(key)
      if (legacy) {
        // Earlier versions managed only the environment variables.
        if (key === 'apiKeyHelper') own[key] = value
      } else if (intact) {
        own[key] = previous.own[key]
      } else if (
        !previous ||
        value !== previous.wrote[key] ||
        (sameAddress && value === previous.own[key])
      ) {
        // Keep user edits and matching original values at the same address.
        own[key] = value
      }
      const next = (wrote ?? own)[key]
      if (next === value) continue
      if (key === 'apiKeyHelper') {
        changes.push({ path: [key], value: next })
      } else {
        if (next === undefined) remaining.delete(key)
        else remaining.add(key)
        changes.push({ path: ['env', key], value: next })
      }
    }
  }
  if (!wrote && remaining.size === 0 && changes.some(({ path }) => path[0] === 'env')) {
    return {
      changes: [
        ...changes.filter(({ path }) => path[0] !== 'env'),
        { path: ['env'], value: undefined },
      ],
      takeover: null,
    }
  }
  return { changes, takeover: wrote ? { own, wrote } : null }
}
