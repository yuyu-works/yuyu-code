import { rm } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { sessionsFile } from '../storage'
import { startTestHost, type TestPort } from '../testing/harness'
import { tempFolder } from '../testing/temp'

function queueActions(port: TestPort, sessionId: string) {
  return {
    async enqueue(text: string) {
      const { itemId } = await port.request('sessions.queue', {
        sessionId,
        content: [{ type: 'text', text }],
      })
      expect(itemId).not.toBeNull()
      return itemId!
    },
    move: (itemId: string, beforeItemId: string | null) =>
      port.request('sessions.moveQueued', { sessionId, itemId, beforeItemId }),
  }
}

it('broadcasts queue moves and restores the paused order after restart', async ({
  onTestFinished,
}) => {
  const dir = await tempFolder('yuyu-queue-')
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  const host = await startTestHost({ userDataPath: dir })
  onTestFinished(() => host.stop())
  const writer = host.connect()
  const watcher = host.connect({ id: 'phone-1', name: 'Phone' })
  const { id: sessionId } = await writer.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: host.project,
  })
  await writer.open(sessionId)
  await writer.untilStatus(sessionId, 'ready')
  await watcher.open(sessionId)
  await writer.request('sessions.prompt', {
    sessionId,
    content: [{ type: 'text', text: '/cancel' }],
  })
  await writer.untilStatus(sessionId, 'running')
  const { enqueue, move } = queueActions(writer, sessionId)
  const a = await enqueue('a')
  const b = await enqueue('b')
  const c = await enqueue('c')
  const checkOrder = async (ids: string[]) => {
    for (const port of [writer, watcher]) {
      const order = () => port.thread(sessionId).session.queue.map((item) => item.id)
      await expect.poll(order).toEqual(ids)
    }
  }
  await checkOrder([a, b, c])
  expect(await move(c, a)).toEqual({ moved: true })
  await checkOrder([c, a, b])
  expect(await move(c, b)).toEqual({ moved: true })
  await checkOrder([a, c, b])

  await writer.request('sessions.cancel', { sessionId })
  await writer.until(() => writer.thread(sessionId).session.queuePaused)
  expect(await move(a, null)).toEqual({ moved: true })
  await checkOrder([c, b, a])
  expect(writer.thread(sessionId).session.queuePaused).toBe(true)
  const saved = await sessionsFile(dir, () => {}).load()
  const record = saved.sessions.find((s) => s.id === sessionId)
  expect(record?.queue?.map((item) => item.id)).toEqual([c, b, a])
  await host.stop()

  const restarted = await startTestHost({ userDataPath: dir })
  onTestFinished(() => restarted.stop())
  const reopened = restarted.connect()
  const { session } = await reopened.open(sessionId)
  expect(session.queuePaused).toBe(true)
  expect(session.queue.map((item) => item.id)).toEqual([c, b, a])
  await reopened.request('sessions.resumeQueue', { sessionId })
  await reopened.untilEntry(
    sessionId,
    (entry) =>
      entry.kind === 'user' && entry.content[0]?.type === 'text' && entry.content[0].text === 'c',
  )
  expect(await queueActions(reopened, sessionId).move(c, null)).toEqual({ moved: false })
}, 30_000)

it('keeps two devices in sync when both move the same message', async ({ onTestFinished }) => {
  const host = await startTestHost()
  onTestFinished(() => host.stop())
  const phone = host.connect({ id: 'phone-1', name: 'Phone' })
  const laptop = host.connect({ id: 'laptop-1', name: 'Laptop' })
  const { id } = await phone.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: host.project,
  })
  await phone.open(id)
  await phone.untilStatus(id, 'ready')
  await laptop.open(id)
  await phone.request('sessions.prompt', {
    sessionId: id,
    content: [{ type: 'text', text: '/cancel' }],
  })
  await phone.untilStatus(id, 'running')
  const { enqueue, move } = queueActions(phone, id)
  const a = await enqueue('a')
  const b = await enqueue('b')
  const c = await enqueue('c')
  const results = await Promise.all([move(c, a), queueActions(laptop, id).move(c, b)])
  expect(results).toEqual([{ moved: true }, { moved: true }])
  for (const port of [phone, laptop]) {
    const order = () => port.thread(id).session.queue.map((item) => item.id)
    await expect.poll(order).toEqual([a, c, b])
  }
  const saved = await sessionsFile(host.dir, () => {}).load()
  const record = saved.sessions.find((s) => s.id === id)
  expect(record?.queue?.map((item) => item.id)).toEqual([a, c, b])
}, 20_000)

it('ignores stale and redundant moves in a Bot chat', async ({ onTestFinished }) => {
  const host = await startTestHost()
  onTestFinished(() => host.stop())
  const port = host.connect()
  const bot = await port.request('bots.create', {
    name: 'Ops',
    handle: 'ops',
    agentId: 'fake-agent',
    grants: [],
  })
  const { sessionId } = await port.request('bots.sendMain', { botId: bot.id, text: '/cancel' })
  await port.open(sessionId)
  await port.untilStatus(sessionId, 'running')
  const { enqueue, move } = queueActions(port, sessionId)
  const a = await enqueue('a')
  const b = await enqueue('b')
  const removed = await enqueue('removed')
  await port.request('sessions.unqueue', { sessionId, itemId: removed })
  expect(await move(removed, a)).toEqual({ moved: false })
  expect(await move(a, removed)).toEqual({ moved: false })
  expect(await move(a, a)).toEqual({ moved: false })
  expect(await move(a, b)).toEqual({ moved: false })
  expect(await move(b, null)).toEqual({ moved: false })
  expect(await move(b, a)).toEqual({ moved: true })
  await port.until(() => port.thread(sessionId).session.queue[0]?.id === b)
  expect(port.thread(sessionId).session.queue.map((item) => item.id)).toEqual([b, a])
}, 20_000)
