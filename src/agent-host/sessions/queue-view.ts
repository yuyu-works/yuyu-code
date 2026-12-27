import type { Patch, QueuedPrompt, SessionView } from '@shared/thread'

/** Keep the host's evidence in the queue on disk and out of snapshots and patches. */
function clientPrompt(item: QueuedPrompt): QueuedPrompt {
  const shown = { ...item }
  delete shown.source
  delete shown.madeAt
  return shown
}

export function clientView<T extends Partial<SessionView>>(view: T): T {
  return view.queue?.length ? { ...view, queue: view.queue.map(clientPrompt) } : view
}

export function clientPatch(patch: Patch): Patch {
  return patch.op === 'session.update' && patch.changes.queue?.length
    ? { ...patch, changes: clientView(patch.changes) }
    : patch
}
