// Sending a message once: a send whose answer never came keeps its `requestId`, which the same
// message sent again carries, and the host is asked whether the first one arrived.

import { useSyncExternalStore } from 'react'
import {
  CONFIRM_WAITS_MS,
  LOCAL_CONFIRM_WAITS_MS,
  confirmSend,
  fingerprint,
  mayHaveArrived,
  nextSend,
  timedOut,
  type PendingSend,
} from '@shared/pending-send'
import { randomId } from '@shared/random-id'
import { errorMessage, hostAt } from './host'
import { i18n } from './i18n'

/**
 * Checks whether the current runtime is the browser web client without eagerly importing
 * `./platform`, which reads `window.kettu` at module evaluation time in Node-env tests.
 */
const isWebClient = (): boolean => typeof window !== 'undefined' && window.kettu?.client === 'web'

/** What to show for a message that got no answer or failed. */
export function sendErrorMessage(error: unknown): string {
  return timedOut(error) ? i18n.t('errors.sendUnsure') : errorMessage(error)
}

/** Resolves to whether the host says the message arrived, while `current` says someone waits. */
export async function askWhetherSent(
  hostId: string | null,
  pending: PendingSend,
  current: () => boolean,
  onUnconfirmed?: () => void,
): Promise<boolean> {
  const { scope, requestId } = pending
  const ask = () => hostAt(hostId, 'sessions.checkSend', { scope, requestId })
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  // A saved, expired check gets one fresh lookup on return, never a new send.
  if (pending.unconfirmed) return confirmSend({ ask, current, wait, waits: [0] })
  if (hostId !== null || isWebClient()) return confirmSend({ ask, current, wait })

  let running = false
  const check = async () => {
    const reply = await ask()
    if (!reply.sent) running = reply.pending === true
    return reply
  }
  const arrived = await confirmSend({
    ask: check,
    current,
    wait,
    waits: LOCAL_CONFIRM_WAITS_MS,
  })
  if (arrived || !running || !onUnconfirmed || !current()) return arrived
  // Keep the short local warning deadline. Only a host still processing the send
  // needs the slower checks, within the same overall budget as a remote host.
  onUnconfirmed()
  return confirmSend({
    ask: check,
    current: () => running && current(),
    wait: (ms) => (running ? wait(ms) : Promise.resolve()),
    waits: CONFIRM_WAITS_MS.slice(LOCAL_CONFIRM_WAITS_MS.length),
  })
}

const MAX_KEPT = 200

interface KeptSend {
  pending: PendingSend
  onArrived: Set<() => void>
  checking: symbol | null
  confirmed?: true
}

/** The sends without an answer, by what was sent and where from. */
const kept = new Map<string, KeptSend>()

function startReceiptCheck(hostId: string | null, key: string, keptEntry: KeptSend): void {
  if (keptEntry.checking !== null) return
  const check = Symbol('send-once-check')
  keptEntry.checking = check
  void askWhetherSent(
    hostId,
    keptEntry.pending,
    () => kept.get(key) === keptEntry && keptEntry.checking === check,
  ).then(
    (arrived) => {
      if (keptEntry.checking === check) keptEntry.checking = null
      if (!arrived || kept.get(key) !== keptEntry) return
      keptEntry.confirmed = true
      kept.delete(key)
      for (const notify of keptEntry.onArrived) notify()
    },
    () => {
      if (keptEntry.checking === check) keptEntry.checking = null
    },
  )
}

/** A file question can outlive the busy turn that determined where it went. */
export function pendingSendRoute(
  place: string,
  hostId: string | null,
  scope: string,
  sent: unknown,
): string | undefined {
  if (!kept.size) return undefined
  return kept.get(sendOnceKey(place, hostId, scope, sent))?.pending.options
}

interface InFlightSend {
  promise: Promise<unknown>
  onArrived: Set<() => void>
}

/** Sends currently awaiting a reply, so reopening a control joins the same request. */
const inFlight = new Map<string, InFlightSend>()
const inFlightListeners = new Set<() => void>()

function subscribeInFlight(listener: () => void): () => void {
  inFlightListeners.add(listener)
  return () => {
    inFlightListeners.delete(listener)
  }
}

function notifyInFlight(): void {
  for (const listener of inFlightListeners) listener()
}

function sendOnceKeyForMessage(
  place: string,
  hostId: string | null,
  scope: string,
  message: string,
): string {
  const host = hostId === null ? '' : `h:${hostId}`
  return `${place}\0${host}\0${scope}\0${message}`
}

/** Stable key matching what `sendOnce` uses to group retries and in-flight requests. */
export function sendOnceKey(
  place: string,
  hostId: string | null,
  scope: string,
  sent: unknown,
): string {
  return sendOnceKeyForMessage(place, hostId, scope, fingerprint(sent))
}

/** Whether a `sendOnce` call for `key` is currently waiting on its host reply. */
export function isSendInFlight(key: string | null): boolean {
  return key !== null && inFlight.has(key)
}

/** Subscribes to whether a `sendOnce` call for `key` is currently in flight. */
export function useSendInFlight(key: string | null): boolean {
  return useSyncExternalStore(
    subscribeInFlight,
    () => isSendInFlight(key),
    () => false,
  )
}

/**
 * Sends a message from a place that keeps no draft on disk. `sent` holds everything that decides
 * what runs. `onArrived` is called when the send failed for want of an answer and the host said
 * later that it had arrived; it may clear what the user has not changed since.
 */
export function sendOnce<T>(options: {
  /** The control it is sent from. */
  place: string
  hostId: string | null
  /** The id of the session, Bot or task it is to, as its host knows it. */
  scope: string
  sent: unknown
  route?: string
  send(requestId: string, again: boolean): Promise<T>
  onArrived?(): void
}): Promise<T> {
  const { place, hostId, scope, send } = options
  const message = fingerprint(options.sent)
  const key = sendOnceKeyForMessage(place, hostId, scope, message)
  const running = inFlight.get(key)
  if (running) {
    if (options.onArrived) running.onArrived.add(options.onArrived)
    return running.promise as Promise<T>
  }
  const before = kept.get(key)
  const pending = nextSend(
    before?.pending,
    { scope, message, options: options.route ?? '' },
    randomId,
  )
  const onArrived = new Set<() => void>()
  if (options.onArrived) onArrived.add(options.onArrived)
  const entry: InFlightSend = {
    promise: undefined as unknown as Promise<unknown>,
    onArrived,
  }
  inFlight.set(key, entry)
  const run = (async (): Promise<T> => {
    try {
      const result = await send(pending.requestId, pending === before?.pending)
      if (kept.get(key)?.pending === pending) kept.delete(key)
      return result
    } catch (error) {
      if (!mayHaveArrived(error)) {
        if (kept.get(key)?.pending === pending) kept.delete(key)
        throw error
      }
      // An in-flight retry shares the receipt for the same request.
      if (before?.confirmed && before.pending === pending) throw error
      const current = kept.get(key)
      if (current?.pending === pending) {
        for (const notify of onArrived) current.onArrived.add(notify)
        startReceiptCheck(hostId, key, current)
      } else {
        const keptEntry: KeptSend = { pending, onArrived: new Set(onArrived), checking: null }
        kept.set(key, keptEntry)
        if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!)
        startReceiptCheck(hostId, key, keptEntry)
      }
      throw error
    } finally {
      if (inFlight.get(key) === entry) {
        inFlight.delete(key)
        notifyInFlight()
      }
    }
  })()
  entry.promise = run
  // Mark rejections observed so a fire-and-forget caller cannot trigger unhandledRejection while
  // callers awaiting `run` still receive the original rejection on the same microtask turn.
  void run.catch(() => {})
  if (inFlight.get(key) === entry) notifyInFlight()
  return run
}
