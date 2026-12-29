import { hostKnownSince, SINCE_KETTU_0_1_109 } from '@shared/yuyu/kettu-version'
import { hostVersionOf } from '@renderer/lib/workflow-host-save'
import { hostOfPath } from '@renderer/lib/host-paths'

// Startup needs the plans and failure descriptions alone. Only the write controls
// check host capabilities, which also brings in the workflow YAML parser.
export * from './sync-plan'

// Older hosts can ignore the selection and write every change.
export function canScopeGitWrite(projectPath: string): boolean {
  const version = hostVersionOf(hostOfPath(projectPath))
  return version === null || hostKnownSince(version, SINCE_KETTU_0_1_109)
}
