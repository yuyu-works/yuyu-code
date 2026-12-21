// A relay that sells every vendor's models under one key, as Sub2API and New-API do: what its
// listing leaves out, and what one model that never answers must not break.

import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveProviderRoute, routedModel } from '@shared/agent-providers'
import type { ProviderEndpoints } from '@shared/providers'
import { buildSessionProviderLaunch } from './adapters'
import { readProviderBalance } from './balance'
import { ProviderLibrary } from './library'
import { testProviderConnection } from './probe'
import { providerFailureNotice } from './turn-failure'
import { isFinalRefusal } from './turn-retry'

const BASE = 'https://relay.example'
const ENDPOINTS: ProviderEndpoints = {
  anthropic: BASE,
  chat: `${BASE}/v1`,
  responses: `${BASE}/v1`,
  gemini: `${BASE}/v1beta`,
}
const IDS = [
  'claude-opus-4-5',
  'codex-auto-review',
  'deepseek-v4.1-flash',
  'gemini-4-argon',
  'glm-5',
  'gpt-4o-mini',
  'gpt-6.2-sol',
]

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** The relay, where a model in `silent` runs out of time, as Codex's listed reviewer does. */
function relay(silent: ReadonlySet<string> = new Set(['codex-auto-review'])) {
  const asked: string[] = []
  let running = 0
  let together = 0
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input))
    running++
    together = Math.max(together, running)
    try {
      await new Promise((resolve) => setTimeout(resolve, 5))
      if (url.searchParams.has('client_version')) {
        return json({
          models: [
            {
              slug: 'gpt-6.2-sol',
              display_name: 'GPT-6.2 Sol',
              context_window: 272_000,
              supported_reasoning_levels: [
                { effort: 'low' },
                { effort: 'high' },
                { effort: 'odd' },
              ],
            },
            { slug: 'deepseek-v4.1-flash', context_window: 1_000_000 },
            { slug: 'glm-5', context_window: 272_000 },
            { slug: 'claude-opus-4-5', context_window: 272_000 },
          ],
        })
      }
      if (url.pathname === '/v1/models') return json({ data: IDS.map((id) => ({ id })) })
      if (url.pathname === '/v1beta/models') {
        return json({ models: IDS.map((id) => ({ name: `models/${id}` })) })
      }
      const { model } = JSON.parse(String(init?.body)) as { model: string }
      if (url.pathname === '/v1/responses') asked.push(model)
      if (silent.has(model)) {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      return json({ error: { message: 'input is required' } }, 400)
    } finally {
      running--
    }
  }
  return { fetch: fetch as typeof globalThis.fetch, asked, together: () => together }
}

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function library(fetch: typeof globalThis.fetch): Promise<ProviderLibrary> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kettu-relay-test-'))
  dirs.push(dir)
  const providers = new ProviderLibrary({ userDataPath: dir, saveSecretKey: async () => {}, fetch })
  await providers.load()
  return providers
}

it('asks /responses for a model that answers, at the same time as the other protocols', async () => {
  const server = relay()
  const result = await testProviderConnection({
    endpoints: ENDPOINTS,
    authKind: 'bearer',
    apiKey: 'sk-test',
    fetch: server.fetch,
  })
  expect(server.asked).toEqual(['gpt-6.2-sol'])
  expect(result.protocols?.responses?.status).toBe('ok')
  expect(server.together()).toBeGreaterThan(1)
})

it('fills context lengths and effort levels from the catalog the relay serves Codex', async () => {
  const result = await testProviderConnection({
    endpoints: ENDPOINTS,
    authKind: 'bearer',
    apiKey: 'sk-test',
    fetch: relay().fetch,
  })
  const byId = new Map(result.models.map((model) => [model.id, model]))
  expect(byId.get('gpt-6.2-sol')).toMatchObject({
    contextWindow: 272_000,
    reasoningLevels: ['low', 'high'],
  })
  // No listing says that DeepSeek's models think, which effort levels and sent back thinking need.
  expect(byId.get('deepseek-v4.1-flash')).toMatchObject({
    contextWindow: 1_000_000,
    reasoning: true,
  })
  expect(byId.get('glm-5')?.reasoning).toBeUndefined()
  // 272,000 is Codex's own guess for a model it does not know, so it is not taken for a fact.
  expect(byId.get('glm-5')?.contextWindow).toBe(200_000)
  expect(byId.get('claude-opus-4-5')?.contextWindow).toBe(200_000)
  expect(byId.get('gpt-4o-mini')?.contextWindow).toBeNull()
})

it('tests a protocol again that ran out of time', async () => {
  const silent = new Set(['gpt-6.2-sol'])
  const server = relay(silent)
  const providers = await library(server.fetch)
  const added = await providers.create({
    name: 'Relay',
    endpoints: ENDPOINTS,
    apiKey: 'sk-test',
  })
  await providers.test({ providerId: added.id })
  expect(providers.get(added.id)?.status.protocols?.responses).toMatchObject({
    errorKind: 'timeout',
  })

  silent.clear()
  await providers.retestTimedOut(added.id)
  expect(providers.get(added.id)?.status.protocols?.responses?.status).toBe('ok')
})

it('gives Codex the catalog for models it does not know, on the direct route', async () => {
  const providers = await library(relay().fetch)
  const added = await providers.create({ name: 'Relay', endpoints: ENDPOINTS, apiKey: 'sk-test' })
  await providers.test({ providerId: added.id })
  const provider = providers.get(added.id)!
  const catalogFor = (model: string, baseUrl: string) => {
    const config = buildSessionProviderLaunch({
      harnessId: 'codex',
      provider,
      binding: { providerId: provider.id, mainModel: model },
      protocol: 'responses',
      model,
      baseUrl,
      apiKey: 'sk-test',
    }).codexThreadConfig?.config as { model_providers: Record<string, object> }
    return Object.values(config.model_providers)[0]
  }
  const url = { model_catalog_url: `${BASE}/v1/models` }
  expect(catalogFor('deepseek-v4.1-flash', `${BASE}/v1`)).toMatchObject(url)
  expect(catalogFor('gpt-6.2-sol', `${BASE}/v1`)).not.toHaveProperty('model_catalog_url')
  expect(catalogFor('deepseek-v4.1-flash', 'http://127.0.0.1:8080/v1')).not.toHaveProperty(
    'model_catalog_url',
  )
})

it("converts through a relay's Gemini endpoint for Gemini models alone", () => {
  const provider = {
    endpoints: { chat: ENDPOINTS.chat, gemini: ENDPOINTS.gemini },
    models: [{ id: 'gpt-6.2-sol' }, { id: 'gemini-4-argon' }],
  }
  const upstream = (id: string) =>
    resolveProviderRoute('codex', provider, null, routedModel(provider, id))
  expect(upstream('gpt-6.2-sol')).toMatchObject({ upstreamProtocol: 'chat' })
  expect(upstream('unlisted-model')).toMatchObject({ upstreamProtocol: 'chat' })
  expect(upstream('gemini-4-argon')).toMatchObject({ upstreamProtocol: 'gemini' })
})

it('tells a spent quota from a rate limit', async () => {
  const answer = (code: string) =>
    testProviderConnection({
      endpoints: { chat: ENDPOINTS.chat },
      authKind: 'bearer',
      apiKey: 'sk-test',
      fetch: async () => json({ error: { code, message: 'No.' } }, 429),
    })
  expect((await answer('insufficient_quota')).errorKind).toBe('insufficient_balance')
  expect((await answer('rate_limit_exceeded')).errorKind).toBe('rate_limited')
})

it('sets the limit against the month to date when the account has a payment method', async () => {
  const now = Date.UTC(2026, 11, 18, 12)
  const dates: (string | null)[] = []
  const fetch = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/subscription')) {
      return json({ object: 'billing_subscription', has_payment_method: true, hard_limit_usd: 12 })
    }
    dates.push(url.searchParams.get('start_date'), url.searchParams.get('end_date'))
    return json({ object: 'list', total_usage: 200 })
  }
  const provider = {
    endpoints: ENDPOINTS,
    authKind: 'bearer',
    headers: {},
    currency: 'USD',
    isLocal: false,
    balanceSpec: { reader: 'new-api' },
  } as unknown as Parameters<typeof readProviderBalance>[0]
  const balance = await readProviderBalance(
    provider,
    'sk-test',
    fetch as typeof globalThis.fetch,
    now,
  )
  expect(balance?.total).toBe(10)
  expect(dates).toEqual(['2026-12-01', '2026-12-18'])
})

it('says what is wrong and what to do when a relay refuses a turn', () => {
  const provider = {
    name: 'Relay',
    model: 'gpt-6.2-sol',
    keyUrl: `${BASE}/keys`,
    topUpUrl: `${BASE}/dashboard`,
    hasRoutes: true,
  }
  const notice = (message: string) => providerFailureNotice(message, provider)
  const refused = (status: string, body: unknown) =>
    notice(`unexpected status ${status}: ${JSON.stringify(body)}, url: ${BASE}/v1/responses`)

  const broke = refused('403 Forbidden', { code: 'INSUFFICIENT_BALANCE', message: 'No money.' })
  expect(broke?.kind).toBe('balance')
  expect(broke).toMatchObject({
    failureKind: 'balance',
    titleTemplate: { key: 'turnFailure.balance.title', params: { provider: provider.name } },
    descriptionTemplate: { key: 'turnFailure.balance.next' },
    detail: 'HTTP 403 · No money.',
    link: `${BASE}/dashboard`,
  })
  expect(broke?.description).toContain(`${BASE}/dashboard\nHTTP 403 · No money.`)
  expect(broke?.noticeCopy).toEqual({
    kind: 'provider_failure',
    failure: 'balance',
    provider: 'Relay',
    model: 'gpt-6.2-sol',
    link: `${BASE}/dashboard`,
    detail: 'HTTP 403 · No money.',
  })
  expect(refused('401 Unauthorized', { code: 'INVALID_API_KEY', message: 'x' })?.kind).toBe('key')
  expect(refused('403 Forbidden', { code: 'API_KEY_MODEL_NOT_ALLOWED' })?.kind).toBe('denied')
  expect(refused('503 Service Unavailable', { error: { message: 'Busy.' } })?.kind).toBe('server')
  expect(notice('Quota exceeded. Check your plan and billing details.')?.kind).toBe('quota')
  expect(notice('exceeded retry limit, last status: 429 Too Many Requests')?.kind).toBe(
    'rateLimited',
  )
  const offline = notice('stream disconnected before completion: error sending request')
  expect(offline?.kind).toBe('offline')
  expect(offline?.noticeCopy).toEqual({
    kind: 'provider_failure',
    failure: 'offline',
    provider: 'Relay',
    model: 'gpt-6.2-sol',
    hasRoutes: true,
    detail: 'stream disconnected before completion: error sending request',
  })
  expect(notice('The agent lost its place.')).toBeNull()
})

it('tells the refusals that stay from the errors that pass', () => {
  for (const status of [400, 401, 402, 403, 404]) {
    expect(isFinalRefusal({ message: 'No.', status })).toBe(true)
  }
  for (const status of [408, 429, 500, 502, 503, 504, 529]) {
    expect(isFinalRefusal({ message: 'Busy.', status })).toBe(false)
  }
  // These come with a status that passes otherwise, or with none.
  for (const message of [
    'HTTP 503: {"code":"MARKET_ROUTE_UNAVAILABLE","message":"x"}',
    'HTTP 503: no available channel for model deepseek-v4-pro',
    'HTTP 429: {"error":{"code":"insufficient_quota"}}',
    // Through the converter, which passes on the words alone, and from dsh.
    'unexpected status 503 Service Unavailable: 当前没有可用的 Responses 协议渠道, url: x',
    '403: {"message":"No."}',
    'INSUFFICIENT_BALANCE',
  ]) {
    expect(isFinalRefusal({ message })).toBe(true)
  }
  expect(isFinalRefusal({ message: 'HTTP 503: no available accounts' })).toBe(false)
  expect(isFinalRefusal({ message: 'stream disconnected before completion' })).toBe(false)
})
