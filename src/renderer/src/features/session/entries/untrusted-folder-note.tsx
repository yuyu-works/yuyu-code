import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { markHidden } from '@shared/hidden-text'
import { emitAppEvent } from '@renderer/app/events'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { useProjectConfigDismissed } from '@renderer/stores/project-config-events'
import { allowProjectConfig } from '../allow-project-config'

/** Says so on a request, with the way to the folder's card, or to take back the no. */
export function UntrustedFolderNote({
  sessionId,
  asked,
  servers,
  agentName,
}: {
  sessionId: string
  asked: string | null
  servers?: string[]
  agentName: string
}) {
  const { t } = useTranslation('session')
  const kept = useKeptPage(sessionId)
  const dismissed = useProjectConfigDismissed(sessionId)
  const [busy, setBusy] = useState(false)
  if (servers?.length) {
    const names = servers.slice(0, 3).map(markHidden).join(', ')
    const list =
      servers.length > 3
        ? t('permission.untrusted.serverCount', { names, total: servers.length })
        : names
    return (
      <p className="ks-permission__note">
        {t('permission.untrusted.servers', { agent: agentName, servers: list })}
        {!dismissed &&
          ' ' +
            t('permission.untrusted.banner', {
              action: t('projectMcp.skippedBanner.allowReload'),
            })}
      </p>
    )
  }
  const act = (): void => {
    if (asked) {
      emitAppEvent({ kind: 'reveal-entry', sessionId, entryId: asked })
      return
    }
    if (pageIsKept(sessionId)) return
    setBusy(true)
    void allowProjectConfig(sessionId).finally(() => setBusy(false))
  }
  return (
    <p className="ks-permission__note">
      {t('permission.untrusted.why', { agent: agentName })}{' '}
      <button
        type="button"
        className="ks-permission__note-action"
        disabled={busy || (!asked && kept)}
        onClick={act}
      >
        {t(asked ? 'permission.untrusted.show' : 'permission.untrusted.trust')}
      </button>
    </p>
  )
}
