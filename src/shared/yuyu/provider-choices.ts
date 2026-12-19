// What a user chose about a model provider, apart from what the app filled in. The details of its
// models come from presets and listings, so they differ between computers without anyone's doing.

import type { HostSyncModelProviderItem, HostSyncProviderModel } from '../config-sync-bridge'
import type { ProviderModel } from '../providers'
import { isSameContextWindow } from './model-contexts'

/** The JSON of a value with its keys in order, without what is null or missing. */
function inOrder(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    typeof entry === 'object' && entry !== null && !Array.isArray(entry)
      ? Object.fromEntries(
          Object.entries(entry)
            .filter(([, field]) => field !== null && field !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : entry,
  )
}

/** Whether two copies of a model have the same details, not counting whether it is on. */
export function hasSameDetails(
  a: HostSyncProviderModel | ProviderModel,
  b: HostSyncProviderModel | ProviderModel,
): boolean {
  const details = ({
    name,
    maxOutputTokens,
    reasoning,
    reasoningLevels,
    protocols,
    price,
  }: HostSyncProviderModel | ProviderModel): string =>
    inOrder({ name, maxOutputTokens, reasoning, reasoningLevels, protocols, price })
  return isSameContextWindow(a.id, a.contextWindow, b.contextWindow) && details(a) === details(b)
}

/** The models edited or removed here, and those the computer found by itself. */
export interface ModelsHere {
  edited: ReadonlySet<string>
  found: ReadonlySet<string>
  removed: ReadonlySet<string>
}

export function modelsHere(
  models: readonly ProviderModel[],
  removed: readonly string[] = [],
): ModelsHere {
  const idsOf = (some: readonly ProviderModel[]): Set<string> => new Set(some.map(({ id }) => id))
  return {
    removed: new Set(removed),
    edited: idsOf(models.filter((model) => model.userModified)),
    found: idsOf(models.filter((model) => model.isNew && !model.userModified)),
  }
}

const NO_MODELS = modelsHere([])

function isProviderItem(value: unknown): value is HostSyncModelProviderItem {
  const item = value as Partial<HostSyncModelProviderItem> | null | undefined
  return item?.kind === 'model_provider' && Array.isArray(item.models)
}

/**
 * Whether this computer's copy of a provider differs from `other` only in what the app filled in:
 * the details of models the user did not edit, models that are off, and those the app found or dropped here.
 */
export function isSameProviderChoice(
  own: unknown,
  other: unknown,
  { edited, found, removed }: ModelsHere = NO_MODELS,
): boolean {
  if (!isProviderItem(own) || !isProviderItem(other)) return false
  const { models: ownModels, ...rest } = own
  const { models: otherModels, ...otherRest } = other
  if (inOrder(rest) !== inOrder(otherRest)) return false
  const isFilledIn = (model: HostSyncProviderModel): boolean =>
    model.source !== 'custom' && !edited.has(model.id)
  const otherById = new Map(otherModels.map((model) => [model.id, model]))
  const ownIds = new Set(ownModels.map(({ id }) => id))
  return (
    ownModels.every((model) => {
      const match = otherById.get(model.id)
      if (found.has(model.id)) return true
      if (!match) return isFilledIn(model) && !model.enabled
      if (match.enabled !== model.enabled) return false
      return (isFilledIn(model) && isFilledIn(match)) || hasSameDetails(model, match)
    }) &&
    otherModels.every(
      (model) =>
        ownIds.has(model.id) ||
        (model.source === 'synced' ? !removed.has(model.id) : isFilledIn(model) && !model.enabled),
    )
  )
}

/** A provider without what the app filled in, to tell later whether its user changed it since. */
export function providerChoiceOf(own: unknown, { edited, found }: ModelsHere = NO_MODELS): unknown {
  if (!isProviderItem(own)) return own
  const models = own.models.flatMap((model) => {
    if (found.has(model.id)) return []
    if (model.source === 'custom' || edited.has(model.id)) return [model]
    return model.enabled ? [{ id: model.id }] : []
  })
  return { ...own, models }
}
