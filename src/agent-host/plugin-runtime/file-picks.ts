// The images a user chooses for a plugin's page (`yuyu.files.pick`). The script gets an id at once
// and hears the outcome with `yuyu.page.result`, since the system's picker may stay open for long.
// The paths come from main's picker alone: none is taken from a script, a window or a device, and
// none is given to one.

import { randomBytes } from 'node:crypto'
import {
  PLUGIN_PICK_SOURCES,
  type PluginPageResultEvent,
  type PluginPickAnswer,
  type PluginPickFailureCode,
  type PluginPickProgress,
  type PluginPickRequest,
} from '@shared/plugin-files'
import { PluginCallError } from '@shared/plugin-host'
import { MEDIA_LIMITS, MEDIA_TYPES, type MediaRef } from '@shared/plugin-media'
import { isRecord } from '../plugins/platform-fields'
import type { PluginCallContext, PluginInvocationContext } from './call'
import {
  covers,
  UnsupportedImage,
  type MediaOrigin,
  type MediaScope,
  type PluginMedia,
} from './media'

/** How long main may take to say whether the picker opened. */
const OPEN_MS = 15_000

export interface PluginFilePicksDeps {
  /** The window a port belongs to; null for a device's port and for none of this app's windows. */
  window(portId: string): number | null
  /** Whether that window still has the page open. */
  pageOpen(page: MediaOrigin): boolean
  title(pluginId: string): string
  /** Asks main for the picker; it answers through `answer`. */
  open(request: PluginPickRequest): void
  media: Pick<PluginMedia, 'full' | 'pick'>
  /**
   * Tells the plugin's script, while it runs, with `yuyu.page.result`. Settles once its listeners
   * are done with it, or have had their time.
   */
  tell(pluginId: string, result: PluginPageResultEvent): Promise<void>
  /** Tells the window of the page what came of the picker that `action` opened. */
  show(page: MediaOrigin, action: string, progress: PluginPickProgress): void
}

interface Choice {
  accept: readonly MediaRef['mime'][]
  maxItems: number
}

interface Pending extends Choice {
  origin: MediaOrigin
  /** What the user pressed on the page. */
  action: string
  /** The script's call, which waits until main has opened the picker or refused to. */
  opening: ReturnType<typeof Promise.withResolvers<{ pending: string }>> | null
  timer: ReturnType<typeof setTimeout>
}

type Outcome = PluginPageResultEvent extends infer E
  ? E extends unknown
    ? Omit<E, 'instance' | 'pending'>
    : never
  : never

function invalid(message: string): never {
  throw new PluginCallError('invalid_params', message)
}

function busy(message: string): never {
  throw new PluginCallError('busy', message)
}

const FIELDS: ReadonlySet<string> = new Set(['accept', 'multiple', 'maxItems', 'source'])

function choice(input: unknown = {}): Choice {
  if (!isRecord(input)) invalid('Expected an object of options')
  for (const key of Object.keys(input)) if (!FIELDS.has(key)) invalid('Unknown option')
  const { accept = MEDIA_TYPES, multiple = false, source = 'system' } = input
  if (!Array.isArray(accept) || !accept.length || new Set(accept).size !== accept.length)
    invalid('accept must list image types, each once')
  const types = accept.map(
    (type) => MEDIA_TYPES.find((known) => known === type) ?? invalid('Unknown type in accept'),
  )
  if (typeof multiple !== 'boolean') invalid('multiple must be true or false')
  if (!PLUGIN_PICK_SOURCES.some((known) => known === source)) invalid('Unknown source')
  const { maxItems = multiple ? MEDIA_LIMITS.items : 1 } = input
  if (
    typeof maxItems !== 'number' ||
    !Number.isInteger(maxItems) ||
    maxItems < 1 ||
    maxItems > MEDIA_LIMITS.items
  )
    invalid(`maxItems must be a whole number of 1 to ${MEDIA_LIMITS.items}`)
  if (!multiple && maxItems > 1) invalid('maxItems above 1 needs multiple')
  return { accept: types, maxItems }
}

function failureCode(error: unknown): PluginPickFailureCode {
  if (error instanceof UnsupportedImage) return 'unsupported_type'
  const code = error instanceof PluginCallError ? error.code : 'failed'
  return code === 'too_large' || code === 'busy' || code === 'unavailable' ? code : 'failed'
}

export class PluginFilePicks {
  private readonly pending = new Map<string, Pending>()
  /** The actions that opened a picker: a plugin cannot open one after another for a single click. */
  private readonly used = new WeakSet<PluginInvocationContext>()

  constructor(private readonly deps: PluginFilePicksDeps) {}

  /** `yuyu.files.pick`, for the action the user just ran on the plugin's page. */
  async pick(
    { pluginId, invocation }: PluginCallContext,
    input: unknown,
  ): Promise<{ pending: string }> {
    // The client refuses this before it asks for a permission; a caller of another kind gets no way in.
    if (invocation?.kind !== 'pageAction' || !invocation.pageInstance)
      throw new PluginCallError('permission_denied', 'Only an action on a page may open the picker')
    const { portId, pageInstance: instance, action = '' } = invocation
    const page = { pluginId, portId, instance }
    const options = choice(input)
    const windowId = this.deps.window(portId)
    if (windowId === null)
      throw new PluginCallError('unavailable', 'The page is in no window of this computer')
    if (this.used.has(invocation)) busy('This action opened a picker already')
    for (const { origin } of this.pending.values()) {
      if (origin.portId === portId) busy('Another choice of images is not finished')
    }
    if (this.deps.media.full(pluginId)) busy('Release images first')
    // An action can outlast its page, and so can the prompt for its permission. Nothing below waits,
    // so this still holds as the picker opens.
    if (!this.deps.pageOpen(page))
      throw new PluginCallError('permission_denied', 'The page has closed')
    this.used.add(invocation)
    const id = 'pick_' + randomBytes(18).toString('base64url')
    const opening = Promise.withResolvers<{ pending: string }>()
    // Recorded before main is asked, which may answer at any time after.
    this.pending.set(id, {
      ...options,
      origin: page,
      action,
      opening,
      timer: this.timer(id, OPEN_MS),
    })
    try {
      this.deps.open({ id, windowId, title: this.deps.title(pluginId), ...options })
    } catch {
      this.answer(id, { state: 'refused', code: 'unavailable' })
    }
    return opening.promise
  }

  /** Main's word on a picker: first whether it opened, then what the user did. */
  answer(id: string, answer: PluginPickAnswer): void {
    const pick = this.pending.get(id)
    if (!pick) return
    if (pick.opening) {
      if (answer.state === 'opened') {
        clearTimeout(pick.timer)
        pick.timer = this.timer(id, MEDIA_LIMITS.pickMs)
        pick.opening.resolve({ pending: id })
        pick.opening = null
      } else {
        this.fail(id, answer.state === 'refused' ? answer.code : 'unavailable')
      }
    } else if (answer.state === 'chosen') {
      void this.take(id, pick, answer.paths)
    } else if (answer.state === 'cancelled') {
      void this.settle(id, { outcome: 'declined' })
    } else if (answer.state === 'refused') {
      void this.settle(id, { outcome: 'failed', failureCode: answer.code })
    }
  }

  /** The time for a choice is over. The system's picker stays open, and what it gives is void. */
  expire(id: string): void {
    if (this.pending.get(id)?.opening) this.fail(id, 'unavailable')
    else void this.settle(id, { outcome: 'expired' })
  }

  /**
   * A page closed, or all of a plugin's do as it stops: no script is left to tell. A window that
   * still shows the page reads it again, and keeps no places for images that never come.
   */
  close(scope: MediaScope): void {
    for (const [id, pick] of this.pending) {
      if (!covers(scope, pick.origin)) continue
      if (pick.opening) {
        this.fail(id, 'unavailable')
      } else {
        this.forget(id)
        this.deps.show(pick.origin, pick.action, { state: 'done' })
      }
    }
  }

  private async take(id: string, pick: Pending, paths: readonly string[]): Promise<void> {
    // The import has a time of its own.
    clearTimeout(pick.timer)
    let outcome: Outcome
    try {
      if (paths.length > pick.maxItems)
        throw new PluginCallError('too_large', 'More images than asked for')
      this.deps.show(pick.origin, pick.action, { state: 'importing', count: paths.length })
      const items = await this.deps.media.pick(pick.origin, paths, pick.accept)
      outcome = { outcome: 'accepted', value: { items } }
    } catch (error) {
      outcome = { outcome: 'failed', failureCode: failureCode(error) }
    }
    await this.settle(id, outcome)
  }

  private timer(id: string, ms: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => this.expire(id), ms)
    timer.unref?.()
    return timer
  }

  private forget(id: string): Pending | undefined {
    const pick = this.pending.get(id)
    clearTimeout(pick?.timer)
    this.pending.delete(id)
    return pick
  }

  /** Ends a pick whose picker never opened: the script's call fails. */
  private fail(id: string, code: 'busy' | 'unavailable'): void {
    this.forget(id)?.opening?.reject(new PluginCallError(code, 'The picker could not open'))
  }

  /** Ends a pick whose id the script has. */
  private async settle(id: string, result: Outcome): Promise<void> {
    const pick = this.forget(id)
    if (!pick) return
    const { origin, action } = pick
    const { pluginId, instance } = origin
    const told = this.deps.tell(pluginId, { instance, pending: id, ...result })
    // The user knows of the picker they closed.
    if (result.outcome === 'declined') return
    if (result.outcome !== 'accepted') {
      const problem = result.outcome === 'failed' ? result.failureCode : result.outcome
      this.deps.show(origin, action, { state: 'failed', problem })
    }
    // The page keeps the places of new images until its script can name them.
    await told
    this.deps.show(origin, action, { state: 'done' })
  }
}
