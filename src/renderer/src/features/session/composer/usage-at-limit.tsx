import { useTranslation } from 'react-i18next'
import type { AgentId } from '@shared/thread'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { openHostSettingsRow } from '@renderer/features/settings/host-sections'
import { hostOfPath } from '@renderer/lib/host-paths'
import { scopeOfHost } from '@renderer/stores/host-scope'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'

export function UsageAtLimitFooter({
  sessionId,
  agentId,
  standalone = false,
  onLeave,
}: {
  sessionId: string
  agentId: AgentId
  standalone?: boolean
  onLeave: () => void
}) {
  const { t } = useTranslation('composer')
  const kept = useKeptPage(sessionId)
  const projectPath = useSessionsStore((s) => s.byId[sessionId]?.projectPath)
  const origin = useSessionsStore((s) => s.byId[sessionId]?.origin)
  const sessionView = useThreadsStore((s) => s.replicas[sessionId]?.state?.session)

  const hostId = projectPath !== undefined ? hostOfPath(projectPath) : null
  const useScopedSettingsStore = scopeOfHost(hostId).useSettingsStore
  const mode = useScopedSettingsStore(({ settings, loaded, error }) => {
    // Another host's values show once it sent them, never the defaults in their place.
    if (hostId !== null && (!loaded || error)) return null
    if (settings.atLimit === undefined) return null
    return (
      settings.atLimit[agentId]?.mode ?? (settings.general.continueAfterLimit ? 'wait' : 'stop')
    )
  })
  if (!mode || origin === 'subagent' || origin === 'bot_work') return null
  if (sessionView?.provider || sessionView?.pendingProvider?.provider) return null

  return (
    <div
      className={
        standalone ? 'kettu-ctx__at-limit kettu-ctx__at-limit--standalone' : 'kettu-ctx__at-limit'
      }
      data-usage-at-limit=""
    >
      <span className="kettu-ctx__at-limit-copy">
        <span className="kettu-ctx__at-limit-title">
          {mode === 'wait' ? t('usage.atLimit.wait') : t('usage.atLimit.stop')}
        </span>
      </span>
      <button
        type="button"
        className="kettu-ctx__at-limit-btn"
        data-usage-at-limit-change=""
        disabled={kept}
        onClick={() => {
          if (pageIsKept(sessionId)) return
          onLeave()
          openHostSettingsRow(hostId, 'agents', agentId, 'at-limit')
        }}
      >
        {t('usage.atLimit.change')}
      </button>
    </div>
  )
}
