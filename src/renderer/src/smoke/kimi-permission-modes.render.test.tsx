<<<<<<< a075ed530afa2a4213ce859d675a6923926c7117
// Regression tests for #13529: Kimi Code permission mode classification, alert styling, and
// Shift+Tab cycling must treat Kimi `auto` (Never Ask) as Full access and `yolo` (Ask When Needed)
// as routine auto, without changing non-Kimi harnesses.
=======
// Kimi's native auto and yolo both require the Full access guard.
>>>>>>> b98a7933df42890048bf7c7c3d98d91f8bb67884

import { act, cleanup, render } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentId } from '@shared/agents'
import type { SelectOption } from '@renderer/features/session/composer/levels'
import {
  useModeControl,
  type ModeControlProps,
} from '@renderer/features/session/composer/mode-control'
import { modeLook, nextMode } from '@renderer/features/session/composer/modes'

afterEach(() => {
  cleanup()
})

const KIMI_OPTION: SelectOption = {
  id: 'mode',
  name: 'Mode',
  category: 'mode',
  type: 'select',
  value: 'default',
  choices: [
    { value: 'default', name: 'Default' },
    { value: 'plan', name: 'Plan' },
<<<<<<< a075ed530afa2a4213ce859d675a6923926c7117
    { value: 'yolo', name: 'YOLO' },
    { value: 'auto', name: 'Auto' },
=======
    { value: 'yolo', name: 'YOLO (host)' },
    { value: 'auto', name: 'Auto (host)' },
>>>>>>> b98a7933df42890048bf7c7c3d98d91f8bb67884
  ],
}

const ZCODE_OPTION: SelectOption = {
  id: 'mode',
  name: 'Mode',
  category: 'mode',
  type: 'select',
  value: 'default',
  choices: [
    { value: 'default', name: 'Default' },
    { value: 'auto', name: 'Auto' },
    { value: 'yolo', name: 'YOLO' },
  ],
}

function captureModeControl(
  option: SelectOption,
  agentId: AgentId,
): {
  current: () => ModeControlProps
  picked: string[]
} {
  let latest: ModeControlProps | null = null
  const picked: string[] = []

  function Probe() {
    const [value, setValue] = useState(String(option.value))
    const onSelect = vi.fn(async (_id: string, next: string | boolean) => {
      if (typeof next === 'string') {
        picked.push(next)
        setValue(next)
      }
      return true
    })
    latest = useModeControl({ ...option, value }, onSelect, { agentId })
    return null
  }

  render(<Probe />)
  return { current: () => latest!, picked }
}

<<<<<<< a075ed530afa2a4213ce859d675a6923926c7117
describe('Kimi Code permission mode look and Shift+Tab cycling (#13529)', () => {
  it('classifies Kimi auto as full and Kimi yolo as auto without inverting other harnesses', () => {
    expect(modeLook('default', 'kimi')).toBe('asks')
    expect(modeLook('plan', 'kimi')).toBe('plan')
    expect(modeLook('yolo', 'kimi')).toBe('auto')
    expect(modeLook('auto', 'kimi')).toBe('full')
=======
describe('Kimi Code permission mode look and Shift+Tab cycling', () => {
  it('classifies both native Kimi modes as full without changing other harnesses', () => {
    expect(modeLook('default', 'kimi')).toBe('asks')
    expect(modeLook('plan', 'kimi')).toBe('plan')
    expect(modeLook('yolo', 'kimi')).toBe('full')
    expect(modeLook('auto', 'kimi')).toBe('full')
    expect(modeLook('auto')).toBe('auto')
>>>>>>> b98a7933df42890048bf7c7c3d98d91f8bb67884

    expect(modeLook('yolo', 'zcode')).toBe('full')
    expect(modeLook('auto', 'zcode')).toBe('auto')
    expect(modeLook('auto', 'claude-code')).toBe('auto')
    expect(modeLook('bypassPermissions', 'claude-code')).toBe('full')
  })

<<<<<<< a075ed530afa2a4213ce859d675a6923926c7117
  it('skips Kimi auto during Shift+Tab cycling while cycling through Kimi yolo', () => {
    const kimiChoices = KIMI_OPTION.choices
    expect(nextMode(kimiChoices, 'default', 'kimi')).toBe('plan')
    expect(nextMode(kimiChoices, 'plan', 'kimi')).toBe('yolo')
=======
  it.each(['auto', 'yolo'])(
    'keeps a saved Kimi %s selection without sending a mode change',
    (value) => {
      const kimi = captureModeControl({ ...KIMI_OPTION, value }, 'kimi~work')
      expect(kimi.current().approval).toBe(value)
      expect(kimi.picked).toEqual([])
    },
  )

  it('skips both Full access modes during Shift+Tab cycling', () => {
    const kimiChoices = KIMI_OPTION.choices
    expect(nextMode(kimiChoices, 'default', 'kimi')).toBe('plan')
    expect(nextMode(kimiChoices, 'plan', 'kimi')).toBe('default')
>>>>>>> b98a7933df42890048bf7c7c3d98d91f8bb67884
    expect(nextMode(kimiChoices, 'yolo', 'kimi')).toBe('default')
    // Leaving Full access (`auto`) still cycles out cleanly to the next non-full mode.
    expect(nextMode(kimiChoices, 'auto', 'kimi')).toBe('default')

    // Non-Kimi harnesses continue skipping `yolo` and cycling through `auto`.
    const zcodeChoices = ZCODE_OPTION.choices
    expect(nextMode(zcodeChoices, 'default', 'zcode')).toBe('auto')
    expect(nextMode(zcodeChoices, 'auto', 'zcode')).toBe('default')
  })

<<<<<<< a075ed530afa2a4213ce859d675a6923926c7117
  it('marks Kimi auto with alert tone and excludes it from useModeControl Shift+Tab', async () => {
    const kimi = captureModeControl(KIMI_OPTION, 'kimi')
    const byId = new Map(kimi.current().approvalModes?.map((m) => [m.id, m]))
    expect(byId.get('auto')?.tone).toBe('alert')
    expect(byId.get('yolo')?.tone).toBeUndefined()
    expect(byId.get('default')?.tone).toBeUndefined()

    // Pressing Shift+Tab three times cycles default -> plan -> yolo -> default, never entering auto.
=======
  it('keeps native labels and applies the alert tone to both modes', async () => {
    const kimi = captureModeControl(KIMI_OPTION, 'kimi')
    const byId = new Map(kimi.current().approvalModes?.map((m) => [m.id, m]))
    expect(byId.get('auto')?.tone).toBe('alert')
    expect(byId.get('yolo')?.tone).toBe('alert')
    expect(byId.get('auto')?.label).toBe('Auto (host)')
    expect(byId.get('yolo')?.label).toBe('YOLO (host)')
    expect(byId.get('default')?.tone).toBeUndefined()

>>>>>>> b98a7933df42890048bf7c7c3d98d91f8bb67884
    await act(async () => {
      kimi.current().onApprovalCycle?.()
    })
    await act(async () => {
      kimi.current().onApprovalCycle?.()
    })
    await act(async () => {
      kimi.current().onApprovalCycle?.()
    })
<<<<<<< a075ed530afa2a4213ce859d675a6923926c7117
    expect(kimi.picked).toEqual(['plan', 'yolo', 'default'])
=======
    expect(kimi.picked).toEqual(['plan', 'default', 'plan'])
>>>>>>> b98a7933df42890048bf7c7c3d98d91f8bb67884

    // ZCode keeps alert tone on `yolo` and normal tone on `auto`.
    const zcode = captureModeControl(ZCODE_OPTION, 'zcode')
    const zcodeById = new Map(zcode.current().approvalModes?.map((m) => [m.id, m]))
    expect(zcodeById.get('yolo')?.tone).toBe('alert')
    expect(zcodeById.get('auto')?.tone).toBeUndefined()
  })
})
