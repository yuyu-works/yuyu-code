// What an agent goes through to write a plugin, with the real plugin host: start one, have it
// added, look at its view, break it, load it again and read why it does not work.

import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { EXTERNAL_MCP_CONN_PREFIX, EXTERNAL_MCP_STARTER } from '@shared/external-mcp'
import { pluginCallerId } from '@shared/plugin-caller'
import type { ExtensionTools } from '../../marketplace/extension-tools'
import { YUYU_PLUGIN_NAMESPACE } from '@shared/plugins'
import {
  inProcessLauncher,
  loadFakeAgent,
  startTestHost,
  type TestHost,
} from '../../testing/harness'

vi.setConfig({ testTimeout: 60_000 })

const hosts: TestHost[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
})

const textOf = (result: CallToolResult): string =>
  result.content.map((item) => (item.type === 'text' ? item.text : '')).join('\n')

it('starts a plugin, shows what its view answers and says what a change broke', async () => {
  const host = await startTestHost({ pluginHost: true })
  hosts.push(host)
  const window = host.connect()
  const session = await window.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: host.project,
  })
  await window.open(session.id)
  await window.untilStatus(session.id, 'ready')
  const { extensionTools } = host.host as unknown as { extensionTools: ExtensionTools }
  const call = (name: string, input: unknown): Promise<CallToolResult> =>
    extensionTools.call({ sessionId: session.id, project: host.project }, name, input)

  expect(textOf(await call('create_plugin', { path: 'first' }))).toContain('Wrote the plugin')
  const folder = path.join(host.project, 'first')
  // Its own test runs with the harness that was put beside it, every file of it included.
  const { stdout } = await promisify(execFile)(process.execPath, ['--test'], {
    cwd: folder,
    env: { PATH: process.env.PATH },
  })
  expect(stdout).toMatch(/pass 1\b/)
  const plan = await window.request('plugins.inspect', { source: { kind: 'local', path: folder } })
  expect(plan.contents.warnings).toEqual([])
  await window.request('plugins.install', { token: plan.token })

  const shown = await call('check_plugin', { plugin: 'first', view: 'sessions', action: 'open' })
  expect(shown.structuredContent).toMatchObject({
    state: 'ready',
    view: { ok: true, view: { rows: [] } },
    action: { ok: true, open: { view: 'sessions' } },
  })

  const file = path.join(folder, 'sh.kettu', 'main.js')
  const script = await readFile(file, 'utf8')
  await writeFile(file, `console.log('second version')\n${script}`)
  expect(textOf(await call('reload_plugin', { plugin: 'first' }))).toContain('second version')

  // What another caller than a session may do with the same plugin, through the same tools.
  for (const caller of [
    { sessionId: pluginCallerId('p1', 1), project: '' },
    {
      sessionId: `${EXTERNAL_MCP_CONN_PREFIX}1`,
      project: host.project,
      external: { starterId: EXTERNAL_MCP_STARTER, label: 'Client', transport: 'http' as const },
    },
  ]) {
    for (const [name, input] of [
      ['reload_plugin', {}],
      ['check_plugin', { view: 'sessions' }],
      ['check_plugin', { action: 'open' }],
    ] as const) {
      const none = await extensionTools.call(caller, name, { plugin: 'first', ...input })
      expect(none.isError, `${caller.sessionId} ${name}`).toBe(true)
    }
    const state = await extensionTools.call(caller, 'check_plugin', { plugin: 'first' })
    expect(state.structuredContent).toMatchObject({ state: 'ready' })
  }

  // A skill is the user's to agree to when it is new and when it changes, not when it is the same.
  const skill = path.join(folder, 'skills', 'review', 'SKILL.md')
  await mkdir(path.dirname(skill), { recursive: true })
  for (const text of ['Review.', 'Review twice.']) {
    await writeFile(skill, `---\nname: review\ndescription: Reviews.\n---\n${text}\n`)
    const asks = await call('reload_plugin', { plugin: 'first' })
    expect(asks.isError).toBe(true)
    expect(textOf(asks)).toContain('the skill review')
    const agreed = await window.request('plugins.inspect', {
      source: { kind: 'local', path: folder },
    })
    await window.request('plugins.install', { token: agreed.token })
    expect((await call('reload_plugin', { plugin: 'first' })).isError).toBeFalsy()
  }

  await writeFile(file, 'const = 1')
  expect(textOf(await call('reload_plugin', { plugin: 'first' }))).toContain('does not load')

  const manifest = path.join(folder, 'plugin.json')
  const grown = (await readFile(manifest, 'utf8')).replace(
    '"sessions.summary"',
    '"sessions.summary", "sessions.start"',
  )
  await writeFile(manifest, grown)
  const refused = await call('reload_plugin', { plugin: 'first' })
  expect(refused.isError).toBe(true)
  expect(textOf(refused)).toContain('sessions.start')
})

async function writePlugin(
  folder: string,
  manifest: Record<string, unknown>,
  script = 'export function activate() {}',
): Promise<void> {
  await mkdir(path.join(folder, 'sh.kettu'), { recursive: true })
  await writeFile(path.join(folder, 'plugin.json'), JSON.stringify(manifest, null, 2))
  await writeFile(path.join(folder, 'sh.kettu', 'main.js'), script)
}

async function openAuthoringHost(extraModes = '') {
  const launcher = extraModes
    ? inProcessLauncher(await loadFakeAgent(), { FAKE_AGENT_EXTRA_MODES: extraModes })
    : undefined
  const host = await startTestHost({
    isDesktopApp: true,
    appVersion: '1.0.0',
    pluginHost: true,
    ...(launcher ? { launcher } : {}),
  })
  hosts.push(host)
  const window = host.connect()
  const session = await window.request('sessions.create', {
    agentId: 'fake-agent',
    projectPath: host.project,
  })
  await window.open(session.id)
  await window.untilStatus(session.id, 'ready')
  const { extensionTools } = host.host as unknown as { extensionTools: ExtensionTools }
  const call = (name: string, input: unknown): Promise<CallToolResult> =>
    extensionTools.call({ sessionId: session.id, project: host.project }, name, input)
  return { host, window, session, call }
}

it('reaches the confirmation card when an agent proposes installing a plugin with process.run', async () => {
  const { host, window, session, call } = await openAuthoringHost()
  const folder = path.join(host.project, 'proc-plugin')
  await writePlugin(folder, {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: 'proc-plugin',
    version: '1.0.0',
    extensions: {
      'sh.kettu': {
        format: 1,
        api: 1,
        script: './sh.kettu/main.js',
        permissions: ['process.run'],
      },
    },
  })

  const pending = call('install_extension', { kind: 'plugin', source: folder })
  const card = await vi.waitFor(async () => {
    const found = (await host.host.sessions.snapshot(session.id)).entries.find(
      (entry) => entry.kind === 'extension_change' && entry.outcome === null,
    )
    if (!found || found.kind !== 'extension_change') {
      throw new Error('waiting for extension_change card')
    }
    return found
  })
  expect(card.install).toMatchObject({
    kind: 'plugin',
    name: 'proc-plugin',
    permissions: [{ permission: 'process.run', risk: 'high' }],
  })

  await window.request('market.answerExtensionChange', {
    sessionId: session.id,
    entryId: card.id,
    decision: 'confirm',
  })
  const result = await pending
  expect(result.isError, textOf(result)).toBeFalsy()
  const { plugins } = await window.request('plugins.list', undefined)
  expect(plugins).toMatchObject([
    { contents: { name: 'proc-plugin', permissions: ['process.run'] } },
  ])
})

it('refuses an agent proposal to install a platform 2 plugin without showing a card', async () => {
  const { host, window, session, call } = await openAuthoringHost()
  const folder = path.join(host.project, 'platform2-plugin')
  await writePlugin(folder, {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: 'platform2-plugin',
    version: '1.0.0',
    extensions: {
      'sh.kettu': { format: 1 },
      [YUYU_PLUGIN_NAMESPACE]: {
        platform: 2,
        app: '>=1.0.0',
        requires: ['yuyu.profiles@1'],
        permissions: ['yuyu.profiles.use'],
      },
    },
  })

  const result = await call('install_extension', { kind: 'plugin', source: folder })
  expect(result.isError).toBe(true)
  const refusal = textOf(result)
  expect(refusal).not.toContain('Update this client')
  expect(refusal).toContain('Marketplace install page')
  expect(refusal).toContain('Agents cannot install it')
  expect(refusal).toContain('ask the user to install it there')
  const cards = (await host.host.sessions.snapshot(session.id)).entries.filter(
    (entry) => entry.kind === 'extension_change',
  )
  expect(cards).toEqual([])
  const { plugins } = await window.request('plugins.list', undefined)
  expect(plugins).toEqual([])

  // An older client calling plugins.inspect without platform: 2 still gets the upgrade prompt.
  const legacyClientPlan = await window.request('plugins.inspect', {
    source: { kind: 'local', path: folder },
  })
  expect(legacyClientPlan.blocked).toBe('Update this client to review platform 2 permissions.')
})

it('refuses reloading a platform 2 plugin under Full access while still reloading legacy plugins', async () => {
  const { host, window, session, call } = await openAuthoringHost('bypassPermissions')
  const p2Folder = path.join(host.project, 'p2-high-plugin')
  await writePlugin(p2Folder, {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: 'p2-high-plugin',
    version: '1.0.0',
    extensions: {
      'sh.kettu': { format: 1, api: 1, script: './sh.kettu/main.js', permissions: ['tools'] },
      [YUYU_PLUGIN_NAMESPACE]: {
        platform: 2,
        app: '>=1.0.0',
        requires: ['yuyu.profiles@1'],
        permissions: ['yuyu.profiles.use'],
      },
    },
  })
  const initialP2 = await window.request('plugins.inspect', {
    source: { kind: 'local', path: p2Folder },
    platform: 2,
    shown: ['access'],
  })
  expect(initialP2.blocked).toBeNull()
  await window.request('plugins.install', { token: initialP2.token })

  const legacyFolder = path.join(host.project, 'legacy-high-plugin')
  await writePlugin(legacyFolder, {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: 'legacy-high-plugin',
    version: '1.0.0',
    extensions: {
      'sh.kettu': { format: 1, api: 1, script: './sh.kettu/main.js', permissions: ['tools'] },
    },
  })
  const initialLegacy = await window.request('plugins.inspect', {
    source: { kind: 'local', path: legacyFolder },
  })
  expect(initialLegacy.blocked).toBeNull()
  await window.request('plugins.install', { token: initialLegacy.token })

  // Bump both plugins to 1.1.0 with a high-risk permission.
  await writePlugin(p2Folder, {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: 'p2-high-plugin',
    version: '1.1.0',
    extensions: {
      'sh.kettu': {
        format: 1,
        api: 1,
        script: './sh.kettu/main.js',
        permissions: ['tools', 'process.run'],
      },
      [YUYU_PLUGIN_NAMESPACE]: {
        platform: 2,
        app: '>=1.0.0',
        requires: ['yuyu.profiles@1'],
        permissions: ['yuyu.profiles.use'],
      },
    },
  })
  await writePlugin(legacyFolder, {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: 'legacy-high-plugin',
    version: '1.1.0',
    extensions: {
      'sh.kettu': {
        format: 1,
        api: 1,
        script: './sh.kettu/main.js',
        permissions: ['tools', 'process.run'],
      },
    },
  })

  await window.request('sessions.setConfigOption', {
    sessionId: session.id,
    optionId: 'mode',
    value: 'bypassPermissions',
  })
  expect(host.host.sessions.isSessionFullAccess(session.id)).toBe(true)

  const refusedP2 = await call('reload_plugin', { plugin: 'p2-high-plugin' })
  expect(refusedP2.isError).toBe(true)
  const reloadRefusal = textOf(refusedP2)
  expect(reloadRefusal).not.toContain('Update this client')
  expect(reloadRefusal).toContain('Marketplace install page')
  expect(reloadRefusal).toContain('Agents cannot install or reload it')
  expect(reloadRefusal).toContain('reinstall it there')
  const cardsAfterP2 = (await host.host.sessions.snapshot(session.id)).entries.filter(
    (entry) => entry.kind === 'extension_change',
  )
  expect(cardsAfterP2).toEqual([])

  // A legacy plugin still reloads directly under Full access without showing a card.
  const reloadedLegacy = await call('reload_plugin', { plugin: 'legacy-high-plugin' })
  expect(reloadedLegacy.isError, textOf(reloadedLegacy)).toBeFalsy()
  const waitingCards = (await host.host.sessions.snapshot(session.id)).entries.filter(
    (entry) => entry.kind === 'extension_change' && entry.outcome === null,
  )
  expect(waitingCards).toEqual([])

  const { plugins } = await window.request('plugins.list', undefined)
  expect(plugins).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        contents: expect.objectContaining({
          name: 'p2-high-plugin',
          version: '1.0.0',
          permissions: ['tools'],
        }),
      }),
      expect.objectContaining({
        contents: expect.objectContaining({
          name: 'legacy-high-plugin',
          version: '1.1.0',
          permissions: ['tools', 'process.run'],
        }),
      }),
    ]),
  )
})
