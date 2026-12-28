import type { RemoteDesktopBinaryViewerHandle } from '@shared/remote-desktop'
import {
  pressPrivacy,
  privacyAfter,
  type RemoteDesktopPrivacy,
} from '@shared/remote-desktop-privacy'
import { isWeb } from '@renderer/lib/platform'
import type { RemoteDesktopSessionSnapshot } from './remote-desktop-sessions'

type PrivacyPatch = { privacy: RemoteDesktopPrivacy | null }

interface Viewer {
  snapshot: RemoteDesktopSessionSnapshot
  binary: RemoteDesktopBinaryViewerHandle | null
  privacyTimer?: ReturnType<typeof setTimeout>
}

export function updatePrivacy(
  entry: Viewer,
  event: Parameters<typeof privacyAfter>[1],
): PrivacyPatch {
  clearTimeout(entry.privacyTimer)
  entry.privacyTimer = undefined
  return { privacy: privacyAfter(entry.snapshot.privacy ?? null, event) }
}

export function togglePrivacy(entry: Viewer, commit: (patch: PrivacyPatch) => void): void {
  const { binary, snapshot } = entry
  // A returning picture can go live before the new session.ready confirms support.
  if (!binary || !snapshot.viewerId) return
  const request = pressPrivacy(snapshot.privacy ?? null, snapshot.phase === 'live', isWeb)
  if (!request) return
  entry.privacyTimer = setTimeout(() => {
    if (entry.snapshot.privacy === request.privacy)
      commit(updatePrivacy(entry, { type: 'timeout' }))
  }, 5_000)
  commit({ privacy: request.privacy })
  binary.send(request.message)
}
