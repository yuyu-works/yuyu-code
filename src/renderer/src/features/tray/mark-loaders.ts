// Keep the list of all mark chunks out of the tray until it needs to draw an account.
import type { AgentMarkModule } from '@renderer/components/agents/marks'

const files = import.meta.glob<AgentMarkModule>('../../components/agents/marks/*.tsx', {
  query: '?tray',
})

export function loadMark(name: string): Promise<AgentMarkModule> | undefined {
  return files[`../../components/agents/marks/${name}.tsx`]?.()
}
