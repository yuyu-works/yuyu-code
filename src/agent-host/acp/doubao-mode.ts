import type { ConfigOption } from '@shared/thread'
import { AgentRequestError } from '../connection'
import { t } from '../i18n'
import { SYNTHETIC_MODE_ID } from '../session-updates'

export function unavailableMode(error: unknown): error is AgentRequestError {
  return (
    error instanceof AgentRequestError &&
    error.kind === 'agent_error' &&
    error.code === -32602 &&
    /^This permission mode is unavailable\.?$/i.test(error.message.trim())
  )
}

function modeOf(config: ConfigOption[]) {
  return config.find((o) => o.category === 'mode')
}

/** A saved mode failed and even the next load could not restore this session. */
export class DoubaoModeRefused extends AgentRequestError {
  static from(error: AgentRequestError, saved: ConfigOption[], initial?: string) {
    const option = modeOf(saved) ?? saved.find((o) => o.id === '_permissions')
    const data = error.data as {
      modeId?: unknown
      modeName?: unknown
      permissionMode?: unknown
    } | null
    const id = data?.modeId ?? data?.permissionMode ?? option?.value ?? initial
    const mode = typeof id === 'string' ? id : ''
    const label =
      typeof data?.modeName === 'string'
        ? data.modeName
        : option?.choices?.find((o) => o.value === mode)?.name
    const planOnly = initial === 'plan' || option?.value === 'plan' || mode === 'plan'
    return new DoubaoModeRefused(planOnly, label || mode)
  }

  private constructor(
    private readonly planOnly: boolean,
    label: string,
  ) {
    super(
      'agent_error',
      label ? t('doubao.modeUnavailable', { mode: label }) : t('doubao.savedModeUnavailable'),
      -32602,
    )
  }

  async useSafeMode(config: ConfigOption[], setMode: (mode: string) => Promise<void>) {
    const option = modeOf(config)
    const choices = option?.choices
    const plan = this.planOnly || option?.value === 'plan'
    const safe =
      (!plan && choices?.find((o) => o.value === 'default')) ||
      choices?.find((o) => o.value === 'plan')
    if (!option || !safe) throw this
    if (option.value !== safe.value) {
      try {
        await setMode(safe.value)
      } catch (error) {
        if (!unavailableMode(error)) throw error
        throw this
      }
    }
    return config.map((o) =>
      o === option
        ? { ...o, value: safe.value }
        : o.id === '_permissions'
          ? { ...o, value: 'ask_always' }
          : o,
    )
  }
}

// The ordinary restore pass can reapply either representation of the old permission.
export function keepDoubaoMode(
  config: ConfigOption[],
  values: Record<string, string | boolean>,
  saved?: Record<string, string | boolean>,
) {
  const mode = modeOf(config)
  for (const id of new Set(['mode', SYNTHETIC_MODE_ID, '_permissions', mode?.id])) {
    if (!id) continue
    delete values[id]
    if (saved && id in saved && mode) saved[id] = id === '_permissions' ? 'ask_always' : mode.value
  }
}

export function doubaoNotice(title: string, config: ConfigOption[], resumed: boolean) {
  const option = modeOf(config)
  const mode = option?.choices?.find((o) => o.value === option.value)?.name ?? String(option?.value)
  return {
    kind: 'notice' as const,
    severity: 'info' as const,
    title,
    description: resumed ? t('doubao.reopened', { mode }) : t('doubao.continued', { mode }),
  }
}
