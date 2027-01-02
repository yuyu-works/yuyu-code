import { describe, expect, it } from 'vitest'
import { cellSize, petPlace } from './place'

const place = (over: Partial<Parameters<typeof petPlace>[0]> = {}) =>
  petPlace({
    corner: { x: 1108, y: 293 },
    width: 672,
    titleRight: 850,
    scale: 2,
    returning: false,
    ...over,
  })

describe('Where the pet sits', () => {
  it('sits 24 px from the corner with its 22nd row on the edge', () => {
    // The body, 3 cells from the left and 7 from the top of the picture, is at (1036, 251).
    expect(place()).toEqual({ cell: 2, left: 1030 - 1108, top: 237 - 293 })
  })

  it('needs a composer of 480 px, and 16 more to come back', () => {
    const wide = (width: number, returning = false) => place({ width, returning, titleRight: 0 })
    expect(wide(480)).not.toBeNull()
    expect(wide(479)).toBeNull()
    expect(wide(495, true)).toBeNull()
    expect(wide(496, true)).not.toBeNull()
  })

  it('keeps 12 px from the heading, and 16 more to come back', () => {
    const beside = (titleRight: number, returning = false) => place({ titleRight, returning })
    expect(beside(1036 - 12)).not.toBeNull()
    expect(beside(1036 - 11)).toBeNull()
    expect(beside(1036 - 27, true)).toBeNull()
    expect(beside(1036 - 28, true)).not.toBeNull()
  })

  it('puts every cell on whole pixels of the screen', () => {
    const whole = (at: number) => Math.abs(at - Math.round(at)) < 1e-6
    for (const scale of [1, 1.1, 1.25, 1.5, 1.75, 2, 2.2, 2.5, 3]) {
      for (const x of [1108, 1108.5, 1108.27]) {
        const at = place({ scale, corner: { x, y: 293.4 } })!
        expect(whole(at.cell * scale), `${scale}`).toBe(true)
        expect(at.cell).toBeLessThanOrEqual(2 + 1e-6)
        expect(whole((x + at.left) * scale), `${scale}`).toBe(true)
        expect(whole((293.4 + at.top) * scale), `${scale}`).toBe(true)
      }
    }
  })

  it('does not lose a pixel to a scale that falls a hair short', () => {
    expect(cellSize(1.25 * 1.2)).toBeCloseTo(2, 6)
    expect(cellSize(1.4999999)).toBeCloseTo(2, 5)
    expect(cellSize(0.5)).toBe(2)
  })
})

describe('The paper boat on the waterline', () => {
  it('keeps its 52 px hull 54 px from the corner at every scale', () => {
    for (const scale of [1, 1.25, 1.5, 2]) {
      const at = place({ boat: true, scale })!
      expect(at.left + 26).toBe(-54)
      expect(at.top + 52).toBe(0)
    }
  })
  it('reserves 12 px before the heading and 16 more when reappearing', () => {
    const beside = (gap: number, returning = false) =>
      place({ boat: true, titleRight: 1108 - 80 - gap, returning })
    expect(beside(11)).toBeNull()
    expect(beside(12)?.travel).toBe(0)
    expect(beside(27, true)).toBeNull()
    expect(beside(28, true)?.travel).toBe(16)
    expect(place({ boat: true, width: 479 })).toBeNull()
  })
})
