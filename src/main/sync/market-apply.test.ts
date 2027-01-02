import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { carriesTool } from '@shared/bot-tools'
import type { MarketServer, MarketSkill } from '@shared/marketplace'
import { SettingsStore } from '../settings'
import { FakeSyncGateway } from './fake-gateway'
import { applySyncedSkillRefUpserts } from './market-apply'
import { SyncBackupStore } from './merge'
import { exportPortableWorkspace, localOriginals, type ExportedSyncItems } from './provider'
import { device, removeDevices, sealWith, service } from './test-devices'

afterEach(removeDevices)

const skill: MarketSkill = {
  id: 'github:owner/repo',
  name: 'pdf',
  description: 'Before.',
  source: 'github',
  origin: 'https://github.com/owner/repo',
  version: '1',
  agents: 'all',
  on: true,
}

it("keeps the projects a skill goes to on this device as another device's change comes in", () => {
  const kept: MarketSkill = {
    ...skill,
    projects: { mode: 'except', paths: ['/work/app'] },
  }
  const list = [kept]
  const { projects, ...synced } = { ...kept, description: 'After.', version: '2' }
  applySyncedSkillRefUpserts({
    upserts: [
      {
        itemId: `ref:${kept.id}`,
        item: { ...synced, kind: 'ref', source: 'github', agents: 'all' },
      },
    ],
    ensureList: () => list,
    outcomes: [],
  })
  expect(list).toEqual([{ ...synced, projects }])
})

it.each(['deleted', 'changed', 'cleared'])(
  'restores local project choices from a snapshot only for missing entries (%s)',
  async (edit) => {
    const local = await device()
    const { dir, settings, adapter } = local
    const server: MarketServer = {
      id: 'manual:00000000-0000-4000-8000-000000000001',
      name: 'notes',
      title: 'Notes',
      source: 'manual',
      version: null,
      spec: { type: 'stdio', command: 'notes', args: [], env: [] },
      agents: 'all',
      on: true,
    }
    const a = join(dir, 'a')
    const b = join(dir, 'b')
    const projects = { mode: 'only' as const, paths: [a] }
    settings.update({
      marketplace: { skills: [{ ...skill, projects }], mcp: [{ ...server, projects }] },
    })
    await settings.flush()
    const input = await adapter.readLocalInput()
    const portable = exportPortableWorkspace(input)
    expect(portable.skills[`ref:${skill.id}`]).not.toHaveProperty('projects')
    expect(JSON.stringify(portable)).not.toContain(JSON.stringify(a))
    const backups = new SyncBackupStore<ExportedSyncItems>(
      join(dir, 'sync/acc/backups'),
      sealWith(local.keys),
    )
    const { id } = await backups.createBackup({
      reason: 'before sync',
      domains: ['skills', 'mcp'],
      itemCount: 2,
      state: { ...portable, originals: localOriginals(input) },
    })

    const current = edit === 'cleared' ? undefined : { mode: 'only' as const, paths: [b] }
    settings.update({
      marketplace: {
        skillsEdit:
          edit === 'deleted'
            ? { remove: [skill.id] }
            : { put: [{ ...skill, on: false, projects: current }] },
        mcp: edit === 'deleted' ? [] : [{ ...server, on: false, projects: current }],
      },
    })
    await settings.flush()
    const sync = service(local, new FakeSyncGateway(), { id: 'acc' })
    try {
      await sync.restoreSnapshot(id)
    } finally {
      sync.stop()
    }
    const { skills, mcp } = (await SettingsStore.load(dir)).get().marketplace
    const expected = edit === 'deleted' ? projects : current
    expect(skills).toEqual([{ ...skill, projects: expected }])
    expect(mcp).toEqual([{ ...server, projects: expected }])
    expect(carriesTool('skill', skills[0]!, null, 'claude-code', b)).toBe(edit !== 'deleted')
  },
)

it('restores the projects of a deleted custom skill without exporting the paths', async () => {
  const custom = {
    id: 'local:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    name: 'notes',
    description: 'Notes',
    agents: 'all' as const,
    on: true,
  }
  const files = [{ relativePath: 'SKILL.md', content: '# Notes' }]
  const { dir, settings, adapter } = await device({
    agentHost: {
      readSnapshot: async () => ({
        customSkills: [{ ...custom, files }],
        plugins: [],
        botPersonas: [],
        routines: [],
        modelProviders: [],
        unavailableScopes: [],
        warnings: [],
      }),
      applyChanges: async ({ customSkillUpserts = [] }) => ({
        appliedCustomSkills: customSkillUpserts.map((item) => ({
          ...item,
          originalId: item.id,
          managedDir: join(dir, 'restored'),
        })),
        warnings: [],
      }),
    },
  })
  const projects = { mode: 'except' as const, paths: [join(dir, 'private')] }
  const entry = { ...custom, source: 'local', version: null, origin: join(dir, 'old'), projects }
  settings.update({ marketplace: { skills: [entry] } })
  const input = await adapter.readLocalInput()
  const originals = localOriginals(input)
  const portable = exportPortableWorkspace(input)
  const itemId = `custom:${custom.id}`
  const value = portable.skills[itemId]
  expect(value).toEqual({ ...custom, kind: 'custom', files })
  expect(JSON.stringify(portable)).not.toContain(JSON.stringify(projects.paths[0]))

  settings.update({ marketplace: { skills: [] } })
  await settings.flush()
  await adapter.applyRemoteChanges(
    { settings: {}, upserts: [{ domain: 'skills', itemId, value, replaces: true }], deletes: [] },
    { originals },
  )
  expect(settings.get().marketplace.skills).toEqual([{ ...entry, origin: join(dir, 'restored') }])
})

it('bounds deleted project choices and excludes them from snapshots', async () => {
  const { dir, settings, adapter } = await device()
  const folder = join(dir, 'private-project')
  const projects = { mode: 'except' as const, paths: [folder] }
  const skills = Array.from({ length: 201 }, (_, i) => ({
    ...skill,
    id: `github:owner/repo/skill-${i}`,
    name: `skill-${i}`,
  }))
  settings.update({ marketplace: { skills: skills.map((item) => ({ ...item, projects })) } })
  settings.update({ marketplace: { skills: [] } }, { synced: true })
  await settings.flush()
  const input = await adapter.readLocalInput()
  for (const value of [settings.get(), exportPortableWorkspace(input), localOriginals(input)]) {
    expect(JSON.stringify(value)).not.toContain(JSON.stringify(folder))
  }
  const reopened = await SettingsStore.load(dir)
  const moved = join(dir, 'new-location')
  reopened.followMoves(
    [{ id: '1', from: folder, to: moved, at: 1 }],
    process.platform as 'darwin' | 'win32' | 'linux',
  )
  // A later unrestricted removal must not displace another restriction.
  reopened.update({ marketplace: { skills: [skill] } })
  reopened.update({ marketplace: { skills: [] } }, { synced: true })
  await reopened.flush()
  const again = await SettingsStore.load(dir)
  const restored = again.update({ marketplace: { skills } }, { synced: true }).marketplace.skills
  expect(restored[0]?.projects).toBeUndefined()
  expect(restored.slice(1).map((s) => s.projects)).toEqual(
    Array.from({ length: 200 }, () => ({ mode: 'except', paths: [moved] })),
  )
  await again.flush()
})

it('prefers an explicit choice of all projects to an older local snapshot', async () => {
  const { dir, settings, adapter } = await device()
  const projects = { mode: 'only' as const, paths: [join(dir, 'first')] }
  settings.update({ marketplace: { skills: [{ ...skill, projects }] } })
  const previous = await adapter.readLocalInput()
  const originals = localOriginals(previous)
  const itemId = `ref:${skill.id}`
  const value = exportPortableWorkspace(previous).skills[itemId]
  settings.update({ marketplace: { skillsEdit: { put: [skill] } } })
  await adapter.applyRemoteChanges({
    settings: {},
    upserts: [],
    deletes: [{ domain: 'skills', itemId }],
  })
  await adapter.applyRemoteChanges(
    { settings: {}, upserts: [{ domain: 'skills', itemId, value, replaces: true }], deletes: [] },
    { originals },
  )
  expect((await SettingsStore.load(dir)).get().marketplace.skills).toEqual([skill])
})

it('keeps a local choice saved by another settings writer before the deletion lands', async () => {
  const { dir, settings, adapter } = await device()
  const projects = { mode: 'only' as const, paths: [join(dir, 'latest')] }
  settings.update({ marketplace: { skills: [skill] } })
  await settings.flush()
  await SettingsStore.updateOnDisk(dir, {
    marketplace: { skillsEdit: { put: [{ ...skill, projects }] } },
  })
  await adapter.applyRemoteChanges({
    settings: {},
    upserts: [],
    deletes: [{ domain: 'skills', itemId: `ref:${skill.id}` }],
  })
  const reopened = await SettingsStore.load(dir)
  expect(reopened.get().marketplace.skills).toEqual([])
  reopened.update({ marketplace: { skills: [skill] } }, { synced: true })
  expect(reopened.get().marketplace.skills[0]?.projects).toEqual(projects)
  await reopened.flush()
})
