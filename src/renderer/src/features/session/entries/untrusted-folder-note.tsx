import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { emitAppEvent } from '@renderer/app/events'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { allowProjectConfig } from '../allow-project-config'

/** Says so on a request, with the way to the folder's card, or to take back the no. */
export function UntrustedFolderNote({
  sessionId,
  asked,
  agentName,
}: {
  sessionId: string
  asked: string | null
  agentName: string
}) {
  const { t } = useTranslation('session')
  const kept = useKeptPage(sessionId)
  const [busy, setBusy] = useState(false)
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
