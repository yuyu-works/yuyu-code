import { describe, expect, it } from 'vitest'
import { MEDIA_LIMITS, processedImage } from '@shared/plugin-media'
import { processImage, staticImage } from './plugin-image'

function bytes(encoded: string) {
  return new Uint8Array(Buffer.from(encoded, 'base64'))
}

const png = bytes(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
)
const webp = bytes('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA')
const jpeg = Uint8Array.of(255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 217)

describe('plugin image preflight', () => {
  it('reads static dimensions from the stream instead of a supplied filename or MIME', () => {
    expect(staticImage(png)).toEqual({ mime: 'image/png', width: 1, height: 1 })
    expect(staticImage(webp)).toEqual({ mime: 'image/webp', width: 1, height: 1 })
    expect(staticImage(jpeg)).toEqual({ mime: 'image/jpeg', width: 1, height: 1 })
  })

  it('refuses oversized, truncated and animated images before decoding', async () => {
    for (const [width, height] of [
      [8193, 1],
      [8000, 4001],
      [0, 1],
    ]) {
      const bad = png.slice()
      const view = new DataView(bad.buffer)
      view.setUint32(16, width!)
      view.setUint32(20, height!)
      await expect(processImage(bad)).resolves.toBeNull()
    }
    const apng = png.slice()
    apng.set(Buffer.from('acTL'), 37)
    const animated = webp.slice()
    animated.set(Buffer.from('VP8X'), 12)
    animated[20] = 2
    for (const bad of [
      png.slice(0, -1),
      jpeg.slice(0, -1),
      webp.slice(0, -1),
      apng,
      animated,
      new TextEncoder().encode('<svg/>'),
      new Uint8Array(MEDIA_LIMITS.fileBytes + 1),
    ]) {
      await expect(processImage(bad)).resolves.toBeNull()
    }
  })

  it('limits decoder output and strips unexpected reply fields', () => {
    const image = { mime: 'image/png', width: 1, height: 1, data: png, thumbnail: webp }
    expect(processedImage({ ...image, path: '/private' })).toEqual(image)
    for (const change of [
      { mime: 'image/svg+xml' },
      { width: NaN },
      { height: 8193 },
      { data: png.subarray(0, 1) },
      { data: new Uint8Array() },
      { thumbnail: new Uint8Array(MEDIA_LIMITS.thumbnailBytes + 1) },
    ]) {
      expect(processedImage({ ...image, ...change })).toBeNull()
    }
  })
})
