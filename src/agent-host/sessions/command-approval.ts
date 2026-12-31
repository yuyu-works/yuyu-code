import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { approvalInputOf, commandFields } from '@shared/command-input'
import { isSessionGrantOption } from '@shared/permission-modes'
import type { Patch, PendingPermission, ToolEntry } from '@shared/thread'
import { commandPreview } from '../attention'
import { riskyRequest, type Shell } from '../command-safety'
import { notFound } from '../errors'
import { t } from '../i18n'
import { executionFields } from '../session-updates'
import type { Live, PendingRequest } from './live'

type Input = Pick<ToolEntry, 'rawInput' | 'commandInput'>

/** Ignore a trailing separator on a directory, without resolving links or dot segments. */
function comparableCwd(cwd: string): string {
  if (!path.isAbsolute(cwd)) return cwd
  const parts = cwd.split(path.sep === '\\' ? /[\\/]/ : '/')
  if (parts.includes('.') || parts.includes('..')) return cwd
  const { root } = path.parse(cwd)
  let end = cwd.length
  while (end > root.length && (cwd[end - 1] === path.sep || cwd[end - 1] === '/')) end--
  return end > root.length ? cwd.slice(0, end) : cwd
}

function execution(input: Input): unknown {
  if (!input.commandInput) return { command: input.rawInput }
  if (input.commandInput.endsWith('\n…')) return input.commandInput
  const fields = commandFields(approvalInputOf(input))
  if (!fields) return input.commandInput
  const args = executionFields(fields)
  if (typeof args.cwd === 'string') args.cwd = comparableCwd(args.cwd)
  return args
}

export function bindCommand(
  pending: PendingRequest,
  tool: ToolEntry | undefined,
  shell: Shell | undefined,
): string | undefined {
  if (
    !tool ||
    pending.questions ||
    pending.plan ||
    pending.elicitation ||
    (!tool.commandInput && !['execute', 'read', 'search'].includes(tool.toolKind))
  )
    return undefined
  pending.command = { input: { rawInput: tool.rawInput, commandInput: tool.commandInput }, shell }
  return commandPreview(tool)
}

// A phone can rebuild its widget after a title update without a second notification.
export function previewForTitle(live: Live, patch: Patch): Patch {
  if (
    patch.op !== 'entry.update' ||
    !('title' in patch.changes) ||
    typeof patch.changes.title !== 'string' ||
    'permission' in patch.changes
  )
    return patch
  const tool = live.thread.byId[patch.id]
  if (tool?.kind !== 'tool' || !tool.permission || tool.title === patch.changes.title) return patch
  const preview = commandPreview({ ...tool, title: patch.changes.title })
  if (preview === tool.permission.commandPreview) return patch
  const permission = { ...tool.permission }
  if (preview === undefined) delete permission.commandPreview
  else permission.commandPreview = preview
  return { ...patch, changes: { ...patch.changes, permission } }
}

export function currentCommand(live: Live, pending: PendingRequest): boolean {
  if (!pending.command) return true
  const tool = live.thread.byId[pending.toolEntryId]
  // Until replay finishes, an absent or unrelated historical row says nothing about a live id.
  if (tool?.kind !== 'tool' || tool.permission?.requestId !== pending.requestId)
    return live.replaying && live.permissions.get(pending.requestId) === pending
  if (!commandChanged(pending, tool)) return true
  // requestGone would withdraw the row. Keep it for reconciliation so another tap cannot
  // bypass the check and the changed command gets a fresh id when replay finishes.
  if (live.replaying) throw notFound(t('session.waiting.permission.gone'))
  return false
}

export function commandChanged(pending: PendingRequest, tool: ToolEntry): boolean {
  const input = pending.command?.input
  if (!input || (!input.commandInput && !tool.commandInput && tool.toolKind !== 'execute'))
    return false
  if (input.rawInput !== tool.rawInput) return true
  return (
    input.commandInput !== tool.commandInput &&
    !isDeepStrictEqual(execution(input), execution(tool))
  )
}

/** Keep the agent's original resolver and abort listener, but never reuse a client-facing id. */
export function renewCommand(
  live: Live,
  pending: PendingRequest,
  tool: ToolEntry,
  requestId: string,
): PendingPermission {
  const previous = tool.permission!
  live.permissions.delete(pending.requestId)
  pending.requestId = requestId
  pending.command!.input = { rawInput: tool.rawInput, commandInput: tool.commandInput }
  pending.heuristicRisky = riskyRequest(tool.toolKind, tool.rawInput, pending.command!.shell)
  // Session grants offered for the old input must not silently cover the replacement.
  pending.command!.reissued = true
  pending.mustAsk = true
  pending.options = pending.options.filter((option) => !isSessionGrantOption(option.id))
  delete pending.readOnlyGrant
  delete pending.sessionAllow
  live.permissions.set(requestId, pending)
  const permission = { ...previous, requestId, options: pending.options, mustAsk: true as const }
  if (pending.heuristicRisky && permission.risk !== 'destructive') {
    permission.risky = true
    permission.risk = 'risky'
  }
  const preview = commandPreview(tool)
  if (preview === undefined) delete permission.commandPreview
  else permission.commandPreview = preview
  return permission
}
