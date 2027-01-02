// Cloud sync's state and errors in the user's language, for the settings page.

import { useTranslation } from 'react-i18next'
import {
  syncActionErrorForTarget,
  syncErrorCodeOf,
  type ConfigSyncState,
  type SyncActionErrorTarget,
} from '@shared/config-sync'
import { useConfigSyncStore } from '@renderer/stores/config-sync'

const ERROR_KEYS = [
  'sync_disabled',
  'vault_erased',
  'unauthorized',
  'network',
  'unavailable',
  'recovery_code_mismatch',
  'invalid_recovery_code',
  'invalid_checksum',
  'account_changed',
  'vault_generation_mismatch',
  'reset_cleanup_pending',
  'reset_unconfirmed',
  'reset_unsupported',
  'reset_not_applied',
  'reset_record_failed',
  'reset_leave_failed',
  'write_failed',
  'keyring_unavailable',
  'sync_skill_save_failed',
  'sync_rollback_failed',
  'sync_rollback_partial',
  'sync_rollback_deferred',
  'sync_snapshot_save_failed',
  'sync_snapshot_unreadable',
  'sync_retry_changed',
  'sync_retry_unavailable',
  'sync_retry_save_failed',
] as const

type ErrorKey = (typeof ERROR_KEYS)[number]

function errorKeyOf(code: string | null | undefined): ErrorKey | null {
  return ERROR_KEYS.find((key) => key === code) ?? null
}

/** Says a failed action; a message without a known code stays as it is. */
export function useSyncActionError(
  target: SyncActionErrorTarget | 'leave-reset' | 'resume' | 'waiting',
): string | null {
  const { t } = useTranslation('yuyu')
  const error = useConfigSyncStore((s) => {
    if (target === 'waiting') {
      return s.actionErrorFor === `confirm:${syncWaitsFor(s.state)}` ? s.actionError : null
    }
    if (target === 'leave-reset') return s.actionErrorFor === target ? s.actionError : null
    if (target === 'resume') return s.actionErrorFor === 'set-enabled' ? s.actionError : null
    return syncActionErrorForTarget(s.actionError, s.actionErrorFor, target)
  })
  // A restart can leave sync off on the setup page, with no action in this renderer.
  const pending = useConfigSyncStore((s) =>
    target === 'onboarding-hero' ||
    target === 'resume' ||
    target === 'master' ||
    target === 'reset-vault'
      ? s.state?.errorCode
      : null,
  )
  if (
    pending === 'reset_cleanup_pending' ||
    pending === 'reset_unconfirmed' ||
    pending === 'reset_record_failed'
  ) {
    return t(`sync.errors.${pending}`)
  }
  if (!error) return null
  const key = errorKeyOf(syncErrorCodeOf(error))
  return key ? t(`sync.errors.${key}`) : error
}

/** Says why the last sync failed. */
export function useSyncFailure(state: ConfigSyncState | null): string {
  const { t } = useTranslation('yuyu')
  return t(`sync.errors.${errorKeyOf(state?.errorCode) ?? 'unknown'}`)
}

/** What sync waits for the user to decide, or null. */
export function syncWaitsFor(
  state: ConfigSyncState | null,
): 'account' | 'generation' | 'key' | null {
  switch (state?.status) {
    case 'account_confirm':
      return 'account'
    case 'generation_mismatch':
      return 'generation'
    case 'locked':
      return state.keyInitialized ? 'key' : null
    default:
      return null
  }
}
