import { createStore } from 'zustand/vanilla'
import {
  MAX_SHORTCUTS,
  readRemoteDesktopShortcuts,
  shortcutsFor,
  type RemoteDesktopShortcut,
  type RemoteDesktopShortcuts,
  type ShortcutOS,
} from '@shared/remote-desktop-shortcuts'

type List = RemoteDesktopShortcut[]
type Edit = { item: RemoteDesktopShortcut } & (
  { kind: 'add' | 'remove' } | { kind: 'move'; target: string; after: boolean }
)
export type ShortcutListState = {
  items?: List
  local?: boolean
  scope?: string
  error?: 'read' | 'save'
}

export type ShortcutSource = {
  get: () => Promise<RemoteDesktopShortcuts | undefined>
  set: (items: List) => Promise<unknown>
  subscribe?: (receive: (value: RemoteDesktopShortcuts | undefined) => void) => () => void
}

// Use the row the user dropped onto. Another device may have changed indices or removed a row.
function apply(base: List, edits: Edit[]): List {
  const items = base.slice()
  for (const edit of edits) {
    const index = items.findIndex((item) => item.id === edit.item.id)
    if (edit.kind === 'add') {
      if (index < 0) items.push(edit.item)
    } else if (index >= 0 && edit.kind === 'remove') items.splice(index, 1)
    else if (index >= 0 && edit.kind === 'move') {
      const target = items.findIndex((item) => item.id === edit.target)
      if (target < 0 || target === index) continue
      const [item] = items.splice(index, 1)
      items.splice(target - Number(index < target) + Number(edit.after), 0, item)
    }
  }
  return items
}

/** Reads end with the menu. A writer can finish after the viewer has been put away. */
export function createShortcutList(
  os: ShortcutOS,
  source: ShortcutSource,
  scope: string | (() => Promise<string | undefined>),
  current: () => boolean,
) {
  const store = createStore<ShortcutListState>(() => ({}))
  const pending: Edit[] = []
  let base: List = []
  let revision = 0
  let writing: Promise<void> | undefined

  function read(value: RemoteDesktopShortcuts | undefined, key: string) {
    const raw = value ?? JSON.parse(localStorage.getItem(key) ?? '{}')
    return shortcutsFor(readRemoteDesktopShortcuts(raw), os)
  }

  function receive(value: RemoteDesktopShortcuts | undefined, key: string, error?: 'save') {
    base = read(value, key)
    const items = apply(base, pending)
    store.setState({ items, scope: key, local: value === undefined, error })
  }

  async function reload(error?: 'save') {
    const request = ++revision
    const previous = store.getState()
    store.setState({ error }, true)
    const key = typeof scope === 'string' ? scope : await scope()
    try {
      if (!key) throw new Error('Unknown shortcut owner')
      if (writing) await writing
      if (request !== revision) return
      const value = await source.get()
      if (request === revision && current()) receive(value, key, error)
    } catch {
      if (request !== revision) return
      if (error && current() && key && key === previous.scope)
        store.setState({ ...previous, items: base, error })
      else store.setState({ error: 'read' })
    }
  }

  const refresh = () => reload()
  function watch(open: boolean) {
    if (open) {
      void reload()
      if (typeof scope !== 'string') window.addEventListener('focus', refresh)
    }
    const unsubscribe =
      open &&
      source.subscribe?.((value) => {
        if (typeof scope !== 'string' || !current()) return
        revision++
        receive(value, scope)
      })
    return () => {
      revision++
      // Drop the queue on a switch, even if the user returns before the write completes.
      if (!current()) pending.length = 0
      window.removeEventListener('focus', refresh)
      if (unsubscribe) unsubscribe()
      store.setState({}, true)
    }
  }

  async function flush(key: string, local: boolean) {
    while (pending.length && current()) {
      const batch = pending.splice(0)
      const before = base
      try {
        const standalone = typeof scope !== 'string'
        const value = standalone ? await source.get() : undefined
        if (standalone && (await scope()) !== key) {
          if (store.getState().scope === key) store.setState({ error: 'read' }, true)
          break
        }
        if (!current()) break
        if (standalone) local = value === undefined
        const next = apply(standalone || local ? read(value, key) : base, batch)
        if (next.length > MAX_SHORTCUTS) throw new Error('Shortcut list is full')
        if (local) {
          localStorage.setItem(key, JSON.stringify({ [os]: next }))
          await Promise.resolve()
        } else await source.set(next)
        if (base === before) base = next
      } catch {
        // A newer edit already includes this one unless a host update superseded it.
        if (pending.length && before === base) pending.unshift(...batch)
        if (!pending.length && current()) {
          if (store.getState().scope === key) void reload('save')
          else store.setState({ error: 'save' })
          return
        }
      }
      if (store.getState().scope === key) store.setState({ items: apply(base, pending), local })
    }
    pending.length = 0
  }

  function update(edit: Edit) {
    const { items, scope: key, local } = store.getState()
    if (!items || !key || !current()) return
    pending.push(edit)
    store.setState({ items: apply(items, [edit]), error: undefined })
    if (!writing)
      writing = flush(key, !!local).finally(() => {
        writing = undefined
      })
  }

  return { store, watch, reload: refresh, update }
}
