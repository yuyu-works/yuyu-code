// Session-level Windows mapped drive resolution, launch-path recording, output path normalization,
// and one-time CLAUDE.md UNC warning helpers.

import { harnessOf, type Patch } from '@shared/thread'
import type { MappedDriveRoot } from '@shared/mapped-drive'
import type { Platform } from '@shared/platform'
import { agentEntryBefore } from '../artifacts/entries'
import type { SessionOptions } from '../connection'
import { template } from '@shared/message-templates'
import { t } from '../i18n'
import {
  hasClaudeInstructionsFile,
  isWindowsUncPath,
  isWindowsWslUncPath,
  MappedDriveResolver,
  outputTargetsMappedDrive,
  rewriteMapperOutputPaths,
  type ResolvedLaunchPath,
} from '../mapped-paths'
import type { MapperOutput } from '../session-updates'
import type { SessionRecord } from '../storage'
import type { Live } from './live'

export interface SessionMappedCwdDeps {
  platform: Platform
  resolver: MappedDriveResolver
  preferredRoots(projectPath?: string): readonly MappedDriveRoot[]
  hasClaudeInstructions?(folder: string): Promise<boolean>
}

export class SessionMappedCwd {
  constructor(private readonly deps: SessionMappedCwdDeps) {}

  /** Resolves a launch directory for a brand-new or renewed session (may use a verified drive path). */
  resolveForNew(record: SessionRecord, canonicalCwd: string): Promise<ResolvedLaunchPath> {
    if (this.deps.platform !== 'win32' || !isWindowsUncPath(canonicalCwd)) {
      return Promise.resolve({ cwd: canonicalCwd, mapping: null })
    }
    const owner = record.projectOwner ?? record.projectPath
    return this.deps.resolver.resolveLaunchPath(canonicalCwd, this.deps.preferredRoots(owner))
  }

  /**
   * Resolves a launch directory for an existing session:
   * - Legacy sessions (or sessions originally started on UNC) have no `record.launchCwd` and
   *   always stay on `canonicalCwd` so resume/load/fork still finds Claude Code's session folder.
   * - Sessions created on a mapped drive re-verify the drive live and fall back to `canonicalCwd`
   *   if disconnected, retargeted, or timed out.
   */
  resolveForExisting(record: SessionRecord, canonicalCwd: string): Promise<ResolvedLaunchPath> {
    if (!record.launchCwd) {
      return Promise.resolve({ cwd: canonicalCwd, mapping: null })
    }
    return this.deps.resolver.resolveExistingLaunchCwd(record.launchCwd, canonicalCwd)
  }

  /**
   * Resolves the launch directory for a forked session:
   * - Same-directory forks use the source session's existing launch policy so the harness can find
   *   the source transcript under its original directory key.
   * - New-worktree forks resolve fresh against the project's verified mapped drive.
   */
  resolveForFork(
    sourceRecord: SessionRecord,
    forkCanonicalCwd: string,
    hasOwnWorktree: boolean,
  ): Promise<ResolvedLaunchPath> {
    return hasOwnWorktree
      ? this.resolveForNew(sourceRecord, forkCanonicalCwd)
      : this.resolveForExisting(sourceRecord, forkCanonicalCwd)
  }

  /** Resolves a verified mapped drive path for a standalone probe such as slash-command listing. */
  async resolveProbeCwd(canonicalCwd: string, projectPath?: string): Promise<string> {
    if (this.deps.platform !== 'win32' || !isWindowsUncPath(canonicalCwd)) return canonicalCwd
    const resolved = await this.deps.resolver.resolveLaunchPath(
      canonicalCwd,
      this.deps.preferredRoots(projectPath ?? canonicalCwd),
    )
    return resolved.cwd
  }

  /** Resolves verified mapped drive paths for extra authorized workspace directories. */
  async resolveAdditionalDirectories(
    extraRoots: readonly string[],
    projectPath?: string,
  ): Promise<string[]> {
    if (this.deps.platform !== 'win32' || extraRoots.length === 0) return [...extraRoots]
    const preferred = this.deps.preferredRoots(projectPath)
    return Promise.all(
      extraRoots.map(async (dir) => {
        if (!isWindowsUncPath(dir)) return dir
        const resolved = await this.deps.resolver.resolveLaunchPath(dir, preferred)
        return resolved.cwd
      }),
    )
  }

  /** Attaches `canonicalCwd` to `SessionOptions` whenever launch `cwd` differs from canonical. */
  withCanonicalCwd(
    attach: SessionOptions,
    canonicalCwd: string,
    launchCwd: string,
  ): SessionOptions {
    if (launchCwd === canonicalCwd) return attach
    return { ...attach, canonicalCwd }
  }

  /** Records the active mapping and persisted `launchCwd` after opening a new/renewed session. */
  recordNewLaunch(live: Live, resolved: ResolvedLaunchPath): void {
    live.activeMappedDrive = resolved.mapping
    if (resolved.mapping) live.record.launchCwd = resolved.cwd
    else delete live.record.launchCwd
  }

  /** Records the active in-memory mapping for a resumed/loaded session without altering `launchCwd`. */
  recordExistingLaunch(live: Live, resolved: ResolvedLaunchPath): void {
    live.activeMappedDrive = resolved.mapping
  }

  /**
   * Live-verifies the session's active drive mapping before evaluating a permission request that
   * references that drive. Clears `live.activeMappedDrive` immediately if the drive disconnected
   * or was retargeted so reported drive paths stay untranslated and fail closed as outside.
   */
  /** Whether a permission request needs a live mapped-drive check before path normalization. */
  needsPermissionVerify(live: Live, output: MapperOutput): boolean {
    const mapping = live.activeMappedDrive
    return Boolean(mapping && outputTargetsMappedDrive(output, mapping, this.deps.platform))
  }

  async verifyBeforePermission(live: Live, output: MapperOutput): Promise<void> {
    const mapping = live.activeMappedDrive
    if (!mapping || !outputTargetsMappedDrive(output, mapping, this.deps.platform)) return
    const ok = await this.deps.resolver.verifyMapping(mapping)
    if (!ok && live.activeMappedDrive === mapping) {
      live.activeMappedDrive = null
    }
  }

  /** Translates agent-reported mapped drive paths in `output` back to canonical UNC paths. */
  normalizeOutput(live: Live, output: MapperOutput): MapperOutput {
    return rewriteMapperOutputPaths(output, live.activeMappedDrive ?? null, this.deps.platform)
  }

  /**
   * Builds a one-time info notice patch when a visible Claude Code session on Windows runs on a
   * plain SMB UNC path (no mapped drive) whose folder contains `CLAUDE.md`.
   */
  async claudeUncNoticePatch(
    live: Live,
    launchCwd: string,
    nextId: () => string,
    hasStoredNotice?: () => Promise<boolean>,
  ): Promise<Patch | null> {
    if (
      this.deps.platform !== 'win32' ||
      harnessOf(live.record.agentId) !== 'claude-code' ||
      live.prepared !== null ||
      live.record.origin === 'subagent' ||
      live.uncClaudeMdNoticed === true ||
      !isWindowsUncPath(launchCwd) ||
      isWindowsWslUncPath(launchCwd)
    ) {
      return null
    }
    const alreadyInThread = live.thread.order.some((id) => {
      const entry = live.thread.byId[id]
      return (
        entry?.kind === 'notice' && entry.noticeCopy?.kind === 'claude_unc_instructions_skipped'
      )
    })
    if (alreadyInThread) {
      live.uncClaudeMdNoticed = true
      return null
    }
    if (hasStoredNotice && (await hasStoredNotice())) {
      live.uncClaudeMdNoticed = true
      return null
    }
    const hasInstructions = this.deps.hasClaudeInstructions
      ? await this.deps.hasClaudeInstructions(launchCwd)
      : await hasClaudeInstructionsFile(launchCwd, 'win32')
    if (!hasInstructions || Boolean(live.uncClaudeMdNoticed) || live.closing) return null
    live.uncClaudeMdNoticed = true
    return {
      op: 'entry.add',
      entry: {
        kind: 'notice',
        id: nextId(),
        severity: 'info',
        titleTemplate: template('notice.claudeUncInstructionsSkipped.title'),
        title: t('notice.claudeUncInstructionsSkipped.title'),
        descriptionTemplate: template('notice.claudeUncInstructionsSkipped.description'),
        description: t('notice.claudeUncInstructionsSkipped.description'),
        noticeCopy: { kind: 'claude_unc_instructions_skipped' },
        after: agentEntryBefore(live.thread),
      },
    }
  }
}
