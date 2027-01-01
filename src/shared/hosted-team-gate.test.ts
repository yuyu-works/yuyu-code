import { expect, it, vi } from 'vitest'
import { HOSTED_TEAMS, TEAM_INSTANCES, TEAM_TASKS } from './yuyu/features'
import { HostedTeamGate } from './hosted-team-gate'

it('ships hosted teams without company servers or tasks', () => {
  expect(HOSTED_TEAMS).toBe(true)
  expect(TEAM_INSTANCES).toBe(false)
  expect(TEAM_TASKS).toBe(false)
})

function harness() {
  let now = 0
  const cache = new Map<string, boolean>()
  const request = vi.fn(async () => new Response(null, { status: 404 }))
  const changed = vi.fn()
  const gate = new HostedTeamGate({
    request,
    changed,
    now: () => now,
    read: (id) => cache.get(id),
    write: (id, value) => {
      if (value === undefined) cache.delete(id)
      else cache.set(id, value)
    },
  })
  return {
    gate,
    request,
    changed,
    cache,
    advance: (ms: number) => {
      now += ms
    },
  }
}

it('leaves signed-out accounts idle and checks a hidden account only once per half hour', async () => {
  const { gate, request, changed, advance, cache } = harness()
  await gate.account(null)
  await gate.focus()
  expect(request).not.toHaveBeenCalled()
  await gate.account('A')
  await gate.account('A')
  advance(1799999)
  await gate.focus()
  expect(request).toHaveBeenCalledOnce()
  expect(changed).not.toHaveBeenCalled()
  expect(cache.size).toBe(0)
  advance(1)
  request.mockResolvedValueOnce(Response.json({ teams: [], canCreate: true }))
  await gate.focus()
  expect(gate.access).toEqual({ accountId: 'A', canCreate: true })
  advance(1800000)
  await gate.focus()
  expect(gate.access).toBeNull()
  expect(cache.size).toBe(0)
})

it.each([true, false, undefined])(
  'only an explicit grant permits creation (%s)',
  async (canCreate) => {
    const { gate, request, cache } = harness()
    request.mockResolvedValueOnce(Response.json({ teams: [], canCreate }))
    await gate.account('A')
    expect(gate.access?.canCreate).toBe(canCreate === true)
    await gate.account(null)
    expect(gate.access).toBeNull()
    request.mockRejectedValueOnce(new Error('offline'))
    await gate.account('B')
    expect(gate.access).toBeNull()
    request.mockResolvedValueOnce(new Response(null, { status: 503 }))
    await gate.account('A')
    expect(gate.access?.canCreate).toBe(canCreate === true)
    expect(cache.size).toBe(1)
  },
)

it('ignores a late account reply and allows a colleague after accepting an invitation', async () => {
  const { gate, request } = harness()
  const pending = Promise.withResolvers<Response>()
  request.mockReturnValueOnce(pending.promise)
  const old = gate.account('A')
  await gate.account('B')
  pending.resolve(Response.json({ teams: [], canCreate: true }))
  await old
  expect(gate.access).toBeNull()
  gate.joined('B')
  expect(gate.access).toEqual({ accountId: 'B', canCreate: false })
})

it('backs off transient discovery failures and starts the long cooldown only on a reply', async () => {
  const { gate, request, advance } = harness()
  request
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ teams: [], canCreate: false }))
  await gate.account('A')
  await gate.focus()
  expect(request).toHaveBeenCalledOnce()
  advance(5000)
  await gate.focus()
  expect(request).toHaveBeenCalledTimes(2)
  advance(5000)
  await gate.focus()
  expect(request).toHaveBeenCalledTimes(2)
  advance(5000)
  await gate.focus()
  expect(gate.access).toEqual({ accountId: 'A', canCreate: false })
  advance(1799999)
  await gate.focus()
  expect(request).toHaveBeenCalledTimes(3)
})

it('stays paused for an explicit upgrade after a temporary outage', async () => {
  const { gate, request, advance } = harness()
  request.mockRejectedValueOnce(new Error('timeout'))
  request.mockResolvedValueOnce(
    Response.json({ error: 'client_upgrade_required' }, { status: 426 }),
  )
  await gate.account('A')
  advance(5000)
  await gate.focus()
  expect(gate.updateRequired).toBe(true)
  advance(3600000)
  await gate.focus()
  expect(request).toHaveBeenCalledTimes(2)
})
