// A single resource: SwiftPM ships it in YuyuKit, Gradle copies it into the JVM resources,
// and the host and renderer bundle it here. These expressions run in JS, ICU and Java.
import tags from '../../apps/ios/Packages/YuyuKit/Sources/YuyuKit/Resources/BotPromptTags.json'
import { ROUTINE_ID } from './routines'
import type { SessionView, ThreadEntry, UserContent } from './thread'

const rules = tags.map(({ header, end, tail, ...rule }) => ({
  ...rule,
  header: new RegExp(header),
  end: new RegExp(end, 'm'),
  tail: tail ? new RegExp(tail) : null,
}))
const context = rules.find((rule) => rule.source === 'context')!
export const LEGACY_BOT_CONTEXT = '<' + context.tag + '>'
export const ROUTINE_PREFIX = '<' + rules.find((rule) => rule.source === 'routine')!.tag + ' '

// Control and bidirectional formatting characters would act on a title instead of showing in it.
export function cleanBotLabel(value: string): string {
  return value.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim()
}

/** Older hosts stored the hidden Bot context in the same text block as the message. */
export function stripLegacyBotContext(text: string): string {
  if (!text.includes(LEGACY_BOT_CONTEXT)) return text
  let rest = text
  for (;;) {
    const header = context.header.exec(rest)
    if (!header) break
    const after = rest.slice(header[0].length)
    const end = context.end.exec(after)
    if (!end) break
    rest = after.slice(end.index + end[0].length)
  }
  return rest !== text && !rest.trim() ? '' : rest
}

function promptHeader(text: string, source?: string) {
  for (const rule of rules) {
    if (!rule.titleGroup || (source && rule.source !== source)) continue
    const match = rule.header.exec(text)
    if (!match) continue
    const title = cleanBotLabel(match[rule.titleGroup]!)
    if (!title) return null
    const bot = rule.botGroup ? cleanBotLabel(match[rule.botGroup]!) : ''
    const handle = rule.handleGroup ? cleanBotLabel(match[rule.handleGroup]!) : ''
    return {
      rule,
      // A run's header has the id of its Routine, where older hosts wrote the name.
      title: rule.source === 'routine' && ROUTINE_ID.test(title) ? '' : title,
      name: bot || (handle ? '@' + handle : ''),
      length: match[0].length,
    }
  }
  return null
}

/** Old session titles can contain just the first line. No block terminator is needed there. */
export function botRoutineTitle(text: string): string | null {
  const header = promptHeader(text, 'routine')
  return header ? [header.name, header.title].filter(Boolean).join(' · ') : null
}

function splitPrompt(text: string, source?: string) {
  const header = promptHeader(text, source)
  if (!header) return null
  const { rule, title, name, length } = header
  const rest = text.slice(length)
  // Match the host's last instruction and its closing line together. A role can quote a tag.
  const end = rule.end.exec(rest)
  if (!end) return null
  const prompt = rest.slice(end.index + end[0].length)
  return {
    name,
    title,
    source: rule.source,
    prompt: rule.tail ? prompt.replace(rule.tail, '') : prompt,
  }
}

/** What follows the host's whole block at the start of a prompt; null for one without it. */
export function botPromptText(text: string): string | null {
  return splitPrompt(text)?.prompt ?? null
}

export function splitBotRoutinePrompt(text: string): { routine: string; prompt: string } | null {
  const result = splitPrompt(text, 'routine')
  return result && { routine: result.title, prompt: result.prompt }
}

type UserEntry = Extract<ThreadEntry, { kind: 'user' }>
type PromptOwner = Pick<SessionView, 'origin' | 'bot'> & Partial<Pick<SessionView, 'title'>>

/** Only the host's opening entry may be unwrapped. Never parse a user's quoted example. */
export function botOpeningPrompt(entry: UserEntry, session: PromptOwner | undefined) {
  const bot = session?.bot
  if (!bot || entry.kettu || entry.approval) return null
  const routine = session.origin === 'routine'
  if (routine ? entry.from : session.origin !== 'bot_work' || (entry.from && !entry.from.bot))
    return null
  if (!routine && !bot.sourceKind && !entry.from?.bot) return null
  const parts = entry.content.filter((c) => c.type !== 'ref' || c.ref.kind !== 'attachment')
  const only = parts.length === 1 ? parts[0] : undefined
  if (only?.type !== 'text') return null
  const parsed = splitPrompt(stripLegacyBotContext(only.text), routine ? 'routine' : bot.sourceKind)
  if (!parsed || (parsed.source === 'routine') !== routine) return null
  const name =
    cleanBotLabel(bot.botName ?? '') ||
    parsed.name ||
    cleanBotLabel(entry.from?.bot?.name ?? bot.botHandle ?? bot.botId)
  const content: UserContent[] = [{ ...only, text: parsed.prompt }]
  // A run's session starts with the name of its Routine as its title.
  const title = parsed.title || cleanBotLabel(session.title ?? '')
  return { name, title, content, prompt: parsed.prompt }
}
