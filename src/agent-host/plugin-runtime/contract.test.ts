// Compares the published plugin API, `packages/plugin-api/contract.json`, with the code. What the
// list may not lose is checked against the base branch by `tools/yuyu/plugin-contract.mjs`.

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BOT_CHANNEL_REPLY_MODES,
  PLUGIN_BOT_CHANNEL_EVENTS,
  PLUGIN_BOT_CHANNEL_LIMITS,
  PLUGIN_WS_EVENTS,
  PLUGIN_WS_LIMITS,
} from '@shared/plugin-bot-channels'
import { PLUGIN_CHANNEL_EVENT, PLUGIN_CHANNEL_LIMITS } from '@shared/plugin-channels'
import {
  PLUGIN_ACTION_TIMEOUT_MS,
  PLUGIN_ANSWER_TIMEOUT_MS,
  PLUGIN_BEFORE_SEND_DEADLINE_MS,
  PLUGIN_CALL_DEADLINE_MS,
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
  PLUGIN_MEMORY_DEADLINES,
  PLUGIN_MEMORY_EVENTS,
  PLUGIN_MEMORY_LIMITS,
} from '@shared/plugin-memory'
import {
  PLUGIN_LINK_CARD_TEMPLATES,
  PLUGIN_MENTION_CONTENT_DEADLINE_MS,
  PLUGIN_REF_DEADLINE_MS,
  PLUGIN_REF_EVENTS,
  PLUGIN_REF_LIMITS,
} from '@shared/plugin-refs'
import { PLUGIN_REMOTE_INBOX_MAX_BYTES, PLUGIN_REMOTE_MESSAGE_EVENT } from '@shared/plugin-remote'
import { TIER2_MAX_MESSAGE_BYTES } from '@shared/plugin-stream-bus'
import { PLUGIN_SYNC_EVENTS, PLUGIN_SYNC_LIMITS } from '@shared/plugin-sync'
import {
  PLUGIN_VIEW_EVENTS,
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
  PLUGIN_STORAGE_LIMITS,
  PLUGIN_TOOL_LIMITS,
} from '@shared/plugins'
import { MANIFEST_SURFACE } from '../plugins/manifest'
import {
  PLUGIN_FILE_MAX_BYTES,
  PLUGIN_FILE_TTL_MS,
  PLUGIN_FILES_HELD_BYTES,
  PLUGIN_FILES_HELD_MAX,
} from './files'
import { createPluginApi, PLUGIN_EVENTS, RANDOM_BYTES_MAX, type PluginApiDeps } from './functions'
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
import { PLUGIN_DAILY_START_LIMIT, PLUGIN_WORKING_LIMIT } from './sessions-api'
import { TOOL_RESULT_CHARS } from './tools'

interface Entry {
  since: string
  stability: 'stable' | 'trial'
}

interface Contract {
  api: number
  format: number
  permissions: Record<string, Entry & { risk: string }>
  calls: Record<string, Entry & { permission: string | null }>
  events: Record<string, Entry & { permission: string | null }>
  fields: Record<string, Record<string, Entry>>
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
    const api = createPluginApi({ sessions: {}, own: {}, channels: {} } as PluginApiDeps)
    expect(
      Object.fromEntries(sorted(Object.keys(api)).map((name) => [name, api[name]!.permission])),
    ).toEqual(
      Object.fromEntries(
        sorted(Object.keys(contract.calls)).map((name) => [name, contract.calls[name]!.permission]),
      ),
    )
  })

  it('lists every event, with the permission of the ones a manifest names', () => {
    expect(sorted(Object.keys(contract.events))).toEqual(
      sorted([
        ...PLUGIN_EVENTS,
        ...PLUGIN_VIEW_EVENTS,
        ...PLUGIN_REF_EVENTS,
        PLUGIN_CHANNEL_EVENT,
        ...Object.values(PLUGIN_BOT_CHANNEL_EVENTS),
        ...Object.values(PLUGIN_WS_EVENTS),
        PLUGIN_REMOTE_MESSAGE_EVENT,
        ...Object.values(PLUGIN_SYNC_EVENTS),
        ...Object.values(PLUGIN_MEMORY_EVENTS),
        ...Object.keys(PLUGIN_HOOK_EVENTS),
      ]),
    )
    for (const [name, permission] of Object.entries(PLUGIN_HOOK_EVENTS)) {
      expect(contract.events[name]?.permission, name).toBe(permission)
    }
  })

  it('lists every permission with its risk', () => {
    const risks = Object.fromEntries(
      Object.entries(contract.permissions).map(([name, { risk }]) => [name, risk]),
    )
    expect(risks).toEqual({
      'network:<domain>': permissionRisk('network:example.com'),
      ...Object.fromEntries(PLUGIN_PERMISSIONS.map((name) => [name, permissionRisk(name)])),
    })
    const named = [...Object.values(contract.calls), ...Object.values(contract.events)]
    for (const { permission } of named) {
      if (permission === null || permission === 'network') continue
      expect(Object.keys(contract.permissions)).toContain(permission)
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
        'link.template': PLUGIN_LINK_CARD_TEMPLATES,
        'bot.replyMode': BOT_CHANNEL_REPLY_MODES,
        'network.method': METHODS,
      }),
    )
  })

  it('lists the limits the host holds a plugin to', () => {
    const values = Object.fromEntries(
      Object.entries(contract.limits).map(([group, limit]) => [group, limit.values]),
    )
    expect(values).toEqual({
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
      storage: PLUGIN_STORAGE_LIMITS,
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
        sockets: PLUGIN_WS_LIMITS.maxSockets,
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
      refs: {
        ...PLUGIN_REF_LIMITS,
        searchMs: PLUGIN_REF_DEADLINE_MS,
        contentMs: PLUGIN_MENTION_CONTENT_DEADLINE_MS,
      },
      channels: PLUGIN_CHANNEL_LIMITS,
      botChannels: PLUGIN_BOT_CHANNEL_LIMITS,
      syncBackend: PLUGIN_SYNC_LIMITS,
      memoryBackend: { ...PLUGIN_MEMORY_LIMITS, ...PLUGIN_MEMORY_DEADLINES },
      sessions: { working: PLUGIN_WORKING_LIMIT, startsPerDay: PLUGIN_DAILY_START_LIMIT },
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
})
