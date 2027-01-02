import { harnessOf, type AgentId } from '@shared/agents'
import type { ConfigOption } from '@shared/config-option'
import { template } from '@shared/message-templates'

const builtIns = {
  deveco: ['build', 'goal', 'plan', 'ask'],
  kilo: ['code', 'plan', 'ask', 'debug', 'orchestrator', 'architect', 'build'],
  opencode: ['build', 'plan'],
} as const

/** Keep the original name for older clients and never replace a custom label. */
export function nameOpenCodeModes(options: ConfigOption[], agentId?: AgentId): ConfigOption[] {
  const harness = agentId && harnessOf(agentId)
  if (harness !== 'deveco' && harness !== 'kilo' && harness !== 'opencode') return options
  for (const option of options) {
    if (option.category !== 'mode') continue
    for (const choice of option.choices ?? []) {
      if (choice.name !== choice.value) continue
      const id = builtIns[harness].find((mode) => mode === choice.value)
      if (id) choice.nameTemplate = template(`yuyuMode.${id}`)
    }
  }
  return options
}
