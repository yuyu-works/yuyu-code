// OpenClaw's ACP bridge exposes thought level and fast mode, but leaves the model to
// the Gateway. Use the same CLI and environment as the bridge, including its profile.
import os from 'node:os'
import type { HostTemplateKey } from '@shared/message-templates'
import type { Platform } from '@shared/platform'
import type { ConfigOption } from '@shared/thread'
import { runProgram, type ProgramRun } from '../adapter-install'
import type { LaunchSpec } from '../catalog'
import { AgentRequestError, type SessionTarget } from '../connection'
import { named, t } from '../i18n'
import { limiter } from '../map-limit'
import { mergeConfig } from '../session-updates'
import { isRecord } from '../validate/fields'
import type { AcpHooks } from './connection'

type Row = Record<string, unknown>
type Choice = NonNullable<ConfigOption['choices']>[number]

const limitReads = limiter(4)
const READ_MS = 5000

// Queueing and execution share one budget. A slow exit still occupies its slot.
async function gatewayRead(
  signal: AbortSignal,
  run: (timeoutMs: number) => Promise<ProgramRun | null>,
): Promise<ProgramRun | null | 'timeout'> {
  const deadline = Date.now() + READ_MS
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), READ_MS)
  })
  const read = limitReads(async () => {
    if (signal.aborted) return null
    const remaining = deadline - Date.now()
    return remaining > 0 ? run(remaining) : ('timeout' as const)
  })
  return Promise.race([read, timeout]).finally(() => clearTimeout(timer))
}

const labels = new Map<string, HostTemplateKey>([
  ['thought_level', 'codex.option.effort'],
  ['fast_mode', 'codex.option.fast'],
  ['verbose_level', 'openclaw.option.verbose'],
  ['trace_level', 'openclaw.option.trace'],
  ['reasoning_level', 'openclaw.option.reasoning'],
  ['response_usage', 'openclaw.option.usage'],
  ['elevated_level', 'openclaw.option.elevated'],
])

export function nameOpenClawOptions(config: ConfigOption[]): ConfigOption[] {
  return config.map((option) => {
    const key = labels.get(option.id)
    return key ? { ...option, ...named(key) } : option
  })
}

function word(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function modelRef(row: unknown): string {
  if (!isRecord(row)) return ''
  const provider = word(row.modelProvider)
  const id = word(row.model)
  return provider && id ? `${provider}/${id}` : id
}

function modelOption(catalog: unknown, current: string): ConfigOption | null {
  if (!Array.isArray(catalog)) return null
  const choices = new Map<string, Choice>()
  const names = new Set<string>()
  const duplicates = new Set<string>()
  for (const row of catalog) {
    if (!isRecord(row) || row.manualSelectionAllowed === false) continue
    const provider = word(row.provider)
    const id = word(row.id)
    if (!provider || !id) continue
    const value = `${provider}/${id}`
    if (choices.has(value)) continue
    const name = word(row.name) || id
    if (names.has(name)) duplicates.add(name)
    names.add(name)
    choices.set(value, { value, name, group: provider })
  }
  if (!choices.size) return null
  // The short list on mobile does not show the provider group.
  for (const choice of choices.values()) {
    if (duplicates.has(choice.name)) choice.description = choice.value
  }
  return {
    id: 'model',
    name: t('agent.openclawModel'),
    category: 'model',
    type: 'select',
    value: current,
    choices: [...choices.values()],
  }
}

/** A new ACP handle is a UUID. A session returned by session/list already has its full key. */
function matchingSession(rows: unknown, id: string): Row | undefined {
  if (!Array.isArray(rows)) return
  const alias = id.startsWith('acp-bridge:') ? id : `acp-bridge:${id}`
  const matches = rows.filter(isRecord).filter(({ key }) => {
    if (key === id) return true
    if (typeof key !== 'string' || id.startsWith('agent:')) return false
    return key.replace(/^agent:[^:]+:/, '') === alias
  })
  return matches.length === 1 ? matches[0] : undefined
}

interface Session {
  id: string
  key: string
  controls: ConfigOption[]
  model: ConfigOption | null
  controller: AbortController
  warnings: Set<string>
  retryAfterTurn: boolean
  timer?: ReturnType<typeof setTimeout>
  catalogCalls: number
  unscoped?: boolean
}

function options(session: Session): ConfigOption[] {
  return session.model ? [...session.controls, session.model] : session.controls
}

export class OpenClawModels {
  private readonly sessions = new Map<string, Session>()

  constructor(
    private readonly spec: LaunchSpec,
    private readonly hooks: AcpHooks,
    private readonly targets: ReadonlyMap<string, SessionTarget>,
  ) {}

  private warn(session: Session, method: string, reason: string): null {
    const message = `OpenClaw Gateway ${method}: ${reason}`
    if (!session.controller.signal.aborted && !session.warnings.has(message)) {
      session.warnings.add(message)
      this.hooks.log('warn', message)
    }
    return null
  }

  private async call(
    session: Session,
    method: 'sessions.list' | 'models.list' | 'sessions.patch',
    params: Row,
  ): Promise<Row | null> {
    const { signal } = session.controller
    if (signal.aborted) return null
    if (method === 'models.list') session.catalogCalls++
    const execute = (timeoutMs: number) =>
      runProgram({
        program: this.spec.command,
        args: [
          ...this.spec.args.slice(0, -1),
          'gateway',
          'call',
          method,
          '--json',
          '--params',
          JSON.stringify(params),
        ],
        env: { ...(this.hooks.env ?? process.env), ...this.spec.env },
        cwd: os.homedir(),
        platform: this.hooks.platform ?? (process.platform as Platform),
        timeoutMs,
        probe: { maxBuffer: 4 * 1024 * 1024 },
        signal,
      }).catch(() => null)
    const run =
      method === 'sessions.patch' ? await execute(8000) : await gatewayRead(signal, execute)
    if (run === 'timeout') return this.warn(session, method, 'timeout')
    if (signal.aborted || run?.aborted) return null
    if (run?.timedOut) return this.warn(session, method, 'timeout')
    if (!run || run.error) return this.warn(session, method, 'command failed')
    if (run.code !== 0) {
      // Older Gateways only accept an unscoped catalog. Never retry a refused write.
      if (
        method === 'models.list' &&
        session.catalogCalls < 3 &&
        params.sessionKey &&
        /invalid models\.list params/i.test(run.output.toString())
      ) {
        session.unscoped = true
        return this.call(session, 'models.list', {})
      }
      return this.warn(session, method, `exit code ${run.code}`)
    }
    try {
      const result: unknown = JSON.parse(run.stdout)
      if (isRecord(result)) return result
    } catch {
      // The command's output can contain private data.
    }
    return this.warn(session, method, 'invalid JSON response')
  }

  /** False means the Gateway was unavailable. A locked or ambiguous session is final. */
  private async read(session: Session): Promise<boolean> {
    const { id } = session
    const list = await this.call(session, 'sessions.list', { search: id, limit: 20 })
    if (!list) return false
    if (!Array.isArray(list.sessions)) {
      this.warn(session, 'sessions.list', 'invalid response')
      return false
    }
    const row = matchingSession(list.sessions, id)
    // Before 2026.11.1 the bridge registers a new session only on its first prompt.
    if (!list.sessions.length && !id.startsWith('agent:')) {
      session.key = id.startsWith('acp-bridge:') ? id : `acp-bridge:${id}`
    } else if (typeof row?.key === 'string' && row.modelSelectionLocked !== true) {
      session.key = row.key
    } else {
      session.model = null
      return true
    }
    const current = modelRef(row) || modelRef(list.defaults)
    const params = session.unscoped ? {} : { sessionKey: session.key }
    const catalog = await this.call(session, 'models.list', params)
    if (Array.isArray(catalog?.models)) {
      session.model = modelOption(catalog.models, current)
      return true
    }
    if (catalog) this.warn(session, 'models.list', 'invalid response')
    if (current && current !== session.model?.value) {
      session.model = {
        id: 'model',
        name: t('agent.openclawModel'),
        category: 'model',
        type: 'select',
        value: current,
        choices: [{ value: current, name: current }],
        currentModelOnly: true,
      }
    }
    return false
  }

  async open(id: string, config: ConfigOption[]): Promise<ConfigOption[]> {
    this.forget(id)
    if (config.some((o) => o.category === 'model' || o.id === 'model')) return config
    const session: Session = {
      id,
      key: '',
      controls: config,
      model: null,
      controller: new AbortController(),
      warnings: new Set(),
      retryAfterTurn: false,
      catalogCalls: 0,
    }
    this.sessions.set(id, session)
    session.retryAfterTurn = !(await this.read(session))
    return options(session)
  }

  afterTurn(id: string): void {
    const session = this.sessions.get(id)
    if (!session?.retryAfterTurn) return
    session.retryAfterTurn = false
    void this.retry(session, true)
  }

  private async retry(session: Session, again: boolean): Promise<void> {
    const before = session.model
    const done = await this.read(session)
    if (session.controller.signal.aborted) return
    if (!done && again && session.catalogCalls < 3) {
      session.timer = setTimeout(() => void this.retry(session, false), 2000)
      session.timer.unref()
    }
    if (session.model !== before) {
      this.targets.get(session.id)?.apply({
        patches: [{ op: 'session.update', changes: { config: options(session) } }],
        effects: [],
      })
    }
  }

  has(id: string): boolean {
    return this.sessions.has(id)
  }

  /** Both config notifications and replies replace the bridge's whole set of controls. */
  reconcile(id: string, config: ConfigOption[]): ConfigOption[] {
    const session = this.sessions.get(id)
    if (!session) return config
    if (config.some((o) => o.category === 'model' || o.id === 'model')) {
      this.forget(id)
      return config
    }
    session.controls = mergeConfig(session.controls, config)
    return options(session)
  }

  async select(id: string, value: string | boolean): Promise<ConfigOption[]> {
    const session = this.sessions.get(id)
    const failed = () => new AgentRequestError('agent_error', t('agent.openclawModelSwitchFailed'))
    if (!session?.model?.choices?.some((choice) => choice.value === value)) throw failed()
    const { key } = session
    const result = await this.call(session, 'sessions.patch', { key, model: value })
    if (result?.ok !== true || typeof result.key !== 'string') throw failed()
    const canonical =
      key.startsWith('acp-bridge:') && result.key.replace(/^agent:[^:]+:/, '') === key
    if (result.key !== key && !canonical) throw failed()
    let actual = modelRef(result.resolved)
    if (!actual) {
      const list = await this.call(session, 'sessions.list', { search: result.key, limit: 20 })
      actual = modelRef(matchingSession(list?.sessions, result.key))
    }
    if (this.sessions.get(id) !== session || actual !== value) throw failed()
    session.key = result.key
    session.model = { ...session.model, value }
    return options(session)
  }

  forget(id: string): void {
    const session = this.sessions.get(id)
    if (!session) return
    this.sessions.delete(id)
    clearTimeout(session.timer)
    session.controller.abort()
  }

  close(): void {
    for (const id of this.sessions.keys()) this.forget(id)
  }
}
