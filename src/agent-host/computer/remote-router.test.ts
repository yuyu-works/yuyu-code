import { expect, it } from 'vitest'
import type { HostBridgeCall } from '@shared/host-dispatch'
import { ComputerToolsRouter } from './remote-router'
import { ComputerUse } from './service'

it('reports the offline reason when a standby computer cannot wake', async () => {
  const calls: HostBridgeCall[] = []
  const router = new ComputerToolsRouter({
    local: null,
    resolveHost: async (name) => ({
      hostId: 'paired',
      name,
      platform: 'darwin',
      online: false,
      onDemand: true,
      self: false,
    }),
    bridge: async (call) => {
      calls.push(call)
      return { ok: false, code: 'offline', message: 'Host "Studio" is offline.' }
    },
    localHostName: () => 'Here',
    turnRefusal: () => null,
    sessionTitle: () => 'Example',
    agent: () => ({ id: 'codex', name: 'Codex' }),
    using: () => {},
    stopped: () => {},
    log: () => {},
  })

  const result = await router.call('s', 'computer_list_apps', { host: 'Studio' })
  expect(calls).toMatchObject([{ kind: 'computer_call', hostId: 'paired' }])
  expect(result.isError).toBe(true)
  expect(result.structuredContent).toEqual({
    code: 'unavailable',
    message: 'Host "Studio" is offline.',
    reason: 'host_offline',
  })
})

it('keeps local screen tools paused after a phone releases input until the user hands back', async () => {
  const agent = () => ({ id: 'codex', name: 'Codex' })
  const app = { id: 'com.apple.textedit', name: 'TextEdit' }
  const local = new ComputerUse({
    platform: 'darwin',
    self: { pids: [], ids: [] },
    driver: {
      async call(tool) {
        return {
          content: [],
          structuredContent:
            tool === 'list_apps'
              ? { apps: [{ pid: 10, name: app.name, bundle_id: app.id, running: true }] }
              : { window_title: 'Example' },
        }
      },
      async stop() {},
    },
    settings: () => ({
      enabled: true,
      allowedApps: [app],
      blockedApps: [],
      pauseOnUse: false,
      stopShortcut: '',
      allowRemoteAgentAutomation: false,
    }),
    permissions: async () => ({ accessibility: true, screenRecording: true }),
    agent,
    turnRefusal: () => null,
    sessionTitle: () => 'Example',
    asked: () => {},
    settled: () => {},
    allowAlways: () => {},
    using: () => {},
    setupAsked: () => {},
    setupDone: () => {},
    setupSettled: () => {},
    stopped: () => {},
    handedBack: () => {},
    paused: () => {},
    held: () => {},
    log: () => {},
  })
  const calls: HostBridgeCall[] = []
  const router = new ComputerToolsRouter({
    local,
    agent,
    resolveHost: async (host) => ({
      self: host === 'Here',
      hostId: host === 'Here' ? null : 'paired',
      name: host,
      platform: 'darwin',
      online: true,
      projects: [],
      agents: [],
      load: null,
    }),
    bridge: async (call) => {
      calls.push(call)
      if (call.kind === 'remote_desktop_agent_call') {
        local.setLiveSurface(call.caller.sourceSessionId, 'screen_only')
      }
      return { ok: true, data: { content: [], hold: null } }
    },
    localHostName: () => 'Here',
    turnRefusal: () => null,
    sessionTitle: () => 'Example',
    using: () => {},
    stopped: () => {},
    log: () => {},
  })

  try {
    await router.call('s', 'computer_get_window_state', { pid: 10, window_id: 1 })
    const target = local.liveTarget('s')
    if (typeof target === 'string') throw new Error(target)
    expect(await local.takeLive('s', target.epoch, new AbortController().signal)).toBe(true)
    local.releaseLive('s')
    expect(local.liveControlled('s', target.epoch)).toBe(false)

    const click = { action: 'click', x: 0.2, y: 0.3 }
    for (const result of [
      await router.call('s', 'computer_screen_snapshot', {}),
      await router.call('s', 'computer_screen_act', { ...click, host: 'Here' }),
      await router.call('s', 'computer_screen_snapshot', { host: 'There' }),
    ]) {
      expect(result.structuredContent).toMatchObject({ code: 'user_has_control' })
    }
    expect(calls).toHaveLength(0)
    expect(local.liveTarget('s')).toEqual(target)

    local.handBack('s')
    await router.call('s', 'computer_screen_act', click)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ kind: 'remote_desktop_agent_call', deviceId: 'local' })
    await router.call('s', 'computer_screen_snapshot', { host: 'There' })
    expect(calls[1]).toMatchObject({ kind: 'computer_call', hostId: 'paired' })
  } finally {
    await local.shutdown()
  }
})
