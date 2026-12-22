// Stable wire keys. Clients fall back to the accompanying text for missing or unknown templates.
import type en from './locales/en/host.json'
import type hosts from './locales/en/hosts.json'
import type yuyu from './locales/en/yuyu.json'
import type main from './locales/en/main.json'
import type extra from './message-templates.json'

// The wire key omits the i18next namespace and plural suffix. These roots are disjoint.
export const templateRoots = {
  host: [
    'attention',
    'notice',
    'permission',
    'workflowFile',
    'tasks',
    'routines',
    'codex.approval',
    'codex.notice.configWarning',
    'bot.work.queueExpiredError',
    'bot.channel.needsUpdate',
    'bot.channel.connectFirst',
    'bot.channel.noTestResult',
    'project.noProject',
    'session.busy',
    'session.botWork.readOnly',
    'session.subagent.noPrompt',
    'session.projectArchived',
    'session.worktreeGone',
    'worktree.setupStopped',
  ],
  hosts: ['push'],
  yuyu: ['turnFailure', 'turnRetry', 'detect'],
  main: ['market.failure', 'market.signedOut'],
} as const

type Keys<T> = {
  [K in keyof T & string]: T[K] extends string
    ? K extends `${infer Base}_${'one' | 'other'}`
      ? Base
      : K
    : `${K}.${Keys<T[K]>}`
}[keyof T & string]

type RootKeys<T, Path extends string> = Path extends `${infer K}.${infer Rest}`
  ? K extends keyof T
    ? `${K}.${RootKeys<T[K], Rest>}`
    : never
  : Path extends keyof T
    ? Keys<Pick<T, Path>>
    : never

export type HostTemplateKey = RootKeys<typeof en, (typeof templateRoots.host)[number]>
export type TemplateKey =
  | HostTemplateKey
  | RootKeys<typeof hosts, (typeof templateRoots.hosts)[number]>
  | RootKeys<typeof yuyu, (typeof templateRoots.yuyu)[number]>
  | RootKeys<typeof main, (typeof templateRoots.main)[number]>
  | keyof typeof extra

/** Generic fallbacks for known service codes. Keep the server text for unknown codes. */
export const marketFailureTemplates = {
  signed_out: 'market.signedOut',
  unauthorized: 'market.signedOut',
  not_found: 'market.failure.notFound',
  taken_down: 'market.failure.takenDown',
  check_failed: 'market.failure.checkFailed',
  too_large: 'market.failure.tooLarge',
  unreviewed_quota_exceeded: 'market.failure.unreviewedQuota',
  storage_full: 'market.failure.storageFull',
  version_exists: 'market.failure.versionExistsAny',
  withdrawn: 'market.failure.withdrawn',
  handle_taken: 'market.failure.handleTaken',
  no_publisher: 'market.failure.noPublisher',
  too_many_listings: 'market.failure.tooManyListings',
  conflict: 'market.failure.conflict',
  script_not_allowed: 'market.failure.scriptNotAllowed',
  kind_closed: 'market.failure.kindClosed',
  network: 'market_network',
  unexpected: 'market_unexpected',
  invalid: 'market_invalid',
  failed: 'market_failed',
} as const satisfies Record<string, TemplateKey>

export function desktopReason(reason: Extract<TemplateKey, `rd_${string}`>, errorReason?: string) {
  return errorReason ? { reason, errorReason } : { reason }
}

export type TemplateParams = Record<string, string | number>
export interface MessageTemplate {
  key: TemplateKey
  params?: TemplateParams
}

export type NotificationTemplates = {
  titleTemplate?: MessageTemplate
  bodyTemplate?: MessageTemplate
}

export interface NoticeTemplates {
  titleTemplate?: MessageTemplate
  descriptionTemplate?: MessageTemplate
  failureKind?: ProviderFailure
  routeTemplate?: MessageTemplate
  link?: string
  detail?: string
}

/** An entry update uses null to clear a previous value across JSON and shallow patch merges. */
export type NoticeTemplateFields = { [K in keyof NoticeTemplates]: NoticeTemplates[K] | null }

export type ProviderFailure = Exclude<
  keyof typeof yuyu.turnFailure,
  'generic' | 'inbox' | 'openSettings'
>

export interface ErrorTemplate {
  errorCode?: TemplateKey
  errorParams?: TemplateParams
}

export interface ReviewReason {
  reasonKind?: 'review_agent' | 'review_model' | 'review_only'
  reasonParams?: TemplateParams
}

export function template<K extends TemplateKey>(
  key: K,
  params?: TemplateParams,
): MessageTemplate & { key: K } {
  return params ? { key, params } : { key }
}
