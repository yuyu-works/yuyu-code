// A confirmation names a preview held by the main process. No window supplies run IDs, paths
// or a replacement list of worktrees, and closing the window cannot break up the operation.

import {
  generateUuidV4,
  type LeaveMembershipResult,
  type MembershipScope,
  type TeamRemovalOutcome,
  type TeamRemovalReceipt,
  type TeamRemovalTarget,
  type TeamTaskCopy,
  type TeamTaskResult,
  type TeamTasksApi,
} from '@shared/teams'
import { fail } from './failures'
import { RemovalReceipts } from './receipts'
import { findLeft, removeCopies, type CopyRunner } from './remove-copies'

type Team = Omit<MembershipScope, 'projectId'>
type Confirmation = Parameters<TeamTasksApi['finishRemoval']>[0]
export type ConfirmedCopies = Pick<CopyRunner, 'inspectWorktree' | 'removeWorktree'>

interface Options {
  enabled: boolean
  userDataPath?: string
  linux: boolean
  copies: CopyRunner
  confirmedCopies(copies: readonly TeamTaskCopy[]): ConfirmedCopies
  teams(): readonly Team[]
  account(instanceId: string): string | null
  remove(target: TeamRemovalTarget): Promise<LeaveMembershipResult | null>
}

interface Preview {
  target: TeamRemovalTarget
  scopes: MembershipScope[]
  copies: TeamTaskCopy[]
  expiresAt: number
}

const ok = <T>(data: T) => ({ ok: true as const, data })
const LIMIT = 20

function receipt(
  previewId: string,
  of: TeamRemovalTarget['of'],
  result: TeamRemovalOutcome,
): TeamRemovalReceipt {
  if ('failure' in result) return { previewId, of, status: result.failure }
  if (!result.answer.ok) return { previewId, of, status: 'failed' }
  const status = result.answer.cleanupPending ? 'cleanupPending' : 'done'
  return { previewId, of, status, report: result.report }
}

export class TeamRemovals {
  private readonly shown = new Map<string, Preview>()
  private readonly starting = new Map<string, number>()
  private readonly active = new Map<string, Promise<TeamTaskResult<TeamRemovalOutcome>>>()
  private readonly receipts: RemovalReceipts
  private closing = false

  constructor(private readonly options: Options) {
    this.receipts = new RemovalReceipts(options.linux ? options.userDataPath : undefined)
  }

  /** A run in the middle of obtaining a lease is not yet visible in runsForLeave. */
  async start<T>(
    teamId: string,
    run: () => Promise<TeamTaskResult<T>>,
  ): Promise<TeamTaskResult<T>> {
    if (!this.options.enabled) return fail('unsupported')
    const team = this.options.teams().find((one) => one.teamId === teamId)
    if (this.closing || (team && this.active.has(team.instanceId))) return fail('computer_busy')
    this.starting.set(teamId, (this.starting.get(teamId) ?? 0) + 1)
    try {
      return await run()
    } finally {
      const left = this.starting.get(teamId)! - 1
      if (left) this.starting.set(teamId, left)
      else this.starting.delete(teamId)
    }
  }

  /** A server includes every team of this account, even if the window had an older list. */
  private scopes(target: TeamRemovalTarget): MembershipScope[] | null {
    const { instanceId, myAccountId } = target
    if (this.options.account(instanceId) !== myAccountId) return null
    if (myAccountId === null) return []
    const teams = this.options.teams().filter((team) => team.instanceId === instanceId)
    const selected =
      target.of === 'server' ? teams : teams.filter((t) => t.teamId === target.teamId)
    if (target.of !== 'server' && !selected.length) return null
    if (selected.some((team) => team.myAccountId !== myAccountId)) return null
    const projectId = target.of === 'membership' ? target.projectId : null
    return selected.map(({ teamId }) => ({ teamId, instanceId, myAccountId, projectId }))
  }

  private current({ target, scopes }: Preview): boolean {
    const now = this.scopes(target)
    if (!now || now.length !== scopes.length) return false
    const ids = new Set(now.map((scope) => scope.teamId))
    return scopes.every((scope) => ids.has(scope.teamId))
  }

  async previewRemoval(target: TeamRemovalTarget) {
    if (!this.options.enabled) return fail('unsupported')
    if (this.closing || this.active.has(target.instanceId)) return fail('computer_busy')
    const scopes = this.scopes(target)
    if (!scopes) return fail('preview_outdated')
    const copies = await findLeft(this.options.copies, this.options.linux ? scopes : [])
    if (!copies) return fail('service')
    const preview = { target, scopes, copies, expiresAt: Date.now() + 10 * 60_000 }
    if (!this.current(preview) || this.active.has(target.instanceId))
      return fail('preview_outdated')
    const previewId = generateUuidV4()
    if (this.shown.size >= LIMIT) this.shown.delete(this.shown.keys().next().value!)
    this.shown.set(previewId, structuredClone(preview))
    return ok({ previewId, copies })
  }

  async finishRemoval(input: Confirmation): Promise<TeamTaskResult<TeamRemovalOutcome>> {
    if (!this.options.enabled) return fail('unsupported')
    const { previewId, deletes } = input
    const preview = this.shown.get(previewId)
    this.shown.delete(previewId)
    if (!preview || preview.expiresAt <= Date.now() || !this.current(preview))
      return fail('preview_outdated')
    const { target, scopes } = preview
    if (deletes && target.myAccountId === null) return fail('invalid_input')
    const { instanceId } = target
    if (
      this.closing ||
      this.active.has(instanceId) ||
      scopes.some((s) => this.starting.has(s.teamId))
    )
      return fail('computer_busy')

    // Reserve the instance before the first await. Other windows need a fresh preview afterwards.
    for (const [id, other] of this.shown) {
      if (other.target.instanceId === instanceId) this.shown.delete(id)
    }
    const work = this.execute(input, preview).catch(() => fail('service'))
    this.active.set(instanceId, work)
    try {
      return await work
    } finally {
      this.active.delete(instanceId)
    }
  }

  private async execute(input: Confirmation, preview: Preview) {
    const { previewId, deletes, acceptsLoss } = input
    const { target, scopes, copies } = preview
    // A crash can interrupt any step. Record that possibility first, never an instruction to retry.
    await this.receipts.put({ previewId, of: target.of, status: 'interrupted' })
    if (!this.current(preview)) {
      await this.receipts.put({ previewId, of: target.of, status: 'changed' })
      return ok({ failure: 'changed' as const })
    }
    const batch = { ...this.options.copies }
    const result = await removeCopies(
      batch,
      this.options.linux ? scopes : [],
      copies,
      deletes,
      acceptsLoss,
      async () => {
        if (!this.current(preview)) return null
        // Only this batch can revisit the confirmed copies once the team disappears.
        const confirmed = deletes ? this.options.confirmedCopies(copies) : null
        const answer = await this.options.remove(target)
        if (answer?.ok && confirmed) Object.assign(batch, confirmed)
        return answer
      },
    )
    await this.receipts.put(receipt(previewId, target.of, result))
    return ok(result)
  }

  /** A replacement window can arrive even before the first stop finishes. */
  async removalResults() {
    if (!this.options.enabled) return fail('unsupported')
    // A different server can start its removal while the first one is stopping.
    let results: TeamRemovalReceipt[]
    do {
      await Promise.all(this.active.values())
      results = await this.receipts.list()
    } while (this.active.size)
    return ok(results)
  }

  async ackRemoval({ previewId }: { previewId: string }) {
    if (!this.options.enabled) return fail('unsupported')
    await this.receipts.ack(previewId)
    return ok(undefined)
  }

  /** Last-window close can quit the app on Linux. Keep the host alive through this operation. */
  async quit(): Promise<void> {
    this.closing = true
    await Promise.all(this.active.values())
  }
}
