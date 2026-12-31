// The agent host's side of the plugin host: it asks for the process when a plugin's script must
// run, wakes plugins for what their manifests declare, calls them, delivers events and lets the
// process go once no plugin is loaded.

import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { addLogSecretSource } from '@shared/log/process-log'
import { createRedactor, cutMasked, maskableSecrets } from '@shared/log/redact'
import { isPluginAsked } from '@shared/plugin-asked'
import {
  isPluginId,
  pluginCallWaitMs,
  PLUGIN_CRASH_WINDOW_MS,
  PLUGIN_HOST_IDLE_STOP_MS,
  PLUGIN_LOG_BUFFER_LIMIT,
  PLUGIN_LOG_LINE_CHARS,
  PluginCallError,
  pluginCallErrorCode,
  PluginRequestError,
  type AgentToPluginHost,
  type PluginCallFailure,
  type PluginDeadline,
  type PluginError,
  type PluginHookReply,
  type PluginHostToAgent,
  type PluginLogEntry,
  type PluginLogLevel,
  type PluginLogSource,
  type PluginScript,
  type PluginStatus,
} from '@shared/plugin-host'
import { hasPermission } from '@shared/plugins'
import { hasSyncBackendActivation } from '@shared/plugin-sync'
import type { PortChannel } from '@shared/port-channel'
import { isHostError } from '../errors'
import type { PluginActivitySink } from './activity'
import { askedNow, whileAsked } from './asked'
import {
  madeInAction,
  missingPermission,
  optionalPermission,
  SecretAnswer,
  type PluginApiCall,
  type PluginInvocationContext,
} from './call'
import { ACTION_HOOKS } from './views'

const STALE_CALL = {
  code: 'unavailable',
  message: 'The calling script is no longer active',
} as const

export interface PluginHostClientTimings {
  startMs: number
  idleStopMs: number
  crashWindowMs: number
}

export interface PluginHostClientOptions {
  /** Tells the process that runs the hosts whether the plugin host is needed. */
  want(run: boolean): void
  /**
   * Every host function plugins may call here, by name; only own keys are looked up. A call is
   * answered only to a plugin that has the permission the entry names.
   */
  functions: Readonly<Record<string, PluginApiCall>>
  /** Asks the user for an optional permission; null when no answer came. */
  askPermission?(pluginId: string, permission: string): Promise<boolean | null>
  /** Whether the page the user took an action on is still open. */
  pageOpen?(action: PluginInvocationContext): boolean
  /** Where what a plugin's calls reached is kept. */
  activity?: PluginActivitySink
  log(level: 'info' | 'warn', message: string): void
  /**
   * Called with every plugin's status whenever one changes, plus plugin ids that just dropped out
   * of tracked/active state (such as on host disconnect or status removal).
   */
  onStatus?(plugins: PluginStatus[], dropped: readonly string[]): void
  /** Masks secrets and host paths before storing a plugin log line in memory. */
  redact?(pluginId: string, text: string): string
  now?(): number
  timings?: PluginHostClientTimings
}

type Request = AgentToPluginHost extends infer M
  ? M extends { requestId: number }
    ? Omit<M, 'requestId'>
    : never
  : never

interface Pending {
  resolve(value: unknown): void
  reject(error: PluginRequestError): void
}

interface Waiter {
  resolve(): void
  reject(error: PluginRequestError): void
  timer: ReturnType<typeof setTimeout>
}

const TIMINGS: PluginHostClientTimings = {
  startMs: 30_000,
  idleStopMs: PLUGIN_HOST_IDLE_STOP_MS,
  crashWindowMs: PLUGIN_CRASH_WINDOW_MS,
}

function unavailable(message: string): PluginRequestError {
  return new PluginRequestError({ code: 'unavailable', message })
}

const LOG_LEVELS: ReadonlySet<string> = new Set(['debug', 'info', 'warn', 'error'])

function isPluginError(value: unknown): value is PluginError {
  if (typeof value !== 'object' || value === null) return false
  const { code, message } = value as Record<string, unknown>
  return typeof code === 'string' && typeof message === 'string'
}

export class PluginHostClient {
  private port: PortChannel<AgentToPluginHost> | null = null
  private wanted = false
  private stopped = false
  private nextRequest = 1
  private readonly pending = new Map<number, Pending>()
  private readonly waiters = new Set<Waiter>()
  private readonly plugins = new Map<string, PluginScript>()
  private readonly optional = new Map<string, readonly string[]>()
  private readonly grants = new Map<string, readonly string[]>()
  /** What the user refused each plugin since they last pressed something of it or an agent called it. */
  private readonly refusals = new Map<string, Set<string>>()
  private readonly generations = new Map<string, number>()
  private readonly activeGeneration = new Map<string, number>()
  private readonly lastActivationGeneration = new Map<string, number>()
  private readonly inFlightActivations = new Map<string, number>()
  private readonly deactivatedGeneration = new Map<string, number>()
  private readonly invocations = new Map<string, PluginInvocationContext>()
  private statuses = new Map<string, PluginStatus>()
  /** When the plugin host hung in each plugin's script, of which the next process knows nothing. */
  private readonly hangs = new Map<string, number[]>()
  /** Who hears of each event, kept because some are asked about for every word an agent writes. */
  private readonly heard = new Map<string, { id: string; permissions: readonly string[] }[]>()
  private readonly logBuffers = new Map<string, PluginLogEntry[]>()
  private nextLogId = 1
  /** The secrets each loaded script holds, by what it asked for, which both hosts' logs mask. */
  private readonly secrets = new Map<string, Map<string, string[]>>()
  private readonly endMasking = addLogSecretSource(() => this.heldSecrets())
  private readonly defaultRedact = createRedactor({ secrets: () => this.heldSecrets() })
  private readonly now: () => number
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private readonly timings: PluginHostClientTimings

  constructor(private readonly options: PluginHostClientOptions) {
    this.timings = options.timings ?? TIMINGS
    this.now = options.now ?? Date.now
  }

  /**
   * Makes an installed plugin's script known, or replaces what was known of it; nothing is
   * loaded until something it declares wakes it. `permissions` are the ones the user agreed to
   * for this version, which its calls are checked against.
   */
  register(
    plugin: PluginScript,
    permissions: readonly string[] = [],
    optional: readonly string[] = [],
  ): void {
    this.optional.set(plugin.id, [...optional])
    this.bumpGeneration(plugin.id)
    this.plugins.set(plugin.id, { ...plugin, activation: [...plugin.activation] })
    this.grants.set(plugin.id, [...permissions])
    this.heard.clear()
  }

  /**
   * Forgets a plugin, as when it is removed, turned off or replaced by another version,
   * unloading its script and clearing any crash-disabled state on the plugin host.
   */
  async unregister(pluginId: string): Promise<void> {
    const generation = this.bumpGeneration(pluginId)
    const hadPlugin = this.plugins.delete(pluginId)
    this.grants.delete(pluginId)
    this.optional.delete(pluginId)
    this.hangs.delete(pluginId)
    this.heard.clear()
    // The host can already have restored a hang before its first status reaches us.
    const needsUnload =
      hadPlugin ||
      this.statuses.has(pluginId) ||
      this.lastActivationGeneration.has(pluginId) ||
      (this.inFlightActivations.get(pluginId) ?? 0) > 0
    try {
      if (this.port && needsUnload) {
        this.deactivatedGeneration.set(pluginId, generation)
        try {
          await this.request({ type: 'deactivate', pluginId, forget: true })
        } catch (error) {
          if (!(error instanceof PluginRequestError && error.code === 'unavailable')) throw error
        }
      }
    } finally {
      const hadStatus = this.statuses.delete(pluginId)
      this.activeGeneration.delete(pluginId)
      this.lastActivationGeneration.delete(pluginId)
      if (hadStatus || needsUnload) {
        this.changed([pluginId])
      }
      this.settleIdle()
    }
  }

  /** Asks for the plugin host and settles once its port is here. */
  start(): Promise<void> {
    if (this.stopped) return Promise.reject(unavailable('The plugin host is stopping'))
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    if (this.port) return Promise.resolve()
    if (!this.wanted) {
      this.wanted = true
      this.options.want(true)
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters.delete(waiter)
          // Asked again by the next start, which also restarts a process that gave up.
          this.wanted = false
          reject(unavailable('The plugin host did not start'))
        }, this.timings.startMs),
      }
      this.waiters.add(waiter)
    })
  }

  /**
   * Loads the plugin's script because `trigger` happened, starting the plugin host if it is not
   * running. Rejects with `not_declared` when the plugin's manifest does not name `trigger`.
   */
  async activate(pluginId: string, trigger: string): Promise<void> {
    const plugin = this.plugins.get(pluginId)
    if (!plugin) throw new PluginRequestError({ code: 'invalid', message: 'Unknown plugin' })
    if (!plugin.activation.includes(trigger)) {
      throw new PluginRequestError({
        code: 'not_declared',
        message: `The plugin does not declare "${trigger}"`,
      })
    }
    const status = this.statuses.get(pluginId)
    if (status?.state === 'disabled') {
      throw new PluginRequestError({
        code: 'disabled',
        message: 'The plugin crashed too often and is disabled',
      })
    }
    const generation = this.generationOf(pluginId)
    if (
      status?.state === 'active' &&
      this.port &&
      this.activeGeneration.get(pluginId) === generation
    ) {
      return
    }
    await this.start()
    if (this.generationOf(pluginId) !== generation || !this.plugins.has(pluginId)) {
      this.settleIdle()
      throw this.staleActivationError(pluginId)
    }
    const currentStatus = this.statuses.get(pluginId)
    if (currentStatus?.state === 'disabled') {
      this.settleIdle()
      throw new PluginRequestError({
        code: 'disabled',
        message: 'The plugin crashed too often and is disabled',
      })
    }
    if (
      currentStatus?.state === 'active' &&
      this.port &&
      this.activeGeneration.get(pluginId) === generation
    ) {
      return
    }
    const port = this.port
    if (!port) {
      this.settleIdle()
      throw unavailable('The plugin host stopped')
    }
    // If register() replaced a previously activated plugin directly without unregister(),
    // deactivate first so the plugin host drops the obsolete environment or load-failure backoff.
    const previousActivation = this.lastActivationGeneration.get(pluginId)
    if (
      (currentStatus?.state === 'active' && this.activeGeneration.get(pluginId) !== generation) ||
      (previousActivation !== undefined && previousActivation !== generation)
    ) {
      this.deactivatedGeneration.set(pluginId, generation - 1)
      await this.request({ type: 'deactivate', pluginId })
      if (
        this.port !== port ||
        this.generationOf(pluginId) !== generation ||
        !this.plugins.has(pluginId)
      ) {
        this.settleIdle()
        throw this.staleActivationError(pluginId)
      }
    }
    this.lastActivationGeneration.set(pluginId, generation)
    this.inFlightActivations.set(pluginId, (this.inFlightActivations.get(pluginId) ?? 0) + 1)
    try {
      await this.request({ type: 'activate', plugin, trigger })
      if (this.port === port) {
        if (this.generationOf(pluginId) !== generation || !this.plugins.has(pluginId)) {
          // Only issue a fallback deactivate when unregister() has not already deactivated this
          // generation (such as a direct register() replacement during activation).
          if ((this.deactivatedGeneration.get(pluginId) ?? 0) < generation) {
            this.deactivatedGeneration.set(pluginId, generation)
            await this.request({ type: 'deactivate', pluginId }).catch(() => undefined)
          }
          throw this.staleActivationError(pluginId)
        }
        this.activeGeneration.set(pluginId, generation)
      }
    } finally {
      if (this.port === port) {
        const remaining = (this.inFlightActivations.get(pluginId) ?? 1) - 1
        if (remaining <= 0) this.inFlightActivations.delete(pluginId)
        else this.inFlightActivations.set(pluginId, remaining)
        this.forgetSecrets(port)
      }
      this.settleIdle()
    }
  }

  /** Calls a function an active plugin exported, for the sessions the caller works for. */
  call(
    pluginId: string,
    name: string,
    args: unknown[],
    deadline: PluginDeadline = 'call',
  ): Promise<unknown> {
    this.refusals.delete(pluginId)
    const asked = askedNow()
    return this.request({
      type: 'call',
      pluginId,
      name,
      args,
      deadline,
      ...(asked.length > 0 ? { asked } : {}),
    })
  }

  /** Delivers an event to an active plugin's listeners. */
  async deliverEvent(pluginId: string, name: string, payload: unknown): Promise<void> {
    await this.request({ type: 'event', pluginId, name, payload })
  }

  /**
   * Asks the listeners of an active plugin for an event, which is what each returned. The wait is
   * bounded by the hook deadline, or by the call's when `deadline` is `call`, past which it
   * rejects with `timeout`.
   */
  async hook(
    pluginId: string,
    name: string,
    payload: unknown,
    deadline: PluginDeadline = 'before-send',
  ): Promise<unknown[]> {
    return (await this.hookReply(pluginId, name, payload, deadline)).answers
  }

  /** The same, with the message of each listener that threw beside what the others returned. */
  async hookReply(
    pluginId: string,
    name: string,
    payload: unknown,
    deadline: PluginDeadline = 'before-send',
    invocation?: string,
  ): Promise<PluginHookReply> {
    if (ACTION_HOOKS.has(name)) this.refusals.delete(pluginId)
    const reply = await this.request({
      type: 'hook',
      pluginId,
      name,
      payload,
      deadline,
      ...(invocation ? { invocation } : {}),
    })
    if (typeof reply !== 'object' || reply === null) return { answers: [], errors: [] }
    const { answers, errors } = reply as Partial<Record<keyof PluginHookReply, unknown>>
    return {
      answers: Array.isArray(answers) ? answers : [],
      errors: Array.isArray(errors)
        ? errors.filter((error): error is string => typeof error === 'string')
        : [],
    }
  }

  /**
   * Allocates a host-owned invocation token for one live user page action or trusted tool call,
   * runs `fn(invocationId)`, and immediately revokes the token when `fn` settles.
   */
  async runWithInvocation<T>(
    spec: Omit<PluginInvocationContext, 'id' | 'generation'>,
    fn: (invocationId: string) => Promise<T>,
  ): Promise<T> {
    const id = 'inv_' + randomBytes(18).toString('base64url')
    const generation = this.generationOf(spec.pluginId)
    const context: PluginInvocationContext = { ...spec, id, generation }
    this.invocations.set(id, context)
    try {
      return await fn(id)
    } finally {
      this.invocations.delete(id)
    }
  }

  /** What a plugin may do now: what its install was agreed to with, and what a first use added. */
  permissionsOf(pluginId: string): readonly string[] {
    return this.grants.get(pluginId) ?? []
  }

  /**
   * The plugins an event may be sent to: those whose manifests name it and that hold one of the
   * permissions it needs, but for one that crashed too often.
   */
  subscribers(
    event: string,
    needed: readonly string[],
  ): readonly { id: string; permissions: readonly string[] }[] {
    const key = `${event} ${needed.join(' ')}`
    const known = this.heard.get(key)
    if (known) return known
    const out: { id: string; permissions: readonly string[] }[] = []
    for (const [id, plugin] of this.plugins) {
      const permissions = this.grants.get(id) ?? []
      if (!plugin.activation.includes(event)) continue
      if (!needed.some((permission) => hasPermission(permissions, permission))) continue
      if (this.statuses.get(id)?.state === 'disabled') continue
      out.push({ id, permissions })
    }
    this.heard.set(key, out)
    return out
  }

  /** Lets a plugin that crashed too often be woken again. */
  async enable(pluginId: string): Promise<void> {
    this.hangs.delete(pluginId)
    const wasDisabled = this.statuses.get(pluginId)?.state === 'disabled'
    if (this.port) {
      try {
        await this.request({ type: 'enable', pluginId })
      } catch (error) {
        if (!(error instanceof PluginRequestError && error.code === 'unavailable')) throw error
      }
    }
    const stillDisabled = this.statuses.get(pluginId)?.state === 'disabled'
    if (stillDisabled) this.statuses.delete(pluginId)
    if (wasDisabled || stillDisabled) {
      this.recordLog(pluginId, 'info', 'Plugin re-enabled; crash counter cleared', {
        source: 'host',
      })
      this.changed()
    }
  }

  /** Appends one redacted runtime or lifecycle log entry to a plugin's bounded ring buffer. */
  recordLog(
    pluginId: string,
    level: PluginLogLevel,
    text: string,
    options?: { at?: number; source?: PluginLogSource },
  ): void {
    if (!isPluginId(pluginId)) return
    const normalizedLevel: PluginLogLevel = LOG_LEVELS.has(level) ? level : 'info'
    // Masking reads no more than it needs: the part that is kept, and as much again so that a
    // secret across the cut is still masked whole.
    const read = text.slice(0, 2 * PLUGIN_LOG_LINE_CHARS)
    const redacted = this.options.redact
      ? this.options.redact(pluginId, read)
      : this.defaultRedact(read)
    const line = cutMasked(redacted, PLUGIN_LOG_LINE_CHARS, text.length > read.length)
    const bounded =
      line === redacted
        ? line
        : // A copy, because a slice keeps all of the text it was cut from in memory.
          Buffer.from(line, 'utf16le').toString('utf16le')
    let buffer = this.logBuffers.get(pluginId)
    if (!buffer) {
      buffer = []
      this.logBuffers.set(pluginId, buffer)
    }
    buffer.push({
      id: this.nextLogId++,
      at: typeof options?.at === 'number' && Number.isFinite(options.at) ? options.at : this.now(),
      level: normalizedLevel,
      text: bounded,
      ...(options?.source ? { source: options.source } : {}),
    })
    if (buffer.length > PLUGIN_LOG_BUFFER_LIMIT) {
      buffer.splice(0, buffer.length - PLUGIN_LOG_BUFFER_LIMIT)
    }
  }

  /** Returns the buffered redacted log entries for one plugin, oldest first. */
  logs(pluginId: string): PluginLogEntry[] {
    const buffer = this.logBuffers.get(pluginId)
    return buffer ? buffer.map((entry) => ({ ...entry })) : []
  }

  /** Clears the buffered runtime logs for one plugin. */
  clearLogs(pluginId: string): void {
    this.logBuffers.delete(pluginId)
  }

  /** Every plugin that was woken since the agent host started, with why one is disabled. */
  status(): PluginStatus[] {
    return [...this.statuses.values()]
  }

  /** Whether the plugin's script is loaded. */
  loaded(pluginId: string): boolean {
    return this.statuses.get(pluginId)?.state === 'active'
  }

  /** Whether the plugin's script is being loaded, and already makes calls. */
  loading(pluginId: string): boolean {
    return (this.inFlightActivations.get(pluginId) ?? 0) > 0
  }

  /** The plugins whose script is loaded and that hold the permission. */
  holders(permission: string): string[] {
    return [...this.statuses.values()]
      .filter(
        ({ id, state }) =>
          state === 'active' && hasPermission(this.grants.get(id) ?? [], permission),
      )
      .map(({ id }) => id)
  }

  /**
   * The plugin host's port, when the process is ready; it replaces the one before it. `hungIn` is
   * the plugin whose script the process before it hung in.
   */
  attach(port: PortChannel<AgentToPluginHost>, hungIn?: string): void {
    const hung = hungIn === undefined ? undefined : this.hungAgain(hungIn)
    if (this.stopped || !this.wanted) {
      port.close()
      return
    }
    this.detach()
    this.port = port
    port.onClose(() => {
      if (this.port !== port) return
      for (const [id, st] of this.statuses) {
        if (st.state === 'active') {
          this.recordLog(
            id,
            'warn',
            'Plugin host stopped unexpectedly; plugin will reload on use',
            {
              source: 'host',
            },
          )
        }
      }
      this.options.log('warn', 'The plugin host is gone; its plugins load again when woken')
      this.detach()
      this.settleIdle()
    })
    port.onMessage((data) => this.receive(port, data))
    const disabled = this.status()
      .filter((plugin) => plugin.state === 'disabled')
      .map(({ id, reason }) => ({ id, reason }))
    if (disabled.length > 0 || hung) port.send({ type: 'restore', disabled, hung })
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer)
      waiter.resolve()
    }
    this.waiters.clear()
    this.settleIdle()
  }

  /** Notes that the plugin host hung in the plugin's script, and gives every time it did. */
  private hungAgain(id: string): { id: string; at: number[] } | undefined {
    if (!this.plugins.has(id)) return undefined
    const at = [...(this.hangs.get(id) ?? []), this.now()]
    this.hangs.set(id, at)
    return { id, at }
  }

  /** Every secret a loaded script holds now. */
  *heldSecrets(): Iterable<string> {
    for (const held of this.secrets.values()) for (const values of held.values()) yield* values
  }

  /** Has both hosts mask the secrets in `answer`, which the script is about to get. */
  private holdSecrets(
    port: PortChannel<AgentToPluginHost>,
    pluginId: string,
    call: string,
    answer: SecretAnswer,
  ): void {
    const name = `${call} ${answer.name}`
    const values = maskableSecrets(answer.secrets.filter((value) => typeof value === 'string'))
    const held = this.secrets.get(pluginId) ?? new Map<string, string[]>()
    if (isDeepStrictEqual(held.get(name) ?? [], values)) return
    this.secrets.set(pluginId, held.set(name, values))
    port.send({ type: 'log-secrets', pluginId, values: [...held.values()].flat() })
  }

  /** Lets both hosts show again what only scripts that were unloaded held. */
  private forgetSecrets(port: PortChannel<AgentToPluginHost>): void {
    for (const pluginId of this.secrets.keys()) {
      if (this.holdsScript(pluginId)) continue
      this.secrets.delete(pluginId)
      port.send({ type: 'log-secrets', pluginId, values: [] })
    }
  }

  /** Whether the plugin host has the plugin's script loaded, or is loading it. */
  private holdsScript(pluginId: string): boolean {
    return this.statuses.get(pluginId)?.state === 'active' || this.inFlightActivations.has(pluginId)
  }

  /** Unloads every plugin and lets the plugin host go, for good. */
  stop(): void {
    this.stopped = true
    this.release()
    this.endMasking()
  }

  private release(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer)
      waiter.reject(unavailable('The plugin host is stopping'))
    }
    this.waiters.clear()
    const port = this.port
    this.detach()
    port?.close()
    if (this.wanted) this.options.want(false)
    this.wanted = false
  }

  /** Drops the port: what waited on it fails, and no plugin is loaded any more. */
  private detach(): void {
    const hadPort = this.port !== null
    this.port = null
    this.secrets.clear()
    for (const [id, pending] of this.pending) {
      this.pending.delete(id)
      pending.reject(unavailable('The plugin host stopped'))
    }
    const dropped = new Set<string>()
    for (const [id, plugin] of this.statuses) {
      if (plugin.state !== 'disabled') dropped.add(id)
    }
    if (hadPort) {
      for (const id of this.plugins.keys()) dropped.add(id)
      for (const id of this.inFlightActivations.keys()) dropped.add(id)
    }
    this.activeGeneration.clear()
    this.lastActivationGeneration.clear()
    this.inFlightActivations.clear()
    this.deactivatedGeneration.clear()
    this.invocations.clear()
    // A port can change while the previous host is still acknowledging a removal.
    this.statuses = new Map(
      [...this.statuses].filter(
        ([id, plugin]) => plugin.state === 'disabled' && this.plugins.has(id),
      ),
    )
    for (const id of this.statuses.keys()) dropped.delete(id)
    this.changed([...dropped])
  }

  private request(message: Request): Promise<unknown> {
    const port = this.port
    if (!port) {
      return Promise.reject(
        new PluginRequestError({ code: 'not_active', message: 'Nothing has woken the plugin yet' }),
      )
    }
    return new Promise((resolve, reject) => {
      const requestId = this.nextRequest++
      this.pending.set(requestId, { resolve, reject })
      port.send({ ...message, requestId } as AgentToPluginHost)
    })
  }

  private receive(port: PortChannel<AgentToPluginHost>, data: unknown): void {
    if (port !== this.port || typeof data !== 'object' || data === null) return
    const message = data as PluginHostToAgent
    switch (message.type) {
      case 'answer': {
        const pending = this.pending.get(message.requestId)
        if (!pending) return
        this.pending.delete(message.requestId)
        if (!('error' in message)) pending.resolve(message.result)
        else if (isPluginError(message.error)) pending.reject(new PluginRequestError(message.error))
        else pending.reject(new PluginRequestError({ code: 'failed', message: 'Unknown error' }))
        return
      }
      case 'status': {
        if (!Array.isArray(message.plugins)) return
        const prev = this.statuses
        const next = new Map(
          message.plugins.filter((plugin) => isPluginId(plugin?.id)).map((p) => [p.id, p]),
        )
        const dropped: string[] = []
        for (const id of prev.keys()) {
          if (!next.has(id)) {
            dropped.push(id)
            this.activeGeneration.delete(id)
          }
        }
        for (const [id, plugin] of next) {
          if (plugin.state !== 'active') this.activeGeneration.delete(id)
        }
        this.statuses = next
        this.forgetSecrets(port)
        this.changed(dropped)
        this.settleIdle()
        return
      }
      case 'function-call':
        this.answerFunction(port, message)
        return
      case 'log': {
        if (
          !isPluginId(message.pluginId) ||
          typeof message.level !== 'string' ||
          typeof message.text !== 'string'
        ) {
          return
        }
        const source =
          message.source === 'plugin' || message.source === 'host' ? message.source : undefined
        this.recordLog(message.pluginId, message.level, message.text, {
          at: message.at,
          source,
        })
        return
      }
    }
  }

  private answerFunction(
    port: PortChannel<AgentToPluginHost>,
    message: Extract<PluginHostToAgent, { type: 'function-call' }>,
  ): void {
    const { callId, pluginId, name, args, asked = [] } = message
    if (!Number.isSafeInteger(callId)) return
    const fail = (error: PluginCallFailure): void =>
      port.send({ type: 'function-result', callId, error })
    const functions = this.options.functions
    const plugin = this.plugins.get(pluginId)
    if (
      !isPluginId(pluginId) ||
      !plugin ||
      typeof name !== 'string' ||
      !Array.isArray(args) ||
      !Array.isArray(asked) ||
      !asked.every(isPluginAsked) ||
      !Object.hasOwn(functions, name)
    ) {
      fail({ code: 'unknown_function', message: `No host function "${String(name)}"` })
      return
    }
    const call = functions[name]!
    const generation = this.generationOf(pluginId)
    const stale = () =>
      call.requiresActiveScript &&
      (this.port !== port ||
        this.activeGeneration.get(pluginId) !== generation ||
        this.generationOf(pluginId) !== generation)
    if (stale()) {
      fail(STALE_CALL)
      return
    }
    const invocation =
      typeof message.invocation === 'string' ? this.invocations.get(message.invocation) : undefined
    const verifiedInvocation =
      invocation && invocation.pluginId === pluginId && invocation.generation === generation
        ? invocation
        : undefined
    // Also after the user allowed the permission below: by then the action or its page may be gone.
    if (!madeInAction(call, verifiedInvocation, this.options.pageOpen)) {
      const refused = `"${name}" answers only an action the user takes on an open page of the plugin`
      this.recordLog(pluginId, 'error', refused, { source: 'host' })
      fail({ code: 'permission_denied', message: refused })
      return
    }
    const permissions = this.grants.get(pluginId) ?? []
    const requested = optionalPermission(
      call.permission,
      permissions,
      this.optional.get(pluginId) ?? [],
      name,
      args,
    )
    if (requested && this.options.askPermission) {
      const deny = () =>
        fail({
          code: 'permission_denied',
          message: `Permission "${requested}" was not granted`,
        })
      if (this.refusals.get(pluginId)?.has(requested)) {
        deny()
        return
      }
      void this.options
        .askPermission(pluginId, requested)
        .catch(() => null)
        .then((allow) => {
          const replaced = generation !== this.generationOf(pluginId)
          if (allow === false && !replaced) {
            const refused = this.refusals.get(pluginId) ?? new Set<string>()
            this.refusals.set(pluginId, refused.add(requested))
          }
          if (this.port !== port) return
          if (!allow || replaced) {
            deny()
            return
          }
          const current = this.grants.get(pluginId) ?? []
          if (!current.includes(requested)) {
            this.grants.set(pluginId, [...current, requested])
            this.heard.clear()
          }
          this.answerFunction(port, message)
        })
      return
    }
    const syncBackend = hasSyncBackendActivation(plugin.activation)
    const missing = missingPermission(call.permission, permissions)
    if (missing !== null) {
      const denied = `"${name}" needs the permission "${missing}", which this plugin does not have`
      this.recordLog(pluginId, 'error', denied, { source: 'host' })
      fail({
        code: 'permission_denied',
        message: denied,
      })
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const waitMs = pluginCallWaitMs(name, args)
    Promise.race([
      Promise.resolve().then(() => {
        if (stale()) throw new PluginCallError(STALE_CALL.code, STALE_CALL.message)
        return whileAsked(asked, () =>
          call.run(
            {
              pluginId,
              permissions,
              ...(syncBackend ? { syncBackend: true } : {}),
              ...(verifiedInvocation ? { invocation: verifiedInvocation } : {}),
              record: (fact) => this.options.activity?.record(pluginId, fact),
            },
            args,
          ),
        )
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new PluginCallError('timeout', `timed out after ${waitMs}ms`)),
          waitMs,
        )
      }),
    ])
      .then(
        (answer) => {
          const secret = answer instanceof SecretAnswer
          // A script that was unloaded meanwhile gets no secret, which nothing would forget then.
          const gone =
            this.port !== port ||
            generation !== this.generationOf(pluginId) ||
            !this.holdsScript(pluginId)
          if ((secret && gone) || stale()) return fail(STALE_CALL)
          if (secret) this.holdSecrets(port, pluginId, name, answer)
          const result = secret ? answer.result : answer
          port.send({ type: 'function-result', callId, result: result ?? null })
        },
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error)
          this.recordLog(pluginId, 'error', `Host call "${name}" failed: ${message}`, {
            source: 'host',
          })
          const coded = error instanceof PluginCallError || isHostError(error)
          fail({ code: pluginCallErrorCode(coded ? error.code : null), message })
        },
      )
      .finally(() => clearTimeout(timer))
  }

  /**
   * With no plugin loaded, the process is let go after a while. It holds the plugins' recent
   * crashes, so it stays until those are too old to count.
   */
  private settleIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
    const plugins = this.status()
    if (this.stopped || !this.wanted || plugins.some((plugin) => plugin.state === 'active')) return
    const crashed = plugins.some((plugin) => plugin.state === 'idle' && plugin.crashes > 0)
    this.idleTimer = setTimeout(
      () => {
        this.idleTimer = null
        this.options.log('info', 'No plugin is loaded; the plugin host may stop')
        this.release()
      },
      crashed
        ? Math.max(this.timings.idleStopMs, this.timings.crashWindowMs)
        : this.timings.idleStopMs,
    )
  }

  /** The action must still belong to the script that obtained the grant. */
  mediaGeneration(pluginId: string): number | null {
    const generation = this.activeGeneration.get(pluginId)
    return generation !== undefined &&
      generation === this.generationOf(pluginId) &&
      this.grants.get(pluginId)?.includes('yuyu.files.pick')
      ? generation
      : null
  }

  /** Only the host's picker action may request this optional permission. */
  async requestMediaAccess(pluginId: string): Promise<boolean> {
    if (this.mediaGeneration(pluginId) !== null) return true
    const generation = this.activeGeneration.get(pluginId)
    const name = 'yuyu.files.pick'
    if (
      generation === undefined ||
      !this.optional.get(pluginId)?.includes(name) ||
      !(await this.options.askPermission?.(pluginId, name).catch(() => false))
    )
      return false
    if (
      this.generationOf(pluginId) !== generation ||
      this.activeGeneration.get(pluginId) !== generation
    )
      return false
    const current = this.grants.get(pluginId) ?? []
    if (!current.includes(name)) {
      this.grants.set(pluginId, [...current, name])
      this.heard.clear()
    }
    return true
  }

  private generationOf(pluginId: string): number {
    return this.generations.get(pluginId) ?? 0
  }

  private bumpGeneration(pluginId: string): number {
    const next = this.generationOf(pluginId) + 1
    this.generations.set(pluginId, next)
    this.refusals.delete(pluginId)
    for (const [id, inv] of this.invocations) {
      if (inv.pluginId === pluginId) this.invocations.delete(id)
    }
    return next
  }

  private staleActivationError(pluginId: string): PluginRequestError {
    if (!this.plugins.has(pluginId)) {
      return new PluginRequestError({ code: 'invalid', message: 'Unknown plugin' })
    }
    return new PluginRequestError({
      code: 'not_active',
      message: 'The plugin was reloaded before activation completed',
    })
  }

  private changed(dropped: readonly string[] = []): void {
    this.heard.clear()
    this.options.onStatus?.(this.status(), dropped)
  }
}
