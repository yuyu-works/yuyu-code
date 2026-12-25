import {
  answerOverviewPermission as answerSharedOverviewPermission,
  createOverviewNoteSender as createSharedOverviewNoteSender,
  type OverviewNoteAction,
  type OverviewNoteTransport,
} from '@shared/overview-note-delivery'
import { errorCode, host } from '@renderer/lib/host'

const hostTransport: OverviewNoteTransport = {
  queue: (sessionId, text, requestId) =>
    host('sessions.queue', {
      sessionId,
      content: [{ type: 'text', text }],
      requestId,
    }),
  steer: (sessionId, itemId) => host('sessions.steer', { sessionId, itemId }),
  sendNow: (sessionId, itemId) => host('sessions.sendNow', { sessionId, itemId }),
  errorCode,
}

export function createOverviewNoteSender(
  sessionId: string,
  text: string,
  action: OverviewNoteAction,
): () => Promise<void> {
  return createSharedOverviewNoteSender(sessionId, text, action, hostTransport)
}

export function answerOverviewPermission({
  sessionId,
  option,
  note,
  action,
  respond,
}: {
  sessionId: string
  option: { id: string; note?: boolean }
  note: string
  action: OverviewNoteAction
  respond: (optionId: string, note?: string) => Promise<void>
}): ReturnType<typeof answerSharedOverviewPermission> {
  return answerSharedOverviewPermission({
    sessionId,
    option,
    note,
    action,
    respond,
    transport: hostTransport,
  })
}
