import type { SessionUpdate } from '@agentclientprotocol/sdk/unstable'
import type { ConfigOption } from '@shared/thread'
import { AgentRequestError, type SessionOptions, type SessionSetup } from '../connection'
import { t } from '../i18n'
import { raceAbort } from '../race-abort'
import { sessionGone } from '../resume-failure'
import { DoubaoModeRefused, unavailableMode } from './doubao-mode'

export class DoubaoLoads {
  private readonly open = new Map<string, SessionSetup>()
  // Doubao keeps the session open even if the window stopped waiting. Keep at most one history.
  private unclaimed?: { id: string; updates: SessionUpdate[] }
  private readonly pending = new Map<
    string,
    {
      result: Promise<SessionSetup>
      stop: AbortController
      readers: (AbortSignal | undefined)[]
      replay?: SessionUpdate[] | null
    }
  >()

  constructor(private readonly deliver: (id: string, update: SessionUpdate) => void) {}

  // A replacement target needs the whole replay, including the part before cancellation.
  buffer(id: string, update: SessionUpdate) {
    const replay = this.pending.get(id)?.replay
    if (replay === undefined) return false
    // An archived replay still arriving from the process has no destination.
    replay?.push(update)
    return true
  }

  has(id: string) {
    return this.open.has(id)
  }

  remember(id: string, config: ConfigOption[]) {
    if (!this.pending.has(id)) this.open.set(id, { config })
  }

  discardReplay(id: string) {
    if (this.unclaimed?.id === id) this.unclaimed = undefined
    const pending = this.pending.get(id)
    if (pending?.replay) pending.replay = null
  }

  forget(id: string) {
    this.discardReplay(id)
    this.pending.get(id)?.stop.abort(new AgentRequestError('closed', t('session.closing')))
    this.pending.delete(id)
    this.open.delete(id)
  }

  clear() {
    for (const id of this.pending.keys()) this.forget(id)
    this.unclaimed = undefined
    this.open.clear()
  }

  async load(
    id: string,
    options: SessionOptions,
    saved: ConfigOption[],
    run: () => Promise<SessionSetup>,
    setMode: (mode: string) => Promise<void>,
  ): Promise<SessionSetup> {
    options.signal?.throwIfAborted()
    let pending = this.pending.get(id)
    if (!pending) {
      const stop = new AbortController()
      const held = !options.quiet && this.unclaimed?.id === id ? this.unclaimed : undefined
      const existing = held && this.open.get(id)
      if (held) this.unclaimed = undefined
      // Claim through the same pending load so two opens share one delivery.
      const replay =
        held && existing ? held.updates : !options.quiet && options.signal ? [] : undefined
      const readers: (AbortSignal | undefined)[] = []
      const result = raceAbort(
        existing
          ? Promise.resolve(existing)
          : this.reopen(id, saved, options.initialMode, run, setMode, stop.signal),
        stop.signal,
      )
        .then((setup) => {
          stop.signal.throwIfAborted()
          const updates = this.pending.get(id)?.replay
          if (updates) {
            if (readers.some((signal) => !signal?.aborted)) {
              for (const update of updates) this.deliver(id, update)
            } else this.unclaimed = { id, updates }
          }
          this.open.set(id, setup)
          return setup
        })
        .finally(() => {
          if (this.pending.get(id)?.stop === stop) this.pending.delete(id)
        })
      pending = { result, stop, replay, readers }
      this.pending.set(id, pending)
    }
    if (!options.quiet && pending.replay) pending.readers.push(options.signal)
    let setup: SessionSetup
    try {
      setup = await raceAbort(pending.result, options.signal)
    } catch (error) {
      options.signal?.throwIfAborted()
      if (
        !(error instanceof AgentRequestError) ||
        (error.data as { reason?: unknown } | null)?.reason !== 'session_already_open'
      )
        throw error
      const existing = options.quiet && this.open.get(id)
      if (!existing)
        throw new AgentRequestError(
          'agent_error',
          t('doubao.openElsewhere'),
          error.code,
          error.data,
        )
      setup = existing
    }
    options.signal?.throwIfAborted()
    // If everyone stopped, the next quiet attach must still suppress the saved mode.
    if (setup.doubaoModeFallback && this.open.get(id) === setup) this.remember(id, setup.config)
    return setup
  }

  private async reopen(
    id: string,
    saved: ConfigOption[],
    initialMode: string | undefined,
    run: () => Promise<SessionSetup>,
    setMode: (mode: string) => Promise<void>,
    signal: AbortSignal,
  ) {
    try {
      return await run()
    } catch (error) {
      if (!unavailableMode(error)) throw error
      signal.throwIfAborted()
      const replay = this.pending.get(id)?.replay
      if (replay) replay.length = 0
      const refused = DoubaoModeRefused.from(
        error,
        saved.length ? saved : (this.open.get(id)?.config ?? []),
        initialMode,
      )
      this.open.delete(id)
      // Doubao 2.42 reads its own saved choice on load. set_mode only works once it opens.
      const setup = await run().catch((again: unknown) => {
        if (unavailableMode(again) || sessionGone('doubao', id, again)) throw refused
        throw again
      })
      signal.throwIfAborted()
      const config = await refused.useSafeMode(setup.config, setMode)
      return { ...setup, config, doubaoModeFallback: refused.message }
    }
  }
}
