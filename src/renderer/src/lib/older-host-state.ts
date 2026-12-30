import { useTranslation } from 'react-i18next'
import { hostIsSince } from '@shared/project-menu'
import { hostDisplayName, type HostsStatus } from '@shared/remote/hosts'
import { hostKnownSince, SINCE_KETTU_0_1_109 } from '@shared/yuyu/kettu-version'
import { useHostsStore, type OtherHost } from '@renderer/stores/hosts'
import { useWebHostStore } from '@renderer/stores/web-host'
import { hostOfPath } from './host-paths'
import { olderHostMessage } from './older-host'
import { isWeb } from './platform'

function pairedHostOf(
  state: { status: HostsStatus | null; kept?: readonly OtherHost[] },
  hostId: string,
): { name: string; hostName?: string; version?: string } | undefined {
  const list = state.status?.hosts ?? state.kept
  return list?.find((h) => h.id === hostId)
}

/** Display name of a remote host, or null for the local desktop or an unnamed host. */
export function hostDisplayNameOf(hostId: string | null): string | null {
  if (hostId !== null) {
    const found = pairedHostOf(useHostsStore.getState(), hostId)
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

/** Host version: null for local desktop; falls back to persisted `kept` while `status` is null. */
export function hostVersionOrKept(hostId: string | null): string | null | undefined {
  if (hostId !== null) {
    return pairedHostOf(useHostsStore.getState(), hostId)?.version || undefined
  }
  if (!isWeb) return null
  return useWebHostStore.getState().host?.version || undefined
}

/**
 * Whether `hostId` is at `since` or later for UI gating: unknown / `0.0.0` dev versions count as
 * new, while a cached `kept` version `< since` still gates on the first frame before `status` loads.
 */
export function hostSupportsSince(
  hostId: string | null,
  since: string = SINCE_KETTU_0_1_109,
): boolean {
  const version = hostVersionOrKept(hostId)
  return version === null || hostIsSince(version, since)
}

/** Reactive host version: null for local desktop; falls back to `kept` while `status` is null. */
export function useHostVersion(hostId: string | null): string | null | undefined {
  const pairedVersion = useHostsStore((s) =>
    hostId !== null ? pairedHostOf(s, hostId)?.version || undefined : null,
  )
  const webVersion = useWebHostStore((s) => (isWeb ? s.host?.version || undefined : null))
  if (hostId !== null) return pairedVersion
  if (!isWeb) return null
  return webVersion
}

/** Reactive counterpart of `hostSupportsSince` (unknown / `0.0.0` count as new). */
export function useHostSupportsSince(
  hostId: string | null,
  since: string = SINCE_KETTU_0_1_109,
): boolean {
  const version = useHostVersion(hostId)
  return version === null || hostIsSince(version, since)
}

/**
 * Reactive fail-closed version check (matches `hostVersionOf` + `hostKnownSince`): true on local
 * desktop, false when a remote/web host's live version is unknown or `0.0.0`.
 */
export function useHostKnownSince(
  hostId: string | null,
  since: string = SINCE_KETTU_0_1_109,
): boolean {
  const pairedVersion = useHostsStore((s) =>
    hostId !== null ? s.status?.hosts?.find((h) => h.id === hostId)?.version || undefined : null,
  )
  const webVersion = useWebHostStore((s) => (isWeb ? s.host?.version || undefined : null))
  const version = hostId !== null ? pairedVersion : isWeb ? webVersion : null
  return version === null || hostKnownSince(version, since)
}

/** Reactive localized update prompt for a host id. */
export function useOlderHostMessage(hostId: string | null): string {
  const { t } = useTranslation('common')
  const pairedName = useHostsStore((s) => {
    if (hostId === null) return null
    const found = pairedHostOf(s, hostId)
    return found ? hostDisplayName(found) : null
  })
  const webName = useWebHostStore((s) => (isWeb ? s.host?.name?.trim() || null : null))
  const name = (hostId !== null ? pairedName : webName)?.trim()
  return name ? t('errors.hostTooOld', { host: name }) : t('errors.hostTooOldGeneric')
}
