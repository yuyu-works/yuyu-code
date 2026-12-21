import { expect, it } from 'vitest'
import { imageOf } from './window'

it('validates JPEG dimensions and size without reflecting private helper errors', () => {
  const bytes = Buffer.from('ffd8ffe000040102ffc0000b0801e0028001011100ffd9', 'hex')
  const result = { width: 640, height: 480, scale: 2, jpeg: bytes.toString('base64') }
  expect(imageOf(result)).toEqual({ ...result, jpeg: bytes })
  expect(imageOf({ ...result, width: 641 })).toBe('capture_failed')
  expect(imageOf({ ...result, jpeg: 'a'.repeat(262145) })).toBe('frame_too_large')
  expect(imageOf({ ...result, jpeg: 'abc' })).toBe('capture_failed')
  expect(imageOf({ reason: 'private' })).toBe('capture_failed')
  expect(imageOf({ reason: 'minimized' })).toBe('minimized')
})
