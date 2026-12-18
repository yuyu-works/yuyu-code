// The order a relay's models are listed in, and the ones picked for the user. Relays list their
// models by name, which puts retired and picture models first and the ones people look for last.
// Reads ids alone, so it works for any provider's listing.

import type { HarnessId } from '../agents'
import type { ProviderModel } from '../providers'

/** Models that draw, hear, embed or rank, or that a harness calls itself, such as Codex's reviewer. */
const NOT_FOR_CHAT_RE =
  /(?:^|[-_.])(?:image|images|imagine|banana|embed(?:ding)?s?|rerank(?:er)?|whisper|tts|asr|audio|realtime|live|dall-e|moderation|sora|veo|video|suno|midjourney|flux|seedream|seedance|ocr)(?:$|[-_.\d])|^bge-|^m3e-|auto-review|multi-agent/

/** Vendors by how often people come looking for them. Names the ids start with. */
const VENDORS: readonly (readonly [vendor: string, pattern: RegExp])[] = [
  ['gpt', /^(?:gpt|chatgpt|codex|o\d)/],
  ['claude', /^claude/],
  ['deepseek', /^deepseek/],
  ['gemini', /^gemini/],
  ['glm', /^(?:glm|zai|chatglm)/],
  ['kimi', /^(?:kimi|moonshot)/],
  ['qwen', /^(?:qwen|qwq)/],
  ['grok', /^grok/],
  ['minimax', /^(?:minimax|abab)/],
  ['doubao', /^doubao/],
  ['hunyuan', /^(?:hunyuan|hy\d)/],
  ['mimo', /^mimo/],
]

const SMALLER_RE =
  /(?:^|[-_.])(?:mini|nano|lite|flash|air|haiku|small|spark|fast|highspeed|\d+b(?![a-z]))/
const PASSING_RE = /(?:^|[-_.])(?:preview|exp|experimental|beta|latest)(?:$|[-_.])/

/** An id without its vendor prefix (`openai/`, `models/`), in lower case. */
export function bareId(id: string): string {
  return id.trim().toLowerCase().split('/').filter(Boolean).pop() ?? ''
}

/** Whether a conversation can be held with the model, as far as its id tells. */
export function isChatModelId(id: string): boolean {
  return !NOT_FOR_CHAT_RE.test(bareId(id))
}

interface ModelKey {
  vendor: number
  chat: boolean
  /** The version, such as 6.2 in `gpt-6.2-sol` or 5.5 in `claude-opus-5-5`. */
  version: number
  smaller: boolean
  passing: boolean
  /** A pinned release, such as `-0813` or `-20250929`, after the name that follows the latest. */
  pinned: boolean
  id: string
}

function keyOf(id: string): ModelKey {
  const bare = bareId(id)
  const vendor = VENDORS.findIndex(([, pattern]) => pattern.test(bare))
  const pin = /-(?:\d{8}|\d{4}-\d{2}-\d{2}|\d{4})(?=$|-)/.exec(bare)
  const named = pin ? bare.slice(0, pin.index) + bare.slice(pin.index + pin[0].length) : bare
  const version = /(\d{1,2})(?:[.-](\d{1,2})(?![\d.]*[a-z]))?/.exec(named)
  return {
    vendor: vendor < 0 ? VENDORS.length : vendor,
    chat: isChatModelId(id),
    // As a decimal: Grok 4.20 came before 4.3.
    version: version ? Number(`${version[1]}.${version[2] ?? 0}`) : 0,
    smaller: SMALLER_RE.test(named),
    passing: PASSING_RE.test(named),
    pinned: pin !== null,
    id: bare,
  }
}

function compareKeys(a: ModelKey, b: ModelKey): number {
  return (
    Number(b.chat) - Number(a.chat) ||
    Number(a.pinned) - Number(b.pinned) ||
    b.version - a.version ||
    Number(a.passing) - Number(b.passing) ||
    Number(a.smaller) - Number(b.smaller) ||
    a.vendor - b.vendor ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  )
}

/**
 * Groups in the order people look for them: every vendor's newest first, the best-known vendor
 * ahead, then every vendor's next newest, and what is not for chatting last. `idsOf` gives a
 * group's models; one model a group orders a flat list.
 */
export function orderByPopularity<T>(
  groups: readonly T[],
  idsOf: (group: T) => readonly string[],
): T[] {
  const ranked = groups
    .map((group) => ({ group, key: idsOf(group).map(keyOf).sort(compareKeys)[0] }))
    .filter((entry): entry is { group: T; key: ModelKey } => entry.key !== undefined)
    .sort((a, b) => compareKeys(a.key, b.key))
  const placed = new Map<number, number>()
  return ranked
    .map(({ group, key }) => {
      const turn = key.chat ? (placed.get(key.vendor) ?? 0) : Infinity
      placed.set(key.vendor, (placed.get(key.vendor) ?? 0) + 1)
      return { group, vendor: key.vendor, turn }
    })
    .sort((a, b) => (a.turn === b.turn ? a.vendor - b.vendor : a.turn - b.turn))
    .map(({ group }) => group)
}

/** One vendor's models, newest and most capable first. */
export function orderWithinFamily<T>(items: readonly T[], idOf: (item: T) => string): T[] {
  return items
    .map((item) => ({ item, key: keyOf(idOf(item)) }))
    .sort((a, b) => compareKeys(a.key, b.key))
    .map(({ item }) => item)
}

/** Models for a menu: the provider's recommended ones as it gives them, then by popularity. */
export function orderProviderModels<M extends { id: string; recommended?: boolean }>(
  models: readonly M[],
): M[] {
  return [
    ...models.filter((model) => model.recommended),
    ...orderByPopularity(
      models.filter((model) => !model.recommended),
      (model) => [model.id],
    ),
  ]
}

/** The vendor whose models a harness is made for, so it starts with one of them. */
const HARNESS_VENDOR: Partial<Record<HarnessId, RegExp>> = {
  codex: /^(?:gpt|codex|o\d)/,
  'claude-code': /^claude/,
  gemini: /^gemini/,
}

/**
 * The model a harness starts with when none was chosen: one of its own vendor's among the models
 * that are on, else the first that is on, else the first the provider still lists.
 */
export function defaultProviderModel(
  harnessId: HarnessId,
  models: readonly Pick<ProviderModel, 'id' | 'enabled' | 'missingUpstream'>[],
): string {
  const listed = models.filter((model) => !model.missingUpstream)
  const on = listed.filter((model) => model.enabled)
  const own = HARNESS_VENDOR[harnessId]
  return (
    (own && on.find((model) => own.test(bareId(model.id)) && isChatModelId(model.id))?.id) ||
    on[0]?.id ||
    listed[0]?.id ||
    models[0]?.id ||
    ''
  )
}
