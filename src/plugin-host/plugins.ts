// The plugins of the process: which are loaded, what woke them, and how often each crashed. A
// plugin is loaded only by an activation that names something its manifest declared.

import type { LogLevel } from '@shared/log/process-log'
import type { PluginAsked } from '@shared/plugin-asked'
import {
  isPluginId,
  PLUGIN_CRASH_LIMIT,
  PLUGIN_CRASH_WINDOW_MS,
  PLUGIN_HANG_WINDOW_MS,
  PLUGIN_SCRIPT_LIMIT_BYTES,
  PluginRequestError,
  type PluginCrashReason,
  type PluginDeadline,
  type PluginHookReply,
  type PluginLogSource,
  type PluginScript,
  type PluginStatus,
} from '@shared/plugin-host'
import { PLUGIN_PAGE_TRIGGER } from '@shared/plugin-pages'
import { hasSyncBackendActivation } from '@shared/plugin-sync'
import { PLUGIN_ACTION_TRIGGER, PLUGIN_VIEW_TRIGGER } from '@shared/plugin-views'
import type { Engine } from './engine'
import { PluginEnvironment, PluginScriptError, type EnvironmentLimits } from './environment'
import type { HostFunctions } from './host-functions'
import { Turns } from './turns'

/** `stop` is why the host stopped the plugin, which is told however much the plugin has written. */
export type ManagerLogSource = PluginLogSource | 'stop'

const LOAD_BACKOFF_INITIAL_MS = 5_000
const LOAD_BACKOFF_MAX_MS = 60_000
const TRANSIENT_READ_ERRORS = new Set([
  'EBUSY',
  'EAGAIN',
  'EINTR',
  'EMFILE',
  'ENFILE',
  'ETIMEDOUT',
  'ETXTBSY',
  'EACCES',
  'EPERM',
])

export interface ScriptStamp {
  mtimeMs: number
  size: number
}

export interface PluginManagerOptions {
  engine: Engine
  /** The host functions answered here; any other name goes to `forward`. */
  functions: HostFunctions
  /** Asks the agent host to answer a host function, called for the sessions in `asked`. */
  forward(
    pluginId: string,
    name: string,
    args: unknown[],
    asked: readonly PluginAsked[],
    invocation?: string,
  ): Promise<unknown>
  /** The text of a plugin's script. */
  readScript(scriptPath: string): Promise<string>
  /** File metadata used to clear a cached load failure as soon as the script file changes. */
  statScript?(scriptPath: string): Promise<ScriptStamp | null>
  log(
    pluginId: string,
    level: LogLevel,
    text: string,
    source?: ManagerLogSource,
    context?: string,
  ): void
  /** Called whenever a plugin's status changed. */
  onStatus?(plugins: PluginStatus[]): void
  /** Called with the plugin whose script is about to run, and with null once none is. */
  onRun?(pluginId: string | null): void
  now?(): number
  limits?: Partial<EnvironmentLimits>
}

interface LoadFailure {
  error: PluginRequestError
  retryOnOpen: boolean
  failures: number
  retryAt: number
  scriptPath: string
  stamp: ScriptStamp | null
}

interface Entry {
  environment: PluginEnvironment | null
  loading: Promise<PluginEnvironment> | null
  hostCalls: { count: number; chars: number }
  loadFailure: LoadFailure | null
  /** Bumped by whatever unloads the plugin, so a load that was under way is dropped. */
  generation: number
  crashes: number[]
  reason: PluginCrashReason | null
  disabled: boolean
}

function sameStamp(a: ScriptStamp | null, b: ScriptStamp | null): boolean {
  if (a === null || b === null) return a === b
  return a.mtimeMs === b.mtimeMs && a.size === b.size
}

function failure(code: PluginRequestError['code'], message: string): PluginRequestError {
  return new PluginRequestError({ code, message })
}

export class PluginManager {
  private readonly entries = new Map<string, Entry>()
  private readonly turns: Turns
  private readonly now: () => number

  constructor(private readonly options: PluginManagerOptions) {
    this.turns = new Turns((pluginId) => options.onRun?.(pluginId))
    this.now = options.now ?? Date.now
  }

  /** Loads the plugin's script if `trigger` is something its manifest says wakes it. */
  async activate(plugin: PluginScript, trigger: string): Promise<void> {
    if (!plugin.activation.includes(trigger)) {
      throw failure('not_declared', `The plugin does not declare "${trigger}"`)
    }
    const entry = this.entry(plugin.id)
    if (entry.disabled) throw this.disabledError()
    if (entry.environment) return
    if (!entry.loading && entry.loadFailure) {
      const generation = entry.generation
      const backedOff = await this.cachedLoadFailure(plugin, entry, trigger)
      if (entry.generation !== generation) {
        throw failure('not_active', 'The plugin was unloaded while it loaded')
      }
      if (backedOff) throw backedOff
      if (entry.disabled) throw this.disabledError()
      if (entry.environment) return
    }
    if (!entry.loading) {
      const generation = entry.generation
      const loading = this.load(plugin, entry)
        .catch((error: unknown) => {
          // Only what the script did counts, not a file that could not be read. A limit it passed
          // has already reported the crash.
          if (error instanceof PluginScriptError && entry.generation === generation) {
            this.crashed(plugin.id, entry, 'load')
          }
          throw error
        })
        .finally(() => {
          if (entry.loading === loading) entry.loading = null
        })
      entry.loading = loading
    }
    await entry.loading
  }

  async call(
    pluginId: string,
    name: string,
    args: unknown[],
    deadline: PluginDeadline,
    asked: readonly PluginAsked[] = [],
  ): Promise<unknown> {
    return this.active(pluginId).call(name, args, deadline, asked)
  }

  async event(pluginId: string, name: string, payload: unknown): Promise<void> {
    await this.active(pluginId).event(name, payload)
  }

  hook(
    pluginId: string,
    name: string,
    payload: unknown,
    deadline: PluginDeadline = 'before-send',
    invocation?: string,
  ): Promise<PluginHookReply> {
    return this.active(pluginId).hook(name, payload, deadline, invocation)
  }

  /** Unloads the plugin; with `forget`, also drops its disabled state and crash history. */
  deactivate(pluginId: string, forget = false): void {
    const entry = this.entries.get(pluginId)
    if (!entry) return
    this.unload(entry)
    entry.loadFailure = null
    if (forget) this.entries.delete(pluginId)
    this.changed()
  }

  /** Lets a plugin that crashed too often be woken again and clears its crash history. */
  enable(pluginId: string): void {
    const entry = this.entries.get(pluginId)
    if (!entry) return
    entry.loadFailure = null
    if (!entry.disabled && entry.crashes.length === 0 && entry.reason === null) return
    entry.disabled = false
    entry.crashes = []
    entry.reason = null
    this.changed()
  }

  /**
   * Marks plugins as disabled that were so before this process started, and counts a crash of
   * `hung`, whose script the process before it hung in; `at` has the time of each hang, that one
   * last.
   */
  restore(
    disabled: { id: string; reason: PluginCrashReason | null }[],
    hung?: { id: string; at: number[] },
  ): void {
    for (const { id, reason } of disabled) {
      if (!isPluginId(id)) continue
      const entry = this.entry(id)
      this.unload(entry)
      entry.loadFailure = null
      entry.disabled = true
      entry.reason = reason
    }
    if (hung && isPluginId(hung.id)) {
      const entry = this.entry(hung.id)
      entry.crashes = hung.at.slice(0, -1)
      this.crashed(hung.id, entry, 'hang')
    }
    this.changed()
  }

  status(): PluginStatus[] {
    const since = this.now() - PLUGIN_CRASH_WINDOW_MS
    return [...this.entries].map(([id, entry]) => ({
      id,
      state: entry.disabled ? 'disabled' : entry.environment ? 'active' : 'idle',
      crashes: entry.crashes.filter((at) => at > since).length,
      reason: entry.reason,
    }))
  }

  /** Unloads every plugin and forgets them all, as when the agent host is gone. */
  clear(): void {
    for (const entry of this.entries.values()) this.unload(entry)
    this.entries.clear()
  }

  private entry(pluginId: string): Entry {
    let entry = this.entries.get(pluginId)
    if (!entry) {
      entry = {
        environment: null,
        loading: null,
        hostCalls: { count: 0, chars: 0 },
        loadFailure: null,
        generation: 0,
        crashes: [],
        reason: null,
        disabled: false,
      }
      this.entries.set(pluginId, entry)
    }
    return entry
  }

  private active(pluginId: string): PluginEnvironment {
    const entry = this.entries.get(pluginId)
    if (entry?.disabled) throw this.disabledError()
    if (!entry?.environment) throw failure('not_active', 'Nothing has woken the plugin yet')
    return entry.environment
  }

  private disabledError(): PluginRequestError {
    return failure('disabled', 'The plugin crashed too often and is disabled')
  }

  private unload(entry: Entry): void {
    entry.generation++
    entry.loading = null
    entry.environment?.dispose()
    entry.environment = null
  }

  private async scriptStamp(scriptPath: string): Promise<ScriptStamp | null> {
    if (!this.options.statScript) return null
    try {
      return await this.options.statScript(scriptPath)
    } catch {
      return null
    }
  }

  private async cachedLoadFailure(
    plugin: PluginScript,
    entry: Entry,
    trigger: string,
  ): Promise<PluginRequestError | null> {
    const failed = entry.loadFailure
    if (!failed) return null
    if (failed.scriptPath !== plugin.scriptPath) {
      entry.loadFailure = null
      return null
    }
    if (this.now() >= failed.retryAt) return null
    // Reopening a view or running an action can retry a locked file without changing its stamp.
    // Keep the failure count and backoff for background activations.
    if (
      failed.retryOnOpen &&
      (trigger.startsWith(PLUGIN_PAGE_TRIGGER) ||
        trigger.startsWith(PLUGIN_VIEW_TRIGGER) ||
        trigger.startsWith(PLUGIN_ACTION_TRIGGER))
    ) {
      return null
    }
    if (this.options.statScript) {
      const current = await this.scriptStamp(plugin.scriptPath)
      if (entry.loadFailure !== failed) {
        return entry.loadFailure && this.now() < entry.loadFailure.retryAt
          ? entry.loadFailure.error
          : null
      }
      if (!sameStamp(current, failed.stamp)) {
        entry.loadFailure = null
        return null
      }
      if (this.now() >= failed.retryAt) return null
    }
    return failed.error
  }

  private recordLoadFailure(
    entry: Entry,
    generation: number,
    scriptPath: string,
    stamp: ScriptStamp | null,
    error: unknown,
    retryOnOpen = false,
  ): void {
    if (entry.generation !== generation || entry.disabled) return
    if (error instanceof PluginRequestError && error.code === 'crashed') return
    const requestError =
      error instanceof PluginRequestError
        ? error
        : failure('failed', error instanceof Error ? error.message : String(error))
    const prior = entry.loadFailure
    const sameScript =
      prior !== null && prior.scriptPath === scriptPath && sameStamp(stamp, prior.stamp)
    const failures = sameScript ? prior.failures + 1 : 1
    const delay = Math.min(LOAD_BACKOFF_MAX_MS, LOAD_BACKOFF_INITIAL_MS * 2 ** (failures - 1))
    entry.loadFailure = {
      error: requestError,
      retryOnOpen,
      failures,
      retryAt: this.now() + delay,
      scriptPath,
      stamp,
    }
  }

  private async load(plugin: PluginScript, entry: Entry): Promise<PluginEnvironment> {
    const { id } = plugin
    const generation = entry.generation
    const log = (
      level: LogLevel,
      text: string,
      source: PluginLogSource = 'plugin',
      context?: string,
    ): void => this.options.log(id, level, text, source, context)
    const stamp = this.options.statScript ? await this.scriptStamp(plugin.scriptPath) : null
    let source: string
    try {
      source = await this.options.readScript(plugin.scriptPath)
    } catch (error) {
      const err = failure(
        'failed',
        `The plugin's script cannot be read: ${(error as Error).message}`,
      )
<<<<<<< e5e10cdfbbde5cd8f5dec85f4668087b2ed37854
      this.recordLoadFailure(entry, generation, plugin.scriptPath, stamp, err)
      const code = (error as NodeJS.ErrnoException)?.code
      if (code && TRANSIENT_READ_ERRORS.has(code) && entry.loadFailure?.error === err) {
        err.scriptReadRetryAt = entry.loadFailure.retryAt
      }
=======
      const code = (error as NodeJS.ErrnoException)?.code
      const retryOnOpen =
        code === 'EBUSY' || code === 'ETXTBSY' || code === 'EINTR' || code === 'EAGAIN'
      this.recordLoadFailure(entry, generation, plugin.scriptPath, stamp, err, retryOnOpen)
>>>>>>> 0d113b23f128529960540b58ce485cc4b19c3cac
      throw err
    }
    if (Buffer.byteLength(source) > PLUGIN_SCRIPT_LIMIT_BYTES) {
      const err = failure('too_large', "The plugin's script is too large")
      this.recordLoadFailure(entry, generation, plugin.scriptPath, stamp, err)
      throw err
    }
    const functions = this.options.functions
    let environment: PluginEnvironment
    try {
      environment = await PluginEnvironment.create(
        {
          id,
          engine: this.options.engine,
          hostCalls: entry.hostCalls,
          turns: this.turns,
          callHost: (name, args, asked, invocation) =>
            Object.hasOwn(functions, name)
              ? functions[name]!({ pluginId: id, log }, args)
              : this.options.forward(id, name, args, asked, invocation),
          log,
          onCrash: (reason) => {
            if (entry.generation === generation) this.crashed(id, entry, reason)
          },
          syncBackend: hasSyncBackendActivation(plugin.activation),
          ...(this.options.limits ? { limits: this.options.limits } : {}),
        },
        source,
      )
    } catch (error) {
      const context = error instanceof PluginScriptError ? error.logContext : undefined
      const message =
        error instanceof PluginScriptError
          ? error.message
          : error instanceof Error
            ? error.message
            : String(error)
      log('error', message, 'host', context)
      this.recordLoadFailure(entry, generation, plugin.scriptPath, stamp, error)
      throw error
    }
    if (entry.generation !== generation || entry.disabled) {
      environment.dispose()
      throw failure('not_active', 'The plugin was unloaded while it loaded')
    }
    entry.loadFailure = null
    entry.environment = environment
    log('info', 'Loaded', 'host')
    this.changed()
    return environment
  }

  private crashed(id: string, entry: Entry, reason: PluginCrashReason): void {
    const now = this.now()
    const hang = reason === 'hang'
    const since = now - (hang ? PLUGIN_HANG_WINDOW_MS : PLUGIN_CRASH_WINDOW_MS)
    entry.generation++
    entry.environment = null
    entry.reason = reason
    entry.crashes = entry.crashes.filter((at) => at > since)
    entry.crashes.push(now)
    const what = {
      deadline: 'ran past its time limit',
      memory: 'used too much memory',
      calls: 'exceeded its host call limit',
      load: 'failed to load',
      hang: 'kept the plugin host from answering',
    }[reason]
    if (entry.crashes.length >= PLUGIN_CRASH_LIMIT) {
      entry.disabled = true
      this.options.log(
        id,
        'error',
        `It ${what}; disabled after ${entry.crashes.length} crashes in ${hang ? 'an hour' : 'a minute'}`,
        'stop',
      )
    } else {
      this.options.log(id, 'error', `It ${what} and was stopped`, 'stop')
    }
    this.changed()
  }

  private changed(): void {
    this.options.onStatus?.(this.status())
  }
}
