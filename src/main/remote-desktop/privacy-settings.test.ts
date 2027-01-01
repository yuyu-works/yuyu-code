import { expect, it, vi } from 'vitest'
import {
  DEFAULT_REMOTE_DESKTOP_SETTINGS,
  REMOTE_DESKTOP_CONTROL_CHANNEL,
  RemoteDesktopControlDecoder,
  encodeRemoteDesktopControlMessage,
  type RemoteDesktopPluginToHostControl,
} from '@shared/remote-desktop'
import { RemoteDesktopHostService, type RemoteDesktopLanePortMessage } from './host-service'
import type { RemoteDesktopPluginBridge, CoverRequest } from './plugin-bridge'
import { viewerCapabilities } from './lane-port'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { CATALOG, present } from '@shared/settings-catalog'
import {
  assertRemoteSettingsPatchAllowed,
  hostSettingsPart,
  withHostSettings,
} from '@shared/remote/host-admin'
import { mergeSettings, parseSettingsFile, validateSettingsPatch } from '../settings-schema'

const gate = vi.hoisted(() => ({ on: false }))
vi.mock('@shared/yuyu/features', async (original) => ({
  ...(await original<typeof import('@shared/yuyu/features')>()),
  get PRIVACY_SCREEN() {
    return gate.on
  },
}))

it.each([{}, { privacyScreen: 'yes', privacyLook: 'photo' }])(
  'defaults missing or invalid privacy settings %o',
  (remoteDesktop) => {
    const defaults = { privacyScreen: false, privacyLook: 'clock' }
    expect(parseSettingsFile({ version: 1, remoteDesktop }).settings.remoteDesktop).toMatchObject(
      defaults,
    )
    const part = hostSettingsPart(DEFAULT_SETTINGS)
    Object.assign(part, { remoteDesktop })
    expect(withHostSettings(DEFAULT_SETTINGS, part).remoteDesktop).toMatchObject(defaults)
  },
)

it('lets a paired device enable privacy but only the host disable it', () => {
  gate.on = true
  const enable = { remoteDesktop: { privacyScreen: true, privacyLook: 'picture' } }
  const disable = { remoteDesktop: { privacyScreen: false } }
  expect(() => assertRemoteSettingsPatchAllowed(DEFAULT_SETTINGS, enable, 'darwin')).not.toThrow()
  const on = mergeSettings(DEFAULT_SETTINGS, validateSettingsPatch(enable))
  const part = hostSettingsPart(on, 'darwin')
  expect(withHostSettings(DEFAULT_SETTINGS, part).remoteDesktop).toMatchObject(enable.remoteDesktop)
  expect(() => assertRemoteSettingsPatchAllowed(on, disable, 'darwin')).toThrow(/locally/)
  expect(mergeSettings(on, validateSettingsPatch(disable)).remoteDesktop).toMatchObject(
    disable.remoteDesktop,
  )
  expect(() => validateSettingsPatch({ remoteDesktop: { image: 'private' } })).toThrow()
})

it.each(['darwin', 'win32', 'linux'] as const)('gates the privacy switch on %s', (platform) => {
  const entry = CATALOG['remote.remote-desktop-privacy']
  const visible = () =>
    present(
      entry,
      { platform, desktop: true, cloud: false, agents: [], harnesses: [], modes: {}, plugins: [] },
      null,
    )
  gate.on = false
  expect(visible()).toBe(false)
  gate.on = true
  expect(visible()).toBe(platform === 'darwin')
  expect(entry).toMatchObject({ kind: 'switch', access: 'ask', plugins: 'closed' })
})

vi.mock('./privacy-picture-system', () => ({
  localPictures: () => ({ locale: 'en', hint: 'preview', current: async () => null }),
}))

it.each([
  { platform: 'darwin', enabled: true, offered: true },
  { platform: 'darwin', enabled: false, offered: false },
  { platform: 'win32', enabled: true, offered: false },
  { platform: 'linux', enabled: true, offered: false },
] as const)(
  'only offers privacy over the control lane when enabled ($enabled) on $platform',
  async ({ platform, enabled, offered }) => {
    gate.on = enabled
    const state = {
      version: '1',
      capabilities: ['privacy.screen'],
      hardwareEncoder: true,
      permissions: { screenRecording: true, accessibility: true },
      displays: [
        { id: 1, index: 0, name: 'Screen', width: 800, height: 600, scaleFactor: 1, primary: true },
      ],
    }
    const set = vi.fn(async ({ on }: CoverRequest) => ({
      ok: true,
      displays: on ? [1] : [],
      inputBlocked: on,
      imageFailed: false,
    }))
    const none = () => () => {}
    let emit: (msg: RemoteDesktopPluginToHostControl) => void = () => {}
    const bridge: RemoteDesktopPluginBridge = {
      state,
      runState: { state: 'running' },
      cover: { set, terminate: vi.fn(), onState: none, onLocalInput: none },
      onStateChange: none,
      onRunStateChange: none,
      ensureStarted: async () => state,
      probe: async () => state,
      requestPermission: async () => state,
      openViewerStreams: async () => ({
        onControl: (listener) => {
          emit = listener
          return () => {}
        },
        onClose: none,
        onVideoBytes: none,
        sendControl: async () => {},
        close: async () => {},
      }),
      disconnectAll: async () => {},
      stop: async () => {},
    }
    const lockScreen = vi.fn(async () => true)
    const service = new RemoteDesktopHostService({
      supported: true,
      platform,
      program: '/fake',
      bridge,
      lockScreen,
      getSettings: () => ({
        ...DEFAULT_REMOTE_DESKTOP_SETTINGS,
        enabled: true,
        privacyScreen: true,
        autoLockOnDisconnect: platform === 'win32',
      }),
    })
    const decoder = new RemoteDesktopControlDecoder()
    const messages: unknown[] = []
    let receive: (m: RemoteDesktopLanePortMessage) => void = () => {}
    try {
      service.connectDataLanePort(
        { deviceId: 'laptop', deviceName: 'Laptop', via: 'direct', role: 'owner' },
        REMOTE_DESKTOP_CONTROL_CHANNEL,
        { viewerId: 'one', mode: 'control' },
        {
          send: (m) => {
            if (m.type === 'lane.data') {
              const d = decoder.push(m.data)
              if (d.ok) messages.push(...d.messages)
            }
          },
          onMessage: (fn) => {
            receive = fn
          },
          onClose: () => {},
          close: () => {},
        },
      )
      await vi.waitFor(() => expect(messages.length).toBeGreaterThan(0))
      emit({
        type: 'session.ready',
        viewerId: 'one',
        displays: state.displays,
        activeDisplayIndex: 0,
        codec: 'h264',
        hardware: true,
        width: 800,
        height: 600,
      })
      const ready = expect.objectContaining({
        type: 'session.ready',
        capabilities: [
          ...(offered ? ['privacy.screen'] : []),
          ...(platform === 'darwin' ? ['input.literal'] : []),
          'session.controlFrom',
        ],
      })
      const on = { type: 'privacy.changed', state: 'on', removable: true }
      expect(messages).toEqual(offered ? [ready, on, ready, on] : [ready, ready])
      expect(viewerCapabilities(state.capabilities)).toEqual([])
      expect(
        viewerCapabilities(state.capabilities, { close: () => {}, write: async () => {} }),
      ).toEqual([])
      receive({
        type: 'lane.data',
        data: encodeRemoteDesktopControlMessage({ type: 'session.setPrivacy', on: false }),
      })
      if (offered) {
        await vi.waitFor(() => expect(messages.at(-1)).toEqual({ ...on, state: 'off' }))
        expect(set.mock.calls.map(([r]) => r.on)).toEqual([true, false])
        await service.demoteActiveControllerToReadOnly()
        receive({
          type: 'lane.data',
          data: encodeRemoteDesktopControlMessage({ type: 'session.setPrivacy', on: true }),
        })
        expect(messages.at(-1)).toEqual({ ...on, state: 'off', removable: false })
        expect(set).toHaveBeenCalledTimes(2)
      } else expect(set).not.toHaveBeenCalled()
      expect(lockScreen).not.toHaveBeenCalled()
      if (platform === 'win32') {
        receive({
          type: 'lane.data',
          data: encodeRemoteDesktopControlMessage({ type: 'session.setPrivacy', on: true }),
        })
        const local = { kind: 'local', deviceId: 'local', deviceName: 'PC', via: 'local' } as const
        const info = await service.handleRequest(local, 'remoteDesktop.privacyInfo', {})
        expect(info).toEqual({ supported: false, thumbnail: null })
        expect(messages).toEqual([ready, ready])
        await service.disconnectAll('host_disconnected')
        expect(set).not.toHaveBeenCalled()
        expect(lockScreen).toHaveBeenCalledTimes(1)
      }
    } finally {
      await service.dispose()
    }
  },
)
