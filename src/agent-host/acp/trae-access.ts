import { harnessOf, isFullAccessMode, type AgentId } from '@shared/agents'
import type { PermissionAnswer, PermissionRequest, SessionTarget } from '../connection'

export function isTraeEdit(agentId: AgentId | undefined, kind: string | null | undefined): boolean {
  return kind === 'edit' && !!agentId && harnessOf(agentId) === 'trae'
}

export function hasLiveTraeEditAccess(target: SessionTarget, direct: boolean): boolean {
  const { thread, replaying, cancelling } = target.context()
  const { config, origin } = thread.session
  // effectiveModeOf also accepts a pending upgrade. TRAE must already be in Allow all.
  const modes = config.filter((option) => option.category === 'mode')
  const permissions = config.filter((option) => option.id === '_permissions')
  return (
    origin === 'user' &&
    !replaying &&
    !cancelling &&
    (direct ? target.isOwnerDirect?.() : target.isOwnerDelegatedFullAccess?.()) === true &&
    modes.length === 1 &&
    modes[0]?.type === 'select' &&
    !modes[0].pending &&
    typeof modes[0].value === 'string' &&
    isFullAccessMode(modes[0].value) &&
    permissions.length === 1 &&
    !permissions[0]?.pending &&
    permissions[0]?.value === 'always_allow'
  )
}

/** Both ACP versions map the request once, including when preflight falls back to a card. */
export async function requestTraeEdit(
  target: SessionTarget,
  request: PermissionRequest,
  signal: AbortSignal,
  stillRegistered: () => boolean,
): Promise<PermissionAnswer> {
  const { scope } = target.context()
  const direct = target.isOwnerDirect?.() === true
  const allow = request.options.find((option) => option.kind === 'allow_once')
  const plugins = target.hasPermissionPlugins?.()
  const ask = (checked = false) =>
    target.requestPermission(
      { ...request, requireTraeApproval: true, ...(checked ? { pluginChecked: true } : {}) },
      signal,
    )
  if (signal.aborted) return 'cancelled'
  if (!allow || !hasLiveTraeEditAccess(target, direct)) return ask()
  if (plugins) {
    if (!target.checkPermissionPlugin || !request.options.some((o) => o.kind === 'reject_once')) {
      return ask()
    }
    const denied = await target.checkPermissionPlugin(request, signal)
    if (denied !== null) return denied
    if (signal.aborted || !stillRegistered() || target.context().scope !== scope) return 'cancelled'
    if (!hasLiveTraeEditAccess(target, direct)) return ask(true)
  }
  target.apply({
    effects: request.output.effects,
    patches: [
      ...request.output.patches,
      {
        op: 'entry.update',
        id: request.toolEntryId,
        changes: { permission: null, permissionResult: { optionId: allow.id, kind: 'allow_once' } },
      },
    ],
  })
  return { optionId: allow.id }
}
