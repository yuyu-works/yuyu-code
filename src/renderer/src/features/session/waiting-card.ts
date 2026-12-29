import type { ThreadEntry } from '@shared/thread'
import type { PermissionConfirmKey } from '@renderer/components/affect/permission-request'
import { ANSWER_PAUSE_MS, type AnswerPause } from '@renderer/lib/answer-pause'
import {
  collectAncestorClipRects,
  findHiddenProtectedEntry,
  queryProtectedEntryControl,
} from '@renderer/lib/protected-surface'
import { resolveClippedVisibleRect } from '@renderer/lib/protected-surface-core'
import { isOutOfReach } from '@renderer/lib/covered'
import { useThreadsStore } from '@renderer/stores/threads'
import { openSuggestion } from './entries/workflow-tools'

/** The entries that wait for the user's answer, in the order the keys take them. */
function* waiting(sessionId: string): Generator<ThreadEntry> {
  const state = useThreadsStore.getState().replicas[sessionId]?.state
  if (!state) return
  for (const id of state.order) {
    const entry = state.byId[id]
    const waits =
      (entry?.kind === 'tool' && !!entry.permission) ||
      (entry?.kind === 'bot_work_request' && !!entry.permission) ||
      (entry?.kind === 'browser_origin' && entry.decision === null) ||
      (entry?.kind === 'device_access' && entry.decision === null) ||
      (entry?.kind === 'surface_access' && entry.decision === null) ||
      (entry?.kind === 'computer_app' && entry.decision === null) ||
      (entry?.kind === 'project_mcp' && !entry.notice && entry.decision === null) ||
      (entry?.kind === 'project_hooks' && entry.decision === null) ||
      (entry?.kind === 'computer_setup' && entry.outcome === null) ||
      (entry?.kind === 'file_access' && entry.source === 'tool' && entry.outcome === null) ||
      (entry?.kind === 'control_ask' && entry.outcome === null) ||
      (entry?.kind === 'market_publish' && entry.outcome === null) ||
      (entry?.kind === 'settings_change' && entry.outcome === null) ||
      (entry?.kind === 'routine_change' && entry.outcome === null) ||
      (entry?.kind === 'mcp_change' && entry.outcome === null) ||
      (entry?.kind === 'extension_change' && entry.outcome === null) ||
      (entry?.kind === 'bot_change' && entry.outcome === null) ||
      (entry?.kind === 'bot_target_access' && entry.outcome === null) ||
      (entry?.kind === 'bot_ssh_access' && entry.outcome === null) ||
      (entry?.kind === 'ssh_access' && entry.outcome === null) ||
      (entry?.kind === 'ssh_exec' &&
        (entry.phase === 'pending_exec' || entry.phase === 'pending_rollout')) ||
      (entry?.kind === 'genui' && entry.status === 'waiting') ||
      (entry?.kind === 'decision' && entry.status === 'waiting') ||
      (entry?.kind === 'bot_channel_reply' && entry.state === 'waiting')
    if (entry && waits) yield entry
  }
  // A suggestion to start a task waits below the work, so the requests above go first.
  const suggestion = openSuggestion(state)
  if (suggestion) yield state.byId[suggestion]!
}

export const waitingEntries = (sessionId: string): ThreadEntry[] => [...waiting(sessionId)]

/** The first card in the thread that waits for the user's answer. */
export function firstWaiting(sessionId: string): string | null {
  for (const entry of waiting(sessionId)) return entry.id
  return null
}

const keyPauses = new Map<string, Set<AnswerPause>>()
const revealPauses = new Map<string, { entryId: string; until: number }>()

/** Has the session's card keys follow `pause` until the returned function is called. */
export function pauseCardKeys(sessionId: string, pause: AnswerPause): () => void {
  const pauses = keyPauses.get(sessionId) ?? new Set()
  keyPauses.set(sessionId, pauses.add(pause))
  return () => {
    pauses.delete(pause)
    if (pauses.size === 0) keyPauses.delete(sessionId)
  }
}

/** What an answered card keeps when what it asked for went ahead. */
const AGREED =
  /^(allow|all$|use$|session|project|always|granted|copied|ready|done|changed|publish|unlist|delet|submitted|answered|sent)/

/** Whether a card that waited went ahead: its request was allowed, or its question answered. */
export function wentAhead(sessionId: string, entryId: string): boolean {
  const entry = useThreadsStore.getState().replicas[sessionId]?.state?.byId[entryId]
  if (!entry) return false
  // A server command has an outcome only once it has run.
  if (entry.kind === 'ssh_exec' && !entry.outcome) {
    return entry.phase === 'canary_running' || entry.phase === 'rolling'
  }
  const answer =
    ('permissionResult' in entry && entry.permissionResult) ||
    ('decision' in entry && entry.decision) ||
    ('outcome' in entry && entry.outcome) ||
    // Only a channel reply's: the state of a form is what the user filled in.
    (entry.kind === 'bot_channel_reply' && entry.state) ||
    ('status' in entry && entry.status)
  const word =
    typeof answer !== 'object' || answer === null
      ? answer
      : 'kind' in answer
        ? answer.kind
        : 'decision' in answer && answer.decision
  return typeof word === 'string' && AGREED.test(word)
}

/** Esc, Enter, Mod+Enter, or a number key 1 to 9. */
export type CardKey = 'escape' | 'enter' | 'confirm' | number

/** Whether a waiting card accepts bare Enter or requires Cmd/Ctrl+Enter to confirm. */
export function waitingCardConfirmKey(
  kind: ThreadEntry['kind'] | null | undefined,
): PermissionConfirmKey {
  return kind === 'project_mcp' || kind === 'project_hooks' ? 'mod-enter' : 'enter'
}

function findOffscreenEntry(entryId: string, target: HTMLElement): HTMLElement | null {
  const hidden = findHiddenProtectedEntry(entryId, target)
  if (hidden) return hidden
  if (target.getRootNode() !== document) return null
  const anchor = target.closest<HTMLElement>(`[data-entry-id="${CSS.escape(entryId)}"]`) ?? target
  const rect = anchor.getBoundingClientRect()
  if (rect.width <= 0 && rect.height <= 0) return null
  const viewport = { width: window.innerWidth, height: window.innerHeight }
  if (viewport.width <= 0 || viewport.height <= 0) return null
  const box = {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  }
  const clips = collectAncestorClipRects(anchor).filter((clip) => clip.width > 0 || clip.height > 0)
  return resolveClippedVisibleRect(box, clips, viewport) === null ? anchor : null
}

/**
 * Answers the first waiting card with a key, through the card's own control so a failure shows
 * where the answer was given: Esc denies, Enter allows a request or takes the highlighted option,
 * Mod+Enter confirms any card, and a number picks that row. False when no card shows the key. Right
 * after another card became the first by itself, the key is taken and answers nothing.
 */
export function pressWaitingCard(sessionId: string, key: CardKey, repeat: boolean): boolean {
  const id = firstWaiting(sessionId)
  if (!id) return false
  // Holding Enter or Mod+Enter down must never approve a waiting card, and stays swallowed so
  // the composer does not fall through to sending a queued message behind it.
  if (repeat && (key === 'enter' || key === 'confirm')) return true
  const dropped = [...(keyPauses.get(sessionId) ?? [])].filter((pause) =>
    pause.dropsKey(String(key), repeat),
  )
  if (dropped.length > 0) return true
  const scope = `[data-entry-id="${CSS.escape(id)}"]`
  const controlSelector =
    key === 'escape'
      ? ':is(.ui-apc__deny, .ui-prc__btn--deny)'
      : key === 'confirm'
        ? ':is(.ui-prc__btn--primary, .ui-xcc__action, .ui-apc__approve, [data-answer-enter])'
        : key === 'enter'
          ? ':is(.ui-prc__btn--primary, .ui-xcc__action, [data-answer-enter], [data-answer-option][data-highlighted])'
          : `:is([data-answer-option="${key}"], [data-review-row="${key - 1}"], .ui-xcc__rows > .ui-xcc__row:nth-child(${key}))`
  const selector = `${scope} ${controlSelector}`
  // Entry ids are local to a session. A side chat can sit inside its parent's view.
  const scoped = document.querySelector('[data-card-session]') !== null
  const owns = (el: Element) =>
    !scoped || el.closest('[data-card-session]')?.getAttribute('data-card-session') === sessionId
  const target =
    [...document.querySelectorAll<HTMLElement>(selector)].find(
      (el) =>
        owns(el) &&
        el.closest('[data-entry-id]')?.matches(scope) &&
        !isOutOfReach(el) &&
        el.checkVisibility(),
    ) ?? queryProtectedEntryControl(id, controlSelector, owns)
  if (!target) return false
  // Any primary control marked `data-confirm-key="mod-enter"` refuses bare Enter.
  if (key === 'enter' && target.getAttribute('data-confirm-key') === 'mod-enter') {
    return false
  }
  // A card busy with an answer takes the key and does nothing more.
  if (
    (target instanceof HTMLButtonElement && target.disabled) ||
    target.getAttribute('aria-disabled') === 'true'
  ) {
    return true
  }
  if (key === 'enter' || key === 'confirm') {
    const hiddenAnchor = findOffscreenEntry(id, target)
    if (hiddenAnchor) {
      hiddenAnchor.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
      revealPauses.set(sessionId, { entryId: id, until: performance.now() + ANSWER_PAUSE_MS })
      return true
    }
    const revealPause = revealPauses.get(sessionId)
    if (revealPause) {
      if (revealPause.entryId === id && performance.now() < revealPause.until) return true
      revealPauses.delete(sessionId)
    }
  }
  // The row of the user's own answer is a field to type in.
  const field = target.matches('input, textarea')
    ? target
    : target.querySelector<HTMLElement>('input, textarea')
  if (field) field.focus()
  else target.click()
  return true
}
