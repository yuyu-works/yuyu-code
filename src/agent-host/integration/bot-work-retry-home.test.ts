// The computer that runs a Bot's work asks the Bot's home whether the work may run again. The home
// names that computer by its host ID, while the call comes from a paired device with an ID of its
// own, so only a confirmed two-way pairing says that both are one computer.
import { afterEach, expect, it, vi } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import type { BotRemoteCall } from '@shared/bots'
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
  const paired = home.connect(runner)
  expect(await paired.request('bots.workRetry', retry)).toBe(true)
  for (const device of [
    { id: RUNNER_DEVICE, name: 'DevBox' },
    { id: RUNNER_DEVICE, name: 'DevBox', hostId: 'c'.repeat(32) },
  ]) {
    expect(await home.connect(device).request('bots.workRetry', retry)).toBe(false)
  }
  await home.host.bots.onRemoteEvent({
    kind: 'session_update',
    hostId: RUNNER_HOST,
    sessionId: retry.sessionId,
    status: 'failed',
    permissionCount: 0,
    error: 'Quota',
  })
  const begin = { ...retry, action: 'begin' as const, attempt: 'one' }
  const confirm = { ...begin, action: 'confirm' as const, level: 'read' as const }
  expect(await paired.request('bots.workRetry', begin)).toBe(true)
  expect(await paired.request('bots.workRetry', { ...confirm, level: 'full' })).toBe(false)
  expect(await paired.request('bots.workRetry', confirm)).toBe(true)
  expect(await paired.request('bots.workRetry', confirm)).toBe(false)
})

it('rolls back the same remote retry when the home replaced the work without a stop', async () => {
  const calls: BotRemoteCall[] = []
  home = await startTestHost({
    fakeAs: ['grok'],
    onBotRemoteCall: (call) => {
      if (call.kind !== 'work_retry') return { ok: false, code: 'failed', message: 'No route' }
      if (call.action !== 'check') calls.push(call)
      return { ok: true, data: call.action !== 'confirm' }
    },
  })
  const window = home.connect()
  const { sessionId } = await home.host.sessions.createBotWorkSession({
    projectPath: home.project,
    agentId: 'fake-agent',
    model: null,
    prompt: '/error --silent',
    title: 'Test',
    level: 'read',
    bot: { botId: 'dev', role: 'work', sourceKind: 'main', homeHostId: RUNNER_HOST },
  })
  await window.open(sessionId)
  await window.until(() => window.summary(sessionId)?.canRetryBotWorkWithAgent === true)
  await expect(
    window.request('sessions.retry', { sessionId, switchAgent: { agentId: 'grok' } }),
  ).rejects.toMatchObject({ code: 'restricted' })
  const first = calls[0]
  if (first?.kind !== 'work_retry' || first.action !== 'begin') throw new Error('Missing begin')
  expect(calls).toEqual([
    first,
    { ...first, action: 'confirm', level: 'read' },
    { ...first, action: 'rollback' },
  ])
  expect(home.host.sessions.summary(sessionId).agentId).toBe('fake-agent')
})
