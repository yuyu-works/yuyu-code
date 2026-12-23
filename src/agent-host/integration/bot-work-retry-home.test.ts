// The computer that runs a Bot's work asks the Bot's home whether the work may run again. The home
// names that computer by its host ID, while the call comes from a paired device with an ID of its
// own, so only a confirmed two-way pairing says that both are one computer.
import { afterEach, expect, it, vi } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import { startTestHost, type TestHost } from '../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const RUNNER_HOST = 'b'.repeat(32)
const RUNNER_DEVICE = 'd'.repeat(32)

let home: TestHost | null = null

afterEach(async () => {
  await home?.stop()
  home = null
})

it('answers a retry only for the computer the work was sent to', async () => {
  home = await startTestHost({
    onBotRemoteCall: async (call) => {
      if (call.kind === 'list_targets') {
        const target = {
          hostId: RUNNER_HOST,
          name: 'DevBox',
          platform: process.platform,
          online: true,
          self: false,
          projects: [{ path: '/srv/api', name: 'api' }],
          agents: [{ id: 'fake-agent', name: 'Fake Agent', ready: true }],
          load: null,
        }
        return { ok: true, data: [target] }
      }
      if (call.kind === 'dispatch_session') {
        return { ok: true, data: { sessionId: 'work-1', branch: null } }
      }
      return { ok: false, code: 'failed', message: `No answer for ${call.kind}` }
    },
  })
  const window = home.connect()
  const bot = await window.request('bots.create', {
    name: 'Dev',
    handle: 'dev',
    agentId: 'fake-agent',
    grants: [{ kind: 'computer', hostId: RUNNER_HOST, level: 'read' }],
  })
  const { id } = await window.request('bots.dispatch', {
    botId: bot.id,
    targetHostId: RUNNER_HOST,
    projectPath: '/srv/api',
    title: 'Check',
    prompt: 'Check it',
  })
  await window.until(() =>
    window.events.some(
      (event: HostEvent) =>
        event.type === 'bot.request' &&
        event.request.id === id &&
        event.request.sessionId === 'work-1',
    ),
  )

  const retry = { sessionId: 'work-1', action: 'check' as const }
  const runner = { id: RUNNER_DEVICE, name: 'DevBox', hostId: RUNNER_HOST }
  expect(await home.connect(runner).request('bots.workRetry', retry)).toBe(true)
  for (const device of [
    { id: RUNNER_DEVICE, name: 'DevBox' },
    { id: RUNNER_DEVICE, name: 'DevBox', hostId: 'c'.repeat(32) },
  ]) {
    expect(await home.connect(device).request('bots.workRetry', retry)).toBe(false)
  }
})
