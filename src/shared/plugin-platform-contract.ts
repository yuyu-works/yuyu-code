// The requests a client makes of the host about what only Yuyu Code's plugin platform has: pages,
// managed jobs and permissions asked for on first use; and what the host tells its clients of them.

import type { AttachmentBytes } from './agent-host'
import type { PluginPickProgress } from './plugin-files'
import type { PluginJobCardView, PluginJobConsentAsk, PluginJobOutcome } from './plugin-jobs'
import type {
  PageParams,
  PageWidthClass,
  PluginPageActionReply,
  PluginPageReply,
} from './plugin-pages'
import type { PluginPermissionAsk } from './plugins'

export interface PluginPlatformContract {
  // Opens a page of a plugin for this window, or reads one it holds again. The page stays the
  // window's: another window or a paired device cannot read it, act on it or close it.
  'plugins.pageData': {
    params: {
      pluginId: string
      pageId: string
      instance?: string
      params?: PageParams
      widthClass: PageWidthClass
      cursor?: string
    }
    result: PluginPageReply
  }
  // Runs an action the window's page drew in its last revision, with the fields it drew.
  'plugins.pageAction': {
    params: {
      pluginId: string
      instance: string
      revision: number
      action: string
      actionId?: string
      values?: Record<string, unknown>
      item?: string
    }
    result: PluginPageActionReply
  }
  // The window left one of its pages.
  'plugins.pageClose': { params: { pluginId: string; instance: string }; result: void }
  // The thumbnail of an image the window's page holds, as a data URL; null when it holds none.
  'plugins.pageMedia': {
    params: { pluginId: string; instance: string; ref: string }
    result: { dataUrl: string } | null
  }
  // The user took images off the window's page: the host lets go of those it holds for it, and
  // says how many those were.
  'plugins.pageMediaRelease': {
    params: { pluginId: string; instance: string; refs: string[] }
    result: { released: number }
  }
  // Pending dedicated cost confirmation cards for managed plugin jobs on this host.
  'plugins.pendingJobConsents': { params: void; result: { asks: PluginJobConsentAsk[] } }
  // Answers a dedicated plugin job cost confirmation card; local user windows only.
  'plugins.answerJobConsent': {
    params: { job: string; token: string; allow: boolean; revealConfirmed?: boolean }
    result: { outcome: 'accepted' | 'declined' | 'expired' | 'stale' }
  }
  // Host-owned managed job status card snapshot for Progress and BatchRow components.
  'plugins.jobGet': {
    params: { pluginId: string; job: string }
    result: { job: PluginJobCardView | null }
  }
  'plugins.jobCancel': {
    params: { pluginId: string; job: string }
    result: { job: PluginJobCardView | null }
  }
  'plugins.jobRetryDownload': {
    params: { pluginId: string; job: string; index?: number }
    result: { job: PluginJobCardView | null }
  }
  'plugins.jobCheckStatus': {
    params: { pluginId: string; job: string }
    result: { job: PluginJobCardView | null }
  }
  // The full picture of one ready output, for a local user window to open, copy or save; null once
  // its temporary file is gone.
  'plugins.jobImage': {
    params: { pluginId: string; job: string; index: number }
    result: AttachmentBytes | null
  }
  // The user's answer to a `plugins.permissionAsked` card; the first answer settles it everywhere.
  'plugins.answerPermission': { params: { requestId: string; allow: boolean }; result: void }
}

export const PLUGIN_PLATFORM_METHODS = [
  'plugins.pageData',
  'plugins.pageAction',
  'plugins.pageClose',
  'plugins.pageMedia',
  'plugins.pageMediaRelease',
  'plugins.pendingJobConsents',
  'plugins.answerJobConsent',
  'plugins.jobGet',
  'plugins.jobCancel',
  'plugins.jobRetryDownload',
  'plugins.jobCheckStatus',
  'plugins.jobImage',
  'plugins.answerPermission',
] as const satisfies readonly (keyof PluginPlatformContract)[]

export type PluginPlatformEvent =
  // To the windows showing a plugin's page: its script asked them to read it again.
  | { type: 'plugins.pageInvalidated'; pluginId: string; page: string }
  // To the window whose page opened a file picker with `action`, once its user chose images.
  | ({
      type: 'plugins.pagePick'
      pluginId: string
      instance: string
      action: string
    } & PluginPickProgress)
  | { type: 'plugins.jobConsentAsked'; ask: PluginJobConsentAsk }
  | { type: 'plugins.jobConsentSettled'; job: string; outcome: PluginJobOutcome }
  | { type: 'plugins.jobChanged'; pluginId: string; job: PluginJobCardView }
  | { type: 'plugins.permissionAsked'; ask: PluginPermissionAsk }
  | { type: 'plugins.permissionSettled'; requestId: string }
