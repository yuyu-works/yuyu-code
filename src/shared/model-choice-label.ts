// Shared display-name formatting for stored model and reasoning-effort choices.
// Resolves official catalog entries first, then decodes `kettu-provider:<id>/<model>` choices
// through Model API providers (falling back to the raw model id when a provider is gone).

import { buildProviderEffortOption, decodeProviderModelChoice } from './agent-providers'
import { harnessOf } from './agents'
import { modelHasNoLevels } from './effort'
import type { ProviderModel } from './providers'
import type { AgentId, ConfigOption } from './thread'

export interface ModelChoiceProvider {
  readonly id: string
  readonly name: string
  readonly models: readonly Pick<ProviderModel, 'id' | 'name' | 'reasoning' | 'reasoningLevels'>[]
}

export interface ModelChoiceOptions {
  readonly config?: readonly ConfigOption[]
  readonly levels?: Readonly<Record<string, ConfigOption>>
  readonly noLevels?: readonly string[]
}

export interface ModelChoiceLabelInput {
  readonly agentId?: AgentId | null
  readonly model?: string | null
  readonly effort?: string | null
  readonly options?: ModelChoiceOptions | null
  readonly providers?: readonly ModelChoiceProvider[]
  /** Include the provider name (`Provider · Model`) for encoded provider choices (default: true). */
  readonly includeProvider?: boolean
}

const PROVIDER_CHOICE_PREFIX = 'kettu-provider:'

function isChoiceTokenDelimiter(ch: string): boolean {
  const code = ch.charCodeAt(0)
  if (code <= 0x20 || code > 0x7f) return true
  return (
    ch === '"' ||
    ch === "'" ||
    ch === '`' ||
    ch === '(' ||
    ch === ')' ||
    ch === '[' ||
    ch === ']' ||
    ch === '{' ||
    ch === '}' ||
    ch === '<' ||
    ch === '>' ||
    ch === ',' ||
    ch === ';'
  )
}

function isTrailingSentencePunctuation(ch: string): boolean {
  return ch === '.' || ch === ':' || ch === '!' || ch === '?'
}

function findModelOption(options: ModelChoiceOptions | null | undefined): ConfigOption | undefined {
  const config = options?.config
  if (!config || config.length === 0) return undefined
  return (
    config.find(
      (o) => o.category === 'model' && o.type === 'select' && (o.choices?.length ?? 0) > 0,
    ) ?? config.find((o) => o.category === 'model' && (o.choices?.length ?? 0) > 0)
  )
}

function providerModelDisplayName(modelId: string, modelName?: string | null): string {
  const trimmed = modelName?.trim()
  return trimmed && trimmed !== modelId ? trimmed : modelId
}

/**
 * Formats a stored model value (official id, encoded `kettu-provider:<id>/<model>`, or unknown id)
 * into a human-readable display name. Never returns a raw `kettu-provider:` token for valid encoded
 * choices.
 */
export function formatModelChoiceLabel(
  input: Omit<ModelChoiceLabelInput, 'effort'>,
): string | null {
  const trimmed = input.model?.trim()
  if (!trimmed) return null

  const modelOpt = findModelOption(input.options)
  const listedName = modelOpt?.choices?.find((choice) => choice.value === trimmed)?.name?.trim()
  if (listedName && !listedName.startsWith(PROVIDER_CHOICE_PREFIX)) {
    return listedName
  }

  const decoded = decodeProviderModelChoice(trimmed)
  if (decoded) {
    const provider = input.providers?.find((p) => p.id === decoded.providerId)
    const entry = provider?.models.find((m) => m.id === decoded.modelId)
    const display = providerModelDisplayName(decoded.modelId, entry?.name)
    const providerName = provider?.name?.trim()
    if (input.includeProvider !== false && providerName) {
      return `${providerName} · ${display}`
    }
    return display
  }

  return trimmed
}

/**
 * Formats a stored reasoning-effort value into a human-readable display name using the agent's
 * cached level choices, provider-model effort definitions, or standard effort capitalization.
 */
export function formatEffortChoiceLabel(input: ModelChoiceLabelInput): string | null {
  const trimmedEffort = input.effort?.trim()
  if (!trimmedEffort) return null
  const trimmedModel = input.model?.trim() || null

  if (!modelHasNoLevels(input.options?.noLevels, trimmedModel)) {
    const levelOpt =
      (trimmedModel ? input.options?.levels?.[trimmedModel] : undefined) ??
      input.options?.config?.find((o) => o.category === 'thought_level')
    const listed = levelOpt?.choices?.find((choice) => choice.value === trimmedEffort)?.name?.trim()
    if (listed) return listed
  }

  if (trimmedModel && input.agentId) {
    const decoded = decodeProviderModelChoice(trimmedModel)
    if (decoded) {
      const provider = input.providers?.find((p) => p.id === decoded.providerId)
      const modelMeta = provider?.models.find((m) => m.id === decoded.modelId) ?? {
        id: decoded.modelId,
      }
      const built = buildProviderEffortOption(harnessOf(input.agentId), modelMeta, trimmedEffort)
      const builtName = built?.choices
        ?.find((choice) => choice.value === trimmedEffort)
        ?.name?.trim()
      if (builtName) return builtName
    }
  }

  return trimmedEffort
}

/** Formats both model and reasoning effort labels together. */
export function formatModelAndEffortLabels(input: ModelChoiceLabelInput): {
  model: string | null
  effort: string | null
} {
  return {
    model: formatModelChoiceLabel(input),
    effort: formatEffortChoiceLabel(input),
  }
}

/**
 * Replaces embedded `kettu-provider:<id>/<model>` tokens inside human-shown diagnostic text
 * (such as workflow pick check details) with readable model names while preserving surrounding
 * punctuation and leaving agent-facing tool output untouched.
 */
export function formatProviderChoicesInText(
  text: string,
  providers?: readonly ModelChoiceProvider[],
  includeProvider = true,
): string {
  if (!text.includes(PROVIDER_CHOICE_PREFIX)) return text
  let out = ''
  let cursor = 0
  while (cursor < text.length) {
    const start = text.indexOf(PROVIDER_CHOICE_PREFIX, cursor)
    if (start < 0) {
      out += text.slice(cursor)
      break
    }
    out += text.slice(cursor, start)
    let end = start + PROVIDER_CHOICE_PREFIX.length
    while (
      end < text.length &&
      !text.startsWith(PROVIDER_CHOICE_PREFIX, end) &&
      !isChoiceTokenDelimiter(text.charAt(end))
    ) {
      end++
    }
    let coreEnd = end
    while (
      coreEnd > start + PROVIDER_CHOICE_PREFIX.length &&
      isTrailingSentencePunctuation(text.charAt(coreEnd - 1))
    ) {
      coreEnd--
    }
    const core = text.slice(start, coreEnd)
    const trailing = text.slice(coreEnd, end)
    if (decodeProviderModelChoice(core)) {
      const label = formatModelChoiceLabel({
        model: core,
        providers,
        includeProvider,
      })
      out += `${label ?? core}${trailing}`
    } else {
      out += text.slice(start, end)
    }
    cursor = end
  }
  return out
}
