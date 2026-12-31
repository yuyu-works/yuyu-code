import { createStore } from 'zustand/vanilla'
import {
  MAX_SHORTCUTS,
  newShortcutId,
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
type Draft = { id: string; edits: Edit[] }
export type ShortcutListState = {
  items?: List
  local?: boolean
  error?: boolean
  failed?: RemoteDesktopShortcut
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

function readDraft(key: string, os: ShortcutOS): Draft | undefined {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as Draft | null
    if (!raw || typeof raw.id !== 'string' || !Array.isArray(raw.edits) || !raw.edits.length) return
    const edits: Edit[] = []
    for (const edit of raw.edits) {
      const item = readRemoteDesktopShortcuts({ [os]: [edit.item] })[os]?.[0]
      if (!item) return
      if (
        edit.kind === 'move' &&
        typeof edit.target === 'string' &&
        typeof edit.after === 'boolean'
      )
        edits.push({ kind: 'move', item, target: edit.target, after: edit.after })
      else if (edit.kind === 'add' || edit.kind === 'remove') edits.push({ kind: edit.kind, item })
      else return
    }
    return { id: raw.id, edits }
  } catch {
    return
  }
}

/** Reads belong to an open menu. A write has a separate lifetime, including after hand-back. */
export function createShortcutList(scope: string, os: ShortcutOS, source: ShortcutSource) {
  const key = 'rd.shortcuts.' + scope
  const pendingKey = 'rd.shortcuts.pending.' + scope
  let draft = readDraft(pendingKey, os)
  const store = createStore<ShortcutListState>(() => ({ failed: draft?.edits.at(-1)?.item }))
  let base: List | undefined
  let revision = 0
  let writing: Promise<void> | undefined

  function receive(value: RemoteDesktopShortcuts | undefined) {
    const local = value === undefined
    base = local ? readLocal() : shortcutsFor(readRemoteDesktopShortcuts(value), os)
    store.setState({ items: apply(base, draft?.edits ?? []), local, error: false })
  }
  function readLocal() {
    try {
      return shortcutsFor(
        readRemoteDesktopShortcuts(JSON.parse(localStorage.getItem(key) ?? '{}')),
        os,
      )
    } catch {
      return shortcutsFor(undefined, os)
    }
  }
  async function refresh() {
    const read = ++revision
    await writing
    if (read !== revision) return
    try {
      const value = await source.get()
      if (read === revision) receive(value)
    } catch {
      if (read === revision) store.setState({ error: true })
    }
  }
  function watch() {
    void refresh()
    const unsubscribe = source.subscribe?.((value) => {
      if (writing) return void refresh()
      revision++
      receive(value)
    })
    return () => {
      revision++
      unsubscribe?.()
    }
  }

  // The other window can acknowledge a pending change after the user hands the screen back.
  function watchPending() {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== pendingKey || writing) return
      draft = readDraft(pendingKey, os)
      store.setState({ failed: draft?.edits.at(-1)?.item })
      if (base) void refresh()
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }

  function persist(next: Draft, replace = false) {
    try {
      if (!replace && readDraft(pendingKey, os)?.id !== next.id) return
      if (next.edits.length) localStorage.setItem(pendingKey, JSON.stringify(next))
      else localStorage.removeItem(pendingKey)
    } catch {
      // Storage may be unavailable. Keep the retry in memory.
    }
  }

  function save(edit?: Edit) {
    if (edit && !base) return
    if (!edit && (!draft || writing)) return
    const edits = draft?.edits ?? []
    if (edit) edits.push(edit)
    const last = edits.at(-1)
    if (!last) return
    revision++
    // Keep only unacknowledged operations, never a remote settings snapshot.
    draft = { id: newShortcutId(), edits }
    persist(draft, true)
    store.setState({ items: base && apply(base, edits), failed: undefined })
    const previous = writing
    const write = async () => {
      await previous
      if (!draft) return
      // Each queued write takes just the prefix ending with its own operation. Earlier
      // failures remain in that prefix until a successful write acknowledges them.
      const batch = edits.slice(0, edits.indexOf(last) + 1)
      try {
        if (!source.subscribe || !edit) receive(await source.get())
        if (!base) return
        const local = store.getState().local
        const items = apply(local ? readLocal() : base, batch)
        if (items.length > MAX_SHORTCUTS) throw new Error('Shortcut list is full')
        if (local) localStorage.setItem(key, JSON.stringify({ [os]: items }))
        else await source.set(items)
        base = items
        edits.splice(0, batch.length)
        persist(draft)
        if (!edits.length) draft = undefined
        store.setState({ items: apply(base, edits), failed: undefined })
      } catch {
        if (edits.at(-1) === last) store.setState({ failed: last.item })
      }
    }
    const promise = write().finally(() => {
      if (writing === promise) writing = undefined
    })
    writing = promise
  }
  return {
    store,
    watch,
    watchPending,
    update: save,
    retry: () => (draft ? save() : void refresh()),
  }
}
