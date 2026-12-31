import type { PersistedSyncState } from './manager'
import { computeSyncChecksum, type ScalarFieldMap } from './merge'

export interface ConflictNotice {
  id: string
  sourceDeviceId: string
  targetDeviceId: string
}

// One slot per writer and recipient. Repeated conflicts never grow the vault by one item each.
function noticeGroupId(source: string, target: string): string {
  return 'conflict-notice-' + computeSyncChecksum([source, target])
}

export interface SyncedSettingsGroupPayload {
  conflictNotice?: ConflictNotice
  kind: 'settings_group'
  groupId: string
  fields: ScalarFieldMap
}

export function isEmptyNoticeGroup(groupId: string, payload: SyncedSettingsGroupPayload): boolean {
  return (
    payload.kind === 'settings_group' &&
    payload.groupId === groupId &&
    !!payload.fields &&
    typeof payload.fields === 'object' &&
    !Array.isArray(payload.fields) &&
    Object.keys(payload.fields).length === 0
  )
}

export function readConflictNotice(
  groupId: string,
  payload: SyncedSettingsGroupPayload,
): ConflictNotice | null {
  const notice = payload.conflictNotice
  if (
    !isEmptyNoticeGroup(groupId, payload) ||
    !notice ||
    typeof notice.id !== 'string' ||
    !/^[a-f0-9]{64}$/.test(notice.id) ||
    typeof notice.sourceDeviceId !== 'string' ||
    !notice.sourceDeviceId.trim() ||
    typeof notice.targetDeviceId !== 'string' ||
    !notice.targetDeviceId.trim() ||
    notice.sourceDeviceId === notice.targetDeviceId ||
    noticeGroupId(notice.sourceDeviceId, notice.targetDeviceId) !== groupId
  )
    return null
  const { id, sourceDeviceId, targetDeviceId } = notice
  return { id, sourceDeviceId, targetDeviceId }
}

export function openConflictNotices(
  state: PersistedSyncState,
  sourceDeviceId: string,
): Map<string, ConflictNotice> {
  const open = new Map<string, ConflictNotice>()
  for (const conflict of state.conflicts) {
    const targetDeviceId = conflict.remoteDeviceId
    if (
      typeof targetDeviceId !== 'string' ||
      !targetDeviceId.trim() ||
      targetDeviceId === 'remote' ||
      targetDeviceId === sourceDeviceId
    )
      continue
    if (conflict.resolved && open.size === 0) continue
    const groupId = noticeGroupId(sourceDeviceId, targetDeviceId)
    const id = computeSyncChecksum([conflict.id, targetDeviceId])
    // Keep a newer delivered ID while earlier conflicts are open, so settling one
    // does not make an older alert unread again. Never revive a withdrawn notice.
    if (conflict.resolved && (!open.has(groupId) || state.noticeGroups[groupId]?.notice.id !== id))
      continue
    open.set(groupId, { id, sourceDeviceId, targetDeviceId })
  }
  return open
}
