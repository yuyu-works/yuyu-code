import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from './settings'
import { CATALOG } from './settings-catalog'

describe('advanced.proxy', () => {
  const proxy = CATALOG['advanced.proxy']

  it.each([
    ['off', 'off'],
    ['environment', ''],
  ] as const)('round-trips %s without selecting another mode', (mode, value) => {
    const file = { ...DEFAULT_SETTINGS, proxy: { mode } }
    expect(proxy.get?.(file, null)).toBe(value)
    expect(proxy.check?.(value)).toBe(true)
    expect(proxy.patch?.(value, file, null)).toEqual({ proxy: { mode } })
  })

  it('still validates and normalizes addresses and masks stored credentials', () => {
    const url = 'http://proxy.example:8080'
    expect(proxy.check?.(url)).toBe(true)
    expect(proxy.patch?.(url + '/', DEFAULT_SETTINGS, null)).toEqual({
      proxy: { mode: 'custom', url, noProxy: '' },
    })
    expect(proxy.check?.('invalid')).toBe(false)
    const privateUrl = 'http://user:pass@proxy.example:8080'
    expect(proxy.check?.(privateUrl)).toBe(false)
    const file = {
      ...DEFAULT_SETTINGS,
      proxy: { mode: 'custom' as const, url: privateUrl, noProxy: '' },
    }
    expect(proxy.get?.(file, null)).toBe('http://•••@proxy.example:8080')
  })
})
