import type { SessionOptions } from '../connection'
import { versionAtLeast } from '../versions'
import type { FlagSettings, QueryOptions } from './sdk'

// PreCompact reads stdout. Keep this literal free of shell syntax and user data.
const COMMAND =
  'echo Begin the summary with five short sections in order. Goals. Progress. Decisions with exact user quotes. Relevant files and links. Next steps. Then continue the usual summary.'

export function compactHooks(
  flags: FlagSettings,
  version: string | null,
  sessionId: string,
  save: SessionOptions['onCompactSummary'],
): QueryOptions['hooks'] {
  if (!save || flags.disableAllHooks || !versionAtLeast(version, '2.1.76')) return {}
  const existing = flags.hooks
  flags.hooks = {
    ...existing,
    PreCompact: [
      ...(existing?.PreCompact ?? []),
      { hooks: [{ type: 'command', command: COMMAND, timeout: 3 }] },
    ],
  }
  return {
    PostCompact: [
      {
        timeout: 3,
        hooks: [
          async (input) => {
            if (
              input?.hook_event_name === 'PostCompact' &&
              input.session_id === sessionId &&
              !input.agent_id &&
              typeof input.compact_summary === 'string' &&
              input.compact_summary.trim()
            ) {
              // Neither storage latency nor an error (which could contain a summary) reaches Claude.
              void Promise.resolve()
                .then(() => save(input.compact_summary))
                .catch(() => {})
            }
            return {}
          },
        ],
      },
    ],
  }
}
