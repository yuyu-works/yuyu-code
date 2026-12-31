import { cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { PetLetter } from '@renderer/features/session/letter/pet-letter'
import { createPet } from '@renderer/features/session/pet/actor'
import { createFigure, usePetMotion } from '@renderer/features/session/pet/figure'
import { petPlace } from '@renderer/features/session/pet/place'
import { setWindowBlurred } from '@renderer/lib/page-visibility'
import { useLetterStore } from '@renderer/stores/letter'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})

afterEach(() => {
  cleanup()
  setWindowBlurred(false)
  useLetterStore.setState({ byHost: {} })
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
