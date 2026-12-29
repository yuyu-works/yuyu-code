import { toast } from '@renderer/components/ui/toast'
import { host } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { useSessionsStore } from '@renderer/stores/sessions'

/**
 * Regenerates a session's title with the host's configured lightweight model using its latest
 * conversation context and the client's current UI language.
 */
export async function regenerateSessionTitle(sessionId: string): Promise<string | null> {
  const store = useSessionsStore.getState()
  if (store.regeneratingTitles[sessionId]) return null
  store.setRegeneratingTitle(sessionId, true)
  const language = i18n.language || undefined
  try {
    const result = await host('sessions.regenerateTitle', {
      sessionId,
      ...(language ? { language } : {}),
    })
    if (result.fallbackFrom && result.agent) {
      toast(
        i18n.t('sidebar:row.regenerateTitleFallback', {
          from: result.fallbackFrom,
          agent: result.agent,
        }),
      )
    }
    return result.title
  } finally {
    useSessionsStore.getState().setRegeneratingTitle(sessionId, false)
  }
}
