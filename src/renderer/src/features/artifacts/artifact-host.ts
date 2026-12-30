// The host an artifact is kept on, for the parts that show it: its sharing, what it offers and
// whether it is reached. An artifact of this computer's takes the window's own.

import { useTranslation } from 'react-i18next'
import type { ArtifactRecord } from '@shared/remote/host-admin'
import { hostDisplayName } from '@shared/remote/hosts'
import { hostKnownSince, SINCE_KETTU_0_1_109 } from '@shared/yuyu/kettu-version'
import { artifactHost } from '@renderer/lib/host'
import { currentLocale } from '@renderer/lib/i18n'
import { olderHostMessage } from '@renderer/lib/older-host'
import {
  useHostKnownSince,
  useHostSupportsSince,
  useOlderHostMessage,
} from '@renderer/lib/older-host-state'
import { isWeb } from '@renderer/lib/platform'
import { hostVersionOf } from '@renderer/lib/workflow-host-save'
import { useArtifactsStore } from '@renderer/stores/artifacts'
import { useConnectionStore } from '@renderer/stores/connection'
import { hostScope, LOCAL_SCOPE } from '@renderer/stores/host-scope'
import { useHostsStore } from '@renderer/stores/hosts'
import { localSharing, type Sharing } from '@renderer/stores/sharing'
import { useWebHostStore } from '@renderer/stores/web-host'
import type { ArtifactReadProxy } from './proxy'

/** The sharing of the artifact's host, outside any component. */
export function artifactSharing(id: string): Sharing {
  const hostId = artifactHost(id)
  return hostId === null ? localSharing : hostScope(hostId).sharing
}

/** Whether the artifact's host publishes pages: the desktop app does, a host without it not. */
export function useArtifactShares(id: string): boolean {
  const hostId = artifactHost(id)
  const scope = hostId === null ? LOCAL_SCOPE : hostScope(hostId)
  const known = scope.useInfoStore((s) => (s.info ? s.info.sharing : null))
  const hosted = scope.sharing.useSharingStore((s) => s.hostedIds.has(id))
  return !hosted && (isWeb || hostId !== null ? known : true) === true
}

/**
 * Whether the artifact's host draws a thumbnail of one frame, slide or theme: the desktop app
 * does; another host or the web client's as it says.
 */
export function usePartThumbnails(id: string): boolean {
  const hostId = artifactHost(id)
  const scope = hostId === null ? LOCAL_SCOPE : hostScope(hostId)
  const known = scope.useInfoStore((s) => (s.info ? s.info.partThumbnails === true : null))
  return (isWeb || hostId !== null ? known : true) === true
}

/** Whether the artifact is published by its host, or null until the host has said. */
export function useArtifactPublished(id: string): boolean | null {
  return artifactSharing(id).useSharingStore((s) =>
    s.status ? s.status.published.some((page) => page.id === id) : null,
  )
}

/** Whether the artifact is currently known to be published on its host, outside any component. */
export function isArtifactPublishedNow(id: string): boolean {
  return (
    artifactSharing(id)
      .useSharingStore.getState()
      .status?.published.some((page) => page.id === id) ?? false
  )
}

/**
 * yuyu: the computers whose artifacts were not read, as while they are offline, any of which may
 * have an artifact found nowhere; null when there are none, or when the artifact's own is known.
 */
export function useUnreadHosts(id: string): string | null {
  const read = useArtifactsStore((s) => s.hostsRead)
  const away = useArtifactsStore((s) => s.awayLists)
  const hosts = useHostsStore((s) => s.status?.hosts)
  if (artifactHost(id) !== null) return null
  const names = (hosts ?? [])
    .filter((h) => !h.removed && !read.includes(h.id) && !(h.id in away))
    .map(hostDisplayName)
  if (names.length === 0) return null
  return new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(names)
}

/** Whether the artifact's host answers now: this computer's agent host, or the other host's session. */
export function useArtifactHostConnected(
  id: string | null,
  proxy?: ArtifactReadProxy | null,
): boolean {
  const hostId = proxy ? proxy.viaHostId : id === null ? null : artifactHost(id)
  const own = useConnectionStore((s) => s.agentHost === 'connected')
  const other = useHostsStore(
    (s) =>
      hostId !== null &&
      s.status?.hosts?.find((h) => h.id === hostId)?.connection.state === 'online',
  )
  return hostId === null ? own : other
}

/**
 * Whether the artifact's host keeps `record`: the desktop app keeps every one; another host or the
 * web client's as it says, and none it has not said.
 */
export function useArtifactRecord(id: string, record: ArtifactRecord): boolean {
  const hostId = artifactHost(id)
  const scope = hostId === null ? LOCAL_SCOPE : hostScope(hostId)
  const known = scope.useInfoStore((s) => s.info?.artifactRecords?.includes(record) ?? false)
  return isWeb || hostId !== null ? known : true
}

/** Whether the artifact's host keeps `record`, outside any component. */
export function hasArtifactRecordNow(id: string, record: ArtifactRecord): boolean {
  const hostId = artifactHost(id)
  const scope = hostId === null ? LOCAL_SCOPE : hostScope(hostId)
  const known = scope.useInfoStore.getState().info?.artifactRecords?.includes(record) ?? false
  return isWeb || hostId !== null ? known : true
}

/** Whether the artifact's host answers now, outside any component. */
function hostConnected(hostId: string | null): boolean {
  return hostId === null
    ? useConnectionStore.getState().agentHost === 'connected'
    : useHostsStore.getState().status?.hosts?.find((h) => h.id === hostId)?.connection.state ===
        'online'
}

/** Whether the artifact's owning host is currently reachable, outside any component. */
export function isArtifactHostConnected(id: string): boolean {
  return hostConnected(artifactHost(id))
}

/** Resolves once the artifact's host answers, at once when it does now. */
export function whenArtifactHostConnected(id: string): Promise<void> {
  const hostId = artifactHost(id)
  if (hostConnected(hostId)) return Promise.resolve()
  return new Promise((resolve) => {
    const check = () => {
      if (!hostConnected(hostId)) return
      offOwn()
      offOther()
      resolve()
    }
    const offOwn = useConnectionStore.subscribe(check)
    const offOther = useHostsStore.subscribe(check)
  })
}

/** The name of the computer the artifact is kept on, outside any component; null for this one. */
export function artifactHostNameNow(id: string): string | null {
  const hostId = artifactHost(id)
  if (hostId === null) return null
  const host = useHostsStore.getState().status?.hosts?.find((h) => h.id === hostId)
  return host ? hostDisplayName(host) : null
}

/** The name of the computer the artifact is kept on: another host's own, or null for this one. */
export function useArtifactHostName(id: string | null): string | null {
  const hostId = id === null ? null : artifactHost(id)
  return useHostsStore((s) => {
    if (hostId === null) return null
    const host = s.status?.hosts?.find((h) => h.id === hostId)
    return host ? hostDisplayName(host) : null
  })
}

/**
 * Whether the artifact's host is known to keep `point`, `area`, and `quote` on comment anchors
 * (added in 0.2.18). Unknown remote versions count as old (fail-closed).
 */
export function artifactSupportsAnchorExtrasNow(id: string): boolean {
  const version = hostVersionOf(artifactHost(id))
  return version === null || hostKnownSince(version, SINCE_KETTU_0_1_109)
}

/** Reactive counterpart of `artifactSupportsAnchorExtrasNow`. */
export function useArtifactSupportsAnchorExtras(id: string): boolean {
  return useHostKnownSince(artifactHost(id))
}

/** Reactive notice explaining why coordinate/area comments fall back to the whole page. */
export function useArtifactOlderSpotNote(id: string): string {
  const { t } = useTranslation('artifacts')
  const hostId = artifactHost(id)
  const pairedName = useHostsStore((s) => {
    if (hostId === null) return null
    const found = (s.status?.hosts ?? s.kept)?.find((h) => h.id === hostId)
    return found ? hostDisplayName(found) : null
  })
  const webName = useWebHostStore((s) => (isWeb ? s.host?.name?.trim() || null : null))
  const name = (hostId !== null ? pairedName : webName)?.trim()
  return name ? t('comments.olderHostSpot', { host: name }) : t('comments.olderHostSpotGeneric')
}

/** Why editing a diagram on an older host is unavailable, or null when editing is supported. */
export function useArtifactDiagramEditOff(
  id: string,
  proxy: ArtifactReadProxy | null | undefined,
  hostName: string | null,
  isDiagram: boolean,
): string | null {
  const hostId = proxy ? proxy.viaHostId : artifactHost(id)
  const supported = useHostSupportsSince(hostId)
  const fallback = useOlderHostMessage(hostId)
  if (!isDiagram || supported) return null
  return hostName ? olderHostMessage(hostName) : fallback
}
