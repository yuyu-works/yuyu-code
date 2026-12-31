import type { ConfigOption } from '@shared/thread'
import { raceAbort } from '../race-abort'
import { HELD_MODE, mergePreservedConfig, restoreOrder } from './agy-access'
import { currentMode, MODE_OPTION } from './agy-plan'
import { restoreAgyReattachConfig } from './agy-server-restart'

/** A prompt owns the entire automatic re-attach, including any replay and config requests. */
export async function withAgyReattachBudget(
  promptDone: Promise<void>,
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<ConfigOption[]>,
): Promise<ConfigOption[] | undefined> {
  const controller = new AbortController()
  const stop = () => controller.abort()
  const timer = setTimeout(stop, timeoutMs)
  timer.unref?.()
  void promptDone.then(stop)
  try {
    return await raceAbort(run(controller.signal), controller.signal)
  } catch (error) {
    if (!controller.signal.aborted) throw error
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

/** Also stop waiting locally when the server never acknowledges cancellation. */
export function agyRequestOptions(signal?: AbortSignal) {
  signal?.throwIfAborted()
  return signal && { cancellationSignal: signal, stopWaitingOnCancel: true }
}

export function withModeValue(config: readonly ConfigOption[], mode: string): ConfigOption[] {
  return config.map((option) =>
    option.id === MODE_OPTION && option.type === 'select' ? { ...option, value: mode } : option,
  )
}

/** Restore the wire mode last, after any model change that can reset it. */
export async function restoreAgyV1Config(params: {
  sessionId: string
  initial: ConfigOption[]
  previous: readonly ConfigOption[]
  beforeRawMode: string | null
  wanted: string | null
  signal?: AbortSignal
  applyOption: (id: string, value: string | boolean) => Promise<ConfigOption[]>
  ensureModel: (config: ConfigOption[]) => Promise<ConfigOption[]>
  log: (level: 'warn', message: string) => void
}): Promise<ConfigOption[]> {
  const { sessionId, initial, previous, wanted, signal, log } = params
  const omitted = restoreOrder(previous)
    .filter((option) => !initial.some((candidate) => candidate.id === option.id))
    .map((option) => option.id)
  if (omitted.length > 0) {
    log(
      'warn',
      `agy session ${sessionId} resume omitted config options (${omitted.join(', ')}); attempting restore`,
    )
  }
  let config = await restoreAgyReattachConfig(params)
  signal?.throwIfAborted()
  config = await params.ensureModel(config)
  signal?.throwIfAborted()
  if (wanted !== null && currentMode(config) !== wanted) {
    const modeMissing = currentMode(config) === null
    try {
      const updated = await params.applyOption(MODE_OPTION, wanted)
      config = mergePreservedConfig(config, updated)
    } catch (error) {
      signal?.throwIfAborted()
      if (!(modeMissing && wanted === HELD_MODE && params.beforeRawMode === HELD_MODE)) throw error
      log(
        'warn',
        `agy session ${sessionId} resume omitted mode option and refused ${wanted}: ${(error as Error).message}`,
      )
    }
  }
  const hadMode = currentMode(config) !== null
  config = mergePreservedConfig(previous, config)
  return !hadMode && wanted !== null ? withModeValue(config, wanted) : config
}
