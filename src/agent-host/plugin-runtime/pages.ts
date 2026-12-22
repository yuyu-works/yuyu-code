// The pages a plugin declares, opened by the windows of this host. Each open page is an instance
// bound to the window's port that opened it: only that port may read it again, run its actions or
// close it, and only with the revision it last drew. A paired device or a port that takes part of
// the events opens none. The host asks the plugin's script for the page, checks the answer and
// keeps what that revision may send back; an answer a newer read overtook is dropped.

import { randomBytes } from 'node:crypto'
import type { PluginInvocationContext } from './call'
import {
  PLUGIN_PAGE_COMPONENTS,
  PLUGIN_PAGE_LIMITS,
  pageTrigger,
  type PageParams,
  type PageWidthClass,
  type PluginPageActionReply,
  type PluginPageActionRequest,
  type PluginPageDataRequest,
  type PluginPageError,
  type PluginPageReply,
} from '@shared/plugin-pages'
import { PluginCallError, PluginRequestError, type PluginHookReply } from '@shared/plugin-host'
import { PLUGIN_VIEW_ID, type PluginViewError } from '@shared/plugin-views'
import {
  PageDataError,
  parsePageActionResult,
  parsePageData,
  parsePageValues,
  type PageSchema,
} from './page-data'
import { cut, failure, silence, type ViewClient } from './views'

/** What a page instance is bound to; the media of a page are owned by the same three. */
export interface PageOrigin {
  pluginId: string
  portId: string
  instance: string
}

export interface PluginPagesDeps {
  client: ViewClient & {
    runWithInvocation?<T>(
      spec: Omit<PluginInvocationContext, 'id' | 'generation'>,
      fn: (invocationId: string) => Promise<T>,
    ): Promise<T>
  }
  /** The pages of a plugin that is on, has a script and holds `yuyu.pages`; null otherwise. */
  pages(pluginId: string): { generation: string; pages: { id: string }[] } | null
  locale(): string
  /** Whether a port is a window of this host's own app, which pages open in. */
  window(portId: string): boolean
  /** Tells the windows showing a page to read it again. */
  send(portIds: Iterable<string>, event: { pluginId: string; page: string }): void
  /** A page closed: what it held goes with it. */
  closed(origin: PageOrigin): void
  log(level: 'info' | 'warn', message: string): void
  now?(): number
  schedule?(run: () => void, ms: number): void
}

interface Instance extends PageOrigin {
  page: string
  params: PageParams
  generation: string
  /** The revision of the last read started; an answer of an older one is dropped. */
  revision: number
  /** What the last drawn revision may send back. */
  drawn: { revision: number; schema: PageSchema } | null
}

const NO_PAGE = 'No listener of yuyu.page.data gave a page'
const NO_ACTION = 'No listener of yuyu.page.action answered'
/** Instances one window may hold at once, the shown page and those behind it for Back. */
const PER_PORT = PLUGIN_PAGE_LIMITS.history + 4

type Asked = { ok: true; reply: PluginHookReply } | { ok: false; error: PluginPageError }

function gone(): { ok: false; error: PluginPageError } {
  return { ok: false, error: { code: 'gone' } }
}

function pageError(error: PluginViewError): PluginPageError {
  return {
    code: error.code === 'request_failed' ? 'failed' : error.code,
    ...(error.detail === undefined ? {} : { detail: error.detail }),
  }
}

export class PluginPages {
  private readonly instances = new Map<string, Instance>()
  private readonly sends = new Map<string, number[]>()
  private readonly trailing = new Set<string>()
  private readonly now: () => number
  private readonly schedule: (run: () => void, ms: number) => void

  constructor(private readonly deps: PluginPagesDeps) {
    this.now = deps.now ?? Date.now
    this.schedule =
      deps.schedule ??
      ((run, ms) => {
        setTimeout(run, ms).unref?.()
      })
  }

  /** The instance of a port, while the plugin is still the version that opened it. */
  private own(portId: string, pluginId: string, instance: string): Instance | null {
    const found = this.instances.get(instance)
    if (!found || found.portId !== portId || found.pluginId !== pluginId) return null
    if (this.deps.pages(pluginId)?.generation !== found.generation) {
      this.drop(found)
      return null
    }
    return found
  }

  /** The origin a trusted host adapter, such as an image preview, may act for. */
  origin(portId: string, pluginId: string, instance: string): PageOrigin | null {
    const found = this.own(portId, pluginId, instance)
    return found && { pluginId, portId, instance }
  }

  /** Opens a page for a window, or reads one it holds again. */
  async data(
    ctx: { portId: string },
    input: {
      pluginId: string
      pageId: string
      instance?: string
      params?: PageParams
      widthClass: PageWidthClass
      cursor?: string
    },
  ): Promise<PluginPageReply> {
    const { pluginId } = input
    const none = { instance: input.instance ?? '', revision: 0 }
    if (!this.deps.window(ctx.portId))
      return { ...none, result: { ok: false, error: { code: 'unavailable' } } }
    const declared = this.deps.pages(pluginId)
    if (!declared || !declared.pages.some((page) => page.id === input.pageId))
      return { ...none, result: { ok: false, error: { code: 'not_found' } } }
    let entry: Instance
    if (input.instance !== undefined) {
      const found = this.own(ctx.portId, pluginId, input.instance)
      if (!found || found.page !== input.pageId) return { ...none, result: gone() }
      entry = found
    } else {
      this.trim(ctx.portId)
      entry = {
        pluginId,
        portId: ctx.portId,
        instance: 'pg_' + randomBytes(18).toString('base64url'),
        page: input.pageId,
        params: input.params ?? {},
        generation: declared.generation,
        revision: 0,
        drawn: null,
      }
      this.instances.set(entry.instance, entry)
    }
    const revision = ++entry.revision
    const request: PluginPageDataRequest = {
      page: entry.page,
      instance: entry.instance,
      revision,
      locale: this.deps.locale(),
      widthClass: input.widthClass,
      features: [...PLUGIN_PAGE_COMPONENTS],
      params: entry.params,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    }
    const reply = { instance: entry.instance, revision }
    const asked = await this.ask(pluginId, entry.page, 'yuyu.page.data', request)
    if (this.instances.get(entry.instance) !== entry) return { ...reply, result: gone() }
    if (entry.revision !== revision)
      return { ...reply, result: { ok: false, error: { code: 'stale' } } }
    if (!asked.ok) return { ...reply, result: asked }
    const answer = asked.reply.answers.find((item) => item !== null && item !== undefined)
    if (answer === undefined)
      return { ...reply, result: { ok: false, error: pageError(silence(asked.reply, NO_PAGE)) } }
    try {
      const { data, schema } = parsePageData(answer)
      entry.drawn = { revision, schema }
      return { ...reply, result: { ok: true, data } }
    } catch (error) {
      if (!(error instanceof PageDataError)) throw error
      // The last page drawn stays on screen, its actions off until a page that fits comes.
      entry.drawn = null
      this.deps.log(
        'warn',
        `${pluginId} gave a page ${entry.page} that does not fit: ${error.message}`,
      )
      return {
        ...reply,
        result: { ok: false, error: { code: 'invalid', detail: cut(error.message) } },
      }
    }
  }

  /** Runs an action the window's page drew, with the fields it drew. */
  async action(
    ctx: { portId: string },
    input: {
      pluginId: string
      instance: string
      revision: number
      action: string
      actionId?: string
      values?: unknown
      item?: string
    },
  ): Promise<PluginPageActionReply> {
    const entry = this.own(ctx.portId, input.pluginId, input.instance)
    if (!entry || !this.deps.window(ctx.portId)) return { result: gone() }
    const drawn = entry.drawn
    if (!drawn || drawn.revision !== input.revision || entry.revision !== input.revision)
      return { result: { ok: false, error: { code: 'stale' } } }
    const refuse = (detail: string) => ({
      result: { ok: false as const, error: { code: 'invalid' as const, detail } },
    })
    if (!drawn.schema.actions.has(input.action)) return refuse('The page has no such action')
    if (input.item !== undefined && !drawn.schema.items.has(input.item))
      return refuse('The page has no such item')
    let values
    try {
      values = parsePageValues(input.values, drawn.schema, input.action)
    } catch (error) {
      if (!(error instanceof PageDataError)) throw error
      return refuse(cut(error.message))
    }
    const request: PluginPageActionRequest = {
      page: entry.page,
      instance: entry.instance,
      revision: input.revision,
      action: input.action,
      values,
      ...(input.item === undefined ? {} : { item: input.item }),
      locale: this.deps.locale(),
    }
    const submissionKey = input.actionId
      ? `page:${entry.instance}:${input.revision}:${input.action}:${input.actionId}`
      : `page:${entry.instance}:${input.revision}:${input.action}:${randomBytes(12).toString('base64url')}`
    const runAsk = (invocation?: string) =>
      this.ask(entry.pluginId, entry.page, 'yuyu.page.action', request, 'action', invocation)
    const asked = this.deps.client.runWithInvocation
      ? await this.deps.client.runWithInvocation(
          {
            kind: 'pageAction',
            pluginId: entry.pluginId,
            submissionKey,
            portId: ctx.portId,
            deviceId: null,
            pageInstance: entry.instance,
            pageId: entry.page,
            action: input.action,
          },
          (invocationId) => runAsk(invocationId),
        )
      : await runAsk()
    if (this.instances.get(entry.instance) !== entry) return { result: gone() }
    if (entry.revision !== input.revision)
      return { result: { ok: false, error: { code: 'stale' } } }
    if (!asked.ok) return { result: asked }
    if (asked.reply.answers.length === 0 && asked.reply.errors.length > 0)
      return { result: { ok: false, error: pageError(silence(asked.reply, NO_ACTION)) } }
    try {
      const pages = new Set(this.deps.pages(entry.pluginId)?.pages.map((page) => page.id) ?? [])
      const answer = asked.reply.answers.find((item) => item !== null && item !== undefined)
      return { result: { ok: true, value: parsePageActionResult(answer, pages) } }
    } catch (error) {
      if (!(error instanceof PageDataError)) throw error
      this.deps.log(
        'warn',
        `${entry.pluginId} answered an action of ${entry.page} badly: ${error.message}`,
      )
      return refuse(cut(error.message))
    }
  }

  /** A window left a page. Another window's instance is not its to close. */
  close(ctx: { portId: string }, input: { pluginId: string; instance: string }): void {
    const found = this.instances.get(input.instance)
    if (found && found.portId === ctx.portId && found.pluginId === input.pluginId) this.drop(found)
  }

  portClosed(portId: string): void {
    for (const entry of [...this.instances.values()]) {
      if (entry.portId === portId) this.drop(entry)
    }
  }

  /** A plugin stopped or changed: its pages close. */
  pluginStopped(pluginId: string): void {
    for (const entry of [...this.instances.values()]) {
      if (entry.pluginId === pluginId) this.drop(entry)
    }
  }

  /**
   * `yuyu.pages.invalidate`: the windows showing one of the plugin's pages read it again, at most
   * twice a second for each page; more in that second come as one at its end.
   */
  invalidate(pluginId: string, input: unknown): { queued: boolean } {
    const page =
      typeof input === 'object' && input !== null && 'page' in input ? input.page : undefined
    if (
      typeof page !== 'string' ||
      !PLUGIN_VIEW_ID.test(page) ||
      !this.deps.pages(pluginId)?.pages.some((item) => item.id === page)
    )
      throw new PluginCallError('invalid_params', 'page is not a page of the plugin')
    const key = `${pluginId}\n${page}`
    this.requestRefresh(pluginId, page, key)
    return { queued: true }
  }

  private requestRefresh(pluginId: string, page: string, key: string): void {
    if (this.trailing.has(key)) return
    const now = this.now()
    const recent = (this.sends.get(key) ?? []).filter((at) => now - at < 1_000)
    if (recent.length < PLUGIN_PAGE_LIMITS.invalidatesPerSecond) {
      recent.push(now)
      this.sends.set(key, recent)
      this.notify(pluginId, page)
    } else {
      this.trailing.add(key)
      this.schedule(
        () => {
          this.trailing.delete(key)
          this.requestRefresh(pluginId, page, key)
        },
        1_000 - (now - recent[0]!),
      )
    }
  }

  private notify(pluginId: string, page: string): void {
    const ports = new Set<string>()
    for (const entry of this.instances.values()) {
      if (entry.pluginId === pluginId && entry.page === page) ports.add(entry.portId)
    }
    if (ports.size) this.deps.send(ports, { pluginId, page })
  }

  /** A window holds a few pages for Back; past that its oldest closes. */
  private trim(portId: string): void {
    const held = [...this.instances.values()].filter((entry) => entry.portId === portId)
    for (const entry of held.slice(0, Math.max(0, held.length - PER_PORT + 1))) this.drop(entry)
  }

  private drop(entry: Instance): void {
    if (this.instances.get(entry.instance) !== entry) return
    this.instances.delete(entry.instance)
    const origin = { pluginId: entry.pluginId, portId: entry.portId, instance: entry.instance }
    this.deps.closed(origin)
    // The script may forget the instance; a script that is not running has nothing to forget.
    void this.deps.client
      .hookReply(entry.pluginId, 'yuyu.page.closed', { instance: entry.instance })
      .catch(() => undefined)
  }

  private async ask(
    pluginId: string,
    page: string,
    event: 'yuyu.page.data' | 'yuyu.page.action',
    payload: unknown,
    deadline: 'call' | 'action' = 'call',
    invocation?: string,
  ): Promise<Asked> {
    const { client } = this.deps
    const trigger = pageTrigger(page)
    try {
      await client.activate(pluginId, trigger)
      try {
        return {
          ok: true,
          reply: await client.hookReply(pluginId, event, payload, deadline, invocation),
        }
      } catch (error) {
        // A request that ran first stopped the script before this one reached it: start it again.
        if (!(error instanceof PluginRequestError && error.code === 'not_active')) throw error
        await client.activate(pluginId, trigger)
        return {
          ok: true,
          reply: await client.hookReply(pluginId, event, payload, deadline, invocation),
        }
      }
    } catch (error) {
      const out = pageError(failure(error))
      this.deps.log('warn', `${pluginId} did not answer ${event} for ${trigger}: ${out.code}`)
      return { ok: false, error: out }
    }
  }
}
