import type { HostMethod } from '@shared/agent-host'
import { watchLine } from '@renderer/stores/slow-line'

// What a press asks of a host. The button shows that the answer is on its way and takes no second
// press meanwhile, and a computer whose answer is long in coming has its connection looked at.
// Done here, where the requests go out, so that no button has to see to it; one that draws a
// spinner of its own keeps it.

/**
 * Each changes something in a conversation, its trays, a task or a Bot's work, and is answered
 * within its request's limit. What runs until its own button ends it, as a sign-in does, is none.
 */
const ASKS: ReadonlySet<HostMethod> = new Set<HostMethod>([
  'permissions.respond',
  'control.answerAsk',
  'browser.answerOrigin',
  'devices.answerAccess',
  'devices.revokeAccess',
  'surfaces.answerAccess',
  'terminals.revokeAccess',
  'computer.answerApp',
  'computer.declineSetup',
  'fileAccess.decline',
  'settings.answerChange',
  'settings.undoChange',
  'routines.answerChange',
  'market.answerMcpChange',
  'market.undoMcpChange',
  'market.answerExtensionChange',
  'market.undoExtensionChange',
  'market.answerPublish',
  'plugins.answerProjectAdd',
  'plugins.answerPermission',
  'workflows.answerSuggestion',
  'decisions.answer',
  'decisions.undo',
  'genui.submit',
  'genui.dismiss',
  'genui.promote',
  'ssh.revokeLease',
  'ssh.stopForward',
  'sessions.answerProjectMcp',
  'sessions.answerProjectHooks',
  'sessions.allowProjectConfig',
  'sessions.trustGeminiFolder',
  'sessions.answerReport',
  'sessions.answerMemory',
  'sessions.undoMemory',
  'sessions.answerBotTargetAccess',
  'sessions.answerBotSshAccess',
  'sessions.answerSshAccess',
  'sessions.answerSshExec',
  'sessions.answerSshRollout',
  'sessions.prompt',
  'sessions.queue',
  'sessions.unqueue',
  'sessions.restoreUnqueued',
  'sessions.steer',
  'sessions.sendNow',
  'sessions.resumeQueue',
  'sessions.cancel',
  'sessions.cancelContinue',
  'sessions.stopTask',
  'sessions.retry',
  'sessions.resumeInterrupted',
  'sessions.dismissInterrupted',
  'sessions.rewind',
  'sessions.putBack',
  'sessions.dismissNotice',
  'sessions.undoTurn',
  'sessions.fork',
  'sessions.delegate',
  'sessions.sideAsk',
  'sessions.sideUnqueue',
  'sessions.sideSteer',
  'sessions.sideStop',
  'sessions.sideClear',
  'worktrees.skipSetup',
  'tasks.review',
  'tasks.triggerInput',
  'tasks.completeStep',
  'tasks.retriggerStep',
  'tasks.retry',
  'tasks.clearAsking',
  'tasks.reopenRound',
  'tasks.runLocal',
  'tasks.extendSendBackLimit',
  'tasks.extendCircuitBreaker',
  'tasks.ignorePlanLimits',
  'tasks.setAutoPool',
  'tasks.allowSharedReview',
  'tasks.cancel',
  'agentInbox.answer',
  'agentInbox.later',
  'agentInbox.reopen',
  'agentInbox.archive',
  'bots.answerChange',
  'bots.answerRoleProposal',
  'bots.answerMemoryProposal',
  'bots.channelReplyAnswer',
  'bots.channelGroupAnswer',
  'bots.newChat',
  'bots.dispatch',
  'bots.retryPending',
  'bots.cancelRequest',
  'bots.deliveryAction',
  'bots.moveRequest',
  'bots.moveToFront',
  'bots.detachSession',
])

/** What the user waits for without a button that could say so. */
const WAITS: ReadonlySet<HostMethod> = new Set<HostMethod>([
  'sessions.create',
  'sessions.open',
  'sessions.snapshot',
  'tasks.start',
  'bots.sendMain',
  'bots.sendChat',
])

/** Where the composer says itself what the message waits for. */
const SAID: ReadonlySet<HostMethod> = new Set<HostMethod>(['sessions.switchAgent'])

/** A shorter wait than this is not worth a spinner. */
const SHOW_MS = 300

/** The widest icon there is in a button; a larger drawing is something the button shows. */
const ICON_MAX = 20

/** A switch or an option says by itself how it stands. */
const BUTTON = 'button:not([role="switch"], [role="checkbox"], [role="radio"])'

/** The button of the press being handled. */
let pressed: HTMLElement | null = null

/** The buttons that wait, each with the last request it sent. */
const waiting = new WeakMap<HTMLElement, Promise<unknown>>()

function onClick(event: MouseEvent): void {
  // A card in a shadow root is the event's target only on its path.
  const target = event.composedPath()[0]
  const button = target instanceof Element ? target.closest<HTMLElement>(BUTTON) : null
  if (button && waiting.has(button)) {
    event.preventDefault()
    event.stopImmediatePropagation()
    return
  }
  // The composer shows a message in the thread at once, and is free for the next.
  pressed = button?.dataset.kettuSlot === 'composer-send' ? null : button
  // Once the event's handlers ran, with what they awaited that was at hand.
  setTimeout(() => {
    if (pressed === button) pressed = null
  })
}

/** Watches for the press a request comes from. Once, before the window renders. */
export function watchPresses(): void {
  window.addEventListener('click', onClick, true)
}

/** What gives way to a spinner: a button's icon, or all it shows where it has none. */
function partOf(button: HTMLElement): Element {
  const icon = [...button.querySelectorAll('svg')].find((svg) => {
    const { width } = svg.getBoundingClientRect()
    return width > 0 && width <= ICON_MAX
  })
  return icon ?? button
}

/** Marks the button just pressed until `request` is answered, for `asking.css` to draw. */
function showOnButton(request: Promise<unknown>): void {
  const button = pressed
  if (!button) return
  waiting.set(button, request)
  let part: Element | null = null
  const timer = setTimeout(() => {
    if (button.querySelector('[data-slot="spinner"], [class*="__spinner"]')) return
    part = partOf(button)
    part.setAttribute('data-asking', '')
  }, SHOW_MS)
  const answered = () => {
    clearTimeout(timer)
    part?.removeAttribute('data-asking')
    if (waiting.get(button) === request) waiting.delete(button)
  }
  void request.then(answered, answered)
}

/**
 * Follows a request from its start. `ping` asks the same host for something it has at hand, which
 * tells a slow connection from a computer that takes its time.
 */
export function followAsk(
  hostId: string | null,
  method: HostMethod,
  request: Promise<unknown>,
  ping: () => Promise<unknown>,
): void {
  const asks = ASKS.has(method)
  if (asks) showOnButton(request)
  // This computer is at the other end of no connection, but for a web client.
  if (hostId === null && window.kettu.client !== 'web') return
  const said = SAID.has(method)
  if (asks || said || WAITS.has(method)) watchLine(hostId, request, ping, said)
}
