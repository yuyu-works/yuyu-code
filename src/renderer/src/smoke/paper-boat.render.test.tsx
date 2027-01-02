import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Pet } from '@shared/settings'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { PetLetter } from '@renderer/features/session/letter/pet-letter'
import { useErrand } from '@renderer/features/session/letter/use-letter'
import { createPet } from '@renderer/features/session/pet/actor'
import { createFigure, usePetMotion } from '@renderer/features/session/pet/figure'
import { NewSessionPet } from '@renderer/features/session/pet/new-session-pet'
import { petPlace } from '@renderer/features/session/pet/place'
import { useSkipped } from '@renderer/features/session/pet/skipped'
import { setWindowBlurred } from '@renderer/lib/page-visibility'
import { closedLetter, openLetter, useLetterStore } from '@renderer/stores/letter'
import { useSettingsStore } from '@renderer/stores/settings'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})

const defaultSettingsUpdate = useSettingsStore.getState().update

afterEach(() => {
  cleanup()
  setWindowBlurred(false)
  useLetterStore.setState({ byHost: {}, open: null, closing: false, waiting: null })
  useSettingsStore.setState({
    settings: DEFAULT_SETTINGS,
    loaded: false,
    update: defaultSettingsUpdate,
  })
  useSkipped.setState({ day: 0, turns: 0 })
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function returnAsBoat() {
  const figure = createFigure()
  const box = document.createElement('div')
  figure.on(box, 2)
  const draw = vi.fn(figure.draw)
  const actor = createPet({ ...figure, draw, gone: vi.fn() }, 'pearl')
  const view = renderHook((boat: boolean) => usePetMotion(actor, true, boat), {
    initialProps: false,
  })
  actor.leave()
  vi.advanceTimersByTime(700)
  setWindowBlurred(true)
  setWindowBlurred(false)
  actor.dress('yu')
  actor.comeBack()
  view.rerender(true)
  draw.mockClear()
  return { box, draw, unmount: view.unmount }
}

it('keeps the same boat canvas through both blinks of the departed pearl', () => {
  const { box, draw } = returnAsBoat()
  const canvas = box.querySelector('canvas')
  expect(canvas).not.toBeNull()
  for (const delay of [6050, 6300]) {
    vi.advanceTimersByTime(delay)
    expect(draw).not.toHaveBeenCalled()
    expect(box.querySelectorAll('canvas')).toHaveLength(1)
    expect(box.querySelector('canvas')).toBe(canvas)
    expect(box.hasAttribute('data-boat')).toBe(true)
    expect(box.style.backgroundImage).toBe('')
  }
})

it('cancels both clocks on unmount immediately after the boat returns', () => {
  const { unmount, draw } = returnAsBoat()
  const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame')
  unmount()
  expect(cancel).toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(13000)
  expect(draw).not.toHaveBeenCalled()
})

function withLetter() {
  const figure = createFigure()
  const box = document.createElement('div')
  const actor = createPet({ ...figure, gone: vi.fn() }, 'yu')
  const place = petPlace({
    corner: { x: 1108, y: 293 },
    width: 672,
    titleRight: 850,
    scale: 2,
    returning: false,
    boat: true,
  })!
  figure.on(box, 1, 'lantern', place.travel)
  useLetterStore.setState({
    byHost: {
      '': {
        letter: {
          id: 'letter-2026',
          status: 'available',
          amount: '1',
          currency: 'CNY',
          validHours: 1,
          endsAt: Date.now() + 3600000,
          expiresAt: null,
        },
        hidden: false,
        read: false,
        connected: false,
        credits: {},
      },
    },
  })
  const post = (aboard: boolean) => (
    <TooltipProvider>
      <PetLetter place={aboard ? place : null} aboard={aboard ? figure.post : undefined} />
    </TooltipProvider>
  )
  const view = render(post(true))
  const button = view.container.querySelector<HTMLButtonElement>('[data-letter-home]')!
  return { actor, button, place, detach: () => view.rerender(post(false)) }
}

it('releases the typed offset and tilt when the envelope loses its seat', () => {
  const { actor, button, detach } = withLetter()
  actor.setPaused(false)
  actor.typed(false)
  vi.advanceTimersByTime(500)
  expect(button.style.transform).toMatch(/translateX\(-.+rotate\(/)
  detach()
  expect(button.isConnected).toBe(true)
  expect(button.style.transform).toBe('')
  actor.setPaused(true)
})

it('hangs the lantern to the right of the resting mast and holds the letter to its left', () => {
  // Track the horizontal transform at the first ellipse of the upright boat.
  let origin = 0
  let scale = 1
  const lights: number[] = []
  const gradient = () => ({ addColorStop() {} })
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    scale(x: number) {
      scale *= x
    },
    translate(x: number) {
      origin += scale * x
    },
    ellipse(x: number) {
      lights.push(origin + scale * x)
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    stroke() {},
    fill() {},
    clearRect() {},
    fillRect() {},
    rect() {},
    clip() {},
    save() {},
    restore() {},
    rotate() {},
  } as never)
  const { button, place } = withLetter()
  expect(lights[0]).toBeGreaterThan(150 / 2)
  expect(parseFloat(button.style.left) + 15 * place.cell).toBeLessThan(place.left + 26)
})

it('caps the backing bitmap at high zoom and restores the native resolution on zoom out', () => {
  const figure = createFigure()
  const box = document.createElement('div')
  createPet({ ...figure, gone: vi.fn() }, 'yu')
  figure.on(box, 32)
  const canvas = box.querySelector('canvas')!
  expect([canvas.width, canvas.height]).toEqual([600, 368])
  figure.on(box, 2)
  expect([canvas.width, canvas.height]).toEqual([300, 184])
})

function seedLetter(hidden = true) {
  useLetterStore.setState({
    byHost: {
      '': {
        letter: {
          id: 'letter-2026',
          status: 'available',
          amount: '1',
          currency: 'CNY',
          validHours: 1,
          endsAt: Date.now() + 3600000,
          expiresAt: null,
        },
        hidden,
        read: false,
        connected: false,
        credits: {},
      },
    },
    open: null,
    closing: false,
    waiting: null,
  })
}

function mountNewSessionPet({
  pet = 'yu' as Pet,
  showPet = true,
  submitting = false,
  saveFails = false,
}: {
  pet?: Pet
  showPet?: boolean
  submitting?: boolean
  saveFails?: boolean
} = {}) {
  let rejectNext = saveFails
  useSettingsStore.setState({
    settings: {
      ...DEFAULT_SETTINGS,
      appearance: { ...DEFAULT_SETTINGS.appearance, showPet, pet },
    },
    loaded: true,
    async update(patch) {
      if (rejectNext) throw new Error('save failed')
      useSettingsStore.setState((state) => ({
        settings: {
          ...state.settings,
          appearance: { ...state.settings.appearance, ...patch.appearance },
        },
      }))
    },
  })

  // Give NewSessionPet a real composer seat with plenty of room for both boat and pixel pets.
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(672)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 1108,
    y: 293,
    left: 1108,
    top: 293,
    right: 1108,
    bottom: 293,
    width: 0,
    height: 0,
    toJSON: () => ({}),
  })
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 200,
    left: 0,
    top: 200,
    right: 850,
    bottom: 240,
    width: 850,
    height: 40,
    toJSON: () => ({}),
  })

  const page = (isSubmitting: boolean) => (
    <TooltipProvider>
      <div>
        <h1>New session</h1>
        <div>
          <NewSessionPet draft="draft-1" submitting={isSubmitting} blocked={false} />
        </div>
      </div>
    </TooltipProvider>
  )

  const view = render(page(submitting))
  return {
    view,
    setSubmitting: (next: boolean) => view.rerender(page(next)),
    setRejectNext: (fail: boolean) => {
      rejectNext = fail
    },
  }
}

it('stays hidden when a letter opens and closes while hiding is still under way', async () => {
  seedLetter(true)
  const { view } = mountNewSessionPet({ pet: 'yu', showPet: true })
  const hit = view.container.querySelector<HTMLElement>('.kettu-pet__hit')!
  expect(hit).not.toBeNull()

  // Open the context menu and click the "Hide" item (the third menuitem when a letter exists).
  fireEvent.contextMenu(hit)
  const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  expect(items.length).toBeGreaterThanOrEqual(4)
  await act(async () => {
    fireEvent.click(items[2]!)
  })

  // Still mid-departure: showPet is saved false, leaving is still true.
  expect(useSettingsStore.getState().settings.appearance.showPet).toBe(false)
  expect(view.container.querySelector('.kettu-pet')).not.toBeNull()

  act(() => {
    vi.advanceTimersByTime(300)
  })
  act(() => {
    openLetter(false, null, true)
  })
  act(() => {
    vi.advanceTimersByTime(100)
  })
  act(() => {
    closedLetter()
  })
  act(() => {
    vi.advanceTimersByTime(3000)
  })

  expect(view.container.querySelector('.kettu-pet')).toBeNull()
})

it('restores the companion after closing a letter when the saved switch was turned back on', async () => {
  seedLetter(true)
  const { view } = mountNewSessionPet({ pet: 'yu', showPet: true })
  const hit = view.container.querySelector<HTMLElement>('.kettu-pet__hit')!

  fireEvent.contextMenu(hit)
  const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  await act(async () => {
    fireEvent.click(items[2]!)
  })

  act(() => {
    vi.advanceTimersByTime(300)
  })
  act(() => {
    openLetter(false, null, true)
  })
  act(() => {
    vi.advanceTimersByTime(100)
  })
  // User undoes hiding or turns it back on in Settings while the letter is open.
  act(() => {
    useSettingsStore.setState((state) => ({
      settings: {
        ...state.settings,
        appearance: { ...state.settings.appearance, showPet: true },
      },
    }))
  })
  act(() => {
    vi.advanceTimersByTime(200)
  })
  act(() => {
    closedLetter()
  })
  act(() => {
    vi.advanceTimersByTime(3000)
  })

  const petBox = view.container.querySelector<HTMLElement>('.kettu-pet')
  expect(petBox).not.toBeNull()
  expect(petBox!.style.opacity).toBe('1')
})

it('does not call comeBack from useErrand when the saved switch is off', () => {
  seedLetter(true)
  const comeBack = vi.fn()
  const leave = vi.fn()
  const pressed = vi.fn()
  const actor = {
    dress: vi.fn(),
    swap: vi.fn(),
    leave,
    comeBack,
    typed: vi.fn(),
    sent: vi.fn(),
    notSent: vi.fn(),
    pressed,
    setStill: vi.fn(),
    setPaused: vi.fn(),
  }
  const hook = renderHook(({ shown }: { shown: boolean }) => useErrand(actor, shown), {
    initialProps: { shown: false },
  })
  act(() => {
    openLetter(false, null, true)
  })
  act(() => {
    vi.advanceTimersByTime(100)
  })
  act(() => {
    closedLetter()
  })
  expect(comeBack).not.toHaveBeenCalled()
  expect(pressed).not.toHaveBeenCalled()

  // Also when shown was true on open, then turned off before closing.
  hook.rerender({ shown: true })
  act(() => {
    openLetter(false, null, true)
  })
  act(() => {
    vi.advanceTimersByTime(500)
  })
  expect(leave).toHaveBeenCalledTimes(1)
  hook.rerender({ shown: false })
  act(() => {
    closedLetter()
  })
  expect(comeBack).not.toHaveBeenCalled()
})

