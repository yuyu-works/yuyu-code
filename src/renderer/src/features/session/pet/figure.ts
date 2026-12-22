import type { Pet } from '@shared/settings'
import { framePosition, type PetAct } from './acts'
import type { PetWear } from './days'
import { petSheet } from './sheets'

/** The pet's picture on the page. It keeps the frame it is on for an element that comes up later. */
export interface PetFigure {
  draw(pet: Pet, act: PetAct, frame: number): void
  /** Draws on `element` from now on, or nowhere. */
  on(element: HTMLElement | null): void
  /** Dresses it up for a holiday. */
  wear(wear: PetWear | undefined): void
}

export function createFigure(): PetFigure {
  let element: HTMLElement | null = null
  let outfit: PetWear | undefined
  let at: { pet: Pet; act: PetAct; frame: number } | null = null
  const paint = () => {
    if (!element || !at) return
    element.style.backgroundImage = `url("${petSheet(at.pet, outfit)}")`
    element.style.backgroundPosition = framePosition(at.act, at.frame)
  }
  return {
    draw(pet, act, frame) {
      at = { pet, act, frame }
      paint()
    },
    on(next) {
      element = next
      paint()
    },
    wear(next) {
      outfit = next
      paint()
    },
  }
}
