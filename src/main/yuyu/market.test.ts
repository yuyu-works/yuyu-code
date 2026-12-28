import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MarketCall } from '@shared/market-publish'
import { setLocale } from '../i18n'
import type { Fetch } from '../market-api'
import { guardedMarketCall } from './market'

const PUBLISHING: MarketCall[] = [
  { kind: 'publisher' },
  { kind: 'set-publisher', handle: 'someone' },
  {
    kind: 'publish',
    manifest: { slug: 's', name: 'S', kind: 'skill', description: 'd', version: '1.0.0' },
    files: [{ path: 'SKILL.md', data: Buffer.from('hello').toString('base64') }],
  },
  { kind: 'update', id: 'abcdefgh23', change: { visibility: 'unlisted' } },
  { kind: 'withdraw', id: 'abcdefgh23', version: '1.0.0' },
  { kind: 'delete', id: 'abcdefgh23' },
]

const enabled = { name: null, email: 'me@example.test', publishing: true }
const disabled = { ...enabled, publishing: false }
const base = 'https://example.test'

describe('the Marketplace publishing gate', () => {
  afterEach(() => {
    setLocale('en')
  })

  it('refuses unsupported marketplace services and reply cards even with publishing access', async () => {
    const fetch = vi.fn<Fetch>()
    const calls: MarketCall[] = [
      { kind: 'people', call: { do: 'points' } },
      { kind: 'directory', listingKind: 'card' },
      { kind: 'directory', sort: 'tips' },
      {
        kind: 'publish',
        manifest: { slug: 's', name: 'S', kind: 'card', description: 'd', version: '1.0.0' },
        files: [],
      },
    ]
    for (const call of calls) {
      const answer = await guardedMarketCall(call, {
        base,
        fetch,
        revokePublishing: vi.fn(),
        account: () => enabled,
        withToken: (run) => run('t'),
        signedOut: () => false,
      })
      expect(answer).toMatchObject({ error: { code: 'refused' } })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(PUBLISHING)('allows $kind with an explicit grant', async (call) => {
    const listing = {
      id: 'abcdefgh23',
      handle: 'someone',
      slug: 's',
      name: 'S',
      kind: 'skill',
      visibility: 'public',
    }
    const fetch = vi.fn<Fetch>(async () =>
      Response.json({ publisher: { handle: 'someone', since: 'today' }, listing }),
    )
    const answer = await guardedMarketCall(call, {
      base,
      fetch,
      revokePublishing: vi.fn(),
      account: () => enabled,
      withToken: (run) => run('t'),
      signedOut: () => false,
    })
    expect(answer).toHaveProperty('result')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['publishing_disabled', 'forbidden'])('handles a service refusal (%s)', async (code) => {
    const revokePublishing = vi.fn()
    const answer = await guardedMarketCall(
      { kind: 'mine' },
      {
        base,
        account: () => enabled,
        revokePublishing,
        fetch: async () => Response.json({ error: code }, { status: 403 }),
        withToken: (run) => run('t'),
        signedOut: () => false,
      },
    )
    expect(answer).toMatchObject({ error: { code } })
    expect(revokePublishing).toHaveBeenCalledTimes(code === 'publishing_disabled' ? 1 : 0)
  })

  it('checks again after waiting for a token', async () => {
    let account = enabled
    const fetch = vi.fn<Fetch>()
    const answer = await guardedMarketCall(
      { kind: 'delete', id: 'abcdefgh23' },
      {
        base,
        fetch,
        revokePublishing: vi.fn(),
        account: () => account,
        signedOut: () => false,
        withToken: (run) => {
          account = disabled
          return run('t')
        },
      },
    )
    expect(answer).toHaveProperty('error')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('reads the real personal directory only for an enabled account', async () => {
    const mine = { publisher: null, listings: [], storage: { bytes: 12, limit: 1000 } }
    const fetch = vi.fn<Fetch>(async () => Response.json(mine))
    for (const account of [null, disabled, { name: null, email: 'old@example.test' }, enabled]) {
      const answer = await guardedMarketCall(
        { kind: 'mine' },
        {
          base,
          fetch,
          revokePublishing: vi.fn(),
          account: () => account,
          withToken: (run) => run('t'),
          signedOut: () => false,
        },
      )
      expect(answer).toEqual({
        result: account === enabled ? mine : { ...mine, storage: { bytes: 0, limit: 0 } },
      })
    }
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(PUBLISHING)('refuses $kind without reaching the service', async (call) => {
    const fetch = vi.fn<Fetch>()
    const withToken = vi.fn()
    const answer = await guardedMarketCall(call, {
      base,
      revokePublishing: vi.fn(),
      account: () => disabled,
      fetch,
      withToken,
      signedOut: () => false,
    })
    expect(answer).toEqual({
      error: expect.objectContaining({
        code: 'refused',
        message: expect.stringContaining('Publishing is off'),
      }),
    })
    expect(withToken).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('still browses the directory', async () => {
    const fetch = vi.fn<Fetch>(
      async () =>
        new Response(JSON.stringify({ items: [], next: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    const answer = await guardedMarketCall(
      { kind: 'directory' },
      {
        base,
        revokePublishing: vi.fn(),
        account: () => disabled,
        fetch,
        withToken: (run) => run('t'),
        signedOut: () => false,
      },
    )
    expect('result' in answer).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('localizes publishing refusal messages in en and zh-CN', async () => {
    const runRefused = () =>
      guardedMarketCall(
        { kind: 'delete', id: 'abcdefgh23' },
        {
          base,
          revokePublishing: vi.fn(),
          account: () => disabled,
          fetch: vi.fn<Fetch>(),
          withToken: vi.fn(),
          signedOut: () => false,
        },
      )

    setLocale('en')
    expect(await runRefused()).toEqual({
      error: {
        code: 'refused',
        status: null,
        message: 'Publishing is off for this account.',
      },
    })

    setLocale('zh-CN')
    expect(await runRefused()).toEqual({
      error: {
        code: 'refused',
        status: null,
        message: '此账号未开启发布功能。',
      },
    })
  })
})
