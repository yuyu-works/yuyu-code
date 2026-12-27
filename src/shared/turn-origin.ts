// Who set off a session's turn, the one judgment Kettu's own confirmations follow. It belongs to
// the turn, not to the session: the same session can answer its owner and then someone else. Work a
// Bot sends out keeps the origin of the turn that sent it.

/**
 * From the most trusted to the least:
 *
 * - `owner`: the user's own message in this session, from this computer or a paired device.
 * - `routine`: a Routine's run as it starts, said only by the code that starts it.
 * - `report`: Kettu's report of a Bot's work, all of which is known to be the user's own.
 * - `continued`: a Bot or session carrying on work of the ones above, as after a report or a message
 *   of another session, with nothing less trusted in between.
 * - `unattended`: nobody the app can name, as with a plugin, a workflow or a turn that the agent
 *   began by itself.
 * - `owner_channel`: the user's own message from their paired private chat.
 * - `outside`: someone else's text, from a group chat, a comment or a webhook, or work that a turn
 *   of that kind handed on.
 */
export const TURN_ORIGINS = [
  'owner',
  'routine',
  'report',
  'continued',
  'unattended',
  'owner_channel',
  'outside',
] as const
export type TurnOrigin = (typeof TURN_ORIGINS)[number]

export function isTurnOrigin(value: unknown): value is TurnOrigin {
  return TURN_ORIGINS.some((origin) => origin === value)
}

/**
 * Everything that starts a session's turn or joins one. The code that sends a prompt names its
 * source; nothing that comes from another computer or a client can.
 */
export const TURN_SOURCES = [
  /** The user wrote it in the app, on this computer or a paired device. */
  'user',
  /** A Routine starts its run. */
  'routine',
  /** Kettu goes on with the session's last turn: a retry, a resume or a compaction. */
  'resume',
  /** The same behind other messages, where the last turn may be another one by then. */
  'late_resume',
  /** The session's agent goes on by itself, as when a command it left running ended. */
  'agent',
  /** The session's own background task woke its agent. */
  'own_task',
  /** The agent received a message that did not come through the app. */
  'elsewhere',
  /** The user answered a card, whose words the session's agent wrote. */
  'answer',
  /** Kettu reports a Bot's work, having found in the ledger that all of it is the user's own. */
  'own_report',
  /** Kettu reports any other work, a workflow or a job that was handed over. */
  'report',
  /** Another session or a Bot wrote it, or started the session with it. */
  'session',
  /** A chat channel or a webhook brought it. */
  'channel',
  /** A workflow gives its step the task or a reminder. */
  'workflow',
  /** Kettu passes on a pull request's reviews, comments and failed checks to be fixed. */
  'auto_fix',
  /** A plugin wrote it. */
  'plugin',
  /** Kettu tells or asks the session something on its own. */
  'notice',
] as const
export type TurnSource = (typeof TURN_SOURCES)[number]

export function isTurnSource(value: unknown): value is TurnSource {
  return TURN_SOURCES.some((source) => source === value)
}
