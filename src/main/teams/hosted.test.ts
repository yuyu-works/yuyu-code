import { expect, it, vi } from 'vitest'
import type { AccountStatus } from '@shared/account'
import { HostedTeams } from './hosted'
import type { TeamManager } from './manager'

function setup() {
  let status: AccountStatus = { state: 'signed-out', reason: null, failure: null }
  const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    async () => new Response(null, { status: 404 }),
  )
  const manager = { stop: vi.fn(), accountsChanged: vi.fn() }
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
    read: () => ({}),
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
