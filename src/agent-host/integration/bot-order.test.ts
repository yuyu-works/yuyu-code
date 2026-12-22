import { readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
import { startTestHost, type TestPort } from '../testing/harness'
import { tempFolder } from '../testing/temp'

const orderOf = async (port: TestPort) => (await port.request('bots.list', undefined)).order

/** Creates Bots one at a time, since those made in the same millisecond have no oldest. */
async function createBots(port: TestPort, count: number): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const { id } = await port.request('bots.create', {
      name: `Bot ${i}`,
      handle: `bot-${i}`,
      agentId: 'fake-agent',
      grants: [],
    })
    ids.push(id)
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  return ids
}

it('gives every client the order one of them set, and keeps it', async ({ onTestFinished }) => {
  const dir = await tempFolder('yuyu-bot-order-')
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  const host = await startTestHost({ userDataPath: dir })
  onTestFinished(() => host.stop())
  const window = host.connect()
  const phone = host.connect({ id: 'phone-1', name: 'Phone' })
  const [a, b, c, d] = (await createBots(window, 4)) as [string, string, string, string]
  expect(await orderOf(phone)).toEqual([])

  // The phone lists all but `b`, which keeps its place.
  const moved = { order: [d, b, a, c] }
  expect(await phone.request('bots.setOrder', { order: [d, a, c] })).toEqual(moved)
  for (const port of [window, phone]) {
    await expect.poll(() => port.events).toContainEqual({ type: 'bot.orderChanged', ...moved })
    expect(await orderOf(port)).toEqual(moved.order)
  }

  // Both at once: neither move is lost.
  await Promise.all([
    window.request('bots.setOrder', { order: [b, d] }),
    phone.request('bots.setOrder', { order: [c, a] }),
  ])
  expect(await orderOf(window)).toEqual([b, d, c, a])

  await window.request('bots.delete', { botId: d })
  expect(await orderOf(phone)).toEqual([b, c, a])
  await host.stop()

  const restarted = await startTestHost({ userDataPath: dir })
  onTestFinished(() => restarted.stop())
  expect(await orderOf(restarted.connect())).toEqual([b, c, a])
}, 30_000)

it('takes the order a device kept only when it has none and knows it', async ({
  onTestFinished,
}) => {
  const dir = await tempFolder('yuyu-bot-order-')
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  const host = await startTestHost({ userDataPath: dir })
  onTestFinished(() => host.stop())
  const window = host.connect()
  const phone = host.connect({ id: 'phone-1', name: 'Phone' })
  const [a, b, c] = (await createBots(window, 3)) as [string, string, string]

  // Bots of another computer say nothing of this one's.
  const none = await phone.request('bots.setOrder', { order: ['bot-aabbcc112233'], ifUnset: true })
  expect(none).toEqual({ order: [] })
  const first = await window.request('bots.setOrder', { order: [c, a, b], ifUnset: true })
  expect(first).toEqual({ order: [c, a, b] })
  const second = await phone.request('bots.setOrder', { order: [b, c, a], ifUnset: true })
  expect(second).toEqual({ order: [c, a, b] })
  await host.stop()

  const file = path.join(dir, 'state', 'bots-order.json')
  await writeFile(file, '{"version":1,"order":')
  const restarted = await startTestHost({ userDataPath: dir })
  onTestFinished(() => restarted.stop())
  const reopened = restarted.connect()
  const kept = await reopened.request('bots.setOrder', { order: [b, c, a], ifUnset: true })
  expect(kept).toEqual({ order: [] })
  expect(await readFile(file, 'utf8')).toBe('{"version":1,"order":')
  // The user's own move still counts.
  const own = await reopened.request('bots.setOrder', { order: [b, a, c] })
  expect(own).toEqual({ order: [b, a, c] })
}, 30_000)
