import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { PRIVACY_SCREEN } from '@shared/yuyu/features'
import { SettingsStore } from '../../main/settings'
import { answerSettingsCall } from '../../main/settings-call'
import { pluginCatalog } from '../host/plugin-catalog'
import { gateFor, type AccessTier } from '../permission-gates'
import { toolSettings } from '../plugins/profile-policy'
import type { SettingFacts, SettingsSnapshot } from '@shared/host-control'
import type { ModeRank } from '@shared/permission-modes'
import type { InstalledYuyuPlugin } from '@shared/plugins'
import { DEFAULT_SETTINGS, type SettingsFile, type SettingsPatch } from '@shared/settings'
import {
  CATALOG,
  defaultRowOfPart,
  SETTINGS_PARTS,
  SETTINGS_SECTIONS,
  settingsPlace,
} from '@shared/settings-catalog'
import type { SettingChangeItem } from '@shared/thread'
import { mergeSettings } from '../../main/settings-schema'
import enSettings from '@shared/locales/en/settings.json'
import zhSettings from '@shared/locales/zh-CN/settings.json'
import {
  CHANGE_SETTINGS,
  FIND_SETTINGS,
  OPEN_SETTINGS,
  SETTINGS_TOOLS,
  SettingsTools,
  type SettingsTarget,
  type SettingsToolsDeps,
} from './tools'

type SchemaNode = Record<string, unknown>

/** Recursively asserts strict JSON Schema compatibility: every schema node has `type` or typed `anyOf`/`oneOf`. */
function assertStrictJsonSchema(node: unknown, context: string): void {
  expect(node, `${context} must be an object`).toBeTypeOf('object')
  expect(node, `${context} must not be null`).not.toBeNull()
  const schema = node as SchemaNode
  const hasType = typeof schema.type === 'string' || Array.isArray(schema.type)
  const variants = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : null

  expect(
    hasType || (variants !== null && variants.length > 0),
    `${context} must declare a 'type' or non-empty 'anyOf'/'oneOf'`,
  ).toBe(true)

  if (variants) {
    variants.forEach((variant, i) => {
      assertStrictJsonSchema(variant, `${context}.anyOf[${i}]`)
    })
  }
  if (schema.properties && typeof schema.properties === 'object') {
    for (const [key, prop] of Object.entries(schema.properties as Record<string, unknown>)) {
      assertStrictJsonSchema(prop, `${context}.properties.${key}`)
    }
  }
  if (schema.items !== undefined) {
    assertStrictJsonSchema(schema.items, `${context}.items`)
  }
}

function makeTools(
  initial: Partial<SettingsFile> = {},
  over: Partial<Pick<SettingsToolsDeps, 'platform' | 'words' | 'english'>> = {},
) {
  let file: SettingsFile = structuredClone({
    ...DEFAULT_SETTINGS,
    ...initial,
    general: { ...DEFAULT_SETTINGS.general, ...initial.general },
    startedSessions: { ...DEFAULT_SETTINGS.startedSessions, ...initial.startedSessions },
  })
  const applied: SettingsPatch[] = []
  const snapshot = (): SettingsSnapshot => ({
    file: structuredClone(file),
    facts: {},
    desktop: true,
  })
  const deps: SettingsToolsDeps = {
    platform: 'darwin',
    read: async () => snapshot(),
    apply: async (patch) => {
      applied.push(patch)
      file = {
        ...file,
        ...(patch.general ? { general: { ...file.general, ...patch.general } } : {}),
        ...(patch.startedSessions
          ? { startedSessions: { ...file.startedSessions, ...patch.startedSessions } }
          : {}),
      }
      return snapshot()
    },
    setPluginSetting: vi.fn(async () => {}),
    local: async () => ({
      agents: [{ id: 'codex', name: 'Codex', harnessId: 'codex' }],
      harnesses: [{ id: 'codex', name: 'Codex' }],
      modes: {},
      plugins: [],
      facts: {},
    }),
    directAccess: () => true,
    ask: () => ({ entryId: 'ask-1', answer: Promise.resolve({ decision: 'change' }) }),
    recorded: () => 'rec-1',
    settle: () => {},
    open: () => true,
    words: (key) => key,
    english: (key) => key,
    ...over,
  }
  return { deps, tools: new SettingsTools(deps), applied, readFile: () => file }
}

it('hides injected fields from find, open and change even under full access', async () => {
  const { tools } = makeTools()
  const deps = (tools as unknown as { deps: SettingsToolsDeps }).deps
  const base = await deps.local()
  const id = 'p0123456789ab'
  const hidden = { key: 'profileToken', title: 'HiddenToken', type: 'secret' as const }
  const settings = toolSettings([{ key: 'size', title: 'VisibleSize', type: 'string' }, hidden], {
    profiles: [],
    settings: [
      { ...hidden, title: { en: hidden.title }, access: 'inject', sync: false, required: true },
    ],
  })
  const open = vi.fn(() => true)
  const guarded = new SettingsTools({
    ...deps,
    open,
    local: async () => ({ ...base, plugins: [{ id, title: 'Test', settings }] }),
  })
  const caller = { sessionId: 's1', agentId: 'codex' as const, project: '/project' }
  const find = async (query: string) =>
    JSON.stringify((await guarded.call(caller, FIND_SETTINGS, { query })).structuredContent)
  expect(await find('VisibleSize')).toContain('VisibleSize')
  expect(await find('HiddenToken')).not.toContain('profileToken')
  const guessed = 'plugins.secret:' + id + ':profileToken'
  expect((await guarded.call(caller, OPEN_SETTINGS, { id: guessed })).isError).toBe(true)
  expect(
    (await guarded.call(caller, CHANGE_SETTINGS, { changes: [{ id: guessed, value: 'fixture' }] }))
      .isError,
  ).toBe(true)
  expect(open).not.toHaveBeenCalled()
  expect(deps.setPluginSetting).not.toHaveBeenCalled()
})

describe('SETTINGS_TOOLS JSON Schema (#5289)', () => {
  it('declares explicit JSON Schema types on every property of every settings tool', () => {
    for (const tool of SETTINGS_TOOLS) {
      assertStrictJsonSchema(tool.inputSchema, `${tool.name}.inputSchema`)
    }
  })

  it('declares boolean, number, string, and null variants for change_settings value', () => {
    const tool = SETTINGS_TOOLS.find((item) => item.name === CHANGE_SETTINGS)
    expect(tool).toBeDefined()
    const changes = (tool!.inputSchema.properties as Record<string, SchemaNode>).changes
    const item = changes.items as SchemaNode
    const props = item.properties as Record<string, SchemaNode>
    expect(item.required).toEqual(['id', 'value'])
    expect(item.additionalProperties).toBe(false)
    expect(props.value.anyOf).toEqual([
      { type: 'boolean' },
      { type: 'number' },
      { type: 'string' },
      { type: 'null' },
    ])
    expect(typeof props.value.description).toBe('string')
  })
})

describe('SettingsTools change_settings runtime value validation (#5289)', () => {
  const caller = { sessionId: 's1', agentId: 'codex' as const, project: '/project' }

  it('accepts boolean, integer, string, and null values according to catalog rules', async () => {
    const { tools, readFile } = makeTools({
      general: {
        ...DEFAULT_SETTINGS.general,
        sessionTitles: true,
        defaultAgent: 'codex',
        sendKey: 'enter',
      },
      startedSessions: { ...DEFAULT_SETTINGS.startedSessions, working: 10 },
    })

    const res = await tools.call(caller, CHANGE_SETTINGS, {
      changes: [
        { id: 'general.session-titles', value: false },
        { id: 'general.send-key', value: 'mod-enter' },
        { id: 'general.default-agent', value: null },
        { id: 'agents.started-working', value: 5 },
      ],
    })

    expect(res.isError).not.toBe(true)
    expect(readFile().general.sessionTitles).toBe(false)
    expect(readFile().general.sendKey).toBe('mod-enter')
    expect(readFile().general.defaultAgent).toBeNull()
    expect(readFile().general.defaultAgentUnset).toBe('ask')
    expect(readFile().startedSessions.working).toBe(5)
  })

  it('rejects invalid scalar types and non-integer numbers per catalog contract', async () => {
    const { tools } = makeTools()

    const badBool = await tools.call(caller, CHANGE_SETTINGS, {
      changes: [{ id: 'general.session-titles', value: 123 }],
    })
    expect(badBool.isError).toBe(true)

    const badFloat = await tools.call(caller, CHANGE_SETTINGS, {
      changes: [{ id: 'agents.started-working', value: 3.5 }],
    })
    expect(badFloat.isError).toBe(true)

    const badObject = await tools.call(caller, CHANGE_SETTINGS, {
      changes: [{ id: 'general.send-key', value: { nested: true } }],
    })
    expect(badObject.isError).toBe(true)
  })
})

describe('standalone Harnesses settings section', () => {
  const caller = { sessionId: 's1', agentId: 'codex' as const, project: '/project' }

  it('keeps roles and harnesses as top-level sections separate from agents', () => {
    expect(SETTINGS_SECTIONS).toContain('roles')
    expect(SETTINGS_SECTIONS).toContain('harnesses')
    expect(SETTINGS_SECTIONS.indexOf('roles')).toBe(SETTINGS_SECTIONS.indexOf('agents') + 1)
    expect(SETTINGS_SECTIONS.indexOf('harnesses')).toBe(SETTINGS_SECTIONS.indexOf('roles') + 1)
    expect(Object.hasOwn(SETTINGS_PARTS, 'roles')).toBe(false)
    expect(Object.hasOwn(SETTINGS_PARTS, 'harnesses')).toBe(false)
    expect(settingsPlace('roles', null)).toEqual({ section: 'roles', item: null })
    expect(settingsPlace('harnesses', null)).toEqual({ section: 'harnesses', item: null })
    expect(settingsPlace('harnesses', 'codex')).toEqual({ section: 'harnesses', item: 'codex' })
  })

  it('routes agents.user-roles under sections.roles in find_settings', async () => {
    const { tools } = makeTools()
    const res = await tools.call(caller, FIND_SETTINGS, { query: 'roles.groups.custom' })
    expect(res.isError).not.toBe(true)
    const structured = res.structuredContent as {
      rows: Array<{ id: string; place: string }>
    }
    const row = structured.rows.find((item) => item.id === 'agents.user-roles')
    expect(row).toBeDefined()
    expect(row?.place).toContain('sections.roles')
    expect(row?.place).not.toContain('sections.agents')
  })

  it.each([
    ['darwin', { badge: true, background: true, closeWindow: false }],
    ['win32', { badge: true, background: false, closeWindow: true }],
    ['linux', { badge: false, background: false, closeWindow: true }],
  ] as const)(
    'finds only the settings %s has, in either language (#10831)',
    async (platform, has) => {
      const from = (catalog: object) => (key: string) => {
        const value = key
          .split('.')
          .reduce<unknown>(
            (at, part) => (at as Record<string, unknown> | undefined)?.[part],
            catalog,
          )
        return typeof value === 'string' ? value : key
      }
      const { tools } = makeTools(
        {},
        { platform, words: from(zhSettings), english: from(enSettings) },
      )
      const ids = async (query: string) => {
        const res = await tools.call(caller, FIND_SETTINGS, { query })
        return (res.structuredContent as { rows: { id: string }[] }).rows.map((row) => row.id)
      }
      for (const word of ['Finder', '访达', 'Spotlight', '聚焦搜索']) {
        expect(await ids(word), word).toEqual([])
      }
      for (const word of ['tray', '托盘']) {
        const found = await ids(word)
        expect(found, word).toContain('general.tray-icon')
        expect(found.includes('general.background'), word).toBe(has.background)
        expect(found.includes('general.close-window'), word).toBe(has.closeWindow)
      }
      for (const word of platform === 'darwin' ? ['Dock', '程序坞'] : ['taskbar', '任务栏']) {
        expect((await ids(word)).includes('notifications.badge'), word).toBe(has.badge)
      }
      for (const word of ['open at login', '登录时启动']) {
        expect(await ids(word), word).toEqual(['general.open-at-login'])
      }
      expect(await ids('注册表')).toEqual([])
      expect(await ids(zhSettings.appearance.toolbar.items.pin)).toContain('appearance.toolbar-pin')
    },
  )

  it('reports open_settings as opened when a desktop window shows the Bot main session and reports missing window otherwise (#7064)', async () => {
    let windowShown = true
    const openedTargets: Array<{ sessionId: string; target: SettingsTarget }> = []
    const { tools } = makeTools()
    const botTools = new SettingsTools({
      ...(tools as unknown as { deps: SettingsToolsDeps }).deps,
      open: (sessionId, target) => {
        if (!windowShown) return false
        openedTargets.push({ sessionId, target })
        return true
      },
    })
    const botCaller = { sessionId: 'bot-main-session', agentId: 'codex' as const, project: '/bot' }

    const opened = await botTools.call(botCaller, OPEN_SETTINGS, { id: 'agents.user-roles' })
    expect(opened.isError).toBeUndefined()
    expect(opened.structuredContent).toMatchObject({ opened: true })
    expect(openedTargets).toEqual([
      {
        sessionId: 'bot-main-session',
        target: { section: 'roles', item: null, row: 'roles-custom', desktop: false },
      },
    ])

    windowShown = false
    const hidden = await botTools.call(botCaller, OPEN_SETTINGS, { id: 'agents.user-roles' })
    expect(hidden.isError).toBeUndefined()
    expect(hidden.structuredContent).toMatchObject({ opened: false })
    const first = hidden.content[0]
    expect(first && 'text' in first ? first.text : '').toContain(
      'No Yuyu Code desktop window shows this session now, so nothing opened.',
    )
  })

  it('reports harness settings under sections.harnesses in find_settings', async () => {
    const { tools } = makeTools()
    const res = await tools.call(caller, FIND_SETTINGS, { query: 'harnesses.autoUpdate.name' })
    expect(res.isError).not.toBe(true)
    const structured = res.structuredContent as {
      rows: Array<{ id: string; place: string }>
    }
    const row = structured.rows.find((item) => item.id === 'harnesses.auto-update:codex')
    expect(row).toBeDefined()
    expect(row?.place).toContain('sections.harnesses')
    expect(row?.place).not.toContain('sections.agents')
  })
})

describe('dedicated global Updates settings section', () => {
  const caller = { sessionId: 's1', agentId: 'codex' as const, project: '/project' }

  it('places updates right above about in SETTINGS_SECTIONS and routes update settings there', async () => {
    expect(SETTINGS_SECTIONS).toContain('updates')
    expect(SETTINGS_SECTIONS.indexOf('updates')).toBe(SETTINGS_SECTIONS.indexOf('about') - 1)
    expect(settingsPlace('updates', null)).toEqual({ section: 'updates', item: null })

    const { tools } = makeTools()
    const res = await tools.call(caller, FIND_SETTINGS, { query: 'about.automatic.name' })
    expect(res.isError).not.toBe(true)
    const structured = res.structuredContent as {
      rows: Array<{ id: string; place: string }>
    }
    const row = structured.rows.find((item) => item.id === 'about.automatic')
    expect(row).toBeDefined()
    expect(row?.place).toContain('sections.updates')
    expect(row?.place).not.toContain('sections.about')
  })
})

describe('25-entry Settings nav regrouping, aliases, and zh-CN section labels (#8599, #8602)', () => {
  const caller = { sessionId: 's1', agentId: 'codex' as const, project: '/project' }

  it('lists the exact 25 sections in three blocks and keeps every alias working', () => {
    expect(SETTINGS_SECTIONS).toEqual([
      'general',
      'appearance',
      'layout',
      'conversation',
      'notifications',
      'shortcuts',
      'browser',
      'account',
      'hosts',
      'agents',
      'roles',
      'harnesses',
      'providers',
      'memory',
      'workflows',
      'bots',
      'devtools',
      'artifacts',
      'remote',
      'ssh-servers',
      'permissions',
      'storage',
      'advanced',
      'updates',
      'about',
    ])
    expect(SETTINGS_SECTIONS).toHaveLength(25)

    expect(Object.hasOwn(SETTINGS_PARTS, 'hosts')).toBe(false)
    expect(Object.hasOwn(SETTINGS_PARTS, 'ssh-servers')).toBe(false)
    expect(Object.hasOwn(SETTINGS_PARTS, 'bots')).toBe(false)
    expect(settingsPlace('layout', null)).toEqual({ section: 'layout', item: null })
    expect(settingsPlace('hosts', null)).toEqual({ section: 'hosts', item: null })
    expect(settingsPlace('hosts', 'mac-2')).toEqual({ section: 'hosts', item: 'mac-2' })
    expect(settingsPlace('ssh-servers', null)).toEqual({ section: 'ssh-servers', item: null })
    expect(settingsPlace('ssh-servers', 'servers')).toEqual({
      section: 'ssh-servers',
      item: 'servers',
    })

    expect(settingsPlace('bots', null)).toEqual({ section: 'bots', item: null })
    expect(defaultRowOfPart('bots')).toBeNull()
    expect(settingsPlace('usage', null)).toEqual({ section: 'storage', item: null })
    expect(defaultRowOfPart('usage')).toBe('from-computer')
    expect(settingsPlace('migration', null)).toEqual({ section: 'storage', item: null })
    expect(defaultRowOfPart('migration')).toBe('migration-offline')
    expect(settingsPlace('archived', null)).toEqual({ section: 'storage', item: 'archived' })
    expect(settingsPlace('sync', null)).toEqual({ section: 'account', item: 'sync' })
    expect(settingsPlace('sharing', null)).toEqual({ section: 'artifacts', item: null })
    expect(settingsPlace('git', null)).toEqual({ section: 'devtools', item: null })
    expect(settingsPlace('terminal', null)).toEqual({ section: 'devtools', item: null })
    expect(settingsPlace('devices', null)).toEqual({ section: 'permissions', item: null })
    expect(settingsPlace('computer-use', null)).toEqual({ section: 'permissions', item: null })
    expect(settingsPlace('system-permissions', null)).toEqual({
      section: 'permissions',
      item: null,
    })
    expect(settingsPlace('project-config', null)).toEqual({ section: 'permissions', item: null })
  })

  it('routes moved catalog rows to their new sections and opens workflow-auto under workflows', async () => {
    expect(CATALOG['appearance.sidebar-style'].section).toBe('layout')
    expect(CATALOG['appearance.toolbar-search'].section).toBe('layout')
    expect(CATALOG['appearance.always-on-top'].section).toBe('general')
    expect(CATALOG['general.session-titles'].section).toBe('conversation')
    expect(CATALOG['general.session-title-constraints'].section).toBe('conversation')
    expect(CATALOG['general.localize-upstream-titles'].section).toBe('conversation')
    expect(CATALOG['general.prompt-suggestions'].section).toBe('conversation')
    expect(CATALOG['general.thinking-translation-model'].section).toBe('conversation')
    expect(CATALOG['usage.indicators'].section).toBe('conversation')
    expect(CATALOG['general.prompt-cache-drop-notice'].section).toBe('notifications')
    expect(CATALOG['conversation.prompt-cache-expiry-notice'].section).toBe('notifications')
    expect(CATALOG['agents.bots-manage'].section).toBe('bots')
    expect(CATALOG['agents.bots-manage'].group).toBeUndefined()
    expect(CATALOG['agents.bots-max-concurrent'].section).toBe('bots')
    expect(CATALOG['agents.bots-max-concurrent'].group).toBe('bots.groups.work')
    expect(CATALOG['agents.bots-allow-handoff'].section).toBe('bots')
    expect(CATALOG['agents.bots-allow-handoff'].group).toBe('bots.groups.work')
    expect(CATALOG['conversation.auto-archive-finished-bot-work'].section).toBe('bots')
    expect(CATALOG['conversation.auto-archive-finished-bot-work'].group).toBe('bots.groups.work')
    expect(zhSettings.sections.bots).toBe('Bot')
    expect(enSettings.sections.bots).toBe('Bots')
    expect(CATALOG['agents.workflow-auto'].section).toBe('workflows')
    expect(CATALOG['agents.workflow-auto'].row).toBe('workflow-auto')
    expect(CATALOG['ssh-servers.servers'].section).toBe('ssh-servers')
    expect(CATALOG['migration.orca'].section).toBe('storage')
    expect(CATALOG['migration.cache'].section).toBe('storage')
    expect(CATALOG['usage.from-computer'].section).toBe('storage')
    expect(CATALOG['usage.clear-record'].section).toBe('storage')

    const openedTargets: SettingsTarget[] = []
    const { tools } = makeTools()
    const spyTools = new SettingsTools({
      ...(tools as unknown as { deps: SettingsToolsDeps }).deps,
      open: (_sessionId, target) => {
        openedTargets.push(target)
        return true
      },
    })
    const opened = await spyTools.call(caller, OPEN_SETTINGS, { id: 'agents.workflow-auto' })
    expect(opened.isError).toBeUndefined()
    expect(openedTargets).toEqual([
      { section: 'workflows', item: null, row: 'workflow-auto', desktop: false },
    ])
  })

  it('renames zh-CN providers label to 模型服务商 while keeping 模型 API as a search keyword only', () => {
    expect(zhSettings.sections.providers).toBe('模型服务商')
    expect(zhSettings.providers.keywords).toContain('模型 API')
    expect(zhSettings.providers.keywords).toContain('模型服务商')

    const visibleHits: string[] = []
    const walk = (node: unknown, path: string): void => {
      if (path === 'providers.keywords') return
      if (typeof node === 'string') {
        if (node.includes('模型 API')) visibleHits.push(path)
        return
      }
      if (node && typeof node === 'object') {
        for (const [key, val] of Object.entries(node)) {
          walk(val, path ? `${path}.${key}` : key)
        }
      }
    }
    walk(zhSettings, '')
    expect(visibleHits).toEqual([])
  })
})

describe('SettingsTools changes to several rows of one list', () => {
  const caller = { sessionId: 's1', agentId: 'codex' as const, project: '/project' }

  function makeStoredTools(directAccess: boolean, appearance: Partial<SettingsFile['appearance']>) {
    let file: SettingsFile = structuredClone(DEFAULT_SETTINGS)
    file.appearance = { ...file.appearance, ...appearance }
    const recorded: SettingChangeItem[] = []
    const snapshot = (): SettingsSnapshot => ({ file, facts: {}, desktop: true })
    const tools = new SettingsTools({
      platform: 'darwin',
      read: async () => snapshot(),
      apply: async (patch) => {
        file = mergeSettings(file, patch)
        return snapshot()
      },
      setPluginSetting: async () => {},
      local: async () => ({
        agents: [
          { id: 'codex', name: 'Codex', harnessId: 'codex' },
          { id: 'pi', name: 'Pi', harnessId: 'pi' },
        ],
        harnesses: [],
        modes: {},
        plugins: [],
        facts: {},
      }),
      directAccess: () => directAccess,
      ask: (_sessionId, { items }) => {
        recorded.push(...items)
        return { entryId: 'ask-1', answer: Promise.resolve({ decision: 'change' }) }
      },
      recorded: (_sessionId, items) => {
        recorded.push(...items)
        return 'rec-1'
      },
      settle: () => {},
      open: () => true,
      words: (key) => key,
      english: (key) => key,
    })
    return { tools, recorded, file: () => file }
  }

  // Exercise all three routes with a real clipboard edit. Include synthetic fields at
  // the settings boundary for rows the catalog never lets an agent change directly.
  for (const route of ['answer', 'undo', 'direct'] as const) {
    it.each([
      ['clipboard', { remoteDesktop: { shareClipboard: true } }],
      ['tightening', { remoteDesktop: { autoLockOnDisconnect: true } }],
      ['desktop', { remoteDesktop: { enabled: true } }],
      ['lock', { remoteDesktop: { autoLockOnDisconnect: false } }],
      ['privacy', { remoteDesktop: { privacyScreen: false } }],
      ['automation', { computerUse: { allowRemoteAgentAutomation: true } }],
    ] as const)(`checks the device before a settings ${route} for %s`, async (name, patch) => {
      const dir = await mkdtemp(join(tmpdir(), 'paired-settings-'))
      const settings = await SettingsStore.load(dir)
      onTestFinished(async () => {
        await settings.flush()
        await rm(dir, { recursive: true, force: true })
      })
      const disk = async () => {
        await settings.flush()
        return readFile(join(dir, 'settings.json'), 'utf8')
      }
      const enable = name === 'clipboard'
      settings.update({
        remoteDesktop: {
          shareClipboard: route === 'undo' ? enable : !enable,
          autoLockOnDisconnect: name !== 'tightening',
          privacyScreen: true,
        },
      })
      let remote = true
      let undo: SettingChangeItem[] = []
      const changed = vi.fn()
      const beforeChange = vi.fn()
      const owner = { settings, desktop: true, facts: () => ({}), changed, beforeChange }
      const settle = vi.fn()
      const recorded = vi.fn((_: string, items: SettingChangeItem[]) => {
        undo = items
        return 'line'
      })
      const tools = new SettingsTools({
        ...makeTools().deps,
        directAccess: () => route !== 'answer',
        localTurn: () => (route === 'direct' ? !remote : remote),
        read: async () => ({ desktop: true, file: settings.get(), facts: {} }),
        apply: async (edit, paired) => {
          const extra: SettingsPatch =
            name === 'clipboard' || (route === 'undo' && !undo.length) ? {} : patch
          const call = {
            kind: 'change',
            remote: paired,
            patch: { ...extra, remoteDesktop: { ...edit.remoteDesktop, ...extra.remoteDesktop } },
          }
          const answer = await answerSettingsCall(call, owner)
          if ('error' in answer) throw new Error(answer.error)
          return answer.result
        },
        ask: () => ({ entryId: 'card', answer: Promise.resolve({ decision: 'change', remote }) }),
        settle,
        recorded,
      })
      const change = (value: boolean) =>
        tools.call(caller, CHANGE_SETTINGS, {
          changes: [{ id: 'remote.remote-desktop-clipboard', value }],
        })
      if (route === 'undo') {
        expect((await change(!enable)).isError).not.toBe(true)
        expect(undo).toHaveLength(1)
        changed.mockClear()
        beforeChange.mockClear()
        recorded.mockClear()
      }
      const before = await disk()
      if (name === 'tightening') {
        if (route === 'undo') await tools.undo(undo, true)
        else expect((await change(false)).isError).not.toBe(true)
        expect(settings.get().remoteDesktop).toMatchObject({
          shareClipboard: false,
          autoLockOnDisconnect: true,
        })
        expect(changed).toHaveBeenCalledOnce()
        expect(await disk()).not.toBe(before)
        return
      }
      const reason = /that computer|那台电脑/
      if (route === 'undo') {
        await expect(tools.undo(undo, true)).rejects.toThrow(reason)
      } else {
        const result = await change(enable)
        expect(result.isError).toBe(true)
        expect(result.content).toEqual([{ type: 'text', text: expect.stringMatching(reason) }])
        expect(JSON.stringify(result.content)).not.toContain('\\n    at ')
        if (route === 'answer') {
          expect(settle).toHaveBeenCalledWith('s1', 'card', {
            kind: 'failed',
            message: expect.stringMatching(reason),
          })
        }
      }
      expect(beforeChange).not.toHaveBeenCalled()
      expect(changed).not.toHaveBeenCalled()
      expect(recorded).not.toHaveBeenCalled()
      expect(await disk()).toBe(before)
      remote = false
      if (route === 'undo') await tools.undo(undo, false)
      else expect((await change(enable)).isError).not.toBe(true)
      expect(settings.get()).toMatchObject(patch)
      expect(settings.get().remoteDesktop.shareClipboard).toBe(enable)
      expect(changed).toHaveBeenCalledOnce()
      expect(await disk()).not.toBe(before)
    })
  }

  it.each([true, false])(
    'keeps direct settings remote if the sender changes during a read (local at start: %s)',
    async (initiallyLocal) => {
      const { deps } = makeTools()
      const apply = vi.spyOn(deps, 'apply')
      let local = initiallyLocal
      const tools = new SettingsTools({
        ...deps,
        localTurn: () => local,
        read: () => {
          local = !local
          return deps.read()
        },
      })
      await tools.call(caller, CHANGE_SETTINGS, {
        changes: [{ id: 'remote.remote-desktop-clipboard', value: false }],
      })
      expect(apply).toHaveBeenCalledWith({ remoteDesktop: { shareClipboard: false } }, true)
    },
  )

  it.runIf(PRIVACY_SCREEN)(
    'allows only a local confirmation or undo to turn privacy off',
    async () => {
      const dir = await mkdtemp(join(tmpdir(), 'privacy-settings-'))
      const settings = await SettingsStore.load(dir)
      onTestFinished(async () => {
        await settings.flush()
        await rm(dir, { recursive: true, force: true })
      })
      let remote = true
      let last: SettingChangeItem[] = []
      const owner = { settings, desktop: true, platform: 'darwin' as const, facts: () => ({}) }
      const tools = new SettingsTools({
        ...makeTools().deps,
        directAccess: () => false,
        read: async () => ({ desktop: true, file: settings.get(), facts: {} }),
        apply: async (patch, paired) => {
          const answer = await answerSettingsCall({ kind: 'change', patch, remote: paired }, owner)
          if ('error' in answer) throw new Error(answer.error)
          return answer.result
        },
        ask: (_, ask) => {
          last = ask.items
          return { entryId: 'privacy', answer: Promise.resolve({ decision: 'change', remote }) }
        },
      })
      const change = (value: boolean) =>
        tools.call(caller, CHANGE_SETTINGS, {
          changes: [{ id: 'remote.remote-desktop-privacy', value }],
        })
      expect((await change(true)).isError).not.toBe(true)
      expect(settings.get().remoteDesktop.privacyScreen).toBe(true)
      const enabled = last
      await expect(tools.undo(enabled, true)).rejects.toThrow(/that computer|那台电脑/)
      expect((await change(false)).isError).toBe(true)
      expect(settings.get().remoteDesktop.privacyScreen).toBe(true)
      remote = false
      expect((await change(false)).isError).not.toBe(true)
      expect(settings.get().remoteDesktop.privacyScreen).toBe(false)
      await change(true)
      await tools.undo(last, false)
      expect(settings.get().remoteDesktop.privacyScreen).toBe(false)
    },
  )

  it.each([true, false])(
    'passes the current caller to each settings write (remote: %s)',
    async (remote) => {
      const h = makeStoredTools(false, {})
      const deps = (h.tools as unknown as { deps: SettingsToolsDeps }).deps
      const apply = vi.spyOn(deps, 'apply')
      const ask = deps.ask
      deps.ask = (...args) => ({
        ...ask(...args)!,
        answer: Promise.resolve({ decision: 'change', remote }),
      })
      await h.tools.call(caller, CHANGE_SETTINGS, {
        changes: [{ id: 'appearance.sidebar-overview', value: false }],
      })
      await h.tools.undo(h.recorded, !remote)
      expect(apply.mock.calls.map((call) => call[1])).toEqual([remote, !remote])
    },
  )

  it.each([true, false])('applies and undoes every row (direct access: %s)', async (direct) => {
    const h = makeStoredTools(direct, {
      sidebarHidden: ['usage'],
      fonts: { ui: 'Georgia' },
    })
    const before = structuredClone(h.file())
    const res = await h.tools.call(caller, CHANGE_SETTINGS, {
      changes: [
        { id: 'appearance.sidebar-overview', value: false },
        { id: 'appearance.sidebar-artifacts', value: false },
        { id: 'appearance.sidebar-usage', value: true },
        { id: 'agents.enabled:codex', value: false },
        { id: 'agents.enabled:pi', value: false },
        { id: 'appearance.font-code', value: 'Menlo' },
        { id: 'appearance.font-ui', value: '' },
      ],
    })
    expect(res.isError, JSON.stringify(res.content)).not.toBe(true)
    expect(h.file().appearance.sidebarHidden).toEqual(['overview', 'artifacts'])
    expect(h.file().disabledAgents).toEqual(['codex', 'pi'])
    expect(h.file().appearance.fonts).toEqual({ code: 'Menlo' })

    await h.tools.undo(h.recorded)
    expect(h.file().appearance.sidebarHidden).toEqual(before.appearance.sidebarHidden)
    expect(h.file().disabledAgents).toEqual(before.disabledAgents)
    expect(h.file().appearance.fonts).toEqual(before.appearance.fonts)
  })
})

describe('SettingsTools direct-config fast-path, high-risk confirmation, and bot_work refusal', () => {
  const caller = { sessionId: 'bot-main-1', agentId: 'codex' as const, project: '/bot-space' }

  function makeBotSettingsTools(options: {
    directAccess: boolean
    tier?: AccessTier
    isBotWork?: boolean
    askDecision?: 'change' | 'keep'
    installed?: readonly InstalledYuyuPlugin[]
  }) {
    let file: SettingsFile = structuredClone(DEFAULT_SETTINGS)
    const pluginFacts: SettingFacts = {}
    const plugins = pluginCatalog(options.installed ?? [], 'en', pluginFacts)
    const setPluginSpy = vi.fn(async () => {})
    const askSpy = vi.fn<SettingsToolsDeps['ask']>(() => ({
      entryId: 'ask-1',
      answer: Promise.resolve({ decision: options.askDecision ?? 'change' }),
    }))
    const recordedSpy = vi.fn(() => 'rec-1')
    const applySpy = vi.fn(async (patch: SettingsPatch) => {
      file = {
        ...file,
        ...(patch.general ? { general: { ...file.general, ...patch.general } } : {}),
        ...(patch.cloud ? { cloud: { ...file.cloud, ...patch.cloud } } : {}),
        ...(patch.proxy ? { proxy: patch.proxy } : {}),
        ...(patch.startedSessions
          ? { startedSessions: { ...file.startedSessions, ...patch.startedSessions } }
          : {}),
        ...(patch.bots ? { bots: { ...file.bots, ...patch.bots } } : {}),
        ...(patch.remote?.direct
          ? {
              remote: {
                ...file.remote,
                direct: { ...file.remote.direct, ...patch.remote.direct },
              },
            }
          : {}),
        ...(patch.disabledAgents ? { disabledAgents: patch.disabledAgents } : {}),
        ...(patch.mcp?.kettu?.off
          ? { mcp: { ...file.mcp, kettu: { ...file.mcp.kettu, off: patch.mcp.kettu.off } } }
          : {}),
        ...(patch.agentProxies
          ? {
              agentProxies: {
                ...file.agentProxies,
                ...Object.fromEntries(
                  Object.entries(patch.agentProxies).filter(([, value]) => value !== null),
                ),
              },
            }
          : {}),
        ...(patch.browser ? { browser: { ...file.browser, ...patch.browser } } : {}),
      }
      return { file: structuredClone(file), facts: {}, desktop: true }
    })
    const setMemorySpy = vi.fn(async () => {})
    const deps: SettingsToolsDeps = {
      platform: 'darwin',
      read: async () => ({ file: structuredClone(file), facts: {}, desktop: true }),
      apply: applySpy,
      setPluginSetting: setPluginSpy,
      setMemorySetting: setMemorySpy,
      local: async () => ({
        agents: [
          { id: 'codex', name: 'Codex', harnessId: 'codex' },
          { id: 'pi', name: 'Pi', harnessId: 'pi' },
        ],
        harnesses: [
          { id: 'codex', name: 'Codex' },
          { id: 'pi', name: 'Pi' },
        ],
        modes: {
          codex: [
            { value: 'read-only', name: 'Read only' },
            { value: 'agent-full-access', name: 'Full access' },
          ],
        },
        plugins,
        memoryBackends: [
          {
            id: 'plugin:p0123456789ab:mem0',
            name: 'Mem0',
            layers: ['global', 'project', 'bot'],
          },
        ],
        facts: {
          'memory.defaultBackend': 'builtin',
          'memory.layerOverrides.global': null,
          'memory.layerOverrides.project': null,
          'memory.layerOverrides.bot': null,
          ...pluginFacts,
        },
      }),
      directAccess: () => options.directAccess,
      gate: (_sessionId, action) => gateFor(options.tier ?? 'ask', action),
      isBotWork: options.isBotWork !== undefined ? () => options.isBotWork! : undefined,
      ask: askSpy,
      recorded: recordedSpy,
      settle: vi.fn(),
      open: () => true,
      words: (key) => key,
      english: (key) => key,
    }
    return {
      tools: new SettingsTools(deps),
      askSpy,
      recordedSpy,
      applySpy,
      setMemorySpy,
      setPluginSpy,
      readFile: () => file,
    }
  }

  /** An installed plugin with these permissions, whose rules are a setting of its own. */
  const withRules = (...permissions: string[]) =>
    ({
      id: 'p0123456789ab',
      contents: {
        title: 'Rules',
        titles: {},
        permissions,
        settings: [
          { key: 'rules', title: 'Allow', type: 'string' },
          { key: 'every', title: 'All', type: 'boolean' },
        ],
      },
      values: { rules: 'git status', every: false },
    }) as unknown as InstalledYuyuPlugin

  it('previews and applies global proxy changes from custom to off to environment', async () => {
    const h = makeBotSettingsTools({ directAccess: false })
    const change = (value: string) =>
      h.tools.call(caller, CHANGE_SETTINGS, { changes: [{ id: 'advanced.proxy', value }] })
    const url = 'http://proxy.example:8080'
    await change(url)
    expect(h.readFile().proxy).toMatchObject({ mode: 'custom', url })
    await change('off')
    const off = { value: 'off', text: 'advanced.proxy.off' }
    expect(h.askSpy.mock.calls[1]?.[1].items).toMatchObject([{ from: { value: url }, to: off }])
    expect(h.readFile().proxy).toEqual({ mode: 'off' })
    await change('')
    expect(h.askSpy.mock.calls[2]?.[1].items).toMatchObject([
      { from: off, to: { value: '', text: 'advanced.proxy.useEnvironment' } },
    ])
    expect(h.readFile().proxy).toEqual({ mode: 'environment' })
  })

  it('applies ordinary settings directly with inline Undo when directAccess is true', async () => {
    const h = makeBotSettingsTools({ directAccess: true })
    const res = await h.tools.call(caller, CHANGE_SETTINGS, {
      changes: [
        { id: 'general.session-titles', value: false },
        { id: 'advanced.proxy', value: 'http://127.0.0.1:7890' },
        { id: 'agents.proxy:codex', value: 'direct' },
        { id: 'browser.proxy', value: 'direct' },
        { id: 'general.cloud', value: false },
        { id: 'agents.enabled:codex', value: false },
        { id: 'agents.kettu-mcp:codex', value: false },
        { id: 'remote.direct-port', value: 45678 },
        { id: 'agents.started-working', value: 12 },
        { id: 'agents.bots-max-concurrent', value: 10 },
      ],
    })
    expect(res.isError).not.toBe(true)
    expect(h.askSpy).not.toHaveBeenCalled()
    expect(h.applySpy).toHaveBeenCalledTimes(1)
    expect(h.recordedSpy).toHaveBeenCalledTimes(1)
    expect(h.readFile().general.sessionTitles).toBe(false)
    expect(h.readFile().proxy).toMatchObject({ mode: 'custom', url: 'http://127.0.0.1:7890' })
    expect(h.readFile().cloud.enabled).toBe(false)
    expect(h.readFile().remote.direct.port).toBe(45678)
    expect(h.readFile().startedSessions.working).toBe(12)
    expect(h.readFile().bots.maxConcurrent).toBe(10)
  })

  it('still requires confirmation card for high-risk security boundary settings even when directAccess is true', async () => {
    const highRiskCases: Array<{ id: string; value: boolean | string }> = [
      { id: 'general.agent-passwords', value: true },
      { id: 'computer-use.enabled', value: true },
      { id: 'browser.default-engine', value: 'extension' },
      { id: 'browser.isolate-tabs', value: false },
      { id: 'agents.start-mode:codex', value: 'agent-full-access' },
      { id: 'agents.pi-permission-modes:pi', value: true },
      { id: 'remote.remote', value: true },
      { id: 'remote.direct', value: false },
      { id: 'remote.direct-web', value: true },
      { id: 'remote.discoverable', value: false },
      { id: 'remote.relay', value: false },
      { id: 'remote.own-relay', value: true },
      { id: 'about.source', value: 'github' },
      { id: 'memory.defaultBackend', value: 'plugin:p0123456789ab:mem0' },
      { id: 'memory.layerOverrides.global', value: 'plugin:p0123456789ab:mem0' },
      { id: 'memory.layerOverrides.project', value: 'plugin:p0123456789ab:mem0' },
      { id: 'memory.layerOverrides.bot', value: 'plugin:p0123456789ab:mem0' },
    ]
    for (const item of highRiskCases) {
      const h = makeBotSettingsTools({ directAccess: true, askDecision: 'keep' })
      const res = await h.tools.call(caller, CHANGE_SETTINGS, { changes: [item] })
      expect(h.askSpy, item.id).toHaveBeenCalledTimes(1)
      expect(h.applySpy, item.id).not.toHaveBeenCalled()
      expect(h.setMemorySpy, item.id).not.toHaveBeenCalled()
      expect(res.structuredContent, item.id).toMatchObject({ changed: false })
    }

    // Once user confirms on the card, setMemorySetting is called cleanly.
    const approved = makeBotSettingsTools({ directAccess: true, askDecision: 'change' })
    const okRes = await approved.tools.call(caller, CHANGE_SETTINGS, {
      changes: [{ id: 'memory.defaultBackend', value: 'plugin:p0123456789ab:mem0' }],
    })
    expect(approved.askSpy).toHaveBeenCalledTimes(1)
    expect(approved.setMemorySpy).toHaveBeenCalledWith(
      'memory.defaultBackend',
      'plugin:p0123456789ab:mem0',
    )
    expect(okRes.structuredContent).toMatchObject({ changed: true })
  })

  it('asks before the high-risk security boundary settings in Full access too', async () => {
    const rows: Array<{ id: string; value: boolean | string }> = [
      { id: 'general.agent-passwords', value: true },
      { id: 'computer-use.enabled', value: true },
      { id: 'agents.start-mode:codex', value: 'agent-full-access' },
      { id: 'remote.remote', value: true },
      { id: 'memory.defaultBackend', value: 'plugin:p0123456789ab:mem0' },
    ]
    for (const item of rows) {
      const h = makeBotSettingsTools({ directAccess: true, tier: 'full', askDecision: 'keep' })
      const res = await h.tools.call(caller, CHANGE_SETTINGS, { changes: [item] })
      expect(h.askSpy, item.id).toHaveBeenCalledTimes(1)
      expect(h.recordedSpy, item.id).not.toHaveBeenCalled()
      expect(res.structuredContent, item.id).toMatchObject({ changed: false })
    }
  })

  it.each(['ask', 'full'] as const)(
    'leaves whether approvals keep their own look to the user, with access %s',
    async (tier) => {
      const id = 'appearance.trust-in-kettu-look'
      const h = makeBotSettingsTools({ directAccess: true, tier })
      const res = await h.tools.call(caller, CHANGE_SETTINGS, { changes: [{ id, value: false }] })
      expect(res.isError).toBe(true)
      const [first] = res.content
      expect(first && 'text' in first ? first.text : '').toContain('open_settings takes them there')
      expect(h.askSpy).not.toHaveBeenCalled()
      expect(h.recordedSpy).not.toHaveBeenCalled()
      expect(h.applySpy).not.toHaveBeenCalled()
      const undo = h.tools.undo([
        {
          id,
          place: '',
          name: id,
          from: { value: false, text: '' },
          to: { value: true, text: '' },
          section: 'appearance',
          item: null,
          row: 'trust-in-kettu-look',
        },
      ])
      await expect(undo).rejects.toThrow('can no longer be undone here')
      expect(h.applySpy).not.toHaveBeenCalled()

      const found = await h.tools.call(caller, FIND_SETTINGS, { query: 'trustInKettuLook' })
      expect(found.structuredContent).toMatchObject({ rows: [{ id, value: true, change: 'no' }] })
      const opened = await h.tools.call(caller, OPEN_SETTINGS, { id })
      expect(opened.structuredContent).toMatchObject({ opened: true })
    },
  )

  it('asks before any setting of a plugin that may approve requests, in every mode', async () => {
    const rules = { id: 'plugins.text:p0123456789ab:rules', value: '.*' }
    const every = { id: 'plugins.switch:p0123456789ab:every', value: true }
    const installed = [withRules('commands', 'requests.decide')]
    for (const tier of ['ask', 'full'] as const) {
      for (const change of [rules, every]) {
        const h = makeBotSettingsTools({ directAccess: true, tier, askDecision: 'keep', installed })
        const res = await h.tools.call(caller, CHANGE_SETTINGS, { changes: [change] })
        expect(h.askSpy, `${tier} ${change.id}`).toHaveBeenCalledTimes(1)
        expect(h.askSpy.mock.calls[0]![1].items).toMatchObject([
          {
            id: change.id,
            to: { value: change.value },
            warning: 'agentSettings.warning.pluginApprovalRules',
          },
        ])
        expect(h.setPluginSpy).not.toHaveBeenCalled()
        expect(h.recordedSpy).not.toHaveBeenCalled()
        expect(res.structuredContent).toMatchObject({ changed: false })
      }
    }

    const h = makeBotSettingsTools({ directAccess: true, installed })
    const agreed = await h.tools.call(caller, CHANGE_SETTINGS, { changes: [rules] })
    expect(agreed.structuredContent).toMatchObject({ changed: true })
    expect(h.setPluginSpy).toHaveBeenCalledWith('p0123456789ab', 'rules', '.*')

    const found = await h.tools.call(caller, FIND_SETTINGS, { query: 'Allow' })
    expect(JSON.stringify(found.structuredContent)).toContain('asks the user in a card')
  })

  it('changes the settings of any other plugin directly, one that may only refuse too', async () => {
    for (const permissions of [['commands'], ['requests.check']]) {
      const h = makeBotSettingsTools({ directAccess: true, installed: [withRules(...permissions)] })
      const res = await h.tools.call(caller, CHANGE_SETTINGS, {
        changes: [{ id: 'plugins.text:p0123456789ab:rules', value: '.*' }],
      })
      expect(h.askSpy, permissions[0]).not.toHaveBeenCalled()
      expect(h.setPluginSpy).toHaveBeenCalledWith('p0123456789ab', 'rules', '.*')
      expect(h.recordedSpy).toHaveBeenCalledTimes(1)
      expect(res.structuredContent).toMatchObject({ changed: true })
    }
    const ordinaryCard = makeBotSettingsTools({
      directAccess: false,
      askDecision: 'keep',
      installed: [withRules('requests.check')],
    })
    await ordinaryCard.tools.call(caller, CHANGE_SETTINGS, {
      changes: [{ id: 'plugins.text:p0123456789ab:rules', value: '.*' }],
    })
    expect(ordinaryCard.askSpy).toHaveBeenCalledTimes(1)
    expect(ordinaryCard.askSpy.mock.calls[0]![1].items[0]!.warning).toBeUndefined()
  })

  it('asks before changing remote.host-name in every mode and includes a warning', async () => {
    for (const tier of ['ask', 'full'] as const) {
      const h = makeBotSettingsTools({ directAccess: true, tier, askDecision: 'keep' })
      const res = await h.tools.call(caller, CHANGE_SETTINGS, {
        changes: [{ id: 'remote.host-name', value: 'Studio Mac' }],
      })
      expect(h.askSpy, tier).toHaveBeenCalledTimes(1)
      expect(h.askSpy.mock.calls[0]![1].items).toMatchObject([
        {
          id: 'remote.host-name',
          to: { value: 'Studio Mac' },
          warning: 'agentSettings.warning.hostName',
        },
      ])
      expect(h.applySpy).not.toHaveBeenCalled()
      expect(h.recordedSpy).not.toHaveBeenCalled()
      expect(res.structuredContent).toMatchObject({ changed: false })
    }
    const h = makeBotSettingsTools({ directAccess: true })
    const found = await h.tools.call(caller, FIND_SETTINGS, {})
    expect((found.structuredContent as { rows: unknown[] }).rows).toContainEqual(
      expect.objectContaining({ id: 'remote.host-name', change: 'asks' }),
    )
  })

  it('requires confirmation card for ordinary settings when directAccess is false', async () => {
    const h = makeBotSettingsTools({ directAccess: false, askDecision: 'keep' })
    const res = await h.tools.call(caller, CHANGE_SETTINGS, {
      changes: [{ id: 'general.session-titles', value: false }],
    })
    expect(h.askSpy).toHaveBeenCalledTimes(1)
    expect(h.applySpy).not.toHaveBeenCalled()
    expect(res.structuredContent).toMatchObject({ changed: false })
  })

  it('refuses change_settings from bot_work sessions without posting a settings card', async () => {
    const h = makeBotSettingsTools({ directAccess: true, isBotWork: true })
    const res = await h.tools.call({ sessionId: 'bot-work-1', project: '/repo' }, CHANGE_SETTINGS, {
      changes: [{ id: 'general.session-titles', value: false }],
    })
    expect(res.isError).toBe(true)
    expect(h.askSpy).not.toHaveBeenCalled()
    expect(h.applySpy).not.toHaveBeenCalled()
    const first = res.content[0]
    expect(first && 'text' in first ? first.text : '').toMatch(/main conversation/i)
  })

  it('asks for the entire batch when Full access includes an always-confirm setting', async () => {
    const h = makeBotSettingsTools({ directAccess: true, tier: 'full', askDecision: 'keep' })
    const res = await h.tools.call(caller, CHANGE_SETTINGS, {
      changes: [
        { id: 'general.session-titles', value: false },
        { id: 'general.agent-passwords', value: true },
      ],
    })
    expect(h.askSpy).toHaveBeenCalledTimes(1)
    expect(h.applySpy).not.toHaveBeenCalled()
    expect(h.recordedSpy).not.toHaveBeenCalled()
    expect(res.structuredContent).toMatchObject({ changed: false })
  })

  it('refuses high-risk settings in Full access Bot work without opening a card', async () => {
    const h = makeBotSettingsTools({ directAccess: false, tier: 'full', isBotWork: true })
    const res = await h.tools.call({ sessionId: 'bot-work-1', project: '/repo' }, CHANGE_SETTINGS, {
      changes: [
        { id: 'general.session-titles', value: false },
        { id: 'memory.defaultBackend', value: 'plugin:p0123456789ab:mem0' },
      ],
    })
    expect(res.isError).toBe(true)
    expect(h.askSpy).not.toHaveBeenCalled()
    expect(h.setMemorySpy).not.toHaveBeenCalled()
    expect(h.applySpy).not.toHaveBeenCalled()
    expect(h.recordedSpy).not.toHaveBeenCalled()
  })

  it('refuses ordinary settings in Full access Bot work without a card', async () => {
    const h = makeBotSettingsTools({ directAccess: false, tier: 'full', isBotWork: true })
    const res = await h.tools.call({ sessionId: 'bot-work-1', project: '/repo' }, CHANGE_SETTINGS, {
      changes: [{ id: 'general.session-titles', value: false }],
    })
    expect(res.isError).toBe(true)
    expect(h.askSpy).not.toHaveBeenCalled()
    expect(h.applySpy).not.toHaveBeenCalled()
  })
})

describe('SettingsTools for a plugin, which asks nobody', () => {
  const plugin = {
    sessionId: 'plugin-caller:1:p0123456789ab',
    project: '',
    external: { starterId: 'plugin:p0123456789ab', label: 'Digest', transport: 'plugin' as const },
  }

  function setup(cloud = true, ceiling: ModeRank = 3) {
    const applied: SettingsPatch[] = []
    const read = async (): Promise<SettingsSnapshot> => ({
      file: structuredClone({
        ...DEFAULT_SETTINGS,
        cloud: { ...DEFAULT_SETTINGS.cloud, enabled: cloud },
      }),
      facts: {},
      desktop: true,
    })
    const tools = new SettingsTools({
      platform: 'darwin',
      read,
      apply: async (patch) => {
        applied.push(patch)
        return read()
      },
      setPluginSetting: vi.fn(async () => {}),
      pluginCeiling: async (pluginId, agentId) =>
        pluginId === 'p0123456789ab' && agentId === 'claude-code' ? ceiling : 1,
      local: async () => ({
        agents: [{ id: 'claude-code', name: 'Claude Code', harnessId: 'claude-code' }],
        harnesses: [],
        modes: {
          'claude-code': [
            { value: 'default', name: 'Ask' },
            { value: 'auto', name: 'Auto' },
            { value: 'bypassPermissions', name: 'Full access' },
          ],
        },
        plugins: [],
        facts: {},
      }),
      directAccess: () => false,
      gate: () => 'allow',
      ask: () => {
        throw new Error('A plugin has no session to ask in')
      },
      recorded: () => null,
      settle: () => {},
      open: () => false,
      words: (key) => key,
      english: (key) => key,
    })
    const change = async (id: string, value: unknown) => {
      const result = await tools.call(plugin, CHANGE_SETTINGS, { changes: [{ id, value }] })
      const [content] = result.content
      return { failed: result.isError === true, text: content?.type === 'text' ? content.text : '' }
    }
    return { tools, applied, change }
  }

  it('refuses every row that is closed to plugins, with the reason, and changes nothing', async () => {
    const { change, applied } = setup()
    for (const [id, value] of [
      ['remote.remote', true],
      ['remote.direct', true],
      ['remote.discoverable', true],
      ['remote.relay', false],
      ['general.strict-permissions', false],
      ['browser.isolate-tabs', false],
      ['browser.confirm-links', false],
      ['computer-use.enabled', true],
      ['general.cloud', false],
      ['about.source', 'github'],
      ['appearance.trust-in-kettu-look', false],
    ] as const) {
      const { failed, text } = await change(id, value)
      expect(failed, id).toBe(true)
      expect(text, id).toContain('closed to plugins: it is the user’s own answer')
    }
    // The Marketplace's catalog, which says what is recalled, has a row while the cloud is off.
    const { text } = await setup(false).change('general.marketplace-catalog', false)
    expect(text).toContain('closed to plugins')
    // One closed row keeps the others of the call from changing.
    const both = await setup().tools.call(plugin, CHANGE_SETTINGS, {
      changes: [
        { id: 'general.session-titles', value: false },
        { id: 'remote.remote', value: true },
      ],
    })
    expect(both.isError).toBe(true)
    expect(applied).toEqual([])
  })

  it('applies an ordinary open row without a card, and refuses always-confirm rows', async () => {
    const { change, applied } = setup()
    for (const [id, value] of [
      ['agents.start-mode:claude-code', 'bypassPermissions'],
      ['agents.start-mode:claude-code', null],
      ['agents.start-mode:claude-code', 'auto'],
      ['agents.idle-compact', true],
    ] as const) {
      const { failed, text } = await change(id, value)
      expect(failed, id).toBe(true)
      expect(text, id).toContain('closed to plugins')
    }
    expect(applied).toEqual([])
    const { failed, text } = await change('general.session-titles', false)
    expect(failed).toBe(false)
    expect(text).not.toContain('thread')
    expect(applied).toEqual([{ general: { sessionTitles: false } }])
  })

  // Always-confirm rows require a user confirmation card in every mode, so plugins cannot change them.
  it('refuses start mode changes from a plugin regardless of its mode ceiling', async () => {
    const row = 'agents.start-mode:claude-code'
    for (const [ceiling, mode] of [
      [1, 'default'],
      [1, 'auto'],
      [3, 'auto'],
      [4, 'bypassPermissions'],
    ] as const) {
      const h = setup(true, ceiling)
      const { failed, text } = await h.change(row, mode)
      expect(failed, `${ceiling}:${mode}`).toBe(true)
      expect(text, `${ceiling}:${mode}`).toContain('closed to plugins')
      expect(h.applied).toEqual([])
    }
  })

  it('lists the closed and always-confirm rows as ones it cannot change, and only to a plugin', async () => {
    const { tools } = setup()
    type Found = { id: string; change: string; access: string; values?: { value: unknown }[] }
    const list = async (caller: Parameters<SettingsTools['call']>[0]) => {
      const { structuredContent } = await tools.call(caller, FIND_SETTINGS, {})
      return new Map((structuredContent as { rows: Found[] }).rows.map((row) => [row.id, row]))
    }
    const found = await list(plugin)
    expect(found.get('remote.remote')).toMatchObject({
      change: 'no',
      access: expect.stringContaining('closed to plugins'),
    })
    expect(found.get('general.session-titles')).toMatchObject({ change: 'yes' })
    expect(found.get('agents.start-mode:claude-code')).toMatchObject({
      change: 'no',
      access: expect.stringContaining('closed to plugins'),
    })
    const session = await list({ sessionId: 's1', project: '/project' })
    expect(session.get('remote.remote')).toMatchObject({ change: 'asks' })
    expect(session.get('agents.start-mode:claude-code')!.values).toHaveLength(4)
  })

  it('exposes Antigravity threshold auto-compact and idle-compact policy controls for change_settings', async () => {
    const applied: SettingsPatch[] = []
    let file = structuredClone(DEFAULT_SETTINGS)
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
        file = mergeSettings(file, patch)
        return snapshot()
      },
      setPluginSetting: vi.fn(async () => {}),
      local: async () => ({
        agents: [
          { id: 'antigravity', name: 'Google Antigravity', harnessId: 'antigravity' },
          { id: 'claude-code', name: 'Claude Code', harnessId: 'claude-code' },
        ],
        harnesses: [
          { id: 'antigravity', name: 'Google Antigravity' },
          { id: 'claude-code', name: 'Claude Code' },
        ],
        modes: {},
        plugins: [],
        facts: {},
      }),
      directAccess: () => true,
      ask: () => ({ entryId: 'ask-1', answer: Promise.resolve({ decision: 'change' }) }),
      recorded: () => 'rec-1',
      settle: () => {},
      open: () => true,
      words: (key) => key,
      english: (key) => key,
    })
    const caller = { sessionId: 's1', project: '/project' }
    const res = await tools.call(caller, CHANGE_SETTINGS, {
      changes: [
        { id: 'agents.antigravity-auto-compact:antigravity', value: 75 },
        { id: 'agents.idle-compact-min-percent', value: 70 },
        { id: 'agents.idle-compact-lead-minutes', value: 10 },
        { id: 'agents.idle-compact-short-cache', value: true },
      ],
    })
    expect(res.isError).toBeUndefined()
    expect(applied).toEqual([
      {
        agents: { antigravity: { autoCompactThreshold: 75 } },
        idleSessions: {
          compactMinPercent: 70,
          compactLeadMinutes: 10,
          compactShortCache: true,
        },
      },
    ])
    const offRes = await tools.call(caller, CHANGE_SETTINGS, {
      changes: [{ id: 'agents.antigravity-auto-compact:antigravity', value: false }],
    })
    expect(offRes.isError).toBeUndefined()
    expect(file.agents.antigravity?.autoCompactThreshold).toBeUndefined()
  })

  it('resolves sidebar-arrangement choices to strings', async () => {
    const readKey = (catalog: object) => (key: string) => {
      const value = key
        .split('.')
        .reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], catalog)
      if (value !== null && typeof value === 'object') {
        throw new Error(`key '${key}' returned an object instead of string.`)
      }
      return typeof value === 'string' ? value : key
    }
    expect(() => readKey(enSettings)('appearance.sidebarArrangement.byHost')).toThrow('object')
    expect(() => readKey(zhSettings)('appearance.sidebarArrangement.flat')).toThrow('object')
    for (const [catalog, expected] of [
      [enSettings, ['By computer', 'Flat']],
      [zhSettings, ['按电脑', '平铺']],
    ] as const) {
      const { tools } = makeTools({}, { words: readKey(catalog), english: readKey(enSettings) })
      const res = await tools.call({ sessionId: 's1', project: '/project' }, FIND_SETTINGS, {
        query: 'sidebar arrangement',
      })
      expect(res.isError).not.toBe(true)
      const { rows } = res.structuredContent as {
        rows: { id: string; valueText?: string; values?: { label: string }[] }[]
      }
      const row = rows.find((item) => item.id === 'appearance.sidebar-arrangement')
      expect(row?.valueText).toBe(expected[0])
      expect(row?.values?.map((option) => option.label)).toEqual(expected)
    }
  })
})
