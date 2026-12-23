import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SectionDef } from './model'

// The pages pick many rows out of the parts by name, so a row nobody picks is lost without a word.
// This reads the real parts and the real pages, and finds each row of a part by its setting, which a
// page keeps when it renames or regroups the row.

// The server's renderer asks every store for a snapshot of its own, which some here do without.
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}))
vi.mock('@renderer/stores/web-lock', () => {
  const state = { available: true, loaded: true, enabled: true, autoLockMinutes: 15 }
  return {
    useWebLockStore: (select: (s: typeof state) => unknown) => select(state),
    triggerWebLock: () => {},
  }
})

/** A bridge whose every method can be called and never answers. */
function silentBridge(own: Record<string, unknown>): unknown {
  return new Proxy(() => new Promise(() => {}), {
    get: (_target, key) =>
      typeof key !== 'string' || key === 'then'
        ? undefined
        : key in own
          ? own[key]
          : silentBridge({}),
  })
}

async function readSettings(client: { platform: string; client?: 'web' }) {
  const kettu = silentBridge({
    client: 'desktop',
    systemLocale: 'en',
    hostPlatform: () => client.platform,
    ...client,
  })
  vi.stubGlobal('document', { addEventListener() {}, documentElement: { dataset: {} } })
  vi.stubGlobal('window', {
    kettu,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  const { useClientParts, useSettingsSections } = await import('./pages')
  const modules: Record<string, unknown>[] = await Promise.all([
    import('./section-defs'),
    import('./advanced-section'),
    import('./computer-section'),
    import('./devices-section'),
    import('./memory-section'),
    import('./project-config-section'),
    import('./providers/providers-section'),
    import('./roles/roles-section'),
    import('./shortcuts-section'),
    import('./ssh-servers/ssh-servers-section'),
    import('./sync-section-def'),
    import('./system-permissions-section'),
  ])
  const hooks = modules.flatMap((module) =>
    Object.entries(module)
      .filter(([name]) => /^use\w+Section$/.test(name))
      .map(([, hook]) => hook as (shown?: boolean) => SectionDef | null),
  )
  let pages: SectionDef[] = []
  let parts: SectionDef[] = []
  function Probe() {
    pages = useSettingsSections(useClientParts()).flat()
    parts = []
    for (const useSection of hooks) {
      // The list never changes, and this renders once.
      // eslint-disable-next-line react-hooks/rules-of-hooks
      const part = useSection(true)
      if (part) parts.push(part)
    }
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  return { pages, parts }
}

const page = (pages: SectionDef[], id: string) => pages.find((p) => p.id === id)!
const ids = (section: SectionDef) => section.rows.map((row) => row.id)

// Settings reaches most of the renderer, which takes a while to load the first time.
beforeAll(async () => {
  await readSettings({ platform: 'darwin' })
}, 60_000)

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
})

describe.each([
  ['the web client', { platform: 'linux', client: 'web' as const }],
  ['the app on macOS', { platform: 'darwin' }],
])('Settings in %s', (_name, client) => {
  it('has every row of every part on some page', { timeout: 20_000 }, async () => {
    const { pages, parts } = await readSettings(client)
    const shown = new Set(pages.flatMap((p) => p.rows.map((row) => row.setting)))
    const lost = parts.flatMap((part) =>
      part.rows.filter((row) => !shown.has(row.setting)).map((row) => `${part.id}/${row.id}`),
    )
    expect(parts.length).toBeGreaterThan(20)
    expect(lost).toEqual([])
  })
})

it('sets the lock screen on General, in the browser only', { timeout: 20_000 }, async () => {
  const { pages } = await readSettings({ platform: 'linux', client: 'web' })
  const web = page(pages, 'general')
  expect(ids(web).slice(-2)).toEqual(['web-lock', 'web-lock-timeout'])
  expect(web.rows.at(-1)!.group).toMatchObject({ id: 'security' })

  vi.resetModules()
  const app = page((await readSettings({ platform: 'darwin' })).pages, 'general')
  expect(ids(app)).not.toContain('web-lock')
  expect(ids(app)).not.toContain('web-lock-timeout')
})
