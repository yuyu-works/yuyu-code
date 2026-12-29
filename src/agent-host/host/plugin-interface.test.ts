import { expect, it, vi } from 'vitest'
import { PluginSessionInfos } from '../plugin-runtime/session-info'
import type { PluginViews } from '../plugin-runtime/views'
import type { PluginHostParts } from './plugin-domains'
import { PluginInterface } from './plugin-interface'

it('tells an action of a session only as sessions.get would', async () => {
  const summary = { id: 's1', title: 'Plan', projectPath: '/home/mira/app', archivedAt: null }
  const permissions = ['sessions.summary']
  const parts = {
    plugins: {
      slots: () => [{ slot: 'message.action', id: 'act', title: { en: 'Act' } }],
      views: () => [],
      permissionsOf: () => permissions,
    },
    // A Bot's private work, say, is a session of the host that plugins are not told of.
    sessions: {
      has: () => true,
      summary: () => summary,
      pluginSessions: { get: (id: string) => (id === 's1' ? summary : null) },
    },
    sessionInfos: new PluginSessionInfos({
      refs: { of: async () => [{ projectKey: 'k', projectName: 'app' }] },
      mode: () => null,
    }),
    hub: { isUserPort: () => true },
    settings: { locale: 'en' },
    log: () => {},
  } as unknown as PluginHostParts
  const ask = vi.fn<PluginViews['ask']>(async () => ({
    ok: true,
    reply: { answers: [null], errors: [] },
  }))
  const ui = new PluginInterface(() => parts, { ask } as unknown as PluginViews)
  const session = async (sessionId: string) => {
    const subject = { kind: 'text', text: 'hi' } as const
    await ui.run({ pluginId: 'p', entryId: 'act', subject, sessionId }, 'window')
    return (ask.mock.calls.at(-1)?.[3] as { session?: Record<string, unknown> }).session
  }

  expect(await session('s1')).toMatchObject({ id: 's1', projectKey: 'k' })
  expect(await session('s1')).not.toHaveProperty('projectPath')
  expect(await session('private')).toBeUndefined()
  permissions.push('projects.paths')
  expect(await session('s1')).toMatchObject({ projectPath: '/home/mira/app' })
})

function draftActions() {
  const permissions: string[] = []
  let localWindow = true
  let onLookup = (): void => {}
  const parts = {
    plugins: {
      slots: () => [
        { slot: 'composer.action', id: 'draft', title: { en: 'Insert' } },
        { slot: 'menu.item', id: 'menu', title: { en: 'Insert' }, when: { in: ['composer'] } },
      ],
      views: () => [],
      permissionsOf: () => permissions,
    },
    projects: {
      find: (folder: string) =>
        folder === '/home/mira/app' || folder === '/home/mira/app-extra'
          ? { path: '/home/mira/app' }
          : undefined,
    },
    projectRefs: {
      one: async (folder: string) => {
        onLookup()
        return { projectKey: folder === '/home/mira/app' ? 'proj-1' : null, projectName: 'App' }
      },
    },
    hub: { isUserPort: () => true, windowOf: () => (localWindow ? 1 : null) },
    settings: { locale: 'en' },
    log: () => {},
  } as unknown as PluginHostParts
  const ask = vi.fn<PluginViews['ask']>(async () => ({
    ok: true,
    reply: { answers: [null], errors: [] },
  }))
  const ui = new PluginInterface(() => parts, { ask } as unknown as PluginViews)
  const run = async (projectPath?: string, entryId = 'draft') => {
    ask.mockClear()
    const subject = {
      kind: 'draft',
      text: 'hello',
      ...(projectPath ? { projectPath } : {}),
    } as const
    await ui.run({ pluginId: 'p', entryId, subject }, 'window')
    return ask.mock.calls.at(-1)?.[3] as { project?: Record<string, unknown> }
  }

  return {
    permissions,
    ask,
    run,
    close: () => {
      localWindow = false
    },
    onLookup: (fn: () => void) => {
      onLookup = fn
    },
  }
}

it('shares draft project names and keys with a session summary reader in the composer menu', async () => {
  const { permissions, run } = draftActions()
  const folder = '/home/mira/app'
  const plain = { slot: 'menu.item', id: 'menu', locale: 'en', in: 'composer', text: 'hello' }
  expect(await run(folder, 'menu')).toEqual(plain)
  permissions.push('sessions.summary')
  expect(await run(folder, 'menu')).toEqual({
    ...plain,
    project: { projectKey: 'proj-1', projectName: 'App' },
  })
})

it('tells a New session composer action the chosen project by permission (#10951)', async () => {
  const { permissions, run, ask, close, onLookup } = draftActions()
  // No permissions or projects.paths alone: neither project nor projectPath is exposed.
  expect((await run('/home/mira/app')).project).toBeUndefined()
  permissions.push('projects.paths')
  expect((await run('/home/mira/app')).project).toBeUndefined()

  // workspace.read without projects.paths: projectKey + projectName only.
  permissions.splice(0, permissions.length, 'workspace.read')
  expect((await run('/home/mira/app')).project).toEqual({
    projectKey: 'proj-1',
    projectName: 'App',
  })
  // Additional folder of the same project resolves to the project itself.
  expect((await run('/home/mira/app-extra')).project).toEqual({
    projectKey: 'proj-1',
    projectName: 'App',
  })

  // workspace.read + projects.paths: adds canonical projectPath.
  permissions.push('projects.paths')
  expect((await run('/home/mira/app-extra')).project).toEqual({
    projectKey: 'proj-1',
    projectName: 'App',
    projectPath: '/home/mira/app',
  })

  permissions.splice(0, permissions.length, 'sessions.summary')
  expect((await run('/home/mira/app')).project).toEqual({
    projectKey: 'proj-1',
    projectName: 'App',
  })
  permissions.push('projects.paths')
  expect((await run('/home/mira/app')).project).toEqual({
    projectKey: 'proj-1',
    projectName: 'App',
    projectPath: '/home/mira/app',
  })

  // No project chosen or unregistered path: no project field.
  expect((await run()).project).toBeUndefined()
  expect((await run('/home/mira/unregistered')).project).toBeUndefined()

  // A lookup in progress must not use permissions revoked before the plugin is called.
  onLookup(() => {
    permissions.splice(0, permissions.length, 'workspace.read')
  })
  await run('/home/mira/app')
  expect(ask).not.toHaveBeenCalled()
  close()
  expect((await run('/home/mira/app')).project).toBeUndefined()
})
