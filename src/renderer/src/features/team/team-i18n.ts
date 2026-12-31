// Strongly typed translators for `yuyu:teamInstances.*` and `yuyu:teamWorkspace.*` keys.
//
// Reads from the `yuyu` i18next namespace at runtime while validating every key
// against `src/shared/locales/en/yuyu.json` at compile time, keeping the global
// cross-namespace `i18next` resource union below TypeScript's instantiation limit.

import { teamCopyKey } from './hosted-copy'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import type enYuyu from '@shared/locales/en/yuyu.json'
import type { TeamActionResult, TeamErrorCode } from '@shared/teams'
import { i18n as appI18n } from '@renderer/lib/i18n'

type TeamTree = (typeof enYuyu)['teamInstances']
type TeamWorkspaceTree = (typeof enYuyu)['teamWorkspace']

type StripPlural<K extends string> = K extends `${infer Base}_one` | `${infer Base}_other`
  ? Base
  : K

export type TeamTextKey = {
  [Section in keyof TeamTree]: {
    [
      Leaf in keyof TeamTree[Section]
    ]: `teamInstances.${Section & string}.${StripPlural<Leaf & string>}`
  }[keyof TeamTree[Section]]
}[keyof TeamTree]

export type TeamWorkspaceKey = {
  [Section in keyof TeamWorkspaceTree]: {
    [
      Leaf in keyof TeamWorkspaceTree[Section]
    ]: `teamWorkspace.${Section & string}.${StripPlural<Leaf & string>}`
  }[keyof TeamWorkspaceTree[Section]]
}[keyof TeamWorkspaceTree]

export type TeamTranslate = (key: TeamTextKey, values?: Record<string, string | number>) => string
export type TeamWorkspaceTranslate = (
  key: TeamWorkspaceKey,
  values?: Record<string, string | number>,
) => string

export function teamText(key: TeamTextKey, values?: Record<string, string | number>): string {
  const fn = appI18n.getFixedT(null, 'yuyu') as unknown as (
    k: string,
    opts?: Record<string, string | number>,
  ) => string
  return values ? fn(key, values) : fn(key)
}

export function teamWorkspaceText(
  key: TeamWorkspaceKey,
  values?: Record<string, string | number>,
): string {
  const fn = appI18n.getFixedT(null, 'yuyu') as unknown as (
    k: string,
    opts?: Record<string, string | number>,
  ) => string
  return values ? fn(key, values) : fn(key)
}

export function useTeamText(hosted = false): {
  t: TeamTranslate
  i18n: ReturnType<typeof useTranslation<'yuyu'>>['i18n']
} {
  const { t, i18n } = useTranslation('yuyu')
  const translate = useCallback<TeamTranslate>(
    (key, values) => {
      const fn = t as unknown as (k: string, opts?: Record<string, string | number>) => string
      return fn(teamCopyKey(key, hosted), values)
    },
    [t, hosted],
  )
  return { t: translate, i18n }
}

type TeamError = Pick<Extract<TeamActionResult, { ok: false }>, 'code' | 'retryAfterMs' | 'limit'>

export function formatTeamError(
  t: TeamWorkspaceTranslate,
  failure: TeamErrorCode | TeamError | undefined,
): string {
  const { code, retryAfterMs, limit } = typeof failure === 'object' ? failure : { code: failure }
  switch (code) {
    case 'client_upgrade_required':
      return t('teamWorkspace.errors.client_upgrade_required')
    case 'keyring_unavailable':
      return t('teamWorkspace.errors.keyring_unavailable')
    case 'desktop_only':
      return t('teamWorkspace.errors.desktop_only')
    case 'offline_only':
      return t('teamWorkspace.errors.offline_only')
    case 'unauthorized':
      return t('teamWorkspace.errors.unauthorized')
    case 'device_not_allowed':
      return t('teamWorkspace.errors.device_not_allowed')
    case 'reauth_required':
      return t('teamWorkspace.errors.reauth_required')
    case 'not_found':
      return t('teamWorkspace.errors.not_found')
    case 'chain_conflict':
      return t('teamWorkspace.errors.chain_conflict')
    case 'rekey_pending':
      return t('teamWorkspace.errors.rekey_pending')
    case 'restore_replay_mode':
      return t('teamWorkspace.errors.restore_replay_mode')
    case 'restore_over':
      return t('teamWorkspace.errors.restore_over')
    case 'records_missing':
      return t('teamWorkspace.errors.records_missing')
    case 'rolled_back_changed':
      return t('teamWorkspace.errors.rolled_back_changed')
    case 'list_rolled_back':
      return t('teamWorkspace.errors.list_rolled_back')
    case 'list_original_needed':
      return t('teamWorkspace.errors.list_original_needed')
    case 'list_withdrawals_incomplete':
      return t('teamWorkspace.errors.list_withdrawals_incomplete')
    case 'last_lead':
      return t('teamWorkspace.errors.last_lead')
    case 'recovery_unknown':
      return t('teamWorkspace.errors.recovery_unknown')
    case 'recovery_expired':
      return t('teamWorkspace.errors.recovery_expired')
    case 'recovery_missing_keys':
      return t('teamWorkspace.errors.recovery_missing_keys')
    case 'invalid_code':
      return t('teamWorkspace.errors.invalid_code')
    case 'wrong_device_code':
      return t('teamWorkspace.errors.wrong_device_code')
    case 'project_changed':
      return t('teamWorkspace.errors.project_changed')
    case 'sas_mismatch':
      return t('teamWorkspace.errors.sas_mismatch')
    case 'sas_expired':
      return t('teamWorkspace.errors.sas_expired')
    case 'check_started':
      return t('teamWorkspace.errors.check_started')
    case 'already_approved':
      return t('teamWorkspace.errors.already_approved')
    case 'scan_answered':
      return t('teamWorkspace.errors.scan_answered')
    case 'request_expired':
      return t('teamWorkspace.errors.request_expired')
    case 'anchor_mismatch':
      return t('teamWorkspace.errors.anchor_mismatch')
    case 'preview_mismatch':
      return t('teamWorkspace.errors.preview_mismatch')
    case 'scope_locked':
      return t('teamWorkspace.errors.scope_locked')
    case 'device_limit':
      return t('teamWorkspace.errors.device_limit')
    case 'rate_limited':
      if (retryAfterMs && retryAfterMs > 0) {
        return retryAfterMs < 60_000
          ? t('teamWorkspace.errors.retrySeconds', { count: Math.ceil(retryAfterMs / 1000) })
          : t('teamWorkspace.errors.retryMinutes', { count: Math.ceil(retryAfterMs / 60_000) })
      }
      return t('teamWorkspace.errors.rate_limited')
    case 'too_many_requests':
      return t('teamWorkspace.errors.too_many_requests')
    case 'owner_device':
      return t('teamWorkspace.errors.owner_device')
    case 'storage_full':
      return t('teamWorkspace.errors.storage_full')
    case 'team_limit':
      return limit === undefined
        ? t('teamWorkspace.errors.team_limit')
        : t('teamWorkspace.errors.teamLimitKnown', { limit })
    case 'project_limit':
      return t('teamWorkspace.errors.project_limit')
    case 'new_owner_limit':
      return t('teamWorkspace.errors.new_owner_limit')
    case 'validation':
      return t('teamWorkspace.errors.validation')
    case 'needs_server':
      return t('teamWorkspace.errors.needs_server')
    case 'needs_sign_in':
      return t('teamWorkspace.errors.needs_sign_in')
    case 'network':
      return t('teamWorkspace.errors.network')
    default:
      return t('teamWorkspace.errors.service')
  }
}

export function useTeamWorkspaceText(hosted = false): {
  t: TeamWorkspaceTranslate
  i18n: ReturnType<typeof useTranslation<'yuyu'>>['i18n']
} {
  const { t, i18n } = useTranslation('yuyu')
  const translate = useCallback<TeamWorkspaceTranslate>(
    (key, values) => {
      const fn = t as unknown as (k: string, opts?: Record<string, string | number>) => string
      return fn(teamCopyKey(key, hosted), values)
    },
    [t, hosted],
  )
  return { t: translate, i18n }
}

/** For a paused team or project that was checked again and stays paused. */
export function formatResyncError(t: TeamWorkspaceTranslate, failure: TeamError): string {
  return failure.code === 'scope_locked'
    ? t('teamWorkspace.devices.resyncFailed')
    : formatTeamError(t, failure)
}
