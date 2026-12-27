import { useState } from 'react'
import {
  Bookmark01Icon,
  BookmarkCheck01Icon,
  MoreHorizontalIcon,
  Store01Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { MARKET_WAIT_MS } from '@shared/market-publish'
import type { TaskDeliveryEntry as Entry, ThreadState } from '@shared/thread'
import { Button } from '@renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { toast } from '@renderer/components/ui/toast'
import { Glyph, MenuGlyph } from '@renderer/features/shell/glyph'
import { useTaskView } from '@renderer/features/tasks/use-task'
import { WorkflowChart } from '@renderer/features/tasks/workflow-chart'
import { errorMessage, hostAt } from '@renderer/lib/host'
import { tooOldForTask } from '@renderer/lib/older-host'
import { agentName } from '@renderer/stores/agents'
import { LOCAL_SCOPE, hostScope } from '@renderer/stores/host-scope'
import { publishedStore, useMarketPublishing } from '@renderer/stores/market-published'
import { useThreadsStore } from '@renderer/stores/threads'
import { pageIsKept, useKeptPage } from '@renderer/stores/kept-page'
import { useHostWorkflows, useWorkflowsStore } from '@renderer/stores/workflows'

/**
 * Whether the publish the user last asked for still waits: the agent has opened no card for it
 * yet, or the one it opened is unanswered.
 */
function publishWaits(thread: ThreadState | null | undefined, entry: Entry): boolean {
  if (entry.publishAsked === undefined) return false
  if (!thread) return true
  // Its cards come after it, so the walk back stops there.
  for (let i = thread.order.length - 1; i >= 0 && thread.order[i] !== entry.id; i--) {
    const card = thread.byId[thread.order[i]!]
    if (card?.kind !== 'market_publish' || card.fromTask?.taskId !== entry.taskId) continue
    // A card opened before the user asked again answered an earlier ask.
    if (card.expiresAt - MARKET_WAIT_MS < entry.publishAsked) return true
    return card.outcome === null
  }
  return true
}

interface WrittenProps {
  sessionId: string
  entry: Entry
  hostId: string | null
}

/** Keeping a workflow an agent wrote and that worked: in the user's own, or on the Marketplace. */
function useWritten({ sessionId, entry, hostId }: WrittenProps) {
  const kept = useKeptPage(sessionId)
  const { view } = useTaskView(entry.taskId)
  const scope = hostId === null ? LOCAL_SCOPE : hostScope(hostId)
  const publishing = useMarketPublishing(publishedStore(hostId, scope.request))
  const { entries } = useHostWorkflows(hostId)
  const [busy, setBusy] = useState<'save' | 'publish' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const saved = !!view && entries.some((e) => e.hash === view.workflowHash)
  const run = async (kind: 'save' | 'publish'): Promise<string | null> => {
    if (pageIsKept(sessionId)) return null
    setBusy(kind)
    setError(null)
    try {
      if (kind === 'save') {
        await hostAt(hostId, 'tasks.saveWorkflow', { taskId: entry.taskId })
        useWorkflowsStore.getState().changed(hostId)
      } else {
        await hostAt(hostId, 'tasks.publishWorkflow', { taskId: entry.taskId })
      }
      return null
    } catch (caught) {
      const reason = errorMessage(tooOldForTask(caught))
      setError(reason)
      return reason
    } finally {
      setBusy(null)
    }
  }
  return { view, saved, publishing, error, off: kept || busy !== null, run }
}

/** Whether the user asked to publish it and the agent's card for that is still to come. */
function usePublishWaits(sessionId: string, entry: Entry): boolean {
  return useThreadsStore((s) => publishWaits(s.replicas[sessionId]?.state, entry))
}

/** On the workflow's own card: keeping it is a menu, so the card is about what it made. */
export function WrittenMenu(props: WrittenProps) {
  const { t } = useTranslation('session')
  const { saved, publishing, off, run } = useWritten(props)
  const choose = (kind: 'save' | 'publish') =>
    void run(kind).then((failed) => failed && toast(failed, undefined, { tone: 'warning' }))
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="quiet"
            size="icon-xs"
            aria-label={t('workflow.delivery.more')}
            title={t('workflow.delivery.more')}
          />
        }
      >
        <Glyph icon={MoreHorizontalIcon} size={14} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem disabled={off || saved} onClick={() => choose('save')}>
          <MenuGlyph icon={saved ? BookmarkCheck01Icon : Bookmark01Icon} />
          {saved ? t('workflow.delivery.saved') : t('workflow.delivery.save')}
        </DropdownMenuItem>
        {publishing && (
          <DropdownMenuItem disabled={off} onClick={() => choose('publish')}>
            <MenuGlyph icon={Store01Icon} />
            {t('workflow.delivery.publish')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Under the card, once the user asked to publish: what the agent does before its own card comes. */
export function WrittenNote({ sessionId, entry, hostId }: WrittenProps) {
  const { t } = useTranslation('session')
  if (!usePublishWaits(sessionId, entry)) return null
  return (
    <p className="k-wfc__note">
      {t('workflow.delivery.publishAsked', { agent: agentName(entry.written!.agentId, hostId) })}
    </p>
  )
}

export function WrittenWorkflow({ agent, ...props }: WrittenProps & { agent: string }) {
  const { t } = useTranslation('session')
  const { sessionId, entry, hostId } = props
  const { view, saved, publishing, error, off, run } = useWritten(props)
  const waits = usePublishWaits(sessionId, entry)
  return (
    <div className="flex min-w-0 flex-col gap-2.5 border-t border-(--thread-line) pt-2.5 pl-6">
      <p className="text-small text-(--thread-muted)">
        {t('workflow.delivery.written', { agent })}
      </p>
      {view ? (
        <WorkflowChart
          workflow={view.workflow}
          agentId={entry.written!.agentId}
          agentName={agent}
          hostId={hostId}
        />
      ) : (
        <Skeleton className="h-24 w-full rounded-lg" />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={off || saved}
          onClick={() => void run('save')}
        >
          <Glyph icon={saved ? BookmarkCheck01Icon : Bookmark01Icon} size={14} />
          {saved ? t('workflow.delivery.saved') : t('workflow.delivery.save')}
        </Button>
        {publishing && (
          <Button size="sm" variant="outline" disabled={off} onClick={() => void run('publish')}>
            <Glyph icon={Store01Icon} size={14} />
            {t('workflow.delivery.publish')}
          </Button>
        )}
      </div>
      {publishing && waits && (
        <p className="text-hint text-(--thread-faint)">
          {t('workflow.delivery.publishAsked', { agent })}
        </p>
      )}
      {error && (
        <p role="alert" className="ks-card-error">
          {error}
        </p>
      )}
    </div>
  )
}
