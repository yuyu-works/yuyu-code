import { hostKnownSince, SINCE_KETTU_0_1_109 } from '@shared/yuyu/kettu-version'
import { hostVersionOf } from '@renderer/lib/workflow-host-save'
import { hostOfPath } from '@renderer/lib/host-paths'
import {
  hostSupportsSince,
  olderHostMessageForPath,
  useHostKnownSince,
  useHostSupportsSince,
  useOlderHostMessage,
} from '@renderer/lib/older-host-state'

// Startup needs the plans and failure descriptions alone. Only the write controls
// check host capabilities, which also brings in the workflow YAML parser.
export * from './sync-plan'

// Older hosts can ignore the selection and write every change.
export function canScopeGitWrite(projectPath: string): boolean {
  const version = hostVersionOf(hostOfPath(projectPath))
  return version === null || hostKnownSince(version, SINCE_KETTU_0_1_109)
}

/**
 * Reactive fail-closed counterpart of `canScopeGitWrite`: guards write operations that an older
 * host would execute partially while silently ignoring new options (such as PR `deleteBranch`).
 */
export function useCanScopeGitWrite(projectPath: string): boolean {
  return useHostKnownSince(hostOfPath(projectPath), SINCE_KETTU_0_1_109)
}

/** Whether the project's host supports Git features added in 0.2.18 (unknown/dev count as new). */
export function hostSupportsGit(projectPath: string): boolean {
  return hostSupportsSince(hostOfPath(projectPath), SINCE_KETTU_0_1_109)
}

/** Reactive counterpart of `hostSupportsGit` for Git UI controls. */
export function useHostSupportsGit(projectPath: string): boolean {
  return useHostSupportsSince(hostOfPath(projectPath), SINCE_KETTU_0_1_109)
}

export function gitOlderHostReason(projectPath: string): string {
  return olderHostMessageForPath(projectPath)
}

export function useGitOlderHostReason(projectPath: string): string {
  return useOlderHostMessage(hostOfPath(projectPath))
}
