import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProviderLibrary } from '../providers/library'
import { createHttpOpener } from './http-open'
import { PluginLives } from './lives'
import { ModelAsk, type ModelAskParts } from './model-ask'
import { PluginProviders, type PluginProvidersParts } from './provider-additions'
import { providersCalls } from './providers-api'
import { PluginStorage } from './storage'

const servers: Server[] = []
const dirs: string[] = []

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop()!
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  while (dirs.length > 0) {
    await rm(dirs.pop()!, { recursive: true, force: true })
  }
})

function sseBody(text: string): string {
  const events = [
    { choices: [{ delta: { role: 'assistant', content: text } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ]
  return events.map((event) => `event: x\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join('')
}

describe('ModelAsk and PluginProviders with URL and held secrets', () => {
  it('uses unmasked host provider URLs for models.ask while keeping plugin-facing output and errors masked', async () => {
    const urlSecret = 'query-secret-xyz789'
    const headerSecret = 'header-secret-abc123'
    const apiKey = 'sk-provider-secret-999'
    const requests: { url: string; headers: IncomingHttpHeaders }[] = []
    let failNext = false

    const server = createServer((request, response) => {
      request.resume()
      request.on('end', () => {
        requests.push({ url: request.url ?? '', headers: request.headers })
        const addr = server.address() as AddressInfo
        if (failNext) {
          response.writeHead(401, { 'content-type': 'application/json' })
          response.end(
            JSON.stringify({
              error: {
                message: `Auth failed for http://127.0.0.1:${addr.port}/v1/chat/completions?key=${urlSecret} (${headerSecret})`,
              },
            }),
          )
          return
        }
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.end(sseBody('Hello back'))
      })
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    const userDataPath = await mkdtemp(path.join(tmpdir(), 'yuyu-model-ask-'))
    dirs.push(userDataPath)
    const secrets = new Map<string, string>()
    const library = new ProviderLibrary({
      userDataPath,
      saveSecretKey: async (id, key) => {
        if (key === null) secrets.delete(id)
        else secrets.set(id, key)
      },
      fetch: async () => new Response('{}', { status: 404 }),
    })
    await library.load()
    const created = await library.create({
      name: 'Secret Relay',
      endpoints: { chat: `${base}/v1?key=${urlSecret}` },
      authKind: 'bearer',
      apiKey,
      headers: { 'X-Api-Token': headerSecret },
      models: [
        {
          id: 'gpt-4o-mini',
          name: 'Mini',
          contextWindow: null,
          price: null,
          enabled: true,
          source: 'custom',
        },
      ],
    })

    // Plugin-facing providers.list stays masked.
    const listed = await providersCalls({ list: () => library.list() })['providers.list']!.run(
      { pluginId: 'p1', permissions: ['providers.read'] },
      [],
    )
    expect(JSON.stringify(listed)).not.toContain(urlSecret)
    expect(JSON.stringify(listed)).not.toContain(headerSecret)
    expect(JSON.stringify(listed)).not.toContain(apiKey)

    const noopAgents: ModelAskParts['agents'] = {
      has: () => false,
      name: (id: string) => id,
      status: () => undefined,
      runtime: () => {
        throw new Error('no agent runtime in unit test')
      },
      ensureReady: async () => {
        throw new Error('no agent runtime in unit test')
      },
    }

    const parts: ModelAskParts = {
      providers: library,
      http: createHttpOpener(),
      usage: { record: vi.fn() },
      userDataPath,
      settings: { lightModel: { mode: 'small' } },
      agents: noopAgents,
      light: {
        preferred: () => null,
        candidates: () => [],
        withProvider: async (_target, fn) => fn(undefined),
      },
      plugins: { permissionsOf: () => [] },
      customOrigins: () => [],
      tell: vi.fn(),
      log: vi.fn(),
    }
    const lives = new PluginLives()
    const ask = new ModelAsk(() => parts, lives)
    const ctx = { pluginId: 'p1', permissions: ['models.ask'] }

    // Named provider path (getForHost) sends real URL + headers, returns clean answer.
    const namedAnswer = await ask.ask(ctx, { prompt: 'hi', provider: created.id })
    expect(namedAnswer.text).toBe('Hello back')
    expect(namedAnswer.provider).toBe(created.id)
    expect(JSON.stringify(namedAnswer)).not.toContain(urlSecret)
    expect(JSON.stringify(namedAnswer)).not.toContain(headerSecret)
    expect(requests[0]?.url).toContain(`key=${urlSecret}`)
    expect(requests[0]?.headers['x-api-token']).toBe(headerSecret)

    // Fallback light provider path (listForHost) also sends real URL + headers.
    const lightAnswer = await ask.ask(ctx, { prompt: 'hi again' })
    expect(lightAnswer.text).toBe('Hello back')
    expect(JSON.stringify(lightAnswer)).not.toContain(urlSecret)
    expect(requests[1]?.url).toContain(`key=${urlSecret}`)
    expect(requests[1]?.headers['x-api-token']).toBe(headerSecret)

    // Upstream error echoing the secret URL and header must not leak to the plugin.
    failNext = true
    const errorMessage = await ask.ask(ctx, { prompt: 'fail', provider: created.id }).then(
      () => '',
      (err: Error) => err.message,
    )
    expect(errorMessage).toContain('Secret Relay answered 401')
    expect(errorMessage).not.toContain(urlSecret)
    expect(errorMessage).not.toContain(headerSecret)
    expect(errorMessage).not.toContain(apiKey)

    library.stop()
    await library.flush()
  })

  it('clears a held unconfirmed provider key when the plugin secret setting is emptied', async () => {
    const userDataPath = await mkdtemp(path.join(tmpdir(), 'yuyu-provider-additions-'))
    dirs.push(userDataPath)
    const pluginDir = path.join(userDataPath, 'plugins', 'p1')
    await mkdir(pluginDir, { recursive: true })
    const secrets = new Map<string, string>()
    const library = new ProviderLibrary({
      userDataPath,
      saveSecretKey: async (id, key) => {
        if (key === null) secrets.delete(id)
        else secrets.set(id, key)
      },
      fetch: async () => new Response('{}', { status: 404 }),
    })
    await library.load()

    let secretValue: string | null = 'sk-plugin-initial-key'
    const parts: PluginProvidersParts = {
      providers: library,
      plugins: {
        declaresSecret: (_pid, key) => key === 'apiKey',
        permissionsOf: () => ['providers.register', 'network.custom'],
      },
      customOrigins: () => ['https://first.example', 'https://second.example'],
      secret: () => secretValue,
      providerRemoved: vi.fn(async () => {}),
      log: vi.fn(),
    }

    const kept = new PluginStorage(
      () => pluginDir,
      () => {},
    )
    const additions = new PluginProviders(() => parts, kept)

    const { provider: providerId } = await additions.register('p1', {
      id: 'relay',
      name: 'Relay',
      protocol: 'chat',
      baseUrl: 'https://first.example/v1',
      models: ['m1'],
      keySetting: 'apiKey',
    })
    expect(library.get(providerId)?.key.set).toBe(true)
    expect(secrets.get(providerId)).toBe('sk-plugin-initial-key')

    // Moving the endpoint puts the saved key into the held state (set: false, held: true).
    await library.update(providerId, { endpoints: { chat: 'https://second.example/v1' } })
    expect(library.get(providerId)?.key).toMatchObject({ set: false, held: true })

    // Emptying the plugin's secret setting must still clear the held key.
    secretValue = ''
    await additions.register('p1', {
      id: 'relay',
      name: 'Relay',
      protocol: 'chat',
      baseUrl: 'https://second.example/v1',
      models: ['m1'],
      keySetting: 'apiKey',
    })
    expect(library.get(providerId)?.key).toMatchObject({ set: false })
    expect(library.get(providerId)?.key.held).not.toBe(true)
    expect(secrets.has(providerId)).toBe(false)

    library.stop()
    await library.flush()
  })
})
