// Compares the published plugin API, `packages/plugin-api/contract.json`, with the code. What the
// list may not lose is checked against the base branch by `tools/yuyu/plugin-contract.mjs`.
// The v0.2.13 to v0.2.14 manifest diff covers setting types and view kinds. Platform tool
// inputs ship separately with yuyu.tools@1.

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BOT_CHANNEL_REPLY_MODES,
  PLUGIN_BOT_CHANNEL_LIMITS,
  PLUGIN_WS_LIMITS,
} from '@shared/plugin-bot-channels'
import { PLUGIN_CHANNEL_LIMITS } from '@shared/plugin-channels'
import {
  PLUGIN_ACTION_TIMEOUT_MS,
  PLUGIN_ANSWER_TIMEOUT_MS,
  PLUGIN_BEFORE_SEND_DEADLINE_MS,
  PLUGIN_CALL_DEADLINE_MS,
  PLUGIN_CALL_ERROR_CODES,
  PLUGIN_DOWNLOAD_TIMEOUT_MS,
  PLUGIN_LOG_LINE_CHARS,
  PLUGIN_MEMORY_LIMIT_BYTES,
  PLUGIN_MESSAGE_LIMIT_CHARS,
  PLUGIN_PENDING_LIMIT,
  PLUGIN_SCRIPT_LIMIT_BYTES,
  PLUGIN_STACK_LIMIT_BYTES,
  PLUGIN_SYNC_MESSAGE_LIMIT_CHARS,
} from '@shared/plugin-host'
import {
  PLUGIN_PAGE_OUTCOMES,
  PLUGIN_PICK_FAILURE_CODES,
  PLUGIN_PICK_SOURCES,
} from '@shared/plugin-files'
import { PLUGIN_JOB_FAILURE_CODES, PLUGIN_JOB_LIMITS } from '@shared/plugin-jobs'
import { MEDIA_LIMITS, MEDIA_TYPES } from '@shared/plugin-media'
import { PLUGIN_MEMORY_DEADLINES, PLUGIN_MEMORY_LIMITS } from '@shared/plugin-memory'
import {
  PAGE_CELL_STATES,
  PAGE_ICONS,
  PAGE_JOB_STATES,
  PAGE_WIDTH_CLASSES,
  PLUGIN_PAGE_COMPONENTS,
  PLUGIN_PAGE_LIMITS,
} from '@shared/plugin-pages'
import {
  PLATFORM_LIMITS,
  PLATFORM_PERMISSION_RISK,
  PLUGIN_CAPABILITIES,
  PLUGIN_PLATFORMS,
} from '@shared/plugin-platform'
import {
  PLUGIN_LINK_CARD_TEMPLATES,
  PLUGIN_MENTION_CONTENT_DEADLINE_MS,
  PLUGIN_REF_DEADLINE_MS,
  PLUGIN_REF_LIMITS,
} from '@shared/plugin-refs'
import { PLUGIN_REMOTE_INBOX_MAX_BYTES } from '@shared/plugin-remote'
import { TIER2_MAX_MESSAGE_BYTES } from '@shared/plugin-stream-bus'
import { PLUGIN_SYNC_LIMITS } from '@shared/plugin-sync'
import {
  PLUGIN_VIEW_ICONS,
  PLUGIN_VIEW_KINDS,
  PLUGIN_VIEW_LIMITS,
  PLUGIN_VIEW_TONES,
} from '@shared/plugin-views'
import {
  permissionRisk,
  PLUGIN_API_VERSIONS,
  PLUGIN_CRYPTO_MAX_BYTES,
  PLUGIN_FORMAT,
  PLUGIN_HOOK_EVENTS,
  PLUGIN_METADATA_LIMITS,
  PLUGIN_PERMISSIONS,
  PLUGIN_SECRET_BYTES,
  PLUGIN_SETTING_CHARS,
  PLUGIN_STATUS_CHARS,
  PLUGIN_TOOL_LIMITS,
} from '@shared/plugins'
import { createPluginDomains, type PluginHostParts } from '../host/plugin-domains'
import { REVIEW_DOMAIN } from '../plugins/market-review'
import { MANIFEST_SURFACE, parseManifest } from '../plugins/manifest'
import { PERMISSION_CAPABILITY, PLATFORM_VALUES } from '../plugins/platform'
import {
  PLUGIN_FILE_MAX_BYTES,
  PLUGIN_FILE_TTL_MS,
  PLUGIN_FILES_HELD_BYTES,
  PLUGIN_FILES_HELD_MAX,
} from './files'
import type { CallPermission } from './call'
import { createPluginApi, RANDOM_BYTES_MAX, type PluginApiDeps } from './functions'
import {
  ATTACH_ITEM_CHARS,
  ATTACH_ITEMS,
  ATTACH_TOTAL_CHARS,
  DENIAL_REASON_CHARS,
  HOOK_TEXT_CHARS,
} from './hooks'
import {
  FETCH_MAX_TIMEOUT_MS,
  FETCH_MIN_TIMEOUT_MS,
  FETCH_REQUEST_BYTES,
  FETCH_RESPONSE_BYTES,
  FETCH_TIMEOUT_MS,
  FETCH_URL_CHARS,
  METHODS,
} from './network'
import { PLUGIN_PROJECT_ADD_RATE_LIMIT } from './projects-api'
import { TOOL_RESULT_CHARS } from './tools'
import { ALL_PLUGIN_EVENTS, yuyuCalls } from './yuyu-api'

interface Entry {
  since: string
  stability: 'stable' | 'trial'
}

interface Contract {
  api: number
  format: number
  platforms: Record<string, Entry & { type: string; required?: string[] }>
  capabilities: Record<string, Entry & { platform: number; type: string }>
  components: Record<string, Entry & { capability: string }>
  policies: Record<string, Entry>
  permissions: Record<string, Entry & { risk: string; capability?: string }>
  calls: Record<string, Entry & { permission: CallPermission }>
  events: Record<string, Entry & { permission: CallPermission }>
  fields: Record<string, Record<string, Entry & { default?: unknown }>>
  values: Record<string, Record<string, string>>
  limits: Record<string, { stability: string; values: Record<string, number> }>
}

const folder = path.resolve('packages/plugin-api')
const contract = JSON.parse(await readFile(path.join(folder, 'contract.json'), 'utf8')) as Contract

const sorted = (names: Iterable<string>): string[] => [...names].sort()

/** The names a block of a types file declares, in quotes at its first level. */
function declared(types: string, block: string): string[] {
  const body = types.split(`export interface ${block} {`)[1]!.split('\n}\n')[0]!
  return sorted([...body.matchAll(/^ {2}'([A-Za-z0-9.]+)': /gm)].map((match) => match[1]!))
}

describe('the plugin API contract', () => {
  it('lists every call with the permission the host checks', () => {
    const parts = (): PluginHostParts => {
      throw new Error('No call runs here')
    }
    const api = createPluginApi({
      sessions: {},
      own: {},
      channels: {},
      domains: createPluginDomains(parts).calls,
    } as PluginApiDeps)
    expect(
      Object.fromEntries(sorted(Object.keys(api)).map((name) => [name, api[name]!.permission])),
    ).toEqual(
      Object.fromEntries(
        sorted(Object.keys(contract.calls)).map((name) => [name, contract.calls[name]!.permission]),
      ),
    )
  })

  it('lists every event, with the permission of the ones a manifest names', () => {
    expect(sorted(Object.keys(contract.events))).toEqual(ALL_PLUGIN_EVENTS)
    for (const [name, permission] of Object.entries(PLUGIN_HOOK_EVENTS)) {
      expect(contract.events[name]?.permission, name).toEqual(permission)
    }
  })

  it('lists every permission with its risk', () => {
    const risks = Object.fromEntries(
      Object.entries(contract.permissions).map(([name, { risk }]) => [name, risk]),
    )
    expect(risks).toEqual({
      'network:<domain>': permissionRisk('network:example.com'),
      ...Object.fromEntries(PLUGIN_PERMISSIONS.map((name) => [name, permissionRisk(name)])),
      ...PLATFORM_PERMISSION_RISK,
    })
    const capabilities = Object.fromEntries(
      Object.entries(contract.permissions)
        .filter(([, entry]) => entry.capability)
        .map(([name, entry]) => [name, entry.capability]),
    )
    expect(capabilities).toEqual(PERMISSION_CAPABILITY)
    const named = [...Object.values(contract.calls), ...Object.values(contract.events)]
    for (const { permission } of named) {
      if (permission === null || permission === 'network') continue
      for (const item of Array.isArray(permission) ? permission : [permission]) {
        expect(Object.keys(contract.permissions)).toContain(item)
      }
    }
  })

  it('lists the versions, fields and values a manifest may have', () => {
    expect(contract.api).toBe(PLUGIN_API_VERSIONS.at(-1))
    expect(contract.format).toBe(PLUGIN_FORMAT)
    const names = (lists: Record<string, Iterable<string>>): Record<string, string[]> =>
      Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, sorted(list)]))
    const keys = (lists: Record<string, object>): Record<string, string[]> =>
      names(Object.fromEntries(Object.entries(lists).map(([key, map]) => [key, Object.keys(map)])))
    expect(keys(contract.fields)).toEqual(names(MANIFEST_SURFACE.fields))
    expect(keys(contract.values)).toEqual(
      names({
        schema: MANIFEST_SURFACE.schemas,
        'setting.type': MANIFEST_SURFACE.settingTypes,
        'tool.argument.type': MANIFEST_SURFACE.toolArgumentTypes,
        'view.kind': PLUGIN_VIEW_KINDS,
        'view.icon': PLUGIN_VIEW_ICONS,
        'view.tone': PLUGIN_VIEW_TONES,
        'page.widthClass': PAGE_WIDTH_CLASSES,
        'page.icon': PAGE_ICONS,
        'page.jobState': PAGE_JOB_STATES,
        'page.cellState': PAGE_CELL_STATES,
        'page.outcome': PLUGIN_PAGE_OUTCOMES,
        'job.failureCode': PLUGIN_JOB_FAILURE_CODES,
        'files.accept': MEDIA_TYPES,
        'files.source': PLUGIN_PICK_SOURCES,
        'files.failureCode': PLUGIN_PICK_FAILURE_CODES,
        'link.template': PLUGIN_LINK_CARD_TEMPLATES,
        'bot.replyMode': BOT_CHANNEL_REPLY_MODES,
        'network.method': METHODS,
        'error.code': PLUGIN_CALL_ERROR_CODES,
        ...PLATFORM_VALUES,
      }),
    )
  })

  it('only advertises capabilities the host supports, independently of the script API', () => {
    expect(Object.keys(contract.platforms).map(Number)).toEqual(PLUGIN_PLATFORMS)
    expect(sorted(Object.keys(contract.capabilities))).toEqual(sorted(PLUGIN_CAPABILITIES))
    expect(contract.capabilities['yuyu.manifest@1']).toMatchObject({
      platform: 2,
      type: 'YuyuPluginExtensionV2',
    })
    expect(contract.capabilities['yuyu.pages@1']).toMatchObject({
      platform: 2,
      type: 'YuyuPagesCapability',
    })
    expect(contract.capabilities['yuyu.profiles@1']).toMatchObject({
      platform: 2,
      type: 'PlatformProfile',
    })
    expect(contract.capabilities['yuyu.jobs@1']).toMatchObject({
      platform: 2,
      type: 'PluginJobSnapshot',
    })
    expect(contract.capabilities['yuyu.files@1']).toMatchObject({
      platform: 2,
      type: 'PluginFilesPickInput',
      host: 'desktop',
    })
    expect(contract.capabilities['yuyu.media@1']).toMatchObject({
      platform: 2,
      type: 'PluginMediaRef',
      host: 'desktop',
    })
    expect(sorted(Object.keys(contract.components))).toEqual(sorted(PLUGIN_PAGE_COMPONENTS))
    const info = yuyuCalls([], undefined, () => true)['yuyu.api.info']!.run(
      { pluginId: 'test', permissions: [] },
      [],
    )
    expect(info).toMatchObject({
      api: contract.api,
      apiVersions: PLUGIN_API_VERSIONS,
      appVersion: null,
      platforms: PLUGIN_PLATFORMS,
      capabilities: PLUGIN_CAPABILITIES,
      limits: contract.limits.platform!.values,
      granted: [],
    })
  })

  it('records the default secret policy and the conditions on optional access', () => {
    const secret = { key: 'token', type: 'secret', title: 'Token' }
    const manifest = parseManifest(
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json',
        name: 'sample',
        extensions: {
          'sh.kettu': { format: 1, script: './sh.kettu/main.js', api: 1 },
          'com.anzhiyu.yuyucode': {
            app: '*',
            platform: 2,
            requires: ['yuyu.manifest@1'],
            settings: [secret],
            optionalPermissions: ['usage.read'],
          },
        },
      }),
      '0.1.85',
    )
    const fields = contract.fields['yuyu.settings']!
    expect(manifest.platform?.settings[0]).toMatchObject({
      access: fields.access!.default,
      sync: fields.sync!.default,
      required: fields.required!.default,
    })
    expect(manifest.kettu?.permissions).toEqual([])
    expect(contract.policies).toMatchObject({
      optionalPermissions: { grant: 'firstUse', scope: 'script' },
      'yuyu.settings': { when: { inject: { sync: false } } },
      'yuyu.profiles.secret': { require: { access: 'inject', sync: false } },
      'yuyu.jobs.submit': {
        allOf: ['yuyu.profiles.use'],
        when: { collection: ['yuyu.library'] },
        confirmation: 'perRequest',
        scope: 'originatingAction',
      },
      'yuyu.files.pick': { confirmation: 'systemPicker', scope: 'originatingAction' },
      'yuyu.media.describe': { allOf: ['yuyu.files.pick'], scope: 'page' },
      'yuyu.media.release': { allOf: ['yuyu.files.pick'], scope: 'page' },
    })
  })

  it('requires a signed review of every marketplace version and fresh grants on reload', () => {
    expect(contract.policies).toMatchObject({
      'marketplace.review': {
        activation: 'builtInPublicKey',
        withoutKey: 'platform1Only',
        domain: REVIEW_DOMAIN,
        status: 'approved',
        scope: 'version',
        officialExempt: false,
        algorithm: 'Ed25519',
        digests: ['packageSha256', 'manifestSha256'],
        rollback: 'reject',
      },
      'development.reload': { addedAccess: 'reinstall', optionalGrants: 'reset' },
    })
  })

  it('lists the limits the host holds a plugin to', () => {
    const values = Object.fromEntries(
      Object.entries(contract.limits).map(([group, limit]) => [group, limit.values]),
    )
    expect(values).toEqual({
      platform: PLATFORM_LIMITS,
      runtime: {
        callMs: PLUGIN_CALL_DEADLINE_MS,
        beforeSendMs: PLUGIN_BEFORE_SEND_DEADLINE_MS,
        answerMs: PLUGIN_ANSWER_TIMEOUT_MS,
        actionMs: PLUGIN_ACTION_TIMEOUT_MS,
        memoryBytes: PLUGIN_MEMORY_LIMIT_BYTES,
        stackBytes: PLUGIN_STACK_LIMIT_BYTES,
        scriptBytes: PLUGIN_SCRIPT_LIMIT_BYTES,
        messageChars: PLUGIN_MESSAGE_LIMIT_CHARS,
        syncMessageChars: PLUGIN_SYNC_MESSAGE_LIMIT_CHARS,
        pending: PLUGIN_PENDING_LIMIT,
        logLineChars: PLUGIN_LOG_LINE_CHARS,
      },
      manifest: { ...MANIFEST_SURFACE.limits, ...PLUGIN_METADATA_LIMITS },
      settings: { textChars: PLUGIN_SETTING_CHARS, secretBytes: PLUGIN_SECRET_BYTES },
      primitives: {
        statusChars: PLUGIN_STATUS_CHARS,
        randomBytes: RANDOM_BYTES_MAX,
        cryptoBytes: PLUGIN_CRYPTO_MAX_BYTES,
      },
      network: {
        urlChars: FETCH_URL_CHARS,
        requestBytes: FETCH_REQUEST_BYTES,
        responseBytes: FETCH_RESPONSE_BYTES,
        timeoutDefaultMs: FETCH_TIMEOUT_MS,
        timeoutMinMs: FETCH_MIN_TIMEOUT_MS,
        timeoutMaxMs: FETCH_MAX_TIMEOUT_MS,
        downloadBytes: PLUGIN_FILE_MAX_BYTES,
        downloadDefaultMs: PLUGIN_DOWNLOAD_TIMEOUT_MS,
        heldFiles: PLUGIN_FILES_HELD_MAX,
        heldBytes: PLUGIN_FILES_HELD_BYTES,
        heldMs: PLUGIN_FILE_TTL_MS,
        frameBytes: PLUGIN_WS_LIMITS.maxFrameBytes,
      },
      tools: { ...PLUGIN_TOOL_LIMITS, resultChars: TOOL_RESULT_CHARS },
      hooks: {
        textChars: HOOK_TEXT_CHARS,
        attachments: ATTACH_ITEMS,
        attachmentChars: ATTACH_ITEM_CHARS,
        attachmentTotalChars: ATTACH_TOTAL_CHARS,
        denialChars: DENIAL_REASON_CHARS,
      },
      views: PLUGIN_VIEW_LIMITS,
      pages: PLUGIN_PAGE_LIMITS,
      jobs: PLUGIN_JOB_LIMITS,
      media: {
        items: MEDIA_LIMITS.items,
        fileBytes: MEDIA_LIMITS.fileBytes,
        batchBytes: MEDIA_LIMITS.batchBytes,
        edge: MEDIA_LIMITS.edge,
        pixels: MEDIA_LIMITS.pixels,
        referenceMs: MEDIA_LIMITS.referenceMs,
        pickMs: MEDIA_LIMITS.pickMs,
      },
      refs: {
        ...PLUGIN_REF_LIMITS,
        searchMs: PLUGIN_REF_DEADLINE_MS,
        contentMs: PLUGIN_MENTION_CONTENT_DEADLINE_MS,
      },
      channels: PLUGIN_CHANNEL_LIMITS,
      botChannels: PLUGIN_BOT_CHANNEL_LIMITS,
      syncBackend: PLUGIN_SYNC_LIMITS,
      memoryBackend: { ...PLUGIN_MEMORY_LIMITS, ...PLUGIN_MEMORY_DEADLINES },
      remote: {
        messageBytes: TIER2_MAX_MESSAGE_BYTES,
        inboxFileBytes: PLUGIN_REMOTE_INBOX_MAX_BYTES,
      },
      projects: { asksPerTenMinutes: PLUGIN_PROJECT_ADD_RATE_LIMIT },
    })
  })

  it('matches the types an author writes against, and the frozen ones hold all that is stable', async () => {
    const current = await readFile(path.join(folder, 'index.d.ts'), 'utf8')
    const frozen = await readFile(path.join(folder, 'stable/v1.d.ts'), 'utf8')
    const stable = (entries: Record<string, Entry>): string[] =>
      sorted(Object.keys(entries).filter((name) => entries[name]!.stability === 'stable'))
    expect(declared(current, 'KettuCalls')).toEqual(sorted(Object.keys(contract.calls)))
    expect(declared(current, 'KettuEvents')).toEqual(sorted(Object.keys(contract.events)))
    expect(declared(frozen, 'KettuCalls')).toEqual(stable(contract.calls))
    expect(declared(frozen, 'KettuEvents')).toEqual(stable(contract.events))
  })

  it('exports all platform 2 extension fields with their required status', async () => {
    const types = await readFile(path.join(folder, 'v2.d.ts'), 'utf8')
    const name = contract.capabilities['yuyu.manifest@1']!.type
    const body = types.split(`export interface ${name} {`)[1]!.split('\n}\n')[0]!
    const fields = [...body.matchAll(/^ {2}(\w+)(\??): /gm)]
    expect(sorted(fields.map((match) => match[1]!))).toEqual(
      sorted(Object.keys(contract.fields['com.anzhiyu.yuyucode']!)),
    )
    expect(sorted(fields.filter((match) => !match[2]).map((match) => match[1]!))).toEqual(
      sorted(contract.platforms['2']!.required!),
    )
  })

  it('dates the script API additions shipped in 0.2.14', () => {
    const check = (group: string, table: Record<string, Entry> | undefined, keys: string): void => {
      for (const key of keys.trim().split(/\s+/)) {
        expect(table?.[key]?.since, `${group}/${key}`).toBe('0.2.14')
      }
    }
    check(
      'permissions',
      contract.permissions,
      `
        sessions.control prompt.rewrite requests.decide files.read files.write files.anywhere
        process.run native terminal git.read git.write system.notify system.open system.clipboard
        system.shortcuts background network:* network.listen models.ask providers.register
        agents.register extensions.register plugins.call workspace.read projects.paths artifacts
        memory automation bots.manage settings.write browser.control devices.control
        computer.control ssh
      `,
    )
    check(
      'calls',
      contract.calls,
      `
        agents.register agents.unregister background.cancel background.list background.schedule
        extensions.addCommand extensions.addMcpServer extensions.addSkill extensions.list
        extensions.remove files.copy files.delete files.list files.mkdir files.move files.read
        files.search files.stat files.unwatch files.watch files.write git.branches git.changes
        git.commit git.createBranch git.createPullRequest git.diff git.discard git.fetch git.log
        git.mergePullRequest git.pull git.pullRequest git.push git.stash git.status git.switch
        models.ask native.send native.start native.stop network.close network.finish network.listen
        network.open network.read network.start network.upload network.write plugins.call
        process.kill process.list process.run process.start process.write providers.register
        providers.unregister providers.update sessions.archive sessions.clearQueue sessions.fork
        sessions.get sessions.limits sessions.pin sessions.queue sessions.rename sessions.resume
        sessions.search sessions.setAgent sessions.stop sessions.unarchive system.available
        system.clipboard.read system.clipboard.write system.notify system.open
        system.shortcuts.register system.shortcuts.unregister tools.call tools.list tools.read
        ui.focusSession ui.openArtifact ui.openView ui.postMessage ui.setBadge ui.setItem ui.toast
        usage.buckets.list views.refresh workspace.agents workspace.artifacts workspace.bots
        workspace.commands workspace.mcpServers workspace.projects workspace.roles
        workspace.routines workspace.tasks workspace.workflows
      `,
    )
    check(
      'events',
      contract.events,
      `
        ui.message slot.run slot.item slot.search slot.export network.request models.delta
        background.wake system.notificationClicked system.shortcut session.created session.renamed
        session.archived session.unarchived session.activityChanged session.output
        session.beforeTool workspace.changed files.changed process.output process.exit git.changed
        native.message native.exited
      `,
    )
    check('fields/sh.kettu', contract.fields['sh.kettu'], 'slots background provides requires')
    check('fields/settings', contract.fields['settings'], 'min max step unit showWhen')
    check('fields/botChannels', contract.fields['botChannels'], 'roles replyReview')
  })

  it('dates the setting types and view kinds first accepted in 0.2.14', () => {
    expect(contract.values['setting.type']).toMatchObject({
      text: '0.2.14',
      number: '0.2.14',
      multiselect: '0.2.14',
      folder: '0.2.14',
      file: '0.2.14',
      model: '0.2.14',
      agent: '0.2.14',
      color: '0.2.14',
      shortcut: '0.2.14',
      date: '0.2.14',
    })
    expect(contract.values['view.kind']).toMatchObject({ page: '0.2.14', custom: '0.2.14' })
  })

  it('dates the original platform tool input types with yuyu.tools@1', () => {
    const since = contract.capabilities['yuyu.tools@1']?.since ?? 'unreleased'
    for (const type of ['string', 'number', 'integer', 'boolean', 'media[]', 'jobRef']) {
      expect(contract.values['yuyu.tools.input.type']?.[type], type).toBe(since)
    }
  })

  it('dates every accepted value whose capability has shipped', () => {
    const valueCapability: readonly (readonly [string, string])[] = [
      ['page.', 'yuyu.pages@1'],
      ['job.', 'yuyu.jobs@1'],
      ['files.', 'yuyu.files@1'],
      ['yuyu.profiles.', 'yuyu.profiles@1'],
      ['yuyu.settings.', 'yuyu.profiles@1'],
    ]
    const unreleased: string[] = []
    for (const [group, values] of Object.entries(contract.values)) {
      const match = valueCapability.find(([prefix]) => group.startsWith(prefix))
      if (!match) continue
      const capability = contract.capabilities[match[1]]
      if (!capability || capability.since === 'unreleased') continue
      for (const [value, since] of Object.entries(values)) {
        if (since === 'unreleased') unreleased.push(`${group}.${value}`)
      }
    }
    expect(unreleased).toEqual([])
  })
})
