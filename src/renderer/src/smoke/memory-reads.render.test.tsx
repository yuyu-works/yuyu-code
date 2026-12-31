import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { createElement, type PropsWithChildren } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { memorySyncFingerprint } from '@shared/config-sync-bridge'
import type { MemoryEntry, MemoryScope } from '@shared/memory'
import { useAllProjectMemories, useMemoryQuery } from '@renderer/features/settings/memory-data'
import { MemoryEntryPage } from '@renderer/features/settings/memory-page'
import { useMemorySection } from '@renderer/features/settings/memory-section'
import type { HostRequest } from '@renderer/lib/host'
import { HostScopeContext, useHostScope } from '@renderer/stores/host-scope'
import { memoryChanged } from '@renderer/stores/memory'
import { useViewStore } from '@renderer/stores/view'
import { settle } from './fixtures'

const GLOBAL: MemoryScope = { layer: 'global' }
const SHOP = { path: '/work/shop', name: 'Shop', count: 1 }
const SITE = { path: '/work/site', name: 'Site', count: 1 }

const entry = (id: string, updatedAt = 1): MemoryEntry => ({
  id,
  title: id,
  description: '',
  body: '',
  createdAt: 1,
  updatedAt,
  source: { agentId: null, sessionId: null },
})

/** Mounts a memory hook over a host that answers with `answer`. */
function mount<T>(answer: (method: string, params: never) => unknown, hook: () => T) {
  const request = (async (method: string, params: never) => answer(method, params)) as HostRequest
  function Host({ children }: PropsWithChildren) {
    return createElement(HostScopeContext, { value: { ...useHostScope(), request } }, children)
  }
  return renderHook(hook, { wrapper: Host }).result
}

afterEach(() => {
  cleanup()
})

async function openEditor(request: HostRequest) {
  function Editor() {
    return (
      <HostScopeContext value={{ ...useHostScope(), request }}>
        <MemoryEntryPage item="g/note" />
      </HostScopeContext>
    )
  }
  const { container } = render(<Editor />)
  await settle()
  const edit = [...container.querySelectorAll('button')].find((button) =>
    /edit|编辑/i.test(button.textContent ?? ''),
  )
  fireEvent.click(edit!)
  return () => container.querySelector<HTMLTextAreaElement>('textarea.k-mem__source')
}

it('bases a second save on the first host reply while typing through that save', async () => {
  const first = { ...entry('note'), body: 'Before' }
  let finish!: (value: MemoryEntry) => void
  const pending = new Promise<MemoryEntry>((resolve) => {
    finish = resolve
  })
  const writes: unknown[] = []
  const request = (async (method: string, params: unknown) => {
    if (method === 'memory.get') return first
    if (method === 'memory.save') {
      writes.push(params)
      if (writes.length === 1) return pending
      throw new Error('offline')
    }
    return { enabled: true, global: [first], projects: [], importable: 0 }
  }) as HostRequest
  const body = await openEditor(request)
  fireEvent.change(body()!, { target: { value: 'First  ' } })
  fireEvent.keyDown(body()!, { key: 's', ctrlKey: true })
  fireEvent.keyDown(body()!, { key: 's', ctrlKey: true })
  fireEvent.change(body()!, { target: { value: 'Second' } })
  expect(writes).toHaveLength(1)
  const saved = { ...first, body: 'First' }
  await act(async () => finish(saved))
  expect(body()?.value).toBe('Second')
  fireEvent.keyDown(body()!, { key: 's', ctrlKey: true })
  await settle()
  expect(writes).toHaveLength(2)
  expect(writes[1]).toMatchObject({
    expectedFingerprint: memorySyncFingerprint(saved),
    draft: { body: 'Second' },
  })
})

it('keeps the settings editor and its original baseline across a refresh and a deletion', async () => {
  const first = { ...entry('note'), body: 'Before' }
  let remote: MemoryEntry | null = first
  const writes: unknown[] = []
  const request = (async (method: string, params: unknown) => {
    if (method === 'memory.get') return remote
    if (method === 'memory.save') {
      writes.push(params)
      throw new Error('offline')
    }
    return { enabled: true, global: remote ? [remote] : [], projects: [], importable: 0 }
  }) as HostRequest
  const body = await openEditor(request)
  fireEvent.change(body()!, { target: { value: 'Local' } })
  fireEvent.keyDown(body()!, { key: 's', ctrlKey: true })
  await settle()
  expect(writes[0]).toMatchObject({
    id: first.id,
    expectedFingerprint: memorySyncFingerprint(first),
    draft: { body: 'Local' },
  })
  for (const update of [{ ...first, description: 'Remote' }, null]) {
    remote = update
    act(() => memoryChanged(null))
    await settle()
    expect(body()?.value).toBe('Local')
    fireEvent.keyDown(body()!, { key: 's', ctrlKey: true })
    await settle()
    expect(writes).toHaveLength(1)
  }
})

describe('failed memory reads', () => {
  it('lists the projects that failed beside the entries that were read (#9496)', async () => {
    const down = new Set([SITE.path])
    const projects = [SHOP, SITE]
    const read = mount(
      (_method, { scope }: { scope: { project: string } }) => {
        if (down.has(scope.project)) throw new Error('unreadable')
        return [entry(scope.project)]
      },
      () => useAllProjectMemories(projects),
    )
    await settle()
    expect(read.current.value?.items.map((item) => item.entry.id)).toEqual([SHOP.path])
    expect(read.current.value?.failed).toEqual([{ project: SITE, error: 'unreadable' }])

    down.clear()
    act(() => read.current.retry())
    await settle()
    expect(read.current.value?.items).toHaveLength(2)
    expect(read.current.value?.failed).toEqual([])

    // One that fails later keeps what was read of it before.
    down.add(SHOP.path)
    act(() => memoryChanged(null))
    await settle()
    expect(read.current.value?.items).toHaveLength(2)
    expect(read.current.value?.failed).toEqual([{ project: SHOP, error: 'unreadable' }])
  })

  it('tries the failed page again and keeps the pages before it (#9497)', async () => {
    const offsets: number[] = []
    let down = false
    const read = mount(
      (_method, { offset }: { offset: number }) => {
        offsets.push(offset)
        if (down) throw new Error('offline')
        return { items: [entry(`e${offset}`), entry(`e${offset + 1}`)], hasMore: offset < 4 }
      },
      () => useMemoryQuery(GLOBAL, '', { limit: 2 }),
    )
    await settle()
    act(() => read.current.loadMore())
    await settle()
    down = true
    act(() => read.current.loadMore())
    await settle()
    expect(read.current).toMatchObject({ error: 'offline', moreFailed: true })
    expect(read.current.items).toHaveLength(4)

    down = false
    act(() => read.current.retry())
    await settle()
    expect(offsets).toEqual([0, 2, 4, 4])
    expect(read.current.items?.map((item) => item.id)).toEqual(['e0', 'e1', 'e2', 'e3', 'e4', 'e5'])
    expect(read.current).toMatchObject({ error: null, moreFailed: false })
  })
  it('tells of a failed refresh above the old lists, until a retry works (#9498)', async () => {
    useViewStore.setState({ settings: { open: true, section: 'memory', item: null } })
    let down = false
    const section = mount(
      (method) => {
        if (down) throw new Error('offline')
        return method === 'memory.overview'
          ? { enabled: true, global: [entry('mine')], projects: [SHOP], importable: 0 }
          : [entry('tests')]
      },
      () => useMemorySection(),
    )
    const ids = () => section.current.rows.map((row) => row.id)
    const failed = () => section.current.rows.filter((row) => row.id.endsWith('-failed'))
    await settle()
    expect(failed()).toEqual([])

    down = true
    act(() => memoryChanged(null))
    await settle()
    const shown = ids()
    expect(shown.indexOf('global-failed')).toBe(shown.indexOf('entry:g/mine') - 1)
    expect(shown.at(-2)).toBe('project-failed')
    expect(shown.at(-1)).toMatch(/^entry:p\/tests\//)

    down = false
    const { container } = render(
      createElement(
        'div',
        null,
        failed().map((row) => createElement('div', { key: row.id }, row.render(null))),
      ),
    )
    for (const button of container.querySelectorAll('button')) fireEvent.click(button)
    await settle()
    expect(failed()).toEqual([])
    expect(ids()).toContain('entry:g/mine')
  })
})
