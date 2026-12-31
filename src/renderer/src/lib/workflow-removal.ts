import type { HostParams } from '@shared/agent-host'
import { isUnsupportedRemoteMethodError } from '@shared/remote-session-compat'
import type { WireWorkflowEntry } from '@shared/workflow'

/** Capture the choice when the dialog opens, even if the list changes before confirmation. */
export function workflowRemoval(
  entry: Pick<WireWorkflowEntry, 'id' | 'file' | 'hash' | 'workflow'>,
) {
  return {
    workflowId: entry.id,
    broken: entry.workflow ? null : { file: entry.file, hash: entry.hash },
  }
}

export type WorkflowRemoval = ReturnType<typeof workflowRemoval>

export async function requestWorkflowRemoval(
  request: <M extends 'workflows.remove' | 'workflows.removeBroken'>(
    method: M,
    params: HostParams<M>,
  ) => Promise<unknown>,
  { workflowId, broken }: WorkflowRemoval,
): Promise<'removed' | 'remaining' | 'unidentified' | 'unsupported'> {
  if (!broken) {
    await request('workflows.remove', { workflowId })
    return 'removed'
  }
  const { file, hash } = broken
  if (!file || !hash) return 'unidentified'
  try {
    const result = await request('workflows.removeBroken', { workflowId, file, hash })
    if (
      !result ||
      typeof result !== 'object' ||
      !('remaining' in result) ||
      typeof result.remaining !== 'boolean'
    )
      return 'unsupported'
    return result.remaining ? 'remaining' : 'removed'
  } catch (error) {
    if (isUnsupportedRemoteMethodError(error)) return 'unsupported'
    throw error
  }
}
