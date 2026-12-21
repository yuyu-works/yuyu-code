import type { PageValues } from '@shared/plugin-pages'

export interface ActionFields {
  fields?: readonly string[]
  values?: PageValues
}

// Placeholder with the hook's earlier behavior, so the tests show what they catch.
export class PageDraft {
  private readonly dirty = new Set<string>()
  edit(id: string): void {
    this.dirty.add(id)
  }
  discard(_ids: Iterable<string>): void {}
  merge(current: PageValues, fresh: PageValues): PageValues {
    const out: PageValues = {}
    for (const [id, value] of Object.entries(fresh))
      out[id] = this.dirty.has(id) && id in current ? current[id]! : value
    return out
  }
  send(values: PageValues, _scope: ActionFields): { values: PageValues; settle(): void } {
    return {
      values,
      settle: () => {
        for (const field of Object.keys(values)) this.dirty.delete(field)
      },
    }
  }
}
