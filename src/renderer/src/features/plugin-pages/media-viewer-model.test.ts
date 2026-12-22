import { describe, expect, it } from 'vitest'
import {
  centeredScroll,
  crossedDragThreshold,
  fitMediaSize,
  minimapBoxSize,
  minimapViewport,
  VIEWER_ZOOM_SCALE,
  zoomedMediaSize,
} from './media-viewer-model'

describe('media viewer zoom layout math', () => {
  it('fits portrait, square and landscape images within the stage while preserving ratio', () => {
    expect(fitMediaSize(900, 576, 800, 1200)).toEqual({ width: 384, height: 576 })
    expect(fitMediaSize(900, 576, 1024, 1024)).toEqual({ width: 576, height: 576 })
    expect(fitMediaSize(900, 576, 1600, 900)).toEqual({ width: 900, height: 506 })
    expect(fitMediaSize(0, 576, 800, 1200)).toEqual({ width: 0, height: 0 })
    expect(fitMediaSize(900, 576, 0, 1200)).toEqual({ width: 0, height: 0 })
  })

  it('computes real layout pixels at zoom scale so top and bottom edges scroll cleanly', () => {
    const portrait = zoomedMediaSize(900, 576, 800, 1200)
    expect(portrait).toEqual({
      width: Math.round(384 * VIEWER_ZOOM_SCALE),
      height: Math.round(576 * VIEWER_ZOOM_SCALE),
    })
    expect(portrait.height).toBeGreaterThan(576)

    const square = zoomedMediaSize(900, 576, 1024, 1024)
    expect(square).toEqual({ width: 1008, height: 1008 })
  })

  it('centers initial scroll on overflowing axes and starts at zero on non-overflowing axes', () => {
    expect(centeredScroll(672, 1008, 900, 576)).toEqual({ left: 0, top: 216 })
    expect(centeredScroll(1008, 1008, 900, 576)).toEqual({ left: 54, top: 216 })
    expect(centeredScroll(400, 300, 900, 576)).toEqual({ left: 0, top: 0 })
  })

  it('sizes the minimap container to match the image aspect ratio', () => {
    expect(minimapBoxSize(800, 1200)).toEqual({ width: 56, height: 84 })
    expect(minimapBoxSize(1024, 1024)).toEqual({ width: 84, height: 84 })
    expect(minimapBoxSize(1600, 900)).toEqual({ width: 84, height: 47 })
    expect(minimapBoxSize(4000, 400)).toEqual({ width: 84, height: 32 })
  })

  it('tracks the visible viewport slice from top (0%) through center to bottom (100%)', () => {
    const atTop = minimapViewport({
      scrollLeft: 0,
      scrollTop: 0,
      clientWidth: 900,
      clientHeight: 576,
      mediaWidth: 672,
      mediaHeight: 1008,
    })
    expect(atTop.left).toBe(0)
    expect(atTop.width).toBe(100)
    expect(atTop.top).toBe(0)
    expect(atTop.height).toBeCloseTo((576 / 1008) * 100, 4)

    const atCenter = minimapViewport({
      scrollLeft: 0,
      scrollTop: 216,
      clientWidth: 900,
      clientHeight: 576,
      mediaWidth: 672,
      mediaHeight: 1008,
    })
    expect(atCenter.top).toBeCloseTo((216 / 1008) * 100, 4)

    const atBottom = minimapViewport({
      scrollLeft: 0,
      scrollTop: 432,
      clientWidth: 900,
      clientHeight: 576,
      mediaWidth: 672,
      mediaHeight: 1008,
    })
    expect(atBottom.top + atBottom.height).toBeCloseTo(100, 4)

    const twoAxis = minimapViewport({
      scrollLeft: 108,
      scrollTop: 432,
      clientWidth: 900,
      clientHeight: 576,
      mediaWidth: 1008,
      mediaHeight: 1008,
    })
    expect(twoAxis.left + twoAxis.width).toBeCloseTo(100, 4)
    expect(twoAxis.top + twoAxis.height).toBeCloseTo(100, 4)
  })

  it('distinguishes stationary clicks from drag pans', () => {
    expect(crossedDragThreshold(0, 0)).toBe(false)
    expect(crossedDragThreshold(2, 2)).toBe(false)
    expect(crossedDragThreshold(4, 0)).toBe(true)
    expect(crossedDragThreshold(3, 3)).toBe(true)
  })
})
