// OpenClaw's ACP bridge exposes thought level and fast mode, but leaves the model to
// the Gateway. Use the same CLI and environment as the bridge, including its profile.
import os from 'node:os'
import type { Platform } from '@shared/platform'
import type { ConfigOption } from '@shared/thread'
import { runProgram } from '../adapter-install'
import type { LaunchSpec } from '../catalog'
import { AgentRequestError } from '../connection'
import type { Env } from '../find-command'
import { t } from '../i18n'
import { mergeConfig } from '../session-updates'
import { isRecord } from '../validate/fields'

type Row = Record<string, unknown>
type Choice = NonNullable<ConfigOption['choices']>[number]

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

export class OpenClawModels {
  private readonly sessions = new Map<
    string,
    { key: string; controls: ConfigOption[]; model: ConfigOption }
  >()
  private readonly controller = new AbortController()

  constructor(
    private readonly spec: LaunchSpec,
    private readonly env: Env,
    private readonly platform: Platform,
  ) {}

  private async call(
    method: 'sessions.list' | 'models.list' | 'sessions.patch',
    params: Row,
  ): Promise<Row | null> {
    const run = await runProgram({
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
      env: { ...this.env, ...this.spec.env },
      cwd: os.homedir(),
      platform: this.platform,
      timeoutMs: 8000,
      probe: { maxBuffer: 4 * 1024 * 1024 },
      signal: this.controller.signal,
    }).catch(() => null)
    if (!run || run.timedOut || run.aborted || run.error) return null
    if (run.code !== 0) {
      // Older Gateways only accept an unscoped catalog. Never retry a refused write.
      if (
        method === 'models.list' &&
        params.sessionKey &&
        /invalid models\.list params/i.test(run.output.toString())
      ) {
        return this.call('models.list', {})
      }
      return null
    }
    try {
      const result: unknown = JSON.parse(run.stdout)
      return isRecord(result) ? result : null
    } catch {
      return null
    }
  }

  async open(id: string, config: ConfigOption[]): Promise<ConfigOption[]> {
    this.forget(id)
    if (config.some((o) => o.category === 'model' || o.id === 'model')) return config
    const list = await this.call('sessions.list', { search: id, limit: 20 })
    const row = matchingSession(list?.sessions, id)
    if (!row || typeof row.key !== 'string' || row.modelSelectionLocked === true) return config
    const catalog = await this.call('models.list', { sessionKey: row.key })
    const model = modelOption(catalog?.models, modelRef(row) || modelRef(list?.defaults))
    if (!model) return config
    this.sessions.set(id, { key: row.key, controls: config, model })
    return [...config, model]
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
    return [...session.controls, session.model]
  }

  async select(id: string, value: string | boolean): Promise<ConfigOption[]> {
    const session = this.sessions.get(id)
    const failed = () => new AgentRequestError('agent_error', t('agent.openclawModelSwitchFailed'))
    if (!session?.model.choices?.some((choice) => choice.value === value)) throw failed()
    const { key } = session
    const result = await this.call('sessions.patch', { key, model: value })
    if (result?.ok !== true || result.key !== key) throw failed()
    let actual = modelRef(result.resolved)
    if (!actual) {
      const list = await this.call('sessions.list', { search: key, limit: 20 })
      actual = modelRef(matchingSession(list?.sessions, key))
    }
    if (this.sessions.get(id) !== session || actual !== value) throw failed()
    session.model = { ...session.model, value }
    return [...session.controls, session.model]
  }

  forget(id: string): void {
    this.sessions.delete(id)
  }

  close(): void {
    this.controller.abort()
    this.sessions.clear()
  }
}
