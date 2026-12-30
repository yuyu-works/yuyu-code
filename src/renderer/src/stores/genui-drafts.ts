// Shared in-memory GenUI form draft coordinator for the renderer, kept apart from lazy-loaded
// `genui-card.tsx` so session and host lifecycle stores can flush or clear drafts directly.

import { createGenUiStateCoordinator } from '@shared/genui-state-saver'
import { hostOfSessionKey } from '@shared/session-keys'

export const genUiStateCoordinator = createGenUiStateCoordinator()

/** Marks a host's GenUI drafts offline (`null` for the primary connection) so pending edits stay owed until reconnect. */
export function markHostGenUiDraftsOffline(hostId: string | null): void {
  genUiStateCoordinator.setOnlineFor((key) => hostOfSessionKey(key) === hostId, false)
}

/** Marks a host online again (`null` for the primary connection) and retries any owed GenUI drafts once. */
export function flushHostGenUiDrafts(hostId: string | null): void {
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
