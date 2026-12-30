import { useTranslation } from 'react-i18next'
import type { McpNoticeServer } from '@shared/thread'
import { AlertAction } from '@renderer/components/ui/alert'
import { Button } from '@renderer/components/ui/button'
import { keptItemKey } from '@renderer/features/marketplace/model'
import { scopeOfHost } from '@renderer/stores/host-scope'
import { useSessionsStore } from '@renderer/stores/sessions'
import { openMarketplace } from '@renderer/stores/view'
import { useSessionHost } from './session-host'

/**
 * The action on a host MCP notice card: opens that library server's page on the session's host
 * so the user can review tool changes, fill in a value, sign in, or inspect a failure.
 */
export function McpNoticeAction({
  sessionId,
  mcpServer,
  hasDetail,
}: {
  sessionId: string
  mcpServer: McpNoticeServer
  hasDetail: boolean
}) {
  const { t } = useTranslation('session')
  const { hostId } = useSessionHost(sessionId)
  const { useSettingsStore } = scopeOfHost(hostId)
  // Hide once the host's settings are loaded without error and no longer contain the server.
  const gone = useSettingsStore(
    (s) =>
      s.loaded &&
      !s.error &&
      !s.settings.marketplace.mcp.some((server) => server.id === mcpServer.id),
  )
  if (gone) return null

  const label =
    mcpServer.why === 'held'
      ? t('thread.mcpNotice.held')
      : mcpServer.why === 'key'
        ? t('thread.mcpNotice.key')
        : mcpServer.why === 'sign-in'
          ? t('thread.mcpNotice.signIn')
          : t('thread.mcpNotice.open')

  const open = () => {
    const session = useSessionsStore.getState().byId[sessionId]
    const from = session
      ? { kind: 'session' as const, sessionId, projectPath: session.projectPath }
      : undefined
    openMarketplace({
      item: keptItemKey('mcp', mcpServer.id),
      tab: 'installed',
      hostId,
      ...(from ? { from } : {}),
    })
  }

  return (
    <AlertAction className={hasDetail ? 'top-2' : 'top-1/2 -translate-y-1/2'}>
      <Button size="xs" variant="outline" onClick={open}>
        {label}
      </Button>
    </AlertAction>
  )
}
