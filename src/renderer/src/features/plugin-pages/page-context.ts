import { createContext, useContext } from 'react'
import type { PageValues, PageWidthClass } from '@shared/plugin-pages'
import type { PluginPagesSurface } from '@renderer/stores/plugin-surfaces'
import type { PageHandle } from './use-plugin-page'

export interface PageContextValue {
  surface: PluginPagesSurface
  values: PageValues
  setValue(id: string, value: PageValues[string]): void
  discard: PageHandle['discard']
  run: PageHandle['run']
  /** The action running now; the page's buttons wait for it. */
  busy: string | null
  picking: PageHandle['picking']
  /** The page on screen is older than the last answer, which did not fit: its actions are off. */
  frozen: boolean
  widthClass: PageWidthClass
  mediaUrl(ref: string): Promise<string | null>
  release: PageHandle['release']
  /** Puts text into a prompt field and moves the focus there, as an idea card does. */
  fill(field: string, text: string): void
  /** Opens the host's own settings of the plugin. */
  manage(): void
  /** Returns to the previous page or originating session, when one exists. */
  back?: () => void
  /** Records the item id that started navigation, so Back restores focus there. */
  markFocus(id: string): void
}

export const PageContext = createContext<PageContextValue | null>(null)

export function usePage(): PageContextValue {
  const value = useContext(PageContext)
  if (!value) throw new Error('A page component outside a plugin page')
  return value
}

/** Whether a button of the page can be pressed now. */
export function useActionState(action: string, disabled?: boolean, item?: string) {
  const page = usePage()
  const key = `${action}:${item ?? ''}`
  return {
    running: page.busy === key,
    disabled: disabled === true || page.frozen || page.busy !== null,
    press: () => {
      if (item !== undefined) page.markFocus(item)
      page.run(action, item === undefined ? undefined : { item })
    },
  }
}
