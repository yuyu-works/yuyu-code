import type { ThreadEntry } from '@shared/thread'
import { toast } from '@renderer/components/ui/toast'
import { errorMessage, host } from '@renderer/lib/host'
import { useSessionsStore } from '@renderer/stores/sessions'
import { useThreadsStore } from '@renderer/stores/threads'
import { botOpeningPrompt } from '@shared/bot-prompts'
import { userText } from '../entries/user-text'
import { getCachedOutline } from './outline-cache'

/** Whether extracted prompt text contains non-whitespace content worth copying. */
export function hasCopyablePrompt(text: string): boolean {
  return text.trim().length > 0
}

/** A prompt's text as its message's Copy takes it: a Bot run's opening one without Kettu's block. */
function copiedText(sessionId: string, entry: ThreadEntry, opening: boolean): string {
  if (entry.kind !== 'user') return ''
  const session = useSessionsStore.getState().byId[sessionId]
  const run = opening ? botOpeningPrompt(entry, session) : null
  return userText(run?.content ?? entry.content)
}

/**
 * Returns the full prompt text for `entryId` when the entry is already in the session replica, or
 * `null` if it lives on an unloaded page and must be fetched from the host.
 */
export function loadedPromptText(sessionId: string, entryId: string): string | null {
  const replica = useThreadsStore.getState().replicas[sessionId]
  const entry = replica?.state?.byId[entryId]
  if (!replica || entry?.kind !== 'user') return null
  // The test its message uses: the thread's very first entry, once its first page is here.
  const first = replica.older === null && replica.state?.order[0] === entryId
  return copiedText(sessionId, entry, first)
}

/** Resolves a user prompt's full text from the loaded replica, falling back to `sessions.entry`. */
export async function resolvePromptText(sessionId: string, entryId: string): Promise<string> {
  const loaded = loadedPromptText(sessionId, entryId)
  if (loaded !== null) return loaded
  const entry = await host('sessions.entry', { sessionId, entryId })
  // The outline may omit messages. Only position zero can be the opening prompt.
  return copiedText(
    sessionId,
    entry,
    getCachedOutline(sessionId)?.some((row) => row.pos === 0 && row.entryId === entryId) ?? false,
  )
}

function writeClipboard(text: string, copiedLabel: string): Promise<boolean> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  if (!clipboard?.writeText) return Promise.resolve(false)
  return clipboard.writeText(text).then(
    () => {
      toast(copiedLabel)
      return true
    },
    (error: unknown) => {
      toast(errorMessage(error))
      return false
    },
  )
}

/**
 * Copies a prompt's full text to the clipboard and shows feedback. Starts clipboard writes
 * synchronously whenever the text is already loaded so browser user activation is preserved.
 */
export function copyOutlinePrompt(
  sessionId: string,
  entryId: string,
  copiedLabel: string,
  prefetched?: string | Promise<string>,
): Promise<boolean> {
  const immediate =
    loadedPromptText(sessionId, entryId) ?? (typeof prefetched === 'string' ? prefetched : null)
  if (immediate !== null) {
    if (!hasCopyablePrompt(immediate)) return Promise.resolve(false)
    return writeClipboard(immediate, copiedLabel)
  }
  const pending = prefetched instanceof Promise ? prefetched : resolvePromptText(sessionId, entryId)
  return pending.then(
    (text) => (hasCopyablePrompt(text) ? writeClipboard(text, copiedLabel) : false),
    (error: unknown) => {
      toast(errorMessage(error))
      return false
    },
  )
}
