import { describe, expect, it } from 'vitest'
import {
  authorizedHostsFromGrants,
  grantLevelForTarget,
  grantLevelOfScope,
  grantLevelRank,
  grantsFromAuthorizedHosts,
  highestGrantLevel,
  normalizeBotGrants,
} from '@shared/bot-grants'
import {
  BOT_GRANT_LEVELS,
  type BotAuthorizedHost,
  type BotChannelBinding,
  type BotChannelBindingPatch,
  type BotGrant,
  type BotGrantLevel,
} from '@shared/bots'
import type { PermissionScope } from '@shared/routines'
import { legacyScopeOf, legacyView } from './grants'
import { othersAskFirst, placesOfOlderEdit } from './older-grants'

const linux = () => 'linux' as const
const project = (path: string, level: BotGrantLevel, hostId: string | null = null): BotGrant => ({
  kind: 'project',
  hostId,
  path,
  level,
})
const folder = (path: string, level: BotGrantLevel, hostId: string | null = null): BotGrant => ({
  kind: 'folder',
  hostId,
  path,
  level,
})
const computer = (level: BotGrantLevel, hostId: string | null = null): BotGrant => ({
  kind: 'computer',
  hostId,
  level,
})
/** What a phone from before grants sends for a computer: it never writes `extraFolders`. */
const picks = (paths: string[], hostId: string | null = null): BotAuthorizedHost => ({
  hostId,
  projectMode: 'selected_projects',
  projects: paths.map((path) => ({ path })),
})
const all = (hostId: string | null = null): BotAuthorizedHost => ({
  hostId,
  projectMode: 'all_projects',
  projects: [],
})
const edited = (edit: Parameters<typeof placesOfOlderEdit>[0], current: BotGrant[]) =>
  normalizeBotGrants(placesOfOlderEdit(edit, current, linux))

describe('placesOfOlderEdit', () => {
  const mixed = [project('/a', 'read'), project('/b', 'commands'), project('/c', 'full')]

  it('keeps the level of every project that stays', () => {
    expect(edited({ authorizedHosts: [picks(['/a', '/b', '/c'])] }, mixed)).toEqual(mixed)
    expect(edited({ authorizedHosts: [picks(['/a', '/c'])] }, mixed)).toEqual([
      project('/a', 'read'),
      project('/c', 'full'),
    ])
  })

  it('gives a new project the level the client showed', () => {
    const edit = { authorizedHosts: [picks(['/a', '/new'])] }
    expect(edited(edit, mixed)).toEqual([project('/a', 'read'), project('/new', 'commands')])
    expect(edited(edit, [project('/a', 'read')])).toEqual([
      project('/a', 'read'),
      project('/new', 'read'),
    ])
  })

  it('reads the scope it showed, sent back, as no change', () => {
    for (const current of [mixed, [computer('write'), project('/b', 'full')], [computer('read')]]) {
      const { scope, ownerPermissionMode, authorizedHosts } = legacyView({
        grants: current,
      } as Parameters<typeof legacyView>[0])
      expect(edited({ scope }, current)).toEqual(current)
      expect(edited({ scope, ownerPermissionMode, authorizedHosts }, current)).toEqual(current)
    }
  })

  it('holds back the places above a lower level the user picked, and raises none', () => {
    const read = { scope: { level: 'read' as const, web: true } }
    expect(edited({ ...read, authorizedHosts: [picks(['/b', '/c'])] }, mixed)).toEqual([
      project('/b', 'read'),
      project('/c', 'read'),
    ])
    expect(edited({ scope: legacyScopeOf(mixed)!, ownerPermissionMode: null }, mixed)).toEqual([
      project('/a', 'read'),
      project('/b', 'commands'),
      project('/c', 'commands'),
    ])
  })

  it('gives every place a higher level the user picked', () => {
    const current = [project('/a', 'read'), project('/b', 'write')]
    expect(edited({ scope: { level: 'commands', web: true } }, current)).toEqual([
      project('/a', 'commands'),
      project('/b', 'commands'),
    ])
    expect(
      edited({ scope: legacyScopeOf(current)!, ownerPermissionMode: 'full-access' }, current),
    ).toEqual([project('/a', 'full'), project('/b', 'full')])
  })

  it('keeps folders the client does not know, and drops those it took out', () => {
    const current = [project('/a', 'write'), folder('/notes', 'read'), folder('/data', 'full')]
    expect(edited({ authorizedHosts: [picks(['/a'])] }, current)).toEqual(current)
    expect(edited({ authorizedHosts: [{ ...picks(['/a']), extraFolders: [] }] }, current)).toEqual([
      project('/a', 'write'),
    ])
    expect(
      edited(
        {
          authorizedHosts: [
            {
              ...picks(['/a']),
              extraFolders: [
                { path: '/notes', access: 'write' },
                { path: '/data', access: 'write' },
              ],
            },
          ],
        },
        current,
      ),
    ).toEqual([project('/a', 'write'), folder('/notes', 'commands'), folder('/data', 'full')])
  })

  it('lowers the folders it did not show with the rest, and never raises them', () => {
    const current = [project('/a', 'write'), folder('/notes', 'read'), folder('/data', 'write')]
    const at = (level: PermissionScope['level']) =>
      edited({ authorizedHosts: [picks(['/a'])], scope: { level, web: true } }, current)
    expect(at('read')).toEqual([
      project('/a', 'read'),
      folder('/notes', 'read'),
      folder('/data', 'read'),
    ])
    expect(at('commands')).toEqual([
      project('/a', 'commands'),
      folder('/notes', 'read'),
      folder('/data', 'write'),
    ])
  })

  it('drops a computer the user took off, but not one with folders alone', () => {
    const current = [
      project('/a', 'write'),
      project('/b', 'write', 'nas'),
      folder('/media', 'write', 'nas'),
      folder('/logs', 'read', 'server'),
    ]
    expect(edited({ authorizedHosts: [picks(['/a'])] }, current)).toEqual([
      project('/a', 'write'),
      folder('/logs', 'read', 'server'),
    ])
    const known = [{ ...picks(['/a']), extraFolders: [{ path: '/x', access: 'read' as const }] }]
    expect(edited({ authorizedHosts: known }, current)).toEqual([
      project('/a', 'write'),
      folder('/x', 'read'),
    ])
  })

  it('keeps a whole computer as it was, with the projects it has a level of its own for', () => {
    const current = [computer('read'), project('/b', 'commands'), computer('full', 'nas')]
    expect(edited({ authorizedHosts: [all(), all('nas')] }, current)).toEqual([
      computer('read'),
      computer('full', 'nas'),
      project('/b', 'commands'),
    ])
    expect(edited({ authorizedHosts: [picks(['/a', '/b']), all('nas')] }, current)).toEqual([
      project('/a', 'read'),
      project('/b', 'commands'),
      computer('full', 'nas'),
    ])
  })

  it('goes no further than the Bot did or the client showed', () => {
    const levels: (BotGrantLevel | null)[] = [null, ...BOT_GRANT_LEVELS]
    const rank = (level: BotGrantLevel | null) => (level === null ? -1 : grantLevelRank(level))
    const scopes = [undefined, 'read', 'edit', 'commands'] as const
    const modes = [undefined, null, 'full-access'] as const
    const lists = [undefined, [all()], [picks(['/a'])], [picks(['/a', '/b'])], [picks([])], []]
    for (const whole of levels) {
      for (const a of levels) {
        for (const data of levels) {
          const current = [
            ...(whole ? [computer(whole)] : []),
            ...(a ? [project('/a', a)] : []),
            ...(data ? [folder('/data', data)] : []),
          ]
          for (const authorizedHosts of lists) {
            for (const scope of scopes) {
              for (const mode of modes) {
                if (!authorizedHosts && !scope) continue
                const edit = {
                  ...(authorizedHosts ? { authorizedHosts } : {}),
                  ...(scope ? { scope: { level: scope, web: true } } : {}),
                  ...(mode === undefined ? {} : { ownerPermissionMode: mode }),
                }
                const next = edited(edit, current)
                const level =
                  mode === 'full-access'
                    ? 'full'
                    : grantLevelOfScope(scope ?? legacyScopeOf(current)?.level ?? 'edit')
                const higher = rank(level) > rank(highestGrantLevel(current))
                const wholeIsNew = authorizedHosts?.[0]?.projectMode === 'all_projects' && !whole
                // As it was before: one level for every place in the list.
                const before = normalizeBotGrants(
                  grantsFromAuthorizedHosts(
                    authorizedHosts ?? authorizedHostsFromGrants(current),
                    level,
                  ),
                )
                for (const [path, source] of [
                  ['/a', 'project'],
                  ['/b', 'project'],
                  ['/data', 'extra_folder'],
                ] as const) {
                  const at = (grants: BotGrant[]) =>
                    rank(grantLevelForTarget(grants, [], { hostId: null, path, source }, 'linux'))
                  const had = at(current)
                  const most = had < 0 || higher || wholeIsNew ? Math.max(had, at(before)) : had
                  expect(at(next), JSON.stringify({ current, edit, path })).toBeLessThanOrEqual(
                    most,
                  )
                }
              }
            }
          }
        }
      }
    }
  })
})

describe('raising a channel from reading on a phone', () => {
  const reading: BotChannelBinding = {
    enabled: true,
    maxLevel: 'read',
    replyMode: 'auto',
    access: { owner: 'ask', maintainer: 'act', member: 'ask', guest: 'ignore' },
    chatAccess: { 'group-1': { owner: 'act', maintainer: 'act' }, 'group-2': { guest: 'ask' } },
  }

  it('lets nobody but the owner act again without asking', () => {
    expect(othersAskFirst(reading, { maxLevel: 'commands' })).toEqual({
      ...reading,
      access: { owner: 'ask', maintainer: 'ask', member: 'ask', guest: 'ignore' },
      chatAccess: { 'group-1': { owner: 'act', maintainer: 'ask' }, 'group-2': { guest: 'ask' } },
    })
  })

  it.each([
    ['another setting', reading, { replyMode: 'review_first' }],
    ['reading again', reading, { maxLevel: 'read' }],
    [
      'a level it did not have before',
      { ...reading, maxLevel: undefined },
      { maxLevel: 'commands' },
    ],
    [
      'a level that already changed things',
      { ...reading, maxLevel: 'write' },
      { maxLevel: 'full' },
    ],
    ['the roles as well', reading, { maxLevel: 'full', access: { maintainer: 'act' } }],
    ['an entry from before roles', { enabled: true, maxLevel: 'read' }, { maxLevel: 'full' }],
  ] satisfies [string, BotChannelBinding, BotChannelBindingPatch][])(
    'leaves everyone as they were for %s',
    (_name, binding, patch) => {
      expect(othersAskFirst(binding, patch)).toEqual(binding)
    },
  )
})
