import { expect, it } from 'vitest'
import {
  encodeRemoteDesktopVideoFrame,
  RemoteDesktopVideoStreamDecoder,
  type RemoteDesktopVideoPacket,
} from '@shared/remote-desktop'
import { loadMediaPeers } from '../peers'
import { MediaHost } from './host'
import { MediaViewer } from './viewer'
import { signals } from './testing'

it('switches to a local native media track, delivers pictures and shuts down', async () => {
  const peers = await loadMediaPeers(() => {})
  if (!peers) throw new Error('node-datachannel failed to load')
  const stream = signals()
  const shown: number[] = []
  const expected: number[] = []
  const fallback: string[] = []
  const viewer = new MediaViewer({
    show(p) {
      if (p.kind !== 'config') shown.push(p.seq)
    },
    back(reason) {
      fallback.push(reason)
    },
  })
  const decoder = new RemoteDesktopVideoStreamDecoder()
  let seq = 0
  let reliable = 0
  let key = true
  let switched = false
  let paused = false
  const host = new MediaHost({
    writeVideo(bytes) {
      const result = decoder.push(bytes)
      if (!result.ok) throw new Error(result.message)
      for (const p of result.packets) {
        viewer.video(p)
        if (p.kind !== 'config') reliable++
      }
    },
    target(rate) {
      paused = rate?.fps === 0
    },
    requestKey() {
      key = true
      switched = true
    },
  })
  const capture = () => {
    if (paused || expected.length >= 41) return
    if (key) seq++
    const frame: RemoteDesktopVideoPacket = {
      width: 640,
      height: 480,
      seq: ++seq,
      displayIndex: 0,
      timestampUs: seq * 33000,
      hardwareEncoded: true,
      cursorIncluded: false,
      kind: key ? 'key' : 'delta',
      payload: new Uint8Array(3000).fill(seq),
    }
    if (key)
      host.video(
        encodeRemoteDesktopVideoFrame({
          ...frame,
          kind: 'config',
          seq: seq - 1,
          payload: Uint8Array.of(1),
        }),
      )
    expected.push(frame.seq)
    key = false
    host.video(encodeRemoteDesktopVideoFrame(frame))
  }
  let interval: ReturnType<typeof setInterval> | undefined
  try {
    capture()
    host.connect(stream.host, { peers, stun: [] })
    viewer.connect(stream.viewer, { peers, stun: [] })
    await expect.poll(() => switched || fallback.length > 0, { timeout: 4500 }).toBe(true)
    expect(fallback).toEqual([])
    interval = setInterval(capture, 33)
    await expect.poll(() => shown.length, { timeout: 3500 }).toBe(41)
    expect(reliable).toBe(1)
    expect(shown).toEqual(expected)
    expect(fallback).toEqual([])
  } finally {
    clearInterval(interval)
    viewer.close()
    host.close()
  }
  expect(stream.host.closed).toBe(true)
}, 9500)
