import { createContext, useContext, type ReactNode } from 'react'
import type { PendingPermission, ToolContent, ToolKind } from '@shared/thread'

/** True when a waiting bot work edit request carries no inline diff (omitted past the 256 KiB cap). */
export function hasOmittedWorkChanges(entry: {
  kind: string
  toolKind?: ToolKind
  content?: readonly ToolContent[]
  permission?: PendingPermission | null
}): boolean {
  if (entry.kind !== 'bot_work_request') return false
  if (entry.toolKind !== 'edit') return false
  if (!entry.permission) return false
  return !(entry.content ?? []).some((item) => item.type === 'diff')
}

export const WorkChangesNoticeContext = createContext<ReactNode>(null)

export function useWorkChangesNotice(): ReactNode {
  return useContext(WorkChangesNoticeContext)
}
