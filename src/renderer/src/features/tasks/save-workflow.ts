import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TaskView } from '@shared/workflow'
import { serializeWorkflowToYamlV2 } from '@shared/workflow-ast'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage, hostAt } from '@renderer/lib/host'
import { prepareWorkflowForHostSave } from '@renderer/lib/workflow-host-save'
import { hostOfPath } from '@renderer/lib/host-paths'
import { useWorkflowsStore, workflowsKey } from '@renderer/stores/workflows'

/** Keeps the workflow a finished task followed in the library, while the library has none like it. */
export function useSaveWorkflow(view: TaskView | undefined): (() => void) | undefined {
  const { t } = useTranslation('tasks')
  const hostId = view ? hostOfPath(view.projectPath) : null
  const done = view?.status === 'done'
  const library = useWorkflowsStore((s) => s.byHost[workflowsKey(hostId)])
  const loaded = library?.loaded === true
  const [saved, setSaved] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (done && !loaded) void useWorkflowsStore.getState().load(hostId)
  }, [done, loaded, hostId])
  if (!view || !done || !loaded || busy || saved === view.id) return undefined
  if (library.entries.some((entry) => entry.id === view.workflowId)) return undefined
  const save = async () => {
    setBusy(true)
    try {
      const prepared = prepareWorkflowForHostSave(serializeWorkflowToYamlV2(view.workflow), hostId)
      const { entry } = await hostAt(hostId, 'workflows.save', {
        text: prepared.text,
        approve: true,
      })
      await useWorkflowsStore.getState().load(hostId)
      setSaved(view.id)
      toast(t('workbench.savedWorkflowToast', { name: entry.name }), undefined, {
        tone: 'success',
        ...(prepared.notice ? { description: prepared.notice } : {}),
      })
    } catch (reason) {
      toast(errorMessage(reason), undefined, { tone: 'warning' })
    } finally {
      setBusy(false)
    }
  }
  return () => void save()
}
