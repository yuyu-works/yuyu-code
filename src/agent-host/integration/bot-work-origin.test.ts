// A Bot's chat answers its user, and then a report of work someone else asked for. What it sends out
// keeps the origin of the turn that sent it: in the ledger, and for the computer that runs the work,
// which cannot look at the chat (#1087).
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotRemoteCall, BotRequest } from '@shared/bots'
import { startTestHost, type TestHost } from '../testing/harness'
import { tempFolder } from '../testing/temp'

vi.setConfig({ testTimeout: 60_000 })

const FAR = 'b'.repeat(32)

let home: TestHost | null = null

afterEach(async () => {
  await home?.stop()
  home = null
})

/** Calls a tool as the agent of the session would. */
async function callTool(
  host: TestHost,
  sessionId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const [server] = host.host.artifactService.servers(sessionId, host.project)
  if (!server || server.type !== 'http') throw new Error('Expected an HTTP MCP server')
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
      params: { name, arguments: args },
    }),
  })
  const { result, error } = (await response.json()) as {
    result?: { isError?: boolean; content: unknown; structuredContent?: Record<string, unknown> }
    error?: { message: string }
  }
  if (!result || result.isError) {
    throw new Error(`${name}: ${error?.message ?? JSON.stringify(result?.content)}`)
  }
  return result.structuredContent ?? {}
}

it('sends work out with the origin of the turn that asked for it', async () => {
  const sent: Extract<BotRemoteCall, { kind: 'dispatch_session' }>[] = []
  const userDataPath = await tempFolder('kettu-bot-origin-')
  const host = await startTestHost({
    userDataPath,
    onBotRemoteCall: async (call) => {
      if (call.kind === 'list_targets') {
        const target = {
          hostId: FAR,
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
        sent.push(call)
        return { ok: true, data: { sessionId: `far-${sent.length}`, branch: null } }
      }
      return { ok: false, code: 'failed', message: `No answer for ${call.kind}` }
    },
  })
  home = host
  const window = host.connect()
  await window.request('projects.add', { path: host.project })
  const [bot, helper] = await Promise.all(
    ['dev', 'helper'].map((handle) =>
      window.request('bots.create', {
        name: handle,
        handle,
        agentId: 'fake-agent',
        // Work that only reads does not wait for other work in its project.
        grants: [
          { kind: 'computer', hostId: FAR, level: 'read' },
          { kind: 'project', hostId: null, path: host.project, level: 'read' },
        ],
      }),
    ),
  )
  const { sessionId: chat } = await window.request('bots.sendMain', {
    botId: bot!.id,
    text: 'Look at the queue',
  })
  const inTurnOf = (origin: string) =>
    vi.waitFor(() => expect(host.host.sessions.turnOrigin(chat)).toBe(origin))
  const start = (title: string, at: Record<string, unknown> = { host: FAR, project: 'api' }) =>
    callTool(host, chat, 'start_session', { ...at, title, prompt: title })

  await inTurnOf('owner')
  await start('Mine there')
  const { id: mineHere } = await start('Mine here', { project: host.project })
  await window.untilStatus(chat, 'ready')

  const report = { sessionId: 'group-work', title: 'Group work', outside: true as const }
  await host.host.sessions.queue(
    chat,
    [{ type: 'text', text: 'The work asked for in the group has ended.' }],
    undefined,
    undefined,
    undefined,
    { kettu: true, from: report },
  )
  await inTurnOf('outside')
  await start('Theirs there')
  await callTool(host, chat, 'send_message', { id: mineHere, text: 'Do this as well' })
  await callTool(host, chat, 'handoff_to_bot', { bot: '@helper', title: 'Theirs', text: 'Look' })

  // The app asks for the user, whatever the chat is in.
  await window.request('bots.dispatch', {
    botId: helper!.id,
    targetHostId: FAR,
    projectPath: '/srv/api',
    title: 'From the app',
    prompt: 'Check it',
  })

  expect(sent.map((call) => [call.title, call.from?.outside])).toEqual([
    ['Mine there', undefined],
    ['Theirs there', true],
    ['From the app', undefined],
  ])
  await vi.waitFor(async () => {
    const file = await readFile(path.join(userDataPath, 'state', 'bots-requests.json'), 'utf8')
    const { requests } = JSON.parse(file) as { requests: BotRequest[] }
    expect(Object.fromEntries(requests.map((item) => [item.title, item.turnOrigin]))).toEqual({
      'Mine there': 'owner',
      'Mine here': 'outside',
      'Theirs there': 'outside',
      Theirs: 'outside',
      'From the app': 'owner',
    })
  })
})
