// Trial Yuyu Code manifest declarations. Scripts still use the API 1 globals from index.d.ts.

import type {
  KettuPluginExtension,
  PluginLocaleTexts,
  PluginManifest,
  PluginManifestToolArgument,
  PluginPermission,
} from './index'

/** Permissions the installer can describe. Each requires separate runtime support. */
export type PlatformPermission =
  | 'yuyu.pages'
  | 'yuyu.files.pick'
  | 'yuyu.library'
  | 'yuyu.profiles.use'
  | 'yuyu.jobs.submit'
  | 'yuyu.media.export'
  | 'yuyu.sessions.attach'

export interface InjectedSecret {
  key: string
  type: 'secret'
  title: PluginLocaleTexts
  required?: boolean
  access: 'inject'
  sync: false
}

export type PlatformSecret =
  InjectedSecret | (Omit<InjectedSecret, 'access' | 'sync'> & { access?: 'read'; sync?: boolean })

export interface PlatformOperationPoll {
  method: 'GET'
  path: string
  idField: string
  statusField?: string
  doneValues?: string[]
  failedValues?: string[]
}

export interface PlatformOperation {
  id: string
  method: 'POST'
  path: string
  body: 'json' | 'multipart'
  parameters: Record<string, unknown> | Record<string, unknown>[]
  result:
    | { kind: 'binary' }
    | {
        kind: 'json'
        each: string
        skipIf?: string
        firstOf: { field: string; as: 'base64' | 'dataUrl' | 'url' | 'auto' }[]
      }
  poll?: PlatformOperationPoll
}

export type PlatformProfile = {
  id: string
  kind: 'endpoint'
  auth: 'bearer' | 'x-goog-api-key'
  downloadDomains?: string[]
  operations: PlatformOperation[]
} & ({ secret: InjectedSecret; secretKey?: never } | { secretKey: string; secret?: never })

export interface PlatformTool {
  name: string
  description: string
  intent?: string
  page?: string
  input: Record<
    string,
    PluginManifestToolArgument | { type: 'media[]'; maxItems: number } | { type: 'jobRef' }
  >
}

export interface YuyuPluginExtensionV2 {
  app: string
  platform: 2
  requires: string[]
  optional?: string[]
  permissions?: PlatformPermission[]
  /** An optional permission can be unavailable or denied. It is never granted at install. */
  optionalPermissions?: (PlatformPermission | PluginPermission | (string & {}))[]
  pages?: { id: string; title: PluginLocaleTexts; icon?: string }[]
  sidebar?: { id: string; page: string; title?: PluginLocaleTexts; icon?: string }[]
  settings?: PlatformSecret[]
  profiles?: PlatformProfile[]
  tools?: PlatformTool[]
}

export interface PluginManifestV2 extends PluginManifest {
  extensions: {
    'sh.kettu'?: KettuPluginExtension & { api?: 1; native?: never }
    'com.anzhiyu.yuyucode': YuyuPluginExtensionV2
    [namespace: string]: unknown
  }
}

/** Semantic theme slot names the host resolves from the active theme. Never pass raw CSS. */
export type YuyuThemeSlot = 'surface' | 'text' | 'muted' | 'border' | 'focus' | 'danger'

export type YuyuThemeSlots = Readonly<{
  surface: '--bg-surface'
  text: '--text-primary'
  muted: '--text-secondary'
  border: '--border-default'
  focus: '--focus'
  danger: '--danger'
}>

export type PageWidthClass = 'wide' | 'narrow'

export type PageIconName =
  | 'alert'
  | 'bell'
  | 'branch'
  | 'bug'
  | 'calendar'
  | 'chart'
  | 'check'
  | 'clock'
  | 'code'
  | 'comment'
  | 'database'
  | 'file'
  | 'flag'
  | 'folder'
  | 'globe'
  | 'image'
  | 'images'
  | 'info'
  | 'link'
  | 'list'
  | 'lock'
  | 'mail'
  | 'play'
  | 'plus'
  | 'pull-request'
  | 'reload'
  | 'rocket'
  | 'search'
  | 'settings'
  | 'sparkles'
  | 'star'
  | 'tag'
  | 'tool'
  | 'trash'
  | 'user'

export type PageTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'
export type PageJobState =
  | 'awaitingConsent'
  | 'declined'
  | 'expired'
  | 'queued'
  | 'submitting'
  | 'running'
  | 'downloading'
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'unknown'
export type PageCellState =
  | 'waiting'
  | 'queued'
  | 'running'
  | 'ready'
  | 'failed'
  | 'blocked'
  | 'stopped'
  | 'missing'
  | 'unknown'

export interface PageMedia {
  ref: string
  width: number
  height: number
  alt?: string
}

export interface PageButton {
  type: 'button'
  action: string
  label: string
  variant?: 'primary' | 'secondary' | 'quiet' | 'danger'
  icon?: PageIconName
  disabled?: boolean
  hint?: string
  cost?: 'maybe'
}

export interface PageOption {
  value: string
  label: string
  hint?: string
  disabled?: boolean
  reason?: string
  ratio?: [number, number]
  image?: PageMedia
}

export interface PageOptionGroup {
  id: string
  label: string
  kind?: 'segmented' | 'shape' | 'picture'
  value?: string
  options: PageOption[]
  note?: string
}

export interface PageProfile {
  id: string
  label: string
  model?: string
  available: boolean
  reason?: string
  isDefault?: boolean
}

export interface PageDetailField {
  label: string
  value: string
  mono?: boolean
}

export type PageNode =
  | { type: 'text'; text: string; tone?: 'default' | 'muted'; size?: 'body' | 'small' | 'title' }
  | { type: 'icon'; name: PageIconName }
  | { type: 'badge'; text: string; tone?: PageTone }
  | PageButton
  | { type: 'empty'; icon?: PageIconName; title: string; description?: string; action?: PageButton }
  | { type: 'error'; title: string; description?: string; action?: PageButton }
  | { type: 'skeleton'; lines?: number; ratio?: [number, number]; count?: number }
  | { type: 'section'; title?: string; description?: string; children: PageNode[] }
  | {
      type: 'stack'
      direction?: 'row' | 'column'
      gap?: 'sm' | 'md' | 'lg'
      align?: 'start' | 'center' | 'end' | 'between'
      wrap?: boolean
      children: PageNode[]
    }
  | { type: 'toolbar'; children: PageNode[] }
  | {
      type: 'tabs'
      id: string
      value: string
      action: string
      items: { value: string; label: string }[]
    }
  | { type: 'form'; children: PageNode[]; submit?: PageButton }
  | { type: 'fieldRow'; label: string; description?: string; value?: string; children?: PageNode[] }
  | {
      type: 'list'
      items: {
        id: string
        title: string
        subtitle?: string
        icon?: PageIconName
        badge?: { text: string; tone?: PageTone }
        end?: string
        action?: string
      }[]
      empty?: { icon?: PageIconName; title: string; description?: string; action?: PageButton }
    }
  | {
      type: 'detail'
      title?: string
      subtitle?: string
      icon?: PageIconName
      badges?: { text: string; tone?: PageTone }[]
      fields?: PageDetailField[]
      text?: string
      actions?: PageButton[]
    }
  | {
      type: 'menu'
      label: string
      icon?: PageIconName
      items: {
        action: string
        label: string
        icon?: PageIconName
        danger?: boolean
        disabled?: boolean
        description?: string
      }[]
    }
  | {
      type: 'dialog'
      id: string
      trigger: Omit<PageButton, 'type'>
      title: string
      description?: string
      children?: PageNode[]
      actions?: PageButton[]
    }
  | {
      type: 'textInput'
      id: string
      label?: string
      description?: string
      value?: string
      placeholder?: string
      maxLength?: number
    }
  | {
      type: 'textArea'
      id: string
      label?: string
      description?: string
      value?: string
      placeholder?: string
      maxLength?: number
      rows?: number
    }
  | {
      type: 'numberField'
      id: string
      label?: string
      description?: string
      value?: number
      min?: number
      max?: number
      step?: number
    }
  | {
      type: 'select'
      id: string
      label?: string
      description?: string
      value?: string
      options: PageOption[]
    }
  | { type: 'switch'; id: string; label: string; description?: string; value?: boolean }
  | {
      type: 'segmented'
      id: string
      label?: string
      description?: string
      value?: string
      options: PageOption[]
    }
  | {
      type: 'mediaPicker'
      id: string
      items: PageMedia[]
      maxItems: number
      reorderable?: boolean
      add?: string
    }
  | { type: 'optionsPopover'; groups: PageOptionGroup[]; note?: string; changed?: string }
  | { type: 'profilePicker'; id: string; value?: string; items: PageProfile[]; manage?: boolean }
  | {
      type: 'submitSummary'
      service: string
      model?: string
      count?: number
      refs?: number
      cost?: 'maybe' | 'none'
    }
  | {
      type: 'imageComposer'
      id: string
      value?: string
      placeholder?: string
      maxLength?: number
      media?: {
        id: string
        items: PageMedia[]
        maxItems: number
        reorderable?: boolean
        add?: string
      }
      options?: { groups: PageOptionGroup[]; note?: string; changed?: string }
      profile?: { id: string; value?: string; items: PageProfile[]; manage?: boolean }
      summary?: {
        service: string
        model?: string
        count?: number
        refs?: number
        cost?: 'maybe' | 'none'
      }
      submit: Omit<PageButton, 'type'>
    }
  | {
      type: 'ideaCards'
      target: string
      title?: string
      items: { id: string; label: string; prompt: string; image?: PageMedia }[]
    }
  | {
      type: 'mediaGrid'
      id: string
      items: (PageMedia & {
        id: string
        day?: string
        batch?: number
        state?: 'ready' | 'thumbnailMissing' | 'originalMissing'
      })[]
      groupBy?: 'day' | 'none'
      open?: string
      next?: string
      space?: { used: number; limit: number }
      spaceActions?: PageButton[]
    }
  | {
      type: 'mediaViewer'
      itemRef: string
      gridId?: string
      info?: boolean
      items: (PageMedia & {
        id: string
        prompt?: string
        meta?: string
        service?: string
        time?: number
        source?: string
        fields?: PageDetailField[]
      })[]
      actions?: PageButton[]
      navigate?: string
    }
  | {
      type: 'batchRow'
      job: string
      prompt: string
      meta?: string
      time?: number
      state: PageJobState
      progress?: number
      refs?: PageMedia[]
      cells: {
        ref?: string
        width: number
        height: number
        state?: PageCellState
        label?: string
      }[]
      reason?: string
      actions?: PageButton[]
    }
  | {
      type: 'progress'
      job: string
      state: PageJobState
      title?: string
      progress?: number
      reason?: string
      actions?: PageButton[]
    }

export type PageValues = Record<string, string | number | boolean | string[]>
export type PageParams = Record<string, string>

export interface PluginPageData {
  body: PageNode[]
  aside?: PageNode[]
  actions?: PageButton[]
  next?: string
}

export interface PluginPageDataRequest {
  page: string
  instance: string
  revision: number
  locale: string
  widthClass: PageWidthClass
  features: string[]
  params: PageParams
  cursor?: string
}

export interface PluginPageActionRequest {
  page: string
  instance: string
  revision: number
  action: string
  values: PageValues
  item?: string
  locale: string
}

export interface PluginPageActionResult {
  refresh?: boolean
  open?: { page: string; params?: PageParams }
  notice?: string
}

export interface PluginPageClosedEvent {
  instance: string
}

/** The still images the user can choose for a plugin, by what each file is and not by its name. */
export type PluginMediaType = 'image/png' | 'image/jpeg' | 'image/webp'

/**
 * An image the user chose for a page. `ref` is a name only the host can use, for this plugin and
 * this page: pass it to a page component or a job. The script never gets the file's path, its name
 * or the image itself.
 */
export interface PluginMediaRef {
  ref: string
  mime: PluginMediaType
  /** The size of the image in bytes. */
  bytes: number
  width: number
  height: number
  /** When the reference ends, in milliseconds since the epoch. */
  expiresAt?: number
}

export interface PluginFilesPickInput {
  /** The types to offer. Left out, all three. */
  accept?: PluginMediaType[]
  /** Whether the user may choose more than one. Left out, one. */
  multiple?: boolean
  /** The most images to choose with `multiple`, 1 to 14. Left out, 14. */
  maxItems?: number
  /** Where to choose from. Today only `system`, the system's own file picker. */
  source?: 'system'
}

export interface PluginFilesPickResult {
  /** Names this choice in the `yuyu.page.result` that ends it. */
  pending: string
}

export type PluginPickFailureCode =
  'unsupported_type' | 'too_large' | 'busy' | 'unavailable' | 'failed'

/**
 * How something the user was asked on a page ended. `declined` is the user closing the picker, and
 * `failed` is the app taking none of the images. A page that closed is told nothing.
 */
export type PluginPageResultEvent = { instance: string; pending: string } & (
  | { outcome: 'accepted'; value: { items: PluginMediaRef[] } }
  | { outcome: 'declined' | 'expired' }
  | { outcome: 'failed'; failureCode: PluginPickFailureCode }
)

export interface PluginMediaRefsInput {
  /** 1 to 14 references. */
  refs: string[]
}

export interface PluginMediaRefsResult {
  /** Those of them the plugin still holds, which may be none. */
  items: PluginMediaRef[]
}

export interface PluginMediaReleaseResult {
  /** How many of them the plugin still held. */
  released: number
}

export interface PluginPagesInvalidateInput {
  page: string
}

export interface PluginPagesInvalidateResult {
  queued: boolean
}

export type YuyuPagesCapability = PluginPageData

export type PluginJobFailureCode =
  | 'address_restricted'
  | 'download_domain_blocked'
  | 'connection_failed'
  | 'timeout'
  | 'too_large'
  | 'service_error'
  | 'parse_failed'
  | 'quota_exceeded'
  | 'cancelled'
  | 'declined'
  | 'expired'
  | 'revoked'
  | 'unavailable'

export type PluginJobOutcome = 'accepted' | 'declined' | 'expired' | 'cancelled'

export interface PluginJobSubmitInput {
  profile: string
  revision: number
  operation: string
  request: Record<string, unknown>
  refs?: string[]
  collection?: string
}

export interface PluginJobSubmitResult {
  job: string
  state: PageJobState
}

export interface PluginJobGetInput {
  job: string
}

export interface PluginJobListInput {
  cursor?: string
  limit?: number
}

export interface PluginJobCancelInput {
  job: string
}

export interface PluginJobCancelResult {
  job: string
  state: PageJobState
  mayHaveBeenCharged?: boolean
}

export interface PluginJobRetryDownloadInput {
  job: string
  index: number
}

export interface PluginJobItem {
  index: number
  state: 'pending' | 'downloading' | 'ready' | 'failed' | 'blocked' | 'missing'
  ref?: string
  width?: number
  height?: number
  mime?: string
  bytes?: number
  errorCode?: PluginJobFailureCode
}

export interface PluginJobErrorEntry {
  index?: number
  code: PluginJobFailureCode
  retryableDownload?: boolean
}

export interface PluginJobSnapshot {
  job: string
  sequence: number
  state: PageJobState
  progress?: number
  items: PluginJobItem[]
  errors: PluginJobErrorEntry[]
  outcome?: PluginJobOutcome
  failureCode?: PluginJobFailureCode
  sent?: boolean
  pollable?: boolean
}

export interface PluginJobListResult {
  jobs: PluginJobSnapshot[]
  next?: string
}

export interface PluginJobChangedEvent {
  job: string
  state: PageJobState
  sequence: number
}
