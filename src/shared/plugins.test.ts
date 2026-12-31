import { describe, expect, it } from 'vitest'
import en from './locales/en/marketplace.json'
import zh from './locales/zh-CN/marketplace.json'
import {
  PLUGIN_PERMISSIONS,
  describePermission,
  hasPermission,
  isPluginPermission,
  sameConsent,
  sameInspectedPackage,
  type PluginContents,
  type PluginPlan,
} from './plugins'

function text(catalog: unknown, key: string): string | undefined {
  let at = catalog as Record<string, unknown> | string | undefined
  for (const part of key.split('.')) {
    at = typeof at === 'object' ? (at[part] as typeof at) : undefined
  }
  return typeof at === 'string' ? at : undefined
}

describe('describing a permission', () => {
  it('has a name and a description in English and Chinese for every permission', () => {
    const permissions = [...PLUGIN_PERMISSIONS, 'network:api.example.com', 'network:*.example.org']
    for (const permission of permissions) {
      const info = describePermission(permission)!
      expect(info, permission).not.toBeNull()
      for (const catalog of [en, zh]) {
        for (const key of [info.nameKey, info.descriptionKey]) {
          expect(text(catalog, key), `${permission} ${key}`).toBeTruthy()
        }
      }
    }
  })

  it('describes desktop platform permissions without accepting them in v1', () => {
    for (const [permission, risk] of [
      ['yuyu.profiles.use', 'high'],
      ['yuyu.files.pick', 'caution'],
      ['yuyu.jobs.submit', 'high'],
    ] as const) {
      expect(isPluginPermission(permission)).toBe(false)
      const info = describePermission(permission)
      expect(info).toMatchObject({ permission, risk })
      for (const catalog of [en, zh]) {
        expect(text(catalog, info!.nameKey)).toBeTruthy()
        expect(text(catalog, info!.descriptionKey)).toBeTruthy()
      }
    }
    expect(describePermission('yuyu.media.export')).toBeNull()
    expect(describePermission('yuyu.unknown')).toBeNull()
  })

  it('rates the permissions that read a conversation, answer a request or start a session high', () => {
    for (const permission of ['sessions.content', 'requests.answer', 'sessions.start']) {
      expect(describePermission(permission)!.risk).toBe('high')
    }
    expect(describePermission('sessions.summary')!.risk).toBe('normal')
  })

  it('describes remote.hosts, remote.stream and remote.forward with expected risks and keys', () => {
    expect(isPluginPermission('remote.hosts')).toBe(true)
    expect(isPluginPermission('remote.stream')).toBe(true)
    expect(isPluginPermission('remote.forward')).toBe(true)

    expect(describePermission('remote.hosts')).toEqual({
      permission: 'remote.hosts',
      risk: 'normal',
      nameKey: 'plugin.permission.remoteHosts.name',
      descriptionKey: 'plugin.permission.remoteHosts.description',
      params: {},
    })
    expect(describePermission('remote.stream')).toEqual({
      permission: 'remote.stream',
      risk: 'high',
      nameKey: 'plugin.permission.remoteStream.name',
      descriptionKey: 'plugin.permission.remoteStream.description',
      params: {},
    })
    expect(describePermission('remote.forward')).toEqual({
      permission: 'remote.forward',
      risk: 'high',
      nameKey: 'plugin.permission.remoteForward.name',
      descriptionKey: 'plugin.permission.remoteForward.description',
      params: {},
    })
  })

  it('describes usage.read as a normal-risk read-only permission with expected locale keys', () => {
    expect(isPluginPermission('usage.read')).toBe(true)
    expect(describePermission('usage.read')).toEqual({
      permission: 'usage.read',
      risk: 'normal',
      nameKey: 'plugin.permission.usageRead.name',
      descriptionKey: 'plugin.permission.usageRead.description',
      params: {},
    })
  })

  it('describes projects.add as a caution-risk confirmation-gated permission with expected locale keys', () => {
    expect(isPluginPermission('projects.add')).toBe(true)
    expect(describePermission('projects.add')).toEqual({
      permission: 'projects.add',
      risk: 'caution',
      nameKey: 'plugin.permission.projectsAdd.name',
      descriptionKey: 'plugin.permission.projectsAdd.description',
      params: {},
    })
  })

  it('names the domain of a network permission as declared, a wildcard with its star', () => {
    expect(describePermission('network:api.example.com')!.params).toEqual({
      domain: 'api.example.com',
    })
    expect(describePermission('network:*.example.org')!).toMatchObject({
      params: { domain: '*.example.org' },
      nameKey: 'plugin.permission.networkSubdomains.name',
    })
  })

  it('tells a wildcard permission from the plain one of its base domain', () => {
    const plain = describePermission('network:example.org')!
    const wildcard = describePermission('network:*.example.org')!
    expect(wildcard.params.domain).not.toBe(plain.params.domain)
  })

  it('says nothing of a permission a plugin may not declare', () => {
    for (const permission of ['shell.run', 'network:', 'network:localhost', 'network:*.com.', '']) {
      expect(isPluginPermission(permission), permission).toBe(false)
      expect(describePermission(permission), permission).toBeNull()
    }
  })
})

describe('a permission that was split', () => {
  it('still grants all it stood for, and the new ones grant only themselves', () => {
    const includes = { files: ['files.read', 'files.write'] }
    expect(hasPermission(['files'], 'files.write', includes)).toBe(true)
    expect(hasPermission(['files'], 'files', includes)).toBe(true)
    expect(hasPermission(['files.read'], 'files.write', includes)).toBe(false)
    expect(hasPermission(['files.read', 'files.write'], 'files', includes)).toBe(false)
    expect(hasPermission(['constructor', '__proto__'], 'files.read', includes)).toBe(false)
  })

  it('has not happened yet, so each permission grants itself alone', () => {
    for (const one of PLUGIN_PERMISSIONS) {
      expect(PLUGIN_PERMISSIONS.filter((other) => hasPermission([one], other))).toEqual([one])
    }
  })
})

describe('comparing the consent of two plans', () => {
  const contents = {
    name: 'demo',
    version: '1.2.0',
    script: { entry: 'main.js', api: 1 },
    permissions: ['sessions.summary', 'network:api.example.com'],
    events: ['session.start'],
    servers: [{ name: 'files', type: 'stdio', runs: 'node server.js' }],
    tools: [],
    hooks: false,
  } as unknown as PluginContents
  const plan = (overrides: Partial<PluginContents> = {}): PluginPlan => ({
    token: 't',
    source: { kind: 'kettu', id: 'demo' },
    contents: { ...contents, ...overrides },
    replaces: null,
    blocked: null,
  })

  it('renews expired plugin consent only for identical packages, dependencies and risks', () => {
    const inspected = (token: string, digest?: string): PluginPlan => ({
      ...plan(),
      digest: 'root',
      token,
      requires: [
        {
          plugin: 'helper',
          state: 'missing',
          title: null,
          pluginId: null,
          plan: { ...plan(), token: token + '-helper', digest },
        },
      ],
    })
    const before = inspected('old', 'original')
    const after = inspected('new', 'original')
    expect(sameInspectedPackage(before, after)).toBe(true)
    expect(sameInspectedPackage(before, inspected('new', 'changed'))).toBe(false)
    expect(sameInspectedPackage(before, inspected('new'))).toBe(false)
    expect(sameInspectedPackage(plan(), plan())).toBe(false)
    after.recall = { id: 'r', reason: { en: 'risk', 'zh-CN': 'risk' }, recalledAt: 1 }
    expect(sameInspectedPackage(before, after)).toBe(false)
  })

  it('treats the same package read on two computers as one consent, whatever its list order', () => {
    expect(
      sameConsent(
        plan(),
        plan({
          permissions: ['network:api.example.com', 'sessions.summary'],
          events: ['session.start'],
        }),
      ),
    ).toBe(true)
  })

  it('does not carry a consent over to a package that asks for more or runs something else', () => {
    expect(
      sameConsent(plan(), plan({ permissions: [...contents.permissions, 'sessions.content'] })),
    ).toBe(false)
    expect(sameConsent(plan(), plan({ version: '1.3.0' }))).toBe(false)
    const allows = [
      { item: 'skill', name: 'a', kind: 'tool', what: 'Bash', high: true },
    ] satisfies PluginContents['allows']
    expect(sameConsent(plan(), plan({ allows }))).toBe(false)
    expect(sameConsent(plan(), plan({ allows: [] }))).toBe(true)
    expect(
      sameConsent(
        plan(),
        plan({ servers: [{ name: 'files', type: 'stdio', runs: 'node other.js' }] }),
      ),
    ).toBe(false)
    expect(sameConsent(plan(), plan({ script: { entry: 'main.js', api: 2 } }))).toBe(false)
  })
})
