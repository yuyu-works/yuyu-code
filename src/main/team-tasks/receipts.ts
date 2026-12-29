import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { TeamRemovalReceipt } from '@shared/teams'
import { PathQueue } from '../atomic-write'
import { readJsonFile, UnreadFileError, writeFileAtomic } from '../json-file'

const LIMIT = 20
const PREVIEW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
// Serialize the entire read and update, including acknowledgements that remove the last entry.
const updates = new PathQueue()

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Rebuild both objects so no paths, team details or deletion instructions can survive. */
function receipt(value: unknown): TeamRemovalReceipt | null {
  if (!value || typeof value !== 'object') return null
  const { previewId, of, status, report } = value as Record<string, unknown>
  if (typeof previewId !== 'string' || !PREVIEW_ID.test(previewId)) return null
  if (of !== 'team' && of !== 'membership' && of !== 'server') return null
  if (
    status !== 'interrupted' &&
    status !== 'done' &&
    status !== 'cleanupPending' &&
    status !== 'failed' &&
    status !== 'changed' &&
    status !== 'notStopped'
  ) {
    return null
  }
  if (report === undefined) return { previewId, of, status }
  if (!report || typeof report !== 'object') return null
  const { deleted, kept, unknown, records, trashFailed } = report as Record<string, unknown>
  if (!count(deleted) || !count(kept) || !count(unknown) || !count(records)) return null
  if (trashFailed !== undefined && !count(trashFailed)) return null
  return { previewId, of, status, report: { deleted, kept, unknown, records, trashFailed } }
}

async function read(file: string, writing: boolean): Promise<TeamRemovalReceipt[]> {
  const raw = await readJsonFile(file)
  if (raw.kind === 'failed' && writing) throw new UnreadFileError(file, raw.reason)
  if (raw.kind !== 'ok' || !Array.isArray(raw.value)) return []
  const latest = new Map<string, TeamRemovalReceipt>()
  for (const row of raw.value) {
    const item = receipt(row)
    if (!item) continue
    latest.delete(item.previewId)
    latest.set(item.previewId, item)
    if (latest.size > LIMIT) latest.delete(latest.keys().next().value!)
  }
  return [...latest.values()]
}

/** A result can outlive both the original window and the server's local storage. */
export class RemovalReceipts {
  private readonly file?: string
  private memory: TeamRemovalReceipt[] = []

  constructor(userDataPath?: string) {
    if (userDataPath) this.file = join(userDataPath, 'team-removal-receipts.json')
  }

  async put(value: TeamRemovalReceipt): Promise<void> {
    const item = receipt(value)
    if (!item) throw new Error('Invalid removal receipt')
    await this.update(item.previewId, item)
  }

  async list(): Promise<TeamRemovalReceipt[]> {
    const { file } = this
    if (!file) return structuredClone(this.memory)
    return updates.run(file, () => read(file, false))
  }

  async ack(previewId: string): Promise<void> {
    await this.update(previewId)
  }

  private async update(previewId: string, item?: TeamRemovalReceipt): Promise<void> {
    const change = (rows: TeamRemovalReceipt[]) => {
      const rest = rows.filter((row) => row.previewId !== previewId)
      if (item) rest.push(item)
      return rest.slice(-LIMIT)
    }
    const { file } = this
    if (!file) {
      this.memory = change(this.memory)
      return
    }
    await updates.run(file, async () => {
      const next = change(await read(file, true))
      if (!next.length) await rm(file, { force: true })
      else await writeFileAtomic(file, `${JSON.stringify(next)}\n`, 0o600)
    })
  }
}
