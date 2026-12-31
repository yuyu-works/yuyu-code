import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { BOT_ROLE_CHARS, isBotId, type BotView } from '@shared/bots'
import { writeFileAtomic } from '../storage'
import { roleConflictError } from './role-files'
import { BotRoleConflictError, hashRoleMarkdown, type BotRoleSnapshot } from './storage'

type Proposal = NonNullable<BotView['roleProposal']>
interface Review {
  base: string
  active: boolean
  proposal?: Proposal
}

interface Files {
  read(id: string): Promise<BotRoleSnapshot>
  save(id: string, text: string, options?: { expectedHash?: string }): Promise<BotRoleSnapshot>
}

/** Keep the approved text across a restart, including a restart before the last writer stops. */
export class RoleProposals {
  private readonly reviews = new Map<string, Review>()
  private readonly loaded = new Set<string>()
  private readonly writers = new Map<string, Set<string>>()
  // Membership lasts for this host run. The set holds owner turns that started on
  // the approved file and have not overlapped any outside writer.
  private readonly guarded = new Map<string, Set<string>>()
  private readonly tails = new Map<string, Promise<void>>()
  onLateProposal?: (id: string, role: BotRoleSnapshot, first: boolean) => void

  constructor(
    private readonly root: string,
    private readonly files: Files,
  ) {}

  private queue<T>(id: string, task: () => Promise<T>): Promise<T> {
    const next = (this.tails.get(id) ?? Promise.resolve()).then(task)
    const release = () => {
      if (this.tails.get(id) === tail) this.tails.delete(id)
    }
    const tail = next.then(release, release)
    this.tails.set(id, tail)
    return next
  }

  private file(id: string): string {
    if (!isBotId(id)) throw roleConflictError()
    return path.join(this.root, 'state', 'bot-role-reviews', id + '.json')
  }

  private async store(id: string, review?: Review): Promise<void> {
    if (review) {
      await writeFileAtomic(this.file(id), JSON.stringify(review), 0o600)
      this.reviews.set(id, review)
    } else {
      await rm(this.file(id), { force: true })
      this.reviews.delete(id)
    }
    this.loaded.add(id)
  }

  private async settle(id: string, base: string, proposal?: Proposal) {
    const review = { base, active: this.writers.has(id), proposal }
    if (review.active || proposal) return this.store(id, review)
    const previous = this.reviews.get(id)
    if (previous?.active || previous?.proposal) await this.store(id)
    if (this.guarded.has(id)) this.reviews.set(id, review)
  }

  private async load(id: string): Promise<void> {
    if (this.loaded.has(id)) return
    const text = await readFile(this.file(id), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (text !== null) {
      const item: Review = JSON.parse(text)
      if (
        typeof item.base !== 'string' ||
        item.base.length > BOT_ROLE_CHARS ||
        typeof item.active !== 'boolean' ||
        (item.proposal !== undefined &&
          (typeof item.proposal?.id !== 'string' ||
            typeof item.proposal.markdown !== 'string' ||
            item.proposal.markdown.length > BOT_ROLE_CHARS))
      ) {
        throw roleConflictError()
      }
      this.reviews.set(id, item)
    }
    this.loaded.add(id)
  }

  proposal(id: string): Proposal | undefined {
    const review = this.reviews.get(id)
    if (!review?.proposal) return
    const { markdown, id: nonce } = review.proposal
    return { markdown, id: hashRoleMarkdown(JSON.stringify([id, nonce, review.base, markdown])) }
  }

  private async current(id: string, ownerStarting?: string): Promise<BotRoleSnapshot> {
    await this.load(id)
    const disk = await this.files.read(id)
    const review = this.reviews.get(id)
    if (!review) return disk
    const hash = hashRoleMarkdown(review.base)
    const owners = this.guarded.get(id)
    if (!review.active) {
      if (hash === disk.hash) {
        if (ownerStarting) owners?.add(ownerStarting)
        return disk
      }
      if (!owners || owners.size > 0) {
        await this.settle(id, disk.markdown)
        return disk
      }
    }
    if (this.writers.has(id)) {
      // Keep intermediate writes on disk so that subsequent edits see the whole draft.
      return { ...disk, markdown: review.base, hash, mtimeNs: null, ctimeNs: null }
    }
    let snapshot = disk
    let proposal = review.proposal
    if (disk.hash !== hash) {
      proposal = { id: randomUUID(), markdown: disk.markdown }
      // Write the proposal before restoring the file. Either step can be interrupted.
      await this.store(id, { ...review, active: true, proposal })
      snapshot = await this.files.save(id, review.base, { expectedHash: disk.hash })
    }
    await this.settle(id, review.base, proposal)
    // A late edit can first surface on a context read, without another turn ending.
    if (!review.active && proposal) this.onLateProposal?.(id, snapshot, !review.proposal)
    return snapshot
  }

  read(id: string) {
    return this.queue(id, () => this.current(id))
  }

  beginOwner(id: string, sessionId: string) {
    return this.queue(id, async () => {
      if (this.guarded.has(id)) await this.current(id, sessionId)
    })
  }

  finishOwner(id: string, sessionId: string) {
    return this.queue(id, async () => {
      const owners = this.guarded.get(id)
      if (!owners || this.writers.has(id)) return
      try {
        const role = await this.current(id)
        if (owners.has(sessionId)) return role
      } finally {
        owners.delete(sessionId)
      }
    })
  }

  begin(id: string, sessionId: string, guardLateEdits = true) {
    return this.queue(id, async () => {
      const writers = this.writers.get(id)
      if (writers) {
        if (guardLateEdits && !this.guarded.has(id)) this.guarded.set(id, new Set())
        writers.add(sessionId)
        return
      }
      this.guarded.get(id)?.clear()
      const approved = await this.current(id)
      if (approved.hash !== hashRoleMarkdown(approved.markdown)) throw roleConflictError()
      const review = {
        base: approved.markdown,
        active: true,
        proposal: this.reviews.get(id)?.proposal,
      }
      // Review edits during an own report without treating later editor saves as outside work.
      if (guardLateEdits) this.guarded.set(id, new Set())
      this.writers.set(id, new Set([sessionId]))
      this.reviews.set(id, review)
      await this.store(id, review)
    })
  }

  finish(id: string, sessionId: string) {
    return this.queue(id, async () => {
      const writers = this.writers.get(id)
      if (!writers?.delete(sessionId) || writers.size) return
      this.writers.delete(id)
      return this.current(id)
    })
  }

  save(id: string, text: string, expectedHash?: string) {
    return this.queue(id, async () => {
      const review = this.reviews.get(id)
      if (review?.active) {
        if (expectedHash !== undefined && hashRoleMarkdown(review.base) !== expectedHash) {
          throw new BotRoleConflictError(id, expectedHash, await this.current(id))
        }
        expectedHash = (await this.files.read(id)).hash
      }
      const saved = await this.files.save(id, text, { expectedHash }).catch(async (error) => {
        if (review?.active && error instanceof BotRoleConflictError) {
          throw new BotRoleConflictError(id, error.expectedHash, await this.current(id))
        }
        throw error
      })
      if (review) await this.settle(id, saved.markdown)
      return saved
    })
  }

  answer(id: string, proposalId: string, accept: boolean) {
    return this.queue(id, async () => {
      const base = await this.current(id)
      const review = this.reviews.get(id)
      if (!review?.proposal || this.proposal(id)?.id !== proposalId) throw roleConflictError()
      const saved = accept
        ? await this.files.save(id, review.proposal.markdown, { expectedHash: base.hash })
        : base
      await this.settle(id, saved.markdown)
      return saved
    })
  }

  remove(id: string) {
    return this.queue(id, async () => {
      this.writers.delete(id)
      this.guarded.delete(id)
      if (this.reviews.has(id)) await this.store(id)
      this.loaded.delete(id)
    })
  }
}
