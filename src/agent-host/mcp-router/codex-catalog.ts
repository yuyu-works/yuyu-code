import { Answers, MAX_ANSWER_BYTES } from './answers'
import type { Instance } from './engine'
import type { ListMethod } from './jsonrpc'
import { MAX_MCP_LIST_PAGES } from './pagination'

type Page = Record<string, unknown>

// A cursor can belong to one process. Replay only a complete sequence, without its cursors.
export class CodexCatalog extends Answers {
  private readonly checked = new WeakMap<Page, number>()

  constructor(private readonly clock: () => number) {
    super(null, clock)
  }

  age(page: Page): number {
    return this.clock() - (this.checked.get(page) ?? 0)
  }

  /** Discovery belongs to one connection, even if another one has the same catalog key. */
  discovery(key: string, cached: boolean) {
    let used = false
    // A forwarded request owns its collector. Only successful non-final pages wait here.
    // Cursors can repeat across independent enumerations, including on the same method.
    const pending: {
      method: ListMethod
      cursor: string
      collect?: ReturnType<CodexCatalog['collector']>
    }[] = []
    return {
      cached: () => cached,
      canStop: () =>
        !used && cached && !pending.length && !!this.get(key, key)?.lists['tools/list'],
      reset: () => {
        pending.length = 0
      },
      markUsed: () => {
        used = true
      },
      list: (method: ListMethod, cursor?: unknown) => {
        const index = pending.findIndex((page) => page.method === method && page.cursor === cursor)
        const previous = index < 0 ? undefined : pending.splice(index, 1)[0]
        const collect =
          method === 'tools/list' && cursor === undefined
            ? this.collector(key, () => {
                cached = true
              })
            : previous?.collect
        return (page: Page) => {
          collect?.(cursor, page)
          if (typeof page.nextCursor === 'string' && page.nextCursor) {
            pending.push({ method, cursor: page.nextCursor, collect })
          }
        }
      },
    }
  }

  collector(key: string, complete?: () => void) {
    let first: Page | undefined
    let tools: unknown[] = []
    let bytes = 0
    const seen = new Set<string>()
    let next: string | undefined
    return (cursor: unknown, page: Page): string | undefined => {
      if (cursor === undefined) {
        first = page
        tools = []
        bytes = 0
        seen.clear()
        next = undefined
      }
      if (!first || cursor !== next || !Array.isArray(page.tools)) return
      bytes += Buffer.byteLength(JSON.stringify(page))
      if (bytes > MAX_ANSWER_BYTES || seen.size >= MAX_MCP_LIST_PAGES) {
        first = undefined
        return
      }
      for (const tool of page.tools) tools.push(tool)
      if (typeof page.nextCursor === 'string' && page.nextCursor) {
        if (seen.has(page.nextCursor)) {
          first = undefined
          return
        }
        seen.add(page.nextCursor)
        next = page.nextCursor
        return next
      }
      const result: Page = { ...first, tools }
      delete result.nextCursor
      this.listed(key, key, 'tools/list', result)
      this.checked.set(result, this.clock())
      if (this.get(key, key)?.lists['tools/list'] === result) complete?.()
      first = undefined
      tools = []
    }
  }

  async refresh(instance: Instance): Promise<boolean> {
    const key = instance.options.spec
    const held = this.get(key, key)?.lists['tools/list']
    const collect = this.collector(key)
    const until = Date.now() + instance.options.startMs
    let cursor: string | undefined
    do {
      const page = await instance.toolPage(cursor, until - Date.now())
      if (!page || this.get(key, key)?.lists['tools/list'] !== held) return false
      cursor = collect(cursor, page)
    } while (cursor)
    const updated = this.get(key, key)?.lists['tools/list']
    return !!updated && JSON.stringify(held?.tools) !== JSON.stringify(updated.tools)
  }
}
