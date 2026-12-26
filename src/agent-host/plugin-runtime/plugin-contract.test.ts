import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  checkContract,
  isDocumented,
  isPermissionCompatible,
  readPluginDocs,
  type Contract,
} from '../../../tools/yuyu/plugin-contract.mjs'

function omitKeys<T>(record: Record<string, T>, ...keys: string[]): Record<string, T> {
  const dropped = new Set(keys)
  return Object.fromEntries(Object.entries(record).filter(([key]) => !dropped.has(key)))
}

function makeContract(overrides: Partial<Contract> = {}): Contract {
  return {
    api: 1,
    format: 1,
    platforms: {
      '1': { since: '0.1.0', stability: 'stable', type: 'PluginManifest' },
    },
    capabilities: {},
    components: {},
    policies: {},
    permissions: {
      'prompt.attach': { since: '0.1.0', stability: 'stable', risk: 'normal' },
      'prompt.rewrite': { since: '0.1.0', stability: 'stable', risk: 'caution' },
      'requests.check': { since: '0.1.0', stability: 'stable', risk: 'normal' },
      'requests.decide': { since: '0.1.0', stability: 'stable', risk: 'caution' },
      network: { since: '0.1.0', stability: 'stable', risk: 'caution' },
    },
    calls: {
      'app.locale': { since: '0.1.0', stability: 'stable', permission: null },
      'storage.get': { since: '0.1.0', stability: 'stable', permission: null },
      'sessions.list': { since: '0.1.0', stability: 'stable', permission: 'prompt.attach' },
    },
    events: {
      'session.beforeSend': { since: '0.1.0', stability: 'stable', permission: 'prompt.attach' },
      'session.permissionRequested': {
        since: '0.1.0',
        stability: 'stable',
        permission: ['requests.check', 'requests.decide'],
      },
      'link.card': { since: '0.1.0', stability: 'stable', permission: 'network' },
    },
    fields: {
      settings: {
        key: { since: '0.1.0', stability: 'stable' },
      },
    },
    values: {
      'network.method': { GET: '0.1.0', POST: '0.1.0' },
    },
    limits: {
      storage: {
        stability: 'stable',
        values: { bytes: 262144, keys: 1000, keyChars: 128 },
      },
      network: {
        stability: 'stable',
        values: { timeoutMinMs: 1000, timeoutMaxMs: 60000, sockets: 4 },
      },
      tools: {
        stability: 'stable',
        values: { tools: 16, arguments: 16, description: 1000 },
      },
      protocol: {
        stability: 'stable',
        direction: 'fixed',
        values: { version: 1 },
      },
      trialGroup: {
        stability: 'trial',
        values: { maxItems: 10 },
      },
    },
    breaking: [],
    ...overrides,
  }
}

describe('isPermissionCompatible', () => {
  it('accepts unchanged and loosened permission declarations', () => {
    expect(isPermissionCompatible(null, null)).toBe(true)
    expect(isPermissionCompatible(undefined, null)).toBe(true)
    expect(isPermissionCompatible('prompt.attach', 'prompt.attach')).toBe(true)
    expect(isPermissionCompatible('prompt.attach', ['prompt.attach'])).toBe(true)
    expect(isPermissionCompatible('prompt.attach', ['prompt.attach', 'prompt.rewrite'])).toBe(true)
    expect(
      isPermissionCompatible(
        ['requests.check', 'requests.decide'],
        ['requests.check', 'requests.decide', 'prompt.attach'],
      ),
    ).toBe(true)
    expect(isPermissionCompatible('network', null)).toBe(true)
    expect(isPermissionCompatible(['requests.check', 'requests.decide'], null)).toBe(true)
  })

  it('rejects tightened, renamed, dropped, or malformed permission declarations', () => {
    expect(isPermissionCompatible(null, 'network')).toBe(false)
    expect(isPermissionCompatible(null, ['network'])).toBe(false)
    expect(isPermissionCompatible('prompt.attach', 'prompt.rewrite')).toBe(false)
    expect(isPermissionCompatible('prompt.attach', ['prompt.rewrite', 'network'])).toBe(false)
    expect(isPermissionCompatible(['requests.check', 'requests.decide'], 'requests.check')).toBe(
      false,
    )
    expect(
      isPermissionCompatible(['requests.check', 'requests.decide'], ['requests.check', 'network']),
    ).toBe(false)
    expect(isPermissionCompatible('prompt.attach', [])).toBe(false)
    expect(isPermissionCompatible('prompt.attach', '')).toBe(false)
    expect(isPermissionCompatible('prompt.attach', ['prompt.attach', ''])).toBe(false)
  })
})

describe('checkContract permissions and stable metadata', () => {
  it('allows widening a single permission to an array or loosening link.card to null', () => {
    const before = makeContract()
    const now = makeContract({
      events: {
        ...before.events,
        'session.beforeSend': {
          since: '0.1.0',
          stability: 'stable',
          permission: ['prompt.attach', 'prompt.rewrite'],
        },
        'link.card': {
          since: '0.1.0',
          stability: 'stable',
          permission: null,
        },
      },
    })
    const result = checkContract({ before, now, docs: [''] })
    expect(result.refused).toEqual([])
  })

  it('refuses tightening, renaming, or narrowing permissions on stable entries', () => {
    const before = makeContract()
    const now = makeContract({
      calls: {
        ...before.calls,
        'app.locale': { since: '0.1.0', stability: 'stable', permission: 'network' },
        'sessions.list': { since: '0.1.0', stability: 'stable', permission: 'prompt.rewrite' },
      },
      events: {
        ...before.events,
        'session.permissionRequested': {
          since: '0.1.0',
          stability: 'stable',
          permission: 'requests.check',
        },
        'link.card': {
          since: '0.1.0',
          stability: 'stable',
          permission: ['prompt.attach', 'prompt.rewrite'],
        },
      },
    })
    const result = checkContract({ before, now, docs: [''] })
    expect(result.refused.map((item) => item.name).sort()).toEqual([
      'calls/app.locale',
      'calls/sessions.list',
      'events/link.card',
      'events/session.permissionRequested',
    ])
  })

  it('still refuses non-permission metadata changes even when permission is validly loosened', () => {
    const before = makeContract()
    const now = makeContract({
      events: {
        ...before.events,
        'link.card': {
          since: '0.1.0',
          stability: 'stable',
          permission: null,
          risk: 'high',
        },
      },
    })
    const result = checkContract({ before, now, docs: [''] })
    expect(result.refused).toEqual([
      {
        name: 'events/link.card',
        problem: 'changed stable metadata, including its type, defaults, risk or policy',
      },
    ])
  })

  it('refuses removing, renaming, or demoting stable entries and removing accepted values', () => {
    const before = makeContract()
    const now = makeContract({
      calls: {
        ...omitKeys(before.calls, 'storage.get'),
        'storage.fetch': { since: '0.2.0', stability: 'stable', permission: null },
        'sessions.list': { since: '0.1.0', stability: 'trial', permission: 'prompt.attach' },
      },
      fields: {
        settings: {
          ...omitKeys(before.fields.settings ?? {}, 'key'),
          name: { since: '0.2.0', stability: 'stable' },
        },
      },
      values: {
        'network.method': { GET: '0.1.0' },
      },
    })
    const result = checkContract({
      before,
      now,
      docs: ['New calls: `storage.fetch`, `name`.'],
    })
    expect(result.refused.map((item) => item.name).sort()).toEqual([
      'calls/sessions.list',
      'calls/storage.get',
      'fields/settings/key',
      'values/network.method/POST',
    ])
  })
})

describe('checkContract limits', () => {
  it('allows lifting an entire maximum-only group, lifting individual maximum limits, loosening bounds, and adding limits', () => {
    const before = makeContract()
    const now = makeContract({
      limits: {
        ...omitKeys(before.limits, 'storage'),
        network: {
          stability: 'stable',
          values: { timeoutMinMs: 500, timeoutMaxMs: 120000 },
        },
        tools: {
          stability: 'stable',
          values: { description: 4000, newCap: 50 },
        },
        extra: {
          stability: 'stable',
          direction: 'maximum',
          values: { items: 100 },
        },
      },
    })
    const result = checkContract({ before, now, docs: [''] })
    expect(result.refused).toEqual([])
  })

  it('refuses tightening maximum/minimum/fixed limits', () => {
    const before = makeContract()
    const now = makeContract({
      limits: {
        ...before.limits,
        network: {
          stability: 'stable',
          values: { timeoutMinMs: 2000, timeoutMaxMs: 30000, sockets: 4 },
        },
        protocol: {
          stability: 'stable',
          direction: 'fixed',
          values: { version: 2 },
        },
      },
    })
    const result = checkContract({ before, now, docs: [''] })
    expect(result.refused.map((item) => item.name).sort()).toEqual([
      'limits/network/timeoutMaxMs',
      'limits/network/timeoutMinMs',
      'limits/protocol/version',
    ])
  })

  it('refuses removing minimum or fixed limits, removing mixed/fixed groups, or redefining group stability/direction', () => {
    const before = makeContract()
    const now = makeContract({
      limits: {
        ...omitKeys(before.limits, 'network', 'protocol'),
        storage: {
          stability: 'trial',
          values: { bytes: 262144, keys: 1000, keyChars: 128 },
        },
        tools: {
          stability: 'stable',
          direction: 'fixed',
          values: { tools: 16, arguments: 16, description: 1000 },
        },
      },
    })
    const result = checkContract({ before, now, docs: [''] })
    expect(result.refused.map((item) => item.name).sort()).toEqual([
      'limits/network',
      'limits/network/timeoutMinMs',
      'limits/protocol',
      'limits/protocol/version',
      'limits/storage',
      'limits/tools',
    ])
  })

  it('refuses removing a single minimum limit while keeping the group', () => {
    const before = makeContract()
    const now = makeContract({
      limits: {
        ...before.limits,
        network: {
          stability: 'stable',
          values: { timeoutMaxMs: 60000, sockets: 4 },
        },
      },
    })
    const result = checkContract({ before, now, docs: [''] })
    expect(result.refused).toEqual([
      {
        name: 'limits/network/timeoutMinMs',
        problem: 'is a minimum limit that was removed',
      },
    ])
  })
})

describe('checkContract documentation coverage and breaking exemptions', () => {
  it('accepts new entries documented across docs/plugins.md or docs/plugin-api/*.md in exact, call-signature, or JSON inline code spans', () => {
    const before = makeContract()
    const now = makeContract({
      permissions: {
        ...before.permissions,
        terminal: { since: '0.2.0', stability: 'trial', risk: 'high' },
      },
      calls: {
        ...before.calls,
        'workspace.agents': { since: '0.2.0', stability: 'trial', permission: null },
      },
      fields: {
        ...before.fields,
        botChannels: {
          replyReview: { since: '0.2.0', stability: 'trial' },
        },
      },
    })
    const docs = [
      'Main guide mentions `"replyReview": false`.',
      'API doc lists `terminal` and ### `workspace.agents()`',
    ]
    const result = checkContract({ before, now, docs })
    expect(result.refused).toEqual([])
    expect(result.added).toHaveLength(3)
  })

  it('rejects new entries missing from docs, appearing only in prose/fences, or only as identifier substrings', () => {
    expect(isDocumented(['The terminal opens in prose only.'], 'terminal')).toBe(false)
    expect(isDocumented(['```js\nconst x = `terminal`\n```'], 'terminal')).toBe(false)
    expect(isDocumented(['Only `my.terminal` and `terminal_mode` appear.'], 'terminal')).toBe(false)
    expect(isDocumented(['Only `workspace.agentsExtra()` appears.'], 'workspace.agents')).toBe(
      false,
    )

    const before = makeContract()
    const now = makeContract({
      calls: {
        ...before.calls,
        'workspace.hidden': { since: '0.2.0', stability: 'trial', permission: null },
      },
    })
    const result = checkContract({
      before,
      now,
      docs: ['Mentions workspace.hidden in prose and `workspace.hiddenExtra()` in code.'],
    })
    expect(result.refused).toEqual([
      {
        name: 'calls/workspace.hidden',
        problem: 'is new and docs/plugins.md and docs/plugin-api/*.md do not name it',
      },
    ])
  })

  it('only excuses problems added in the current breaking list, not previously recorded ones', () => {
    const oldBreak = { entry: 'calls/storage.get', reason: 'old release' }
    const before = makeContract({ breaking: [oldBreak] })
    const remainingCalls = omitKeys(before.calls, 'storage.get')
    const nowWithoutNewNotice = makeContract({
      calls: remainingCalls,
      breaking: [oldBreak],
    })
    expect(
      checkContract({ before, now: nowWithoutNewNotice, docs: [''] }).refused.map((r) => r.name),
    ).toEqual(['calls/storage.get'])

    const nowWithNewNotice = makeContract({
      calls: remainingCalls,
      breaking: [oldBreak, { entry: 'calls/storage.get', reason: 'replaced in v2' }],
    })
    const res = checkContract({ before, now: nowWithNewNotice, docs: [''] })
    expect(res.refused).toEqual([])
    expect(res.excused).toHaveLength(1)
  })

  it('refuses frozen type removals and past compat plugin modifications', () => {
    const before = makeContract()
    const result = checkContract({
      before,
      now: before,
      docs: [''],
      frozenRemovedFiles: ['stable/v1.d.ts'],
      keptChangedFiles: ['compat/v1/sample/plugin.json'],
    })
    expect(result.refused.map((r) => r.name).sort()).toEqual([
      'compat/v1/sample/plugin.json',
      'stable/v1.d.ts',
    ])
  })

  it('reads docs/plugins.md and docs/plugin-api/*.md from the repository', () => {
    const root = resolve('.')
    const docs = readPluginDocs(root)
    expect(docs.length).toBeGreaterThan(1)
    expect(isDocumented(docs, 'workspace.agents')).toBe(true)
    expect(isDocumented(docs, 'replyReview')).toBe(true)
    expect(isDocumented(docs, 'terminal')).toBe(true)
    expect(isDocumented(docs, 'notARealPluginApiEntry')).toBe(false)

    const current = JSON.parse(
      readFileSync(resolve('packages/plugin-api/contract.json'), 'utf8'),
    ) as Contract
    expect(checkContract({ before: current, now: current, docs }).refused).toEqual([])
  })
})

describe('plugin release versions', () => {
  const trial = { since: 'unreleased', stability: 'trial' }
  const file = 'packages/plugin-api/contract.json'
  const command = resolve('tools/yuyu/plugin-contract.mjs')

  function repository() {
    const cwd = mkdtempSync(join(tmpdir(), 'plugin-contract-'))
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
    function put(path: string, source: string) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), source)
    }
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
    git('init', '-q')
    function commit(contract: Contract) {
      put(file, JSON.stringify(contract, null, 2) + '\n')
      git('add', '.')
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture')
      return git('rev-parse', 'HEAD')
    }
    function run(mode: string, sha: string, tag = 'v0.2.1', version = '0.2.2') {
      return spawnSync(process.execPath, [command, mode, tag, sha, version], {
        cwd,
        encoding: 'utf8',
      })
    }
    function platform(planned: string[]) {
      put(
        'src/shared/plugin-platform.ts',
        `
        export const PLANNED_PERMISSIONS = ${JSON.stringify(planned)}
        export const PLUGIN_CAPABILITIES = []
        export const PLATFORM_LIMITS = { bytes: 10 }
        export const PLATFORM_PERMISSIONS = ['planned', 'later']
      `,
      )
    }
    platform(['planned', 'later'])
    put('src/shared/plugin-views.ts', 'export const PLUGIN_VIEW_KINDS = []')
    put('src/shared/permissions.json', '{"names":["same"]}')
    put('src/shared/plugins.ts', "export { names as PLUGIN_PERMISSIONS } from './permissions.json'")
    put('src/shared/plugin-events.ts', 'export const PLUGIN_EVENT_PERMISSIONS = { ready: null }')
    put('src/agent-host/plugin-runtime/yuyu-api.ts', 'export const ALL_PLUGIN_EVENTS = ["ready"]')
    put('src/agent-host/plugins/platform.ts', 'export const PERMISSION_CAPABILITY = {}')
    put(
      'src/agent-host/host/plugin-domains.ts',
      'export const createPluginDomains = () => ({ calls: {} })',
    )
    put(
      'src/agent-host/plugin-runtime/functions.ts',
      `
      export const createPluginApi = () => ({ same: { permission: null, run() {} } })
    `,
    )
    put(
      'src/agent-host/plugins/manifest.ts',
      `
      export const MANIFEST_SURFACE = {
        fields: { settings: ['name'], views: ['name'] }, settingTypes: ['color']
      }
    `,
    )
    const before = makeContract({
      permissions: { planned: trial, later: trial, same: trial },
      fields: { settings: { name: trial } },
      values: { 'setting.type': { color: 'unreleased' } },
    })
    commit(before)
    git('tag', 'v0.2.0')
    platform(['later'])
    commit(before)
    git('tag', 'v0.2.1')
    platform([])
    const now = makeContract({
      ...before,
      calls: { ...before.calls, same: { ...trial, permission: null } },
      events: { ready: { ...trial, permission: null } },
      fields: { ...before.fields, views: { name: trial }, 'yuyu.tools': { name: trial } },
      limits: { platform: { ...trial, values: { bytes: 10 } } },
    })
    put('docs/plugins.md', 'The only mention of `documented` is here.')
    return { commit, now, run, read: () => readFileSync(join(cwd, file), 'utf8') }
  }

  it('checks the pinned commit, dates each full path once and keeps unopened fields', () => {
    const { commit, run, now, read } = repository()
    const sha = commit(now)
    const original = read()
    const preview = run('--preview', sha)
    expect(preview.status, preview.stderr).toBe(0)
    expect(preview.stdout).toContain('fields/yuyu.tools/name')
    expect(preview.stdout).toContain('yuyu.tools@1')
    const check = run('--check', sha)
    expect(check.status).toBe(1)
    expect(check.stdout).toContain('calls/same')
    expect(read()).toBe(original)

    const written = run('--write', sha)
    expect(written.status, written.stderr).toBe(0)
    const changed = read()
    const dated = JSON.parse(changed) as Contract
    expect(dated.permissions.same?.since).toBe('0.2.0')
    expect(dated.permissions.planned?.since).toBe('0.2.1')
    expect(dated.permissions.later?.since).toBe('0.2.2')
    expect(dated.calls.same?.since).toBe('0.2.2')
    expect(dated.calls['app.locale']?.since).toBe('0.1.0')
    expect(dated.events.ready?.since).toBe('0.2.2')
    expect(dated.fields.settings?.name?.since).toBe('0.2.0')
    expect(dated.fields.views?.name?.since).toBe('0.2.2')
    expect(dated.fields['yuyu.tools']?.name?.since).toBe('unreleased')
    expect(dated.values['setting.type']?.color).toBe('0.2.0')
    expect(dated.limits.platform?.since).toBe('0.2.2')
    expect(run('--write', sha).status).toBe(0)
    expect(read()).toBe(changed)
    const fixed = commit(dated)
    commit({ ...dated, calls: { ...dated.calls, future: trial } })
    expect(run('--check', fixed).status).toBe(0)
    expect(run('--check', sha).status).toBe(1)
    expect(run('--write', sha).status).toBe(1)
    expect(read()).toContain('future')
  }, 30000)

  it('blocks the entire write for unknown evidence, a missing tag or an invalid version', () => {
    const { commit, run, now, read } = repository()
    const sha = commit(now)
    const original = read()
    expect(run('--write', sha, 'v0.1.9').status).toBe(1)
    expect(run('--write', sha, 'v0.2.1', 'next').status).toBe(1)
    expect(read()).toBe(original)
    const incomplete = commit({
      ...now,
      calls: { ...now.calls, documented: trial },
      limits: { ...now.limits, unknown: { ...trial, values: { count: 1 } } },
      values: { ...now.values, other: { item: 'unreleased' } },
    })
    const before = read()
    const blocked = run('--write', incomplete)
    expect(blocked.status).toBe(1)
    expect(blocked.stdout).toContain('calls/documented')
    expect(blocked.stdout).toContain('limits/unknown')
    expect(blocked.stdout).toContain('values/other/item')
    expect(read()).toBe(before)
  }, 30000)
})
