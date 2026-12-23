import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostToMain } from '@shared/host-control'
import { electronNodeRuntime } from '@shared/node-runtime'
import type { PluginCallError } from '@shared/plugin-host'
import { MEDIA_LIMITS, type ProcessedImage } from '@shared/plugin-media'
import type { PortDevice } from '@shared/remote/device'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { detectAgent } from '../catalog'
import { AgentHost } from '../host'
import {
  FAKE_AGENT_MAIN,
  SESSION_ROUTER,
  TestPort,
  inProcessLauncher,
  loadFakeAgent,
} from '../testing/harness'
import { TestPluginHost } from '../testing/plugin-host'
import { tempFolder } from '../testing/temp'
import { inThreadWorker } from '../testing/thread-worker'
import { inUsageWorker } from '../testing/usage-worker'
import { MediaParser } from './media-parser'
import { PluginMedia, UnsupportedImage, type MediaOrigin } from './media'

const remote = { pluginId: 'photo', portId: 'paired', instance: 'page' }
const local = { ...remote, portId: 'window' }
const pixel = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  ),
)
const parsed: ProcessedImage = {
  mime: 'image/png',
  width: 1,
  height: 1,
  data: pixel,
  thumbnail: pixel,
}
const denied = { code: 'permission_denied' }

function fixture() {
  const state = { now: 0, generation: 1, granted: true, device: 'phone' }
  const parse = vi.fn(async (): Promise<ProcessedImage | null> => parsed)
  const media = new PluginMedia({
    now: () => state.now,
    device: (port) => (port === 'window' ? null : port === 'new' ? 'phone' : state.device),
    generation: () => (state.granted ? state.generation : null),
    parse,
  })
  function allow(origin: MediaOrigin = remote) {
    media.setImportGrant(origin.pluginId, state.device, true)
  }
  return { media, allow, state, parse }
}

describe('paired plugin image import', () => {
  it('requires an independent device grant before signing or pulling any bytes', async () => {
    const { media, state, allow } = fixture()
    expect(() => media.issue(remote, [1])).toThrowError(expect.objectContaining(denied))
    allow()
    const { ticket } = media.issue(remote, [1])
    const pull = vi.fn(async () => Uint8Array.of(1))
    media.setImportGrant(remote.pluginId, state.device, false)
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    allow()
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    expect(pull).not.toHaveBeenCalled()
  })

  it('binds a single transfer to the host, installation, page, device and connection', async () => {
    const { media, state, allow } = fixture()
    allow()
    const { ticket } = media.issue(remote, [1])
    const pull = vi.fn(async () => Uint8Array.of(1))
    const other = fixture()
    other.allow()
    await expect(other.media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    for (const origin of [
      local,
      { ...remote, portId: 'new' },
      { ...remote, pluginId: 'other' },
      { ...remote, instance: 'other' },
    ]) {
      await expect(media.receive(origin, ticket, pull)).rejects.toMatchObject(denied)
    }
    state.device = 'other'
    allow()
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    state.device = 'phone'
    await expect(media.receive(remote, ticket + 'x', pull)).rejects.toMatchObject(denied)
    expect(pull).not.toHaveBeenCalled()
    const first = media.receive(remote, ticket, pull)
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    await expect(first).resolves.toHaveLength(1)
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
    expect(pull).toHaveBeenCalledTimes(1)
  })

  it('expires grants before the first chunk and during an outstanding read', async () => {
    const { media, state, allow, parse } = fixture()
    allow()
    const expired = media.issue(remote, [1])
    state.now = expired.expiresAt
    const pull = vi.fn(async () => Uint8Array.of(1))
    await expect(media.receive(remote, expired.ticket, pull)).rejects.toMatchObject(denied)
    expect(pull).not.toHaveBeenCalled()
    const next = media.issue(remote, [2])
    await expect(
      media.receive(remote, next.ticket, async () => {
        state.now = next.expiresAt
        return Uint8Array.of(1)
      }),
    ).rejects.toMatchObject(denied)
    expect(parse).not.toHaveBeenCalled()
  })

  it('enforces item, file, batch and chunk limits, even when the caller mutates sizes', async () => {
    const { media, allow, parse } = fixture()
    allow()
    const { fileBytes, chunkBytes } = MEDIA_LIMITS
    for (const sizes of [
      [],
      [0],
      [-1],
      [NaN],
      [1.5],
      [fileBytes + 1],
      Array(15).fill(1),
      Array(4).fill(fileBytes),
    ]) {
      expect(() => media.issue(remote, sizes)).toThrow()
    }
    for (const [bytes, chunk] of [
      [2, 0],
      [2, 3],
      [chunkBytes + 1, chunkBytes + 1],
    ] as const) {
      const sizes = [bytes]
      const { ticket } = media.issue(remote, sizes)
      sizes[0] = chunk
      const pull = vi.fn(async () => new Uint8Array(chunk))
      await expect(media.receive(remote, ticket, pull)).rejects.toThrow()
      await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
      expect(pull).toHaveBeenCalledTimes(1)
    }
    expect(parse).not.toHaveBeenCalled()
  })

  it('pulls in order with backpressure and rejects a cumulative overrun', async () => {
    const { media, allow, parse } = fixture()
    allow()
    const { ticket } = media.issue(remote, [2, 3])
    const pull = vi.fn(async () => Uint8Array.of(1, 2))
    await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject({ code: 'too_large' })
    expect(pull.mock.calls.map((args) => args.slice(0, 3))).toEqual([
      [0, 0, 2],
      [1, 0, 3],
      [1, 2, 1],
    ])
    expect(parse).toHaveBeenCalledTimes(1)
  })

  it('releases a stalled read on disconnect without waiting for another chunk', async () => {
    const { media, allow, parse } = fixture()
    allow()
    const { ticket } = media.issue(remote, [1])
    const entered = Promise.withResolvers<void>()
    const blocked = Promise.withResolvers<Uint8Array>()
    const transfer = media.receive(remote, ticket, async () => {
      entered.resolve()
      return blocked.promise
    })
    await entered.promise
    media.portClosed(remote.portId)
    try {
      const outcome = await Promise.race([
        transfer.catch((error: PluginCallError) => error.code),
        new Promise<string>((resolve) => setImmediate(() => resolve('still waiting'))),
      ])
      expect(outcome).toBe('permission_denied')
      expect(parse).not.toHaveBeenCalled()
    } finally {
      blocked.resolve(Uint8Array.of(1))
      await transfer.catch(() => {})
    }
  })

  it('handles two large images without interleaving their blocks', async () => {
    const { media, allow, parse } = fixture()
    allow()
    const size = 3 * 1024 * 1024
    const { ticket } = media.issue(remote, [size, size])
    const seen = [0, 0]
    const result = await media.receive(remote, ticket, async (index, offset, limit) => {
      expect(index).toBe(seen[0] === size ? 1 : 0)
      expect(offset).toBe(seen[index])
      expect(limit).toBe(MEDIA_LIMITS.chunkBytes)
      seen[index] = offset + limit
      return new Uint8Array(limit).fill(index + 1)
    })
    expect(seen).toEqual([size, size])
    expect(result).toHaveLength(2)
    expect(parse).toHaveBeenCalledTimes(2)
    media.clear()
  })

  it('stops on revocation, disconnect, page close or reload while reading', async () => {
    for (const reason of ['grant', 'port', 'page', 'reload', 'permission']) {
      const { media, allow, state, parse } = fixture()
      allow()
      const { ticket } = media.issue(remote, [2])
      const pull = vi.fn(async () => {
        if (reason === 'grant') media.setImportGrant(remote.pluginId, state.device, false)
        if (reason === 'port') media.portClosed(remote.portId)
        if (reason === 'page') media.close(remote)
        if (reason === 'reload') state.generation++
        if (reason === 'permission') state.granted = false
        return Uint8Array.of(1)
      })
      await expect(media.receive(remote, ticket, pull)).rejects.toMatchObject(denied)
      expect(pull).toHaveBeenCalledTimes(1)
      expect(parse).not.toHaveBeenCalled()
    }
  })
})

describe('temporary plugin media', () => {
  it('cancels a pending decoder and ignores late results', async () => {
    const requests: { type: string; id: string }[] = []
    const parser = new MediaParser((message) => {
      if (message.type === 'host:plugin-media-parse' || message.type === 'host:plugin-media-cancel')
        requests.push({ type: message.type, id: message.id })
    })
    const controller = new AbortController()
    const first = parser.parse(pixel, controller.signal)
    controller.abort()
    await expect(first).resolves.toBeNull()
    expect(requests[1]).toEqual({ type: 'host:plugin-media-cancel', id: requests[0]!.id })
    const next = parser.parse(pixel, new AbortController().signal)
    parser.finish(requests[0]!.id, parsed)
    parser.finish(requests[2]!.id, null)
    await expect(next).resolves.toBeNull()
  })

  it('limits outstanding transfers and frees reservations on disconnect', () => {
    const { media, allow } = fixture()
    allow()
    media.issue(remote, [1])
    media.issue(remote, [1])
    expect(() => media.issue(remote, [1])).toThrowError(expect.objectContaining({ code: 'busy' }))
    media.portClosed(remote.portId)
    expect(media.issue({ ...remote, portId: 'new' }, [1])).toHaveProperty('ticket')
    media.clear()
  })

  it('keeps user files and previous references intact across a parser crash', async () => {
    const { media, parse } = fixture()
    const dir = await mkdtemp(join(await realpath(tmpdir()), 'media-'))
    const file = join(dir, 'original')
    try {
      await writeFile(file, pixel)
      const [item] = await media.pick(local, [file])
      expect(item).toEqual({
        ref: expect.any(String),
        expiresAt: 900000,
        bytes: pixel.length,
        width: 1,
        height: 1,
        mime: 'image/png',
      })
      parse.mockResolvedValueOnce(parsed).mockResolvedValueOnce(null)
      await expect(media.pick(local, [file, file])).rejects.toMatchObject({ code: 'unavailable' })
      expect(await readFile(file)).toEqual(Buffer.from(pixel))
      expect(media.describe(local, [item!.ref])).toEqual([item])
      expect(media.open(local, item!.ref).data).toEqual(pixel)
      await expect(media.pick(local, [dir])).rejects.toThrow()
      if (process.platform !== 'win32') {
        const link = join(dir, 'link')
        await symlink(file, link)
        await expect(media.pick(local, [link])).rejects.toThrow()
      }
      expect(parse).toHaveBeenCalledTimes(3)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('does not accept a local path from a paired device or expose raw bytes to scripts', async () => {
    const { media, allow, state } = fixture()
    allow()
    await expect(media.pick(remote, ['/unknown'])).rejects.toMatchObject(denied)
    const [item] = await media.pick(local, [pixel])
    const refs = [item!.ref]
    expect(media.describe(remote, refs)).toEqual([])
    expect(media.release({ ...local, instance: 'another' }, refs)).toBe(0)
    expect(media.describe(local, ['pf_old'])).toEqual([])
    media.open(local, item!.ref).data.fill(0)
    expect(media.open(local, item!.ref).data[0]).toBe(137)
    state.now = item!.expiresAt
    expect(media.describe(local, refs)).toEqual([])
    expect(() => media.open(local, item!.ref)).toThrow()
  })

  it('permits one job snapshot after page close but never after revocation or cancellation', async () => {
    const { media, allow } = fixture()
    allow()
    for (const outcome of ['confirmed', 'cancelled', 'revoked']) {
      const { ticket } = media.issue(remote, [1])
      const [item] = await media.receive(remote, ticket, async () => Uint8Array.of(42))
      const refs = [item!.ref]
      media.pin(remote, refs, outcome)
      media.close(remote)
      expect(media.describe(remote, refs)).toEqual([])
      expect(() => media.take(local, outcome)).toThrow()
      if (outcome === 'confirmed') expect(media.take(remote, outcome)[0]!.data).toEqual(pixel)
      if (outcome === 'cancelled') media.unpin(outcome)
      if (outcome === 'revoked') media.setImportGrant(remote.pluginId, 'phone', false)
      expect(() => media.take(remote, outcome)).toThrow()
    }
  })

  it('names what is wrong with an image by its content, never by its name', async () => {
    const { media, parse } = fixture()
    const named = join(await realpath(await tempFolder('media-type-')), 'photo.png')
    await writeFile(named, 'text, whatever its name says')
    const huge = pixel.slice()
    new DataView(huge.buffer).setUint32(16, MEDIA_LIMITS.edge + 1)
    parse.mockResolvedValue(null)
    await expect(media.pick(local, [named])).rejects.toBeInstanceOf(UnsupportedImage)
    await expect(media.pick(local, [huge])).rejects.toMatchObject({ code: 'too_large' })
    // The decoder's own failure says nothing of a sound image.
    await expect(media.pick(local, [pixel])).rejects.toMatchObject({ code: 'unavailable' })
    parse.mockResolvedValue(parsed)
    const others = ['image/jpeg', 'image/webp'] as const
    await expect(media.pick(local, [pixel], others)).rejects.toBeInstanceOf(UnsupportedImage)
    await expect(media.pick(local, [pixel], ['image/png'])).resolves.toHaveLength(1)
  })

  it('names images only for the page they were chosen on, or for all of its plugin', async () => {
    const { media, state } = fixture()
    const [mine] = await media.pick(local, [pixel])
    const [behind] = await media.pick({ ...local, instance: 'behind' }, [pixel])
    const [foreign] = await media.pick({ ...local, pluginId: 'other' }, [pixel])
    const plugin = { pluginId: local.pluginId }
    expect(media.describe(local, [mine!.ref])).toEqual([mine])
    expect(media.describe(plugin, [behind!.ref, mine!.ref])).toEqual([behind, mine])
    for (const [scope, ref] of [
      [local, behind],
      [local, foreign],
      [plugin, foreign],
      [{ pluginId: '' }, mine],
    ] as const) {
      expect(media.describe(scope, [ref!.ref])).toEqual([])
      expect(media.release(scope, [ref!.ref])).toBe(0)
    }
    for (const origin of [
      { ...local, instance: 'behind' },
      { ...local, pluginId: 'other' },
    ])
      expect(() => media.pin(origin, [mine!.ref], 'job')).toThrowError(
        expect.objectContaining(denied),
      )
    // One that is not the caller's, or is gone, keeps none of the others.
    const mixed = [foreign!.ref, 'pm_gone', mine!.ref, mine!.ref]
    expect(media.describe(local, mixed.slice(0, 3))).toEqual([mine])
    expect(media.release(local, mixed)).toBe(1)
    expect(media.describe(plugin, [mine!.ref, behind!.ref])).toEqual([behind])
    expect(media.describe({ pluginId: 'other' }, [foreign!.ref])).toEqual([foreign])
    // Not being allowed to know is not the same as holding none.
    state.granted = false
    const unknown = () => media.describe(plugin, [behind!.ref])
    expect(unknown).toThrowError(expect.objectContaining(denied))
    state.granted = true
    state.generation++
    expect(unknown()).toEqual([])
  })

  it('is full of the images a plugin holds, until they end or go', async () => {
    const { media, state } = fixture()
    const fill = () => media.pick(local, Array<Uint8Array>(MEDIA_LIMITS.items).fill(pixel))
    const refs = (await fill()).map(({ ref }) => ref)
    expect(media.full(local.pluginId)).toBe(true)
    expect(media.full('other')).toBe(false)
    await expect(media.pick(local, [pixel])).rejects.toMatchObject({ code: 'busy' })
    media.release(local, refs.slice(0, 1))
    expect(media.full(local.pluginId)).toBe(false)
    await media.pick(local, [pixel])
    state.now = MEDIA_LIMITS.referenceMs
    expect(media.full(local.pluginId)).toBe(false)
    await fill()
    media.close(local)
    await expect(fill()).resolves.toHaveLength(MEDIA_LIMITS.items)
  })

  it('rechecks authority after processing and invalidates references on release', async () => {
    const { media, state, parse } = fixture()
    const [item] = await media.pick(local, [pixel])
    media.release(local, [item!.ref])
    expect(() => media.open(local, item!.ref)).toThrow()
    parse.mockImplementationOnce(async () => {
      state.granted = false
      return parsed
    })
    await expect(media.pick(local, [pixel])).rejects.toMatchObject(denied)
  })
})

describe('host plugin media integration', () => {
  interface MediaHostHandle {
    host: AgentHost
    dir: string
    sent: HostToMain[]
    connect(device?: PortDevice): { port: TestPort; portId: string }
    stop(): Promise<void>
  }

  const hosts: MediaHostHandle[] = []
  const pairedDevice: PortDevice = {
    id: '0123456789abcdef0123456789abcdef',
    name: 'Test Phone',
  }

  afterEach(async () => {
    for (const handle of hosts.splice(0)) await handle.stop()
  })

  async function startMediaHost(options: {
    isDesktopApp: boolean
    onParse?: (
      message: Extract<HostToMain, { type: 'host:plugin-media-parse' }>,
      host: AgentHost,
    ) => void
    onCancel?: (id: string, host: AgentHost) => void
  }): Promise<MediaHostHandle> {
    const dir = await tempFolder('kettu-plugin-media-host-')
    const project = join(dir, 'project')
    await mkdir(project, { recursive: true })
    const module = await loadFakeAgent()
    const launcher = inProcessLauncher(module)
    const sent: HostToMain[] = []
    let started: AgentHost | null = null
    const plugins = new TestPluginHost((port) => started?.connectPluginHost(port))
    const pluginSecrets: Record<string, Record<string, string>> = {}

    const host = await AgentHost.start({
      userDataPath: dir,
      appVersion: '0.0.0-test',
      platform: process.platform,
      nodeRuntime: electronNodeRuntime(),
      fakeAgentPath: FAKE_AGENT_MAIN,
      settings: {
        locale: 'en',
        agents: { 'fake-agent': { enabled: true } },
        addedAgents: DEFAULT_SETTINGS.addedAgents,
        disabledAgents: DEFAULT_SETTINGS.disabledAgents,
        proxy: DEFAULT_SETTINGS.proxy,
        git: DEFAULT_SETTINGS.git,
        mcp: DEFAULT_SETTINGS.mcp,
        marketplace: DEFAULT_SETTINGS.marketplace,
        startModes: DEFAULT_SETTINGS.startModes,
        idleSessions: DEFAULT_SETTINGS.idleSessions,
        workflow: DEFAULT_SETTINGS.workflow,
        startedSessions: DEFAULT_SETTINGS.startedSessions,
        usage: { fromComputer: false },
        sessionTitles: true,
        promptSuggestions: true,
        continueAfterLimit: true,
        agentPasswords: false,
        lightModel: { mode: 'small' },
        localizeUpstreamTitles: true,
        sessionTitleConstraints: '',
        thinkingTranslationModel: { mode: 'follow' },
        initialSetupDone: true,
        defaultAgent: null,
        computerUse: DEFAULT_SETTINGS.computerUse,
        downloadService: false,
      },
      baseEnv: { ...process.env },
      hasMainBrowser: options.isDesktopApp,
      isDesktopApp: options.isDesktopApp,
      send: (message) => {
        sent.push(structuredClone(message))
        if (message.type === 'host:plugin-host') plugins.want(message.run)
        if (message.type === 'host:plugin-secret') {
          const { callId, pluginId, key, value } = message
          if (key === null) delete pluginSecrets[pluginId]
          else if (value === null) delete pluginSecrets[pluginId]?.[key]
          else (pluginSecrets[pluginId] ??= {})[key] = value
          queueMicrotask(() => {
            started?.setMarketKeys({}, {}, {}, structuredClone(pluginSecrets))
            started?.pluginSecretResult(callId, null)
          })
        }
        if (message.type === 'host:settings-call') {
          const { callId } = message
          queueMicrotask(() =>
            started?.settingsResult(callId, {
              result: { file: DEFAULT_SETTINGS, desktop: options.isDesktopApp, facts: {} },
            }),
          )
        }
        if (message.type === 'host:theme-call') {
          const { callId, call } = message
          queueMicrotask(() => {
            if (call.kind === 'list') {
              started?.themeResult(callId, {
                result: {
                  kind: 'list',
                  chosen: 'kettu',
                  themes: [{ id: 'kettu', name: 'Kettu', active: true, source: 'builtin' }],
                },
              })
            } else {
              started?.themeResult(callId, { error: 'No themes store in test harness.' })
            }
          })
        }
        if (message.type === 'host:plugin-media-parse' && started) {
          options.onParse?.(message, started)
        }
        if (message.type === 'host:plugin-media-cancel' && started) {
          options.onCancel?.(message.id, started)
        }
      },
      git: null,
      launcher,
      resolveEnv: async ({ baseEnv }) => ({
        env: baseEnv,
        source: 'inherited',
        shell: null,
        durationMs: 0,
        warning: null,
      }),
      sessionRouterPath: SESSION_ROUTER,
      probeNode: async () => ({ nodeVersion: null, npmPath: null, nodePath: null }),
      detect: async (def, ctx) =>
        def.id === 'fake-agent'
          ? detectAgent(def, ctx)
          : {
              state: 'not-installed',
              detail: `${def.name} is not part of the tests`,
              reason: { kind: 'not-installed' },
            },
      protocols: {},
      agentTimings: {},
      sessionTimings: {},
      threadWorker: inThreadWorker,
      usageWorker: (file) => inUsageWorker(file),
      homeDir: dir,
    })
    started = host

    let stopped = false
    const handle: MediaHostHandle = {
      host,
      dir,
      sent,
      connect: (device) => {
        const port = new TestPort()
        const portId = host.connect(port, device ?? null)
        return { port, portId }
      },
      stop: async () => {
        if (stopped) return
        stopped = true
        await host.shutdown()
        plugins.stop()
        await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      },
    }
    hosts.push(handle)
    return handle
  }

  async function installMediaPlugin(
    handle: MediaHostHandle,
    window: TestPort,
    grantAccess: boolean,
  ): Promise<string> {
    const folder = join(handle.dir, 'photo-plugin')
    await mkdir(join(folder, 'sh.kettu'), { recursive: true })
    await writeFile(
      join(folder, 'plugin.json'),
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: 'photo-import',
        version: '1.0.0',
        extensions: {
          'sh.kettu': {
            format: 1,
            script: './sh.kettu/main.js',
            api: 1,
            actions: [{ id: 'wake', title: 'Wake' }],
          },
          'com.anzhiyu.yuyucode': {
            platform: 2,
            app: '>=0.0.0',
            requires: ['yuyu.manifest@1'],
            optional: ['yuyu.files@1'],
            optionalPermissions: ['yuyu.files.pick'],
          },
        },
      }),
    )
    await writeFile(
      join(folder, 'sh.kettu', 'main.js'),
      `kettu.on('action.run', () => ({ notice: 'ready' }))\n`,
    )
    const plan = await window.request('plugins.inspect', {
      source: { kind: 'local', path: folder },
      platform: 2,
    })
    expect(plan.blocked).toBeNull()
    const installed = await window.request('plugins.install', { token: plan.token })
    const run = await window.request('plugins.actionRun', {
      pluginId: installed.id,
      actionId: 'wake',
    })
    expect(run).toEqual({ ok: true, notice: 'ready' })
    if (grantAccess) {
      const access = handle.host.requestMediaAccess(installed.id)
      await window.until(() =>
        window.events.some((event) => event.type === 'plugins.permissionAsked'),
      )
      const askEvent = window.events.find((event) => event.type === 'plugins.permissionAsked')
      expect(askEvent?.type).toBe('plugins.permissionAsked')
      if (askEvent?.type === 'plugins.permissionAsked') {
        await window.request('plugins.answerPermission', {
          requestId: askEvent.ask.requestId,
          allow: true,
        })
      }
      await expect(access).resolves.toBe(true)
    }
    return installed.id
  }

  it('aborts an in-flight import and clears references when the plugin is disabled on the host', async () => {
    let parseCount = 0
    const activeStarted = Promise.withResolvers<string>()
    const cancelled: string[] = []
    const handle = await startMediaHost({
      isDesktopApp: true,
      onParse: (message, host) => {
        parseCount++
        if (parseCount === 1) {
          queueMicrotask(() => host.mediaParser.finish(message.id, parsed))
          return
        }
        activeStarted.resolve(message.id)
      },
      onCancel: (id) => {
        cancelled.push(id)
      },
    })
    const { port: window, portId } = handle.connect()
    const pluginId = await installMediaPlugin(handle, window, true)
    const origin: MediaOrigin = { pluginId, portId, instance: 'studio' }

    const [prior] = await handle.host.pluginMedia.pick(origin, [pixel])
    handle.host.pluginMedia.pin(origin, [prior!.ref], 'job-disable')

    const inFlight = handle.host.pluginMedia.pick(origin, [pixel])
    const inFlightOutcome = inFlight.then(
      () => 'resolved',
      (error: PluginCallError) => error.code,
    )
    const activeId = await activeStarted.promise

    await window.request('plugins.setEnabled', { pluginId, enabled: false })

    const outcome = await Promise.race([
      inFlightOutcome,
      new Promise<string>((resolve) => setImmediate(() => resolve('still_waiting'))),
    ])
    expect(outcome).toBe('permission_denied')
    expect(cancelled).toContain(activeId)
    expect(() => handle.host.pluginMedia.describe(origin, [prior!.ref])).toThrow()
    expect(() => handle.host.pluginMedia.take(origin, 'job-disable')).toThrow()
    await expect(handle.host.pluginMedia.pick(origin, [pixel])).rejects.toMatchObject(denied)
    await expect(handle.host.requestMediaAccess(pluginId)).resolves.toBe(false)
  }, 30_000)

  it('aborts an in-flight import and clears grants and references when the plugin is uninstalled on the host', async () => {
    let parseCount = 0
    const activeStarted = Promise.withResolvers<string>()
    const cancelled: string[] = []
    const handle = await startMediaHost({
      isDesktopApp: true,
      onParse: (message, host) => {
        parseCount++
        if (parseCount === 1) {
          queueMicrotask(() => host.mediaParser.finish(message.id, parsed))
          return
        }
        activeStarted.resolve(message.id)
      },
      onCancel: (id) => {
        cancelled.push(id)
      },
    })
    const { port: window, portId } = handle.connect()
    const { portId: pairedPortId } = handle.connect(pairedDevice)
    const pluginId = await installMediaPlugin(handle, window, true)
    const origin: MediaOrigin = { pluginId, portId, instance: 'studio' }
    const pairedOrigin: MediaOrigin = { pluginId, portId: pairedPortId, instance: 'studio' }

    const [prior] = await handle.host.pluginMedia.pick(origin, [pixel])
    handle.host.pluginMedia.pin(origin, [prior!.ref], 'job-uninstall')
    handle.host.pluginMedia.setImportGrant(pluginId, pairedDevice.id, true)
    const { ticket } = handle.host.pluginMedia.issue(pairedOrigin, [pixel.byteLength])

    const inFlight = handle.host.pluginMedia.pick(origin, [pixel])
    const inFlightError = inFlight.then(
      () => null,
      (error: unknown) => error,
    )
    const activeId = await activeStarted.promise

    await window.request('plugins.uninstall', { pluginId })

    expect(await inFlightError).toMatchObject(denied)
    expect(cancelled).toContain(activeId)
    expect(() => handle.host.pluginMedia.describe(origin, [prior!.ref])).toThrow()
    expect(() => handle.host.pluginMedia.take(origin, 'job-uninstall')).toThrow()
    await expect(
      handle.host.pluginMedia.receive(pairedOrigin, ticket, async () => pixel),
    ).rejects.toMatchObject(denied)
    await expect(handle.host.pluginMedia.pick(origin, [pixel])).rejects.toMatchObject(denied)
    await expect(handle.host.requestMediaAccess(pluginId)).resolves.toBe(false)
  }, 30_000)

  it('declines local and paired imports on a headless host without invoking the decoder', async () => {
    const parseCalls: string[] = []
    const handle = await startMediaHost({
      isDesktopApp: false,
      onParse: (message) => {
        parseCalls.push(message.id)
      },
    })
    const { port: localPort, portId: localPortId } = handle.connect()
    const { portId: pairedPortId } = handle.connect(pairedDevice)
    const pluginId = await installMediaPlugin(handle, localPort, false)

    await expect(handle.host.requestMediaAccess(pluginId)).resolves.toBe(false)
    expect(localPort.events.some((event) => event.type === 'plugins.permissionAsked')).toBe(false)

    await expect(
      handle.host.pluginMedia.pick({ pluginId, portId: localPortId, instance: 'page' }, [pixel]),
    ).rejects.toMatchObject(denied)

    handle.host.pluginMedia.setImportGrant(pluginId, pairedDevice.id, true)
    expect(() =>
      handle.host.pluginMedia.issue({ pluginId, portId: pairedPortId, instance: 'page' }, [1]),
    ).toThrowError(expect.objectContaining(denied))
    expect(parseCalls).toEqual([])
  }, 30_000)

  it('cancels a queued import on the host without disturbing the active import and allows immediate retry', async () => {
    const seenParses: string[] = []
    const cancelled: string[] = []
    const waiters: (() => void)[] = []
    const waitForParses = (count: number) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (seenParses.length >= count) resolve()
          else waiters.push(check)
        }
        check()
      })

    const handle = await startMediaHost({
      isDesktopApp: true,
      onParse: (message) => {
        seenParses.push(message.id)
        for (const notify of waiters.splice(0)) notify()
      },
      onCancel: (id) => {
        cancelled.push(id)
      },
    })
    const { port: window, portId } = handle.connect()
    const pluginId = await installMediaPlugin(handle, window, true)
    const origin1: MediaOrigin = { pluginId, portId, instance: 'page-1' }
    const origin2: MediaOrigin = { pluginId, portId, instance: 'page-2' }
    const origin3: MediaOrigin = { pluginId, portId, instance: 'page-3' }

    const first = handle.host.pluginMedia.pick(origin1, [pixel])
    await waitForParses(1)
    const firstId = seenParses[0]!

    const queued = handle.host.pluginMedia.pick(origin2, [pixel])
    await waitForParses(2)
    const queuedId = seenParses[1]!

    // Both transfer slots are busy while one import is active and one is queued.
    await expect(handle.host.pluginMedia.pick(origin3, [pixel])).rejects.toMatchObject({
      code: 'busy',
    })

    // Closing the queued page cancels only the queued import and releases its slot immediately.
    const queuedResult = queued.then(
      () => 'resolved',
      (error: PluginCallError) => error.code,
    )
    handle.host.pluginMedia.close(origin2)
    const queuedOutcome = await Promise.race([
      queuedResult,
      new Promise<string>((resolve) => setImmediate(() => resolve('still_waiting'))),
    ])
    expect(queuedOutcome).toBe('permission_denied')
    expect(cancelled).toEqual([queuedId])

    // Retrying immediately while the first import is still decoding succeeds.
    const retry = handle.host.pluginMedia.pick(origin2, [pixel])
    await waitForParses(3)
    const retryId = seenParses[2]!
    expect(retryId).not.toBe(queuedId)

    handle.host.mediaParser.finish(firstId, parsed)
    handle.host.mediaParser.finish(retryId, parsed)
    const [firstRefs, retryRefs] = await Promise.all([first, retry])
    expect(firstRefs).toHaveLength(1)
    expect(retryRefs).toHaveLength(1)
    expect(handle.host.pluginMedia.describe(origin1, [firstRefs[0]!.ref])).toEqual(firstRefs)
    expect(handle.host.pluginMedia.describe(origin2, [retryRefs[0]!.ref])).toEqual(retryRefs)
  }, 30_000)
})
