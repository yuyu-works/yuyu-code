// High-risk changes require confirmation for the whole batch, even in Full access.
// Bot work sessions cannot show settings cards. Secrets, paths and actions stay off limits.

import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js'
import { isAgentId, type AgentId } from '@shared/agents'
import { CONTROL_WAIT_MS } from '@shared/control'
import type { SettingFacts, SettingsSnapshot } from '@shared/host-control'
import type { ModeRank } from '@shared/permission-modes'
import type { Platform } from '@shared/platform'
import { TOOL_CLOSED } from '@shared/plugin-tools'
import { lockedNow } from '@shared/proxy-text'
import type { SettingsFile, SettingsPatch } from '@shared/settings'
import { heldSinceCall, type GateAction, type GateDecision } from '../permission-gates'
import {
  asksAlways,
  CATALOG,
  changeable,
  coerce,
  keywordKeys,
  literalWords,
  mergePatches,
  optionsOf,
  optionWords,
  parseToolId,
  platformKey,
  settingsPlace,
  present,
  presentRows,
  rowTarget,
  sameValue,
  toolId,
  type CatalogContext,
  type CatalogEntry,
  type SettingId,
  type SettingScalar,
  type CatalogSection,
} from '@shared/settings-catalog'
import { setsApprovals } from '@shared/settings-catalog-plugins'
import {
  closedSetting,
  NO_WIDER_THAN_AUTO,
  pluginAccess,
  startModeRank,
} from '@shared/settings-plugins'
import type { SettingChangeItem, SettingsChangeOutcome } from '@shared/thread'
import { matchesWords } from '@shared/word-match'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text' // yuyu: ours
import type { Caller } from '../artifacts/tools'
import { callingPlugin } from '../session-tools/plugin-caller'
import { widerThanAllowed } from '../sessions/plugin-steering'
import { fields, Refusal, StaleUndo } from './changes'
import {
  applySteps,
  assignments,
  ASSIGN_WORKFLOW_STEPS,
  previewSteps,
  workflowStepsTool,
  type WorkflowStepsDeps,
} from './workflow-steps'

export { ASSIGN_WORKFLOW_STEPS, StaleUndo }
export const FIND_SETTINGS = 'find_settings'
export const OPEN_SETTINGS = 'open_settings'
export const CHANGE_SETTINGS = 'change_settings'
/** Allowed when the agent starts: Kettu's own card is the only ask. */
export const SETTINGS_TOOL_NAMES = [
  FIND_SETTINGS,
  OPEN_SETTINGS,
  CHANGE_SETTINGS,
  ASSIGN_WORKFLOW_STEPS,
]
/** How long a card waits before nothing changes. */
export const SETTINGS_WAIT_MS = 10 * 60_000
/** The rows one call may change. */
export const MAX_CHANGES = 20
/** The rows a search lists in full, with their descriptions and values. */
const MAX_FOUND = 40
const QUERY_CHARS = 200
const ID_CHARS = 200
const VALUE_CHARS = 2048

export const SETTINGS_TOOLS: Tool[] = [
  {
    name: FIND_SETTINGS,
    title: "Find Kettu's settings",
    description:
      "Finds rows of Kettu's Settings page by words in any language, matched as the page's own " +
      'search matches them, with each row’s place, name in the user’s language and in English, ' +
      'current value, the values it takes and whether you may change it. Without words it lists ' +
      'every section and its rows. These are the settings of the computer this session runs on. ' +
      'Secrets read only as set or not set; lists give only their count.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          maxLength: QUERY_CHARS,
          description: 'Words to find, such as "dark mode" or "深色"; empty lists every row.',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: OPEN_SETTINGS,
    title: 'Open Kettu’s Settings at a row',
    description:
      'Opens Settings at a row in the Kettu window that shows this session, and flashes it, as ' +
      'a search result does: for a row you may not change, such as a sign-in, a secret, a path ' +
      'or an action, so the user does it there. With no desktop window showing this session it ' +
      'opens nothing and says so; then tell the user where the row is.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          minLength: 1,
          maxLength: ID_CHARS,
          description: 'The row’s id from find_settings, such as appearance.color-mode.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: CHANGE_SETTINGS,
    title: "Change Kettu's settings",
    description:
      "Changes one or several rows of Kettu's settings, all of them or none, only when the user " +
      'asked for it. Only a top-level session the user started or a direct chat with their Bot ' +
      'can apply ordinary settings without a card, in Full access or when direct changes are allowed. ' +
      'High-risk changes always require confirmation, even in Full access. Bot work sessions ' +
      'cannot change settings and must refer the request to the main chat. ' +
      'When a card appears, the user has up to 10 minutes to respond. This call returns within ' +
      'a minute. If it says the user has not answered yet, ' +
      'call it again with the same changes, which shows no second card and returns what became of ' +
      'this one. A value the row does not take is an error that lists the values it does. Secrets, ' +
      'paths and actions never change here: use open_settings so the user does them.',
    inputSchema: {
      type: 'object',
      properties: {
        changes: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_CHANGES,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', minLength: 1, maxLength: ID_CHARS },
              value: {
                anyOf: [
                  { type: 'boolean' },
                  { type: 'number' },
                  { type: 'string' },
                  { type: 'null' },
                ],
                description:
                  'One of the values find_settings lists for the row: true or false for a ' +
                  'switch, a choice’s value, a whole number or a text; null for a choice’s ' +
                  'default where it has one.',
              },
            },
            required: ['id', 'value'],
            additionalProperties: false,
          },
        },
      },
      required: ['changes'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  workflowStepsTool,
]

const NAMES = new Set(SETTINGS_TOOL_NAMES)

export function isSettingsToolName(name: string): boolean {
  return NAMES.has(name)
}

type Words = (key: string, params?: Record<string, string | number>) => string

/** What a card asks, as the host adds it to the thread. */
export interface SettingsAsk {
  items: SettingChangeItem[]
}

interface SettingsConfirmation {
  decision: 'change'
  remote?: boolean
}

/** The user's answer to a card, or how it ended without one. */
export type SettingsAnswer = SettingsConfirmation | { decision: 'keep' | 'expired' | 'ended' }

/** What the host knows of itself beyond the settings file, for the catalog and its facts. */
export interface LocalFacts {
  agents: CatalogContext['agents']
  harnesses: CatalogContext['harnesses']
  modes: CatalogContext['modes']
  plugins: CatalogContext['plugins']
  memoryBackends?: CatalogContext['memoryBackends']
  facts: SettingFacts
}

export interface SettingsToolsDeps {
  platform: Platform
  workflowSteps?: WorkflowStepsDeps
  /** The settings and the owner's facts, from main or the daemon. */
  read(): Promise<SettingsSnapshot>
  /** Applies a patch with the Settings page's checks; throws the owner's reason when refused. */
  apply(patch: SettingsPatch, remote: boolean): Promise<SettingsSnapshot>
  /** Sets a setting a plugin declares, kept in the plugin's own record; throws why it cannot. */
  setPluginSetting(pluginId: string, key: string, value: SettingScalar): Promise<void>
  /**
   * How far the user lets a plugin's sessions with the agent go. It follows the start mode a plugin
   * may change, so without this check a plugin could let itself go further.
   */
  pluginCeiling?(pluginId: string, agentId: AgentId): Promise<ModeRank>
  /** Updates a MemoryService routing setting (`memory.defaultBackend` / `memory.layerOverrides.*`). */
  setMemorySetting?(id: SettingId, value: SettingScalar): Promise<void>
  local(): Promise<LocalFacts>
  /**
   * Whether the session may apply non-sensitive settings directly without a card: an owner-direct
   * user session or personal Bot main chat not in read-only or plan mode.
   */
  directAccess(sessionId: string): boolean
  /** Only an identified local user turn may make local-only edits without a card. */
  localTurn?(sessionId: string): boolean
  /**
   * Kettu's shared gate for the session (`gateFor`): `allow` applies ordinary settings directly;
   * `default` keeps the rule above. The rows that always ask do so whatever it says.
   */
  gate?(sessionId: string, action: GateAction): GateDecision
  /** True when the caller is a Bot work session (which cannot present settings confirmation cards). */
  isBotWork?(sessionId: string): boolean
  /** Adds the card to the thread; null for a session Kettu holds no thread for. */
  ask(
    sessionId: string,
    ask: SettingsAsk,
  ): { entryId: string; answer: Promise<SettingsAnswer> } | null
  /** Adds the line of a change made without asking; null for a session without a thread. */
  recorded(sessionId: string, items: SettingChangeItem[]): string | null
  settle(sessionId: string, entryId: string, outcome: SettingsChangeOutcome): void
  /** Opens Settings at the row in a desktop window showing the session; false when none does. */
  open(sessionId: string, target: SettingsTarget): boolean
  /** Words in the user's language, and in English. */
  words: Words
  english: Words
}

/** Where open_settings and View in Settings take the user. */
export interface SettingsTarget {
  section: CatalogSection
  item: string | null
  row: string
  /** A row of the desktop app's own, which a window showing another host's session lacks. */
  desktop: boolean
}

interface Row {
  id: SettingId
  item: string | null
  entry: CatalogEntry
}

/** A card a call opened, which the agent's next call with the same changes picks up. */
interface CardJob {
  tool: string
  key: string
  count: number
  confirmed: boolean
  result: Promise<CallToolResult>
}

const SECTION_TITLES: Partial<Record<CatalogSection, string>> = {
  usage: 'usage:settings.title',
}

function sectionTitle(section: CatalogSection): string {
  return SECTION_TITLES[section] ?? `sections.${section}`
}

/**
 * The section a row is in, in `words`: a part gathered into another section is named by that
 * section, and by its own name too when it is a page of its own there.
 */
function sectionWords(section: CatalogSection, words: Words): string {
  if (section === 'marketplace') return words(sectionTitle(section))
  const place = settingsPlace(section, null)
  const shown = words(sectionTitle(place.section))
  return place.item === section ? `${shown} › ${words(sectionTitle(section))}` : shown
}

/**
 * A result whose words go in its structured content too, since an agent that reads the structured
 * content alone, as Claude Code does, would miss what to do next.
 */
function reply(text: string, data: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text }], structuredContent: { message: text, ...data } }
}

function failed(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

/** A plugin asks nobody, so the rows that keep the user safe are closed to it. */
function isPlugin(caller: Caller): boolean {
  return caller.external?.transport === 'plugin'
}

/** Keys in a fixed order, so two equal objects read the same. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const o = value as Record<string, unknown>
    return `{${Object.keys(o)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(o[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export class SettingsTools {
  /** The cards calls opened, by session. */
  private readonly jobs = new Map<string, CardJob[]>()

  constructor(private readonly deps: SettingsToolsDeps) {}

  /** The session's turn ended: a later turn's call with the same changes asks again. */
  turnEnded(sessionId: string): void {
    this.jobs.delete(sessionId)
  }

  /** Serves a call; a refusal becomes a tool error whose text says why. */
  async call(caller: Caller, name: string, input: unknown): Promise<CallToolResult> {
    const deadline = Date.now() + CONTROL_WAIT_MS
    try {
      switch (name) {
        case FIND_SETTINGS:
          return await this.find(caller, input)
        case OPEN_SETTINGS:
          return await this.openRow(caller, input)
        case ASSIGN_WORKFLOW_STEPS:
          return await this.assign(caller, input, deadline)
        case CHANGE_SETTINGS:
          return await this.change(caller, input, deadline)
        default:
          throw new Error(`Unknown tool ${name}`)
      }
    } catch (error) {
      if (error instanceof Refusal) return failed(error.message)
      throw error
    }
  }

  /** Sets a change's rows back, unless one of them changed again since. */
  async undo(items: readonly SettingChangeItem[], remote = false): Promise<void> {
    if (items.some((item) => item.workflowStep)) {
      if (!this.deps.workflowSteps) throw new Refusal('This host cannot undo workflow pins.')
      return applySteps(this.deps.workflowSteps, items, 'undo')
    }
    const snapshot = await this.deps.read()
    const local = await this.deps.local()
    const ctx = this.context(snapshot, local)
    const facts = { ...snapshot.facts, ...local.facts }
    const changes: { row: Row; to: SettingScalar }[] = []
    const plugins: { row: Row; to: SettingScalar }[] = []
    const memoryItems: { row: Row; to: SettingScalar }[] = []
    for (const item of items) {
      const row = this.rowOf(item.id, ctx)
      if (
        !row ||
        !(row.entry.patch || row.entry.store === 'plugin' || row.entry.store === 'memory')
      ) {
        throw new Refusal(`${item.name} can no longer be undone here.`)
      }
      const now = this.valueOf(row, snapshot, facts) ?? null
      if (!sameValue(now, item.to.value)) {
        throw new StaleUndo(`${item.place} › ${item.name} changed again since.`)
      }
      if (row.entry.store === 'plugin') plugins.push({ row, to: item.from.value })
      else if (row.entry.store === 'memory') memoryItems.push({ row, to: item.from.value })
      else changes.push({ row, to: item.from.value })
    }
    await this.applyAll(filePatches(changes, snapshot.file), plugins, memoryItems, remote)
  }

  /** Applies what the rows are to hold, to the settings file, plugin records, and memory routing. */
  private applyItems(
    items: { row: Row; to: SettingScalar }[],
    snapshot: SettingsSnapshot,
    remote: boolean,
  ): Promise<void> {
    const plugins = items.filter(({ row }) => row.entry.store === 'plugin')
    const memoryItems = items.filter(({ row }) => row.entry.store === 'memory')
    const changes = items.filter(
      ({ row }) => row.entry.store !== 'plugin' && row.entry.store !== 'memory',
    )
    return this.applyAll(filePatches(changes, snapshot.file), plugins, memoryItems, remote)
  }

  /** Applies the file's patches, plugin settings, and memory backend routing settings. */
  private async applyAll(
    patches: SettingsPatch[],
    plugins: { row: Row; to: SettingScalar }[],
    memoryItems: { row: Row; to: SettingScalar }[],
    remote: boolean,
  ): Promise<void> {
    if (patches.length > 0) await this.deps.apply(mergePatches(patches), remote)
    for (const { row, to } of plugins) {
      const at = row.item!.indexOf(':')
      await this.deps.setPluginSetting(row.item!.slice(0, at), row.item!.slice(at + 1), to)
    }
    for (const { row, to } of memoryItems) {
      if (!this.deps.setMemorySetting) {
        throw new Refusal('Memory backend routing cannot be changed on this host.')
      }
      await this.deps.setMemorySetting(row.id, to)
    }
  }

  /** The catalog's context on this host, from the owner's snapshot and what the host knows. */
  private context(snapshot: SettingsSnapshot, local: LocalFacts): CatalogContext {
    return {
      platform: this.deps.platform,
      desktop: snapshot.desktop,
      cloud: snapshot.file.cloud.enabled,
      hasAccountStorage: snapshot.facts['account.storage'] != null,
      sharesPages: snapshot.facts['sharing.kettu'] != null,
      hasRelayRegions: snapshot.facts['remote.relay-regions'] != null,
      hasRelayNodes: snapshot.facts['hosts.relay-nodes'] != null,
      hasSponsorNodes: snapshot.facts['hosts.official-nodes-only'] != null,
      agents: local.agents,
      harnesses: local.harnesses,
      modes: local.modes,
      plugins: local.plugins,
      ...(local.memoryBackends ? { memoryBackends: local.memoryBackends } : {}),
    }
  }

  private rowOf(id: string, ctx: CatalogContext): Row | null {
    const parsed = parseToolId(id)
    if (!parsed) return null
    const entry = CATALOG[parsed.id]
    if (!present(entry, ctx, parsed.item)) return null
    return { id: parsed.id, item: parsed.item, entry }
  }

  /** How far the plugin that calls may let the agent go; the least when nothing says so. */
  private async ceilingOf(caller: Caller, agentId: string | null): Promise<ModeRank> {
    const pluginId = callingPlugin(caller)
    if (pluginId === null || !isAgentId(agentId)) return 1
    return (await this.deps.pluginCeiling?.(pluginId, agentId)) ?? 1
  }

  private async find(caller: Caller, input: unknown): Promise<CallToolResult> {
    const o = fields(input, ['query'])
    const query = o.query === undefined || o.query === null ? '' : o.query
    if (typeof query !== 'string' || query.length > QUERY_CHARS) {
      throw new Refusal(`query must be a text of at most ${QUERY_CHARS} characters.`)
    }
    const snapshot = await this.deps.read()
    const local = await this.deps.local()
    const ctx = this.context(snapshot, local)
    const facts = { ...snapshot.facts, ...local.facts }
    const words = query.trim()
    const rows = presentRows(ctx)
      .map(({ id, item }) => ({ id, item, entry: CATALOG[id] }))
      .filter((row) => !words || matchesWords(this.searchText(row, ctx), words))
    if (rows.length === 0) {
      return reply(
        `No setting matches "${words}". Try other words, or call find_settings without a query to list every row.`,
        { rows: [] },
      )
    }
    const full = words !== '' && rows.length <= MAX_FOUND
    const plugin = isPlugin(caller)
    const listed = rows.map((row) => this.describe(row, ctx, snapshot, facts, full, plugin))
    const lines: string[] = []
    let section: string | null = null
    for (const row of listed) {
      if (!full && row.section !== section) {
        section = row.section
        lines.push(`## ${row.sectionTitle}`)
      }
      lines.push(row.line)
    }
    const head = words
      ? `${rows.length} row${rows.length === 1 ? '' : 's'} match "${words}".`
      : `Every row of ${PRODUCT_NAME}'s Settings on this computer, by section.`
    return {
      content: [{ type: 'text', text: [head, ...lines].join('\n') }],
      structuredContent: { message: head, rows: listed.map((row) => row.found) },
    }
  }

  /** What search matches a row by: its words in the user's language and in English. */
  private searchText(row: Row, ctx: CatalogContext): string {
    const { entry } = row
    const parts: string[] = []
    for (const words of [this.deps.words, this.deps.english]) {
      parts.push(this.nameOf(row, ctx, words))
      const description = this.descriptionOf(row, ctx, words)
      if (description) parts.push(description)
      for (const key of keywordKeys(entry)) parts.push(words(key))
      parts.push(sectionWords(entry.section, words))
      if (entry.group) parts.push(words(platformKey(entry.group, ctx.platform)))
    }
    const item = this.itemName(row, ctx)
    if (item) parts.push(item)
    return parts.join(' ')
  }

  private itemName(row: Row, ctx: CatalogContext): string | null {
    if (row.item === null) return null
    if (row.entry.item === 'plugin') {
      const id = row.item.slice(0, row.item.indexOf(':'))
      return ctx.plugins.find((plugin) => plugin.id === id)?.title ?? id
    }
    return (
      (row.entry.item === 'agent'
        ? ctx.agents.find((agent) => agent.id === row.item)?.name
        : ctx.harnesses.find((harness) => harness.id === row.item)?.name) ?? row.item
    )
  }

  /** A row's name: the plugin's own words for its settings, else the catalog's. */
  private nameOf(row: Row, ctx: CatalogContext, words: Words): string {
    return (
      literalWords(row.entry, ctx, row.item)?.name ??
      words(platformKey(row.entry.name, ctx.platform))
    )
  }

  private descriptionOf(row: Row, ctx: CatalogContext, words: Words): string | undefined {
    const literal = literalWords(row.entry, ctx, row.item)
    if (literal) return literal.description
    const { entry } = row
    return entry.description
      ? words(platformKey(entry.description, ctx.platform), entry.params?.(ctx.platform))
      : undefined
  }

  /** Where a card and its line put a row: its section and the item's page, without its group. */
  private section(row: Row, ctx: CatalogContext, words: Words): string {
    const item = this.itemName(row, ctx)
    const section = sectionWords(row.entry.section, words)
    return item ? `${section} › ${item}` : section
  }

  /** Where a row is, its section, the item's page and its group, in `words`. */
  private place(row: Row, ctx: CatalogContext, words: Words): string {
    const parts = [sectionWords(row.entry.section, words)]
    const item = this.itemName(row, ctx)
    if (item) parts.push(item)
    else if (row.entry.group) parts.push(words(platformKey(row.entry.group, ctx.platform)))
    return parts.join(' › ')
  }

  /** The value the row holds now; undefined when the host could not read it. */
  private valueOf(
    row: Row,
    snapshot: SettingsSnapshot,
    facts: SettingFacts,
  ): SettingScalar | undefined {
    if (row.entry.get) return row.entry.get(snapshot.file, row.item)
    const fact = facts[toolId(row.id, row.item)]
    return fact === undefined ? undefined : fact
  }

  /** A value as the page writes it; a secret only as set or not, whatever the value. */
  private valueText(
    row: Row,
    value: SettingScalar | undefined,
    ctx: CatalogContext,
    words: Words,
  ): string {
    const { entry } = row
    if (entry.kind === 'secret') {
      return words(
        value === true || (typeof value === 'string' && value !== '')
          ? 'agentSettings.set'
          : 'agentSettings.notSet',
      )
    }
    if (value === undefined) return ''
    if (entry.kind === 'switch') return words(value ? 'agentSettings.on' : 'agentSettings.off')
    if (entry.kind === 'choice') {
      const option = optionsOf(entry, ctx, row.item).find((o) => sameValue(o.value, value))
      if (option) return this.label(option.label, ctx, words)
    }
    const labelKey = entry.valueLabel?.(value)
    if (labelKey) return words(labelKey)
    if (value === null && entry.kind === 'number' && entry.nullable) {
      return words('agentSettings.unlimited')
    }
    if (value === null || value === '') return words('agentSettings.notSet')
    if (typeof value === 'boolean') return words(value ? 'agentSettings.on' : 'agentSettings.off')
    return String(value)
  }

  private label(
    label: Parameters<typeof optionWords>[0],
    ctx: CatalogContext,
    words: Words,
  ): string {
    return (
      optionWords(label, ctx.platform) ??
      words('key' in label ? label.key : '', 'key' in label ? label.params : undefined)
    )
  }

  /** Whether every change of the row asks the user in a card, whatever the session may do. */
  private alwaysAsks({ entry, item }: Row, ctx: CatalogContext): boolean {
    return entry.access === 'ask' || (entry.store === 'plugin' && setsApprovals(ctx, item))
  }

  private access(
    row: Row,
    ctx: CatalogContext,
    file: SettingsSnapshot['file'],
    plugin: boolean,
  ): { may: 'yes' | 'asks' | 'no'; how: string } {
    const { entry } = row
    const closed = plugin ? closedSetting(entry) : null
    if (closed) {
      return {
        may: 'no',
        how: `closed to plugins: ${TOOL_CLOSED[closed]}; only the user changes it, on the page`,
      }
    }
    if (plugin && entry.access === 'ask') {
      return {
        may: 'no',
        how: 'closed to plugins: it always requires user confirmation in a card; only the user changes it, on the page',
      }
    }
    if (plugin && changeable(entry) && !lockedNow(row.id, file, row.item)) {
      const limit = pluginAccess(entry)
      const only = typeof limit === 'object' ? `, to ${limit.only}` : ''
      return { may: 'yes', how: `a plugin may change it${only}; it applies at once` }
    }
    if (changeable(entry) && !lockedNow(row.id, file, row.item)) {
      if (entry.access === 'raise') {
        return {
          may: 'yes',
          how: 'Raising it always requires confirmation. Lowering it follows the ordinary change_settings rules.',
        }
      }
      return this.alwaysAsks(row, ctx)
        ? {
            may: 'asks',
            how: 'you may change it when the user asks; it always asks the user in a card in every mode',
          }
        : {
            may: 'yes',
            how: 'Use change_settings when the user asks. A direct change includes inline Undo. Otherwise the user must confirm.',
          }
    }
    switch (entry.kind) {
      case 'secret':
        return {
          may: 'no',
          how: 'a secret: only whether it is set; the user sets it on the page, open_settings takes them there',
        }
      case 'path':
        return {
          may: 'no',
          how: 'a path picked only in a system dialog; open_settings takes the user there',
        }
      case 'action':
        return {
          may: 'no',
          how: 'an action the user takes on the page; open_settings takes them there',
        }
      case 'list':
        return { may: 'no', how: 'a list: only its count here; open_settings takes the user to it' }
      default:
        return lockedNow(row.id, file, row.item)
          ? { may: 'no', how: 'it holds a password, so the user changes it on the page' }
          : {
              may: 'no',
              how: 'read only: the user changes it on the page, open_settings takes them there',
            }
    }
  }

  private describe(
    row: Row,
    ctx: CatalogContext,
    snapshot: SettingsSnapshot,
    facts: SettingFacts,
    full: boolean,
    plugin: boolean,
  ) {
    const { entry } = row
    const id = toolId(row.id, row.item)
    const t = this.deps.words
    const en = this.deps.english
    const name = this.nameOf(row, ctx, t)
    const english = this.nameOf(row, ctx, en)
    const place = this.place(row, ctx, t)
    const value = this.valueOf(row, snapshot, facts)
    const text = this.valueText(row, value, ctx, t)
    const access = this.access(row, ctx, snapshot.file, plugin)
    const limit = plugin ? pluginAccess(entry) : 'open'
    const takes =
      access.may === 'no'
        ? undefined
        : entry.kind === 'choice'
          ? optionsOf(entry, ctx, row.item)
              .filter((o) => typeof limit !== 'object' || limit.allows(o.value, ctx, row.item))
              .map((o) => ({
                value: o.value,
                label: this.label(o.label, ctx, t),
              }))
          : entry.kind === 'switch'
            ? [
                { value: true, label: t('agentSettings.on') },
                { value: false, label: t('agentSettings.off') },
              ]
            : undefined
    const own = entry.own?.(ctx, row.item)
    const description = full ? this.descriptionOf(row, ctx, t) : undefined
    // A secret's value, whatever the owner sent, goes out only as whether it is set.
    const shown = entry.kind === 'secret' ? undefined : value
    const bits = [
      text
        ? `value: ${text}${shown !== undefined && typeof shown !== 'boolean' && String(shown) !== text ? ` (${JSON.stringify(shown)})` : ''}`
        : entry.kind === 'action'
          ? null
          : 'value: not read here',
      takes && takes.length > 0
        ? `takes ${takes.map((o) => `${JSON.stringify(o.value)} (${o.label})`).join(', ')}`
        : own && access.may !== 'no'
          ? `takes ${own.takes}`
          : entry.kind === 'number' && access.may !== 'no'
            ? entry.nullable
              ? `takes a whole number from ${entry.min} to ${entry.max}, or null for unlimited`
              : `takes a whole number from ${entry.min} to ${entry.max}`
            : entry.kind === 'text' && access.may !== 'no'
              ? `takes a text of at most ${entry.chars} characters, "" to clear it`
              : null,
      access.how,
    ].filter((bit): bit is string => bit !== null)
    const englishPart = english !== name ? ` (${english})` : ''
    const line =
      `- ${id}: ${place} › ${name}${englishPart}` +
      (description ? `\n  ${description}` : '') +
      `\n  ${bits.join('; ')}`
    return {
      line,
      section: entry.section,
      sectionTitle: sectionWords(entry.section, t),
      found: {
        id,
        place,
        name,
        englishName: english,
        ...(description ? { description } : {}),
        ...(shown !== undefined ? { value: shown } : {}),
        ...(text ? { valueText: text } : {}),
        ...(takes ? { values: takes } : {}),
        change: access.may,
        access: access.how,
      },
    }
  }

  private async openRow(caller: Caller, input: unknown): Promise<CallToolResult> {
    const o = fields(input, ['id'])
    if (typeof o.id !== 'string' || o.id.length === 0 || o.id.length > ID_CHARS) {
      throw new Refusal('id must be a row id from find_settings.')
    }
    const snapshot = await this.deps.read()
    const local = await this.deps.local()
    const ctx = this.context(snapshot, local)
    const row = this.rowOf(o.id, ctx)
    if (!row)
      throw new Refusal(
        `There is no setting ${o.id} on this computer. Call find_settings for the rows.`,
      )
    const place = `${this.place(row, ctx, this.deps.words)} › ${this.nameOf(row, ctx, this.deps.words)}`
    const target = rowTarget(row.entry, row.item)
    const opened = this.deps.open(caller.sessionId, {
      section: row.entry.section,
      item: target.item,
      row: target.row,
      desktop: row.entry.part === 'desktop',
    })
    // A plugin's settings are on its page in the Marketplace, not in Settings.
    const where = row.entry.section === 'marketplace' ? place : `Settings › ${place}`
    const text = opened
      ? `Opened ${where} in the window that shows this session.`
      : `No ${PRODUCT_NAME} desktop window shows this session now, so nothing opened. Tell the user it is in ${where}.`
    return reply(text, { opened, place })
  }

  private direct(sessionId: string): boolean {
    return (
      this.deps.gate?.(sessionId, 'settings.change') === 'allow' ||
      this.deps.directAccess(sessionId)
    )
  }

  private async assign(caller: Caller, input: unknown, deadline: number): Promise<CallToolResult> {
    const steps = this.deps.workflowSteps
    const { sessionId } = caller
    const owner = () =>
      !caller.external &&
      !caller.subagent &&
      !this.deps.isBotWork?.(sessionId) &&
      steps?.owner(sessionId)
    if (!steps || !owner()) throw new Refusal(this.deps.words('agentSettings.workflow.owner'))
    const direct = heldSinceCall(() => this.direct(sessionId))
    const changes = assignments(input)
    const key =
      ASSIGN_WORKFLOW_STEPS +
      stable(
        [...changes].sort(
          (a, b) => a.workflowId.localeCompare(b.workflowId) || a.stepId.localeCompare(b.stepId),
        ),
      )
    const waiting = this.jobs.get(sessionId)?.find((job) => job.key === key)
    if (waiting) return this.follow(sessionId, waiting, deadline)
    const { items, skipped } = await previewSteps(steps, changes)
    if (!owner()) throw new Refusal(this.deps.words('agentSettings.workflow.owner'))
    const already = skipped.length ? ` Skipped input steps: ${skipped.join(', ')}.` : ''
    if (!items.length) return reply(`Nothing to change.${already}`, { changed: false, skipped })
    return this.applyOrAsk(caller, key, deadline, items, already, direct(), (confirmed) =>
      applySteps(steps, items, () => {
        if (!owner() || (!confirmed && !direct())) {
          throw new Refusal(this.deps.words('agentSettings.workflow.owner'))
        }
      }),
    )
  }

  private async change(caller: Caller, input: unknown, deadline: number): Promise<CallToolResult> {
    if (this.deps.isBotWork?.(caller.sessionId)) {
      throw new Refusal(
        `A Bot work session cannot change ${PRODUCT_NAME} settings or show settings confirmation cards. ` +
          'Report the requested setting change back to the Bot main conversation so it can handle it with the user.',
      )
    }
    const o = fields(input, ['changes'])
    const list = o.changes
    if (!Array.isArray(list) || list.length === 0 || list.length > MAX_CHANGES) {
      throw new Refusal(`changes must list from 1 to ${MAX_CHANGES} rows.`)
    }
    const asked: { id: string; value: unknown }[] = list.map((change, i) => {
      const c = fields(change, ['id', 'value'])
      if (typeof c.id !== 'string' || c.id.length === 0 || c.id.length > ID_CHARS) {
        throw new Refusal(`changes[${i}].id must be a row id from find_settings.`)
      }
      if (!('value' in c)) throw new Refusal(`changes[${i}].value is missing.`)
      if (typeof c.value === 'string' && c.value.length > VALUE_CHARS) {
        throw new Refusal(`changes[${i}].value is too long.`)
      }
      return { id: c.id, value: c.value }
    })
    const key = stable([...asked].sort((a, b) => a.id.localeCompare(b.id)))
    const waiting = this.jobs.get(caller.sessionId)?.find((job) => job.key === key)
    if (waiting) return this.follow(caller.sessionId, waiting, deadline)

    const localTurn = heldSinceCall(() => this.deps.localTurn?.(caller.sessionId) === true)
    const snapshot = await this.deps.read()
    const local = await this.deps.local()
    const ctx = this.context(snapshot, local)
    const facts = { ...snapshot.facts, ...local.facts }
    const plugin = isPlugin(caller)
    const seen = new Set<string>()
    const items: { row: Row; to: SettingScalar; from: SettingScalar; item: SettingChangeItem }[] =
      []
    const problems: string[] = []
    const unchanged: string[] = []
    for (const change of asked) {
      const row = this.rowOf(change.id, ctx)
      if (!row) {
        problems.push(
          `${change.id}: there is no such setting on this computer; call find_settings for the rows.`,
        )
        continue
      }
      const id = toolId(row.id, row.item)
      if (seen.has(id)) {
        problems.push(`${id}: named twice.`)
        continue
      }
      seen.add(id)
      const place = this.place(row, ctx, this.deps.words)
      const name = this.nameOf(row, ctx, this.deps.words)
      const access = this.access(row, ctx, snapshot.file, plugin)
      if (access.may === 'no') {
        problems.push(`${id} (${place} › ${name}): ${access.how}.`)
        continue
      }
      const coerced = coerce(row.entry, ctx, row.item, change.value)
      if ('error' in coerced) {
        problems.push(`${id} (${place} › ${name}) ${coerced.error}.`)
        continue
      }
      const limit = plugin ? pluginAccess(row.entry) : 'open'
      if (typeof limit === 'object' && !limit.allows(coerced.value, ctx, row.item)) {
        problems.push(
          `${id} (${place} › ${name}): a plugin may set only ${limit.only}, since ` +
            `${TOOL_CLOSED.trust}; ${JSON.stringify(coerced.value)} is not known to be one.`,
        )
        continue
      }
      if (limit === NO_WIDER_THAN_AUTO) {
        const ceiling = await this.ceilingOf(caller, row.item)
        const rank = startModeRank(coerced.value, ctx, row.item)
        if (rank === null || rank > ceiling) {
          problems.push(
            `${id} (${place} › ${name}): ${widerThanAllowed(ceiling, String(coerced.value))}`,
          )
          continue
        }
      }
      const from = this.valueOf(row, snapshot, facts) ?? null
      if (sameValue(from, coerced.value)) {
        unchanged.push(`${place} › ${name}`)
        continue
      }
      const warningKey =
        asksAlways(row.entry, from, coerced.value) && row.entry.warning
          ? row.entry.warning
          : row.entry.store === 'plugin' && setsApprovals(ctx, row.item)
            ? 'agentSettings.warning.pluginApprovalRules'
            : undefined
      const warning = warningKey ? this.deps.words(warningKey) : undefined
      items.push({
        row,
        from,
        to: coerced.value,
        item: {
          id,
          place: this.section(row, ctx, this.deps.words),
          name,
          from: { value: from, text: this.valueText(row, from, ctx, this.deps.words) },
          to: {
            value: coerced.value,
            text: this.valueText(row, coerced.value, ctx, this.deps.words),
          },
          ...(warning ? { warning } : {}),
          section: row.entry.section,
          ...rowTarget(row.entry, row.item),
        },
      })
    }
    if (problems.length > 0) {
      throw new Refusal(['Nothing was changed:', ...problems].join('\n'))
    }
    if (items.length === 0) {
      return reply(
        `Nothing to change: ${unchanged.join(', ')} already ${unchanged.length === 1 ? 'has' : 'have'} that value.`,
        { changed: false },
      )
    }
    const already = unchanged.length > 0 ? ` ${unchanged.join(', ')} already had that value.` : ''
    const askAlways = items.some(
      ({ row, from, to }) => this.alwaysAsks(row, ctx) || asksAlways(row.entry, from, to),
    )
    return this.applyOrAsk(
      caller,
      key,
      deadline,
      items.map(({ item }) => item),
      already,
      this.direct(caller.sessionId) && !askAlways,
      async (answer) =>
        this.applyItems(
          items,
          answer ? await this.deps.read() : snapshot,
          answer ? answer.remote === true : !localTurn(),
        ),
    )
  }

  private async applyOrAsk(
    caller: Caller,
    key: string,
    deadline: number,
    items: SettingChangeItem[],
    already: string,
    direct: boolean,
    apply: (answer?: SettingsConfirmation) => Promise<void>,
  ): Promise<CallToolResult> {
    const waiting = this.jobs.get(caller.sessionId)?.find((job) => job.key === key)
    if (waiting) return this.follow(caller.sessionId, waiting, deadline)
    if (direct) {
      try {
        await apply()
      } catch (error) {
        throw new Refusal(`Nothing was changed: ${(error as Error).message}`)
      }
      const line = this.deps.recorded(caller.sessionId, items)
      return changedResult(items, false, already, line !== null)
    }
    if (isPlugin(caller)) {
      throw new Refusal(
        'A plugin cannot confirm settings changes in a card; only the user changes these settings.',
      )
    }
    const card = this.deps.ask(caller.sessionId, { items })
    if (!card) throw new Refusal('This session is not open, so it shows no card.')
    const job: CardJob = {
      tool: items[0]?.workflowStep ? ASSIGN_WORKFLOW_STEPS : CHANGE_SETTINGS,
      key,
      count: items.length,
      confirmed: false,
      result: card.answer.then((answer) => {
        job.confirmed = answer.decision === 'change'
        return this.answered(caller.sessionId, card.entryId, items, answer, already, apply)
      }),
    }
    job.result.catch(() => {})
    this.jobs.set(caller.sessionId, [...(this.jobs.get(caller.sessionId) ?? []), job])
    return this.follow(caller.sessionId, job, deadline)
  }

  /** Applies what the user confirmed to the settings as they are then, or says why not. */
  private async answered(
    sessionId: string,
    entryId: string,
    items: SettingChangeItem[],
    answer: SettingsAnswer,
    already: string,
    apply: (answer?: SettingsConfirmation) => Promise<void>,
  ): Promise<CallToolResult> {
    if (answer.decision !== 'change') {
      const text =
        answer.decision === 'keep'
          ? "The user chose Don't change. Nothing changed; do not change these again unless they ask."
          : answer.decision === 'expired'
            ? 'The user did not answer within 10 minutes, so nothing changed.'
            : 'The turn ended before the user answered, so nothing changed.'
      return reply(text, { changed: false })
    }
    try {
      await apply(answer)
    } catch (error) {
      const message = (error as Error).message
      this.deps.settle(sessionId, entryId, { kind: 'failed', message })
      throw new Refusal(
        `The user pressed Change, but ${PRODUCT_NAME} could not apply it: ${message}`,
      )
    }
    this.deps.settle(sessionId, entryId, { kind: 'changed' })
    return changedResult(items, true, already)
  }

  /** The card's outcome once it has one, or by the deadline that the user has not answered yet. */
  private async follow(sessionId: string, job: CardJob, deadline: number): Promise<CallToolResult> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()))
    })
    try {
      const result = await Promise.race([job.result, late])
      if (result === null) return stillWaiting(job)
      this.done(sessionId, job)
      return result
    } catch (error) {
      this.done(sessionId, job)
      if (error instanceof Refusal) return failed(error.message)
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  private done(sessionId: string, job: CardJob): void {
    const left = (this.jobs.get(sessionId) ?? []).filter((other) => other !== job)
    if (left.length > 0) this.jobs.set(sessionId, left)
    else this.jobs.delete(sessionId)
  }
}

/**
 * The patches that set `changes` in order, each made from the settings the ones before it leave,
 * since rows of one list each patch the whole list.
 */
function filePatches(
  changes: readonly { row: Row; to: SettingScalar }[],
  file: SettingsFile,
): SettingsPatch[] {
  let current = file
  return changes.map(({ row, to }) => {
    const patch = row.entry.patch!(to, current, row.item)
    current = mergePatches([current as unknown as SettingsPatch, patch]) as unknown as SettingsFile
    return patch
  })
}

function changedResult(
  items: SettingChangeItem[],
  asked: boolean,
  already: string,
  /** The thread shows the change; a caller without a session has none. */
  inThread = true,
): CallToolResult {
  const lines = items.map(
    (item) => `${item.place} › ${item.name}: ${item.from.text} → ${item.to.text}`,
  )
  const text =
    `${asked ? 'The user pressed Change. ' : ''}Changed ${lines.join('; ')}.${already} ` +
    `It takes effect at once${inThread ? '; the thread shows a line the user can undo' : ''}.`
  const assignments = items.flatMap(({ workflowStep, to }) => {
    if (!workflowStep) return []
    const pin = typeof to.value === 'string' ? JSON.parse(to.value) : null
    return [
      {
        workflow_id: workflowStep.workflowId,
        step_id: workflowStep.stepId,
        pin: pin && { agent: pin.agentId, model: pin.model, effort: pin.effort },
      },
    ]
  })
  return reply(text, {
    changed: true,
    rows: items.map((item) => item.id),
    ...(assignments.length ? { assignments } : {}),
  })
}

function stillWaiting(job: CardJob): CallToolResult {
  const rows = `${job.count} setting${job.count === 1 ? '' : 's'}`
  const text = job.confirmed
    ? `The user pressed Change and ${PRODUCT_NAME} is applying it. Call ${job.tool} again with the same changes for the outcome.`
    : `The user has not answered the card to change ${rows} yet, and nothing changed. Call ${job.tool} again with the same changes to keep waiting on the same card; it shows no second one.`
  return reply(text, { waiting: true, confirmed: job.confirmed })
}
