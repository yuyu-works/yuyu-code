// Per-agent quota-exhaustion rule, as the settings catalog lists its choice.

import { resolveAtLimitRule, type AtLimitMode } from './at-limit'
import type { CatalogContext, CatalogEntry } from './settings-catalog'
import type { SettingsPatch } from './settings'
import type { AgentId } from './thread'

const isAgent = (ctx: CatalogContext, item: string | null) =>
  item !== null && ctx.agents.some((agent) => agent.id === item)

export const atLimitEntries = {
  'agents.at-limit': {
    section: 'agents',
    row: 'at-limit',
    group: 'agents.usage',
    name: 'agents.atLimit.name',
    description: 'agents.atLimit.catalogDescription',
    keywords: 'agents.atLimit.keywords',
    part: 'host',
    access: 'change',
    item: 'agent',
    on: isAgent,
    kind: 'choice',
    options: [
      { value: 'wait', label: { key: 'agents.atLimit.modes.wait.label' } },
      { value: 'stop', label: { key: 'agents.atLimit.modes.stop.label' } },
    ],
    get: (file, item) =>
      resolveAtLimitRule({
        agentId: item as AgentId,
        atLimit: file.atLimit,
        continueAfterLimit: file.general.continueAfterLimit,
      }).mode,
    patch: (value, _, item): SettingsPatch => ({
      atLimit: { [item as AgentId]: { mode: value as AtLimitMode } },
    }),
  },
} satisfies Record<string, CatalogEntry>
