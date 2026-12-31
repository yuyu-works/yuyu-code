import { limiter } from '../map-limit'
import type { Thread, ThreadItemsListResponse } from './protocol'

const READ_AHEAD = 4

type Entries = ThreadItemsListResponse['data']

interface ReplayHost {
  check(): void
  visible(id: string): boolean
  history(id: string): Promise<{ entries: Entries; thread: Thread | null }>
  metadata(id: string): Promise<Thread>
  apply(
    id: string,
    parent: string,
    entries: Entries,
  ): Promise<{ children: string[]; firstUserText: string | null }>
  title(id: string, parent: string, thread: Thread | null, text: string | null): void
  failed(id: string, error: unknown): void
}

/** Read without touching the mappers or targets. A failed history still gets a title. */
async function read(host: ReplayHost, id: string) {
  const history = host.visible(id)
    ? await host.history(id).catch((error: unknown) => ({ error }))
    : null
  host.check()
  const thread = history && 'thread' in history ? history.thread : null
  return { history, thread: thread ?? (await host.metadata(id).catch(() => null)) }
}

/** Apply each level in discovery order, including titles for children without a target. */
export async function replaySubagents(
  root: string,
  children: string[],
  host: ReplayHost,
): Promise<void> {
  const run = limiter(READ_AHEAD)
  const seen = new Set([root])
  let queue: { id: string; parent: string }[] = []
  const enqueue = (parent: string, ids: string[]): void => {
    for (const id of ids) {
      if (seen.has(id)) continue
      seen.add(id)
      queue.push({ id, parent })
    }
  }
  const replay = async (id: string, parent: string, turn: Promise<void>): Promise<void> => {
    host.check()
    const [result] = await Promise.all([read(host, id), turn])
    host.check()
    let { thread } = result
    let text: string | null = null
    if (host.visible(id)) {
      try {
        // An earlier sibling may have registered this target during a title-only read.
        const history = result.history ?? (await host.history(id))
        host.check()
        if ('error' in history) throw history.error
        thread = history.thread ?? thread
        const applied = await host.apply(id, parent, history.entries)
        host.check()
        text = applied.firstUserText
        enqueue(id, applied.children)
      } catch (error) {
        host.check()
        host.failed(id, error)
      }
    }
    host.title(id, parent, thread, text)
  }

  enqueue(root, children)
  while (queue.length) {
    const level = queue
    queue = []
    let previous = Promise.resolve()
    await Promise.all(
      level.map(({ id, parent }) => {
        const turn = previous
        // Hold the slot until delivery. Even a slow first child can only buffer three siblings.
        previous = run(() => replay(id, parent, turn))
        return previous
      }),
    )
  }
}
