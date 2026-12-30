// Run in its own Vitest process on the host modules. The host, its thread service and the
// scripted app-server live in this heap. Only the session index and host caches should grow.
import { setImmediate as tick } from 'node:timers/promises'
import { writeHeapSnapshot } from 'node:v8'
import { it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { FakeAppServer, turn } from '../../src/agent-host/testing/fake-app-server'
import { startTestHost, type TestHost, type TestPort } from '../../src/agent-host/testing/harness'

const turns = 4
const outputBytes = 64 * 1024

function scriptedServer(): FakeAppServer {
  return new FakeAppServer().on('turn/start', ({ threadId }, server) => {
    const turnId = server.nextTurnId()
    setImmediate(() => {
      const at = { threadId, turnId }
      const command = {
        type: 'commandExecution',
        id: `cmd-${turnId}`,
        command: 'npm test',
        cwd: '/project',
        commandActions: [],
      }
      server.notify('turn/started', { threadId, turn: turn(turnId) })
      server.notify('item/started', {
        ...at,
        item: { ...command, status: 'inProgress', aggregatedOutput: null, exitCode: null },
      })
      // A distinct flat string for each turn, as after parsing a JSON line.
      const line = `probe-${threadId}-${turnId} `.padEnd(127, 'x') + '\n'
      const aggregatedOutput = Array(outputBytes / line.length)
        .fill(line)
        .join('')
      server.notify('item/completed', {
        ...at,
        item: { ...command, status: 'completed', aggregatedOutput, exitCode: 0 },
      })
      server.notify('item/completed', {
        ...at,
        item: { type: 'agentMessage', id: `reply-${turnId}`, text: 'Done.', phase: 'final_answer' },
      })
      server.notify('turn/completed', { threadId, turn: turn(turnId, 'completed') })
    })
    return { turn: turn(turnId) }
  })
}

async function exercise(host: TestHost, port: TestPort, server: FakeAppServer): Promise<void> {
  const { id: sessionId } = await port.request('sessions.create', {
    agentId: 'codex',
    projectPath: host.project,
  })
  await port.open(sessionId)
  await port.untilStatus(sessionId, 'ready')
  for (let index = 1; index <= turns; index++) {
    await port.request('sessions.prompt', {
      sessionId,
      content: [{ type: 'text', text: `Run tests ${index}` }],
    })
    await port.until(
      () => port.entries(sessionId).filter((entry) => entry.kind === 'turn_end').length === index,
    )
    await port.untilStatus(sessionId, 'ready')
  }
  const outputs = port
    .entries(sessionId)
    .filter(
      (entry) =>
        entry.kind === 'tool' &&
        entry.content.some(
          (item) => item.type === 'markdown' && item.markdown.length >= outputBytes,
        ),
    )
  if (outputs.length !== turns) {
    throw new Error(`Expected ${turns} full outputs, got ${outputs.length}`)
  }
  await port.request('sessions.show', { sessionIds: [] })
  await port.request('sessions.unwatch', { sessionId })
  await port.request('sessions.close', { sessionId })
  if (!server.sent('thread/unsubscribe').length) throw new Error('Session was not released')
  port.replicas.delete(sessionId)
  port.events.length = server.requests.length = host.sent.length = 0
}

it('measures memory after closing Codex sessions', async () => {
  const snapshot = process.env.MEMORY_SNAPSHOT
  const server = scriptedServer()
  const host = await startTestHost({
    fakeAppServer: server,
    settings: {
      ...DEFAULT_SETTINGS,
      locale: 'en',
      agents: { codex: { enabled: true } },
      initialSetupDone: true,
      defaultAgent: null,
      checkAgentUpdates: false,
      sessionTitles: false,
      promptSuggestions: false,
      continueAfterLimit: false,
      agentPasswords: false,
      lightModel: { mode: 'small' },
      usage: { fromComputer: false },
      downloadService: false,
    },
  })
  try {
    const port = host.connect()
    await port.request('projects.add', { path: host.project })
    for (let closed = 0; closed <= 300; closed++) {
      if (closed) await exercise(host, port, server)
      if (closed % 50 !== 0) continue
      for (let i = 0; i < 3; i++) {
        await tick()
        globalThis.gc!()
      }
      const { heapUsed, external } = process.memoryUsage()
      console.log(JSON.stringify({ closed, heapUsed, external }))
    }
    if (snapshot) writeHeapSnapshot(snapshot)
    if (server.closed) throw new Error('Expected the shared agent to stay connected')
    port.disconnect()
  } finally {
    await host.stop()
  }
}, 180_000)
