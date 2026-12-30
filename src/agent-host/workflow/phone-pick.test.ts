import { describe, expect, it } from 'vitest'
import type { StepPick } from '@shared/workflow'
import samples from '@shared/yuyu/step-pick-samples.json'
import { phoneStepPick } from './phone-pick'

const whole: StepPick = {
  agentId: 'claude-code',
  model: 'opus',
  effort: 'high',
  fast: true,
  serviceTier: 'ultrafast',
  host: 'studio',
  project: '/srv/api',
  permissionMode: 'ask',
}
const sonnet: StepPick = { agentId: 'claude-code', model: 'sonnet', effort: null }
const codex: StepPick = { agentId: 'codex', model: 'gpt', effort: null }

describe('phoneStepPick', () => {
  // The phones run the same cases.
  it.each(samples.cases)('$name', ({ pick, own, workflow, sent }) => {
    const step = (value: unknown): StepPick | null => value as StepPick | null
    expect(phoneStepPick(step(pick), step(own), step(workflow))).toEqual(sent)
  })

  it('keeps everything the phone left out for the same agent', () => {
    expect(phoneStepPick(sonnet, whole)).toEqual({ ...whole, ...sonnet })
  })

  it('drops only the speed for another agent', () => {
    expect(phoneStepPick(codex, whole)).toEqual({
      ...codex,
      host: 'studio',
      project: '/srv/api',
      permissionMode: 'ask',
    })
  })

  it('takes what the phone did send, also when it clears it', () => {
    const sent: StepPick = {
      ...sonnet,
      fast: false,
      host: null,
      project: null,
      permissionMode: null,
    }
    expect(phoneStepPick(sent, whole)).toEqual(sent)
  })

  it('goes back to Auto, and leaves a step without a pick alone', () => {
    expect(phoneStepPick(null, whole)).toBeNull()
    expect(phoneStepPick(sonnet, undefined)).toEqual(sonnet)
  })

  it('takes only the speed from the pick of the workflow, which the task reads the rest from', () => {
    expect(phoneStepPick(sonnet, undefined, whole)).toEqual({
      ...sonnet,
      fast: true,
      serviceTier: 'ultrafast',
    })
    expect(phoneStepPick(codex, undefined, whole)).toEqual(codex)
    expect(phoneStepPick(sonnet, { ...sonnet, model: 'opus' }, whole)).toEqual(sonnet)
  })
})
