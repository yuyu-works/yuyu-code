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

async function readSettings(client: { platform: string; client?: 'web'; hosts?: unknown }) {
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
  const { systemHas } = await import('./model')
  const { useClientParts, useSettingsSections } = await import('./pages')
  const modules: Record<string, unknown>[] = await Promise.all([
    import('./account-section-def'),
    import('./advanced-section'),
    import('./agents-section-def'),
    import('./appearance-section-def'),
    import('./archived-section-def'),
    import('./artifacts-section-def'),
    import('./browser-section-def'),
    import('./computer-section'),
    import('./conversation-section-def'),
    import('./devices-section'),
    import('./general-section-def'),
    import('./hosts-section-def'),
    import('./memory-section'),
    import('./migration-section'),
    import('./notifications-section-def'),
    import('./project-config-section'),
    import('./providers/providers-section'),
    import('./remote-section-def'),
    import('./roles/roles-section'),
    import('./sharing-section-def'),
    import('./shortcuts-section'),
    import('./ssh-servers/ssh-servers-section'),
    import('./sync-section-def'),
    import('./system-permissions-section'),
    import('./terminal-section-def'),
    import('./updates-section-def'),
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
  return { pages, parts, systemHas }
}

const page = (pages: SectionDef[], id: string) => pages.find((p) => p.id === id)!
const ids = (section: SectionDef) => section.rows.map((row) => row.id)

// The first import transforms most of the renderer. Give just that cold load extra time.
beforeAll(async () => {
  await readSettings({ platform: 'darwin' })
}, 180_000)

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
})

describe.each([
  ['the web client', { platform: 'linux', client: 'web' as const }],
  ['the app on macOS', { platform: 'darwin' }],
])('Settings in %s', (_name, client) => {
  it('has every row of every part on some page', { timeout: 20_000 }, async () => {
    const { pages, parts, systemHas } = await readSettings(client)
    const shown = new Set(pages.flatMap((p) => p.rows.map((row) => row.setting)))
    const lost = parts.flatMap((part) =>
      part.rows
        .filter((row) => systemHas(row.setting) && !shown.has(row.setting))
        .map((row) => `${part.id}/${row.id}`),
    )
    expect(parts.length).toBeGreaterThan(20)
    expect(lost).toEqual([])
  })
})

it('sets the lock screen on General, in the browser only', { timeout: 20_000 }, async () => {
  const { pages } = await readSettings({ platform: 'linux', client: 'web' })
  const web = page(pages, 'general')
  expect(ids(web).slice(0, 2)).toEqual(['web-lock', 'web-lock-timeout'])
  expect(web.rows[0]!.group).toMatchObject({ id: 'security' })
  expect(web.rows[1]!.group).toMatchObject({ id: 'security' })

  vi.resetModules()
  const app = page((await readSettings({ platform: 'darwin' })).pages, 'general')
  expect(ids(app)).not.toContain('web-lock')
  expect(ids(app)).not.toContain('web-lock-timeout')
})

it('offers and sends only settings the selected host reports', { timeout: 20_000 }, async () => {
  const { create } = await import('zustand')
  const { hostSettingsPart } = await import('@shared/remote/host-admin')
  const { DEFAULT_SETTINGS } = await import('@shared/settings')
  const part = hostSettingsPart(DEFAULT_SETTINGS)
  const writes = vi.fn()
  const request = async (_id: string, method: string, params: unknown) => {
    if (method !== 'settings.update') return new Promise<never>(() => {})
    writes(params)
    return part
  }
  await readSettings({ platform: 'darwin', hosts: silentBridge({ request }) })
  const { hostScope, hostScopeEvent, HostScopeContext } =
    await import('@renderer/stores/host-scope')
  const { useSettingsSections, useClientParts } = await import('./pages')
  const id = 'settings-host'
  const scope = hostScope(id)
  const { update } = scope.useSettingsStore.getState()
  let pages: SectionDef[] = []
  function Probe() {
    pages = useSettingsSections(useClientParts()).flat()
    return null
  }

  delete part.general.toolLoopAbortCap
  delete part.general.replyCards
  for (const version of ['neither', 'reply only', 'both']) {
    if (version === 'reply only') part.general.replyCards = 'off'
    if (version === 'both') part.general.toolLoopAbortCap = null
    hostScopeEvent(id, { type: 'settings.changed', settings: structuredClone(part) })
    const cap = version === 'both'
    const cards = version !== 'neither'
    const snapshot = scope.useSettingsStore.getState()
    expect(snapshot.settings.general.toolLoopAbortCap).toBe(cap ? null : undefined)
    expect(snapshot.settings.general.replyCards).toBe(cards ? 'off' : undefined)
    // Zustand's server renderer reads the initial snapshot instead of the current one.
    const value = { ...scope, useSettingsStore: create(() => snapshot) }
    renderToStaticMarkup(createElement(HostScopeContext.Provider, { value }, createElement(Probe)))
    expect(ids(page(pages, 'agents')).includes('tool-loop-abort-cap')).toBe(cap)
    expect(ids(page(pages, 'conversation')).includes('reply-cards')).toBe(cards)

    // A control still on screen as the host changes cannot send an unsupported setting.
    writes.mockClear()
    const capPatch = { general: { toolLoopAbortCap: 6 } } as const
    const cardsPatch = { general: { replyCards: 'auto' } } as const
    await update(capPatch)
    await update(cardsPatch)
    expect(writes.mock.calls).toEqual([
      ...(cap ? [[{ patch: capPatch }]] : []),
      ...(cards ? [[{ patch: cardsPatch }]] : []),
    ])
  }
})
