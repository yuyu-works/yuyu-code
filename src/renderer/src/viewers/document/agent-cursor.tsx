import { createRoot } from 'react-dom/client'
import { isAgentPicture, type ChosenAgentIcon } from '@shared/agent-icon'
import { harnessOf, type AgentId } from '@shared/agents'
import { AgentPicture, PICTURE_VIEW_BOX } from '@renderer/components/agents/agent-picture'
import { AGENT_MARKS } from '@renderer/components/agents/marks'
import { PRESET_MARKS } from '@renderer/components/agents/marks/presets'

/**
 * The words of a Markdown passage as the document shows them, one per line with text: its block
 * markers, emphasis, code ticks and link targets left out.
 */
export function plainLines(markdown: string): string[] {
  return markdown
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/(\*\*|__|~~|`)/g, '')
        .replace(/(^|[^\w*])[*_]([^*_]+)[*_](?=[^\w*]|$)/g, '$1$2'),
    )
    .filter((line) => line.trim() !== '' && !/^\s*\|?[\s:|-]+\|?\s*$/.test(line))
}

/**
 * Draws an agent's mark, in one color, or the icon the user picked for it into `into`; returns what
 * removes it.
 */
export function drawMark(
  agent: string,
  icon: ChosenAgentIcon | null,
  into: HTMLElement,
): () => void {
  const key = typeof agent === 'string' && agent.length > 0 ? harnessOf(agent as AgentId) : null
  const own = key && Object.hasOwn(AGENT_MARKS, key) ? AGENT_MARKS[key] : null
  const mark = icon === null || isAgentPicture(icon) ? own : PRESET_MARKS[icon]
  if (!mark) return () => {}
  const root = createRoot(into)
  root.render(
    isAgentPicture(icon) ? (
      <svg width={12} height={12} viewBox={PICTURE_VIEW_BOX} aria-hidden>
        <AgentPicture src={icon} />
      </svg>
    ) : (
      <svg width={12} height={12} viewBox={mark.viewBox} aria-hidden>
        <mark.Body mono />
      </svg>
    ),
  )
  return () => queueMicrotask(() => root.unmount())
}
