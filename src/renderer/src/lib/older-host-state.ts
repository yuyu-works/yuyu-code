import { useTranslation } from 'react-i18next'
import { hostDisplayName } from '@shared/remote/hosts'
import { hostKnownSince, SINCE_KETTU_0_1_109 } from '@shared/yuyu/kettu-version'
import { useHostsStore } from '@renderer/stores/hosts'
import { useWebHostStore } from '@renderer/stores/web-host'
import { hostOfPath } from './host-paths'
import { olderHostMessage } from './older-host'
import { isWeb } from './platform'

/** Display name of a remote host, or null for the local desktop or an unnamed host. */
export function hostDisplayNameOf(hostId: string | null): string | null {
  if (hostId !== null) {
    const found = useHostsStore.getState().status?.hosts?.find((h) => h.id === hostId)
    return found ? hostDisplayName(found) : null
  }
  if (!isWeb) return null
  return useWebHostStore.getState().host?.name?.trim() || null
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
