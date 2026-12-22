import type { PageMedia, PageMediaPicker } from '@shared/plugin-pages'

type Picker = Omit<PageMediaPicker, 'type'>

/** The images of a picker in the order the user left them. */
export function pickedItems(picker: Picker, value: unknown): PageMedia[] {
  const refs = Array.isArray(value) ? (value as string[]) : picker.items.map((item) => item.ref)
  return refs.flatMap((ref) => picker.items.find((item) => item.ref === ref) ?? [])
}

/** How many images are past the picker's limit. */
export function overBy(picker: Picker, value: unknown): number {
  return Math.max(0, pickedItems(picker, value).length - picker.maxItems)
}
