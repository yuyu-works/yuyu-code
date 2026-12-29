import { useTranslation } from 'react-i18next'
import type { SessionSummary } from '@shared/agent-host'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage } from '@renderer/lib/host'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { useHostName } from '@renderer/stores/window-host'
import { useInboxUiStore } from './inbox-store'
import type { InboxEntryItem } from './requests-model'
import { sendInboxNote } from './send-note'
import { isCurrentRequest, requestHostOnline } from './use-requests'

/** Keep notes and in-flight sends across reader changes. A late receipt owns only its own draft. */
export function useInboxNote(session: SessionSummary | null, request?: InboxEntryItem) {
  const { t } = useTranslation('overview')
  const hostName = useHostName()
  const entry = request?.entry
  const requestId =
    entry?.kind === 'tool' || entry?.kind === 'bot_work_request'
      ? entry.permission?.requestId
      : undefined
  const key = request
    ? JSON.stringify(['req', request.hostId, request.sessionId, request.entryId, requestId])
    : `overview-note:${session?.id}`
  const draft = useInboxUiStore((s) => s.drafts[key] ?? '')
  const sending = useInboxUiStore((s) => Boolean(s.busyBySender[key]))
  const setDraft = (text: string) => useInboxUiStore.getState().setDraft(key, text)

  async function send() {
    const ui = useInboxUiStore.getState()
    const text = draft.trim()
    if (!session || !text || ui.busyBySender[key] || ui.drafts[key] !== draft) return
    const hostId = hostOfSession(session)
    if (!requestHostOnline(hostId) || (request && !requestHostOnline(request.hostId))) {
      toast(
        t('inbox.requests.offline', {
          name: hostName(requestHostOnline(hostId) ? (request?.hostId ?? null) : hostId),
        }),
        undefined,
        { tone: 'warning' },
      )
      return
    }
    const live = useSessionsStore.getState().byId[session.id]
    if (
      !live ||
      live.archivedAt != null ||
      hostOfSession(live) !== hostId ||
      (request && !isCurrentRequest(request))
    ) {
      toast(t('inbox.requests.expired'), undefined, { tone: 'warning' })
      return
    }
    ui.setSenderBusy(key, true)
    const arrived = () => {
      if (useInboxUiStore.getState().drafts[key] === draft) setDraft('')
    }
    try {
      await sendInboxNote(session.id, text, arrived)
      arrived()
      toast(t('overview.toast.sent'))
    } catch (caught) {
      toast(errorMessage(caught), undefined, { tone: 'warning' })
    } finally {
      ui.setSenderBusy(key, false)
    }
  }

  return { draft, setDraft, sending, send }
}
