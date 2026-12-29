// Shared-list compatibility covers saved, synced IDs from gateways that vary /v1/models
// by anthropic-version. A listing alone never verifies an inference route.
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { routedModel } from '@shared/agent-providers'
import { offeredProviderModels, type ProviderEndpoints } from '@shared/providers'
import { sameEarlierProvider } from '../sessions/provider-line'
import { resolveRequiredProviderRoute } from './adapters'
import { resolveBindingContextWindow } from './binding-window'
import { ProviderLibrary } from './library'
import { createHostProviderLibraryPort } from './port'
import { fetchProviderModels, testProviderConnection } from './probe'

const ids = (from: number, to: number): string[] =>
  Array.from({ length: to - from }, (_, index) => `claude-made-up-${from + index}`)

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const page = (list: string[], more = false): Response =>
  json({ data: list.map((id) => ({ id })), has_more: more, last_id: list.at(-1) ?? null })

/** A made-up service: answers a GET by its query and keeps what it was asked. */
function service(answer: (query: URLSearchParams, asked: number, signal: AbortSignal) => unknown) {
  const urls: string[] = []
  const fetch = (async (input: unknown, init?: RequestInit) => {
    if (init?.method !== 'GET') return json({ error: { message: 'messages: required' } }, 400)
    urls.push(String(input))
    return answer(new URL(String(input)).searchParams, urls.length, init.signal!)
  }) as never
  return { urls, fetch }
}

const ANTHROPIC: ProviderEndpoints = { anthropic: 'https://models.example.com' }
const GEMINI: ProviderEndpoints = { gemini: 'https://gemini.example.com' }
const SHARED = { anthropic: 'https://catalog.invalid', chat: 'https://catalog.invalid/v1' }

const list = (endpoints: ProviderEndpoints, fetch: never, timeoutMs?: number) =>
  fetchProviderModels({
    endpoints,
    authKind: 'x-api-key',
    apiKey: 'made-up-key',
    fetch,
    ...(timeoutMs ? { timeoutMs } : {}),
  })

it('keeps the levels it knows of a list with others (#11973)', async () => {
  const levels = [['low', 'max', 'ultra', 'persistent'], ['low', 'turbo'], ['turbo'], []]
  const { fetch } = service(() =>
    json({ data: levels.map((listed, i) => ({ id: `made-up-${i}`, reasoning_levels: listed })) }),
  )
  const { models } = await list(ANTHROPIC, fetch)
  expect(models.map((model) => model.reasoningLevels)).toEqual([levels[0], ['low'], undefined, []])
})

describe('Anthropic model lists', () => {
  it('asks for the largest page and follows the cursor to the end', async () => {
    const { urls, fetch } = service((query) =>
      query.get('after_id') ? page(ids(20, 25)) : page(ids(0, 20), true),
    )
    const result = await list(ANTHROPIC, fetch)
    expect(result.models.map((model) => model.id)).toEqual(ids(0, 25))
    expect(result.modelsComplete).toBe(true)
    expect(urls).toEqual([
      'https://models.example.com/v1/models?limit=1000',
      'https://models.example.com/v1/models?limit=1000&after_id=claude-made-up-19',
    ])
  })

  it('keeps the limit and query of the address', async () => {
    const { urls, fetch } = service(() => page(ids(0, 2)))
    await list({ anthropic: 'https://models.example.com?limit=5&team=a%2Fb' }, fetch)
    expect(urls).toEqual(['https://models.example.com/v1/models?limit=5&team=a%2Fb'])
  })

  it.each([
    ['a page that fails', () => json({ error: 'busy' }, 503)],
    ['a page refused', () => json({ error: 'slow down' }, 429)],
    ['a page that is no list', () => json({ ok: true })],
    ['a page that cannot be reached', () => Promise.reject(new Error('connection reset'))],
    ['the first page again', () => page(ids(0, 20))],
    ['the first page and cursor again', () => page(ids(0, 20), true)],
  ])('is incomplete after %s, with what was read', async (_, second) => {
    const { urls, fetch } = service((query) =>
      query.get('after_id') ? second() : page(ids(0, 20), true),
    )
    const result = await list(ANTHROPIC, fetch)
    expect(result.outcome).toBe('ok')
    expect(result.models.map((model) => model.id)).toEqual(ids(0, 20))
    expect(result.modelsComplete).toBe(false)
    expect(urls).toHaveLength(2)
  })

  it('is incomplete when more is said to follow without a cursor', async () => {
    const { fetch } = service(() => json({ data: [{ id: 'claude-made-up-0' }], has_more: true }))
    expect((await list(ANTHROPIC, fetch)).modelsComplete).toBe(false)
  })

  it('stops after 20 pages', async () => {
    const { urls, fetch } = service((_, asked) => page(ids(asked, asked + 1), true))
    const result = await list(ANTHROPIC, fetch)
    expect(urls).toHaveLength(20)
    expect(result.models).toHaveLength(20)
    expect(result.modelsComplete).toBe(false)
  })

  it('takes a 20th page that is the last', async () => {
    const { fetch } = service((_, asked) => page(ids(asked, asked + 1), asked < 20))
    expect((await list(ANTHROPIC, fetch)).modelsComplete).toBe(true)
  })

  it('gives all pages together the time of one', async () => {
    const signals = new Set<AbortSignal>()
    const { fetch } = service((query, _, signal) => {
      signals.add(signal)
      if (!query.get('after_id')) return page(ids(0, 20), true)
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason as Error))
      })
    })
    const result = await list(ANTHROPIC, fetch, 50)
    expect(signals.size).toBe(1)
    expect(result.models).toHaveLength(20)
    expect(result.modelsComplete).toBe(false)
  })

  it('asks a service that refuses the limit again without it, as incomplete', async () => {
    const { urls, fetch } = service((query) =>
      query.has('limit') ? json({ error: 'unknown parameter: limit' }, 400) : page(ids(0, 3)),
    )
    const result = await list(ANTHROPIC, fetch)
    expect(result.outcome).toBe('ok')
    expect(result.models).toHaveLength(3)
    expect(result.modelsComplete).toBe(false)
    expect(urls.at(-1)).toBe('https://models.example.com/v1/models')
  })

  it('keeps an outage from passing for a service without a list', async () => {
    const { fetch } = service((query) =>
      query.has('limit') ? json({ error: 'busy' }, 503) : json({}, 404),
    )
    const result = await list({ ...ANTHROPIC, chat: 'https://chat.example.com/v1' }, ((
      input: unknown,
      init: RequestInit,
    ) =>
      String(input).startsWith('https://chat.')
        ? Promise.resolve(page(ids(0, 1)))
        : (fetch as typeof globalThis.fetch)(String(input), init)) as never)
    expect(result.outcome).toBe('ok')
    expect(result.modelsComplete).toBe(false)
  })

  it('does not ask again after a refused key', async () => {
    const { urls, fetch } = service(() => json({ error: 'invalid api key' }, 401))
    expect((await list(ANTHROPIC, fetch)).outcome).toBe('auth_error')
    expect(urls).toHaveLength(1)
  })

  it('tells a connection test of an incomplete list', async () => {
    const { fetch } = service((query) =>
      query.get('after_id') ? json({}, 500) : page(ids(0, 20), true),
    )
    const result = await testProviderConnection({
      endpoints: ANTHROPIC,
      authKind: 'x-api-key',
      apiKey: 'made-up-key',
      fetch,
    })
    expect(result.outcome).toBe('ok')
    expect(result.modelsComplete).toBe(false)
  })
})

describe('Gemini model lists', () => {
  const models = (list: string[], next?: string) =>
    json({
      models: list.map((id) => ({ name: `models/${id}` })),
      ...(next ? { nextPageToken: next } : {}),
    })

  it('follows nextPageToken, past an empty page', async () => {
    const { urls, fetch } = service((query) => {
      const token = query.get('pageToken')
      if (!token) return models(['gemini-a'], 'two/2')
      return token === 'two/2' ? json({ nextPageToken: 'three' }) : models(['gemini-b'])
    })
    const result = await list(GEMINI, fetch)
    expect(result.models.map((model) => model.id)).toEqual(['gemini-a', 'gemini-b'])
    expect(result.modelsComplete).toBe(true)
    expect(urls[1]).toMatch(/\?pageSize=1000&pageToken=two%2F2$/)
  })

  it('is incomplete when a token comes back', async () => {
    const { urls, fetch } = service((query) =>
      models([query.get('pageToken') ? 'gemini-b' : 'gemini-a'], 'same'),
    )
    const result = await list(GEMINI, fetch)
    expect(result.models).toHaveLength(2)
    expect(result.modelsComplete).toBe(false)
    expect(urls).toHaveLength(2)
  })
})

describe('OpenAI model lists', () => {
  it.each([
    ['has_more', { has_more: true, last_id: 'gpt-a' }],
    ['nextPageToken', { nextPageToken: 'two' }],
  ])('is incomplete when %s says more follows', async (_, mark) => {
    const { urls, fetch } = service(() => json({ data: [{ id: 'gpt-a' }], ...mark }))
    const endpoints = { chat: 'https://chat.example.com/v1' }
    const result = await list(endpoints, fetch)
    expect(result.modelsComplete).toBe(false)
    expect(urls).toEqual(['https://chat.example.com/v1/models'])
    const detected = await testProviderConnection({
      baseUrl: 'https://chat.example.com',
      authKind: 'bearer',
      apiKey: 'made-up-key',
      fetch,
    })
    expect(detected.outcome).toBe('ok')
    expect(detected.modelsComplete).toBe(false)
  })
})

describe('shared model lists', () => {
  it('completes shared pages without taking a saved ID from an unfinished list', async () => {
    const responses = 'https://second.invalid/v1'
    for (const probe of [testProviderConnection, fetchProviderModels]) {
      let partial = true
      const fetch: typeof globalThis.fetch = async (input, init) => {
        if (init?.method === 'POST') return json({ error: { message: 'missing messages' } }, 400)
        if (String(input).startsWith(responses)) {
          return partial ? page(['other'], true) : page(['other', 'model-x'])
        }
        if (!new URL(String(input)).searchParams.has('after_id')) return page(['model-a'], true)
        return json({
          data: [{ id: 'model-x', protocols: ['anthropic'] }, { id: 'model-b' }],
        })
      }
      const options = {
        endpoints: { ...SHARED, responses },
        authKind: 'bearer',
        apiKey: 'made-up-key',
        preferredModels: [{ id: 'model-x', source: 'synced' }],
        sharedList: {},
        fetch,
      } as const
      const first = await probe(options)
      expect(first.modelsComplete).toBe(false)
      expect(first.models.map((model) => model.id)).toEqual(['model-a', 'other', 'model-b'])
      expect(options.sharedList).toEqual({})

      partial = false
      const complete = await probe(options)
      expect(complete.modelsComplete).toBe(true)
      expect(complete.models.map((model) => model.id)).toEqual([
        'model-a',
        'other',
        'model-x',
        'model-b',
      ])
      expect(complete.models.find((model) => model.id === 'model-x')?.protocols).toBeUndefined()
    }
  })

  it('skips the alias lookup when another plain list has the saved ID', async () => {
    const { fetch, urls } = service((query) => {
      if (query.has('limit')) return json({}, 429)
      return page([query.has('pageSize') ? 'gemini-saved' : 'model-real'])
    })
    const options = {
      endpoints: { ...SHARED, ...GEMINI },
      authKind: 'bearer',
      apiKey: 'made-up-key',
      preferredModels: [{ id: 'gemini-saved', source: 'synced' }],
      fetch,
    } as const
    for (const probe of [testProviderConnection, fetchProviderModels]) {
      const result = await probe(options)
      expect(result.modelsComplete).toBe(true)
      expect(urls.splice(0)).toHaveLength(2)
    }
  })

  it('does not widen the protocols of saved aliases or match them by name', async () => {
    const { fetch } = service((query) =>
      query.has('limit')
        ? json({
            data: [
              { id: 'limited', protocols: ['anthropic', 'chat'] },
              { id: 'incompatible', protocols: ['anthropic'] },
              { id: 'other', display_name: 'retired' },
            ],
          })
        : page(['model-real']),
    )
    const result = await fetchProviderModels({
      endpoints: SHARED,
      authKind: 'bearer',
      apiKey: 'made-up-key',
      preferredModels: [
        { id: 'limited', source: 'synced', protocols: ['anthropic'] },
        { id: 'incompatible', source: 'synced', protocols: ['chat'] },
        { id: 'retired', source: 'synced' },
      ],
      fetch,
    })
    expect(result.models).toMatchObject([
      { id: 'model-real' },
      { id: 'limited', protocols: ['anthropic'] },
    ])
    expect(result.protocols).toBeUndefined()
  })

  it('leaves saved aliases unverified when the old listing is rate limited', async () => {
    const { fetch } = service((query) =>
      query.has('limit') ? json({}, 429) : page(['model-real']),
    )
    const result = await fetchProviderModels({
      endpoints: SHARED,
      authKind: 'bearer',
      apiKey: 'made-up-key',
      preferredModels: [{ id: 'model-alias', source: 'synced' }],
      fetch,
    })
    expect(result.modelsComplete).toBe(false)
    expect(result.models.map((model) => model.id)).toEqual(['model-real'])
  })

  it('does not confirm saved aliases from a refused or unrelated listing', async () => {
    const { fetch, urls } = service((query) =>
      query.has('limit')
        ? json({ error: { code: 'unsupported_country_region_territory' } }, 403)
        : page(['model-real']),
    )
    const options = {
      endpoints: SHARED,
      authKind: 'bearer',
      apiKey: 'made-up-key',
      preferredModels: [{ id: 'model-alias', enabled: true, source: 'synced' }],
      fetch,
    } as const
    const result = await fetchProviderModels(options)
    expect(result.models.map((model) => model.id)).toEqual(['model-real'])
    expect(result.protocols?.anthropic?.status).not.toBe('ok')
    expect(urls.splice(0)).toEqual([
      'https://catalog.invalid/v1/models',
      'https://catalog.invalid/v1/models?limit=1000',
    ])
    await fetchProviderModels({ ...options, endpoints: { chat: SHARED.chat } })
    expect(urls).toEqual(['https://catalog.invalid/v1/models'])
  })

  it.each(['refused', 'partial'])('pages through Anthropic when chat is %s', async (reason) => {
    const { urls, fetch } = service((query) => {
      if (query.has('after_id')) return page(['model-b'])
      if (query.has('limit') || reason === 'partial') return page(['model-a'], true)
      return json({ error: 'version required' }, 403)
    })
    const options = { endpoints: SHARED, authKind: 'bearer', apiKey: 'made-up-key', fetch } as const
    for (const probe of [testProviderConnection, fetchProviderModels]) {
      const result = await probe(options)
      expect(result.models.map((model) => model.id)).toEqual(['model-a', 'model-b'])
      expect(result.modelsComplete).toBe(true)
      expect(urls.splice(0)).toEqual([
        'https://catalog.invalid/v1/models',
        'https://catalog.invalid/v1/models?limit=1000',
        'https://catalog.invalid/v1/models?limit=1000&after_id=model-a',
      ])
    }
  })

  it('keeps a partial list when paging would replace its IDs with aliases', async () => {
    const { fetch } = service((query) =>
      query.has('limit') ? page(['model-alias']) : page(['model-real'], true),
    )
    const result = await list(SHARED, fetch)
    expect(result.models.map((model) => model.id)).toEqual(['model-real'])
    expect(result.modelsComplete).toBe(false)
  })

  it.each([
    [403, 'unsupported_country_region_territory', 'error', 'region_blocked'],
    [403, 'permission_denied', 'auth_error', 'auth_forbidden'],
    [403, 'insufficient_quota', 'error', 'insufficient_balance'],
    [401, 'invalid_api_key', 'auth_error', 'auth_invalid'],
    [401, 'unsupported_country_region_territory', 'auth_error', 'auth_invalid'],
  ] as const)('classifies a %i %s on both paths', async (status, code, outcome, errorKind) => {
    const apiKey = 'made-up-secret-for-redaction'
    const fetch = async () => json({ error: { code, message: `Refused ${apiKey}` } }, status)
    const options = { endpoints: SHARED, authKind: 'bearer', apiKey, fetch } as const
    for (const probe of [testProviderConnection, fetchProviderModels]) {
      const result = await probe(options)
      expect(result).toMatchObject({ outcome, errorKind, httpStatus: status })
      expect(result.message).toContain(code)
      expect(JSON.stringify(result)).not.toContain(apiKey)
    }
  })

  it.each([
    ['Service unavailable in your region', 'region_blocked'],
    ['您所在的地区暂不支持使用本服务', 'region_blocked'],
    ['Model is not available in region us-central1', 'auth_forbidden'],
  ])('handles a 403 during address detection: %s', async (message, errorKind) => {
    const result = await testProviderConnection({
      baseUrl: SHARED.chat,
      apiKey: 'made-up-key',
      authKind: 'bearer',
      fetch: async () => json({ error: { message } }, 403),
    })
    expect(result.errorKind).toBe(errorKind)
    expect(result.protocols?.chat?.errorKind).toBe(errorKind)
  })
})

describe('a model list that Anthropic shares with another protocol', () => {
  const SHARED: ProviderEndpoints = {
    anthropic: 'https://models.example.com',
    chat: 'https://models.example.com/v1',
  }

  it('is asked as Anthropic only when the other one fails', async () => {
    const { urls, fetch } = service((query) =>
      query.has('limit') ? page(ids(0, 2)) : json({ error: 'version required' }, 400),
    )
    const result = await list(SHARED, fetch)
    expect(result.models.map((model) => model.id)).toEqual(ids(0, 2))
    expect(result.modelsComplete).toBe(true)
    expect(urls).toEqual([
      'https://models.example.com/v1/models',
      'https://models.example.com/v1/models?limit=1000',
    ])
  })

  it('is read to the end as Anthropic when the other one gets a part', async () => {
    const { fetch } = service((query) =>
      query.has('limit') ? page(ids(0, 25)) : page(ids(0, 20), true),
    )
    const result = await list(SHARED, fetch)
    expect(result.models.map((model) => model.id)).toEqual(ids(0, 25))
    expect(result.modelsComplete).toBe(true)
  })

  it('is read to the end by connection test on shared endpoints and single-baseUrl detection (#12209)', async () => {
    const pagedFetch = (anthropicSupported: boolean) => {
      const getUrls: string[] = []
      const fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input)
        if (init?.method !== 'GET') {
          if (url.endsWith('/v1/messages') && !anthropicSupported) {
            return json({ error: { message: 'not found' } }, 404)
          }
          return json({ error: { message: 'messages: required' } }, 400)
        }
        const query = new URL(url).searchParams
        // yuyu: the Codex catalog is independent of pagination on the plain listing.
        if (query.has('client_version')) {
          return json({
            models: [
              {
                slug: ids(0, 1)[0],
                context_window: 64000,
                supported_reasoning_levels: [{ effort: 'high' }],
              },
            ],
          })
        }
        getUrls.push(url)
        return query.has('limit') ? page(ids(0, 25)) : page(ids(0, 20), true)
      }) as never
      return { getUrls, fetch }
    }

    const configured = pagedFetch(true)
    const tested = await testProviderConnection({
      endpoints: SHARED,
      authKind: 'bearer',
      apiKey: 'made-up-key',
      fetch: configured.fetch,
    })
    expect(tested.outcome).toBe('ok')
    expect(tested.models.map((model) => model.id)).toEqual(ids(0, 25))
    expect(tested.modelsComplete).toBe(true)

    const detected = pagedFetch(true)
    const singleOk = await testProviderConnection({
      baseUrl: 'https://models.example.com',
      authKind: 'bearer',
      apiKey: 'made-up-key',
      fetch: detected.fetch,
    })
    expect(singleOk.outcome).toBe('ok')
    expect(singleOk.models[0]).toMatchObject({ contextWindow: 64000, reasoningLevels: ['high'] })
    expect(singleOk.models.map((model) => model.id)).toEqual(ids(0, 25))
    expect(singleOk.modelsComplete).toBe(true)
    expect(detected.getUrls).toEqual([
      'https://models.example.com/v1/models',
      'https://models.example.com/v1/models?limit=1000',
    ])

    // When Anthropic inference is unavailable, single-baseUrl detection does not follow up as Anthropic.
    const chatOnly = pagedFetch(false)
    const singleChatOnly = await testProviderConnection({
      baseUrl: 'https://models.example.com',
      authKind: 'bearer',
      apiKey: 'made-up-key',
      fetch: chatOnly.fetch,
    })
    expect(singleChatOnly.outcome).toBe('ok')
    expect(singleChatOnly.models[0]).toMatchObject({
      contextWindow: 64000,
      reasoningLevels: ['high'],
    })
    expect(singleChatOnly.models.map((model) => model.id)).toEqual(ids(0, 20))
    expect(singleChatOnly.modelsComplete).toBe(false)
    expect(chatOnly.getUrls).toEqual(['https://models.example.com/v1/models'])
  })
})

describe('a gateway that disguises ids to Anthropic clients', () => {
  const disguise = (id: string) => `claude-fable-5-dd-${[...id].reverse().join('')}`
  const answer = (plain: string[]) =>
    (async (_input: unknown, init?: RequestInit) =>
      page(
        new Headers(init?.headers).has('anthropic-version')
          ? ['claude-opus-5-6', 'claude-fable-5-dd-o4-tpg']
          : plain,
      )) as never

  it('is asked for the real ones where it has only an Anthropic address', async () => {
    const result = await list(ANTHROPIC, answer(['claude-opus-5-6', 'gpt-4o']))
    expect(result.models.map((model) => model.id)).toEqual(['claude-opus-5-6', 'gpt-4o'])
    expect(result.modelsComplete).toBe(true)
  })

  it('keeps an id that a relay knows by no other name', async () => {
    const ids = ['claude-opus-5-6', 'claude-fable-5-dd-o4-tpg']
    const result = await list(ANTHROPIC, answer(ids))
    expect(result.models.map((model) => model.id)).toEqual(ids)
  })

  it('resolves all real ids on a paged shared list when plain paging works (#12216)', async () => {
    const SHARED: ProviderEndpoints = {
      anthropic: 'https://paged-disguise.example.com',
      chat: 'https://paged-disguise.example.com/v1',
    }
    const real = ['claude-opus-5-6', ...Array.from({ length: 24 }, (_, i) => `gpt-model-${i}`)]
    const disguised = ['claude-opus-5-6', ...real.slice(1).map(disguise)]
    const fetch = (async (input: unknown, init?: RequestInit) => {
      if (init?.method !== 'GET') return json({ error: { message: 'messages: required' } }, 400)
      const url = new URL(String(input))
      const asAnthropic = new Headers(init.headers).has('anthropic-version')
      const source = asAnthropic ? disguised : real
      if (url.searchParams.has('limit')) {
        const after = url.searchParams.get('after_id')
        const start = after ? source.indexOf(after) + 1 : 0
        return page(source.slice(start), false)
      }
      return page(source.slice(0, 20), true)
    }) as never

    const refreshed = await list(SHARED, fetch)
    expect(refreshed.models.map((model) => model.id)).toEqual(real)
    expect(refreshed.modelsComplete).toBe(true)

    const tested = await testProviderConnection({
      endpoints: SHARED,
      authKind: 'bearer',
      apiKey: 'made-up-key',
      fetch,
    })
    expect(tested.models.map((model) => model.id)).toEqual(real)
    expect(tested.modelsComplete).toBe(true)

    const single = await testProviderConnection({
      baseUrl: 'https://paged-disguise.example.com',
      authKind: 'bearer',
      apiKey: 'made-up-key',
      fetch,
    })
    expect(single.models.map((model) => model.id)).toEqual(real)
    expect(single.modelsComplete).toBe(true)
  })

  it('never leaks disguised ids or marks complete when plain follow-up is truncated or fails (#12216)', async () => {
    const SHARED: ProviderEndpoints = {
      anthropic: 'https://truncated-plain.example.com',
      chat: 'https://truncated-plain.example.com/v1',
    }
    const real = ['claude-opus-5-6', ...Array.from({ length: 24 }, (_, i) => `gpt-model-${i}`)]
    const disguised = ['claude-opus-5-6', ...real.slice(1).map(disguise)]

    // Case 1: Plain listing ignores pagination and only ever returns page 1.
    const truncatedFetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.method !== 'GET') return json({ error: { message: 'messages: required' } }, 400)
      const asAnthropic = new Headers(init.headers).has('anthropic-version')
      return asAnthropic ? page(disguised, false) : page(real.slice(0, 20), true)
    }) as never

    const truncated = await list(SHARED, truncatedFetch)
    expect(truncated.models.map((model) => model.id)).toEqual(real.slice(0, 20))
    expect(truncated.models.some((model) => model.id.startsWith('claude-fable-5-dd-'))).toBe(false)
    expect(truncated.modelsComplete).toBe(false)

    // Case 2: Plain follow-up fails transiently (HTTP 503).
    const failedPlainFetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.method !== 'GET') return json({ error: { message: 'messages: required' } }, 400)
      const asAnthropic = new Headers(init.headers).has('anthropic-version')
      return asAnthropic
        ? page(['claude-opus-5-6', disguise('gpt-4o')], false)
        : json({ error: 'busy' }, 503)
    }) as never

    const failedPlain = await list(ANTHROPIC, failedPlainFetch)
    expect(failedPlain.outcome).toBe('ok')
    expect(failedPlain.models.map((model) => model.id)).toEqual(['claude-opus-5-6'])
    expect(failedPlain.modelsComplete).toBe(false)
  })
})

describe('stored models', () => {
  let dir: string | null = null
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
    dir = null
  })

  it.each([
    ['an empty remote list', SHARED, []],
    ['a local gateway', { anthropic: 'http://localhost', chat: 'http://localhost/v1' }, ['real']],
  ] as const)(
    'flags a retired alias on %s without keeping it available',
    async (_, endpoints, plain) => {
      dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-model-pages-'))
      const { fetch } = service((query) => (query.has('limit') ? page([]) : page([...plain])))
      const library = new ProviderLibrary({
        userDataPath: dir,
        saveSecretKey: async () => {},
        fetch,
      })
      await library.load()
      const { id } = await library.create({
        name: 'Catalog',
        endpoints,
        apiKey: 'made-up-key',
        models: [
          { id: 'retired', enabled: true, source: 'synced', price: null, contextWindow: null },
        ],
      })
      await library.refreshModels({ providerIds: [id], force: true })
      const provider = library.get(id)!
      expect(provider.models.find((model) => model.id === 'retired')).toMatchObject({
        enabled: true,
        missingUpstream: true,
      })
      expect(offeredProviderModels(provider).map((model) => model.id)).toEqual(plain)
    },
  )

  it('keeps the saved Responses route when the first refresh after restart lacks a page', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-model-pages-'))
    const responses = 'https://second.invalid/v1'
    let partial = true
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (init?.method === 'POST') return json({ error: { message: 'missing messages' } }, 400)
      if (String(input).startsWith(responses)) {
        return partial ? page(['other'], true) : page(['other', 'model-x'])
      }
      if (!new Headers(init?.headers).has('anthropic-version')) return page(['model-real'])
      return json({
        data: [
          { id: 'model-x', protocols: ['anthropic'], context_window: 8000 },
          { id: 'old-alias', protocols: ['anthropic'] },
        ],
      })
    }
    const deps = { userDataPath: dir, saveSecretKey: async () => {}, fetch }
    const original = new ProviderLibrary(deps)
    await original.load()
    const { id } = await original.create({
      name: 'Catalog',
      endpoints: { ...SHARED, responses },
      apiKey: 'made-up-key',
      models: ['model-x', 'old-alias'].map((model) => ({
        id: model,
        enabled: true,
        source: 'synced' as const,
        price: null,
        contextWindow: model === 'model-x' ? 64000 : null,
      })),
    })
    const library = new ProviderLibrary(deps)
    await library.load()
    library.setSecretKeys({ [id]: 'made-up-key' })
    const checkResume = () => {
      const provider = library.get(id)!
      const model = routedModel(provider, 'model-x')
      expect(resolveRequiredProviderRoute('codex', provider, undefined, model)).toEqual({
        kind: 'direct',
        protocol: 'responses',
      })
      expect(resolveBindingContextWindow(provider, { providerId: id }, 'model-x')).toBe(64000)
      expect(model?.protocols).toBeUndefined()
      expect(offeredProviderModels(provider).map((item) => item.id)).toContain('model-x')
    }
    checkResume()
    const refresh = () => library.refreshModels({ providerIds: [id], force: true })
    await refresh()
    checkResume()
    expect((await library.syncModels(id)).missing).toEqual([])
    const tested = await library.test({ providerId: id, balanceSpec: null })
    expect(tested.modelsComplete).toBe(false)
    expect(tested.models.map((model) => model.id)).toEqual(['model-real', 'other'])
    checkResume()

    partial = false
    await refresh()
    checkResume()
    expect(library.get(id)!.models.find((model) => model.id === 'old-alias')?.protocols).toEqual([
      'anthropic',
    ])
  })

  it('keeps the Responses route on refresh and resume despite a matching alias', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-model-pages-'))
    const responses = 'https://second.invalid/v1'
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (init?.method === 'POST') return json({ error: { message: 'missing messages' } }, 400)
      if (String(input).startsWith(responses)) {
        return json({ data: [{ id: 'model-x', protocols: ['responses'], context_window: 64000 }] })
      }
      if (!new Headers(init?.headers).has('anthropic-version')) return page(['model-real'])
      return json({
        data: [
          { id: 'model-x', protocols: ['anthropic'], context_window: 8000 },
          { id: 'old-alias', protocols: ['anthropic'] },
        ],
      })
    }
    const library = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {}, fetch })
    await library.load()
    const { id } = await library.create({
      name: 'Catalog',
      endpoints: { ...SHARED, responses },
      apiKey: 'made-up-key',
      models: ['model-x', 'old-alias'].map((model) => ({
        id: model,
        enabled: true,
        source: 'synced' as const,
        price: null,
        contextWindow: null,
      })),
    })
    const providers = { library: createHostProviderLibraryPort(library) }
    const saved = { providerId: id, model: 'model-x', protocol: 'responses' } as const
    const resumes = () => sameEarlierProvider(providers, 'codex', saved, saved)
    expect(resumes()).toBe(true)
    await library.refreshModels({ providerIds: [id], force: true })
    expect(resumes()).toBe(true)
    const tested = await library.test({ providerId: id, balanceSpec: null })
    expect(tested.models).toMatchObject([
      { id: 'model-real' },
      { id: 'model-x', protocols: ['responses'], contextWindow: 64000 },
      { id: 'old-alias', protocols: ['anthropic'] },
    ])
    expect(resumes()).toBe(true)
  })

  it('keeps only saved aliases still listed with the old headers after an upgrade', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-model-pages-'))
    const plain = ['model-real']
    let aliases = ['model-alias', 'model-off']
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (init?.method === 'POST') return json({ error: { message: 'missing messages' } }, 400)
      if (!new Headers(init?.headers).has('anthropic-version')) return page(plain)
      return new URL(String(input)).searchParams.has('after_id')
        ? page(aliases)
        : page(['unselected-alias'], true)
    }
    const library = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {}, fetch })
    await library.load()
    const { id } = await library.create({
      name: 'Catalog',
      endpoints: SHARED,
      apiKey: 'made-up-key',
      modelsPicked: true,
      newModels: 'none',
      models: [...aliases, 'model-retired'].map((model) => ({
        id: model,
        enabled: model !== 'model-off',
        source: 'synced' as const,
        price: null,
        contextWindow: null,
      })),
    })
    const refresh = () => library.refreshModels({ providerIds: [id], force: true })
    const offered = () => offeredProviderModels(library.get(id)!).map((model) => model.id)
    const stored = (name: string) => library.get(id)!.models.find((model) => model.id === name)
    await refresh()
    expect(offered()).toEqual(['model-alias'])
    expect(stored('model-off')).toMatchObject({ enabled: false })
    expect(stored('model-off')?.missingUpstream).toBeUndefined()
    expect(stored('model-retired')).toMatchObject({ enabled: true, missingUpstream: true })
    expect(stored('unselected-alias')).toBeUndefined()
    const tested = await library.test({ providerId: id, balanceSpec: null })
    expect(tested.models.map((model) => model.id)).toEqual(['model-real', ...aliases])
    expect(tested.modelsComplete).toBe(true)
    expect((await library.syncModels(id)).missing).toEqual(['model-retired'])
    plain.push('model-alias')
    await refresh()
    plain.pop()
    await refresh()
    expect(offered()).toEqual(['model-alias'])

    aliases = ['model-off']
    await refresh()
    expect(stored('model-alias')).toMatchObject({ enabled: true, missingUpstream: true })
    expect(offered()).toEqual([])
    aliases.push('model-alias')
    await refresh()
    expect(offered()).toEqual(['model-alias'])
  })

  it('keeps the selected model ID across connection tests and repeated refreshes', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-model-pages-'))
    const requests: string[] = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (init?.method === 'POST') return json({ error: { message: 'missing messages' } }, 400)
      requests.push(String(input))
      const anthropic = new Headers(init?.headers).has('anthropic-version')
      return page([anthropic ? 'model-alias' : 'model-real'])
    }
    const library = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {}, fetch })
    await library.load()
    const { id } = await library.create({
      name: 'Catalog',
      endpoints: SHARED,
      apiKey: 'made-up-key',
      models: [
        { id: 'model-real', enabled: true, source: 'synced', price: null, contextWindow: null },
      ],
    })
    const tested = await library.test({ providerId: id, balanceSpec: null })
    expect(tested.models.map((model) => model.id)).toEqual(['model-real'])
    expect(tested.modelsComplete).toBe(true)
    for (let i = 0; i < 2; i++) {
      await library.refreshModels({ providerIds: [id], force: true })
      expect(library.get(id)!.models).toMatchObject([{ id: 'model-real', enabled: true }])
      expect(library.get(id)!.models[0]!.missingUpstream).not.toBe(true)
    }
    expect(requests).toEqual(Array(3).fill('https://catalog.invalid/v1/models'))
  })

  it('reports a regional refusal on refresh without invalidating a saved key', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-model-pages-'))
    let blocked = false
    const fetch = async () =>
      blocked
        ? json({ error: { code: 'unsupported_country_region_territory' } }, 403)
        : page(['model-real'])
    const library = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {}, fetch })
    await library.load()
    library.setSecretKeys({})
    const { id } = await library.create({
      name: 'Catalog',
      endpoints: { chat: SHARED.chat },
      apiKey: 'made-up-key',
    })
    const refresh = () => library.refreshModels({ providerIds: [id], force: true })
    await refresh()
    blocked = true
    expect(await refresh()).toMatchObject({ failedIds: [id], regionBlockedIds: [id] })
    expect(library.get(id)?.status.state).toBe('connected')
    expect((await library.test({ providerId: id })).errorKind).toBe('region_blocked')
    expect(library.get(id)?.status).toMatchObject({ state: 'error', errorKind: 'region_blocked' })
  })

  it('stay unmarked when a later page fails, and new ones are added', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-model-pages-'))
    let second = (): Response => page(ids(20, 25))
    const { fetch } = service((query) =>
      query.get('after_id') ? second() : page(['claude-new', ...ids(1, 20)], true),
    )
    const library = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {}, fetch })
    await library.load()
    const { id } = await library.create({
      name: 'Made-up service',
      endpoints: ANTHROPIC,
      apiKey: 'made-up-key',
      models: ids(0, 25).map((model) => ({
        id: model,
        contextWindow: null,
        price: null,
        enabled: true,
        source: 'synced' as const,
      })),
    })
    const missing = () =>
      library
        .get(id)!
        .models.filter((model) => model.missingUpstream)
        .map((model) => model.id)

    second = () => json({}, 502)
    await library.refreshModels({ providerIds: [id], force: true })
    expect(library.get(id)!.models.map((model) => model.id)).toEqual([
      ...ids(0, 25).reverse(),
      'claude-new',
    ])
    expect(missing()).toEqual([])
    expect((await library.syncModels(id)).missing).toEqual([])

    second = () => page(ids(20, 25))
    await library.refreshModels({ providerIds: [id], force: true })
    expect(missing()).toEqual(['claude-made-up-0'])
  })

  it('are the same after a refresh and a connection test of a gateway that disguises ids', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-model-pages-'))
    const fetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.method !== 'GET') return json({ error: { message: 'messages: required' } }, 400)
      const asAnthropic = new Headers(init.headers).has('anthropic-version')
      return page(['claude-opus-5-6', asAnthropic ? 'claude-fable-5-dd-o4-tpg' : 'gpt-4o'])
    }) as never
    const library = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {}, fetch })
    await library.load()
    const { id } = await library.create({
      name: 'Made-up gateway',
      endpoints: { anthropic: 'http://192.0.2.7:8317', chat: 'http://192.0.2.7:8317/v1' },
      apiKey: 'made-up-key',
      models: [],
    })
    const models = () =>
      library.get(id)!.models.map((model) => [model.id, model.missingUpstream === true])
    // Provider records use the app's stable vendor order on every read.
    const all = [
      ['gpt-4o', false],
      ['claude-opus-5-6', false],
    ]

    await library.test({ providerId: id })
    expect(models()).toEqual(all)
    await library.refreshModels({ providerIds: [id], force: true })
    expect(models()).toEqual(all)
    expect((await library.syncModels(id)).missing).toEqual([])
    await library.test({ providerId: id })
    expect(models()).toEqual(all)
  })

  it('get their real ids, and whoever refers to them is told', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-model-pages-'))
    const fetch = (async (_input: unknown, init?: RequestInit) =>
      page([
        new Headers(init?.headers).has('anthropic-version') ? 'claude-fable-5-dd-o4-tpg' : 'gpt-4o',
      ])) as never
    const library = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {}, fetch })
    await library.load()
    const { id } = await library.create({
      name: 'Made-up gateway',
      endpoints: ANTHROPIC,
      apiKey: 'made-up-key',
      models: [
        {
          id: 'claude-fable-5-dd-o4-tpg',
          contextWindow: null,
          price: null,
          enabled: true,
          source: 'synced',
        },
      ],
    })
    const told: unknown[] = []
    library.onModelsRenamed((providerId, models) => {
      told.push([providerId, models, library.get(id)!.models.map((model) => model.id)])
    })
    await library.refreshModels({ providerIds: [id], force: true })
    await library.refreshModels({ providerIds: [id], force: true })
    expect(told).toEqual([[id, { 'claude-fable-5-dd-o4-tpg': 'gpt-4o' }, ['gpt-4o']]])
  })

  it('keeps stored real models intact on refresh when a paged plain follow-up is truncated (#12216)', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-model-pages-'))
    const disguise = (id: string) => `claude-fable-5-dd-${[...id].reverse().join('')}`
    const real = ['claude-opus-5-6', ...Array.from({ length: 24 }, (_, i) => `gpt-model-${i}`)]
    const disguised = ['claude-opus-5-6', ...real.slice(1).map(disguise)]
    const fetch = (async (_input: unknown, init?: RequestInit) => {
      if (init?.method !== 'GET') return json({ error: { message: 'messages: required' } }, 400)
      const asAnthropic = new Headers(init.headers).has('anthropic-version')
      return asAnthropic ? page(disguised, false) : page(real.slice(0, 20), true)
    }) as never

    const library = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {}, fetch })
    await library.load()
    const { id } = await library.create({
      name: 'Paged Disguise Gateway',
      endpoints: {
        anthropic: 'https://paged-disguise.example.com',
        chat: 'https://paged-disguise.example.com/v1',
      },
      apiKey: 'made-up-key',
      models: real.map((modelId) => ({
        id: modelId,
        contextWindow: null,
        price: null,
        enabled: true,
        source: 'synced' as const,
      })),
    })

    await library.refreshModels({ providerIds: [id], force: true })
    // yuyu: The menu leads with one model per popular family. Storage keeps the gateway order.
    const listed = ['gpt-model-23', 'claude-opus-5-6', ...real.slice(1, -1).reverse()]
    const saved = () =>
      library
        .current()
        .find((entry) => entry.id === id)!
        .models.map((m) => m.id)
    const afterRefresh = library.get(id)!.models
    expect(saved()).toEqual(real)
    expect(afterRefresh.map((model) => model.id)).toEqual(listed)
    expect(afterRefresh.some((model) => model.missingUpstream)).toBe(false)

    await library.test({ providerId: id })
    const afterTest = library.get(id)!.models
    expect(saved()).toEqual(real)
    expect(afterTest.map((model) => model.id)).toEqual(listed)
    expect(afterTest.some((model) => model.missingUpstream)).toBe(false)
  })

  it('filters disguised ids in test and sync results and migrates stored disguised ids with rename notifications (#12217)', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-model-pages-'))
    const fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input)
      if (init?.method !== 'GET') return json({ error: { message: 'messages: required' } }, 400)
      if (url.startsWith('https://anth.example.com/')) {
        // Relay on Anthropic URL only lists the disguised id even to plain requests.
        return page(['claude-opus-5-6', 'claude-fable-5-dd-o4-tpg'])
      }
      return page(['claude-opus-5-6', 'gpt-4o', 'glm-5'])
    }) as never

    const library = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {}, fetch })
    await library.load()
    const endpoints: ProviderEndpoints = {
      anthropic: 'https://anth.example.com',
      chat: 'https://chat.example.com/v1',
    }

    // 1. Add-flow connection test never offers disguised ids alongside their real ids.
    const addTest = await library.test({ endpoints, apiKey: 'made-up-key' })
    expect(addTest.outcome).toBe('ok')
    expect(addTest.models.map((model) => model.id)).toEqual(['claude-opus-5-6', 'gpt-4o', 'glm-5'])

    // 2. Sync migrates pre-existing stored disguised ids and notifies reference listeners.
    const { id } = await library.create({
      name: 'Split URL Gateway',
      endpoints,
      apiKey: 'made-up-key',
      models: [
        {
          id: 'claude-opus-5-6',
          contextWindow: null,
          price: null,
          enabled: true,
          source: 'synced',
        },
        {
          id: 'claude-fable-5-dd-o4-tpg',
          contextWindow: 123_456,
          edits: { contextWindow: true },
          price: null,
          enabled: true,
          source: 'synced',
        },
      ],
    })
    const renamedEvents: Array<[string, Readonly<Record<string, string>>]> = []
    library.onModelsRenamed((providerId, models) => {
      renamedEvents.push([providerId, models])
    })

    const sync = await library.syncModels(id)
    expect(sync.added.map((model) => model.id)).toEqual(['glm-5'])
    expect(sync.missing).toEqual([])
    expect(sync.unchanged).toEqual(['claude-opus-5-6', 'gpt-4o'])
    expect(renamedEvents).toEqual([[id, { 'claude-fable-5-dd-o4-tpg': 'gpt-4o' }]])
    const migrated = library.get(id)!.models.find((model) => model.id === 'gpt-4o')
    expect(migrated).toMatchObject({ id: 'gpt-4o', contextWindow: 123_456, enabled: true })

    // 3. applyModelSync ignores redundant disguised additions and notifies renames when removing a stored disguise.
    const { id: legacyId } = await library.create({
      name: 'Legacy Sync Apply',
      endpoints,
      apiKey: 'made-up-key',
      models: [
        {
          id: 'claude-fable-5-dd-o4-tpg',
          contextWindow: null,
          price: null,
          enabled: true,
          source: 'synced',
        },
      ],
    })
    renamedEvents.length = 0
    const applied = await library.applyModelSync({
      providerId: legacyId,
      remove: ['claude-fable-5-dd-o4-tpg'],
      add: [
        { id: 'gpt-4o', contextWindow: null, price: null, enabled: true, source: 'synced' },
        {
          id: 'claude-fable-5-dd-o4-tpg',
          contextWindow: null,
          price: null,
          enabled: true,
          source: 'synced',
        },
      ],
    })
    expect(applied.models.map((model) => model.id)).toEqual(['gpt-4o'])
    expect(renamedEvents).toEqual([[legacyId, { 'claude-fable-5-dd-o4-tpg': 'gpt-4o' }]])
  })
})
