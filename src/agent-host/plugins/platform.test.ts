import { describe, expect, it } from 'vitest'
import { YUYU_PLUGIN_NAMESPACE } from '@shared/plugins'
import { parseManifest } from './manifest'
import { getPlatformIssues, parseStoredPlatform } from './platform'

const versions = { kettu: '0.1.83', app: '0.3.0' }
const script = { format: 1, script: './sh.kettu/main.js', api: 1 }
const base = { platform: 2, app: '>=0.3.0', requires: ['yuyu.manifest@1'] }
const secret = { key: 'token', type: 'secret', title: 'API key', access: 'inject', sync: false }
const profile = {
  id: 'images',
  kind: 'endpoint',
  auth: 'bearer',
  secret,
  downloadDomains: ['images.example.com'],
  operations: [
    {
      id: 'create',
      method: 'POST',
      path: 'images/generations',
      body: 'json',
      parameters: { prompt: { from: 'request.prompt', maxLength: 8000 } },
      result: { kind: 'json', each: 'data[]', firstOf: [{ field: 'url', as: 'url' }] },
    },
  ],
}
const pages = [{ id: 'studio', title: { en: 'Images' } }]
const tool = {
  name: 'draw',
  description: 'Draw an image.',
  page: 'studio',
  input: { prompt: { type: 'string' }, refs: { type: 'media[]', maxItems: 2 } },
}

function pack(
  extension: Record<string, unknown>,
  kettu: Record<string, unknown> = script,
  top: Record<string, unknown> = {},
) {
  return JSON.stringify({
    $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
    name: 'sample',
    ...top,
    extensions: { 'sh.kettu': kettu, [YUYU_PLUGIN_NAMESPACE]: extension },
  })
}

describe('Yuyu platform negotiation', () => {
  it('allows required profile access only on hosts with the desktop bridge', () => {
    const text = pack({ ...base, profiles: [profile], requires: ['yuyu.profiles@1'] })
    const entry = parseManifest(text, versions, true).platform!
    expect(getPlatformIssues(entry, versions.app, true)).toEqual([])
    expect(getPlatformIssues(entry, versions.app, false)).toContain('Requires yuyu.profiles@1.')
    expect(() => parseManifest(text, versions)).toThrow(/yuyu\.profiles@1/)
    expect(parseManifest(text, { ...versions, profiles: true }).platform).toEqual(entry)
  })

  it('offers images only on hosts with a window, and holds back what no host does yet', () => {
    const asking = (permission: string) =>
      parseManifest(
        pack({
          ...base,
          requires: ['yuyu.files@1', 'yuyu.media@1'],
          permissions: [permission],
        }),
        versions,
        true,
      ).platform!
    const picks = asking('yuyu.files.pick')
    expect(getPlatformIssues(picks, versions.app, true)).toEqual([])
    expect(getPlatformIssues(picks, versions.app, false)).toEqual([
      'Requires yuyu.files@1.',
      'Requires yuyu.media@1.',
    ])
    for (const planned of ['yuyu.library', 'yuyu.media.export']) {
      const issues = getPlatformIssues(asking(planned), versions.app, true)
      expect(issues).toEqual([`Requires ${planned}.`])
    }
  })

  it('does not infer platform access from the script API or grant optional permissions', () => {
    expect(parseManifest(pack({ app: '*' }), versions)).not.toHaveProperty('platform')
    const manifest = parseManifest(
      pack({
        ...base,
        optional: ['yuyu.pages@1', 'yuyu.future@9'],
        optionalPermissions: ['usage.read', 'yuyu.future'],
        pages,
      }),
      versions,
    )
    expect(manifest.kettu?.permissions).toEqual([])
    expect(manifest.platform?.optionalPermissions).toEqual(['usage.read', 'yuyu.future'])
    expect(parseStoredPlatform(manifest.platform)).toEqual(manifest.platform)
  })

  it('shows all compatibility gaps in preview and still refuses installation', () => {
    const future = pack({ ...base, app: '>=0.9.0', platform: 3, requires: ['yuyu.pages@2'] })
    const preview = parseManifest(future, versions, true).platform!
    expect(getPlatformIssues(preview, versions.app).join(' ')).toMatch(/0\.9\.0.*3.*yuyu\.pages@2/)
    expect(() => parseManifest(future, versions)).toThrow()
    expect(() => parseManifest(pack({ ...base, platform: 3 }), versions)).toThrow()
    expect(() => parseManifest(pack({ ...base, app: '<0.2.0' }), versions)).toThrow()
    expect(() =>
      parseManifest(pack({ ...base, requires: ['yuyu.manifest@2'] }), '0.1.83'),
    ).toThrow()
    expect(parseManifest(pack(base), { ...versions, app: '0.0.0' }).platform).toBeDefined()
  })

  it('keeps future declarations in the preview without exposing them to v1', () => {
    const text = pack(
      {
        ...base,
        requires: ['yuyu.pages@1', 'yuyu.profiles@1', 'yuyu.tools@1'],
        pages,
        sidebar: [{ id: 'library', page: 'studio', icon: 'image' }],
        profiles: [profile],
        tools: [tool],
      },
      { ...script, permissions: ['tools'] },
    )
    const preview = parseManifest(text, versions, true)
    expect(preview.kettu?.tools).toEqual([])
    expect(preview.platform).toMatchObject({
      profiles: [{ ...profile, secret: { ...secret, title: { en: 'API key' }, required: false } }],
      tools: [tool],
    })
    expect(parseStoredPlatform(preview.platform)).toEqual(preview.platform)
    expect(() => parseManifest(text, versions)).toThrow()
  })

  it('reserves required permissions for matching required capabilities', () => {
    const request = { ...base, permissions: ['yuyu.pages'], pages }
    expect(() =>
      parseManifest(pack({ ...request, optional: ['yuyu.pages@1'] }), versions, true),
    ).toThrow()
    const text = pack({ ...request, requires: ['yuyu.pages@1'] })
    const preview = parseManifest(text, versions, true)
    expect(preview.platform?.permissions).toEqual(['yuyu.pages'])
    expect(preview.kettu?.permissions).toEqual([])
    expect(parseManifest(text, versions).platform?.pages).toEqual(pages)
    const profiles = pack({
      ...base,
      requires: ['yuyu.profiles@1'],
      permissions: ['yuyu.profiles.use'],
      profiles: [profile],
    })
    expect(() => parseManifest(profiles, versions)).toThrow(/yuyu\.profiles@1/)
  })

  it.each([
    { pages: [{ id: 'studio', title: { en: 'Settings', 'zh-CN': '生图' } }] },
    { pages: [{ id: 'studio', title: { en: 'Images', 'zh-CN': '登录' } }] },
    { pages: [{ id: 'studio', title: 'Ѕign in' }] },
    { pages: [{ id: 'studio', title: 'Images', icon: 'settings' }] },
    { pages, sidebar: [{ id: 'nav', page: 'studio', title: { en: 'Approve' } }] },
    { pages, sidebar: [{ id: 'nav', page: 'studio', icon: 'lock' }] },
    { pages, sidebar: [{ id: 'nav', page: 'studio', title: { en: 'Marketplace' } }] },
    { pages: [{ id: 'studio', title: { 'zh-CN': '通用设置' } }] },
    { pages: [{ id: 'studio', title: { en: 'Yuyu Code Settings' } }] },
    { pages: [{ id: 'studio', title: { en: 'Images' + '\u3000'.repeat(40) + '.' } }] },
  ])('refuses a page or entry that passes for the system: %j', (declared) => {
    const text = pack({
      ...base,
      requires: ['yuyu.pages@1'],
      permissions: ['yuyu.pages'],
      ...declared,
    })
    expect(() => parseManifest(text, versions, true)).toThrow()
  })

  it.each([
    { displayName: '鱼鱼 Code' },
    { displayName: 'A'.repeat(41) },
    { displayName: 'A' + '\u0301'.repeat(4) },
    { displayName: 'A  B' },
    { displayName: 'Images' + '\u3000'.repeat(400) + '.' },
    { displayName: 'Images', locales: { 'zh-CN': { title: '鱼鱼 Code 设置' } } },
    { displayName: 'Images', i18n: { en: { name: 'Yuyu Code' } } },
    { name: 'kettu' },
  ])(
    'refuses a plugin with pages whose own name passes for the app or crowds out its source: %j',
    (top) => {
      const declared = { ...base, requires: ['yuyu.pages@1'], permissions: ['yuyu.pages'], pages }
      expect(() => parseManifest(pack(declared, script, top), versions)).toThrow()
    },
  )

  it('names a plugin with pages as it likes within the limits', () => {
    const declared = { ...base, requires: ['yuyu.pages@1'], permissions: ['yuyu.pages'], pages }
    expect(() =>
      parseManifest(
        pack(declared, { ...script, locales: { en: { title: 'Settings' } } }),
        versions,
      ),
    ).toThrow()
    const top = { displayName: 'Image Studio', locales: { 'zh-CN': { title: '生图工作室' } } }
    expect(parseManifest(pack(declared, script, top), versions).displayName).toBe('Image Studio')
    expect(parseManifest(pack(base, script, { displayName: '鱼鱼 Code' }), versions)).toBeDefined()
    expect(() =>
      parseManifest(pack(declared, { ...script, title: { en: 'Yuyu Code' } }), versions),
    ).toThrow()
  })

  it('requires a script and refuses native entry points and conflicting tools', () => {
    const page = { ...base, optional: ['yuyu.pages@1'], pages }
    expect(() => parseManifest(pack(page, { format: 1 }), versions)).toThrow()
    expect(() => parseManifest(pack(base, { ...script, native: true }), versions)).toThrow()
    const entry = { ...page, optional: ['yuyu.pages@1', 'yuyu.tools@1'], tools: [tool] }
    const legacy = {
      ...script,
      permissions: ['tools'],
      tools: [{ name: 'draw', description: 'Legacy' }],
    }
    expect(() => parseManifest(pack(entry, legacy), versions)).toThrow()
  })

  it.each([
    { platform: undefined },
    { platform: 1 },
    { app: undefined },
    { app: '' },
    { app: 'MIN_APP' },
    { requires: undefined },
    { requires: ['yuyu.manifest'] },
    { requires: ['yuyu.manifest@0'] },
    { optional: ['yuyu.manifest@1'] },
    { permissions: ['yuyu.unknown'] },
    {
      requires: ['yuyu.pages@1'],
      permissions: ['yuyu.pages'],
      optionalPermissions: ['yuyu.pages'],
    },
    { optionalPermissions: ['network:https://a.example.com'] },
    { optionalPermissions: ['usage.read'] },
    { pages },
    { requires: ['yuyu.pages@1'], pages: [...pages, ...pages] },
    { requires: ['yuyu.pages@1'], pages, sidebar: [{ id: 'images', page: 'missing' }] },
    { requires: ['yuyu.tools@1'], tools: [tool] },
  ])('refuses an invalid declaration even during preview: %j', (fields) => {
    const text = pack({ ...base, ...fields }, { ...script, permissions: ['usage.read'] })
    expect(() => parseManifest(text, versions, true)).toThrowError(
      expect.objectContaining({ code: 'invalid_params' }),
    )
  })
})

describe('platform declarations at the credential boundary', () => {
  const extension = { ...base, optional: ['yuyu.profiles@1'] }
  const inspect = (fields: Record<string, unknown>) =>
    parseManifest(pack({ ...extension, ...fields }), versions, true).platform!

  it('normalizes only readable secrets to sync by default', () => {
    const platform = inspect({ settings: [{ key: 'value', title: 'Value', type: 'secret' }] })
    expect(platform.settings[0]).toMatchObject({ access: 'read', sync: true, required: false })
    expect(parseStoredPlatform(platform)).toEqual(platform)
  })

  it.each([undefined, true, null, 0, 'false'])(
    'requires explicit sync false for every injected secret, including stored values (%j)',
    (sync) => {
      const bad = { ...secret, sync }
      expect(() => inspect({ settings: [bad] })).toThrow()
      expect(() => inspect({ profiles: [{ ...profile, secret: bad }] })).toThrow()
      expect(() =>
        inspect({
          settings: [bad],
          profiles: [{ ...profile, secret: undefined, secretKey: secret.key }],
        }),
      ).toThrow()
      const saved = inspect({ settings: [secret] })
      expect(() => parseStoredPlatform({ ...saved, settings: [bad] })).toThrow()
    },
  )

  it('never defaults a missing policy on restart or treats a v1 secret as host-only', () => {
    const saved = inspect({ settings: [secret] })
    const { key, title, type, sync } = secret
    expect(() =>
      parseStoredPlatform({
        ...saved,
        settings: [{ key, title: { en: title }, type, sync, required: false }],
      }),
    ).toThrow()
    expect(() => parseManifest(pack({}, { ...script, settings: [secret] }), versions)).toThrow()
  })

  it('does not let a template share an injected key or the script read it via v1', () => {
    const ref = { ...profile, secret: undefined, secretKey: secret.key }
    expect(inspect({ settings: [secret], profiles: [ref] }).profiles[0]?.secretKey).toBe('token')
    expect(() =>
      inspect({ settings: [secret], profiles: [ref, { ...ref, id: 'second' }] }),
    ).toThrow()
    expect(() =>
      parseManifest(
        pack(
          { ...extension, profiles: [profile] },
          { ...script, settings: [{ key: secret.key, title: 'Key', type: 'secret' }] },
        ),
        versions,
      ),
    ).toThrow()
  })

  it('limits the size and depth of parameter descriptions before persisting them', () => {
    let nested: Record<string, unknown> = {}
    for (let i = 0; i < 13; i++) nested = { item: nested }
    for (const parameters of [nested, { body: 'a'.repeat(65536) }]) {
      const operations = [{ ...profile.operations[0], parameters }]
      expect(() => inspect({ profiles: [{ ...profile, operations }] })).toThrow()
    }
  })

  it.each([
    { secret: { ...secret, access: 'read' } },
    { secret: { ...secret, default: 'invalid' } },
    { secretKey: secret.key },
    { downloadDomains: ['*.example.com'] },
    { downloadDomains: ['https://images.example.com'] },
    { operations: [{ ...profile.operations[0], path: '../images' }] },
    { operations: [{ ...profile.operations[0], method: 'GET' }] },
    { operations: [{ ...profile.operations[0], result: { kind: 'unsupported' } }] },
  ])('refuses unsafe profile metadata: %j', (changes) => {
    expect(() => inspect({ profiles: [{ ...profile, ...changes }] })).toThrow()
  })
})
