// An agent's mark for the panel, each harness's read only once an account of it shows, so the page
// carries no marks it does not draw.

import { useEffect, useState } from 'react'
import { agentColorVar, agentDotGeometry } from '@shared/agent-color'
import { chosenAgentIcon, isAgentPicture } from '@shared/agent-icon'
import { harnessOf, type AgentId, type HarnessId } from '@shared/agents'
import type { AgentColor } from '@shared/settings'
import { AgentPicture, PICTURE_VIEW_BOX } from '@renderer/components/agents/agent-picture'
import type { AgentMarkModule } from '@renderer/components/agents/marks'
import { useTrayStore } from './store'

const files = import.meta.glob<AgentMarkModule>('../../components/agents/marks/*.tsx', {
  query: '?tray',
})
const loaders = new Map(
  Object.entries(files).map(([path, load]) => [/\/([^/]+)\.tsx$/.exec(path)![1]!, load]),
)
// Harnesses that share another's mark, as the window's list of marks says.
const SHARED: Partial<Record<HarnessId, string>> = { 'qoder-cn': 'qoder' }

const loaded = new Map<string, AgentMarkModule>()

/** The mark a file of `marks/` draws; null until it is read, and for no name. */
function useMark(name: string | null): AgentMarkModule | null {
  const [read, setRead] = useState<{ name: string; module: AgentMarkModule } | null>(null)
  const mark =
    name === null ? null : (loaded.get(name) ?? (read?.name === name ? read.module : null))
  useEffect(() => {
    if (mark || name === null) return
    const load = loaders.get(name)
    if (!load) return
    let current = true
    void load().then(
      (module) => {
        loaded.set(name, module)
        if (current) setRead({ name, module })
      },
      (error: unknown) => console.warn(`Could not load the mark ${name}`, error),
    )
    return () => {
      current = false
    }
  }, [name, mark])
  return mark
}

/** Corner palette dot ringed in `--tray-badge-ring`, shared by marks and quota rings. */
export function TrayDot({ dot, size }: { dot: AgentColor; size: number }) {
  const { diameter, ring } = agentDotGeometry(size)
  return (
    <span
      aria-hidden
      data-agent-dot={dot}
      className="absolute rounded-full"
      style={{
        backgroundColor: agentColorVar(dot),
        width: diameter,
        height: diameter,
        right: -ring,
        bottom: -ring,
        boxShadow: `0 0 0 ${ring}px var(--tray-badge-ring)`,
      }}
    />
  )
}

/** Quiet inline palette dot for tooltip headers that carry no icon mark. */
export function TrayColorDot({ dot, size = 6 }: { dot: AgentColor; size?: number }) {
  return (
    <span
      aria-hidden
      data-agent-dot={dot}
      className="inline-block shrink-0 rounded-full"
      style={{
        backgroundColor: agentColorVar(dot),
        width: size,
        height: size,
      }}
    />
  )
}

/**
 * The mark in its own colors, or the icon the user picked for it, an added agent's with its dot;
 * empty room until it is read.
 */
export function Mark({
  agent,
  size,
  dot,
}: {
  agent: AgentId
  size: number
  dot: AgentColor | null
}) {
  const harness = harnessOf(agent)
  const icon = useTrayStore((s) =>
    s.settings ? chosenAgentIcon(s.settings.appearance, harness) : null,
  )
  const mark = useMark(isAgentPicture(icon) ? null : (icon ?? SHARED[harness] ?? harness))
  const svg = isAgentPicture(icon) ? (
    <svg
      width={size}
      height={size}
      viewBox={PICTURE_VIEW_BOX}
      aria-hidden
      className="block shrink-0"
    >
      <AgentPicture src={icon} />
    </svg>
  ) : mark ? (
    <svg width={size} height={size} viewBox={mark.viewBox} aria-hidden className="block shrink-0">
      <mark.Body mono={false} />
    </svg>
  ) : (
    <span aria-hidden className="block shrink-0" style={{ width: size, height: size }} />
  )
  if (!dot) return svg
  return (
    <span aria-hidden data-agent-mark="" className="relative block shrink-0">
      {svg}
      <TrayDot dot={dot} size={size} />
    </span>
  )
}
