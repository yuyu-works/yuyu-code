import { expect, it, vi } from 'vitest'
import { DesktopSound } from './sound'
import type { ViewerRecord } from './host-viewer'
import type { RemoteDesktopPluginBridge } from './plugin-bridge'

it('holds output mute for two authorized listeners and never accepts an agent', async () => {
  const setMute = vi.fn(() => true)
  const bridge = {
    setMute,
    state: { capabilities: ['audio.capture', 'audio.mute'] },
    openAudio: async () => ({
      cancel: async () => {},
      onData: vi.fn(),
      onEnd: vi.fn(),
      onClose: vi.fn(),
    }),
  } as unknown as RemoteDesktopPluginBridge
  const sound = new DesktopSound(bridge, () => true, vi.fn())
  const attach = (id: string) => {
    const control = Symbol()
    const viewer = {
      viewerId: id,
      caller: { kind: 'remote' },
      mode: 'control',
      dataLaneControl: { id: control },
      dataLaneVideo: { controlId: control },
    } as ViewerRecord
    sound
      .attach(
        viewer,
        1,
        { close: vi.fn(), write: async () => {} },
        () => {},
        () => {},
      )
      .afterAccept()
    return viewer
  }
  const first = attach('a')
  const second = attach('b')
  const agent = attach('agent')
  agent.caller.kind = 'agent'
  await Promise.resolve()
  sound.mute.request(agent, true)
  expect(setMute).not.toHaveBeenCalled()
  sound.mute.request(first, true)
  sound.mute.request(second, true)
  sound.stop(first)
  expect(setMute.mock.calls).toEqual([[true]])
  sound.stop(second)
  expect(setMute.mock.calls).toEqual([[true], [false]])
  sound.stop(agent)
})
