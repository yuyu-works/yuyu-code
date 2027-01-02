// The words of the templates a host sends beside its own text (message-templates.ts), in the
// language of whoever reads them: a window, main's notifications and the web client's service
// worker all show what another computer sends. Text is worded as it is shown, so it follows a
// switch of language. It reads the catalogs itself, as i18next would have to run in each of those.

import {
  antigravity as antigravityEn,
  attention as attentionEn,
  bot as botEn,
  claude as claudeEn,
  codebuddy as codebuddyEn,
  codex as codexEn,
  commands as commandsEn,
  dsh as dshEn,
  elicitation as elicitationEn,
  grok as grokEn,
  joined as joinedEn,
  notice as noticeEn,
  omp as ompEn,
  openclaw as openclawEn,
  opencode as opencodeEn,
  permission as permissionEn,
  pi as piEn,
  planLimitNotice as planLimitNoticeEn,
  planWindow as planWindowEn,
  planWindowInText as planWindowInTextEn,
  project as projectEn,
  roles as rolesEn,
  routines as routinesEn,
  session as sessionEn,
  tasks as tasksEn,
  workflowFile as workflowFileEn,
  worktree as worktreeEn,
  zcode as zcodeEn,
} from './locales/en/host.json'
import { push as pushEn } from './locales/en/hosts.json'
import { market as marketEn } from './locales/en/main.json'
import {
  detect as detectEn,
  turnFailure as turnFailureEn,
  turnRetry as turnRetryEn,
  yuyuMode as modesEn,
} from './locales/en/yuyu.json'
import {
  antigravity as antigravityZhCN,
  attention as attentionZhCN,
  bot as botZhCN,
  claude as claudeZhCN,
  codebuddy as codebuddyZhCN,
  codex as codexZhCN,
  commands as commandsZhCN,
  dsh as dshZhCN,
  elicitation as elicitationZhCN,
  grok as grokZhCN,
  joined as joinedZhCN,
  notice as noticeZhCN,
  omp as ompZhCN,
  openclaw as openclawZhCN,
  opencode as opencodeZhCN,
  permission as permissionZhCN,
  pi as piZhCN,
  planLimitNotice as planLimitNoticeZhCN,
  planWindow as planWindowZhCN,
  planWindowInText as planWindowInTextZhCN,
  project as projectZhCN,
  roles as rolesZhCN,
  routines as routinesZhCN,
  session as sessionZhCN,
  tasks as tasksZhCN,
  workflowFile as workflowFileZhCN,
  worktree as worktreeZhCN,
  zcode as zcodeZhCN,
} from './locales/zh-CN/host.json'
import { push as pushZhCN } from './locales/zh-CN/hosts.json'
import { market as marketZhCN } from './locales/zh-CN/main.json'
import {
  detect as detectZhCN,
  turnFailure as turnFailureZhCN,
  turnRetry as turnRetryZhCN,
  yuyuMode as modesZhCN,
} from './locales/zh-CN/yuyu.json'
import type { Locale } from './locale'
import extra from './message-templates.json'
import {
  marketFailureTemplates,
  templateRoots,
  type NoticeTemplateFields,
  type NotificationTemplates,
  type TemplateKey,
} from './message-templates'
import { resetTimeText, windowTemplate } from './plan-limits'
import type { PermissionOption } from './thread'
import { KETTU_SERVER } from './mcp-call'
import { brandCatalog, brandResources, productName } from './yuyu/brand-text'
import { builtinToolName, displayToolTitle } from './yuyu/tool-labels'

// Some params are ids, which these words name: the status of a session that is busy.
const ID_ROOTS = ['session.status'] as const

// A paired host sent what is worded here, so it may nest without end. Its own nest far less deep.
const MAX_DEPTH = 12

const MCP_SERVER_TEMPLATES = new Set([
  'codex.approval.mcpToolTitle',
  'codex.approval.mcp',
  'codex.approval.elicitationTitle',
  'permission.allowBotMcpDescription',
  'elicitation.formTitle',
  'elicitation.urlTitle',
])

function isMcpServerTemplate(key: string): boolean {
  return MCP_SERVER_TEMPLATES.has(key) || key.startsWith('notice.mcp.')
}

// These leave out why, which the host's own words say, so a viewer keeps to those.
const LOSSY = new Set(['bot_start_failed', 'git_status_failed'])
const LOSSY_MARKET_CODES = new Set(['unexpected', 'invalid', 'failed'])

/** A catalog's groups that hold these roots, so a root in a group of its own asks for it here. */
type Groups<Root extends string> = Record<
  Root extends `${infer Group}.${string}` ? Group : Root,
  object
>
interface Catalogs {
  host: Groups<(typeof templateRoots.host)[number] | (typeof ID_ROOTS)[number]>
  hosts: Groups<(typeof templateRoots.hosts)[number]>
  main: Groups<(typeof templateRoots.main)[number]>
  yuyu: Groups<(typeof templateRoots.yuyu)[number]>
}

const CATALOGS: Record<Locale, Catalogs> = {
  en: {
    host: {
      antigravity: antigravityEn,
      attention: attentionEn,
      bot: botEn,
      claude: claudeEn,
      codebuddy: codebuddyEn,
      codex: codexEn,
      commands: commandsEn,
      dsh: dshEn,
      elicitation: elicitationEn,
      grok: grokEn,
      joined: joinedEn,
      notice: noticeEn,
      omp: ompEn,
      openclaw: openclawEn,
      opencode: opencodeEn,
      permission: permissionEn,
      pi: piEn,
      planLimitNotice: planLimitNoticeEn,
      planWindow: planWindowEn,
      planWindowInText: planWindowInTextEn,
      project: projectEn,
      roles: rolesEn,
      routines: routinesEn,
      session: sessionEn,
      tasks: tasksEn,
      workflowFile: workflowFileEn,
      worktree: worktreeEn,
      zcode: zcodeEn,
    },
    hosts: { push: pushEn },
    main: { market: marketEn },
    yuyu: {
      detect: detectEn,
      turnFailure: turnFailureEn,
      turnRetry: turnRetryEn,
      yuyuMode: modesEn,
    },
  },
  'zh-CN': {
    host: {
      antigravity: antigravityZhCN,
      attention: attentionZhCN,
      bot: botZhCN,
      claude: claudeZhCN,
      codebuddy: codebuddyZhCN,
      codex: codexZhCN,
      commands: commandsZhCN,
      dsh: dshZhCN,
      elicitation: elicitationZhCN,
      grok: grokZhCN,
      joined: joinedZhCN,
      notice: noticeZhCN,
      omp: ompZhCN,
      openclaw: openclawZhCN,
      opencode: opencodeZhCN,
      permission: permissionZhCN,
      pi: piZhCN,
      planLimitNotice: planLimitNoticeZhCN,
      planWindow: planWindowZhCN,
      planWindowInText: planWindowInTextZhCN,
      project: projectZhCN,
      roles: rolesZhCN,
      routines: routinesZhCN,
      session: sessionZhCN,
      tasks: tasksZhCN,
      workflowFile: workflowFileZhCN,
      worktree: worktreeZhCN,
      zcode: zcodeZhCN,
    },
    hosts: { push: pushZhCN },
    main: { market: marketZhCN },
    yuyu: {
      detect: detectZhCN,
      turnFailure: turnFailureZhCN,
      turnRetry: turnRetryZhCN,
      yuyuMode: modesZhCN,
    },
  },
}

const tables = new Map<Locale, ReadonlyMap<string, string>>()

/** Every text under the roots, by its key on the wire, made the first time a language is asked for. */
function tableOf(locale: Locale): ReadonlyMap<string, string> {
  const known = tables.get(locale)
  if (known) return known
  const table = new Map<string, string>()
  const add = (key: string, value: unknown): void => {
    if (typeof value === 'string') table.set(key, value)
    else if (typeof value === 'object' && value !== null) {
      for (const [name, item] of Object.entries(value)) add(`${key}.${name}`, item)
    }
  }
  const catalogs = brandResources({ [locale]: { ...CATALOGS[locale] } })[locale]!
  const roots = { ...templateRoots, host: [...templateRoots.host, ...ID_ROOTS] }
  for (const [namespace, keys] of Object.entries(roots)) {
    for (const key of keys) {
      const value = key
        .split('.')
        .reduce<unknown>(
          (at, name) => (at as Record<string, unknown> | undefined)?.[name],
          catalogs[namespace],
        )
      add(key, value)
    }
  }
  for (const [key, text] of Object.entries(extra)) {
    if (!LOSSY.has(key)) add(key, brandCatalog(text, locale)[locale])
  }
  tables.set(locale, table)
  return table
}

/**
 * The words of a template in `locale`. Null for one this version does not know, or that lacks
 * something to fill it in with: the host's own words are shown then. A paired host sent it, so
 * nothing about its shape is taken for granted.
 */
function renderTemplate(
  template: unknown,
  locale: Locale,
  brand: boolean,
  depth: number,
): string | null {
  if (typeof template !== 'object' || template === null || depth > MAX_DEPTH) return null
  const { key, params } = template as { key?: unknown; params?: unknown }
  if (typeof key !== 'string') return null
  const given =
    typeof params === 'object' && params !== null ? (params as Record<string, unknown>) : {}
  const table = tableOf(locale)
  // A counted text has a form for one in English, and only the other form in Chinese.
  const words =
    table.get(key) ??
    (given.count === 1 ? table.get(`${key}_one`) : undefined) ??
    table.get(`${key}_other`)
  if (words === undefined) return null
  let whole = true
  const text = words.replace(/{{(\w+)}}/g, (_, name: string) => {
    const value = paramText(key, name, given, locale, brand, depth)
    if (value === null) whole = false
    return value ?? ''
  })
  return whole ? text : null
}

export function templateText(template: unknown, locale: Locale, depth = 0): string | null {
  return renderTemplate(template, locale, true, depth)
}

/**
 * The words of a template in `locale` with server and tool params left verbatim (including nested
 * templates), matching the string mainline measures for approval width checks.
 */
export function unbrandedTemplateText(template: unknown, locale: Locale): string | null {
  return renderTemplate(template, locale, false, 0)
}

/**
 * A param as its text shows it, a template in its words and an id by its name; null when it is
 * missing or has none here.
 */
function paramText(
  key: string,
  name: string,
  params: Record<string, unknown>,
  locale: Locale,
  brand: boolean,
  depth: number,
): string | null {
  const value = params[name]
  if (typeof value === 'object') return renderTemplate(value, locale, brand, depth + 1)
  if (typeof value !== 'string' && typeof value !== 'number') return null
  if (key === 'session.busy' && name === 'status') {
    return renderTemplate({ key: `session.status.${value}` }, locale, brand, 0)
  }
  if (key === 'permission.setMode' && name === 'mode') {
    return renderTemplate({ key: `claude.mode.${value}.name` }, locale, brand, 0)
  }
  const paused = key.startsWith('routines.paused')
  if (paused && name === 'limit') {
    return windowName(`${value}`, typeof params.label === 'string' ? params.label : null, locale)
  }
  if ((paused || key === 'planLimitNotice.resetTime') && name === 'time') {
    const at = new Date(value).getTime()
    return Number.isNaN(at) ? null : resetTimeText(at, Date.now(), locale)
  }
  if (brand && isMcpServerTemplate(key)) {
    if (name === 'server' && value === KETTU_SERVER) return productName(locale)
    if (name === 'tool' && params.server === KETTU_SERVER) return builtinToolName(`${value}`)
  }
  if (brand && key === 'attention.wantsToUse' && name === 'tool') {
    return displayToolTitle(`${value}`, locale)
  }
  return `${value}`
}

/** A plan window inside a sentence, as the host's own `windowName` says it: "Fable weekly". */
function windowName(window: string, label: string | null, locale: Locale): string | null {
  return templateText(windowTemplate({ window, label: label ?? '' }), locale) ?? label
}

/** `text` as a host wrote it, in `locale` where this version knows the code beside it. */
export function codedText<T extends string | null | undefined>(
  text: T,
  code: string | null | undefined,
  params: unknown,
  locale: Locale,
): string | T {
  return templateText({ key: code, params }, locale) ?? text
}

/** The reason that stands for a Marketplace refusal, which names the service's code and no reason. */
export function marketReason(code: unknown): TemplateKey | null {
  return typeof code === 'string' &&
    Object.hasOwn(marketFailureTemplates, code) &&
    !LOSSY_MARKET_CODES.has(code)
    ? marketFailureTemplates[code as keyof typeof marketFailureTemplates]
    : null
}

/**
 * A notice's title and description in `locale`, each null where the host's own is to be shown. A
 * provider's failure may add another way to reach it, its page and what it answered.
 */
export function noticeTemplateText(
  notice: { [K in keyof NoticeTemplateFields]?: unknown },
  locale: Locale,
): { title: string | null; description: string | null } {
  const steps = templateText(notice.descriptionTemplate, locale)
  const route = notice.routeTemplate == null ? '' : templateText(notice.routeTemplate, locale)
  return {
    title: templateText(notice.titleTemplate, locale),
    description:
      steps === null || route === null
        ? null
        : [steps + route, notice.link, notice.detail]
            .filter((part) => typeof part === 'string' && part !== '')
            .join('\n'),
  }
}

/**
 * The name of an option that is remembered, with what it covers: "Always allow `pnpm test` in this
 * project". Null where the host does not say, or says something this version does not know.
 */
export function ruleText(rule: PermissionOption['ruleMeta'], locale: Locale): string | null {
  const joined = (parts: unknown, separator: string): string | undefined =>
    Array.isArray(parts) && parts.length > 0
      ? parts.join(templateText({ key: separator }, locale) ?? '')
      : undefined
  const changes = Array.isArray(rule?.changes)
    ? rule.changes.map((change) => {
        const list = joined(change?.items, 'permission.listSeparator')
        const place = templateText(change?.place, locale)
        return templateText(
          filled(change?.label, { rules: list, directories: list, place }),
          locale,
        )
      })
    : undefined
  if (changes?.includes(null)) return null
  return templateText(
    filled(rule?.label, { changes: joined(changes, 'permission.changeSeparator') }),
    locale,
  )
}

/** A template with more to fill it in with, beside the params it came with. */
function filled(template: unknown, more: Record<string, unknown>): unknown {
  const { key, params } = (template ?? {}) as { key?: unknown; params?: object }
  return { key, params: { ...more, ...params } }
}

/**
 * Templates as the host lists them, as Markdown with a line for each; null with none, or one not
 * known here. Each line shows as it is, whatever marks a path in it has.
 */
export function listText(templates: unknown, locale: Locale): string | null {
  if (!Array.isArray(templates) || templates.length === 0) return null
  const lines = templates.map((template) => templateText(template, locale))
  if (lines.includes(null)) return null
  const plain = (text: string): string =>
    text.replace(/[\\`*_~[\]<>&$|\r\n]/g, (mark) => `&#${mark.charCodeAt(0)};`)
  return lines.map((line) => `- ${plain(line!)}`).join('\n')
}

/** An alert in `locale`. One whose text the host held back has no title or no body, and gets none. */
export function alertText<T extends NotificationTemplates & { title?: string; body?: string }>(
  alert: T,
  locale: Locale,
): T {
  const { title, body, titleTemplate, bodyTemplate } = alert
  return {
    ...alert,
    ...(title === undefined ? {} : { title: templateText(titleTemplate, locale) ?? title }),
    ...(body === undefined ? {} : { body: templateText(bodyTemplate, locale) ?? body }),
  }
}
