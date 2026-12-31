import { expect, it, vi } from 'vitest'
import { inspectOrigin, modelPolicy } from './model-policy'
import type { TeamTasksOptions } from './service'

const member = { teamId: 'team', myAccountId: 'a' }
const policy = { modelOrigins: [{ origin: 'https://models.example' }], policyVersion: 1 }

function desk(fetcher: typeof fetch, myRole = 'owner') {
  const account = { accountId: 'a', instanceId: 'i', access: 'open', storageKey: 'key' }
  return {
    teams: {
      snapshot: () => ({
        teams: [{ ...member, instanceId: 'i', myRole }],
        byTeamId: { team: { projects: [{ projectId: 'p' }] } },
      }),
    },
    listAccounts: () => [account],
    resolveTransport: async () => ({ ...account, origin: 'https://office.example', fetcher }),
    changed: vi.fn(),
  } as unknown as TeamTasksOptions
}

it('checks local and link-local addresses, including DNS answers, without connecting', async () => {
  for (const ip of ['127.0.0.1', '169.254.1.3', 'fe80::1', '::1']) {
    expect(await inspectOrigin('https://models.example', async () => [ip])).toMatchObject({
      state: 'local',
    })
  }
  expect(await inspectOrigin('https://[64:ff9b::a01:203]')).toMatchObject({
    state: 'private',
    suggested: ['64:ff9b::a01:203/128', '10.1.2.3/32'],
  })
  expect(await inspectOrigin('https://[fd12::1]')).toMatchObject({ state: 'private' })
  expect(await inspectOrigin('https://[2002:7f00:1::]')).toMatchObject({ state: 'local' })
  expect(await inspectOrigin('https://models.example', async () => ['10.1.2.3'])).toMatchObject({
    state: 'private',
    suggested: ['10.1.2.3/32'],
  })
  expect(
    await inspectOrigin('https://models.example', async () => {
      throw Error()
    }),
  ).toMatchObject({ state: 'unknown' })
})
it('never repeats a write after a lost response, refreshes previews on confirmation', async () => {
  const request = vi
    .fn()
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(Response.json({ ...policy, policyVersion: 2 }))
  const options = desk(request)
  expect(await modelPolicy(options, member, policy)).toMatchObject({
    ok: true,
    data: { policyVersion: 2 },
  })
  expect(request.mock.calls.map(([, init]) => init.method)).toEqual(['PUT', 'GET'])
  expect(JSON.parse(request.mock.calls[0]![1].body)).toEqual(policy)
  expect(options.changed).toHaveBeenCalledWith(
    expect.objectContaining({ projectId: 'p', policyChanged: true }),
  )
})
it('keeps a conflicting server version for review and respects Retry-After', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: 'version_conflict' }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ modelOrigins: [], policyVersion: 4 }))
    .mockResolvedValueOnce(
      Response.json({ error: 'rate_limited' }, { status: 429, headers: { 'Retry-After': '27' } }),
    )
  const options = desk(request)
  expect(await modelPolicy(options, member, policy)).toMatchObject({
    ok: true,
    data: { conflict: true, policyVersion: 4 },
  })
  expect(await modelPolicy(options, member, policy)).toMatchObject({
    ok: false,
    code: 'too_many_requests',
    retryAfterMs: 27000,
  })
})
it('members can read but cannot change policy, and late reads are account bound', async () => {
  const request = vi.fn().mockResolvedValue(Response.json(policy))
  const options = desk(request, 'member')
  expect(await modelPolicy(options, member, policy)).toMatchObject({
    ok: false,
    code: 'not_allowed',
  })
  expect(await modelPolicy(options, { ...member, myAccountId: 'b' })).toMatchObject({
    ok: false,
    code: 'account_changed',
  })
  expect(await modelPolicy(options, member)).toMatchObject({ ok: true, data: policy })
  expect(request).toHaveBeenCalledTimes(1)
})
