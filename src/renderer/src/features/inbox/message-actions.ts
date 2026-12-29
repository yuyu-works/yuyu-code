import { useMemo } from 'react'
import type { AgentInboxItem } from '@shared/agent-inbox'
import { toast } from '@renderer/components/ui/toast'
import { i18n } from '@renderer/lib/i18n'
import { useAgentInboxStore } from '@renderer/stores/agent-inbox'
import { isHostOnline, otherHosts, useHostsStore } from '@renderer/stores/hosts'
import { useRemindersStore } from '@renderer/stores/reminders'
import { useInboxUiStore, type ScheduleInboxCommitInput } from './inbox-store'
import type { InboxSenderRow } from './senders-model'

// Opening the message can mark it read while the user is answering.
function messageContents(item: AgentInboxItem) {
  return JSON.stringify({ ...item, unread: undefined, updatedAt: undefined })
}

function messageError({ latest, hostId, dueReminder }: InboxSenderRow): string | null {
  if (hostId !== null) {
    const host = otherHosts(useHostsStore.getState()).find((h) => h.id === hostId)
    if (!isHostOnline(host?.connection)) {
      return i18n.t('overview:inbox.requests.offline', { name: host?.name ?? hostId })
    }
  }
  const expired = i18n.t('overview:inbox.requests.expired')
  if (!latest) {
    if (!dueReminder) return null
    const current = useRemindersStore.getState().byId[dueReminder.id]
    return JSON.stringify(current) === JSON.stringify(dueReminder) ? null : expired
  }
  const { byId, hosts } = useAgentInboxStore.getState()
  const current = byId[latest.id]
  if (!current || (hosts[latest.id] ?? null) !== hostId) return expired
  if (current === latest) return null
  return messageContents(current) === messageContents(latest) ? null : expired
}

/** Check the displayed message both before clearing inputs and when Undo expires. */
export function useMessageActions(sender: InboxSenderRow, draft: string) {
  const selectionSource = useMemo(
    () =>
      sender.latest?.items?.length
        ? JSON.stringify([sender.hostId, messageContents(sender.latest)])
        : undefined,
    [sender.hostId, sender.latest],
  )
  return useMemo(() => {
    const { key, latest, dueReminder } = sender
    function canSend() {
      const ui = useInboxUiStore.getState()
      if (ui.busyBySender[key] || (ui.drafts[latest?.id ?? key] ?? '') !== draft) return false
      if (
        ui.optimisticCommits.some(({ overlay }) =>
          'itemId' in overlay
            ? overlay.itemId === latest?.id
            : overlay.reminderId === dueReminder?.id,
        )
      )
        return false
      const error = messageError(sender)
      if (error) toast(error, undefined, { tone: 'warning' })
      return !error
    }
    function scheduleCommit(input: ScheduleInboxCommitInput) {
      return useInboxUiStore.getState().scheduleCommit({
        ...input,
        commit: async () => {
          const error = messageError(sender)
          if (error) throw new Error(error)
          await input.commit()
        },
      })
    }
    return { canSend, scheduleCommit, selectionSource }
  }, [sender, draft, selectionSource])
}
