import { useTranslation } from 'react-i18next'
import { hostDisplayName } from '@shared/remote/hosts'
import { hostKnownSince, SINCE_KETTU_0_1_109 } from '@shared/yuyu/kettu-version'
import { useHostsStore } from '@renderer/stores/hosts'
import { useWebHostStore } from '@renderer/stores/web-host'
import { errorCode } from './host'
import { hostOfPath } from './host-paths'
import { i18n } from './i18n'
import { isWeb } from './platform'

/** The error in words when the task's computer runs a Kettu too old to know the request. */
export function tooOldForTask(error: unknown): unknown {
  if (errorCode(error) !== 'unknown_method') return error
  return Object.assign(new Error(i18n.t('tasks:hostTooOld')), {
    code: 'unknown_method',
    localized: true,
  })
}

/** Display name of a remote host, or null for the local desktop or an unnamed host. */
export function hostDisplayNameOf(hostId: string | null): string | null {
  if (hostId !== null) {
    const found = useHostsStore.getState().status?.hosts?.find((h) => h.id === hostId)
    return found ? hostDisplayName(found) : null
  }
  if (!isWeb) return null
  return useWebHostStore.getState().host?.name?.trim() || null
}

/** Localized update prompt shared across desktop surfaces when a host is too old for a feature. */
export function olderHostMessage(hostName?: string | null): string {
  const name = hostName?.trim()
  return name
    ? i18n.t('common:errors.hostTooOld', { host: name })
    : i18n.t('common:errors.hostTooOldGeneric')
}

export function olderHostMessageFor(hostId: string | null): string {
  return olderHostMessage(hostDisplayNameOf(hostId))
}

export function olderHostMessageForPath(projectPath: string): string {
  return olderHostMessageFor(hostOfPath(projectPath))
}

/** Reactive host version: null for local desktop, string or undefined for remote/web hosts. */
export function useHostVersion(hostId: string | null): string | null | undefined {
  const pairedVersion = useHostsStore((s) =>
    hostId !== null ? s.status?.hosts?.find((h) => h.id === hostId)?.version || undefined : null,
  )
  const webVersion = useWebHostStore((s) => (isWeb ? s.host?.version || undefined : null))
  if (hostId !== null) return pairedVersion
  if (!isWeb) return null
  return webVersion
}

/** Reactive counterpart of `hostKnownSince`: true on local desktop, fail-closed on remote/web. */
export function useHostKnownSince(
  hostId: string | null,
  since: string = SINCE_KETTU_0_1_109,
): boolean {
  const version = useHostVersion(hostId)
  return version === null || hostKnownSince(version, since)
}

/** Reactive localized update prompt for a host id. */
export function useOlderHostMessage(hostId: string | null): string {
  const { t } = useTranslation('common')
  const pairedName = useHostsStore((s) => {
    if (hostId === null) return null
    const found = s.status?.hosts?.find((h) => h.id === hostId)
    return found ? hostDisplayName(found) : null
  })
  const webName = useWebHostStore((s) => (isWeb ? s.host?.name?.trim() || null : null))
  const name = (hostId !== null ? pairedName : webName)?.trim()
  return name ? t('errors.hostTooOld', { host: name }) : t('errors.hostTooOldGeneric')
}
