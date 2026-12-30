// Shared in-memory GenUI form draft coordinator for the renderer, kept apart from lazy-loaded
// `genui-card.tsx` so session/host/account lifecycle stores can flush or clear drafts directly.

import { createGenUiStateCoordinator } from '@shared/genui-state-saver'
import { hostOfSessionKey } from '@shared/session-keys'

export const genUiStateCoordinator = createGenUiStateCoordinator()

/** Marks a remote host's GenUI drafts offline so pending edits stay owed until reconnect. */
export function markHostGenUiDraftsOffline(hostId: string): void {
  genUiStateCoordinator.setOnlineFor((key) => hostOfSessionKey(key) === hostId, false)
}

/** Marks a remote host online again and retries any owed GenUI drafts for that host once. */
export function flushHostGenUiDrafts(hostId: string): void {
  genUiStateCoordinator.setOnlineFor((key) => hostOfSessionKey(key) === hostId, true)
}

/** Drops all in-memory GenUI drafts for a deleted session. */
export function forgetSessionGenUiDrafts(sessionId: string): void {
  const prefix = `${sessionId}:`
  genUiStateCoordinator.clear((key) => key.startsWith(prefix))
}

/** Drops all in-memory GenUI drafts for a removed remote host. */
export function forgetHostGenUiDrafts(hostId: string): void {
  genUiStateCoordinator.clear((key) => hostOfSessionKey(key) === hostId)
}

/** Drops all in-memory GenUI drafts (for example on sign-out or account switch). */
export function clearAllGenUiDrafts(): void {
  genUiStateCoordinator.clear()
}
