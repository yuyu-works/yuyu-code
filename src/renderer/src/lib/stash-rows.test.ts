import { it, expect, vi, afterEach } from 'vitest'
vi.mock('@renderer/stores/account', () => ({
  useAccountStore: { getState: () => ({ status: null }), subscribe: () => {} },
}))
const key = 'kettu.prompt-stash.v1',
  scope = 'kettu-host:fixtureHost:s'
const entry = (id: string, scopeKey: string) => ({
  id,
  text: 'saved-' + id,
  scopeKey,
  createdAt: 1,
})
function setup(items: ReturnType<typeof entry>[]) {
  const map = new Map(
    Object.entries({
      'hosts.sessions.hosts': '["fixtureHost"]',
      'hosts.sessions:fixtureHost': '{"sessions":[{"id":"s"}]}',
      [key]: JSON.stringify({ version: 1, items }),
    }),
  )
  const storage = {
    get length() {
      return map.size
    },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => map.set(k, v),
    removeItem: (k: string) => map.delete(k),
    clear: () => map.clear(),
  }
  vi.stubGlobal('localStorage', storage)
  return () => JSON.parse(map.get(key)!).items.map((x: { text: string }) => x.text)
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})
it('keeps a second bare stash when an earlier scoped stash already exists', async () => {
  const saved = setup([entry('old', 's'), entry('other', scope)])
  const m = await import('@renderer/lib/session-storage-migration')
  m.migrateSessionStorage(localStorage)
  const result = await m.finalizeSessionStorageMigration(localStorage, new Set(), async () => false)
  expect(result.finalized).toBe(true)
  expect(saved().sort()).toEqual(['saved-old', 'saved-other'])
})
it('keeps all 26 stashes across an unrelated removal while local lookup is pending', async () => {
  const originals = Array.from({ length: 26 }, (_, i) => entry(String(i), 's'))
  const saved = setup([entry('remove', 'other'), ...originals])
  const store = await import('@renderer/stores/prompt-stash')
  store.setBotStashSessionLookup(() => false)
  const m = await import('@renderer/lib/session-storage-migration')
  const final = m.finalizeSessionStorageMigration(localStorage, new Set(), async () => false)
  expect(store.removeStashedPrompt('remove').persisted).toBe(true)
  expect((await final).finalized).toBe(true)
  store.reloadPromptStashFromStorage()
  expect(saved().sort()).toEqual(originals.map((x) => x.text).sort())
})
it('keeps an unconfirmed original pending until its own copy can be written', async () => {
  const saved = setup([entry('old', 's'), entry('other', scope)])
  const m = await import('@renderer/lib/session-storage-migration')
  const put = localStorage.setItem.bind(localStorage)
  const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
    if (k === key) throw new Error('quota')
    put(k, v)
  })
  m.migrateSessionStorage(localStorage)
  const finish = () => m.finalizeSessionStorageMigration(localStorage, new Set(), async () => false)
  expect((await finish()).finalized).toBe(false)
  expect(saved().sort()).toEqual(['saved-old', 'saved-other'])
  blocked.mockRestore()
  expect((await finish()).finalized).toBe(true)
  expect(saved().sort()).toEqual(['saved-old', 'saved-other'])
  expect(JSON.parse(localStorage.getItem(key)!).items).toContainEqual(entryAtDestination('old'))
})
function entryAtDestination(id: string) {
  return { ...entry(id, scope), id: 'mig_fixtureH_' + id }
}
