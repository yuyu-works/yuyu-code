// Show sponsored providers as agents reach it: their settings tools read the catalog, with its words
// from our own namespace, which the host's catalogs have to hold too.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SettingsSnapshot } from '@shared/host-control'
import { DEFAULT_SETTINGS, type SettingsFile, type SettingsPatch } from '@shared/settings'
import { setLocale, tSettings, tSettingsEnglish } from '../i18n'
import { CHANGE_SETTINGS, FIND_SETTINGS, SettingsTools } from './tools'

interface FoundRow {
  id: string
  place: string
  name: string
  englishName: string
  value?: unknown
  change: string
}

function makeTools() {
  let file: SettingsFile = structuredClone(DEFAULT_SETTINGS)
  const applied: SettingsPatch[] = []
  const snapshot = (): SettingsSnapshot => ({
    file: structuredClone(file),
    facts: {},
    desktop: true,
  })
  const tools = new SettingsTools({
    platform: 'darwin',
    read: async () => snapshot(),
    apply: async (patch) => {
      applied.push(patch)
      file = { ...file, general: { ...file.general, ...patch.general } }
      return snapshot()
    },
    setPluginSetting: vi.fn(async () => {}),
    local: async () => ({ agents: [], harnesses: [], modes: {}, plugins: [], facts: {} }),
    directAccess: () => true,
    ask: () => null,
    recorded: () => 'rec-1',
    settle: () => {},
    open: () => true,
    words: tSettings,
    english: tSettingsEnglish,
  })
  return { tools, applied, readFile: () => file }
}

const caller = { sessionId: 's1', agentId: 'codex' as const, project: '/project' }

async function find(tools: SettingsTools, query: string): Promise<FoundRow | undefined> {
  const res = await tools.call(caller, FIND_SETTINGS, { query })
  expect(res.isError).not.toBe(true)
  const { rows } = res.structuredContent as { rows: FoundRow[] }
  return rows.find((row) => row.id === 'providers.sponsored')
}

describe('Show sponsored providers in the settings tools', () => {
  afterEach(() => {
    setLocale('en')
  })

  it('is found in Model providers by its words, which the host has', async () => {
    const { tools } = makeTools()
    expect(await find(tools, 'sponsored')).toMatchObject({
      place: 'Model providers',
      name: 'Show sponsored providers',
      value: true,
      change: 'yes',
    })

    setLocale('zh-CN')
    expect(await find(tools, '赞助')).toMatchObject({
      place: '模型 API',
      name: '显示赞助的服务商',
      englishName: 'Show sponsored providers',
    })
  })

  it('is turned off by change_settings with the patch the page sends', async () => {
    const { tools, applied, readFile } = makeTools()
    const res = await tools.call(caller, CHANGE_SETTINGS, {
      changes: [{ id: 'providers.sponsored', value: false }],
    })
    expect(res.isError).not.toBe(true)
    expect(applied).toEqual([{ general: { sponsoredProviders: false } }])
    expect(readFile().general.sponsoredProviders).toBe(false)
    expect(await find(tools, 'sponsored')).toMatchObject({ value: false })
  })
})
