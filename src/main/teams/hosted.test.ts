import { expect, it, vi } from 'vitest'
import type { AccountStatus } from '@shared/account'
import { HostedTeams } from './hosted'
import type { TeamManager } from './manager'

function setup(saved: Record<string, boolean> = {}) {
  let status: AccountStatus = { state: 'signed-out', reason: null, failure: null }
  const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    async () => new Response(null, { status: 404 }),
  )
  const manager = {
    stop: vi.fn(),
    accountsChanged: vi.fn(),
    updates: { require: vi.fn(), listRequired: () => false },
  }
  const create = vi.fn(() => manager as unknown as TeamManager)
  const changed = vi.fn()
  const update = vi.fn()
  const hosted = new HostedTeams({
    status: () => status,
    token: () => (status.state === 'signed-in' ? 'cached' : null),
    send,
    changed,
    create,
    origin: 'https://example.org',
    read: () => saved,
    update,
  })
  const login = (id: string) => {
    status = { state: 'signed-in', account: { id } } as AccountStatus
    return hosted.accountChanged()
  }
  return { send, create, manager, changed, hosted, login, update }
}

it('does no discovery, keyring, directory or manager work on a hidden account', async () => {
  const { hosted, send, create, changed, login, update } = setup()
  await hosted.accountChanged()
  await hosted.focus()
  expect(send).not.toHaveBeenCalled()
  expect(() => hosted.require('invite')).toThrow()
  await login('A')
  await hosted.focus()
  await hosted.accountChanged()
  expect(send).toHaveBeenCalledExactlyOnceWith(
    'https://example.org/api/v1/teams',
    expect.objectContaining({ method: 'GET', redirect: 'error' }),
  )
  expect(() => hosted.require()).toThrow()
  expect(() => hosted.require('create')).toThrow()
  expect(create).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()
})

it('allows only the invitation path before membership and retires it on account change', async () => {
  const { hosted, manager, login } = setup()
  await login('A')
  const invite = hosted.require('invite')
  expect(manager.accountsChanged).not.toHaveBeenCalled()
  hosted.joined(invite)
  expect(hosted.require()).toBe(invite)
  expect(() => hosted.require('create')).toThrow()
  await login('B')
  expect(manager.stop).toHaveBeenCalledOnce()
  hosted.joined(invite)
  expect(() => hosted.require()).toThrow()
})

it('starts the workspace only for a grant and reserves creation for the allowlist', async () => {
  const { hosted, send, login, manager } = setup()
  send.mockResolvedValueOnce(Response.json({ teams: [], canCreate: true }))
  await login('A')
  expect(hosted.require('create')).toBe(manager)
  expect(manager.accountsChanged).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledOnce()
})

it('reports a hosted list update without granting access or changing the saved grant', async () => {
  const { hosted, send, login, changed, create, update } = setup()
  send.mockResolvedValueOnce(Response.json({ error: 'client_upgrade_required' }, { status: 426 }))
  await login('A')
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ teamUpdateRequired: true }))
  expect(create).not.toHaveBeenCalled()
  expect(update).not.toHaveBeenCalled()
  expect(() => hosted.require('create')).toThrow()
  await login('B')
  expect(send).toHaveBeenCalledTimes(2)
})

it('keeps the last hosted grant read-only when the first list needs an update', async () => {
  const { hosted, send, login, manager, update } = setup({ A: false })
  send.mockResolvedValueOnce(Response.json({ error: 'client_upgrade_required' }, { status: 426 }))
  await login('A')
  expect(hosted.active).toBe(manager)
  expect(manager.updates.require).toHaveBeenCalledOnce()
  expect(() => hosted.require('create')).toThrow()
  expect(update).not.toHaveBeenCalled()
})

it('keeps an explicit invite alive when discovery returns an update notice', async () => {
  const { hosted, send, login, manager } = setup()
  const reply = Promise.withResolvers<Response>()
  send.mockReturnValueOnce(reply.promise)
  const discovery = login('A')
  const invite = hosted.require('invite')
  reply.resolve(Response.json({ error: 'client_upgrade_required' }, { status: 426 }))
  await discovery
  expect(manager.stop).not.toHaveBeenCalled()
  expect(hosted.active).toBeUndefined()
  hosted.joined(invite)
  expect(hosted.active).toBe(invite)
  expect(manager.updates.require).toHaveBeenCalledOnce()
})

it('does not mistake a gateway response for a hosted team update', async () => {
  const { hosted, send, login, changed, manager } = setup({ A: false })
  send.mockResolvedValueOnce(Response.json(null, { status: 426 }))
  await login('A')
  expect(hosted.active).toBe(manager)
  expect(manager.updates.require).not.toHaveBeenCalled()
  expect(changed.mock.calls[0]?.[0]).not.toHaveProperty('teamUpdateRequired')
})

it('applies a first-list update to invitations opened after discovery', async () => {
  const { hosted, send, login, manager } = setup()
  send.mockResolvedValueOnce(Response.json({ error: 'client_upgrade_required' }, { status: 426 }))
  await login('A')
  hosted.require('invite')
  expect(manager.updates.require).toHaveBeenCalledOnce()
  expect(hosted.active).toBeUndefined()
  expect(() => hosted.require('create')).toThrow()
})

it('discovers membership on the next online account check without a window focus', async () => {
  vi.useFakeTimers()
  try {
    const { hosted, send, login, manager } = setup()
    send.mockRejectedValueOnce(new Error('offline'))
    send.mockResolvedValueOnce(Response.json({ teams: [], canCreate: false }))
    await login('A')
    expect(hosted.active).toBeUndefined()
    await hosted.accountChanged(true)
    await hosted.accountChanged(true)
    expect(send).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(5000)
    expect(hosted.active).toBe(manager)
    expect(send).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

it('coalesces focus during a failed request without polling or retrying after sign-out', async () => {
  vi.useFakeTimers()
  try {
    const { hosted, send, login } = setup()
    send.mockRejectedValue(new Error('timeout'))
    await Promise.all([login('A'), hosted.focus(), hosted.focus()])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(send).toHaveBeenCalledTimes(2)
    await hosted.focus()
    await hosted.focus()
    expect(send).toHaveBeenCalledTimes(3)
    hosted.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(send).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
})
