import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Pet } from '@shared/settings'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { PetLetter } from '@renderer/features/session/letter/pet-letter'
import { useErrand } from '@renderer/features/session/letter/use-letter'
import * as petActs from '@renderer/features/session/pet/acts'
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

it('keeps a companion swapped from NewSessionPet away while submitting until the send fails', async () => {
  const frameSpy = vi.spyOn(petActs, 'framePosition')
  seedLetter(true)
  const { view, setSubmitting } = mountNewSessionPet({ pet: 'yu', showPet: true })
  const hit = view.container.querySelector<HTMLElement>('.kettu-pet__hit')!

  // Trigger swap via context menu ("Next companion" is items[1], switching yu -> axo).
  fireEvent.contextMenu(hit)
  const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  await act(async () => {
    fireEvent.click(items[1]!)
  })

  // Start submitting immediately before the outgoing boat finishes leaving.
  act(() => {
    vi.advanceTimersByTime(100)
  })
  act(() => {
    setSubmitting(true)
  })
  act(() => {
    vi.advanceTimersByTime(3000)
  })

  const boxWhileSending = view.container.querySelector<HTMLElement>('.kettu-pet')!
  expect(boxWhileSending).not.toBeNull()
  expect(boxWhileSending.querySelector('canvas')).toBeNull()
  expect(boxWhileSending.style.backgroundImage).toContain('axo')
  expect(frameSpy.mock.calls.at(-1)).toEqual(['send', petActs.ACTS.send.frames - 1])

  // Send fails: the new companion climbs back out (back -> sit, without hopping).
  frameSpy.mockClear()
  act(() => {
    setSubmitting(false)
  })
  act(() => {
    vi.advanceTimersByTime(1500)
  })
  const acts = frameSpy.mock.calls
    .map(([actName]) => actName)
    .filter((name, i, all) => i === 0 || name !== all[i - 1])
  expect(acts).toEqual(['back', 'sit'])

  // Reverse direction: pixel (pearl) -> paper boat (yu), submit immediately, then fail.
  view.unmount()
  const second = mountNewSessionPet({ pet: 'pearl', showPet: true })
  const secondHit = second.view.container.querySelector<HTMLElement>('.kettu-pet__hit')!
  fireEvent.contextMenu(secondHit)
  const secondItems = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  await act(async () => {
    fireEvent.click(secondItems[1]!)
  })
  act(() => {
    vi.advanceTimersByTime(100)
  })
  act(() => {
    second.setSubmitting(true)
  })
  act(() => {
    vi.advanceTimersByTime(3000)
  })
  const boatWhileSending = second.view.container.querySelector<HTMLElement>('.kettu-pet')!
  expect(boatWhileSending.hasAttribute('data-boat')).toBe(true)
  expect(boatWhileSending.style.opacity).toBe('0')

  act(() => {
    second.setSubmitting(false)
  })
  act(() => {
    vi.advanceTimersByTime(3000)
  })
  expect(boatWhileSending.style.opacity).toBe('1')
})

it('ends on the saved companion with no leaked clocks across 200 random NewSessionPet runs', async () => {
  const frameSpy = vi.spyOn(petActs, 'framePosition')
  const pets: readonly Pet[] = ['yu', 'axo', 'seal', 'bird', 'duck', 'jelly', 'horse', 'pearl']
  const activeRafs = new Set<number>()
  const realRaf = globalThis.requestAnimationFrame.bind(globalThis)
  const realCancel = globalThis.cancelAnimationFrame.bind(globalThis)
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
    const id = realRaf((t) => {
      activeRafs.delete(id)
      cb(t)
    })
    activeRafs.add(id)
    return id
  })
  vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id) => {
    activeRafs.delete(id)
    realCancel(id)
  })

  let seed = 0x51a70222
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!

  for (let run = 0; run < 200; run += 1) {
    activeRafs.clear()
    frameSpy.mockClear()
    seedLetter(true)
    let savedPet: Pet = pick(pets)
    let savedShow = true
    let submitting = false
    let letterOpen = false
    const { view, setSubmitting } = mountNewSessionPet({
      pet: savedPet,
      showPet: savedShow,
      submitting,
    })

    const ops = ['swap', 'hide', 'undo', 'send', 'sendFail', 'openLetter', 'closeLetter'] as const

    for (let step = 0; step < 12; step += 1) {
      const op = pick(ops)
      if (op === 'hide' && savedShow && !submitting && !letterOpen && rand() < 0.5) {
        const hit = view.container.querySelector<HTMLElement>('.kettu-pet__hit')
        if (hit) {
          savedShow = false
          fireEvent.contextMenu(hit)
          const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
          if (items[2]) {
            await act(async () => {
              fireEvent.click(items[2]!)
            })
          }
        }
      } else {
        act(() => {
          if (op === 'swap') {
            savedPet = pick(pets)
            useSettingsStore.setState((state) => ({
              settings: {
                ...state.settings,
                appearance: { ...state.settings.appearance, pet: savedPet },
              },
            }))
          } else if (op === 'hide') {
            if (savedShow) {
              savedShow = false
              useSettingsStore.setState((state) => ({
                settings: {
                  ...state.settings,
                  appearance: { ...state.settings.appearance, showPet: false },
                },
              }))
            }
          } else if (op === 'undo') {
            if (!savedShow) {
              savedShow = true
              useSettingsStore.setState((state) => ({
                settings: {
                  ...state.settings,
                  appearance: { ...state.settings.appearance, showPet: true },
                },
              }))
            }
          } else if (op === 'send') {
            if (!submitting) {
              submitting = true
              setSubmitting(true)
            }
          } else if (op === 'sendFail') {
            if (submitting) {
              submitting = false
              setSubmitting(false)
            }
          } else if (op === 'openLetter') {
            if (!letterOpen) {
              letterOpen = true
              openLetter(false, null, savedPet === 'yu')
            }
          } else if (op === 'closeLetter') {
            if (letterOpen) {
              letterOpen = false
              closedLetter()
            }
          }
        })
      }
      act(() => {
        vi.advanceTimersByTime(Math.floor(rand() * 1400))
      })
    }

    act(() => {
      if (letterOpen) {
        letterOpen = false
        closedLetter()
      }
      if (submitting) {
        submitting = false
        setSubmitting(false)
      }
    })
    act(() => {
      vi.advanceTimersByTime(3500)
    })

    if (savedShow) {
      const box = view.container.querySelector<HTMLElement>('.kettu-pet')
      expect(box, `run ${run} visible box`).not.toBeNull()
      if (savedPet === 'yu') {
        expect(box!.hasAttribute('data-boat'), `run ${run} boat attr`).toBe(true)
        expect(box!.querySelector('canvas'), `run ${run} boat canvas`).not.toBeNull()
        expect(box!.style.opacity, `run ${run} boat opacity`).toBe('1')
      } else {
        expect(box!.hasAttribute('data-boat'), `run ${run} pixel attr`).toBe(false)
        expect(box!.querySelector('canvas'), `run ${run} pixel canvas`).toBeNull()
        expect(box!.style.backgroundImage, `run ${run} pixel image`).toContain(savedPet)
        expect(frameSpy.mock.calls.at(-1)?.[0], `run ${run} pixel active`).not.toBe('send')
      }
      // Once idle, animation frames stop too.
      act(() => {
        vi.advanceTimersByTime(petActs.NAP_MS + 10_000)
      })
      expect(activeRafs.size, `run ${run} idle rafs`).toBe(0)
    } else {
      expect(view.container.querySelector('.kettu-pet'), `run ${run} hidden box`).toBeNull()
      expect(activeRafs.size, `run ${run} hidden rafs`).toBe(0)
    }

    view.unmount()
    expect(vi.getTimerCount(), `run ${run} timers after unmount`).toBe(0)
    expect(activeRafs.size, `run ${run} rafs after unmount`).toBe(0)
  }
})
