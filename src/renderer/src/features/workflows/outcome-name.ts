import type { TFunction } from 'i18next'

/** Returns the default localized branch name when adding a new outcome to a workflow step. */
export function defaultOutcomeName(existingCount: number, t: TFunction<'tasks'>): string {
  return t('editor.outcomeDefaultName', { index: existingCount + 1 })
}
