// The access Codex asks for beyond its sandbox, as a card lists it. Allowing answers with the
// request whole, so anything in it that has no words here must show on the card too.

import { template, type HostTemplateKey, type TemplateParams } from '@shared/message-templates'
import type { ToolContent } from '@shared/thread'
import { translate } from '../i18n'
import type { AdditionalPermissions } from './protocol'

type Line = {
  key: Extract<HostTemplateKey, `codex.approval.${string}`>
  params?: TemplateParams
}
type Access = 'read' | 'write' | 'deny'

export interface AskedAccess {
  content: ToolContent[]
  /** Allowing gives more than the list says. */
  unlisted: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a value says nothing beside these members. */
function saysOnly(value: Record<string, unknown>, ...members: string[]): boolean {
  return Object.entries(value).every(([name, item]) => item == null || members.includes(name))
}

function specialLine(place: unknown, access: Access): Line | null {
  if (!isRecord(place)) return null
  const { kind, subpath } = place
  if (!saysOnly(place, 'kind', ...(kind === 'project_roots' ? ['subpath'] : []))) return null
  switch (kind) {
    case 'root':
      return template(`codex.approval.${access}All`)
    case 'minimal':
      // Codex takes these for reading alone.
      return access === 'read' ? template('codex.approval.readSystem') : null
    case 'project_roots':
      if (subpath == null) return template(`codex.approval.${access}Project`)
      return typeof subpath === 'string'
        ? template(`codex.approval.${access}InProject`, { path: subpath })
        : null
    case 'tmpdir':
      return template(`codex.approval.${access}`, { path: '$TMPDIR' })
    case 'slash_tmp':
      return template(`codex.approval.${access}`, { path: '/tmp' })
    default:
      return null
  }
}

/** What an entry gives or takes away; null for one with anything this version does not know. */
function entryLine(entry: unknown, depth: unknown): Line | null {
  if (!isRecord(entry) || !isRecord(entry.path) || !saysOnly(entry, 'path', 'access')) return null
  // Codex 0.130 said `none` for `deny`.
  const access = entry.access === 'none' ? 'deny' : entry.access
  if (access !== 'read' && access !== 'write' && access !== 'deny') return null
  const { type, path, pattern, value } = entry.path
  if (type === 'path' && typeof path === 'string' && saysOnly(entry.path, 'type', 'path')) {
    return template(`codex.approval.${access}`, { path })
  }
  // A pattern only keeps files out, as deep into the folders as Codex looks for them.
  if (
    type === 'glob_pattern' &&
    typeof pattern === 'string' &&
    access === 'deny' &&
    saysOnly(entry.path, 'type', 'pattern')
  ) {
    if (depth == null) return template('codex.approval.deny', { path: pattern })
    return typeof depth === 'number'
      ? template('codex.approval.denyDepth', { path: pattern, depth })
      : null
  }
  return type === 'special' && saysOnly(entry.path, 'type', 'value')
    ? specialLine(value, access)
    : null
}

/**
 * What a request asks to reach, a line for each. `alone` is for a request of nothing but access,
 * which leaves something out when it lists none.
 */
export function askedAccess(
  permissions: AdditionalPermissions | null | undefined,
  alone = false,
): AskedAccess {
  // By their text: Codex says plain paths twice, for clients that do not know `entries`.
  const lines = new Map<string, Line>()
  let unlisted = false
  const add = (line: Line | null): void => {
    if (line) lines.set(translate(line), line)
    else unlisted = true
  }
  const members = (value: unknown, ...names: string[]): Record<string, unknown> => {
    if (value == null) return {}
    if (!isRecord(value)) {
      unlisted = true
      return {}
    }
    if (!saysOnly(value, ...names)) unlisted = true
    return value
  }
  const list = (value: unknown): unknown[] => {
    if (value == null) return []
    if (Array.isArray(value)) return value
    unlisted = true
    return []
  }

  const { network, fileSystem } = members(permissions, 'network', 'fileSystem')
  const { enabled } = members(network, 'enabled')
  if (enabled === true) add(template('codex.approval.network'))
  else if (enabled != null && enabled !== false) add(null)
  const files = members(fileSystem, 'read', 'write', 'entries', 'globScanMaxDepth')
  for (const entry of list(files.entries)) add(entryLine(entry, files.globScanMaxDepth))
  for (const access of ['read', 'write'] as const) {
    for (const path of list(files[access])) {
      add(typeof path === 'string' ? template(`codex.approval.${access}`, { path }) : null)
    }
  }

  if (alone && lines.size === 0) unlisted = true
  if (unlisted) add(template('codex.approval.unlisted'))
  if (lines.size === 0) return { content: [], unlisted }
  const markdown = [...lines.keys()].map((line) => `- ${line}`).join('\n')
  return {
    content: [{ type: 'markdown', permissionLines: [...lines.values()], markdown }],
    unlisted,
  }
}
