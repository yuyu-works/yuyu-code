import type { TeamTaskResult } from '@shared/teams'
import { fail } from './failures'

const REMEMBERED = 200
type Answer<T> = Promise<TeamTaskResult<T>>
type Entry<T> = { wish: string; answer: Answer<T> | (() => Answer<T>) }

/** Does once what a window asks for with one request ID, however often it asks. */
export class Once<T> {
  private readonly asked = new Map<string, Entry<T>>()

  /** A receipt found later can replace an in-flight retry with a fresh read of the result. */
  remember(requestId: string, wish: string, answer: Entry<T>['answer']): void {
    this.asked.set(requestId, { wish, answer })
    if (this.asked.size > REMEMBERED) this.asked.delete(this.asked.keys().next().value!)
  }

  /** Check again after a wait, without joining the caller's own in-flight promise. */
  recovered(requestId: string, wish: string): Answer<T> | undefined {
    const before = this.asked.get(requestId)
    if (!before || typeof before.answer !== 'function') return
    return before.wish === wish
      ? before.answer()
      : Promise.resolve(fail('invalid_input', 'The request ID belongs to something else'))
  }

  /** `wish` names all that is asked for: something else needs another ID. */
  async do(
    requestId: string,
    wish: string,
    run: () => Promise<TeamTaskResult<T>>,
  ): Promise<TeamTaskResult<T>> {
    const before = this.asked.get(requestId)
    if (before) {
      if (before.wish !== wish) {
        return fail('invalid_input', 'The request ID belongs to something else')
      }
      return typeof before.answer === 'function' ? before.answer() : before.answer
    }
    const answer = run()
    this.remember(requestId, wish, answer)
    let done = false
    try {
      const result = await answer
      done = result.ok
      return result
    } finally {
      // What did not happen may be asked for again.
      if (!done && this.asked.get(requestId)?.answer === answer) this.asked.delete(requestId)
    }
  }
}
