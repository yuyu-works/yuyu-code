import { describe, expect, it } from 'vitest'
import { compareNativePluginVersions } from './native-plugins'

describe('compareNativePluginVersions', () => {
  it('orders releases, prereleases and build numbers by number', () => {
    const versions = [
      '1.1.2-rc.2',
      '1.1.2-rc.10',
      '1.1.2',
      '1.1.2+2',
      '1.1.2+10',
      '1.1.3-rc.1',
      '1.1.3',
      '1.1.10',
      '1.2.0',
      '2.0.0',
    ]
    for (const [i, a] of versions.entries()) {
      for (const [j, b] of versions.entries()) {
        expect(compareNativePluginVersions(a, b), `${a} against ${b}`).toBe(Math.sign(i - j))
      }
    }
  })

  it('compares anything else as text', () => {
    expect(compareNativePluginVersions('nightly', 'nightly')).toBe(0)
    expect(compareNativePluginVersions('1.1.2+b', '1.1.2+a')).toBe(1)
    expect(compareNativePluginVersions('1.1', '1.1.2')).toBe(-1)
  })
})
