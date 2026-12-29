import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { HostMethod, HostParams, HostResult } from '@shared/agent-host'
import { isThreadEntry } from '@shared/thread'
import { startTestHost } from '../testing/harness'
import { createValidators } from '../validate'

// The iOS and Android tests read this file too, and check what they send and decode against it.
// `result` is what this host answers. `olderResult` is what a host without the newer fields sent:
// it is history, so nothing here compares it and a rename must leave it alone.
const FILE = 'apps/ios/Packages/YuyuKit/Tests/YuyuKitTests/Resources/session-contract.json'
const samples = JSON.parse(readFileSync(FILE, 'utf8')) as Record<
  string,
  { params: Record<string, unknown>; result: unknown; computerAppEntry?: Record<string, unknown> }
>

/** Numbers that differ from run to run, as the samples have them; a null in place of one still shows. */
const STEADY: Record<string, number> = {
  createdAt: 1000,
  updatedAt: 2000,
  turnStartedAt: 3000,
  startedAt: 4000,
  at: 5000,
  endedAt: 6000,
  workedMs: 700,
  userTurnAt: 5200,
  lastRequestAt: 5500,
  hostNow: 7000,
  revision: 9,
  seq: 8,
}

/** The answer with this run's ids, folder and numbers replaced by the ones the samples use. */
function steady(value: unknown, names: Map<string, string>, key = ''): unknown {
  if (typeof value === 'string') return names.get(value) ?? value
  if (typeof value === 'number') return STEADY[key] ?? value
  if (Array.isArray(value)) return value.map((item) => steady(item, names))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      names.get(name) ?? name,
      steady(item, names, key === 'askedAt' ? 'startedAt' : name),
    ]),
  )
}

it('takes the requests the phones send, and drops none of their fields', () => {
  const validators = createValidators('darwin')
  for (const [method, { params }] of Object.entries(samples)) {
    expect({ [method]: validators[method as HostMethod](params) }).toEqual({ [method]: params })
  }
})

it('accepts application requests with and without an executable path', () => {
  const entry = samples['sessions.open']!.computerAppEntry!
  expect(entry.appPath).toBeTypeOf('string')
  expect(isThreadEntry(entry)).toBe(true)
  const legacy = { ...entry }
  delete legacy.appPath
  expect(isThreadEntry(legacy)).toBe(true)
  expect(isThreadEntry({ ...entry, appPath: 7 })).toBe(false)
})

it('answers an ordinary session as the phones read it', async () => {
  const host = await startTestHost()
  try {
    const phone = host.connect({ id: 'phone-1', name: 'Phone' })
    const answers: Record<string, unknown> = {}
    const ask = async <M extends HostMethod>(
      method: M,
      params: HostParams<M>,
    ): Promise<HostResult<M>> => {
      const result = await phone.request(method, params)
      // A void result crosses as nothing, which JSON writes as null.
      answers[method] = result ?? null
      return result
    }

    const { id: sessionId } = await phone.request('sessions.create', {
      agentId: 'fake-agent',
      projectPath: host.project,
    })
    await phone.open(sessionId)
    await phone.untilStatus(sessionId, 'ready')
    const content = [{ type: 'text' as const, text: '/permission' }]
    await phone.request('sessions.queue', { sessionId, content })
    await phone.until(() => phone.summary(sessionId)?.permissionCount === 1)
    const { itemId } = await ask('sessions.queue', { sessionId, content })
    const opened = await ask('sessions.open', { sessionId })
    const { session, entries } = opened
    // Both the live patch and the snapshot keep origin evidence on the host.
    const queued = phone.thread(sessionId).session.queue
    expect(queued).toEqual(session.queue)
    expect(queued[0]).toMatchObject({ id: itemId, device: { id: 'phone-1', name: 'Phone' } })
    expect(queued[0]).not.toHaveProperty('source')
    expect(queued[0]).not.toHaveProperty('madeAt')
    // One of each is enough to read.
    session.config.splice(1)
    session.commands.splice(1)
    await ask('sessions.requests', { sessionId })
    const tool = entries.find((entry) => entry.kind === 'tool')
    const requestId = tool!.permission!.requestId
    await ask('permissions.respond', { sessionId, requestId, optionId: 'allow-once' })
    // The queued message goes next and waits for its own answer, until the turn is stopped.
    await phone.until(() => phone.summary(sessionId)?.activity?.entryId.endsWith('-2') === true)
    await phone.until(() => phone.summary(sessionId)?.permissionCount === 1)
    expect(host.host.sessions.workOrigin(sessionId)).toBe('owner')
    await ask('sessions.cancel', { sessionId })
    await phone.until(() => phone.summary(sessionId)?.lastTurn?.reason === 'cancelled')
    await ask('sessions.page', { sessionId, before: 3 })
    await ask('sessions.list', { since: 0 })
    const other = await ask('sessions.create', {
      agentId: 'fake-agent',
      projectPath: host.project,
    })
    const names = new Map<string, string>([
      [sessionId, 'session-1'],
      [session.acpSessionId!, 'acp-1'],
      [other.id, 'session-2'],
      [other.acpSessionId!, 'acp-2'],
      [session.projectPath, '/work/app'],
      [itemId!, 'queued-1'],
      [tool!.id, 'tool-1'],
      [requestId, 'request-1'],
      [opened.epoch!, 'epoch-1'],
    ])
    const results = Object.entries(samples).map(([method, { result }]) => [method, result])
    expect(steady(answers, names)).toEqual(Object.fromEntries(results))
  } finally {
    await host.stop()
  }
})
