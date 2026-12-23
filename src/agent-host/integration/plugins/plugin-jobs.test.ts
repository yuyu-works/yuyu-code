// End-to-end integration tests for platform 2 managed plugin jobs (`yuyu.jobs@1`):
// real QuickJS sandbox + PluginHostClient + PluginPages + PluginJobs + PluginMedia +
// PluginChannels isolation + real TLS server with 2x3 MiB inputs and 12 MiB streaming response.

import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { HostEvent } from '@shared/agent-host'
import { type AgentToPluginHost, type PluginHostToAgent } from '@shared/plugin-host'
import { PLUGIN_JOB_LIMITS, type PluginJobConsentAsk } from '@shared/plugin-jobs'
import { pageTrigger } from '@shared/plugin-pages'
import type { PlatformOperation } from '@shared/plugin-platform'
import type { PortChannel } from '@shared/port-channel'
import { executeManagedSend } from '../../../main/plugin-job-network'
import { runParserTask } from '../../../main/plugin-job-parser-worker'
import { loadEngine, type Engine } from '../../../plugin-host/engine'
import { createPluginService, type PluginService } from '../../../plugin-host/start'
import { parseManifest } from '../../plugins/manifest'
import { PluginChannels } from '../../plugin-runtime/channels'
import { PluginHostClient } from '../../plugin-runtime/client'
import { createPluginApi, type PluginApiDeps } from '../../plugin-runtime/functions'
import { PluginJobs, type JobParsedOutput, type PluginJobsDeps } from '../../plugin-runtime/jobs'
import { PluginMedia } from '../../plugin-runtime/media'
import { PluginPages } from '../../plugin-runtime/pages'
import { startTestHost } from '../../testing/harness'
import { tempFolder } from '../../testing/temp'

vi.setConfig({ testTimeout: 60_000 })

let engine: Engine
let certDir = ''
let tlsCert = ''
let tlsKey = ''

beforeAll(async () => {
  const wasm = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
  engine = await loadEngine(new Uint8Array(await readFile(wasm)))
  certDir = await mkdtemp(path.join(os.tmpdir(), 'yuyu-e2e-jobs-tls-'))
  const keyPath = path.join(certDir, 'key.pem')
  const certPath = path.join(certDir, 'cert.pem')
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-days',
    '1',
    '-nodes',
    '-subj',
    '/CN=images.example.com',
    '-addext',
    'subjectAltName=DNS:images.example.com,IP:127.0.0.1',
  ])
  tlsKey = await readFile(keyPath, 'utf8')
  tlsCert = await readFile(certPath, 'utf8')
})

afterAll(async () => {
  if (certDir) await rm(certDir, { recursive: true, force: true })
})

interface End<Out> extends PortChannel<Out> {
  raw(message: unknown): void
}

function pair(): [End<AgentToPluginHost>, End<PluginHostToAgent>] {
  const end = <Out>(): End<Out> & { peer: End<unknown> | null; deliver(data: unknown): void } => {
    let listener: ((data: unknown) => void) | null = null
    const queued: unknown[] = []
    const closers: (() => void)[] = []
    let open = true
    const self = {
      peer: null as End<unknown> | null,
      deliver: (data: unknown) => (listener ? listener(data) : queued.push(data)),
      raw: (message: unknown) => {
        if (!open) return
        const copy: unknown = JSON.parse(JSON.stringify(message))
        const peer = self.peer as unknown as { deliver(data: unknown): void }
        queueMicrotask(() => peer.deliver(copy))
      },
      send: (message: Out) => self.raw(message),
      onMessage: (next: (data: unknown) => void) => {
        listener = next
        for (const data of queued.splice(0)) next(data)
      },
      onClose: (next: () => void) => closers.push(next),
      close: () => {
        if (!open) return
        open = false
        const peer = self.peer as unknown as { closed(): void }
        queueMicrotask(() => peer.closed())
      },
      closed: () => {
        open = false
        for (const closer of closers) closer()
      },
    }
    return self
  }
  const a = end<AgentToPluginHost>()
  const b = end<PluginHostToAgent>()
  a.peer = b
  b.peer = a
  return [a, b]
}

const TINY_PNG = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
)
const TINY_WEBP = new Uint8Array(
  Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64'),
)

function makeManifest(operation?: Pick<PlatformOperation, 'body' | 'parameters'>) {
  return JSON.stringify({
    $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
    name: 'image-studio',
    displayName: 'Image Studio',
    extensions: {
      'sh.kettu': { format: 1, script: './sh.kettu/main.js', api: 1 },
      'com.anzhiyu.yuyucode': {
        app: '*',
        platform: 2,
        requires: ['yuyu.manifest@1', 'yuyu.pages@1', 'yuyu.profiles@1', 'yuyu.jobs@1'],
        permissions: ['yuyu.pages', 'yuyu.profiles.use', 'yuyu.jobs.submit'],
        settings: [{ key: 'token', type: 'secret', title: 'Token' }],
        pages: [{ id: 'studio', title: 'Studio' }],
        profiles: [
          {
            id: 'openai',
            kind: 'endpoint',
            auth: 'bearer',
            secret: {
              key: 'apiKey',
              type: 'secret',
              title: 'API Key',
              access: 'inject',
              sync: false,
            },
            downloadDomains: ['cdn.example.com'],
            operations: [
              {
                id: 'edit',
                method: 'POST',
                path: 'v1/images/edits',
                body: 'multipart',
                parameters: [
                  { name: 'model', from: 'profile.model' },
                  { name: 'prompt', from: 'request.prompt', type: 'string', maxLength: 8000 },
                  {
                    name: 'n',
                    from: 'request.n',
                    type: 'integer',
                    minimum: 1,
                    maximum: 4,
                    default: 1,
                  },
                  { name: 'image[]', each: 'refs', minItems: 0, maxItems: 4 },
                ],
                result: {
                  kind: 'json',
                  each: 'data[]',
                  firstOf: [{ field: 'b64_json', as: 'base64' }],
                },
                ...operation,
              },
            ],
          },
        ],
      },
    },
  })
}

function makePlatform(operation?: Pick<PlatformOperation, 'body' | 'parameters'>) {
  const versions = { kettu: '0.1.85', app: '0.3.0', profiles: true }
  return parseManifest(makeManifest(operation), versions).platform!
}

const PLUGIN_ID = 'p0123456789ab'
const SECRET_MARKER = 'sk-e2e-never-leak-to-quickjs-99999'

async function waitFor<T>(fn: () => T | undefined | null, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = fn()
    if (val !== undefined && val !== null) return val
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('Timed out waiting for condition')
}

describe('platform 2 managed plugin jobs end-to-end (QuickJS + pages + TLS + recovery)', () => {
  it('runs a 2x3 MiB multipart upload and 12 MiB streaming response through QuickJS with strictly 1 POST and rejects forbidden approvals', async () => {
    const workDir = await tempFolder('yuyu-e2e-jobs-run-')
    let posts = 0
    let lastAuthHeader = ''
    let lastRequestBytes = 0
    const server = https.createServer({ key: tlsKey, cert: tlsCert }, (req, res) => {
      if (req.method === 'POST' && req.url === '/v1/images/edits') {
        posts++
        lastAuthHeader = String(req.headers.authorization ?? '')
        let size = 0
        req.on('data', (chunk: Buffer) => {
          size += chunk.byteLength
        })
        req.on('end', () => {
          lastRequestBytes = size
          // Stream a ~12 MiB JSON response carrying a real 9 MiB binary payload as base64.
          const rawImage = Buffer.alloc(9 * 1024 * 1024, 0x5a)
          const b64 = rawImage.toString('base64') // ~12 MiB ASCII
          res.writeHead(200, { 'content-type': 'application/json' })
          res.write('{"data":[{"b64_json":"')
          const step = 256 * 1024
          for (let offset = 0; offset < b64.length; offset += step) {
            res.write(b64.slice(offset, offset + step))
          }
          res.end('"}]}')
        })
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const targetUrl = `https://images.example.com:${port}/v1/images/edits`

    const platform = makePlatform()
    let currentClock = 10_000
    const sentEvents: { ports: string[]; event: HostEvent }[] = []
    const serviceRef: { current: PluginService | null } = { current: null }

    const media = new PluginMedia({
      device: (portId) => (portId.startsWith('win-') ? null : portId),
      generation: () => 1,
      parse: async (bytes) => ({
        mime: 'image/png',
        width: 512,
        height: 512,
        data: new Uint8Array(bytes),
        thumbnail: new Uint8Array(TINY_WEBP),
      }),
    })

    const clientRef: { current: PluginHostClient | null } = { current: null }
    const jobsDeps: PluginJobsDeps = {
      dir: path.join(workDir, 'jobs'),
      hostLabel: () => 'Test Mac',
      isDesktopApp: () => true,
      owner: (id) =>
        id === PLUGIN_ID
          ? {
              pluginId: PLUGIN_ID,
              title: 'Image Studio',
              source: { kind: 'local', path: workDir },
              epoch: 'epoch-1',
              revision: 'rev-1',
              platform,
              permissions: ['yuyu.pages', 'yuyu.profiles.use', 'yuyu.jobs.submit'],
            }
          : null,
      windows: () => ['win-1'],
      isLocalWindow: (portId) => portId === 'win-1',
      send: (ports, event) => sentEvents.push({ ports: [...ports], event }),
      emitPluginEvent: (pluginId, event, payload) => {
        void clientRef.current?.deliverEvent(pluginId, event, payload).catch(() => {})
      },
      pinMedia: (origin, refs, job) => media.pin(origin, refs, job),
      takeMedia: (origin, job) => media.take(origin, job),
      unpinMedia: (job) => media.unpin(job),
      prepareProfile: async () => ({
        ok: true,
        profileLabel: 'OpenAI Images',
        model: 'gpt-image-1',
        target: targetUrl,
        auth: 'bearer',
        templateId: 'openai',
        downloadDomains: ['cdn.example.com'],
        bindingDigest: 'bind-v1',
      }),
      executeJob: async (input) => {
        await mkdir(input.outputDir, { recursive: true })
        const responseFile = path.join(input.outputDir, 'response.bin')
        const res = await executeManagedSend(
          {
            target: input.target,
            auth: 'bearer',
            secret: SECRET_MARKER,
            bodySpec: input.bodySpec,
            inputs: input.inputFiles,
            responseFile,
            timeoutMs: 30_000,
            signal: new AbortController().signal,
          },
          {
            env: () => ({}),
            resolveSystemProxy: async () => null,
            lookup: ((_host: string, options: unknown, cb: unknown) => {
              const callback = (typeof options === 'function' ? options : cb) as (
                err: null,
                address: string | { address: string; family: number }[],
                family?: number,
              ) => void
              if (typeof options === 'object' && options && (options as { all?: boolean }).all) {
                callback(null, [{ address: '127.0.0.1', family: 4 }])
              } else {
                callback(null, '127.0.0.1', 4)
              }
            }) as never,
            allowTestLoopback: true,
            ca: tlsCert,
          },
        )
        if (!res.ok) return { ok: false, sent: res.sent, failureCode: res.failureCode }

        const parsed = await runParserTask({
          responseFile,
          contentEncoding: res.contentEncoding,
          resultSpec: input.resultSpec,
          outputDir: input.outputDir,
        })
        if (!parsed.ok) return { ok: false, sent: true, failureCode: parsed.errorCode }
        const outputs: JobParsedOutput[] = []
        for (const item of parsed.items) {
          if (item.kind === 'binary' && item.filePath) {
            const raw = await readFile(item.filePath)
            expect(raw.byteLength).toBe(9 * 1024 * 1024)
            outputs.push({
              index: item.index,
              kind: 'image',
              image: {
                mime: 'image/png',
                width: 1024,
                height: 1024,
                data: TINY_PNG,
                thumbnail: TINY_WEBP,
              },
            })
          }
        }
        return { ok: true, sent: true, outputs }
      },
      pollJob: async () => ({ ok: false, sent: false, failureCode: 'unavailable' }),
      downloadItem: async () => ({ ok: false, errorCode: 'unavailable' }),
      abortCall: () => {},
      now: () => currentClock,
    }

    const jobs = new PluginJobs(jobsDeps)
    await jobs.recover()

    const scriptSource = `
      let timerError = null
      let dataError = null
      let eventError = null
      const jobChanges = []
      let lastSubmitted = null
      let currentRefs = []

      exports.setPickedRefs = (refs) => {
        currentRefs = refs
        return true
      }

      kettu.on('yuyu.job.changed', (ev) => {
        jobChanges.push(ev)
      })

      kettu.on('app.locale', () => {
        kettu.call('yuyu.jobs.submit', {
          profile: 'prof-1',
          revision: 1,
          operation: 'edit',
          request: { prompt: 'from event' },
        }).then(
          () => { eventError = 'unexpected_ok' },
          (err) => { eventError = err.code || err.message },
        )
      })

      kettu.on('yuyu.page.data', async () => {
        try {
          await kettu.call('yuyu.jobs.submit', {
            profile: 'prof-1',
            revision: 1,
            operation: 'edit',
            request: { prompt: 'from data' },
          })
          dataError = 'unexpected_ok'
        } catch (err) {
          dataError = err.code || err.message
        }
        return {
          body: [
            {
              type: 'form',
              children: [
                { type: 'mediaPicker', id: 'refs', items: currentRefs, maxItems: 4 },
              ],
              submit: { type: 'button', action: 'generate', label: 'Generate' },
            },
            { type: 'button', action: 'generate-library', label: 'Save to Library' },
          ],
        }
      })

      kettu.on('yuyu.page.action', async (req) => {
        if (req.action === 'generate-library') {
          try {
            await kettu.call('yuyu.jobs.submit', {
              profile: 'prof-1',
              revision: 1,
              operation: 'edit',
              request: { prompt: 'needs library' },
              collection: 'studio',
            })
            return { notice: 'unexpected_ok' }
          } catch (err) {
            return { notice: 'err:' + (err.code || err.message) }
          }
        }
        setTimeout(() => {
          kettu.call('yuyu.jobs.submit', {
            profile: 'prof-1',
            revision: 1,
            operation: 'edit',
            request: { prompt: 'from timer' },
          }).then(
            () => { timerError = 'unexpected_ok' },
            (err) => { timerError = err.code || err.message },
          )
        }, 10)
        const refs = Array.isArray(req.values?.refs) ? req.values.refs : []
        const res = await kettu.call('yuyu.jobs.submit', {
          profile: 'prof-1',
          revision: 1,
          operation: 'edit',
          request: { prompt: 'two refs 12MiB test', n: 1 },
          ...(refs.length ? { refs } : {}),
        })
        lastSubmitted = res
        return { notice: res.job + ':' + res.state }
      })

      exports.inspectState = async () => ({
        timerError,
        dataError,
        eventError,
        jobChanges,
        lastSubmitted,
        snapshot: lastSubmitted ? await kettu.call('yuyu.jobs.get', { job: lastSubmitted.job }) : null,
        listed: await kettu.call('yuyu.jobs.list', { limit: 10 }),
      })
    `

    const scripts = new Map([[`/${PLUGIN_ID}.js`, scriptSource]])
    const apiDeps: PluginApiDeps = {
      locale: () => 'zh-CN',
      colorMode: () => 'dark',
      sessions: {} as PluginApiDeps['sessions'],
      own: {
        setting: () => '',
        secret: () => null,
        storage: {
          get: async () => null,
          set: async () => null,
          delete: async () => null,
          keys: async () => [],
        },
        setStatus: () => {},
      },
      channels: { answer: vi.fn() },
      jobs: {
        available: () => true,
        submit: (ctx, input) => jobs.submit(ctx, input),
        get: (id, input) => jobs.get(id, input),
        list: (id, input) => jobs.list(id, input),
        cancel: (id, input) => jobs.cancel(id, input),
        retryDownload: (id, input) => jobs.retryDownload(id, input),
      },
    }

    const client = new PluginHostClient({
      want: (run) => {
        if (!run) {
          serviceRef.current?.stop()
          return
        }
        queueMicrotask(() => {
          serviceRef.current = createPluginService({
            engine,
            readScript: async (p) => scripts.get(p)!,
            log: () => {},
            limits: { callMs: 2_000, answerMs: 10_000 },
          })
          const [agentEnd, hostEnd] = pair()
          serviceRef.current.connect(hostEnd)
          client.attach(agentEnd)
        })
      },
      functions: createPluginApi(apiDeps),
      log: () => {},
      timings: { startMs: 2_000, idleStopMs: 30_000, crashWindowMs: 5_000 },
    })
    clientRef.current = client

    client.register(
      {
        id: PLUGIN_ID,
        scriptPath: `/${PLUGIN_ID}.js`,
        activation: [pageTrigger('studio'), 'command:run'],
      },
      ['yuyu.pages', 'yuyu.profiles.use', 'yuyu.jobs.submit'],
    )

    const pages = new PluginPages({
      client,
      pages: (id) => (id === PLUGIN_ID ? { generation: 'g1', pages: [{ id: 'studio' }] } : null),
      locale: () => 'zh-CN',
      window: (portId) => portId === 'win-1',
      send: () => {},
      closed: () => {},
      log: () => {},
    })

    const channels = new PluginChannels({
      routes: () => [],
      deliver: () => {},
      relay: vi.fn(),
      title: () => 'Image Studio',
      plain: () => 'Notice',
    })

    try {
      // 1. Open page (`yuyu.page.data` tries to submit -> must be denied).
      const opened = await pages.data(
        { portId: 'win-1' },
        { pluginId: PLUGIN_ID, pageId: 'studio', widthClass: 'wide' },
      )
      expect(opened.result.ok).toBe(true)

      // 2. Background event `app.locale` tries to submit -> must be denied.
      await client.deliverEvent(PLUGIN_ID, 'app.locale', { locale: 'en' })

      // 3. Collection without `yuyu.library` permission -> denied inside live action.
      const libAttempt = await pages.action(
        { portId: 'win-1' },
        {
          pluginId: PLUGIN_ID,
          instance: opened.instance,
          revision: opened.revision,
          action: 'generate-library',
          actionId: 'act_lib_denied_1',
          values: {},
        },
      )
      expect(libAttempt.result).toEqual({ ok: true, value: { notice: 'err:permission_denied' } })

      // 4. Pick two 3 MiB reference images via Step D's PluginMedia (QuickJS never sees bytes),
      //    then refresh page data so the form's mediaPicker draws them.
      const refFile1 = path.join(workDir, 'ref1.png')
      const refFile2 = path.join(workDir, 'ref2.png')
      await writeFile(refFile1, Buffer.alloc(3 * 1024 * 1024, 0x11))
      await writeFile(refFile2, Buffer.alloc(3 * 1024 * 1024, 0x22))
      const picked = await media.pick(
        { pluginId: PLUGIN_ID, portId: 'win-1', instance: opened.instance },
        [refFile1, refFile2],
      )
      expect(picked).toHaveLength(2)
      await client.call(PLUGIN_ID, 'setPickedRefs', [
        picked.map((p) => ({ ref: p.ref, width: p.width, height: p.height })),
      ])
      const refreshed = await pages.data(
        { portId: 'win-1' },
        { pluginId: PLUGIN_ID, pageId: 'studio', instance: opened.instance, widthClass: 'wide' },
      )
      expect(refreshed.result.ok).toBe(true)

      // 5. Submit from `yuyu.page.action` with explicit `actionId` (and replay same `actionId` twice!).
      const actionReq = {
        pluginId: PLUGIN_ID,
        instance: opened.instance,
        revision: refreshed.revision,
        action: 'generate',
        actionId: 'act_same_click_12345',
        values: { refs: picked.map((p) => p.ref) },
      }
      const firstSubmit = await pages.action({ portId: 'win-1' }, actionReq)
      const secondSubmit = await pages.action({ portId: 'win-1' }, actionReq)
      expect(firstSubmit.result.ok).toBe(true)
      expect(secondSubmit.result).toEqual(firstSubmit.result)

      // Wait for the setTimeout inside QuickJS to fire and fail.
      await new Promise((r) => setTimeout(r, 60))

      const consentAsk = sentEvents.find((e) => e.event.type === 'plugins.jobConsentAsked')
        ?.event as { type: 'plugins.jobConsentAsked'; ask: PluginJobConsentAsk } | undefined
      expect(consentAsk).toBeDefined()
      expect(consentAsk!.ask.thumbnails).toHaveLength(2)
      expect(posts).toBe(0)

      // 6. Forbidden approval paths must NEVER approve or send POST.
      await expect(
        jobs.answerConsent(
          { job: consentAsk!.ask.job, token: consentAsk!.ask.token, allow: true },
          'device-remote-1',
        ),
      ).rejects.toMatchObject({ code: 'permission_denied' })

      await expect(
        Promise.resolve().then(() =>
          channels.answer(PLUGIN_ID, consentAsk!.ask.job, 'allow_once', 'Channel'),
        ),
      ).rejects.toThrow()

      // Rapid click < 500 ms after card creation must be rejected.
      currentClock += 200
      await expect(
        jobs.answerConsent(
          { job: consentAsk!.ask.job, token: consentAsk!.ask.token, allow: true },
          'win-1',
        ),
      ).rejects.toMatchObject({ code: 'busy' })
      expect(posts).toBe(0)

      // 7. Approve after 500 ms from local window, then immediately close page / disconnect window!
      currentClock += PLUGIN_JOB_LIMITS.consentArmMs
      const approved = await jobs.answerConsent(
        { job: consentAsk!.ask.job, token: consentAsk!.ask.token, allow: true },
        'win-1',
      )
      expect(approved).toEqual({ outcome: 'accepted' })

      // Even if the user closes the page immediately after approving, the job still finishes cleanly once.
      pages.portClosed('win-1')

      const finalCard = await waitFor(() => {
        const card = jobs.jobCard(PLUGIN_ID, consentAsk!.ask.job, 'win-1')
        return card &&
          (card.state === 'succeeded' || card.state === 'failed' || card.state === 'cancelled')
          ? card
          : null
      })
      expect(finalCard.state).toBe('succeeded')

      expect(posts).toBe(1)
      expect(lastAuthHeader).toBe(`Bearer ${SECRET_MARKER}`)
      expect(lastRequestBytes).toBeGreaterThan(6 * 1024 * 1024)
      expect(finalCard.items).toHaveLength(1)
      expect(finalCard.items[0]!.ref).toMatch(/^pjo_/)

      // 8. Verify QuickJS script saw job changes and snapshots, never secrets, and blocked non-action submits.
      const inspected = (await client.call(PLUGIN_ID, 'inspectState', [])) as {
        timerError: string | null
        dataError: string | null
        eventError: string | null
        jobChanges: { job: string; state: string; sequence: number }[]
        snapshot: { job: string; state: string; items: { ref?: string }[] }
        listed: { jobs: { job: string }[] }
      }
      expect(inspected.dataError).toBe('permission_denied')
      expect(inspected.timerError).toBe('permission_denied')
      expect(inspected.eventError).toBe('permission_denied')
      expect(inspected.snapshot.state).toBe('succeeded')
      expect(inspected.listed.jobs.map((j) => j.job)).toContain(consentAsk!.ask.job)
      expect(inspected.jobChanges.length).toBeGreaterThan(0)
      expect(JSON.stringify(inspected)).not.toContain(SECRET_MARKER)
      expect(JSON.stringify(inspected)).not.toContain(targetUrl)

      // 9. Restart recovery with a new PluginJobs instance against the same persisted state:
      // never re-submits POST; completed jobs remain persisted and readable.
      await jobs.flush()
      jobs.stop()
      const recovered = new PluginJobs(jobsDeps)
      await recovered.recover()
      expect(posts).toBe(1)
      expect(recovered.get(PLUGIN_ID, { job: consentAsk!.ask.job }).state).toBe('succeeded')
      recovered.stop()
    } finally {
      jobs.stop()
      client.stop()
      serviceRef.current?.stop()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('sends a job whose access was allowed on first use, and none once the plugin is off', async () => {
    const host = await startTestHost({ isDesktopApp: true, appVersion: '1.0.0', pluginHost: true })
    const answered = new Set<string>()
    const main = setInterval(() => {
      for (const message of host.sent) {
        if (message.type !== 'host:plugin-job-prepare' || answered.has(message.callId)) continue
        answered.add(message.callId)
        host.host.pluginJobBridge.finishPrepare(message.callId, {
          ok: true,
          profileLabel: 'Studio',
          model: 'm1',
          target: 'https://images.example.com/v1/images',
          auth: 'bearer',
          templateId: 'images',
          downloadDomains: [],
          bindingDigest: 'bound',
        })
      }
    }, 10)
    try {
      const window = host.connect()
      const folder = await tempFolder('yuyu-e2e-jobs-optional-')
      await mkdir(path.join(folder, 'sh.kettu'))
      await writeFile(
        path.join(folder, 'plugin.json'),
        JSON.stringify({
          $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
          name: 'optional-jobs',
          extensions: {
            'sh.kettu': { format: 1, script: './sh.kettu/main.js', api: 1 },
            'com.anzhiyu.yuyucode': {
              app: '*',
              platform: 2,
              requires: ['yuyu.pages@1', 'yuyu.profiles@1', 'yuyu.jobs@1'],
              permissions: ['yuyu.pages', 'yuyu.profiles.use'],
              optionalPermissions: ['yuyu.jobs.submit'],
              pages: [{ id: 'studio', title: 'Studio' }],
              profiles: [
                {
                  id: 'images',
                  kind: 'endpoint',
                  auth: 'bearer',
                  secret: {
                    key: 'apiKey',
                    type: 'secret',
                    title: 'API Key',
                    access: 'inject',
                    sync: false,
                  },
                  operations: [
                    {
                      id: 'draw',
                      method: 'POST',
                      path: 'v1/images',
                      body: 'json',
                      parameters: { prompt: { from: 'request.prompt' } },
                      result: {
                        kind: 'json',
                        each: 'data[]',
                        firstOf: [{ field: 'b64_json', as: 'base64' }],
                      },
                    },
                  ],
                },
              ],
            },
          },
        }),
      )
      await writeFile(
        path.join(folder, 'sh.kettu/main.js'),
        `
          kettu.on('yuyu.page.data', () => ({
            body: [{ type: 'button', action: 'draw', label: 'Draw' }],
          }))
          kettu.on('yuyu.page.action', async () => {
            const { job } = await kettu.call('yuyu.jobs.submit', {
              profile: 'prof-1',
              revision: 1,
              operation: 'draw',
              request: { prompt: 'a boat' },
            })
            return { notice: job }
          })
        `,
      )
      const plan = await window.request('plugins.inspect', {
        source: { kind: 'local', path: folder },
        platform: 2,
      })
      const { id: pluginId } = await window.request('plugins.install', { token: plan.token })
      const page = await window.request('plugins.pageData', {
        pluginId,
        pageId: 'studio',
        widthClass: 'wide',
      })
      const draw = () =>
        window.request('plugins.pageAction', {
          pluginId,
          instance: page.instance,
          revision: page.revision,
          action: 'draw',
        })
      const asked = () => window.events.find((e) => e.type === 'plugins.permissionAsked')
      const cards = () => window.events.filter((e) => e.type === 'plugins.jobConsentAsked')
      const sent = () => host.sent.filter((m) => m.type === 'host:plugin-job-execute')
      const confirm = async (index: number) => {
        await window.until(() => cards().length > index)
        await new Promise((r) => setTimeout(r, PLUGIN_JOB_LIMITS.consentArmMs + 50))
        const { job, token } = cards()[index]!.ask
        return {
          job,
          ...(await window.request('plugins.answerJobConsent', { job, token, allow: true })),
        }
      }

      const first = draw()
      await window.until(() => asked() !== undefined)
      const { requestId } = asked()!.ask
      await window.request('plugins.answerPermission', { requestId, allow: true })
      expect(await confirm(0)).toMatchObject({ outcome: 'accepted' })
      await vi.waitFor(() => expect(sent()).toHaveLength(1), 5_000)
      expect((await first).result.ok).toBe(true)

      await draw()
      await window.until(() => cards().length === 2)
      await window.request('plugins.setEnabled', { pluginId, enabled: false })
      expect(await confirm(1).catch(() => null)).not.toMatchObject({ outcome: 'accepted' })
      expect(sent()).toHaveLength(1)
    } finally {
      clearInterval(main)
      await host.stop()
    }
  })

  it('finishes a job that an action submits once its page has closed', async () => {
    const host = await startTestHost({ isDesktopApp: true, appVersion: '1.0.0', pluginHost: true })
    const { pluginJobBridge } = host.host
    const image = { mime: 'image/png' as const, width: 1, height: 1 }
    const main = setInterval(() => {
      for (const message of host.sent) {
        if (message.type === 'host:plugin-job-prepare')
          pluginJobBridge.finishPrepare(message.callId, {
            ok: true,
            profileLabel: 'Studio',
            model: 'm1',
            target: 'https://images.example.com/v1/images/edits',
            auth: 'bearer',
            templateId: 'openai',
            downloadDomains: [],
            bindingDigest: 'bound',
          })
        else if (message.type === 'host:plugin-job-execute')
          pluginJobBridge.finishExecute(message.callId, {
            ok: true,
            sent: true,
            outputs: [
              {
                index: 0,
                kind: 'image',
                image: { ...image, data: TINY_PNG, thumbnail: TINY_WEBP },
              },
            ],
          })
      }
    }, 10)
    try {
      const window = host.connect()
      const folder = await tempFolder('yuyu-e2e-jobs-closed-')
      await mkdir(path.join(folder, 'sh.kettu'))
      await writeFile(path.join(folder, 'plugin.json'), makeManifest())
      await writeFile(
        path.join(folder, 'sh.kettu/main.js'),
        `
          const closed = new Promise((resolve) => kettu.on('yuyu.page.closed', resolve))
          kettu.on('yuyu.page.data', () => ({
            body: [{ type: 'button', action: 'generate', label: 'Generate' }],
          }))
          kettu.on('yuyu.page.action', async () => {
            await closed
            await kettu.call('yuyu.jobs.submit', {
              profile: 'prof-1',
              revision: 1,
              operation: 'edit',
              request: { prompt: 'a boat' },
            })
          })
          kettu.on('yuyu.job.changed', async ({ job, state }) => {
            if (state !== 'succeeded') return
            const { items } = await kettu.call('yuyu.jobs.get', { job })
            console.log('Images: ' + items.length)
          })
        `,
      )
      const plan = await window.request('plugins.inspect', {
        source: { kind: 'local', path: folder },
        platform: 2,
      })
      const { id: pluginId } = await window.request('plugins.install', { token: plan.token })
      const page = { pluginId, pageId: 'studio', widthClass: 'wide' as const }
      const { instance, revision } = await window.request('plugins.pageData', page)
      const press = { pluginId, instance, revision, action: 'generate' }
      const pressed = window.request('plugins.pageAction', press)
      await window.request('plugins.pageClose', { pluginId, instance })

      const card = () => window.events.find((event) => event.type === 'plugins.jobConsentAsked')
      await window.until(() => card() !== undefined)
      // The page is gone for good, whatever its action still does.
      expect((await pressed).result).toMatchObject({ ok: false, error: { code: 'gone' } })
      await new Promise((r) => setTimeout(r, PLUGIN_JOB_LIMITS.consentArmMs + 50))
      const { job, token } = card()!.ask
      await window.request('plugins.answerJobConsent', { job, token, allow: true })
      await vi.waitFor(() => expect(host.pluginLogs.join()).toContain('Images: 1'), 5_000)
      expect(host.sent.filter((m) => m.type === 'host:plugin-job-execute')).toHaveLength(1)
    } finally {
      clearInterval(main)
      await host.stop()
    }
  })

  it.each([
    ['a secret', 'held-by-the-script', '"<redacted>"'],
    ['a long secret', 'held-by-the-script'.repeat(4), 'of 72 characters'],
  ])('shows nothing of %s in the logs when a job fails', async (_, token, name) => {
    const host = await startTestHost({ isDesktopApp: true, appVersion: '1.0.0', pluginHost: true })
    const { profileRequests, pluginJobBridge } = host.host
    const main = setInterval(() => {
      for (const message of host.sent) {
        if (message.type === 'host:profile-request') profileRequests.finish(message.id, token)
        else if (message.type === 'host:plugin-job-prepare')
          pluginJobBridge.finishPrepare(message.callId, {
            ok: true,
            profileLabel: 'Studio',
            model: 'm1',
            target: 'https://images.example.com/v1/images/edits',
            auth: 'bearer',
            templateId: 'openai',
            downloadDomains: [],
            bindingDigest: 'bound',
          })
        else if (message.type === 'host:plugin-job-execute')
          pluginJobBridge.finishExecute(message.callId, {
            ok: false,
            sent: true,
            failureCode: 'service_error',
          })
      }
    }, 10)
    try {
      const window = host.connect()
      const folder = await tempFolder('yuyu-e2e-jobs-logs-')
      await mkdir(path.join(folder, 'sh.kettu'))
      await writeFile(path.join(folder, 'plugin.json'), makeManifest())
      await writeFile(
        path.join(folder, 'sh.kettu/main.js'),
        `
          let token
          const submit = (more) =>
            kettu.call('yuyu.jobs.submit', {
              profile: 'prof-1',
              revision: 1,
              operation: 'edit',
              request: { prompt: 'a boat' },
              ...more,
            })
          kettu.on('yuyu.page.data', async () => {
            token = await kettu.call('yuyu.settings.secret', { key: 'token' })
            return { body: [{ type: 'button', action: 'draw', label: 'Draw' }] }
          })
          kettu.on('yuyu.page.action', async () => {
            for (const more of [{ [token]: 1 }, { request: { [token]: 1 } }]) {
              await submit(more).catch((error) => console.error('Refused: ' + error.message))
            }
            await submit()
          })
          kettu.on('yuyu.job.changed', async ({ job, state }) => {
            if (state !== 'failed') return
            const { failureCode } = await kettu.call('yuyu.jobs.get', { job })
            console.error('Ended with ' + token + ': ' + failureCode)
          })
        `,
      )
      const plan = await window.request('plugins.inspect', {
        source: { kind: 'local', path: folder },
        platform: 2,
      })
      const { id: pluginId } = await window.request('plugins.install', { token: plan.token })
      const page = { pluginId, pageId: 'studio', widthClass: 'wide' as const }
      const { instance, revision } = await window.request('plugins.pageData', page)
      const press = { pluginId, instance, revision, action: 'draw' }
      expect((await window.request('plugins.pageAction', press)).result.ok).toBe(true)
      const card = () => window.events.find((event) => event.type === 'plugins.jobConsentAsked')
      await window.until(() => card() !== undefined)
      await new Promise((r) => setTimeout(r, PLUGIN_JOB_LIMITS.consentArmMs + 50))
      const { job, token: consent } = card()!.ask
      await window.request('plugins.answerJobConsent', { job, token: consent, allow: true })

      const refused = [`Unknown option ${name}`, `Undeclared request field ${name}`]
      const failed = 'Ended with <redacted>: service_error'
      await vi.waitFor(() => expect(host.pluginLogs.join()).toContain('service_error'), 5_000)
      expect(host.pluginLogs.map((line) => line.replace(/^\S+ /, ''))).toEqual([
        'info Loaded',
        ...refused.map((text) => `error Refused: ${text}`),
        `error ${failed}`,
      ])
      const { logs } = await window.request('plugins.logs', { pluginId })
      expect(logs.map(({ text }) => text)).toEqual([
        'Loaded',
        ...refused.flatMap((text) => [
          `Host call "yuyu.jobs.submit" failed: ${text}`,
          `Refused: ${text}`,
        ]),
        failed,
      ])
    } finally {
      clearInterval(main)
      await host.stop()
    }
  })
})

describe('the cost confirmation beside the request it confirms', () => {
  const PROFILE_MODEL = 'gpt-image-1-mini'
  const fromScript = { from: 'request.prompt' }
  type Request = Record<string, unknown>

  /** Every value of a JSON body by its place, or of a form by its field's name. */
  function received(body: string, type: PlatformOperation['body']): [string, string][] {
    if (type === 'multipart') {
      return [...body.matchAll(/name="([^"]+)"\r\n\r\n([^]*?)\r\n--/g)].map((m) => [m[1]!, m[2]!])
    }
    const values = (node: unknown, at: string): [string, string][] =>
      typeof node === 'object' && node !== null
        ? Object.entries(node).flatMap(([key, value]) =>
            values(value, Array.isArray(node) ? `${at}[${key}]` : at ? `${at}.${key}` : key),
          )
        : [[at, String(node)]]
    return values(JSON.parse(body), '')
  }

  /** Submits a request, confirms its card, and returns the card and the body the service got. */
  async function confirm(
    operation: Pick<PlatformOperation, 'body' | 'parameters'>,
    request: Request,
  ) {
    const dir = await tempFolder('yuyu-e2e-jobs-card-')
    const bodies: string[] = []
    const server = https.createServer({ key: tlsKey, cert: tlsCert }, (req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        bodies.push(Buffer.concat(chunks).toString('utf8'))
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const target = `https://images.example.com:${(server.address() as AddressInfo).port}/v1/images`
    const platform = makePlatform(operation)
    const asks: PluginJobConsentAsk[] = []
    let clock = 10_000
    const jobs = new PluginJobs({
      dir,
      hostLabel: () => 'Test Mac',
      isDesktopApp: () => true,
      owner: () => ({
        pluginId: PLUGIN_ID,
        title: 'Image Studio',
        source: { kind: 'local', path: dir },
        epoch: 'epoch-1',
        revision: 'rev-1',
        platform,
        permissions: platform.permissions,
      }),
      windows: () => ['win-1'],
      isLocalWindow: () => true,
      send: (_ports, event) => {
        if (event.type === 'plugins.jobConsentAsked') asks.push(event.ask)
      },
      emitPluginEvent: () => {},
      pinMedia: () => {},
      takeMedia: () => [],
      unpinMedia: () => {},
      prepareProfile: async () => ({
        ok: true,
        profileLabel: 'My relay',
        model: PROFILE_MODEL,
        target,
        auth: 'bearer',
        templateId: 'openai',
        downloadDomains: [],
        bindingDigest: 'bind-v1',
      }),
      executeJob: async (input) => {
        const sent = await executeManagedSend(
          {
            target: input.target,
            auth: 'bearer',
            secret: SECRET_MARKER,
            bodySpec: input.bodySpec,
            inputs: input.inputFiles,
            responseFile: path.join(dir, 'response.bin'),
            timeoutMs: 30_000,
            signal: new AbortController().signal,
          },
          {
            lookup: (_host, _options, done) => done(null, [{ address: '127.0.0.1', family: 4 }]),
            allowTestLoopback: true,
            ca: tlsCert,
          },
        )
        return { ok: sent.ok, sent: sent.sent, outputs: [] }
      },
      pollJob: async () => ({ ok: false, sent: false }),
      downloadItem: async () => ({ ok: false }),
      abortCall: () => {},
      now: () => clock,
    })
    try {
      await jobs.recover()
      const submitted = jobs.submit(
        {
          pluginId: PLUGIN_ID,
          permissions: platform.permissions,
          invocation: {
            id: 'inv-1',
            kind: 'pageAction',
            pluginId: PLUGIN_ID,
            generation: 1,
            submissionKey: 'sub-1',
            portId: 'win-1',
            deviceId: null,
            pageInstance: 'pg_0123456789abcdef0123',
            pageId: 'studio',
            action: 'generate',
          },
        },
        { profile: 'prof-1', revision: 1, operation: 'edit', request },
      )
      const refused = await submitted.then(
        () => null,
        (error: { code?: string }) => error.code ?? 'unknown',
      )
      if (refused) return { refused, asks, bodies }
      clock += PLUGIN_JOB_LIMITS.consentArmMs
      const ask = asks[0]!
      await jobs.answerConsent({ job: ask.job, token: ask.token, allow: true }, 'win-1')
      await vi.waitFor(() => expect(bodies).toHaveLength(1))
      return { refused, asks, bodies }
    } finally {
      jobs.stop()
      await jobs.flush()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  const uncounted = {
    model: { from: 'profile.model' },
    prompt: fromScript,
    size: { from: 'request.size', enum: ['1024x1024', '1536x1024'], optional: true },
    quality: { from: 'request.quality', enum: ['low', 'high'], optional: true },
  }
  const bound = {
    ...uncounted,
    n: { from: 'request.count', minimum: 1, maximum: 4, default: 1 },
  }
  const form = (values: Request) => Object.entries(values).map(([name, value]) => ({ name, value }))

  it.each<[string, PlatformOperation['body'], PlatformOperation['parameters'], Request]>([
    ['values of the script', 'json', bound, { count: 2, size: '1024x1024' }],
    [
      'values fixed in the manifest',
      'json',
      { model: 'gpt-image-2', prompt: fromScript, n: 3, size: '4096x4096', quality: 'high' },
      {},
    ],
    [
      'fixed form fields',
      'multipart',
      [{ name: 'prompt', ...fromScript }, ...form({ model: 'gpt-image-2', n: 3, quality: 'high' })],
      {},
    ],
    [
      'a count under a name of its own',
      'json',
      { ...uncounted, n: { from: 'request.images', minimum: 1, maximum: 10 } },
      { images: 3 },
    ],
    ['a count given as text', 'json', { ...uncounted, n: { from: 'request.n' } }, { n: '3' }],
    [
      'fixed text around the prompt',
      'json',
      {
        model: { from: 'profile.model' },
        messages: [
          { role: 'system', content: 'Draw one picture, in ink.' },
          { role: 'user', content: fromScript },
        ],
        stream: false,
      },
      {},
    ],
    [
      'the prompt in several places',
      'json',
      { model: { from: 'profile.model' }, prompt: [fromScript, fromScript, fromScript], n: 1 },
      {},
    ],
    ['a count fixed at four', 'json', { ...uncounted, n: 4 }, {}],
  ])('shows every value that is sent: %s', async (_name, body, parameters, request) => {
    const prompt = 'a cat'
    const { asks, bodies } = await confirm({ body, parameters }, { prompt, ...request })
    const ask = asks[0]!
    const shown = [
      ...(ask.model === null ? [] : [['model', ask.model]]),
      ...(ask.maxOutputs === null ? [] : [['n', String(ask.maxOutputs)]]),
      ...ask.parameters.map(({ label, value }) => [label, value]),
    ]
    const sent = received(bodies[0]!, body)
    expect(ask.prompt).toBe(prompt)
    // The card's prompt stands for one place it is sent in.
    const place = sent.findIndex(([, value]) => value === prompt)
    expect(place).not.toBe(-1)
    expect(shown.sort()).toEqual(sent.toSpliced(place, 1).sort())
  })

  it.each<[string, PlatformOperation['body'], PlatformOperation['parameters'], Request]>([
    ['fixed', 'json', { ...uncounted, n: 10 }, {}],
    [
      'a fixed form field',
      'multipart',
      [{ name: 'prompt', ...fromScript }, ...form({ n: 10 })],
      {},
    ],
    [
      'of the script',
      'json',
      { ...uncounted, n: { from: 'request.images', minimum: 1, maximum: 10 } },
      { images: 10 },
    ],
    ['given as text', 'json', { ...uncounted, n: { from: 'request.n' } }, { n: '10' }],
  ])(
    'refuses a count above four before a card is shown: %s',
    async (_name, body, parameters, request) => {
      expect(await confirm({ body, parameters }, { prompt: 'a cat', ...request })).toEqual({
        refused: 'invalid_params',
        asks: [],
        bodies: [],
      })
    },
  )
})
