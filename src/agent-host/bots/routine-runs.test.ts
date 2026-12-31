import { describe, expect, it } from 'vitest'
import type { AgentOptions } from '@shared/agent-host'
import type { Bot } from '@shared/bots'
import type { Routine } from '@shared/routines'
import samples from '@shared/yuyu/routine-agent-samples.json'
import { BotRoutineRuns, type BotRoutineRunsHost } from './routine-runs'

type Sample = (typeof samples.cases)[number]

function runOf({ routine, ...sample }: Sample, bot: Sample['bot']) {
  const known = (sample.agentOptions ?? samples.agentOptions) as unknown as AgentOptions[]
  const runs = new BotRoutineRuns({
    deps: { agentOptions: (id: string) => known.find((entry) => entry.agentId === id) ?? null },
  } as unknown as BotRoutineRunsHost)
  return runs['resolveRoutineExecution'](bot as Bot, routine as Routine)
}

describe('the agent, model and effort of a Bot’s routine', () => {
  // The phones say the same of the same cases.
  it.each(samples.cases)('$name', (sample) => {
    const { bot, run } = sample
    const { agentId, options } = runOf(sample, bot)
    expect({ agentId, options }).toEqual({ agentId: run.agentId, options: run.options })
    const next = runOf(sample, { ...bot, model: 'next-model', effort: 'medium' })
    expect(next.model === 'next-model' && next.effort === 'medium').toBe(run.followsBot)
  })
})
