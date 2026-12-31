import { isRemoteDesktopQuality, type RemoteDesktopQuality } from '@shared/remote-desktop'
import { desktopQualityKey } from '@shared/screen-window'
import { readJson, writeJson } from '@renderer/lib/storage'
import { useAccountStore } from './account'
import { useWebHostStore } from './web-host'
import type { ManagedSession, RemoteDesktopTransportAdapter } from './remote-desktop-session-model'

function webKey(hostId: string | null) {
  const home = useWebHostStore.getState().host
  const account = useAccountStore.getState().status
  const user = account?.state === 'signed-in' ? account.account.id : undefined
  if (!user && window.kettu?.hosted === true) return null
  const key = desktopQualityKey(user, home?.device?.id, hostId ?? home?.id)
  return key && `remote-desktop.quality.${key}`
}

function desktopPreference() {
  const api = typeof window !== 'undefined' && window.kettu?.remoteDesktop
  return api && 'qualityPreference' in api ? api.qualityPreference : undefined
}

/** Only the desktop's local app state needs an asynchronous read. */
export function loadQuality(entry: ManagedSession, handover?: RemoteDesktopQuality) {
  const { hostId } = entry
  if (typeof window !== 'undefined' && (hostId === null || window.kettu?.client === 'web')) {
    const key = webKey(hostId)
    entry.qualityKey = key
    const stored = key && readJson<unknown>(key, null)
    return isRemoteDesktopQuality(stored) ? stored : undefined
  }
  const preference = desktopPreference()
  if (!hostId || !preference) return handover ?? entry.snapshot.quality
  return desktopQuality(preference, hostId, null, handover)
}

async function desktopQuality(
  preference: NonNullable<ReturnType<typeof desktopPreference>>,
  hostId: string,
  value: RemoteDesktopQuality | null,
  handover?: RemoteDesktopQuality,
) {
  try {
    const stored = await preference(hostId, value)
    return isRemoteDesktopQuality(stored) ? stored : handover
  } catch {
    return handover
  }
}

/** A fallback to RPC can run after the browser has changed accounts or hosts. */
export function qualityParams(entry: ManagedSession) {
  const { quality } = entry.snapshot
  if (entry.qualityKey !== undefined && entry.qualityKey !== webKey(entry.hostId)) return {}
  return quality ? { quality } : {}
}

export function rememberQuality(entry: ManagedSession, quality: RemoteDesktopQuality) {
  if (
    !isRemoteDesktopQuality(quality) ||
    quality === entry.snapshot.quality ||
    !entry.snapshot.attached ||
    entry.snapshot.phase !== 'live' ||
    !entry.snapshot.viewerId
  )
    return false
  const { hostId, qualityKey } = entry
  if (qualityKey !== undefined) {
    if (webKey(hostId) !== qualityKey) return false
    if (qualityKey) writeJson(qualityKey, quality)
  } else if (hostId) {
    const preference = desktopPreference()
    if (preference) void desktopQuality(preference, hostId, quality)
  }
  return true
}

export async function sendQuality(
  entry: ManagedSession,
  quality: RemoteDesktopQuality,
  request: RemoteDesktopTransportAdapter['request'],
) {
  if (entry.binary) return entry.binary.send({ type: 'session.setQuality', quality })
  const viewerId = entry.snapshot.viewerId
  if (viewerId)
    await request(entry.hostId, 'remoteDesktop.setQuality', { viewerId, quality }).catch(() => {})
}
