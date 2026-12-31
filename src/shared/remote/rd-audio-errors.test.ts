import { it, expect } from 'vitest'
import { decodeErrorPayload, encodeErrorPayload } from '../plugin-stream-bus'
import { AUDIO_ERRORS } from '../remote-desktop-audio'
import { parseDataLaneMessage } from './data-lane'

it.each(AUDIO_ERRORS)('preserves %s through the local bus, rejection and cancellation', (code) => {
  const error = { code, message: code }
  expect(decodeErrorPayload(encodeErrorPayload(error))).toEqual(error)
  for (const msg of [{ type: 'lane.ack', ok: false }, { type: 'stream.cancel' }]) {
    const wire = { ...msg, stream: 5, error }
    expect(parseDataLaneMessage(wire)).toEqual(wire)
  }
})
