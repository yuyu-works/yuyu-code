// Shared eligibility check for reusing or borrowing a window's prepared session.

import type { Platform } from '@shared/platform'
import type { AgentId, SessionProviderView } from '@shared/thread'
import { samePath } from '../paths'
import type { SessionRecord } from '../storage'
import type { Live, PreparedSlot } from './live'

export interface PreparedMatchParams {
  agentId: AgentId
  projectPath: string | null
  projectOwner?: string
  parentId?: string
}

export interface PreparedMatchProvider {
  provider: SessionProviderView | null
  explicitOfficial: boolean
}

export function matchesPreparedSession(
  live: Live | undefined,
  params: PreparedMatchParams,
  context: {
    projectPath: string | null
    portId?: string
    platform: Platform
    slot: PreparedSlot | undefined
    parent: SessionRecord | undefined
    resolved?: PreparedMatchProvider
  },
): live is Live {
  if (!live?.prepared || live.prepared.bot || live.record.agentId !== params.agentId) return false
  if (context.portId !== undefined && live.prepared.portId !== context.portId) return false
  if (live.record.parentId !== (params.parentId ?? null)) return false
  if (context.slot?.stale && context.slot.next !== live) return false
  if (
    params.projectPath === null
      ? !live.prepared.scratch
      : (live.prepared.scratch && params.parentId === undefined) ||
        context.projectPath === null ||
        !samePath(live.record.projectPath, context.projectPath, context.platform)
  ) {
    return false
  }
  if (params.parentId !== undefined) {
    const expected = context.parent?.worktree?.path ?? null
    const actual = live.record.worktree?.path ?? null
    if (
      (expected === null) !== (actual === null) ||
      (expected !== null && actual !== null && !samePath(expected, actual, context.platform)) ||
      live.record.worktree?.removed !== undefined
    ) {
      return false
    }
  } else if (live.record.worktree !== undefined) {
    return false
  }
  if (live.prepared.params?.projectOwner !== params.projectOwner) return false
  if (context.resolved) {
    const heldPid = live.record.provider?.providerId ?? null
    const wantedPid = context.resolved.provider?.providerId ?? null
    const heldModel = live.record.provider?.model?.trim() || null
    const wantedModel = context.resolved.provider?.model?.trim() || null
    if (
      heldPid !== wantedPid ||
      (wantedModel !== null && heldModel !== wantedModel) ||
      (live.record.explicitOfficial === true) !== context.resolved.explicitOfficial
    ) {
      return false
    }
  }
  return true
}
