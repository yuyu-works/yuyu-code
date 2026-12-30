import { describe, expect, it } from 'vitest'
import type { ConfigOption } from '@shared/thread'
import { FULL_ACCESS_ASK_MODE_ID, FULL_ACCESS_MODE_ID } from '../codex/config'
import { withStartMode } from './shown-options'

function modeOption(choices?: ConfigOption['choices'], value = 'workspace-write'): ConfigOption {
  return {
    id: 'mode',
    name: 'Permission mode',
    category: 'mode',
    type: 'select',
    value,
    ...(choices === undefined ? {} : { choices }),
  }
}

describe('withStartMode', () => {
  it('inserts danger-full-access-ask before agent-full-access without mutating input', () => {
    const choices = Object.freeze([
      Object.freeze({ value: 'read-only', name: 'Read-only' }),
      Object.freeze({ value: 'workspace-write', name: 'Workspace' }),
      Object.freeze({ value: 'agent', name: 'Agent' }),
      Object.freeze({ value: FULL_ACCESS_MODE_ID, name: 'Full access' }),
    ])
    const mode = Object.freeze(modeOption([...choices]))
    const model: ConfigOption = Object.freeze({
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      value: 'gpt-5',
      choices: [{ value: 'gpt-5', name: 'GPT-5' }],
    })
    const input = Object.freeze([mode, model])

    const result = withStartMode('codex', input, FULL_ACCESS_ASK_MODE_ID)

    expect(result).not.toBe(input)
    expect(result[0]).not.toBe(mode)
    expect(result[0]?.value).toBe('workspace-write')
    expect(result[0]?.choices?.map((c) => c.value)).toEqual([
      'read-only',
      'workspace-write',
      'agent',
      FULL_ACCESS_ASK_MODE_ID,
      FULL_ACCESS_MODE_ID,
    ])
    expect(result[1]).toBe(model)
    expect(mode.choices?.map((c) => c.value)).toEqual([
      'read-only',
      'workspace-write',
      'agent',
      FULL_ACCESS_MODE_ID,
    ])
  })

  it('appends danger-full-access-ask at the end when agent-full-access is absent', () => {
    const input = [
      modeOption([
        { value: 'read-only', name: 'Read-only' },
        { value: 'workspace-write', name: 'Workspace' },
      ]),
    ]

    const result = withStartMode('codex', input, FULL_ACCESS_ASK_MODE_ID)

    expect(result[0]?.choices?.map((c) => c.value)).toEqual([
      'read-only',
      'workspace-write',
      FULL_ACCESS_ASK_MODE_ID,
    ])
    expect(result[0]?.value).toBe('workspace-write')
  })

  it('leaves config untouched when already listed, missing choices, or non-matching', () => {
    const already = [
      modeOption([
        { value: 'read-only', name: 'Read-only' },
        { value: FULL_ACCESS_ASK_MODE_ID, name: 'Full access (on request)' },
        { value: FULL_ACCESS_MODE_ID, name: 'Full access' },
      ]),
    ]
    expect(withStartMode('codex', already, FULL_ACCESS_ASK_MODE_ID)).toBe(already)

    const noMode: ConfigOption[] = [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        value: 'gpt-5',
        choices: [],
      },
    ]
    expect(withStartMode('codex', noMode, FULL_ACCESS_ASK_MODE_ID)).toBe(noMode)

    const noChoices = [modeOption(undefined)]
    expect(withStartMode('codex', noChoices, FULL_ACCESS_ASK_MODE_ID)).toBe(noChoices)

    const ordinary = [
      modeOption([
        { value: 'read-only', name: 'Read-only' },
        { value: FULL_ACCESS_MODE_ID, name: 'Full access' },
      ]),
    ]
    expect(withStartMode('codex', ordinary, 'read-only')).toBe(ordinary)
    expect(withStartMode('codex', ordinary, undefined)).toBe(ordinary)
    expect(withStartMode('claude-code', ordinary, FULL_ACCESS_ASK_MODE_ID)).toBe(ordinary)
    expect(withStartMode('omp', ordinary, FULL_ACCESS_ASK_MODE_ID)).toBe(ordinary)
  })
})
