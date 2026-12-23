// Platform 2 `yuyu.files.pick`: the user chooses images for a plugin's page in the system's own
// file picker. The script gets references, and never a path, a file name or the image itself.

import type { MediaRef } from './plugin-media'

/** Where the user may choose from. */
export const PLUGIN_PICK_SOURCES = ['system'] as const

/** How something asked of the user on a page may end. Closing a picker is `declined`, no error. */
export const PLUGIN_PAGE_OUTCOMES = ['accepted', 'declined', 'expired', 'failed'] as const

/** Why the app took none of the images the user chose. */
export const PLUGIN_PICK_FAILURE_CODES = [
  'unsupported_type', // one is no still image of a type the call accepts
  'too_large', // more images, bytes or pixels than allowed
  'busy', // the plugin holds as much as it may, or other imports are running
  'unavailable', // the app could not read one now
  'failed', // anything else, such as a file that changed meanwhile
] as const
export type PluginPickFailureCode = (typeof PLUGIN_PICK_FAILURE_CODES)[number]

/** What `yuyu.page.result` tells the script whose page asked. */
export type PluginPageResultEvent = { instance: string; pending: string } & (
  | { outcome: 'accepted'; value: { items: MediaRef[] } }
  | { outcome: 'declined' | 'expired' }
  | { outcome: 'failed'; failureCode: PluginPickFailureCode }
)

/** What the page's window hears of the images its user chose. */
export type PluginPickProgress =
  | { state: 'importing'; count: number }
  // None came, which the window tells the user.
  | { state: 'failed'; problem: PluginPickFailureCode | 'expired' }
  // The script is done with what came, or has stopped, so the page can be read again.
  | { state: 'done' }

/** The picker the agent host asks main for, over the window whose page the user acted on. */
export interface PluginPickRequest {
  id: string
  windowId: number
  /** The plugin's name, which the picker shows. */
  title: string
  accept: readonly MediaRef['mime'][]
  maxItems: number
}

/** `opened` or `refused` comes at once, then what became of an open picker. */
export type PluginPickAnswer =
  | { state: 'opened' }
  | { state: 'refused'; code: 'busy' | 'unavailable' }
  | { state: 'cancelled' }
  | { state: 'chosen'; paths: string[] }
