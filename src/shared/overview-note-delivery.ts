import { randomId } from './random-id'

export type OverviewNoteAction = 'allowed' | 'denied'

export interface OverviewNoteTransport {
  queue: (sessionId: string, text: string, requestId: string) => Promise<{ itemId: string | null }>
  steer: (sessionId: string, itemId: string) => Promise<void>
  sendNow: (sessionId: string, itemId: string) => Promise<void>
  errorCode: (error: unknown) => string | null
}

/** Creates an idempotent retry for a note that should follow an Overview action. */
export function createOverviewNoteSender(
  sessionId: string,
  text: string,
  action: OverviewNoteAction,
  transport: OverviewNoteTransport,
): () => Promise<void> {
  const requestId = randomId()
  let itemId: string | null = null
  let delivered = false

  return async () => {
    if (delivered) return
    if (itemId === null) {
      const queued = await transport.queue(sessionId, text, requestId)
      itemId = queued.itemId
      if (itemId === null) {
        delivered = true
        return
      }
    }

    try {
      if (action === 'denied') {
        await transport.sendNow(sessionId, itemId)
      } else {
        await transport.steer(sessionId, itemId)
      }
      delivered = true
    } catch (error) {
      if (transport.errorCode(error) === 'not_found') {
        delivered = true
        return
      }
      if (
        action === 'allowed' &&
        ['busy', 'restricted'].includes(transport.errorCode(error) ?? '')
      ) {
        delivered = true
        return
      }
      throw error
    }
  }
}

export async function answerOverviewPermission({
  sessionId,
  option,
  note,
  action,
  respond,
  transport,
}: {
  sessionId: string
  option: { id: string; note?: boolean }
  note: string
  action: OverviewNoteAction
  respond: (optionId: string, note?: string) => Promise<void>
  transport: OverviewNoteTransport
}): Promise<{
  noteError: unknown | null
  retryNote: (() => Promise<void>) | null
}> {
  const trimmed = note.trim()
  await respond(option.id, option.note === true && trimmed ? trimmed : undefined)

  if (!trimmed || option.note === true) return { noteError: null, retryNote: null }

  const retryNote = createOverviewNoteSender(sessionId, trimmed, action, transport)
  try {
    await retryNote()
    return { noteError: null, retryNote: null }
  } catch (noteError) {
    return { noteError, retryNote }
  }
}
