import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  DEFAULT_REMOTE_DESKTOP_SETTINGS,
  encodeRemoteDesktopVideoFrame,
  type RemoteDesktopHostToPluginControl,
  type RemoteDesktopPluginToHostControl,
} from '@shared/remote-desktop'
import { RemoteDesktopHostService } from './host-service'
import type { RemoteDesktopPluginBridge, RemoteDesktopPluginState } from './plugin-bridge'

const caller = {
  agentId: 'codex',
  agentName: 'Codex',
  sourceSessionId: 'session',
  sourceHostName: 'Office',
  sessionTitle: 'Example',
}
const none = () => () => {}

function setup() {
  let locked = false
  let control!: (message: RemoteDesktopPluginToHostControl) => void
  let video!: (bytes: Uint8Array) => void
  const sent: RemoteDesktopHostToPluginControl[] = []
  const input = Promise.withResolvers<void>()
  const state: RemoteDesktopPluginState = {
    version: '1.1.6',
    hardwareEncoder: false,
    permissions: { screenRecording: true, accessibility: true },
    displays: [
      { id: 1, index: 0, name: 'Screen', width: 800, height: 600, scaleFactor: 1, primary: true },
    ],
    capabilities: [],
  }
  const bridge: RemoteDesktopPluginBridge = {
    capturePause: true,
    runState: { state: 'running' },
    state,
    onStateChange: none,
    onRunStateChange: none,
    ensureStarted: async () => state,
    probe: async () => state,
    requestPermission: async () => state,
    openViewerStreams: async () => ({
      sendControl: async (message) => {
        sent.push(message)
        if (message.type === 'input') await input.promise
        if (message.type !== 'session.start') return
        control({
          type: 'session.ready',
          viewerId: message.viewerId,
          displays: state.displays,
          activeDisplayIndex: 0,
          codec: 'jpeg',
          hardware: false,
          width: 800,
          height: 600,
        })
        control({ type: 'capture.paused', reason: locked ? 'locked' : 'unlocked' })
      },
      onControl: (listener) => {
        control = listener
        return () => {}
      },
      onVideoBytes: (listener) => {
        video = listener
        return () => {}
      },
      onClose: none,
      close: async () => {},
    }),
    disconnectAll: async () => {},
    stop: async () => {},
  }
  const service = new RemoteDesktopHostService({
    platform: 'darwin',
    supported: true,
    program: '/mock/bin',
    bridge,
    getSettings: () => ({ ...DEFAULT_REMOTE_DESKTOP_SETTINGS, enabled: true }),
    getAllowRemoteAgentAutomation: () => true,
    lockScreen: () => false,
    isScreenLocked: async () => locked,
    wakeDisplay: () => false,
    inspectDisplayState: () => 'active',
  })
  onTestFinished(async () => {
    input.resolve()
    await service.dispose()
  })
  const snapshot = () => service.handleAgentCall('office', caller, 'computer_screen_snapshot', {})
  const act = (action: string) =>
    service.handleAgentCall('office', caller, 'computer_screen_act', {
      action,
      x: 0.2,
      y: 0.4,
      ...(action === 'drag' ? { to_x: 0.5, to_y: 0.6 } : {}),
    })
  const jpeg = (seq: number) => {
    const payload = Uint8Array.of(0xff, 0xd8, seq, 0xff, 0xd9)
    video(
      encodeRemoteDesktopVideoFrame({
        kind: 'jpeg',
        displayIndex: 0,
        cursorIncluded: true,
        hardwareEncoded: false,
        seq,
        timestampUs: seq * 16_000,
        width: 800,
        height: 600,
        payload,
      }),
    )
    return Buffer.from(payload).toString('base64')
  }
  const controls = (type: RemoteDesktopHostToPluginControl['type']) =>
    sent.filter((message) => message.type === type)
  const requested = () =>
    vi.waitFor(() => expect(controls('video.requestKeyframe')).toHaveLength(1))
  return {
    snapshot,
    act,
    input,
    controls,
    requested,
    jpeg,
    lock(value: boolean) {
      locked = value
      service.onScreenLockChanged(value)
    },
    pause: () => control({ type: 'capture.paused', reason: 'locked' }),
    resume: (seq: number) => control({ type: 'capture.resumed', seq, locked }),
  }
}

describe('Agent access during Mac capture transitions', () => {
  it('presents only the JPEG named by the desktop resume notice', async () => {
    const h = setup()
    const pending = h.snapshot()
    await h.requested()
    h.jpeg(1)
    const fresh = h.jpeg(2)
    h.resume(2)
    expect((await pending).content).toContainEqual({
      type: 'image',
      data: fresh,
      mimeType: 'image/jpeg',
    })
  })

  it('ends the pending snapshot on a helper lock and refuses lock-screen operations', async () => {
    const h = setup()
    h.input.resolve()
    const pending = h.snapshot()
    await h.requested()
    h.pause()
    h.jpeg(1)
    const result = await pending
    expect(result.isError).toBe(true)
    expect(result.content.some((item) => item.type === 'image')).toBe(false)

    h.lock(true)
    h.jpeg(2)
    h.resume(2)
    expect((await h.act('click')).isError).toBe(true)
    expect((await h.snapshot()).isError).toBe(true)
    expect(h.controls('input')).toHaveLength(0)
    expect(h.controls('video.requestKeyframe')).toHaveLength(1)
  })

  it('cancels the remaining steps of a drag across a host lock and unlock', async () => {
    const h = setup()
    const snapshot = h.snapshot()
    await h.requested()
    h.jpeg(1)
    h.resume(1)
    expect((await snapshot).isError).toBeUndefined()
    const drag = h.act('drag')
    await vi.waitFor(() => expect(h.controls('input')).toHaveLength(1))
    h.lock(true)
    h.lock(false)
    h.input.resolve()
    expect((await drag).isError).toBe(true)
    expect(h.controls('input')).toHaveLength(1)
  })
})
