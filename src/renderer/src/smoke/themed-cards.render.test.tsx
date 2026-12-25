import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseTemplate } from '@shared/theme-components/template'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { TaskPart } from '@renderer/features/bots/bot-task-part'
import { RoutineRow } from '@renderer/features/routines/routine-row'
import { useThemeComponentsStore } from '@renderer/features/theme-components/active'
import { opensOnPress } from '@renderer/features/theme-components/opens-on-press'
import { ComponentView } from '@renderer/features/theme-components/view'
import { useRoutinesStore } from '@renderer/stores/routines'
import { useViewStore } from '@renderer/stores/view'
import { seedStores, settle } from './fixtures'

const HTML =
  '<k-part name="mark"/><h3>{title}</h3><k-part name="actions"/>' +
  '<button k-action="nothing">n</button>'

beforeEach(() => {
  seedStores()
  useThemeComponentsStore.setState({
    active: {
      'bots.task': {
        id: 'bots.task',
        by: 'demo',
        template: parseTemplate(HTML),
        images: new Map(),
        View: ComponentView,
      },
    },
  })
})

afterEach(() => {
  cleanup()
  useThemeComponentsStore.setState({ active: {} })
})

async function rows(): Promise<HTMLElement[]> {
  const { byId } = useRoutinesStore.getState()
  render(
    <TooltipProvider>
      {['r-000000000001', 'r-000000000003'].map((id, at) => (
        <RoutineRow
          key={id}
          routine={byId[id]!}
          host={null}
          tabbable={at === 0}
          onFocus={() => {}}
          onDelete={() => {}}
          onError={() => {}}
        />
      ))}
    </TooltipProvider>,
  )
  await settle()
  return [...document.querySelectorAll<HTMLElement>('[data-routine]')]
}

const stops = (node: HTMLElement) =>
  [node, ...node.querySelectorAll<HTMLElement>('*')].filter((el) => el.tabIndex >= 0).length

it('has only the active routine row and its controls in the Tab order', async () => {
  const [active, other] = await rows()
  expect(stops(active!)).toBeGreaterThan(2)
  expect(stops(other!)).toBe(0)
})

it('opens the routine when the row is pressed, not its toggle control', async () => {
  const [row] = await rows()
  const main = () => useViewStore.getState().main
  const before = main()
  fireEvent.click(row!.querySelector('[role="switch"]')!)
  await settle()
  expect(main()).toBe(before)
  fireEvent.click(row!.querySelector('[data-routine-row]')!)
  await settle()
  expect(main()).toMatchObject({ kind: 'routine', routineId: 'r-000000000001' })
})

it('opens a themed card when pressed outside its embedded part controls', async () => {
  const open = vi.fn()
  const action = vi.fn()
  const { container } = render(
    <TaskPart
      kind="handoff"
      state="running"
      title="Check build"
      mark={<span>M</span>}
      actions={
        <button type="button" onClick={action}>
          Stop
        </button>
      }
      onOpen={open}
    >
      <div>fallback</div>
    </TaskPart>,
  )
  await settle()
  const card = container.querySelector<HTMLElement>('[data-kc="bots.task"]')!
  expect(card).toBeTruthy()
  fireEvent.click(card.querySelector('[data-kc-part] button')!)
  expect(action).toHaveBeenCalledTimes(1)
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(card.querySelector('h3')!)
  expect(open).toHaveBeenCalledTimes(1)
})

it("leaves a press on any control in one of Kettu's parts to that control", () => {
  const open = vi.fn()
  const { container } = render(
    <div {...opensOnPress(open)}>
      <span data-kc-part="">
        <span tabIndex={-1}>
          <i>control</i>
        </span>
        <b>picture</b>
      </span>
      <p tabIndex={-1}>text</p>
    </div>,
  )
  act(() => container.querySelector('i')!.click())
  expect(open).not.toHaveBeenCalled()
  act(() => container.querySelector('b')!.click())
  act(() => container.querySelector('p')!.click())
  expect(open).toHaveBeenCalledTimes(2)
})
