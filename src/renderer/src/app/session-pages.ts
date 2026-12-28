import { rawSessionId, sessionKey } from '@shared/session-keys'
import type { SessionSnapshot } from '@shared/thread'
import { hostListed } from '@renderer/app/host-sessions'
import { followRemoteAsks, fromHost } from '@renderer/lib/host'
import { useBotsStore } from '@renderer/stores/bots'
import { PagePrefetch } from '@renderer/stores/page-prefetch'
import { keepSessionPages } from '@renderer/stores/session-pages'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'

/** What the connections to other hosts tell of. */
export interface SessionPagesHosts {
  opened(hostId: string): void
  closed(hostId: string): void
}

/** Keeps the latest pages of other hosts' sessions on this computer, and reads the likely ones ahead. */
export function initSessionPages(): SessionPagesHosts | null {
  const { sessionPages, hosts } = window.kettu
  const { cancellable } = hosts
  if (!sessionPages || !cancellable) return null
  const keeper = keepSessionPages(sessionPages, hostListed)
  const prefetch = new PagePrefetch({
    sessions: (hostId) =>
      Object.values(useSessionsStore.getState().byId).filter(
        (summary) => hostOfSession(summary) === hostId,
      ),
    botMains: (hostId) => {
      const { byId, homes } = useBotsStore.getState()
      const mains = Object.values(byId).map((bot) =>
        homes[bot.id] === hostId ? bot.mainSessionId : null,
      )
      return new Set(mains.filter((id) => id !== null))
    },
    kept: async (hostId) =>
      (await sessionPages.list(hostId)).map((page) => ({
        ...page,
        sessionId: sessionKey(hostId, page.sessionId),
      })),
    followed: (sessionId) => sessionId in useThreadsStore.getState().replicas,
    read: (hostId, sessionId) => {
      // Not through `hostAt`, whose requests are ones the user waits for.
      const request = cancellable(hostId, 'sessions.snapshot', {
        sessionId: rawSessionId(sessionId),
      })
      return {
        answer: request.answer.then(
          (result) => fromHost(hostId, 'sessions.snapshot', result, sessionId) as SessionSnapshot,
        ),
        cancel: () => request.cancel(),
      }
    },
    save: (hostId, page, state) => keeper.save(hostId, page, false, state),
    now: Date.now,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout> | undefined),
  })
  followRemoteAsks((method, answer) => prefetch.asks(method, answer))
  useSessionsStore.subscribe((state, previous) => {
    if (state.byId !== previous.byId) prefetch.changed()
  })
  window.addEventListener('online', () => prefetch.networkChanged())
  window.addEventListener('pagehide', () => keeper.flush())
  return {
    opened(hostId) {
      keeper
        .listed(hostId)
        .catch((error: unknown) => console.warn('Could not list kept session pages', error))
      prefetch.opened(hostId)
    },
    closed: (hostId) => prefetch.closed(hostId),
  }
}
