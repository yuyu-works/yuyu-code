import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlanItem } from '@shared/thread'
import { PlanPopoverBody, PlanRing } from '@renderer/features/session/plan-chip'
import { applyLanguage } from '@renderer/lib/i18n'
import planStyles from '@renderer/styles/plan-steps.css?raw'

// happy-dom rejects an animation's promise when Motion cancels it.
MotionGlobalConfig.skipAnimations = true

const items: PlanItem[] = [
  { content: 'Read the code', priority: 'medium', status: 'in_progress' },
  { content: 'Write the test', priority: 'medium', status: 'pending' },
]

const rowOf = (step: string) => screen.getByTitle(step).closest('.ui-atrc__row')!
const highlighted = () =>
  [...document.querySelectorAll('[data-highlighted]')].map(
    (row) => row.querySelector('.ui-atrc__title')?.textContent,
  )

beforeEach(() => {
  applyLanguage('en')
  render(
    <PlanPopoverBody
      items={items}
      stepTimes={[{}, {}]}
      stepSessions={[[], []]}
      parentAgentId={null}
      tone="running"
      waitingText=""
      open
      onOpenSubagent={vi.fn()}
    />,
  )
})

afterEach(cleanup)

describe('The plan steps', () => {
  it('highlight the plain step under the pointer, and no step once it leaves', () => {
    expect(highlighted()).toEqual([])
    fireEvent.pointerOver(screen.getByTitle('Write the test'))
    expect(highlighted()).toEqual(['Write the test'])
    fireEvent.pointerOver(rowOf('Read the code'))
    expect(highlighted()).toEqual(['Read the code'])

    // The title row is no step.
    fireEvent.pointerOver(screen.getByTitle('Plan'))
    expect(highlighted()).toEqual([])

    fireEvent.pointerOver(rowOf('Read the code'))
    // A pointer that leaves tells every element it leaves, and the event does not bubble.
    for (let el: Element | null = rowOf('Read the code'); el; el = el.parentElement)
      fireEvent(el, new PointerEvent('pointerleave'))
    expect(highlighted()).toEqual([])
  })
})

it('draws the pending, finished and current arcs of the plan ring', () => {
  const steps: PlanItem[] = [
    { content: 'Start', priority: 'medium', status: 'completed' },
    ...items,
  ]
  const { container } = render(
    <div>
      <style>{`:root { --shell-line-strong: gray; --thread-fox: orange; --thread-done: green; } ${planStyles}`}</style>
      <PlanRing items={steps} tone="running" />
    </div>,
  )
  const arc = (status: PlanItem['status']) =>
    getComputedStyle(container.querySelector(`path[data-status="${status}"]`)!)
  const pending = arc('pending')
  expect(pending.getPropertyValue('fill')).toBe('none')
  expect(pending.getPropertyValue('stroke-linecap')).toBe('round')
  expect(pending.getPropertyValue('stroke-width')).toBe('1.8')
  expect(pending.getPropertyValue('stroke')).toBe('gray')
  expect(arc('completed').getPropertyValue('stroke')).toBe('green')
  expect(arc('in_progress').getPropertyValue('stroke')).toBe('orange')
})
