import { create } from 'zustand'

// The RPC can outlive its card. A second reader of the same request waits for
// that receipt, but a new request or revision may be answered immediately.
export const useAnswerSubmissions = create<ReadonlySet<string>>(() => new Set<string>())

export function setAnswerSubmitting(instance: string, submitting: boolean) {
  useAnswerSubmissions.setState((current) => {
    const next = new Set(current)
    if (submitting) next.add(instance)
    else next.delete(instance)
    return next
  }, true)
}
