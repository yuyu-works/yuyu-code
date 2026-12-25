// What a user chose about a model provider, apart from what the app filled in. The details of its
// models come from presets and listings, so they differ between computers without anyone's doing.

import type { HostSyncModelProviderItem, HostSyncProviderModel } from '../config-sync-bridge'
import { MODEL_EDIT_FIELDS, modelEdits, parseModelEdits, sameField } from '../model-edits'
import type { ModelEditField, ModelEdits, ProviderModel } from '../providers'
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
  /** What the user edited of each of the first. A listing keeps refreshing the rest of them. */
  edits: ReadonlyMap<string, ModelEdits>
}

export function modelsHere(
  models: readonly ProviderModel[],
  removed: readonly string[] = [],
): ModelsHere {
  const idsOf = (some: readonly ProviderModel[]): Set<string> => new Set(some.map(({ id }) => id))
  const edited = models.filter((model) => model.userModified)
  return {
    removed: new Set(removed),
    edited: idsOf(edited),
    edits: new Map(edited.map((model) => [model.id, modelEdits(model)])),
    found: idsOf(models.filter((model) => model.isNew && !model.userModified)),
  }
}

/** What users edited of a provider's models, as a synced copy tells; null where it does not. */
export function editsIn(item: unknown): ReadonlyMap<string, ModelEdits> | null {
  const marks: unknown = (item as Partial<HostSyncModelProviderItem> | null | undefined)?.modelEdits
  if (!Array.isArray(marks)) return null
  const entries = marks.flatMap((mark: { id?: unknown; edits?: unknown } | null) =>
    typeof mark?.id === 'string' ? [[mark.id, parseModelEdits(mark.edits) ?? {}] as const] : [],
  )
  return new Map(entries)
}

/**
 * Whether the user edited a detail of a model, or gave one back to the provider, that the synced
 * copy `known` does not tell of, also where its value is the same there.
 */
export function hasNewEdits(own: unknown, known: unknown): boolean {
  const before = editsIn(known)
  if (!before) return false
  return [...(editsIn(own) ?? [])].some(([id, edits]) =>
    MODEL_EDIT_FIELDS.some((field) => {
      const was = before.get(id)?.[field]
      return edits[field] === true ? !was : edits[field] === false && was === true
    }),
  )
}

function isSameField(
  a: HostSyncProviderModel,
  b: HostSyncProviderModel,
  field: ModelEditField,
): boolean {
  return field === 'contextWindow'
    ? isSameContextWindow(a.id, a.contextWindow, b.contextWindow)
    : sameField(a, b, field)
}

/** Whether a model says nothing about a field, so that a listing or a preset may fill it in. */
function isBlank(model: HostSyncProviderModel, field: ModelEditField): boolean {
  return field === 'contextWindow' ? model.contextWindow === null : !model[field]
}

/**
 * Whether the details of a model that the user edited are others than in another copy of it, whose
 * own edits are `theirs`, null where it does not tell. The rest is what a listing refreshed here.
 */
function hasOwnDetails(
  own: HostSyncProviderModel,
  other: HostSyncProviderModel,
  edits: ModelEdits,
  theirs: ModelEdits | null,
): boolean {
  return MODEL_EDIT_FIELDS.some((field) => {
    if (isSameField(own, other, field)) return false
    const mark = edits[field]
    // Given back to the provider, which is news where it still counts as edited.
    if (mark === false) return !theirs || Boolean(theirs[field])
    // What came with a model that the user added has no mark, and nothing but its user clears it.
    if (mark === undefined) return own.source === 'custom' && isBlank(own, field)
    return true
  })
}

const NO_MODELS = modelsHere([])

function isProviderItem(value: unknown): value is HostSyncModelProviderItem {
  const item = value as Partial<HostSyncModelProviderItem> | null | undefined
  return item?.kind === 'model_provider' && Array.isArray(item.models)
}

/**
 * Whether this computer's copy of a provider differs from `other` only in what the app filled in:
 * the details of models that the user did not edit, models that are off, and those the app found or
 * dropped here. `theirs` is what `other` says about its edits.
 */
export function isSameProviderChoice(
  own: unknown,
  other: unknown,
  { edited, edits, found, removed }: ModelsHere = NO_MODELS,
  theirs: ReadonlyMap<string, ModelEdits> | null = null,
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
      if (isFilledIn(model) && isFilledIn(match)) return true
      const chosen = edits.get(model.id)
      return chosen
        ? !hasOwnDetails(model, match, chosen, theirs && (theirs.get(model.id) ?? {}))
        : hasSameDetails(model, match)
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
