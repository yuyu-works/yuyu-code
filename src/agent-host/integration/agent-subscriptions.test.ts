// The subscription of an agent's account on a whole host: what a refused and an answered turn make
// of it, and where its days may go. Every account, day and token here is made up.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import JSZip from 'jszip'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatus } from '@shared/agent-host'
import { closeVerboseLogs, flushLogSync, openProcessLog } from '@shared/log/process-log'
import type { AgentId } from '@shared/thread'
import { SYNCED_FILES } from '../../main/sync/synced-files'
import { ClaudeConnection } from '../claude/connection'
import type { SdkMessage } from '../claude/sdk'
import type { HostedDriver } from '../driver'
import { FakeAppServer } from '../testing/fake-app-server'
import { FakeChild, FakeClaudeSdk, type Script } from '../testing/fake-claude-sdk'
import { startTestHost, type TestHost, type TestPort } from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 60_000 })

const DAY = 86_400_000
const HOUR = 3_600_000
const REFUSAL =
  "Claude Code can't use your Claude subscription, usually because your plan has ended or a " +
  'payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, ' +
  'try again shortly)'

const hosts: TestHost[] = []

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

const statusOf = async (window: TestPort, agentId: AgentId): Promise<AgentStatus> =>
  (await window.request('agents.list', undefined)).find(({ id }) => id === agentId)!

/** A turn the vendor refuses, as Claude Code tells of it. */
const refuse: Script = (query) => {
  query.running()
  query.emit({
    type: 'assistant',
    message: {
      id: `msg_${query.inputs.length}`,
      model: '<synthetic>',
      content: [{ type: 'text', text: REFUSAL }],
    },
    parent_tool_use_id: null,
    error: 'oauth_org_not_allowed',
    uuid: `uuid-${query.inputs.length}`,
    session_id: query.sessionId,
  } as SdkMessage)
  query.finish({ is_error: true, result: REFUSAL })
}

it('is stopped from a refused turn on, through a restart, until a later turn is answered', async () => {
  const home = await tempFolder('kettu-claude-home-')
  const userDataPath = await tempFolder('kettu-subscriptions-')
  const configDir = path.join(home, '.claude')
  await mkdir(configDir, { recursive: true })
  await mkdir(path.join(home, 'sdk'))
  await writeFile(path.join(home, 'sdk', 'package.json'), JSON.stringify({ version: '0.3.314' }))
  const sdk = new FakeClaudeSdk()
  const answer = sdk.script
  // A window that is used up must not be blamed for the refusal.
  const resetsAt = new Date(Date.now() + HOUR).toISOString()
  sdk.usage = {
    rate_limits_available: true,
    rate_limits: { five_hour: { utilization: 100, resets_at: resetsAt } },
  }
  const driver: HostedDriver = {
    kind: 'hosted',
    reads: { limits: true },
    connect: (context) =>
      new ClaudeConnection(
        {
          ...context,
          spec: { ...context.spec, command: path.join(home, 'sdk', 'sdk.mjs') },
          env: { ...context.env, CLAUDE_CODE_EXECUTABLE: process.execPath },
          claudeSettingsDir: path.join(home, 'flag-settings'),
          spawn: () => new FakeChild() as never,
        },
        async () => sdk,
      ),
  }
  const start = async () => {
    const host = await startTestHost({
      userDataPath,
      fakeAs: ['claude-code'],
      programVersions: { 'claude-code': '0.3.314' },
      protocols: { 'claude-code': 'claude-sdk' },
      drivers: { 'claude-sdk': driver },
      agentEnv: {
        HOME: home,
        USERPROFILE: home,
        CLAUDE_CONFIG_DIR: configDir,
        ANTHROPIC_API_KEY: '',
        ANTHROPIC_AUTH_TOKEN: '',
        ANTHROPIC_BASE_URL: '',
        CLAUDE_CODE_OAUTH_TOKEN: '',
      },
      sessionTimings: { checkpointMs: 10 },
    })
    hosts.push(host)
    const window = host.connect()
    const ask = async (text: string) => {
      const { id } = await window.request('sessions.create', {
        agentId: 'claude-code',
        projectPath: host.project,
      })
      await window.request('sessions.queue', { sessionId: id, content: [{ type: 'text', text }] })
      return vi.waitFor(async () => {
        const session = (await window.request('sessions.list', {})).find((item) => item.id === id)
        expect(session?.lastTurn).toBeTruthy()
        return session!
      })
    }
    return { host, window, ask }
  }

  // One of each stops with it, as the host counts them from its events and, started again, its lists.
  const works = { renews: false, routines: 1, bots: 1 }
  const first = await start()
  expect((await first.ask('first message')).lastTurn).toMatchObject({ reason: 'end_turn' })
  await first.window.request('agents.refreshLimits', { agentId: 'claude-code' })
  expect((await statusOf(first.window, 'claude-code')).limits[0]).toMatchObject({
    usedPercent: 100,
  })
  await first.window.request('bots.create', { name: 'Ops', handle: 'ops', agentId: 'claude-code' })
  await first.window.request('routines.create', {
    name: 'Hourly',
    prompt: 'Look around',
    agentId: 'claude-code',
    projectPath: first.host.project,
    options: [],
    trigger: { kind: 'schedule', schedule: { kind: 'every', minutes: 60, from: Date.now() } },
    scope: { level: 'read', web: false },
    permissionMode: null,
    timeLimitMinutes: 60,
    keptRunSessions: 100,
  } as never)
  await vi.waitFor(async () =>
    expect((await statusOf(first.window, 'claude-code')).subscription).toEqual(works),
  )
  sdk.script = refuse
  const refused = await first.ask('second message')
  expect(refused.lastTurn).toMatchObject({
    reason: 'failed',
    failureReason: 'subscription_stopped',
    error: expect.stringContaining("can't use your Claude subscription"),
  })
  expect(refused.status).not.toBe('auth_required')
  const status = await statusOf(first.window, 'claude-code')
  expect(status.subscription?.stopped?.at).toBeGreaterThan(Date.now() - HOUR)
  expect(status).toMatchObject({ signIn: 'signed-in' })
  expect(status.credentialExpired).not.toBe(true)
  const { stopped } = status.subscription!
  expect(
    first.window.events.some(
      (event) => event.type === 'agent.status' && event.status.subscription?.stopped,
    ),
  ).toBe(true)

  hosts.length = 0
  await first.host.stop()
  const again = await start()
  await vi.waitFor(async () =>
    expect((await statusOf(again.window, 'claude-code')).subscription).toEqual({
      ...works,
      stopped,
    }),
  )

  sdk.script = answer
  expect((await again.ask('third message')).lastTurn).toMatchObject({ reason: 'end_turn' })
  expect((await statusOf(again.window, 'claude-code')).subscription).toEqual(works)
})

it('keeps the days, the address and the tokens out of the logs, the reports and the sync', async () => {
  const email = 'developer@example.com'
  const until = Date.now() + 40 * DAY
  const checkedAt = Date.now() - 20 * DAY
  const accessToken = 'made-up-access-token'
  const home = await tempFolder('kettu-codex-home-')
  const codexHome = path.join(home, '.codex')
  const idToken = ['{"alg":"none"}', '', 'signature']
  idToken[1] = JSON.stringify({
    email,
    'https://api.openai.com/auth': {
      chatgpt_account_id: 'made-up-workspace',
      chatgpt_subscription_active_until: new Date(until).toISOString(),
      chatgpt_subscription_last_checked: new Date(checkedAt).toISOString(),
    },
  })
  const jwt = idToken.map((part) => Buffer.from(part).toString('base64url')).join('.')
  await mkdir(codexHome, { recursive: true })
  await writeFile(
    path.join(codexHome, 'auth.json'),
    JSON.stringify({
      tokens: { id_token: jwt, access_token: accessToken, account_id: 'made-up-workspace' },
    }),
  )
  const logs = await tempFolder('kettu-subscription-logs-')
  openProcessLog({ dir: logs, name: 'agent-host', level: 'debug', verbose: true })
  const userDataPath = await tempFolder('kettu-subscriptions-')
  const host = await startTestHost({
    userDataPath,
    fakeAppServer: new FakeAppServer(),
    agentEnv: { HOME: home, USERPROFILE: home, CODEX_HOME: codexHome },
  })
  hosts.push(host)
  const window = host.connect()
  await window.request('agents.refreshLimits', { agentId: 'codex' })
  const { date } = await vi.waitFor(async () => {
    const { subscription } = await statusOf(window, 'codex')
    expect(subscription?.date).toMatchObject({ source: 'exact', asOf: expect.any(String) })
    return subscription!
  })
  const day = '2031-05-17'
  // A paired phone changes it by the same request as a window does.
  const phone = host.connect({ id: 'phone', name: 'Phone' } as never)
  await phone.request('agents.setSubscription', { agentId: 'codex', day, renews: true })
  expect((await statusOf(phone, 'codex')).subscription).toMatchObject({
    date: { day, source: 'user' },
    renews: true,
  })
  await expect(
    phone.request('agents.setSubscription', { agentId: 'codex', day: '2031-02-30' }),
  ).rejects.toThrow()
  await host.host.report({
    type: 'host:report-request',
    requestId: 1,
    request: {
      description: 'It stopped',
      range: { kind: 'hour' },
      extras: ['titles', 'messages', 'verbose', 'dumps'],
      context: null,
    },
    parent: {},
    settings: null,
    crashDir: null,
    screenshot: null,
  })
  const report = host.sent.find((message) => message.type === 'host:report')
  if (report?.type !== 'host:report' || !report.result.ok) throw new Error('No report was built')
  const zip = await JSZip.loadAsync(await readFile(report.result.file))
  const reported = await Promise.all(zip.file(/./).map((entry) => entry.async('string')))
  expect(reported.join('\n')).toContain('"harnessId": "codex"')

  closeVerboseLogs()
  flushLogSync()
  const secrets = [
    ...[date!.day, date!.asOf!, day, '2031-02-30'],
    ...[until, checkedAt].flatMap((at) => [String(at), new Date(at).toISOString().slice(0, 10)]),
    ...[email, jwt, accessToken],
  ]
  /** The files below `dir` that hold any of them, and which. */
  const holding = async (dir: string, only: readonly string[] = ['']) => {
    const names = (await readdir(dir, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
      .map((name) => name.split(path.sep).join('/'))
      .filter((name) => only.some((start) => name.startsWith(start)))
    const found: [string, string[]][] = []
    for (const name of names) {
      const text = (await readFile(path.join(dir, name))).toString('utf8')
      const held = secrets.filter((secret) => text.includes(secret))
      if (held.length > 0) found.push([name, held])
    }
    return found
  }
  // The detailed records the user turned on repeat the agent's own messages, the address too.
  const logged = await holding(logs)
  expect(logged.map(([name]) => name)).toEqual([expect.stringMatching(/^verbose-agent-codex/)])
  expect(logged.flatMap(([, held]) => held)).toEqual([email])
  expect(secrets.filter((secret) => reported.join('\n').includes(secret))).toEqual([])
  // The host's own file holds the days, and is none of those the sync covers.
  await host.stop()
  hosts.length = 0
  const kept = await holding(userDataPath, ['state/agents.json'])
  expect(kept).toEqual([['state/agents.json', expect.arrayContaining([day, String(until)])]])
  expect(await holding(userDataPath, SYNCED_FILES)).toEqual([])
})
