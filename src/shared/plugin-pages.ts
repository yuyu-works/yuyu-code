// Plugin pages, platform 2. A plugin that declares pages answers with a tree of the host's own
// components; the host checks it, draws it in the app's style and decides what a window may send
// back. No plugin code, markup, style or link reaches a window: a page holds the components and
// semantic choices below, and images by the references the host gave out.

import { looksLikeSecretValue } from './left-out-values'
import { PLUGIN_VIEW_ICONS, type PluginViewIcon, type PluginViewTone } from './plugin-views'

/** The events a page's script answers, and those that tell it what became of a page or a request. */
export const PLUGIN_PAGE_EVENTS = [
  'yuyu.page.data',
  'yuyu.page.action',
  'yuyu.page.closed',
  'yuyu.page.result',
] as const

/** What a script is told of the page that wakes it: `page:` and its id. */
export const PLUGIN_PAGE_TRIGGER = 'page:'

export function pageTrigger(pageId: string): string {
  return `${PLUGIN_PAGE_TRIGGER}${pageId}`
}

/** What one answer may hold. */
export const PLUGIN_PAGE_LIMITS = {
  bytes: 256 * 1024,
  nodes: 300,
  depth: 8,
  formFields: 30,
  thumbnails: 50,
  promptChars: 8_000,
  textChars: 2_000,
  labelChars: 120,
  nameChars: 40,
  options: 50,
  headerActions: 3,
  invalidatesPerSecond: 2,
  /** Pages one window keeps open behind the one it shows, for Back. */
  history: 4,
} as const

/** Below this width of its own a page lays its aside above its body. */
export const PLUGIN_PAGE_NARROW_BELOW = 880
/** How far past the breakpoint a page keeps its class, so a drag at the edge does not flap. */
const WIDTH_SLACK = 16

export const PAGE_WIDTH_CLASSES = ['wide', 'narrow'] as const
export type PageWidthClass = (typeof PAGE_WIDTH_CLASSES)[number]

export function pageWidthClass(width: number, previous?: PageWidthClass): PageWidthClass {
  const edge =
    previous === 'narrow'
      ? PLUGIN_PAGE_NARROW_BELOW + WIDTH_SLACK
      : previous === 'wide'
        ? PLUGIN_PAGE_NARROW_BELOW - WIDTH_SLACK
        : PLUGIN_PAGE_NARROW_BELOW
  return width < edge ? 'narrow' : 'wide'
}

/** The icons a page may name: those of views, and the image ones. */
export const PAGE_ICONS = [...PLUGIN_VIEW_ICONS, 'image', 'images'] as const
export type PageIconName = PluginViewIcon | 'image' | 'images'

export function isPageIcon(value: unknown): value is PageIconName {
  return (PAGE_ICONS as readonly unknown[]).includes(value)
}

/** Icons the app's own entries wear: settings, account, sign-in and approval. */
const RESERVED_ENTRY_ICONS: ReadonlySet<string> = new Set(['settings', 'user', 'lock', 'check'])

/** Whether a sidebar entry, a page or a header action may not wear the icon. */
export function isReservedEntryIcon(name: string): boolean {
  return RESERVED_ENTRY_ICONS.has(name)
}

// Letters of other scripts drawn like Latin ones; enough to stop the plain look-alikes.
const LOOK_ALIKES: Record<string, string> = {
  а: 'a',
  в: 'b',
  е: 'e',
  ё: 'e',
  к: 'k',
  м: 'm',
  н: 'h',
  о: 'o',
  р: 'p',
  с: 'c',
  т: 't',
  у: 'y',
  х: 'x',
  ѕ: 's',
  і: 'i',
  ї: 'i',
  ј: 'j',
  ԁ: 'd',
  ɡ: 'g',
  ո: 'n',
  α: 'a',
  β: 'b',
  ε: 'e',
  ι: 'i',
  κ: 'k',
  ν: 'v',
  ο: 'o',
  ρ: 'p',
  τ: 't',
  υ: 'u',
  χ: 'x',
  ı: 'i',
  '\uabae': 'l',
  '\uabaa': 's',
}

// Names a whole label may not be: the app, its screens and its sidebar pages.
const RESERVED_NAMES = [
  'settings',
  'setting',
  'preferences',
  'yuyu',
  'yuyu code',
  'kettu',
  'overview',
  'artifacts',
  'routines',
  'marketplace',
  'usage',
  'remote desktop',
  'new session',
  '设置',
  '偏好设置',
  '鱼鱼',
  '鱼鱼 code',
  '总览',
  '产物',
  '定时任务',
  '市场',
  '用量',
  '远程桌面',
  '新建会话',
].map((name) => name.replace(/\s+/g, ''))

// Words a label may not hold anywhere: signing in, accounts, approvals and keys.
const RESERVED_WORDS =
  /\b(?:sign\s?in|sign\s?up|log\s?in|login|logon|account|accounts|approve|approval|allow|authori[sz]e|authentication|password|passcode|permission|permissions)\b/
const RESERVED_CJK = /登录|登入|注册|账户|账号|帐户|帐号|批准|允许|授权|权限|密码|登陆|口令|密钥/

function folded(label: string): string {
  return label
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, '')
    .replace(/[^\s\p{L}\p{N}]|[\s\u00a0]+/gu, ' ')
    .replace(/./g, (char) => LOOK_ALIKES[char] ?? char)
    .trim()
}

/**
 * Whether a label passes for the app's own: its settings, account, sign-in or approvals, the app
 * itself or one of its sidebar pages. Checked when a package is installed and when a page is drawn.
 */
export function impersonatesSystem(label: string): boolean {
  const text = folded(label)
  const squashed = text.replace(/\s+/g, '')
  if (RESERVED_NAMES.includes(squashed) || /鱼鱼|yuyu|kettu|设置|偏好/.test(squashed)) return true
  if (/^(?:settings?|preferences)\b/.test(text)) return true
  // A label spelled out a letter at a time reads as one word.
  const spaced = /^(?:\p{L}\s)+\p{L}$/u.test(text) ? squashed : text
  return RESERVED_WORDS.test(spaced) || RESERVED_CJK.test(squashed)
}

/** Limit vertical stacks without counting spacing vowel signs as accents. */
export function hasStackedMarks(text: string): boolean {
  return /\p{Mn}{3}/u.test(text)
}

/** Names beside host controls are short, single-line and distinct from built-in destinations. */
export function entryNameProblem(label: string) {
  if (!label.trim()) return 'empty'
  if (label.length > PLUGIN_PAGE_LIMITS.nameChars) return 'long'
  if (/[\p{Cc}\p{Default_Ignorable_Code_Point}\u2800\u2028\u2029]|\s{2}/u.test(label))
    return 'spacing'
  if (hasStackedMarks(label)) return 'marks'
  return impersonatesSystem(label) ? 'system' : null
}

const TOKEN_SPLIT = /[\s"'`,;()[\]{}<>]+/
const AWS_KEY = /^(?:AKIA|ASIA)[0-9A-Z]{16}$/
const BEARER = /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/i
const LONG_TOKEN = /^[A-Za-z0-9_\-+/=]{32,}$/

/** A long run of mixed letters and digits, which prose and prompts do not have. */
function randomLooking(token: string): boolean {
  if (!LONG_TOKEN.test(token)) return false
  const kinds = [/[a-z]/, /[A-Z]/, /\d/].filter((re) => re.test(token)).length
  return kinds === 3 && new Set(token).size >= 16
}

/**
 * Whether typed text holds what looks like an API key, a token or a private key. A page warns
 * before it is sent: keys belong in the host's protected settings, never in a plugin's page.
 */
export function looksLikeSecretText(text: string): boolean {
  if (!text.trim()) return false
  if (BEARER.test(text) || text.includes('PRIVATE KEY-----')) return true
  return text
    .split(TOKEN_SPLIT)
    .some(
      (token) =>
        token.length >= 16 &&
        (looksLikeSecretValue(token) || AWS_KEY.test(token) || randomLooking(token)),
    )
}

// ---- The tree a script answers ----

export type PageTone = PluginViewTone

export interface PageButton {
  type: 'button'
  action: string
  label: string
  variant?: 'primary' | 'secondary' | 'quiet' | 'danger'
  icon?: PageIconName
  disabled?: boolean
  /** Short note beside the button, such as a warning before a paid rerun. */
  hint?: string
  /** Marks a button whose action may incur a new charge, shown in the warning color. */
  cost?: 'maybe'
}

export interface PageText {
  type: 'text'
  text: string
  tone?: 'default' | 'muted'
  size?: 'body' | 'small' | 'title'
}

export interface PageIcon {
  type: 'icon'
  name: PageIconName
}

export interface PageBadge {
  type: 'badge'
  text: string
  tone?: PageTone
}

export interface PageEmpty {
  type: 'empty'
  icon?: PageIconName
  title: string
  description?: string
  action?: PageButton
}

export interface PageError {
  type: 'error'
  title: string
  description?: string
  action?: PageButton
}

export interface PageSkeleton {
  type: 'skeleton'
  lines?: number
  /** Blocks of this width and height ratio instead of lines. */
  ratio?: [number, number]
  count?: number
}

export interface PageSection {
  type: 'section'
  title?: string
  description?: string
  children: PageNode[]
}

export interface PageStack {
  type: 'stack'
  direction?: 'row' | 'column'
  gap?: 'sm' | 'md' | 'lg'
  align?: 'start' | 'center' | 'end' | 'between'
  wrap?: boolean
  children: PageNode[]
}

export interface PageToolbar {
  type: 'toolbar'
  children: PageNode[]
}

export interface PageTabs {
  type: 'tabs'
  id: string
  value: string
  /** Sent with the chosen tab as the field's value. */
  action: string
  items: { value: string; label: string }[]
}

/** Fields drawn as the rows of a settings card. */
export interface PageForm {
  type: 'form'
  children: PageNode[]
  submit?: PageButton
}

/** One labelled row in a form or detail card, holding plain text or inline controls. */
export interface PageFieldRow {
  type: 'fieldRow'
  label: string
  description?: string
  value?: string
  children?: PageNode[]
}

export interface PageListItem {
  id: string
  title: string
  subtitle?: string
  icon?: PageIconName
  badge?: Omit<PageBadge, 'type'>
  end?: string
  /** Action sent with this item's id when chosen. */
  action?: string
}

export interface PageList {
  type: 'list'
  items: PageListItem[]
  empty?: Omit<PageEmpty, 'type'>
}

export interface PageDetailField {
  label: string
  value: string
  mono?: boolean
}

export interface PageDetail {
  type: 'detail'
  title?: string
  subtitle?: string
  icon?: PageIconName
  badges?: Omit<PageBadge, 'type'>[]
  fields?: PageDetailField[]
  /** Plain text shown below the fields; never HTML. */
  text?: string
  actions?: PageButton[]
}

export interface PageMenuItem {
  action: string
  label: string
  icon?: PageIconName
  danger?: boolean
  disabled?: boolean
  description?: string
}

export interface PageMenu {
  type: 'menu'
  label: string
  icon?: PageIconName
  items: PageMenuItem[]
}

/**
 * An ordinary dialog the plugin opens from a button. The host pins the plugin's name and source at
 * its top and keeps it apart from the app's consent and protected dialogs.
 */
export interface PageDialog {
  type: 'dialog'
  id: string
  trigger: Omit<PageButton, 'type'>
  title: string
  description?: string
  children?: PageNode[]
  actions?: PageButton[]
}

export interface PageTextInput {
  type: 'textInput'
  id: string
  label?: string
  description?: string
  value?: string
  placeholder?: string
  maxLength?: number
}

export interface PageTextArea {
  type: 'textArea'
  id: string
  label?: string
  description?: string
  value?: string
  placeholder?: string
  maxLength?: number
  rows?: number
}

export interface PageNumberField {
  type: 'numberField'
  id: string
  label?: string
  description?: string
  value?: number
  min?: number
  max?: number
  step?: number
}

export interface PageOption {
  value: string
  label: string
  /** A second line, such as `2:3` under a shape. */
  hint?: string
  disabled?: boolean
  /** Why a disabled option cannot be chosen. */
  reason?: string
  /** For a shape: its width and height. */
  ratio?: [number, number]
  /** For a picture choice: an image the host gave out. */
  image?: PageMedia
}

export interface PageSelect {
  type: 'select'
  id: string
  label?: string
  description?: string
  value?: string
  options: PageOption[]
}

export interface PageSwitch {
  type: 'switch'
  id: string
  label: string
  description?: string
  value?: boolean
}

export interface PageSegmented {
  type: 'segmented'
  id: string
  label?: string
  description?: string
  value?: string
  options: PageOption[]
}

/** An image by the reference the host gave out, with its size for its place before it loads. */
export interface PageMedia {
  ref: string
  width: number
  height: number
  alt?: string
}

export interface PageMediaPicker {
  type: 'mediaPicker'
  id: string
  items: PageMedia[]
  maxItems: number
  reorderable?: boolean
  /** The action of Add, which the host answers with its own picker in a later version. */
  add?: string
}

export interface PageOptionGroup {
  id: string
  label: string
  /** Shapes for aspect ratios, pictures for styles, segments otherwise. */
  kind?: 'segmented' | 'shape' | 'picture'
  value?: string
  options: PageOption[]
  note?: string
}

export interface PageOptionsPopover {
  type: 'optionsPopover'
  groups: PageOptionGroup[]
  /** One line at the foot, such as which service runs it. */
  note?: string
  /** One line at the top, such as what a change of service took away. */
  changed?: string
}

export interface PageProfile {
  id: string
  label: string
  model?: string
  available: boolean
  /** Why it cannot be used now. */
  reason?: string
  isDefault?: boolean
}

export interface PageProfilePicker {
  type: 'profilePicker'
  id: string
  value?: string
  items: PageProfile[]
  /** Shows Manage services, which opens the host's own settings of the plugin, never the page's. */
  manage?: boolean
}

export interface PageSubmitSummary {
  type: 'submitSummary'
  service: string
  model?: string
  count?: number
  refs?: number
  /** Whether the run may cost money; the host writes it in the warning color. */
  cost?: 'maybe' | 'none'
}

/** The composer of the flow layout: prompt, references, options, service and the run button. */
export interface PageImageComposer {
  type: 'imageComposer'
  /** The prompt's field. */
  id: string
  value?: string
  placeholder?: string
  maxLength?: number
  media?: Omit<PageMediaPicker, 'type'>
  options?: Omit<PageOptionsPopover, 'type'>
  profile?: Omit<PageProfilePicker, 'type'>
  summary?: Omit<PageSubmitSummary, 'type'>
  submit: Omit<PageButton, 'type'>
}

export interface PageIdea {
  id: string
  label: string
  prompt: string
  image?: PageMedia
}

/** Examples whose prompt a click fills into the composer's field, sending nothing. */
export interface PageIdeaCards {
  type: 'ideaCards'
  /** The prompt field a click fills. */
  target: string
  title?: string
  items: PageIdea[]
}

export interface PageGridItem extends PageMedia {
  id: string
  /** The day it belongs to, `YYYY-MM-DD`, for `groupBy: 'day'`. */
  day?: string
  /** Images of its batch. */
  batch?: number
  state?: 'ready' | 'thumbnailMissing' | 'originalMissing'
}

export interface PageMediaGrid {
  type: 'mediaGrid'
  id: string
  items: PageGridItem[]
  groupBy?: 'day' | 'none'
  /** Sent with the item's id when one is opened. */
  open?: string
  /** Sent when the user asks for more. */
  next?: string
  /** Used and allowed bytes, shown once it nears the limit. */
  space?: { used: number; limit: number }
  /** Actions on the space banner when nearing the limit, such as export or cleanup. */
  spaceActions?: PageButton[]
}

export interface PageMediaViewerItem extends PageMedia {
  id: string
  prompt?: string
  meta?: string
  service?: string
  /** Epoch milliseconds when created. */
  time?: number
  source?: string
  fields?: PageDetailField[]
}

export interface PageMediaViewer {
  type: 'mediaViewer'
  itemRef: string
  gridId?: string
  info?: boolean
  items: PageMediaViewerItem[]
  /** Actions on the shown image, sent with its item id. */
  actions?: PageButton[]
  /** Optional action sent when stepping past the loaded items. */
  navigate?: string
}

export const PAGE_JOB_STATES = [
  'awaitingConsent',
  'declined',
  'expired',
  'queued',
  'submitting',
  'running',
  'downloading',
  'succeeded',
  'partial',
  'failed',
  'cancelled',
  'unknown',
] as const
export type PageJobState = (typeof PAGE_JOB_STATES)[number]

export const PAGE_CELL_STATES = [
  'waiting',
  'queued',
  'running',
  'ready',
  'failed',
  'blocked',
  'stopped',
  'missing',
  'unknown',
] as const
export type PageCellState = (typeof PAGE_CELL_STATES)[number]

export interface PageBatchCell {
  ref?: string
  width: number
  height: number
  state?: PageCellState
  /** A short reason under a cell that has no image. */
  label?: string
}

/** One batch of a job: its prompt, parameters, state and images. */
export interface PageBatchRow {
  type: 'batchRow'
  job: string
  prompt: string
  /** One line of parameters, such as `2:3 · 4 images · HD`. */
  meta?: string
  /** When it started, in epoch milliseconds. */
  time?: number
  state: PageJobState
  /** 0 to 100, only when the service reports it. */
  progress?: number
  refs?: PageMedia[]
  cells: PageBatchCell[]
  /** Why it failed or stopped, on its title line. */
  reason?: string
  actions?: PageButton[]
}

/** A job as a card: its state, progress and actions. */
export interface PageProgress {
  type: 'progress'
  job: string
  state: PageJobState
  title?: string
  progress?: number
  reason?: string
  actions?: PageButton[]
}

export type PageNode =
  | PageText
  | PageIcon
  | PageBadge
  | PageButton
  | PageEmpty
  | PageError
  | PageSkeleton
  | PageSection
  | PageStack
  | PageToolbar
  | PageTabs
  | PageForm
  | PageFieldRow
  | PageList
  | PageDetail
  | PageMenu
  | PageDialog
  | PageTextInput
  | PageTextArea
  | PageNumberField
  | PageSelect
  | PageSwitch
  | PageSegmented
  | PageMediaPicker
  | PageOptionsPopover
  | PageProfilePicker
  | PageSubmitSummary
  | PageImageComposer
  | PageIdeaCards
  | PageMediaGrid
  | PageMediaViewer
  | PageBatchRow
  | PageProgress

export type PageNodeType = PageNode['type']

/** Every component this host draws, which a page request lists as `features`. */
export const PLUGIN_PAGE_COMPONENTS = [
  'text',
  'icon',
  'badge',
  'button',
  'empty',
  'error',
  'skeleton',
  'section',
  'stack',
  'toolbar',
  'tabs',
  'form',
  'fieldRow',
  'list',
  'detail',
  'menu',
  'dialog',
  'textInput',
  'textArea',
  'numberField',
  'select',
  'switch',
  'segmented',
  'mediaPicker',
  'optionsPopover',
  'profilePicker',
  'submitSummary',
  'imageComposer',
  'ideaCards',
  'mediaGrid',
  'mediaViewer',
  'batchRow',
  'progress',
] as const satisfies readonly PageNodeType[]

/** What a script answers for a page. */
export interface PluginPageData {
  body: PageNode[]
  /** The form column: beside the body when wide, above it when narrow. */
  aside?: PageNode[]
  /** Buttons at the end of the page's header, after the plugin's name and Manage. */
  actions?: PageButton[]
  /** A cursor the next read passes back, for a page that loads more. */
  next?: string
}

/**
 * Only submit buttons, dialog actions and tabs send values. Layout nodes pass their
 * enclosing form through, but an inner form, composer or dialog starts its own scope.
 * Both ends derive this map from the same checked tree.
 */
export function pageActionFields(data: PluginPageData): Map<string, string[]> {
  const actions = new Map<string, string[]>()
  function bind(button: Omit<PageButton, 'type'> | undefined, fields: string[]) {
    if (button && !button.disabled) actions.set(button.action, fields)
  }
  function visit(nodes: PageNode[], fields: string[]) {
    for (const node of nodes) {
      switch (node.type) {
        case 'section':
        case 'stack':
        case 'toolbar':
        case 'fieldRow':
          if (node.children) visit(node.children, fields)
          break
        case 'form':
        case 'dialog': {
          const own: string[] = []
          if (node.children) visit(node.children, own)
          if (node.type === 'form') bind(node.submit, own)
          else for (const button of node.actions ?? []) bind(button, own)
          break
        }
        case 'imageComposer': {
          const own = [node.id]
          if (node.media) own.push(node.media.id)
          if (node.profile) own.push(node.profile.id)
          for (const group of node.options?.groups ?? []) own.push(group.id)
          bind(node.submit, own)
          break
        }
        case 'tabs':
          actions.set(node.action, [node.id])
          break
        case 'optionsPopover':
          for (const group of node.groups) fields.push(group.id)
          break
        case 'textInput':
        case 'textArea':
        case 'numberField':
        case 'select':
        case 'segmented':
        case 'switch':
        case 'mediaPicker':
        case 'profilePicker':
          fields.push(node.id)
          break
      }
    }
  }
  visit(data.body, [])
  if (data.aside) visit(data.aside, [])
  return actions
}

/** What a window sends of its fields: text, numbers, switches, choices and ordered images. */
export type PageValues = Record<string, string | number | boolean | string[]>

/** The parameters a page is opened with, as a view's. */
export type PageParams = Record<string, string>

/** What a script is asked on `yuyu.page.data`. */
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

/** What a script is asked on `yuyu.page.action`. */
export interface PluginPageActionRequest {
  page: string
  instance: string
  revision: number
  action: string
  values: PageValues
  item?: string
  locale: string
}

/** What an action may answer: read the page again, open another of the plugin's pages, a notice. */
export interface PluginPageActionResult {
  refresh?: boolean
  open?: { page: string; params?: PageParams }
  notice?: string
}

/**
 * Why a page did not come out, beyond a view's reasons: `gone` the instance is not this window's
 * or the plugin changed under it, `stale` a newer read or action overtook this one.
 */
export interface PluginPageError {
  code:
    | 'not_found'
    | 'disabled'
    | 'crashed'
    | 'timeout'
    | 'unavailable'
    | 'failed'
    | 'invalid'
    | 'gone'
    | 'stale'
  detail?: string
}

export type PluginPageResult =
  { ok: true; data: PluginPageData } | { ok: false; error: PluginPageError }

export interface PluginPageReply {
  instance: string
  revision: number
  result: PluginPageResult
}

export interface PluginPageActionReply {
  result: { ok: true; value: PluginPageActionResult } | { ok: false; error: PluginPageError }
}
