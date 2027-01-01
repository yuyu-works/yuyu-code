import { expect, it } from 'vitest'
import { knownRemoteDesktopCapabilities, parseRemoteDesktopViewerControl } from './remote-desktop'

it('validates output mute controls and rejects coerced values', () => {
  expect(knownRemoteDesktopCapabilities(['audio.mute'])).toEqual(['audio.mute'])
  for (const on of [true, false])
    expect(parseRemoteDesktopViewerControl({ type: 'audio.mute', on, extra: 1 })).toEqual({
      type: 'audio.mute',
      on,
    })
  for (const on of [null, undefined, 1, 'false', []])
    expect(parseRemoteDesktopViewerControl({ type: 'audio.mute', on })).toBeNull()
})
