import { widestAccess, type ShareAccess, type SharingStatus } from '@shared/sharing'
import type { PublishedPage } from './store'

type Page = Pick<PublishedPage, 'id' | 'target' | 'access' | 'code' | 'unconfirmed'>

export type PageChange =
  | { access: ShareAccess | undefined }
  | { publish: true; access: ShareAccess; code: string | undefined }

export function changesAccess(page: Page, access: ShareAccess, code?: string): boolean {
  return (
    page.target === 'kettu' &&
    (page.access !== access || (code !== undefined && page.code !== code))
  )
}

/** Changes in artifact lock order until the store records them or the operation exits early. */
export class PageChanges {
  private readonly queues = new Map<string, PageChange[]>()

  constructor(
    private readonly page: (id: string) => PublishedPage | undefined,
    private readonly notify: () => void,
  ) {}

  private pending(page: Page | undefined): ShareAccess | undefined {
    if (page?.target !== 'kettu') return undefined
    const queue = this.queues.get(page.id)
    if (!queue) return page.unconfirmed
    let pending = page.unconfirmed
    for (const change of queue) {
      // A local publish may become an access change while it waits behind another write.
      if ('publish' in change && !changesAccess(page, change.access, change.code)) continue
      pending = widestAccess(pending ?? page.access, change.access ?? 'private')
    }
    return pending
  }

  remoteStatus(status: SharingStatus): SharingStatus {
    const published = status.published.map((page) => {
      const unconfirmed = this.pending(page)
      return unconfirmed ? { ...page, unconfirmed, code: null } : page
    })
    return { ...status, published }
  }

  enqueue(id: string, change: PageChange): () => void {
    const queue = this.queues.get(id) ?? []
    const page = this.page(id)
    const before = this.pending(page)
    queue.push(change)
    this.queues.set(id, queue)
    if (before !== this.pending(page)) this.notify()
    // A refusal, a failed upload or a no-op can finish without a write to the page.
    return () => {
      if (queue[0] === change) this.dequeue(id)
    }
  }

  dequeue(id: string): void {
    const queue = this.queues.get(id)
    if (!queue) return
    const page = this.page(id)
    const before = this.pending(page)
    queue.shift()
    if (!queue.length) this.queues.delete(id)
    if (before !== this.pending(page)) this.notify()
  }
}
