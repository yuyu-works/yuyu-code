import { splitBotRoutinePrompt } from '@shared/bots'
import { stripLegacyBotContext, type ThreadEntry, type UserContent } from '@shared/thread'

/**
 * Full copyable text of a user prompt: every text part and link URI joined by newlines, matching
 * the user message's Copy action.
 */
export function userText(content: readonly UserContent[]): string {
  return content
    .map((c) =>
      c.type === 'text' ? stripLegacyBotContext(c.text) : c.ref.kind === 'link' ? c.ref.uri : '',
    )
    .filter(Boolean)
    .join('\n')
}

/**
 * The prompt that opened a Bot's scheduled run, as its bubble shows it and Copy takes it: the
 * routine's own prompt, without Kettu's block for the Bot. Null when the prompt carries no block.
 */
export function routineRunPrompt(
  entry: Extract<ThreadEntry, { kind: 'user' }>,
): { routine: string; content: UserContent[] } | null {
  if (entry.from || entry.kettu) return null
  const rest = entry.content.filter((c) => c.type !== 'ref' || c.ref.kind !== 'attachment')
  const only = rest.length === 1 ? rest[0] : undefined
  if (only?.type !== 'text') return null
  const split = splitBotRoutinePrompt(only.text)
  return split && { routine: split.routine, content: [{ ...only, text: split.prompt }] }
}
