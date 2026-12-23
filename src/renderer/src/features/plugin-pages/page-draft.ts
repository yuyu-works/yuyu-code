import type { PageValues } from '@shared/plugin-pages'

interface ActionFields {
  fields?: readonly string[]
  values?: PageValues
}

/** A submitted edit may be replaced by the next read, but a later edit is still local. */
export class PageDraft {
  private readonly dirty = new Map<string, symbol>()

  edit(id: string): void {
    this.dirty.set(id, Symbol())
  }

  discard(ids: Iterable<string>): void {
    for (const id of ids) this.dirty.delete(id)
  }

  /** A field that left the page starts anew, but for the `prompts`, long to write again. */
  merge(current: PageValues, fresh: PageValues, prompts?: ReadonlySet<string>): PageValues {
    const out = { ...fresh }
    for (const id of this.dirty.keys()) {
      const shown = Object.hasOwn(fresh, id) || prompts?.has(id)
      if (shown && Object.hasOwn(current, id)) out[id] = current[id]!
      else this.dirty.delete(id)
    }
    return out
  }

  send(current: PageValues, scope: ActionFields) {
    const values: PageValues = {}
    const submitted = new Map<string, symbol>()
    for (const id of scope.fields ?? []) {
      const source = scope.values && Object.hasOwn(scope.values, id) ? scope.values : current
      if (!Object.hasOwn(source, id)) continue
      values[id] = source[id]!
      const edit = this.dirty.get(id)
      if (edit) submitted.set(id, edit)
    }
    return {
      values,
      settle: () => {
        for (const [id, edit] of submitted) {
          if (this.dirty.get(id) === edit) this.dirty.delete(id)
        }
      },
    }
  }
}
