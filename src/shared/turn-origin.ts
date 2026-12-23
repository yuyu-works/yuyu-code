// Who set off a session's turn, the one judgment Kettu's own confirmations follow. It belongs to
// the turn, not to the session: the same session can answer its owner and then someone else. Work a
// Bot sends out keeps the origin of the turn that sent it.

/**
 * - `owner`: the user's own message in this session, from this computer or a paired device.
 * - `owner_channel`: the user's own message from their paired private chat.
 * - `outside`: someone else's text, from a group chat, a comment or a webhook, or work that a turn
 *   of that kind handed on.
 * - `unattended`: anything else, such as a Routine, a Bot's work or another session's message.
 */
export const TURN_ORIGINS = ['owner', 'owner_channel', 'outside', 'unattended'] as const
export type TurnOrigin = (typeof TURN_ORIGINS)[number]

export function isTurnOrigin(value: unknown): value is TurnOrigin {
  return TURN_ORIGINS.some((origin) => origin === value)
}
