// An offline instance for one directory. Only the compiled source crosses into QuickJS.
// It has no connection to a running app, agent CLI, system keychain or real transport.
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { PluginHookReply } from '@shared/plugin-host'
import { PluginStorage, STORAGE_FILE } from '../../agent-host/plugin-runtime/storage'
import { parseActionResult, parseViewContent } from '../../agent-host/plugin-runtime/view-data'
import { pickHookAnswer } from '../../agent-host/plugin-runtime/views'
import type { PluginManifest } from '../../agent-host/plugins/manifest'
import { getPlatformIssues } from '../../agent-host/plugins/platform'
import { loadEngine, type Engine } from '../engine'
import { HOST_FUNCTIONS } from '../host-functions'
import { PluginManager } from '../plugins'
import { fixtureCalls, type TestFixtures, type TestStats } from './fixtures'

export type { TestFixtures } from './fixtures'

const ID = 'offline'

interface Generation {
  manifest: PluginManifest
  manager: PluginManager
  api: ReturnType<typeof fixtureCalls>
}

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
      if (name === 'view.data') parseViewContent(entry.kind, picked.value, check)
      else parseActionResult(picked.value, check)
    } catch {
      throw new Error('Invalid view response')
    }
  }
}

function dispose(current?: Generation) {
  current?.manager.clear()
  current?.api.files.dispose()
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
    if (manifest.platform && getPlatformIssues(manifest.platform, '').length)
      throw new Error('Unsupported platform')
    if (this.reviewed) checkReload(this.reviewed, manifest)
    if (fixtures.now !== undefined && !Number.isSafeInteger(fixtures.now))
      throw new Error('Invalid clock')
    this.engine ??= await engine(this.options.wasm)
    this.folder ??= await mkdtemp(join(tmpdir(), 'plugin-test-'))
    const api = fixtureCalls(manifest, fixtures, this.storage, this.totals)
    // A script can issue a call at top level and throw immediately afterwards. Hold such calls
    // until the entire candidate has loaded so failed activations cannot mutate storage.
    const ready = Promise.withResolvers<void>()
    const manager = new PluginManager({
      functions: HOST_FUNCTIONS,
      engine: this.engine,
      forward: async (id, name, args) => {
        await ready.promise
        if (this.current?.api !== api) throw new Error('Inactive test instance')
        const call = api.invoke(id, name, args)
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
    const next = { manifest, manager, api }
    try {
      await manager.activate(
        { id: ID, scriptPath: manifest.kettu.script, activation: ['test'] },
        'test',
      )
      dispose(this.current)
      this.current = next
      this.reviewed = manifest
    } catch {
      dispose(next)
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
    const validate = this.options.host && viewValidator(active.manifest, name, payload)
    const reply = await active.manager.hook(ID, name, payload, 'call').catch(() => {
      throw new Error('Script hook failed')
    })
    if (validate) validate(reply.answers)
    return { answers: reply.answers, errors: reply.errors.map(() => 'Script hook failed') }
  }

  async close() {
    this.closed = true
    await this.serial
    dispose(this.current)
    this.current = undefined
    await Promise.allSettled(this.pending)
    if (this.folder) await rm(this.folder, { recursive: true, force: true })
  }
}
