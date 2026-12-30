// Fallback for older mobile apps that only send `scope` when narrowing a standalone routine's preset.

import {
  grantLevelOfScope,
  grantLevelOfWorkflowPermission,
  minGrantLevel,
} from '@shared/bot-grants'
import type { PortDevice } from '@shared/remote/device'
import type { Routine, RoutineChanges } from '@shared/routines'

const PHONE_DEVICE_KINDS = new Set(['ios', 'android', 'harmonyos'])

function isPhoneDevice(device: Pick<PortDevice, 'kind'> | null | undefined): boolean {
  if (!device) return false
  const kind = device.kind?.trim()
  return !kind || PHONE_DEVICE_KINDS.has(kind)
}

/**
 * Older mobile builds only know `scope` and never send `permissionMode: null`. When a phone
 * narrows a standalone routine's scope below its saved `permissionMode` preset without mentioning
 * `permissionMode`, clear the preset so the narrower scope takes effect.
 */
export function phoneRoutineChanges(
  routine: Pick<Routine, 'botId' | 'scope' | 'permissionMode'>,
  changes: RoutineChanges,
  device?: Pick<PortDevice, 'kind'> | null,
): RoutineChanges {
  if (!isPhoneDevice(device)) return changes
  if (!changes.scope || 'permissionMode' in changes) return changes
  if (changes.scope.level === routine.scope.level) return changes
  if (routine.botId?.trim() || !routine.permissionMode) return changes
  const chosen = grantLevelOfScope(changes.scope.level)
  const preset = grantLevelOfWorkflowPermission(routine.permissionMode)
  if (chosen === preset || minGrantLevel(chosen, preset) !== chosen) return changes
  return { ...changes, permissionMode: null }
}
