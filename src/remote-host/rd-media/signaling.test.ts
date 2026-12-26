import { expect, it, vi } from 'vitest'
import {
  encodeRemoteDesktopControlMessage as encode,
  RemoteDesktopControlDecoder,
} from '@shared/remote-desktop'
import { MediaLine, type MediaConnection } from './line'
import { clock, signals } from './testing'

const candidate = 'candidate:1 1 UDP 100 127.0.0.1 5000 typ host'
const video =
  'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:v\r\na=rtpmap:96 H264/90000\r\n'

function attempt() {
  const { timer, advance, alarms } = clock()
  const { host, viewer } = signals()
  const decoder = new RemoteDesktopControlDecoder()
  const sent: unknown[] = []
  const reasons: string[] = []
  let created = 0
  const peers = {
    PeerConnection: class {
      constructor() {
        created++
      }
      onLocalDescription() {}
      onLocalCandidate() {}
      onTrack() {}
      onStateChange() {}
      onIceStateChange() {}
      setRemoteDescription() {}
      addRemoteCandidate() {}
      close() {}
    },
  } as unknown as MediaConnection['peers']
  const line = new MediaLine(
    { peers, stun: [] },
    {
      open() {},
      packet() {},
      back(reason) {
        reasons.push(reason)
      },
    },
    timer,
  )
  viewer.onData((bytes) => {
    const result = decoder.push(bytes)
    if (result.ok) sent.push(...result.messages)
  })
  line.start('host', host)
  return { host, line, advance, alarms, sent, reasons, created: () => created }
}

it('cancels fallback signaling after one second without send credit', async () => {
  const { host, line, advance, alarms, reasons } = attempt()
  const cancel = vi.spyOn(host, 'cancel')
  host.write = () =>
    new Promise<void>((_, reject) => {
      host.onClose(() => reject(new Error('Stream cancelled')))
    })
  line.back('silent')
  expect(reasons).toEqual(['silent'])
  advance(999)
  expect(host.closed).toBe(false)
  advance(1)
  expect(host.closed).toBe(true)
  await Promise.resolve()
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(alarms.size).toBe(0)
})

it('cancels signaling as soon as the fallback write succeeds or fails', async () => {
  for (const failed of [false, true]) {
    const { host, line, alarms, sent } = attempt()
    if (failed) host.write = () => Promise.reject(new Error('Write failed'))
    line.back('stuck')
    await Promise.resolve()
    expect(sent).toEqual(failed ? [] : [{ type: 'media.back', reason: 'stuck' }])
    expect(host.closed).toBe(true)
    expect(alarms.size).toBe(0)
  }
})

it('rejects malformed offers and excessive inline candidates before creating a peer', async () => {
  for (const sdp of [
    null,
    '',
    1,
    'nonsense',
    'm=video',
    video + 'm=audio 9 UDP/TLS/RTP/SAVPF 96\n',
    video + 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\n',
    video + video,
    video.replace('96\r', '96 97\r'),
    video.replaceAll('96', '97'),
    video + 'x'.repeat(16384),
    video + 'é'.repeat(8300),
    video + 'a=' + candidate + 'x'.repeat(512) + '\n',
    video + ('a=' + candidate + '\r\n').repeat(33),
    video + 'a=candidate:bad\n',
    video + '\rm=audio 9 UDP/TLS/RTP/SAVPF 96',
  ]) {
    const { host, created, reasons, alarms } = attempt()
    host.push(encode({ type: 'media.offer', sdp }))
    expect(created()).toBe(0)
    expect(reasons).toEqual(['failed'])
    await Promise.resolve()
    expect(alarms.size).toBe(0)
  }
})

it('bounds trickled candidates together with those inside the SDP', () => {
  for (const invalid of [
    { candidate: 'bad', mid: 'v' },
    { candidate: candidate + ' '.repeat(512), mid: 'v' },
    { candidate: candidate + '\nm=audio', mid: 'v' },
    { candidate, mid: 'other' },
    { candidate: 42, mid: 'v' },
  ]) {
    const negotiating = attempt()
    negotiating.host.push(encode({ type: 'media.offer', sdp: video }))
    negotiating.host.push(encode({ type: 'media.candidate', ...invalid }))
    expect(negotiating.reasons).toEqual(['failed'])
    const { host, created, reasons } = attempt()
    host.push(encode({ type: 'media.candidate', ...invalid }))
    host.push(encode({ type: 'media.offer', sdp: video }))
    expect(created()).toBe(0)
    expect(reasons).toEqual(['failed'])
  }
  const { host, created, reasons } = attempt()
  const trickle = encode({ type: 'media.candidate', candidate, mid: 'v' })
  host.push(encode({ type: 'media.offer', sdp: video + 'a=' + candidate + '\r\n' }))
  host.push(encode({ type: 'media.candidate', candidate: 'a=' + candidate, mid: 'v' }))
  for (let i = 0; i < 30; i++) host.push(trickle)
  expect(created()).toBe(1)
  expect(reasons).toEqual([])
  host.push(trickle)
  expect(reasons).toEqual(['failed'])
})

it('times out once and distinguishes end of stream, local close and remote fallback', async () => {
  const pending = attempt()
  pending.advance(9999)
  expect(pending.reasons).toEqual([])
  pending.advance(1)
  expect(pending.sent).toEqual([{ type: 'media.back', reason: 'failed' }])
  expect(pending.reasons).toEqual(['failed'])
  pending.line.close()
  const remote = attempt()
  remote.host.push(encode({ type: 'media.back', reason: 'stuck' }))
  expect(remote.reasons).toEqual(['stuck'])
  expect(remote.sent).toEqual([])
  const eof = attempt()
  eof.host.finish()
  expect(eof.reasons).toEqual(['closed'])
  const local = attempt()
  local.line.close()
  expect(local.sent).toEqual([])
  await Promise.resolve()
  for (const peer of [pending, remote, eof, local]) expect(peer.alarms.size).toBe(0)
})

it('rejects incomplete sessions and invalid numeric fields before native negotiation', () => {
  for (const sdp of [
    video.replace(/o=.*\r\n/, ''),
    video.replace('video 9', 'video 70000'),
    video + 'a=' + candidate.replace('100 ', '999999999999 ') + '\r\n',
    video + 'a=' + candidate.replace('127.0.0.1', '?') + '\r\n',
  ]) {
    const { host, created } = attempt()
    host.push(encode({ type: 'media.offer', sdp }))
    expect(created()).toBe(0)
  }
})
