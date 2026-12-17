import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { deviceId } from '../remote/device'
import { fingerprintText, keyFingerprint } from './key-fingerprint'

const key = Uint8Array.from({ length: 32 }, (_, index) => index)

describe('key fingerprint', () => {
  it('is the first 8 bytes of the SHA-256 of the key, in 4 groups of hex', async () => {
    const digest = createHash('sha256').update(key).digest('hex')
    expect(digest.startsWith('630dcd2966c43366')).toBe(true)
    expect(await keyFingerprint(key)).toBe('630d cd29 66c4 3366')
  })

  it('reads the same from the id main names the key by', async () => {
    expect(fingerprintText(await deviceId(key))).toBe(await keyFingerprint(key))
  })

  it('shows nothing for what is not an id', () => {
    for (const id of ['', '630dcd2966c43366', '630DCD2966C4336691125448BBB25B4F', 'x'.repeat(32)]) {
      expect(fingerprintText(id)).toBe('')
    }
  })
})
