import { useEffectEvent, useLayoutEffect, useSyncExternalStore } from 'react'
import type { Pet } from '@shared/settings'
import { quietPage } from '@renderer/features/bots/yuyu/seen'
import { useDark } from '@renderer/hooks/use-dark'
import {
  isWindowUnfocused,
  subscribePageVisibility,
  subscribeWindowBlurred,
} from '@renderer/lib/page-visibility'
import { framePosition, type PetAct } from './acts'
import type { PetActor } from './actor'
import type { BoatFrame } from './boat'
import { boatPainter } from './boat-paint'
import type { PetWear } from './days'
import { watchScale } from './place'
import { petSheet } from './sheets'

export function usePetMotion(
  actor: Pick<PetActor, 'setPaused'>,
  visible: boolean,
  boat: boolean,
  onReturn?: () => void,
) {
  const resume = useEffectEvent(() => onReturn?.())
  useLayoutEffect(() => {
    if (!visible) {
      actor.setPaused(true)
      return
    }
    const follow = () => {
      const quiet = quietPage() || (boat && isWindowUnfocused())
      if (!quiet) resume()
      actor.setPaused(quiet)
    }
    follow()
    const stopFocus = subscribeWindowBlurred(follow)
    const stopPage = subscribePageVisibility(follow)
    return () => {
      stopFocus()
      stopPage()
    }
  }, [actor, visible, boat])
  useLayoutEffect(() => () => actor.setPaused(true), [actor])
}

export function useFigure(
  figure: ReturnType<typeof createFigure>,
  box: React.RefObject<HTMLElement | null>,
  shown: boolean,
  wear?: PetWear,
  travel?: number,
) {
  const dark = useDark()
  const scale = useSyncExternalStore(watchScale, () => window.devicePixelRatio)
  useLayoutEffect(() => {
    figure.on(shown ? box.current : null, scale, wear, travel)
  }, [box, figure, shown, scale, dark, wear, travel])
  return scale
}

/** Remember the pose even while the box is unmounted. Only the active figure owns a canvas. */
export function createFigure() {
  let element: HTMLElement | null = null
  let letter: HTMLElement | null = null
  let outfit: PetWear | undefined
  let scale = 1
  let room = Infinity
  let pixel: { pet: Exclude<Pet, 'yu'>; act: PetAct; frame: number } | null = null
  let boat: BoatFrame | null = null
  let canvas: HTMLCanvasElement | null = null
  let paint: ReturnType<typeof boatPainter> | undefined

  function moveLetter() {
    if (!letter) return
    if (!boat || boat.departing || boat.x > 5 || boat.opacity === 0) {
      letter.style.transform = ''
      return
    }
    const x = Math.max(boat.x, -Math.max(0, room - 30))
    letter.style.transform = `translateX(${x}px) rotate(${boat.roll * 0.3}rad)`
  }

  function show() {
    if (!element) return
    if (pixel) {
      if (canvas) {
        canvas.remove()
        canvas = null
        paint = undefined
        delete element.dataset.boat
        element.style.transform = element.style.opacity = ''
      }
      element.style.backgroundImage = `url("${petSheet(pixel.pet, outfit)}")`
      element.style.backgroundPosition = framePosition(pixel.act, pixel.frame)
    } else if (boat) {
      if (!canvas) {
        element.style.backgroundImage = ''
        element.dataset.boat = ''
        canvas = document.createElement('canvas')
        element.prepend(canvas)
      }
      paint ??= boatPainter(canvas, scale, outfit)
      // Limit typing to the available room. A departing boat fades before the heading.
      const travel = boat.departing ? room : Math.max(0, room - (letter ? 30 : 0))
      const x = boat.departing ? boat.x : Math.max(-travel, boat.x)
      const fade = boat.departing ? Math.min(1, Math.max(0, (room + x) / 40)) : 1
      element.style.transform = `translateX(${x}px)`
      element.style.opacity = String(boat.opacity * fade)
      paint(boat)
    }
    moveLetter()
  }

  return {
    draw(pet: Pet, act: PetAct, frame: number) {
      if (pet === 'yu') return
      pixel = { pet, act, frame }
      boat = null
      show()
    },
    sail(frame: BoatFrame) {
      pixel = null
      boat = frame
      show()
    },
    post(next: HTMLElement | null) {
      if (letter && letter !== next) letter.style.transform = ''
      letter = next
      moveLetter()
    },
    on(next: HTMLElement | null, ratio: number, wear?: PetWear, travel = Infinity) {
      if (element !== next) {
        canvas?.remove()
        canvas = null
      }
      element = next
      outfit = wear
      scale = ratio
      room = travel
      paint = undefined
      show()
    },
  }
}
