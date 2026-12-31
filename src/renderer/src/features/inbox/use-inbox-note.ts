import { useTranslation } from 'react-i18next'
import type { SessionSummary } from '@shared/agent-host'
import {
  answerOverviewPermission,
  type OverviewNoteTransport,
} from '@shared/overview-note-delivery'
import type { PendingPermission, PermissionOption } from '@shared/thread'
import { respondToPermission } from '@renderer/features/session/entries/helpers'
import { toast } from '@renderer/components/ui/toast'
import { errorCode, errorMessage, host } from '@renderer/lib/host'
import { i18n } from '@renderer/lib/i18n'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { useHostName } from '@renderer/stores/window-host'
import { inboxUndoQueue, useInboxUiStore } from './inbox-store'
import type { InboxEntryItem } from './requests-model'
import { sendInboxNote } from './send-note'
import { isCurrentRequest, requestHostOnline, requestInstance } from './use-requests'

const noteTransport: OverviewNoteTransport = {
  queue: (sessionId, text, requestId) =>
    host('sessions.queue', { sessionId, content: [{ type: 'text', text }], requestId }),
  steer: (sessionId, itemId) => host('sessions.steer', { sessionId, itemId }),
  sendNow: (sessionId, itemId) => host('sessions.sendNow', { sessionId, itemId }),
  errorCode,
}

export function clearSentDraft(key: string, edit: number | undefined) {
  const ui = useInboxUiStore.getState()
  if (edit !== undefined && ui.draftEdits[key] === edit) ui.setDraft(key, '')
}

export async function respondWithInboxNote(
  item: InboxEntryItem,
  permission: PendingPermission,
  option: PermissionOption,
) {
  const key = requestInstance(item)
  const ui = useInboxUiStore.getState()
  const note = ui.drafts[key]?.trim()
  const edit = ui.draftEdits[key]
  const respond = (id: string, text?: string) =>
    respondToPermission(item.sessionId, permission, id, text)
  // A note already sent separately must not be submitted again with the answer.
  if (!note || ui.busyBySender[key]) return respond(option.id)

  ui.setSenderBusy(key, true)
  try {
    const { noteError, retryNote } = await answerOverviewPermission({
      sessionId: item.sessionId,
      option,
      note,
      action:
        option.kind === 'reject_once' || option.kind === 'reject_always' ? 'denied' : 'allowed',
      respond,
      transport: noteTransport,
    })
    if (!retryNote) return clearSentDraft(key, edit)
    // The approval is final. Retry only its note, retaining the original queue id.
    const t = i18n.getFixedT(null, 'overview')
    const failed = (error: unknown) => {
      toast(
        t('inbox.requests.noteFailed'),
        {
          label: t('inbox.requests.retryLoad'),
          onClick: () => {
            void retryNote().then(() => {
              clearSentDraft(key, edit)
              toast(t('overview.toast.sent'), undefined, { tone: 'success' })
            }, failed)
          },
        },
        { description: errorMessage(error), tone: 'warning', duration: Infinity },
      )
    }
    failed(noteError)
  } finally {
    ui.setSenderBusy(key, false)
  }
}

/** Keep notes and in-flight sends across reader changes. A late receipt owns only its own draft. */
export function useInboxNote(session: SessionSummary | null, request?: InboxEntryItem) {
  const { t } = useTranslation('overview')
  const hostName = useHostName()
  const key = request ? requestInstance(request) : `overview-note:${session?.id}`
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
    const edit = ui.draftEdits[key]
    const arrived = () => clearSentDraft(key, edit)
    try {
      await sendInboxNote(session.id, text, arrived)
      arrived()
      toast(t('overview.toast.sent'))
    } catch (caught) {
      if (edit !== undefined && useInboxUiStore.getState().draftEdits[key] === edit) {
        inboxUndoQueue.restoreInput(key, edit)
      }
      toast(errorMessage(caught), undefined, { tone: 'warning' })
    } finally {
      ui.setSenderBusy(key, false)
    }
  }

  return { draft, setDraft, sending, send }
}
