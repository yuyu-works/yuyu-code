import type { TeamTaskResult } from '@shared/teams'
import { fail } from './failures'

const REMEMBERED = 200

/** Does once what a window asks for with one request ID, however often it asks. */
export class Once<T> {
  private readonly asked = new Map<string, { wish: string; answer: Promise<TeamTaskResult<T>> }>()

  /** `wish` names all that is asked for: something else needs another ID. */
  async do(
    requestId: string,
    wish: string,
    run: () => Promise<TeamTaskResult<T>>,
  ): Promise<TeamTaskResult<T>> {
    const before = this.asked.get(requestId)
    if (before) {
      if (before.wish === wish) return before.answer
      return fail('invalid_input', 'The request ID belongs to something else')
    }
    const answer = run()
    this.asked.set(requestId, { wish, answer })
    if (this.asked.size > REMEMBERED) this.asked.delete(this.asked.keys().next().value!)
    let done = false
    try {
      const result = await answer
      done = result.ok
      return result
    } finally {
      // What did not happen may be asked for again.
      if (!done) this.asked.delete(requestId)
    }
  }
}
