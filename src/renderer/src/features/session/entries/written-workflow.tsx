import { useState } from 'react'
import { BookmarkCheck01Icon, Bookmark01Icon, Store01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { MARKET_WAIT_MS } from '@shared/market-publish'
import type { TaskDeliveryEntry as Entry, ThreadState } from '@shared/thread'
import { Button } from '@renderer/components/ui/button'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { Glyph } from '@renderer/features/shell/glyph'
import { useTaskView } from '@renderer/features/tasks/use-task'
import { WorkflowChart } from '@renderer/features/tasks/workflow-chart'
import { errorMessage, hostAt } from '@renderer/lib/host'
import { tooOldForTask } from '@renderer/lib/older-host'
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

export function WrittenWorkflow({
  sessionId,
  entry,
  hostId,
  agent,
}: {
  sessionId: string
  entry: Entry
  hostId: string | null
  agent: string
}) {
  const { t } = useTranslation('session')
  const kept = useKeptPage(sessionId)
  const { view } = useTaskView(entry.taskId)
  const scope = hostId === null ? LOCAL_SCOPE : hostScope(hostId)
  const publishing = useMarketPublishing(publishedStore(hostId, scope.request))
  const waits = useThreadsStore((s) => publishWaits(s.replicas[sessionId]?.state, entry))
  const { entries } = useHostWorkflows(hostId)
  const [busy, setBusy] = useState<'save' | 'publish' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const saved = !!view && entries.some((e) => e.hash === view.workflowHash)
  const run = async (kind: 'save' | 'publish') => {
    if (pageIsKept(sessionId)) return
    setBusy(kind)
    setError(null)
    try {
      if (kind === 'save') {
        await hostAt(hostId, 'tasks.saveWorkflow', { taskId: entry.taskId })
        useWorkflowsStore.getState().changed(hostId)
      } else {
        await hostAt(hostId, 'tasks.publishWorkflow', { taskId: entry.taskId })
      }
    } catch (caught) {
      setError(errorMessage(tooOldForTask(caught)))
    } finally {
      setBusy(null)
    }
  }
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
          disabled={kept || saved || busy !== null}
          onClick={() => void run('save')}
        >
          <Glyph icon={saved ? BookmarkCheck01Icon : Bookmark01Icon} size={14} />
          {saved ? t('workflow.delivery.saved') : t('workflow.delivery.save')}
        </Button>
        {publishing && (
          <Button
            size="sm"
            variant="outline"
            disabled={kept || busy !== null}
            onClick={() => void run('publish')}
          >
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
