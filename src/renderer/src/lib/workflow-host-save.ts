// Only a local desktop can assume the workflow parser in this build. A browser's
// primary host is remote even though the editor addresses it with a null host id.

import { portErrorCode } from '@shared/port-rpc'
import type { WorkflowSaveParams, WorkflowSaveResult } from '@shared/workflow'
import { prepareWorkflowYamlForHost, type HostWorkflowYamlResult } from '@shared/workflow-parallel'
import { toast } from '@renderer/components/ui/toast'
import { i18n } from '@renderer/lib/i18n'
import { isWeb } from '@renderer/lib/platform'
import { useHostsStore } from '@renderer/stores/hosts'
import { useWebHostStore } from '@renderer/stores/web-host'

/**
 * Only a local desktop returns null. A remote without a reported version returns undefined.
 * A remembered version from a previous connection cannot confirm current capabilities.
 */
export function hostVersionOf(hostId: string | null): string | null | undefined {
  if (hostId !== null) {
    const hosts = useHostsStore.getState().status?.hosts
    return hosts?.find((host) => host.id === hostId)?.version || undefined
  }
  if (!isWeb) return null
  return useWebHostStore.getState().host?.version || undefined
}

/** Only a definite validation rejection precedes the write. Never replay an uncertain save. */
export async function saveWorkflowCopy(
  save: (params: WorkflowSaveParams) => Promise<WorkflowSaveResult>,
  text: string,
  approve: boolean,
): Promise<WorkflowSaveResult> {
  try {
    return await save({ text, approve })
  } catch (error) {
    // Preview can supply a temporary step ID that the host requires in the file itself.
    if (!approve || portErrorCode(error) !== 'invalid_params') throw error
    return save({ text, approve: false })
  }
}

/** Keep publication requirements separate from the target computer's supported YAML. */
export function prepareWorkflowForHostSave(
  yaml: string,
  hostId: string | null,
): Omit<HostWorkflowYamlResult, 'notice'> & {
  notice: string | null
  notifyIfStripped: () => void
} {
  const version = hostVersionOf(hostId)
  const prepared = prepareWorkflowYamlForHost(yaml, version)
  const notice = prepared.notice
    ? i18n.t('tasks:editor.parallelStrippedToast', { version: prepared.notice.hostVersion || '—' })
    : null
  return {
    text: prepared.text,
    strippedParallel: prepared.strippedParallel,
    invalidParallel: prepared.invalidParallel,
    previousParallel: prepared.previousParallel,
    notice,
    notifyIfStripped: () => {
      if (notice) toast(notice, undefined, { tone: 'info' })
    },
  }
}
