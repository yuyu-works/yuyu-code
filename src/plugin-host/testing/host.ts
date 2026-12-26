// An offline instance for one directory. Only the compiled source crosses into QuickJS.
// It has no connection to a running app, agent CLI, system keychain or real transport.
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { PluginHookReply } from '@shared/plugin-host'
import { PLUGIN_PAGE_COMPONENTS } from '@shared/plugin-pages'
import type { PluginInvocationContext } from '../../agent-host/plugin-runtime/call'
import {
  PageDataError,
  parsePage,
  parsePageActionResult,
  parsePageData,
} from '../../agent-host/plugin-runtime/page-data'
import { PluginStorage, STORAGE_FILE } from '../../agent-host/plugin-runtime/storage'
import { parseActionResult, parseViewContent } from '../../agent-host/plugin-runtime/view-data'
import { pickHookAnswer } from '../../agent-host/plugin-runtime/views'
import type { PluginManifest } from '../../agent-host/plugins/manifest'
import { getPlatformIssues } from '../../agent-host/plugins/platform'
import { isRecord } from '../../agent-host/plugins/platform-fields'
import { loadEngine, type Engine } from '../engine'
import { HOST_FUNCTIONS } from '../host-functions'
import { PluginManager } from '../plugins'
import { fixtureCalls, type TestFixtures, type TestStats } from './fixtures'
import { WINDOW, type TestTimeline } from './jobs'

export type { TestFixtures } from './fixtures'

const ID = 'offline'
const PAGE = { pluginId: ID, portId: WINDOW, instance: 'test' }

interface Generation {
  manifest: PluginManifest
  manager: PluginManager
  api: ReturnType<typeof fixtureCalls>
  locale: string
}

/** An answer the app would refuse. The message names a field and a rule, never what it held. */
export class InvalidReply extends Error {}

async function engine(wasm?: Uint8Array<ArrayBuffer>) {
  if (wasm) return loadEngine(wasm)
  const file = createRequire(import.meta.url).resolve('@jitl/quickjs-wasmfile-release-sync/wasm')
  return loadEngine(new Uint8Array(await readFile(file)))
}

function viewValidator(manifest: PluginManifest, name: string, payload: unknown) {
  if (name !== 'view.data' && name !== 'view.action') return
  const id = payload && typeof payload === 'object' && 'view' in payload ? payload.view : null
  const views = manifest.kettu?.views ?? []
  const entry = views.find((view) => view.id === id)
  if (!entry) throw new Error('Undeclared view')
  const check = { views: new Set(views.map((view) => view.id)) }
  return (answers: unknown[]) => {
    const picked = pickHookAnswer(name, answers)
    if (!picked.ok) throw new Error('Invalid view response')
    try {
      if (name === 'view.data') {
        if (entry.kind === 'custom') throw new Error('A page of the plugin has no data to read')
        if (entry.kind === 'page') parsePage(picked.value, check)
        else parseViewContent(entry.kind, picked.value, check)
      } else parseActionResult(picked.value, check)
    } catch {
      throw new Error('Invalid view response')
    }
  }
}

/** A page event with what the test leaves out, as a wide window gives it. */
function pageRequest(name: string, payload: unknown, locale: string) {
  if (!isRecord(payload)) return payload
  const common = { instance: PAGE.instance, revision: 1, locale }
  if (name === 'yuyu.page.action') return { ...common, values: {}, ...payload }
  if (name !== 'yuyu.page.data') return payload
  return {
    ...common,
    widthClass: 'wide',
    features: [...PLUGIN_PAGE_COMPONENTS],
    params: {},
    ...payload,
  }
}

function pageValidator({ platform }: PluginManifest, name: string, payload: unknown) {
  if (name !== 'yuyu.page.data' && name !== 'yuyu.page.action') return
  const pages = new Set(platform?.pages.map((page) => page.id))
  if (!isRecord(payload) || !pages.has(String(payload.page)))
    throw new InvalidReply(`${name}: name a page of the manifest.`)
  return (answers: unknown[]) => {
    const value = answers.find((item) => item !== null && item !== undefined)
    try {
      if (name === 'yuyu.page.data') parsePageData(value)
      else parsePageActionResult(value, pages)
    } catch (error) {
      if (!(error instanceof PageDataError)) throw error
      throw new InvalidReply(`${name}: ${error.message}.`)
    }
  }
}

async function dispose(current?: Generation) {
  current?.manager.clear()
  current?.api.files.dispose()
  current?.api.images?.close()
  await current?.api.jobs?.stop()
}

/** Preflight uses the same policy as activation, before running any of the candidate code. */
export function checkReload(previous: PluginManifest, next: PluginManifest) {
  if (
    next.name !== previous.name ||
    next.author !== previous.author ||
    !isDeepStrictEqual(previous.kettu, next.kettu) ||
    !isDeepStrictEqual(previous.platform, next.platform)
  ) {
    throw new Error('Declarations changed. Stop the watcher, review permissions and restart.')
  }
}

export class PluginTestHost {
  private current?: Generation
  private reviewed?: PluginManifest
  private engine?: Engine
  private folder?: string
  private readonly storage = new PluginStorage(
    () => this.folder!,
    () => {},
  )
  private readonly pending = new Set<Promise<unknown>>()
  private readonly timeline: TestTimeline = { ahead: 0, picks: 0, images: 0, jobs: new Map() }
  /** The page action being played, which alone may submit a job or open a file picker. */
  private action?: PluginInvocationContext
  private actions = 0
  private readonly totals: TestStats = {
    calls: 0,
    denied: 0,
    requests: 0,
    posts: 0,
    bytes: 0,
    elapsedMs: 0,
  }
  private serial = Promise.resolve()
  private closed = false

  constructor(private readonly options: { host: boolean; wasm?: Uint8Array<ArrayBuffer> }) {}

  stats() {
    return { ...this.totals }
  }

  /** Run candidate views against a private copy. Only the caller can promote a successful one. */
  async fork(): Promise<PluginTestHost> {
    if (!this.current || !this.folder || this.closed) throw new Error('No active script')
    const candidate = new PluginTestHost(this.options)
    candidate.engine = this.engine
    candidate.reviewed = this.current.manifest
    await Promise.allSettled(this.pending)
    if ((await this.storage.keys(ID)).length) {
      candidate.folder = await mkdtemp(join(tmpdir(), 'plugin-test-'))
      try {
        await copyFile(join(this.folder, STORAGE_FILE), join(candidate.folder, STORAGE_FILE))
      } catch (error) {
        await candidate.close()
        throw error
      }
    }
    return candidate
  }

  /** Only a test driver can supply an answer. No fixture read from a watched project can grant access. */
  answerPermission(permission: string, allow: boolean) {
    if (!this.current?.manifest.platform?.optionalPermissions.includes(permission)) {
      throw new Error('Undeclared optional permission')
    }
    this.current.api.answers.set(permission, allow)
  }

  reload(manifest: PluginManifest, source: string, fixtures: TestFixtures = {}) {
    const snapshot = structuredClone({ manifest, fixtures })
    const run = this.serial.then(() => this.activate(snapshot.manifest, source, snapshot.fixtures))
    this.serial = run.catch(() => {})
    return run
  }

  private async activate(manifest: PluginManifest, source: string, fixtures: TestFixtures) {
    if (this.closed) throw new Error('Test host closed')
    if (!manifest.kettu?.script || manifest.kettu.native)
      throw new Error('Expected a sandbox script')
    const desktop = fixtures.desktop !== false
    if (manifest.platform && getPlatformIssues(manifest.platform, '', desktop).length)
      throw new Error('Unsupported platform')
    if (this.reviewed) checkReload(this.reviewed, manifest)
    if (fixtures.now !== undefined && !Number.isSafeInteger(fixtures.now))
      throw new Error('Invalid clock')
    this.engine ??= await engine(this.options.wasm)
    this.folder ??= await mkdtemp(join(tmpdir(), 'plugin-test-'))
    const api = fixtureCalls(manifest, fixtures, this.storage, this.totals, {
      page: PAGE,
      timeline: this.timeline,
      dir: join(this.folder, 'jobs'),
      deliver: (event, payload) =>
        manager.hook(ID, event, payload, 'call').then(
          ({ errors }) => !errors.length,
          () => false,
        ),
    })
    // A script can issue a call at top level and throw immediately afterwards. Hold such calls
    // until the entire candidate has loaded so failed activations cannot mutate storage.
    const ready = Promise.withResolvers<void>()
    const manager = new PluginManager({
      functions: HOST_FUNCTIONS,
      engine: this.engine,
      forward: async (id, name, args, _asked, invocation) => {
        await ready.promise
        if (this.current?.api !== api) throw new Error('Inactive test instance')
        const action = invocation === this.action?.id ? this.action : undefined
        const call = api.invoke(id, name, args, action)
        this.pending.add(call)
        try {
          return await call
        } finally {
          this.pending.delete(call)
        }
      },
      log: () => {},
      // A clock prelude must not turn the kit compiler's strict script into a sloppy script.
      readScript: async () =>
        fixtures.now === undefined
          ? source
          : `'use strict'; Date.now = () => ${fixtures.now};\n${source}`,
    })
    const next = { manifest, manager, api, locale: fixtures.locale ?? 'en' }
    try {
      await manager.activate(
        { id: ID, scriptPath: manifest.kettu.script, activation: ['test'] },
        'test',
      )
      await dispose(this.current)
      await api.jobs?.start()
      this.current = next
      this.reviewed = manifest
    } catch {
      await dispose(next)
      throw new Error('Script activation failed')
    } finally {
      ready.resolve()
    }
  }

  async call(name: string, args: unknown[] = []) {
    if (!this.current) throw new Error('No active script')
    try {
      return await this.current.manager.call(ID, name, args, 'call')
    } catch {
      throw new Error('Script call failed')
    }
  }

  async hook(name: string, payload: unknown): Promise<PluginHookReply> {
    const active = this.current
    if (!active) throw new Error('No active script')
    const { manifest, manager, api, locale } = active
    const validate =
      this.options.host &&
      (viewValidator(manifest, name, payload) ?? pageValidator(manifest, name, payload))
    const request = pageRequest(name, payload, locale)
    const acting = name === 'yuyu.page.action'
    if (acting) this.action = this.pageAction()
    if (name === 'yuyu.page.data') api.images?.show()
    if (name === 'yuyu.page.closed') api.images?.close()
    const reply = await manager
      .hook(ID, name, request, acting ? 'action' : 'call', this.action?.id)
      .catch(() => {
        throw new Error('Script hook failed')
      })
      .finally(() => (this.action = undefined))
    if (validate) validate(reply.answers)
    await api.images?.settle()
    await api.jobs?.settle()
    return { answers: reply.answers, errors: reply.errors.map(() => 'Script hook failed') }
  }

  private pageAction(): PluginInvocationContext {
    const id = `action-${++this.actions}`
    return {
      id,
      kind: 'pageAction',
      pluginId: ID,
      generation: 0,
      submissionKey: id,
      portId: PAGE.portId,
      deviceId: null,
      pageInstance: PAGE.instance,
    }
  }

  async close() {
    this.closed = true
    await this.serial
    await dispose(this.current)
    this.current = undefined
    await Promise.allSettled(this.pending)
    if (this.folder) await rm(this.folder, { recursive: true, force: true })
  }
}
