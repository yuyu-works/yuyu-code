// An Overview answer in a thread rebuilt from the agent's own history: it is still the answer to its
// card, given when it was, and not a message the user typed (#1102).

import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { formatRetryAtIso } from '@shared/session-failure'
import type { ThreadEntry } from '@shared/thread'
import { ClaudeConnection } from '../claude/connection'
import type { HostedDriver } from '../driver'
import type { OutsideReader } from '../outside-sessions'
import { FakeChild, FakeClaudeSdk } from '../testing/fake-claude-sdk'
import { startTestHost, type TestHost } from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 60_000 })

const hosts: TestHost[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const host of hosts.splice(0)) await host.stop()
})

type UserEntry = Extract<ThreadEntry, { kind: 'user' }>

const textOf = (entry: ThreadEntry): string =>
  entry.kind === 'user'
    ? entry.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    : ''

const isAnswer = (entry: ThreadEntry): entry is UserEntry =>
  entry.kind === 'user' && textOf(entry).startsWith('Overview response')

/** Posts a card as the session's agent does, and returns its id. */
async function post(host: TestHost, sessionId: string, title: string): Promise<string> {
  const [server] = host.host.artifactService.servers(sessionId, host.project)
  if (!server || server.type !== 'http') throw new Error('Expected Kettu HTTP MCP server')
  const response = await fetch(server.url, {
    method: 'POST',
    headers: {
      ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'post_inbox', arguments: { kind: 'hand_off', title } },
    }),
  })
  const payload = (await response.json()) as { result?: { structuredContent?: { id?: string } } }
  const id = payload.result?.structuredContent?.id
  if (!id) throw new Error('post_inbox returned no card')
  return id
}

it('keeps an answer and its time when an ACP agent replays the session', async () => {
  const userDataPath = await tempFolder('kettu-inbox-rebuilt-')
  const host = await startTestHost({ userDataPath, sessionTimings: { checkpointMs: 10 } })
  hosts.push(host)
  const window = host.connect()
  const { id } = await window.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: host.project,
  })
  await window.open(id)
  await window.untilStatus(id, 'ready')
  const card = await post(host, id, 'Tag the release')

  // The answer waits behind a turn that runs until it is stopped, while the session posts another card.
  await window.request('sessions.prompt', {
    sessionId: id,
    content: [{ type: 'text', text: '/cancel' }],
  })
  await window.untilStatus(id, 'running')
  const { item } = await window.request('agentInbox.answer', {
    id: card,
    answer: { text: 'Tagged v1.0' },
  })
  const answeredAt = item.done!.at
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(answeredAt))
  const newer = await post(host, id, 'Publish the notes')
  await window.request('sessions.cancel', { sessionId: id })
  await window.until(() => window.thread(id).session.queuePaused)
  await window.request('sessions.resumeQueue', { sessionId: id })
  await window.untilEntry(id, isAnswer)
  await window.untilStatus(id, 'ready')
  const sent = window.entries(id).find(isAnswer)!
  expect(textOf(sent)).toContain(`the user answered at ${formatRetryAtIso(answeredAt)}.`)
  expect(textOf(sent)).toContain(`"Publish the notes" (${newer})`)

  // Its stored thread is gone, so opening it replays the agent's history.
  await window.request('sessions.archive', { sessionId: id })
  const db = new DatabaseSync(path.join(userDataPath, 'state', 'threads.db'))
  db.exec('PRAGMA foreign_keys = OFF')
  db.prepare('DELETE FROM entries').run()
  db.prepare('DELETE FROM threads').run()
  db.close()
  await window.request('sessions.unarchive', { sessionId: id })
  const rebuilt = (await window.open(id)).entries.find(isAnswer)
  expect(rebuilt && textOf(rebuilt)).toBe(textOf(sent))
  expect(rebuilt?.kettu).toBe(true)
  expect(rebuilt?.from?.event).toMatchObject({ kind: 'inbox_answer', inboxId: card, answeredAt })
})

it('keeps an answer and its time when Claude Code went on in a terminal', async () => {
  const home = await tempFolder('kettu-claude-home-')
  const configDir = path.join(home, '.claude')
  const sdkDir = path.join(home, 'sdk')
  await mkdir(configDir, { recursive: true })
  await mkdir(sdkDir, { recursive: true })
  await writeFile(path.join(sdkDir, 'package.json'), JSON.stringify({ version: '0.3.314' }))
  const sdk = new FakeClaudeSdk()
  const driver: HostedDriver = {
    kind: 'hosted',
    connect: (context) =>
      new ClaudeConnection(
        {
          ...context,
          spec: { ...context.spec, command: path.join(sdkDir, 'sdk.mjs') },
          env: { ...context.env, CLAUDE_CODE_EXECUTABLE: process.execPath },
          claudeSettingsDir: path.join(home, 'flag-settings'),
          spawn: () => new FakeChild() as never,
        },
        async () => sdk,
      ),
  }
  const host = await startTestHost({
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
  const { id } = await window.request('sessions.create', {
    agentId: 'claude-code',
    projectPath: host.project,
  })
  await window.open(id)
  const untilIdle = () => window.untilStatus(id, 'ready', 'closed')
  await untilIdle()
  const inputs = () => sdk.queries.flatMap((query) => query.inputs)
  await window.request('sessions.queue', {
    sessionId: id,
    content: [{ type: 'text', text: 'first message' }],
  })
  await vi.waitFor(() => expect(inputs()).toHaveLength(1), 10_000)
  await untilIdle()
  const card = await post(host, id, 'Tag the release')
  const { item } = await window.request('agentInbox.answer', {
    id: card,
    answer: { text: 'Tagged v1.0' },
  })
  await vi.waitFor(() => expect(inputs()).toHaveLength(2), 10_000)
  await untilIdle()

  // The transcript as Claude Code keeps it: the parts it was sent, then a message from a terminal.
  const sessions = host.host.sessions as unknown as {
    deps: { outside: OutsideReader }
    records: Map<string, { acpSessionId: string }>
  }
  const claudeId = sessions.records.get(id)!.acpSessionId
  const stored = [
    ...inputs().flatMap((input, index) => [
      { type: 'user', uuid: input.uuid ?? `user-${index}`, message: input.message },
      {
        type: 'assistant',
        uuid: `reply-${index}`,
        message: {
          id: `message-${index}`,
          model: 'claude-opus-5',
          content: [{ type: 'text', text: 'Done.' }],
        },
      },
    ]),
    { type: 'user', uuid: 'typed', message: { role: 'user', content: 'typed in a terminal' } },
  ].map((message) => ({ ...message, session_id: claudeId, parent_tool_use_id: null }))
  sdk.history.set(claudeId, stored as never)
  await window.request('sessions.archive', { sessionId: id })
  vi.spyOn(sessions.deps.outside, 'tail').mockResolvedValue({ uuid: 'typed', outside: true })
  await window.request('sessions.unarchive', { sessionId: id })

  const { entries } = await window.open(id)
  expect(entries.some((entry) => textOf(entry) === 'typed in a terminal')).toBe(true)
  const rebuilt = entries.find(isAnswer)
  expect(rebuilt?.kettu).toBe(true)
  expect(rebuilt?.from?.event).toMatchObject({
    kind: 'inbox_answer',
    inboxId: card,
    answeredAt: item.done!.at,
  })
})
