// What a script answers for a page, checked before any window sees it. The answer is rebuilt from
// the fields this host knows, so a field it does not know never reaches a window; a field that
// would style, link, mask or script the page is refused with its path, as is a name of the app's
// own. The check also records what the page may send back: its enabled actions, its items and
// the fields it drew, with the values each may take.

import { MEDIA_LIMITS } from '@shared/plugin-media'
import { PRODUCT_NAME } from '@shared/yuyu/brand-text'
import {
  hasStackedMarks,
  impersonatesSystem,
  isPageIcon,
  isReservedEntryIcon,
  PAGE_CELL_STATES,
  PAGE_JOB_STATES,
  pageActionFields,
  PLUGIN_PAGE_LIMITS as LIMITS,
  type PageBadge,
  type PageBatchCell,
  type PageButton,
  type PageDetailField,
  type PageEmpty,
  type PageGridItem,
  type PageIconName,
  type PageIdea,
  type PageImageComposer,
  type PageListItem,
  type PageMedia,
  type PageMediaPicker,
  type PageMediaViewerItem,
  type PageMenuItem,
  type PageNode,
  type PageOption,
  type PageOptionGroup,
  type PageOptionsPopover,
  type PageParams,
  type PageProfile,
  type PageProfilePicker,
  type PageSubmitSummary,
  type PageValues,
  type PluginPageActionResult,
  type PluginPageData,
} from '@shared/plugin-pages'
import {
  PLUGIN_BLOCK_ID,
  PLUGIN_CHARTS,
  PLUGIN_CHART_SIZES,
  PLUGIN_PAGE_LIMITS as VIEW_PAGE_LIMITS,
  PLUGIN_VALUE_FORMATS,
  type PluginChart,
  type PluginChartBlock,
  type PluginChartSeries,
  type PluginImageBlock,
  type PluginListBlock,
  type PluginPageBlock,
  type PluginStat,
  type PluginTableAsk,
  type PluginTableAsks,
  type PluginTableBlock,
  type PluginTableCell,
  type PluginTableColumn,
  type PluginTablePaging,
  type PluginTableRow,
  type PluginValue,
  type PluginValueFormat,
  type PluginValueStyle,
} from '@shared/plugin-page'
import {
  PLUGIN_ACTION_ID,
  PLUGIN_FIELD_KEY,
  PLUGIN_VIEW_LIMITS,
  PLUGIN_VIEW_LIMITS as VIEW_LIMITS,
  PLUGIN_VIEW_PARAM_KEY,
  PLUGIN_VIEW_TONES,
  type PluginPageContent,
  type PluginViewAction,
} from '@shared/plugin-views'
import {
  array,
  bad as viewBad,
  common,
  icon as viewIcon,
  LAST_MOMENT,
  optionalFlag,
  optionalNumber,
  optionalText as viewOptionalText,
  optionalTime,
  parseActions,
  parseBadges,
  parseEmpty,
  parseFormParts,
  parseGroups,
  parseProgress,
  parseRows,
  record,
  requiredText,
  rowId,
  set,
  tone,
  ViewDataError,
  type Raw as ViewRaw,
  type ViewCheck,
} from './view-data'

/** A shape a page may not have; its message names the field. */
export class PageDataError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PageDataError'
  }
}

export type FieldSpec =
  | { kind: 'text'; max: number }
  | { kind: 'number'; min: number; max: number }
  | { kind: 'choice'; values: ReadonlySet<string> }
  | { kind: 'bool' }
  | { kind: 'refs'; refs: ReadonlySet<string>; max: number }

/** What a drawn page may send back. */
export interface PageSchema {
  fields: Record<string, FieldSpec>
  /** The actions of enabled buttons and of the components that send one. */
  actions: Set<string>
  actionFields: ReadonlyMap<string, readonly string[]>
  /** The ids of the grid items and jobs an action may name. */
  items: Set<string>
}

export interface ParsedYuyuPage {
  data: PluginPageData
  schema: PageSchema
}

type Raw = Record<string, unknown>

// Keys that would style, place, link, mark up or mask what a page draws. None is ever taken.
const FORBIDDEN = new Set(
  [
    'style',
    'className',
    'class',
    'css',
    'html',
    'innerHTML',
    'markup',
    'svg',
    'href',
    'src',
    'url',
    'link',
    'font',
    'fontFamily',
    'color',
    'background',
    'x',
    'y',
    'top',
    'left',
    'right',
    'bottom',
    'position',
    'zIndex',
    'password',
    'secure',
    'masked',
    'secret',
    'sensitive',
    'autocomplete',
    'autoComplete',
    'inputType',
  ].map((key) => key.toLowerCase()),
)

const ITEM_ID = /^[A-Za-z0-9_.:-]{1,128}$/
// The references the host gives out: a short kind, then random characters. Never a URL.
const MEDIA_REF = /^[a-z]{2,8}_[A-Za-z0-9_-]{8,128}$/
// Controls and direction overrides that would hide or reorder what a label shows.
const UNPRINTABLE_LINE = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u
const UNPRINTABLE_TEXT = /(?![\t\n])[\p{Cc}\u202a-\u202e\u2066-\u2069]/u

function bad(path: string, what: string): never {
  throw new PageDataError(`${path} ${what}`)
}

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function at(path: string, key: string | number): string {
  return typeof key === 'number' ? `${path}[${key}]` : path === '' ? key : `${path}.${key}`
}

function object(value: unknown, path: string): Raw {
  if (!isRecord(value)) return bad(path, 'must be an object')
  for (const key of Object.keys(value)) {
    if (FORBIDDEN.has(key.toLowerCase())) bad(at(path, key.slice(0, 40)), 'is not allowed')
  }
  return value
}

function list(value: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(value)) return bad(path, 'must be a list')
  if (value.length > max) return bad(path, `holds more than ${max}`)
  return value
}

function text(value: unknown, path: string, max: number, lines = false): string {
  if (typeof value !== 'string') return bad(path, 'must be a string')
  if ((lines ? UNPRINTABLE_TEXT : UNPRINTABLE_LINE).test(value))
    bad(path, 'has a control character')
  if (hasStackedMarks(value)) bad(path, 'has too many stacked marks')
  return value.slice(0, max)
}

function optionalText(o: Raw, key: string, path: string, max: number, lines = false) {
  return o[key] === undefined ? undefined : text(o[key], at(path, key), max, lines)
}

/** A name the app's own screens and actions use is not a plugin's. */
function name(value: unknown, path: string): string {
  const label = text(value, path, LIMITS.labelChars)
  if (!label.trim()) bad(path, 'is empty')
  if (impersonatesSystem(label)) bad(path, 'passes for the app')
  return label
}

function optionalName(o: Raw, key: string, path: string) {
  return o[key] === undefined ? undefined : name(o[key], at(path, key))
}

function member<T extends string>(value: unknown, choices: readonly T[], path: string): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) return bad(path, 'is not known')
  return value as T
}

function optionalMember<T extends string>(
  o: Raw,
  key: string,
  choices: readonly T[],
  path: string,
) {
  return o[key] === undefined ? undefined : member(o[key], choices, at(path, key))
}

function bool(o: Raw, key: string, path: string): boolean | undefined {
  const value = o[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') return bad(at(path, key), 'must be true or false')
  return value
}

function integer(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    return bad(path, `must be a whole number from ${min} to ${max}`)
  return value
}

function optionalInteger(o: Raw, key: string, path: string, min: number, max: number) {
  return o[key] === undefined ? undefined : integer(o[key], at(path, key), min, max)
}

function finite(o: Raw, key: string, path: string): number | undefined {
  const value = o[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value))
    return bad(at(path, key), 'must be a number')
  return value
}

function pattern(value: unknown, path: string, re: RegExp): string {
  if (typeof value !== 'string' || !re.test(value)) return bad(path, 'is not an id')
  return value
}

function icon(o: Raw, path: string, header = false): { icon?: PageIconName } {
  const value = o.icon
  if (value === undefined) return {}
  if (!isPageIcon(value)) return bad(at(path, 'icon'), 'is not known')
  if (header && isReservedEntryIcon(value)) bad(at(path, 'icon'), 'passes for the app')
  return { icon: value }
}

function defined<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) {
    if (value[key] === undefined) delete value[key]
  }
  return value
}

class Reader {
  readonly schema: PageSchema = {
    fields: {},
    actions: new Set(),
    items: new Set(),
    actionFields: new Map(),
  }
  readonly repeatedActions = new Set<string>()
  private nodes = 0
  private thumbnails = 0

  private field(id: unknown, path: string, spec: FieldSpec): string {
    const key = pattern(id, path, PLUGIN_FIELD_KEY)
    if (Object.hasOwn(this.schema.fields, key)) bad(path, `names the field ${key} twice`)
    if (Object.keys(this.schema.fields).length >= LIMITS.formFields)
      bad(path, `is past ${LIMITS.formFields} fields`)
    this.schema.fields[key] = spec
    return key
  }

  private action(value: unknown, path: string, enabled = true): string {
    const id = pattern(value, path, PLUGIN_ACTION_ID)
    if (enabled) {
      if (this.schema.actions.has(id)) this.repeatedActions.add(id)
      this.schema.actions.add(id)
    }
    return id
  }

  private optionalAction(o: Raw, key: string, path: string) {
    return o[key] === undefined ? undefined : this.action(o[key], at(path, key))
  }

  private item(value: unknown, path: string): string {
    const id = pattern(value, path, ITEM_ID)
    this.schema.items.add(id)
    return id
  }

  media(value: unknown, path: string): PageMedia {
    const o = object(value, path)
    if (++this.thumbnails > LIMITS.thumbnails) bad(path, `is past ${LIMITS.thumbnails} images`)
    return defined({
      ref: pattern(o.ref, at(path, 'ref'), MEDIA_REF),
      width: integer(o.width, at(path, 'width'), 1, MEDIA_LIMITS.edge),
      height: integer(o.height, at(path, 'height'), 1, MEDIA_LIMITS.edge),
      alt: optionalText(o, 'alt', path, LIMITS.labelChars),
    })
  }

  button(value: unknown, path: string, header = false): PageButton {
    const o = object(value, path)
    const disabled = bool(o, 'disabled', path)
    return defined({
      type: 'button' as const,
      action: this.action(o.action, at(path, 'action'), disabled !== true),
      label: name(o.label, at(path, 'label')),
      variant: optionalMember(o, 'variant', ['primary', 'secondary', 'quiet', 'danger'], path),
      ...icon(o, path, header),
      disabled,
      hint: optionalText(o, 'hint', path, LIMITS.labelChars),
      cost: optionalMember(o, 'cost', ['maybe'], path),
    })
  }

  private badge(value: unknown, path: string): Omit<PageBadge, 'type'> {
    const o = object(value, path)
    return defined({
      text: text(o.text, at(path, 'text'), PLUGIN_VIEW_LIMITS.badgeText),
      tone: optionalMember(o, 'tone', PLUGIN_VIEW_TONES, path),
    })
  }

  private detailField(value: unknown, path: string): PageDetailField {
    const o = object(value, path)
    return defined({
      label: text(o.label, at(path, 'label'), PLUGIN_VIEW_LIMITS.fieldLabel),
      value: text(o.value, at(path, 'value'), PLUGIN_VIEW_LIMITS.fieldValue),
      mono: bool(o, 'mono', path),
    })
  }

  private emptyBody(o: Raw, path: string): Omit<PageEmpty, 'type'> {
    return defined({
      ...icon(o, path),
      title: name(o.title, at(path, 'title')),
      description: optionalText(o, 'description', path, PLUGIN_VIEW_LIMITS.emptyDescription),
      action: o.action === undefined ? undefined : this.button(o.action, at(path, 'action')),
    })
  }

  private listItem(value: unknown, path: string): PageListItem {
    const o = object(value, path)
    return defined({
      id: this.item(o.id, at(path, 'id')),
      title: text(o.title, at(path, 'title'), PLUGIN_VIEW_LIMITS.title),
      subtitle: optionalText(o, 'subtitle', path, PLUGIN_VIEW_LIMITS.subtitle),
      ...icon(o, path),
      badge: o.badge === undefined ? undefined : this.badge(o.badge, at(path, 'badge')),
      end: optionalText(o, 'end', path, PLUGIN_VIEW_LIMITS.end),
      action: this.optionalAction(o, 'action', path),
    })
  }

  private menuItem(value: unknown, path: string): PageMenuItem {
    const o = object(value, path)
    const disabled = bool(o, 'disabled', path)
    return defined({
      action: this.action(o.action, at(path, 'action'), disabled !== true),
      label: name(o.label, at(path, 'label')),
      ...icon(o, path),
      danger: bool(o, 'danger', path),
      disabled,
      description: optionalText(o, 'description', path, PLUGIN_VIEW_LIMITS.actionDescription),
    })
  }

  private viewerItem(value: unknown, path: string): PageMediaViewerItem {
    const o = object(value, path)
    return defined({
      id: this.item(o.id, at(path, 'id')),
      ...this.media(o, path),
      prompt: optionalText(o, 'prompt', path, LIMITS.promptChars, true),
      meta: optionalText(o, 'meta', path, LIMITS.labelChars),
      service: optionalText(o, 'service', path, LIMITS.labelChars),
      time: finite(o, 'time', path),
      source: optionalText(o, 'source', path, LIMITS.labelChars),
      fields:
        o.fields === undefined
          ? undefined
          : list(o.fields, at(path, 'fields'), 16).map((entry, i) =>
              this.detailField(entry, at(at(path, 'fields'), i)),
            ),
    })
  }

  private option(value: unknown, path: string): PageOption {
    const o = object(value, path)
    let ratio: [number, number] | undefined
    if (o.ratio !== undefined) {
      const pair = list(o.ratio, at(path, 'ratio'), 2)
      if (pair.length !== 2) bad(at(path, 'ratio'), 'must be a width and a height')
      ratio = [
        integer(pair[0], at(path, 'ratio'), 1, 64),
        integer(pair[1], at(path, 'ratio'), 1, 64),
      ]
    }
    return defined({
      value: text(o.value, at(path, 'value'), PLUGIN_VIEW_LIMITS.optionValue),
      label: text(o.label, at(path, 'label'), LIMITS.labelChars),
      hint: optionalText(o, 'hint', path, LIMITS.labelChars),
      disabled: bool(o, 'disabled', path),
      reason: optionalText(o, 'reason', path, PLUGIN_VIEW_LIMITS.formDescription),
      ratio,
      image: o.image === undefined ? undefined : this.media(o.image, at(path, 'image')),
    })
  }

  private choices(o: Raw, path: string): PageOption[] {
    const options = list(o.options, at(path, 'options'), LIMITS.options).map((entry, i) =>
      this.option(entry, at(at(path, 'options'), i)),
    )
    if (new Set(options.map((option) => option.value)).size !== options.length)
      bad(at(path, 'options'), 'repeats a value')
    return options
  }

  private choiceSpec(options: PageOption[]): FieldSpec {
    return {
      kind: 'choice',
      values: new Set(options.filter((o) => !o.disabled).map((o) => o.value)),
    }
  }

  private picker(o: Raw, path: string): Omit<PageMediaPicker, 'type'> {
    const maxItems = integer(o.maxItems, at(path, 'maxItems'), 1, MEDIA_LIMITS.items)
    const items = list(o.items, at(path, 'items'), MEDIA_LIMITS.items).map((entry, i) =>
      this.media(entry, at(at(path, 'items'), i)),
    )
    const id = this.field(o.id, at(path, 'id'), {
      kind: 'refs',
      refs: new Set(items.map((item) => item.ref)),
      max: maxItems,
    })
    return defined({
      id,
      items,
      maxItems,
      reorderable: bool(o, 'reorderable', path),
      add: this.optionalAction(o, 'add', path),
    })
  }

  private group(value: unknown, path: string): PageOptionGroup {
    const o = object(value, path)
    const options = this.choices(o, path)
    return defined({
      id: this.field(o.id, at(path, 'id'), this.choiceSpec(options)),
      label: text(o.label, at(path, 'label'), LIMITS.labelChars),
      kind: optionalMember(o, 'kind', ['segmented', 'shape', 'picture'], path),
      value: optionalText(o, 'value', path, PLUGIN_VIEW_LIMITS.optionValue),
      options,
      note: optionalText(o, 'note', path, PLUGIN_VIEW_LIMITS.formDescription),
    })
  }

  private popover(o: Raw, path: string): Omit<PageOptionsPopover, 'type'> {
    return defined({
      groups: list(o.groups, at(path, 'groups'), 8).map((entry, i) =>
        this.group(entry, at(at(path, 'groups'), i)),
      ),
      note: optionalText(o, 'note', path, PLUGIN_VIEW_LIMITS.formDescription),
      changed: optionalText(o, 'changed', path, PLUGIN_VIEW_LIMITS.formDescription),
    })
  }

  private profile(value: unknown, path: string): PageProfile {
    const o = object(value, path)
    const available = bool(o, 'available', path)
    if (available === undefined) bad(at(path, 'available'), 'must be true or false')
    return defined({
      id: pattern(o.id, at(path, 'id'), ITEM_ID),
      label: text(o.label, at(path, 'label'), LIMITS.labelChars),
      model: optionalText(o, 'model', path, LIMITS.labelChars),
      available,
      reason: optionalText(o, 'reason', path, PLUGIN_VIEW_LIMITS.formDescription),
      isDefault: bool(o, 'isDefault', path),
    })
  }

  private profiles(o: Raw, path: string): Omit<PageProfilePicker, 'type'> {
    const items = list(o.items, at(path, 'items'), 32).map((entry, i) =>
      this.profile(entry, at(at(path, 'items'), i)),
    )
    return defined({
      id: this.field(o.id, at(path, 'id'), {
        kind: 'choice',
        values: new Set(items.filter((item) => item.available).map((item) => item.id)),
      }),
      value: optionalText(o, 'value', path, 128),
      items,
      manage: bool(o, 'manage', path),
    })
  }

  private summary(o: Raw, path: string): Omit<PageSubmitSummary, 'type'> {
    return defined({
      service: text(o.service, at(path, 'service'), LIMITS.labelChars),
      model: optionalText(o, 'model', path, LIMITS.labelChars),
      count: optionalInteger(o, 'count', path, 0, 100),
      refs: optionalInteger(o, 'refs', path, 0, MEDIA_LIMITS.items),
      cost: optionalMember(o, 'cost', ['maybe', 'none'], path),
    })
  }

  private composer(o: Raw, path: string): PageImageComposer {
    const maxLength =
      optionalInteger(o, 'maxLength', path, 1, LIMITS.promptChars) ?? LIMITS.promptChars
    const id = this.field(o.id, at(path, 'id'), { kind: 'text', max: maxLength })
    const button = this.button(o.submit, at(path, 'submit'))
    const submit: Omit<PageButton, 'type'> = defined({
      action: button.action,
      label: button.label,
      variant: button.variant,
      icon: button.icon,
      disabled: button.disabled,
      hint: button.hint,
      cost: button.cost,
    })
    return defined({
      type: 'imageComposer' as const,
      id,
      value: optionalText(o, 'value', path, maxLength, true),
      placeholder: optionalText(o, 'placeholder', path, PLUGIN_VIEW_LIMITS.placeholder),
      maxLength,
      media:
        o.media === undefined
          ? undefined
          : this.picker(object(o.media, at(path, 'media')), at(path, 'media')),
      options:
        o.options === undefined
          ? undefined
          : this.popover(object(o.options, at(path, 'options')), at(path, 'options')),
      profile:
        o.profile === undefined
          ? undefined
          : this.profiles(object(o.profile, at(path, 'profile')), at(path, 'profile')),
      summary:
        o.summary === undefined
          ? undefined
          : this.summary(object(o.summary, at(path, 'summary')), at(path, 'summary')),
      submit,
    })
  }

  private idea(value: unknown, path: string): PageIdea {
    const o = object(value, path)
    return defined({
      id: pattern(o.id, at(path, 'id'), ITEM_ID),
      label: text(o.label, at(path, 'label'), LIMITS.labelChars),
      prompt: text(o.prompt, at(path, 'prompt'), LIMITS.promptChars, true),
      image: o.image === undefined ? undefined : this.media(o.image, at(path, 'image')),
    })
  }

  private gridItem(value: unknown, path: string): PageGridItem {
    const o = object(value, path)
    const day = o.day === undefined ? undefined : text(o.day, at(path, 'day'), 10)
    if (day !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(day)) bad(at(path, 'day'), 'is not a day')
    return defined({
      id: this.item(o.id, at(path, 'id')),
      ...this.media(o, path),
      day,
      batch: optionalInteger(o, 'batch', path, 1, 100),
      state: optionalMember(o, 'state', ['ready', 'thumbnailMissing', 'originalMissing'], path),
    })
  }

  private cell(value: unknown, path: string): PageBatchCell {
    const o = object(value, path)
    if (o.ref !== undefined) this.thumbnails++
    if (this.thumbnails > LIMITS.thumbnails) bad(path, `is past ${LIMITS.thumbnails} images`)
    return defined({
      ref: o.ref === undefined ? undefined : pattern(o.ref, at(path, 'ref'), MEDIA_REF),
      width: integer(o.width, at(path, 'width'), 1, MEDIA_LIMITS.edge),
      height: integer(o.height, at(path, 'height'), 1, MEDIA_LIMITS.edge),
      state: optionalMember(o, 'state', PAGE_CELL_STATES, path),
      label: optionalText(o, 'label', path, LIMITS.labelChars),
    })
  }

  private buttons(o: Raw, key: string, path: string, max: number): PageButton[] | undefined {
    if (o[key] === undefined) return undefined
    return list(o[key], at(path, key), max).map((entry, i) =>
      this.button(entry, at(at(path, key), i)),
    )
  }

  private children(o: Raw, path: string, depth: number): PageNode[] {
    return this.nodesOf(o.children, at(path, 'children'), depth + 1)
  }

  nodesOf(value: unknown, path: string, depth: number): PageNode[] {
    if (depth > LIMITS.depth) bad(path, `is more than ${LIMITS.depth} deep`)
    if (Array.isArray(value) && this.nodes + value.length > LIMITS.nodes)
      bad(path, `is past ${LIMITS.nodes} nodes`)
    return list(value, path, LIMITS.nodes).map((entry, i) => this.node(entry, at(path, i), depth))
  }

  node(value: unknown, path: string, depth: number): PageNode {
    if (++this.nodes > LIMITS.nodes) bad(path, `is past ${LIMITS.nodes} nodes`)
    const o = object(value, path)
    const type = o.type
    switch (type) {
      case 'text':
        return defined({
          type,
          text: text(o.text, at(path, 'text'), LIMITS.textChars, true),
          tone: optionalMember(o, 'tone', ['default', 'muted'], path),
          size: optionalMember(o, 'size', ['body', 'small', 'title'], path),
        })
      case 'icon':
        if (!isPageIcon(o.name)) bad(at(path, 'name'), 'is not known')
        return { type, name: o.name }
      case 'badge':
        return defined({
          type,
          text: text(o.text, at(path, 'text'), PLUGIN_VIEW_LIMITS.badgeText),
          tone: optionalMember(o, 'tone', PLUGIN_VIEW_TONES, path),
        })
      case 'button':
        return this.button(o, path)
      case 'empty':
      case 'error':
        return defined({
          type,
          ...(type === 'empty' ? icon(o, path) : {}),
          title: name(o.title, at(path, 'title')),
          description: optionalText(o, 'description', path, PLUGIN_VIEW_LIMITS.emptyDescription),
          action: o.action === undefined ? undefined : this.button(o.action, at(path, 'action')),
        })
      case 'skeleton': {
        let ratio: [number, number] | undefined
        if (o.ratio !== undefined) {
          const pair = list(o.ratio, at(path, 'ratio'), 2)
          ratio = [
            integer(pair[0], at(path, 'ratio'), 1, 64),
            integer(pair[1], at(path, 'ratio'), 1, 64),
          ]
        }
        return defined({
          type,
          lines: optionalInteger(o, 'lines', path, 1, 12),
          ratio,
          count: optionalInteger(o, 'count', path, 1, 24),
        })
      }
      case 'section':
        return defined({
          type,
          title: optionalName(o, 'title', path),
          description: optionalText(o, 'description', path, PLUGIN_VIEW_LIMITS.formDescription),
          children: this.children(o, path, depth),
        })
      case 'stack':
        return defined({
          type,
          direction: optionalMember(o, 'direction', ['row', 'column'], path),
          gap: optionalMember(o, 'gap', ['sm', 'md', 'lg'], path),
          align: optionalMember(o, 'align', ['start', 'center', 'end', 'between'], path),
          wrap: bool(o, 'wrap', path),
          children: this.children(o, path, depth),
        })
      case 'toolbar':
        return { type, children: this.children(o, path, depth) }
      case 'tabs': {
        const items = list(o.items, at(path, 'items'), 8).map((entry, i) => {
          const item = object(entry, at(at(path, 'items'), i))
          return {
            value: text(item.value, at(at(at(path, 'items'), i), 'value'), 64),
            label: name(item.label, at(at(at(path, 'items'), i), 'label')),
          }
        })
        return {
          type,
          id: this.field(o.id, at(path, 'id'), {
            kind: 'choice',
            values: new Set(items.map((item) => item.value)),
          }),
          value: text(o.value, at(path, 'value'), 64),
          action: this.action(o.action, at(path, 'action')),
          items,
        }
      }
      case 'form':
        return defined({
          type,
          children: this.children(o, path, depth),
          submit: o.submit === undefined ? undefined : this.button(o.submit, at(path, 'submit')),
        })
      case 'fieldRow':
        return defined({
          type,
          label: text(o.label, at(path, 'label'), LIMITS.labelChars),
          description: optionalText(o, 'description', path, PLUGIN_VIEW_LIMITS.formDescription),
          value: optionalText(o, 'value', path, PLUGIN_VIEW_LIMITS.fieldValue),
          children: o.children === undefined ? undefined : this.children(o, path, depth),
        })
      case 'list':
        return defined({
          type,
          items: list(o.items, at(path, 'items'), PLUGIN_VIEW_LIMITS.rows).map((entry, i) =>
            this.listItem(entry, at(at(path, 'items'), i)),
          ),
          empty:
            o.empty === undefined
              ? undefined
              : this.emptyBody(object(o.empty, at(path, 'empty')), at(path, 'empty')),
        })
      case 'detail':
        return defined({
          type,
          title: optionalName(o, 'title', path),
          subtitle: optionalText(o, 'subtitle', path, PLUGIN_VIEW_LIMITS.subtitle),
          ...icon(o, path),
          badges:
            o.badges === undefined
              ? undefined
              : list(o.badges, at(path, 'badges'), PLUGIN_VIEW_LIMITS.badges).map((entry, i) =>
                  this.badge(entry, at(at(path, 'badges'), i)),
                ),
          fields:
            o.fields === undefined
              ? undefined
              : list(o.fields, at(path, 'fields'), PLUGIN_VIEW_LIMITS.fields).map((entry, i) =>
                  this.detailField(entry, at(at(path, 'fields'), i)),
                ),
          text: optionalText(o, 'text', path, LIMITS.textChars, true),
          actions: this.buttons(o, 'actions', path, 4),
        })
      case 'menu':
        return defined({
          type,
          label: name(o.label, at(path, 'label')),
          ...icon(o, path),
          items: list(o.items, at(path, 'items'), PLUGIN_VIEW_LIMITS.actions).map((entry, i) =>
            this.menuItem(entry, at(at(path, 'items'), i)),
          ),
        })
      case 'dialog': {
        const triggerObj = object(o.trigger, at(path, 'trigger'))
        const disabled = bool(triggerObj, 'disabled', at(path, 'trigger'))
        const trigger = defined({
          action: pattern(
            triggerObj.action ?? 'open',
            at(path, 'trigger.action'),
            PLUGIN_ACTION_ID,
          ),
          label: name(triggerObj.label, at(path, 'trigger.label')),
          variant: optionalMember(
            triggerObj,
            'variant',
            ['primary', 'secondary', 'quiet', 'danger'],
            at(path, 'trigger'),
          ),
          ...icon(triggerObj, at(path, 'trigger')),
          disabled,
        })
        return defined({
          type,
          id: pattern(o.id, at(path, 'id'), ITEM_ID),
          trigger,
          title: name(o.title, at(path, 'title')),
          description: optionalText(o, 'description', path, PLUGIN_VIEW_LIMITS.formDescription),
          children: o.children === undefined ? undefined : this.children(o, path, depth),
          actions: this.buttons(o, 'actions', path, 4),
        })
      }
      case 'textInput':
      case 'textArea': {
        const ceiling = type === 'textArea' ? LIMITS.promptChars : LIMITS.textChars
        const maxLength =
          optionalInteger(o, 'maxLength', path, 1, ceiling) ??
          (type === 'textArea' ? LIMITS.textChars : PLUGIN_VIEW_LIMITS.textDefaultMax)
        return defined({
          type,
          id: this.field(o.id, at(path, 'id'), { kind: 'text', max: maxLength }),
          label: optionalText(o, 'label', path, LIMITS.labelChars),
          description: optionalText(o, 'description', path, PLUGIN_VIEW_LIMITS.formDescription),
          value: optionalText(o, 'value', path, maxLength, type === 'textArea'),
          placeholder: optionalText(o, 'placeholder', path, PLUGIN_VIEW_LIMITS.placeholder),
          maxLength,
          ...(type === 'textArea' ? { rows: optionalInteger(o, 'rows', path, 1, 20) } : {}),
        })
      }
      case 'numberField': {
        const min = finite(o, 'min', path)
        const max = finite(o, 'max', path)
        if (min !== undefined && max !== undefined && min > max)
          bad(at(path, 'min'), 'is above max')
        return defined({
          type,
          id: this.field(o.id, at(path, 'id'), {
            kind: 'number',
            min: min ?? -Number.MAX_SAFE_INTEGER,
            max: max ?? Number.MAX_SAFE_INTEGER,
          }),
          label: optionalText(o, 'label', path, LIMITS.labelChars),
          description: optionalText(o, 'description', path, PLUGIN_VIEW_LIMITS.formDescription),
          value: finite(o, 'value', path),
          min,
          max,
          step: finite(o, 'step', path),
        })
      }
      case 'select':
      case 'segmented': {
        const options = this.choices(o, path)
        return defined({
          type,
          id: this.field(o.id, at(path, 'id'), this.choiceSpec(options)),
          label: optionalText(o, 'label', path, LIMITS.labelChars),
          description: optionalText(o, 'description', path, PLUGIN_VIEW_LIMITS.formDescription),
          value: optionalText(o, 'value', path, PLUGIN_VIEW_LIMITS.optionValue),
          options,
        })
      }
      case 'switch':
        return defined({
          type,
          id: this.field(o.id, at(path, 'id'), { kind: 'bool' }),
          label: text(o.label, at(path, 'label'), LIMITS.labelChars),
          description: optionalText(o, 'description', path, PLUGIN_VIEW_LIMITS.formDescription),
          value: bool(o, 'value', path),
        })
      case 'mediaPicker':
        return { type, ...this.picker(o, path) }
      case 'optionsPopover':
        return { type, ...this.popover(o, path) }
      case 'profilePicker':
        return { type, ...this.profiles(o, path) }
      case 'submitSummary':
        return { type, ...this.summary(o, path) }
      case 'imageComposer':
        return this.composer(o, path)
      case 'ideaCards':
        return defined({
          type,
          target: pattern(o.target, at(path, 'target'), PLUGIN_FIELD_KEY),
          title: optionalText(o, 'title', path, LIMITS.labelChars),
          items: list(o.items, at(path, 'items'), 24).map((entry, i) =>
            this.idea(entry, at(at(path, 'items'), i)),
          ),
        })
      case 'mediaGrid': {
        let space: { used: number; limit: number } | undefined
        if (o.space !== undefined) {
          const s = object(o.space, at(path, 'space'))
          const used = finite(s, 'used', at(path, 'space'))
          const limit = finite(s, 'limit', at(path, 'space'))
          if (used === undefined || limit === undefined || used < 0 || limit <= 0)
            bad(at(path, 'space'), 'must give used and limit')
          space = { used, limit }
        }
        return defined({
          type,
          id: pattern(o.id, at(path, 'id'), PLUGIN_FIELD_KEY),
          items: list(o.items, at(path, 'items'), LIMITS.thumbnails).map((entry, i) =>
            this.gridItem(entry, at(at(path, 'items'), i)),
          ),
          groupBy: optionalMember(o, 'groupBy', ['day', 'none'], path),
          open: this.optionalAction(o, 'open', path),
          next: this.optionalAction(o, 'next', path),
          space,
          spaceActions: this.buttons(o, 'spaceActions', path, 2),
        })
      }
      case 'mediaViewer': {
        const items = list(o.items, at(path, 'items'), LIMITS.thumbnails).map((entry, i) =>
          this.viewerItem(entry, at(at(path, 'items'), i)),
        )
        const itemRef = pattern(o.itemRef, at(path, 'itemRef'), ITEM_ID)
        return defined({
          type,
          itemRef,
          gridId:
            o.gridId === undefined
              ? undefined
              : pattern(o.gridId, at(path, 'gridId'), PLUGIN_FIELD_KEY),
          info: bool(o, 'info', path),
          items,
          actions: this.buttons(o, 'actions', path, 8),
          navigate: this.optionalAction(o, 'navigate', path),
        })
      }
      case 'batchRow':
        return defined({
          type,
          job: this.item(o.job, at(path, 'job')),
          prompt: text(o.prompt, at(path, 'prompt'), LIMITS.promptChars, true),
          meta: optionalText(o, 'meta', path, LIMITS.labelChars),
          time: finite(o, 'time', path),
          state: member(o.state, PAGE_JOB_STATES, at(path, 'state')),
          progress: optionalInteger(o, 'progress', path, 0, 100),
          refs:
            o.refs === undefined
              ? undefined
              : list(o.refs, at(path, 'refs'), MEDIA_LIMITS.items).map((entry, i) =>
                  this.media(entry, at(at(path, 'refs'), i)),
                ),
          cells: list(o.cells, at(path, 'cells'), 16).map((entry, i) =>
            this.cell(entry, at(at(path, 'cells'), i)),
          ),
          reason: optionalText(o, 'reason', path, PLUGIN_VIEW_LIMITS.error),
          actions: this.buttons(o, 'actions', path, 4),
        })
      case 'progress':
        return defined({
          type,
          job: this.item(o.job, at(path, 'job')),
          state: member(o.state, PAGE_JOB_STATES, at(path, 'state')),
          title: optionalText(o, 'title', path, LIMITS.labelChars),
          progress: optionalInteger(o, 'progress', path, 0, 100),
          reason: optionalText(o, 'reason', path, PLUGIN_VIEW_LIMITS.error),
          actions: this.buttons(o, 'actions', path, 4),
        })
      default:
        return bad(at(path, 'type'), 'is not a component this app draws')
    }
  }

  headerActions(value: unknown, path: string): PageButton[] {
    return list(value, path, LIMITS.headerActions).map((entry, i) =>
      this.button(entry, at(path, i), true),
    )
  }
}

/** Checks a page's answer and records what it may send back; refuses with the field's path. */
export function parsePageData(raw: unknown): ParsedYuyuPage {
  let size: number
  try {
    size = new TextEncoder().encode(JSON.stringify(raw)).byteLength
  } catch {
    return bad('page', 'is not JSON')
  }
  if (size > LIMITS.bytes) bad('page', `is past ${LIMITS.bytes} bytes`)
  const o = object(raw, 'page')
  const reader = new Reader()
  const data: PluginPageData = defined({
    body: reader.nodesOf(o.body, 'body', 1),
    aside: o.aside === undefined ? undefined : reader.nodesOf(o.aside, 'aside', 1),
    actions: o.actions === undefined ? undefined : reader.headerActions(o.actions, 'actions'),
    next: o.next === undefined ? undefined : text(o.next, 'next', 512),
  })
  const fields = pageActionFields(data)
  // An action id alone must identify its owner. Repeated item actions carry no fields.
  for (const action of reader.repeatedActions) {
    if (fields.has(action)) bad('page', `reuses the field action ${action}`)
  }
  reader.schema.actionFields = fields
  return { data, schema: reader.schema }
}

/** The values a window sends, held to the fields the page drew and the values each may take. */
export function parsePageValues(raw: unknown, schema: PageSchema, action: string): PageValues {
  if (raw === undefined) return {}
  if (!isRecord(raw)) return bad('values', 'must be an object')
  const allowed = schema.actionFields.get(action)
  const out: PageValues = {}
  for (const [key, value] of Object.entries(raw)) {
    const path = at('values', key.slice(0, 64))
    const spec = Object.hasOwn(schema.fields, key) ? schema.fields[key] : undefined
    if (!spec || !allowed?.includes(key)) bad(path, 'is not a field of the action')
    switch (spec.kind) {
      case 'text':
        if (typeof value !== 'string' || value.length > spec.max) bad(path, 'is not a fitting text')
        out[key] = value
        break
      case 'number':
        if (
          typeof value !== 'number' ||
          !Number.isFinite(value) ||
          value < spec.min ||
          value > spec.max
        )
          bad(path, 'is out of range')
        out[key] = value
        break
      case 'bool':
        if (typeof value !== 'boolean') bad(path, 'must be true or false')
        out[key] = value
        break
      case 'choice':
        if (typeof value !== 'string' || !spec.values.has(value))
          bad(path, 'is not an enabled choice')
        out[key] = value
        break
      case 'refs': {
        if (!Array.isArray(value) || value.length > spec.max) bad(path, 'is not a fitting list')
        const refs = value as unknown[]
        if (
          new Set(refs).size !== refs.length ||
          !refs.every((ref) => typeof ref === 'string' && spec.refs.has(ref))
        )
          bad(path, 'names an image the page did not show')
        out[key] = refs as string[]
        break
      }
    }
  }
  return out
}

const REF_PARAM = /^(?:itemRef|jobRef|ref)$/
const FORBIDDEN_ROUTE_VALUE = /(?:^[a-z][a-z0-9+.-]*:|\/\/|\.\.|^\/|\\)/i

function params(value: unknown, path: string): PageParams {
  const o = object(value, path)
  const entries = Object.entries(o)
  if (entries.length > PLUGIN_VIEW_LIMITS.params) bad(path, 'has too many parameters')
  const out: PageParams = {}
  for (const [key, item] of entries) {
    if (!PLUGIN_VIEW_PARAM_KEY.test(key)) bad(at(path, key.slice(0, 40)), 'is not a parameter name')
    if (
      typeof item !== 'string' ||
      item.length > PLUGIN_VIEW_LIMITS.paramValue ||
      UNPRINTABLE_LINE.test(item)
    )
      bad(at(path, key), 'is not a fitting parameter')
    if (REF_PARAM.test(key) && !ITEM_ID.test(item)) bad(at(path, key), 'is not a valid reference')
    if (FORBIDDEN_ROUTE_VALUE.test(item)) bad(at(path, key), 'may not hold a path or URL')
    out[key] = item
  }
  return out
}

/** Checks the parameters a window opens a page with. */
export function parsePageParams(value: unknown, path = 'params'): PageParams {
  return value === undefined ? {} : params(value, path)
}

/** What an action answered: a page it opens must be one of the plugin's own. */
export function parsePageActionResult(
  raw: unknown,
  pages: ReadonlySet<string>,
): PluginPageActionResult {
  if (raw === undefined || raw === null) return {}
  const o = object(raw, 'result')
  let open: PluginPageActionResult['open']
  if (o.open !== undefined) {
    const target = object(o.open, 'result.open')
    const page = typeof target.page === 'string' ? target.page : ''
    if (!pages.has(page)) bad('result.open.page', 'is not a page of the plugin')
    open = defined({
      page,
      params: target.params === undefined ? undefined : params(target.params, 'result.open.params'),
    })
  }
  return defined({
    refresh: bool(o, 'refresh', 'result'),
    open,
    notice: optionalText(o, 'notice', 'result', PLUGIN_VIEW_LIMITS.notice),
  })
}

// What a plugin's script answers for a page, checked block by block before any window sees it. A
// block that does not fit, or that this Kettu does not know, is left out and named, and the rest
// of the page still comes; only an answer that is no page at all is refused. The counts are of the
// whole page, so no way of nesting blocks gets a window more than `PLUGIN_PAGE_LIMITS` allows.

/** Where the picture of an image block comes from, as the script names it. */
export type PageImageSource =
  { from: 'package'; path: string } | { from: 'data' | 'address'; url: string }

export interface ParsedPage {
  view: PluginPageContent
  /** The blocks whose pictures are still to be read. */
  images: { block: PluginImageBlock; source: PageImageSource }[]
}

/** A column's key, which may name any field of a row but one every object has. */
const COLUMN_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/

function oneOf<T extends string>(value: unknown, values: readonly T[]): T | undefined {
  return (values as readonly unknown[]).includes(value) ? (value as T) : undefined
}

function valueStyle(o: ViewRaw, path: string): PluginValueStyle {
  const out: PluginValueStyle = {}
  if (o.format !== undefined && o.format !== null) {
    const format = oneOf<PluginValueFormat>(o.format, PLUGIN_VALUE_FORMATS)
    if (!format)
      return viewBad(`${path}.format`, `must be one of ${PLUGIN_VALUE_FORMATS.join(', ')}`)
    out.format = format
  }
  set(out, 'unit', viewOptionalText(o, 'unit', path, VIEW_PAGE_LIMITS.unit))
  if (out.format === 'currency' && !/^[A-Z]{3}$/.test(out.unit ?? '')) {
    return viewBad(`${path}.unit`, 'must be the code of a currency, such as USD')
  }
  return out
}

/** Whether the numbers of the style are moments, which past the calendar's end no date can name. */
function isTime(style: PluginValueStyle): boolean {
  return oneOf(style.format, ['date', 'time', 'dateTime', 'ago']) !== undefined
}

/** A number or a text, for a place that says how it writes numbers. */
function pageValue(value: unknown, path: string, style: PluginValueStyle): PluginValue {
  if (typeof value === 'string') return value.slice(0, VIEW_PAGE_LIMITS.value)
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return viewBad(path, 'must be text or a number')
  }
  if (isTime(style) && (value < 0 || value > LAST_MOMENT)) {
    return viewBad(path, 'must be a time in milliseconds')
  }
  return value
}

/** Reads one page: what it has taken of the page's limits, and what it left out. */
class PageReader {
  readonly images: ParsedPage['images'] = []
  private readonly ids = new Set<string>()
  private count = 0
  private text = 0
  private code = 0
  private fields = 0
  private rows = 0
  private charts = 0
  private full = false

  constructor(private readonly check: ViewCheck) {}

  blocks(value: unknown, path: string, depth: number): PluginPageBlock[] {
    if (!Array.isArray(value)) return viewBad(path, 'must be a list of blocks')
    const out: PluginPageBlock[] = []
    for (const [i, item] of value.entries()) {
      if (this.count >= VIEW_PAGE_LIMITS.blocks) {
        if (!this.full) {
          this.leaveOut(
            `${path}[${i}] and what follows: a page has at most ${VIEW_PAGE_LIMITS.blocks} blocks`,
          )
        }
        this.full = true
        break
      }
      this.count += 1
      this.attempt(() => out.push(this.block(item, `${path}[${i}]`, depth)))
    }
    return out
  }

  /** Runs what reads one part of the page; one that does not fit is left out, and only it. */
  attempt(read: () => void): void {
    try {
      read()
    } catch (error) {
      if (!(error instanceof ViewDataError)) throw error
      this.leaveOut(error.message)
    }
  }

  private leaveOut(what: string): void {
    this.check.leftOut?.(what)
  }

  private block(value: unknown, path: string, depth: number): PluginPageBlock {
    const o = record(value, path)
    const block = this.content(o, path, depth)
    if (o.id !== undefined && o.id !== null) {
      if (typeof o.id !== 'string' || !PLUGIN_BLOCK_ID.test(o.id)) {
        return viewBad(`${path}.id`, 'is not an id')
      }
      if (this.ids.has(o.id)) return viewBad(`${path}.id`, 'is used by another block')
      this.ids.add(o.id)
      block.id = o.id
    }
    return block
  }

  private actions(o: ViewRaw, path: string, max: number): PluginViewAction[] | undefined {
    const actions = parseActions(o.actions, `${path}.actions`, max, this.check)
    return actions && actions.length > 0 ? actions : undefined
  }

  private content(o: ViewRaw, path: string, depth: number): PluginPageBlock {
    switch (o.type) {
      case 'heading': {
        const level = o.level === 1 || o.level === 3 ? o.level : 2
        const block: PluginPageBlock = {
          type: 'heading',
          text: requiredText(o, 'text', path, VIEW_PAGE_LIMITS.heading),
          level,
          ...viewIcon(o),
        }
        set(
          block,
          'description',
          viewOptionalText(o, 'description', path, VIEW_PAGE_LIMITS.description),
        )
        set(block, 'badges', parseBadges(o.badges, `${path}.badges`))
        return block
      }
      case 'text': {
        const text = requiredText(o, 'text', path, VIEW_PAGE_LIMITS.text)
        if (this.text + text.length > VIEW_PAGE_LIMITS.pageText) {
          return viewBad(
            path,
            `is past the ${VIEW_PAGE_LIMITS.pageText} characters a page's texts may have`,
          )
        }
        this.text += text.length
        return { type: 'text', text, ...(optionalFlag(o, 'muted', path) ? { muted: true } : {}) }
      }
      case 'stats':
        return { type: 'stats', items: this.stats(o, path) }
      case 'progress':
        return this.progress(o, path)
      case 'chart':
        return this.chart(o, path)
      case 'table':
        return this.table(o, path)
      case 'list':
        return this.list(o, path)
      case 'fields': {
        const items = array(o.items, `${path}.items`, VIEW_LIMITS.fields).map((item, i) => {
          const at = `${path}.items[${i}]`
          const field = record(item, at)
          const style = valueStyle(field, at)
          return {
            label: requiredText(field, 'label', at, VIEW_PAGE_LIMITS.label),
            value: pageValue(field.value ?? '', `${at}.value`, style),
            ...style,
            ...tone(field),
            ...(optionalFlag(field, 'mono', at) ? { mono: true as const } : {}),
          }
        })
        if (items.length === 0) return viewBad(`${path}.items`, 'must have an item')
        const block: PluginPageBlock = { type: 'fields', items }
        set(block, 'title', viewOptionalText(o, 'title', path, VIEW_PAGE_LIMITS.heading))
        return block
      }
      case 'image':
        return this.image(o, path)
      case 'code': {
        const code = requiredText(o, 'code', path, VIEW_PAGE_LIMITS.code)
        if (this.code + code.length > VIEW_PAGE_LIMITS.pageCode) {
          return viewBad(
            path,
            `is past the ${VIEW_PAGE_LIMITS.pageCode} characters a page's code may have`,
          )
        }
        this.code += code.length
        const block: PluginPageBlock = { type: 'code', code }
        const language = viewOptionalText(o, 'language', path, VIEW_PAGE_LIMITS.codeLanguage)
        if (language && /^[A-Za-z0-9+#._-]+$/.test(language)) block.language = language
        set(block, 'title', viewOptionalText(o, 'title', path, VIEW_PAGE_LIMITS.heading))
        return block
      }
      case 'notice': {
        const block: PluginPageBlock = { type: 'notice', tone: 'neutral', ...tone(o) }
        set(block, 'title', viewOptionalText(o, 'title', path, VIEW_PAGE_LIMITS.heading))
        set(block, 'text', viewOptionalText(o, 'text', path, VIEW_PAGE_LIMITS.noticeText))
        if (!block.title?.trim() && !block.text?.trim())
          return viewBad(path, 'must have a title or text')
        set(block, 'actions', this.actions(o, path, VIEW_LIMITS.rowActions))
        return block
      }
      case 'tabs': {
        this.nest(path, depth)
        const ids = new Set<string>()
        const tabs = array(o.tabs, `${path}.tabs`, VIEW_PAGE_LIMITS.tabs).map((item, i) => {
          const at = `${path}.tabs[${i}]`
          const tab = record(item, at)
          return {
            id: rowId(tab, at, ids),
            label: requiredText(tab, 'label', at, VIEW_PAGE_LIMITS.tabLabel),
            ...viewIcon(tab),
            blocks: this.blocks(tab.blocks, `${at}.blocks`, depth + 1),
          }
        })
        if (tabs.length === 0) return viewBad(`${path}.tabs`, 'must have a tab')
        return { type: 'tabs', tabs }
      }
      case 'columns': {
        this.nest(path, depth)
        const columns = array(o.columns, `${path}.columns`, VIEW_PAGE_LIMITS.columns).map(
          (item, i) => {
            const at = `${path}.columns[${i}]`
            const column = record(item, at)
            return {
              width: optionalNumber(column, 'width', at, 1, VIEW_PAGE_LIMITS.columnWidth) ?? 1,
              blocks: this.blocks(column.blocks, `${at}.blocks`, depth + 1),
            }
          },
        )
        if (columns.length === 0) return viewBad(`${path}.columns`, 'must have a column')
        return { type: 'columns', columns }
      }
      case 'form': {
        const actions = this.actions(o, path, VIEW_LIMITS.actions)
        const block: PluginPageBlock = {
          type: 'form',
          ...parseFormParts(o, path, actions, this.check, true),
        }
        this.fields += block.fields.length
        if (this.fields > VIEW_PAGE_LIMITS.pageFields) {
          return viewBad(
            path,
            `is past the ${VIEW_PAGE_LIMITS.pageFields} fields a page's forms may have`,
          )
        }
        set(block, 'title', viewOptionalText(o, 'title', path, VIEW_PAGE_LIMITS.heading))
        set(block, 'actions', actions)
        return block
      }
      case 'buttons': {
        const actions = this.actions(o, path, VIEW_LIMITS.actions)
        if (!actions) return viewBad(`${path}.actions`, 'must have an action')
        return { type: 'buttons', actions }
      }
      case 'disclosure': {
        this.nest(path, depth)
        const block: PluginPageBlock = {
          type: 'disclosure',
          title: requiredText(o, 'title', path, VIEW_PAGE_LIMITS.heading),
          ...viewIcon(o),
          ...(optionalFlag(o, 'open', path) ? { open: true as const } : {}),
          blocks: this.blocks(o.blocks, `${path}.blocks`, depth + 1),
        }
        set(block, 'note', viewOptionalText(o, 'note', path, VIEW_PAGE_LIMITS.note))
        return block
      }
      case 'divider':
        return { type: 'divider' }
      case 'empty': {
        const block: PluginPageBlock = { type: 'empty', ...parseEmpty(o, path)!, ...viewIcon(o) }
        set(block, 'actions', this.actions(o, path, VIEW_LIMITS.rowActions))
        return block
      }
      default:
        return viewBad(
          `${path}.type`,
          `is ${JSON.stringify(o.type)?.slice(0, 60)}, no block ${PRODUCT_NAME} draws`,
        )
    }
  }

  private nest(path: string, depth: number): void {
    if (depth >= VIEW_PAGE_LIMITS.depth)
      viewBad(path, `is more than ${VIEW_PAGE_LIMITS.depth} blocks deep`)
  }

  private stats(o: ViewRaw, path: string): PluginStat[] {
    const items = array(o.items, `${path}.items`, VIEW_PAGE_LIMITS.stats).map(
      (item, i): PluginStat => {
        const at = `${path}.items[${i}]`
        const stat = record(item, at)
        const style = valueStyle(stat, at)
        const out: PluginStat = {
          label: requiredText(stat, 'label', at, VIEW_PAGE_LIMITS.label),
          value: pageValue(stat.value, `${at}.value`, style),
          ...style,
          ...viewIcon(stat),
        }
        set(out, 'note', viewOptionalText(stat, 'note', at, VIEW_PAGE_LIMITS.note))
        if (stat.change !== undefined && stat.change !== null) {
          set(out, 'change', parseBadges([stat.change], `${at}.change`)?.[0])
        }
        set(out, 'progress', parseProgress(stat.progress, `${at}.progress`))
        return out
      },
    )
    if (items.length === 0) return viewBad(`${path}.items`, 'must have an item')
    return items
  }

  private progress(o: ViewRaw, path: string): PluginPageBlock {
    const block: PluginPageBlock = { type: 'progress', ...tone(o) }
    set(block, 'label', viewOptionalText(o, 'label', path, VIEW_PAGE_LIMITS.label))
    set(block, 'note', viewOptionalText(o, 'note', path, VIEW_PAGE_LIMITS.note))
    const since = optionalTime(o, 'since', path)
    if (since === undefined) {
      const { done, total } = parseProgress(o, path)!
      return { ...block, done, total }
    }
    const until = optionalTime(o, 'until', path)
    if (until !== undefined && until <= since)
      return viewBad(`${path}.until`, 'must be after since')
    return { ...block, since, ...(until === undefined ? {} : { until }) }
  }

  private chart(o: ViewRaw, path: string): PluginChartBlock {
    if (this.charts >= VIEW_PAGE_LIMITS.charts)
      return viewBad(path, `is past the ${VIEW_PAGE_LIMITS.charts} charts of a page`)
    const chart = oneOf<PluginChart>(o.chart, PLUGIN_CHARTS)
    if (!chart) return viewBad(`${path}.chart`, `must be one of ${PLUGIN_CHARTS.join(', ')}`)
    const donut = chart === 'donut'
    const most = donut ? VIEW_PAGE_LIMITS.chartSlices : VIEW_PAGE_LIMITS.chartPoints
    const block: PluginChartBlock = {
      type: 'chart',
      chart,
      size: oneOf(o.size, PLUGIN_CHART_SIZES) ?? 'medium',
      ...valueStyle(o, path),
      series: [],
    }
    set(block, 'title', viewOptionalText(o, 'title', path, VIEW_PAGE_LIMITS.heading))
    set(
      block,
      'description',
      viewOptionalText(o, 'description', path, VIEW_PAGE_LIMITS.description),
    )
    if (o.times !== undefined && o.times !== null && !donut) {
      block.times = array(o.times, `${path}.times`, most).map((time, i) => {
        if (typeof time !== 'number' || !(time >= 0 && time <= LAST_MOMENT)) {
          return viewBad(`${path}.times[${i}]`, 'must be a time in milliseconds')
        }
        return time
      })
    } else {
      block.labels = array(o.labels, `${path}.labels`, most).map((label, i) => {
        if (typeof label !== 'string') return viewBad(`${path}.labels[${i}]`, 'must be text')
        return label.slice(0, VIEW_PAGE_LIMITS.chartLabel)
      })
    }
    const points = (block.times ?? block.labels)!.length
    const signed = !donut && chart !== 'stacked-bar'
    const max = donut ? 1 : VIEW_PAGE_LIMITS.chartSeries
    block.series = array(o.series, `${path}.series`, max).map((item, i): PluginChartSeries => {
      const at = `${path}.series[${i}]`
      const series = record(item, at)
      const values = array(series.values, `${at}.values`, most)
      if (values.length !== points) {
        return viewBad(`${at}.values`, `must have a value for each of the ${points} points`)
      }
      return {
        name: requiredText(series, 'name', at, VIEW_PAGE_LIMITS.chartLabel),
        values: values.map((value, n) => {
          if (value === null) return null
          if (typeof value !== 'number' || !Number.isFinite(value) || (!signed && value < 0)) {
            const range = signed ? '' : ' of 0 or more'
            return viewBad(`${at}.values[${n}]`, `must be a number${range} or null`)
          }
          return value
        }),
      }
    })
    if (block.series.length === 0) return viewBad(`${path}.series`, 'must have a series')
    this.charts += 1
    return block
  }

  /** The rows a table or list may still have, out of its own and the page's. */
  private rowsLeft(own: number): number {
    return Math.min(own, VIEW_PAGE_LIMITS.pageRows - this.rows)
  }

  private table(o: ViewRaw, path: string): PluginTableBlock {
    const keys = new Set<string>()
    const columns = array(o.columns, `${path}.columns`, VIEW_PAGE_LIMITS.tableColumns).map(
      (item, i): PluginTableColumn => {
        const at = `${path}.columns[${i}]`
        const column = record(item, at)
        const { key } = column
        if (typeof key !== 'string' || !COLUMN_KEY.test(key))
          return viewBad(`${at}.key`, 'is not a name')
        if (keys.has(key)) return viewBad(`${at}.key`, 'is used by another column')
        keys.add(key)
        const align = oneOf(column.align, ['start', 'end'] as const)
        return {
          key,
          label: viewOptionalText(column, 'label', at, VIEW_PAGE_LIMITS.label) ?? '',
          ...valueStyle(column, at),
          ...(align ? { align } : {}),
          ...(optionalFlag(column, 'sortable', at) ? { sortable: true as const } : {}),
          ...(optionalFlag(column, 'mono', at) ? { mono: true as const } : {}),
        }
      },
    )
    if (columns.length === 0) return viewBad(`${path}.columns`, 'must have a column')
    if (!Array.isArray(o.rows)) return viewBad(`${path}.rows`, 'must be a list')
    const given = o.rows.slice(0, this.rowsLeft(VIEW_PAGE_LIMITS.tableRows))
    const ids = new Set<string>()
    const rows = given.map((item, i): PluginTableRow => {
      const at = `${path}.rows[${i}]`
      const row = record(item, at)
      const cells = record(row.cells, `${at}.cells`)
      const out: PluginTableRow = { id: rowId(row, at, ids), cells: {} }
      for (const column of columns) {
        const cell = Object.hasOwn(cells, column.key) ? cells[column.key] : undefined
        if (cell === undefined || cell === null) continue
        out.cells[column.key] = this.cell(cell, `${at}.cells.${column.key}`, column)
      }
      set(out, 'actions', this.actions(row, at, VIEW_LIMITS.rowActions))
      return out
    })
    const block: PluginTableBlock = { type: 'table', columns, rows }
    set(block, 'title', viewOptionalText(o, 'title', path, VIEW_PAGE_LIMITS.heading))
    set(block, 'empty', parseEmpty(o.empty, `${path}.empty`))
    if (o.sort !== undefined && o.sort !== null) {
      const sort = record(o.sort, `${path}.sort`)
      if (typeof sort.column !== 'string' || !keys.has(sort.column)) {
        return viewBad(`${path}.sort.column`, 'is not a column of the table')
      }
      block.sort = { column: sort.column }
      if (optionalFlag(sort, 'descending', `${path}.sort`)) block.sort.descending = true
    }
    if (o.paging !== undefined && o.paging !== null) {
      if (typeof o.id !== 'string')
        return viewBad(`${path}.id`, 'is what a table with paging needs')
      block.paging = this.paging(o.paging, `${path}.paging`)
    }
    if (o.rows.length > given.length) block.truncated = true
    this.rows += rows.length
    return block
  }

  private cell(
    value: unknown,
    path: string,
    style: PluginValueStyle,
  ): PluginValue | PluginTableCell {
    if (typeof value !== 'object') return pageValue(value, path, style)
    const o = record(value, path)
    const cell: PluginTableCell = {
      value: pageValue(o.value ?? '', `${path}.value`, style),
      ...viewIcon(o),
      ...tone(o),
    }
    set(cell, 'note', viewOptionalText(o, 'note', path, VIEW_PAGE_LIMITS.note))
    return cell
  }

  private paging(value: unknown, path: string): PluginTablePaging {
    const o = record(value, path)
    const whole = (key: string, least: number): number | undefined => {
      const n = optionalNumber(
        o,
        key,
        path,
        least,
        key === 'total' ? 1e12 : VIEW_PAGE_LIMITS.tablePage,
      )
      return n === undefined || Number.isInteger(n) ? n : viewBad(`${path}.${key}`, 'must be whole')
    }
    const page = whole('page', 1)
    if (page === undefined) return viewBad(`${path}.page`, 'must be a whole number from 1')
    const out: PluginTablePaging = { page }
    set(out, 'pages', whole('pages', 0))
    set(out, 'total', whole('total', 0))
    if (optionalFlag(o, 'more', path)) out.more = true
    return out
  }

  private list(o: ViewRaw, path: string): PluginListBlock {
    const groups = parseGroups(o.groups, `${path}.groups`)
    const max = this.rowsLeft(VIEW_PAGE_LIMITS.listRows)
    const { rows, truncated } = parseRows(o.rows, `${path}.rows`, max, groups, this.check)
    const block: PluginListBlock = { type: 'list', rows }
    set(block, 'title', viewOptionalText(o, 'title', path, VIEW_PAGE_LIMITS.heading))
    if (groups) block.groups = groups
    if (truncated) block.truncated = true
    set(block, 'empty', parseEmpty(o.empty, `${path}.empty`))
    this.rows += rows.length
    return block
  }

  private image(o: ViewRaw, path: string): PluginImageBlock {
    if (this.images.length >= VIEW_PAGE_LIMITS.images) {
      return viewBad(path, `is past the ${VIEW_PAGE_LIMITS.images} pictures of a page`)
    }
    const src = o.src
    if (typeof src !== 'string' || src.trim() === '') {
      return viewBad(`${path}.src`, 'must be a file of the package, an address or a data: address')
    }
    const block: PluginImageBlock = {
      type: 'image',
      alt: requiredText(o, 'alt', path, VIEW_PAGE_LIMITS.alt),
      picture: null,
    }
    set(block, 'caption', viewOptionalText(o, 'caption', path, VIEW_PAGE_LIMITS.alt))
    this.images.push({ block, source: imageSource(src.trim(), `${path}.src`) })
    return block
  }
}

function imageSource(src: string, path: string): PageImageSource {
  if (/^data:/i.test(src)) return { from: 'data', url: src }
  if (/^[a-z][a-z0-9+.-]*:/i.test(src)) {
    if (!/^https?:\/\//i.test(src)) return viewBad(path, 'must be a https:// address')
    return { from: 'address', url: src }
  }
  const parts = src.replace(/^\.\//, '').split('/')
  const plain = parts.every((part) => part !== '' && part !== '.' && part !== '..')
  if (!plain || src.length > VIEW_PAGE_LIMITS.imagePath || /[\\\0]/.test(src)) {
    return viewBad(path, 'is not a file of the package, such as assets/map.png')
  }
  return { from: 'package', path: parts.join('/') }
}

/** Checks what a page's script answered. Its pictures are named here and read afterwards. */
export function parsePage(value: unknown, check: ViewCheck): ParsedPage {
  const o = record(value, 'The answer')
  const reader = new PageReader(check)
  const view: PluginPageContent = { kind: 'page', blocks: [] }
  // Each part that every kind may carry on its own, so one that does not fit costs only itself.
  for (const key of ['scope', 'refreshSeconds', 'actions'] as const) {
    reader.attempt(() => Object.assign(view, common({ [key]: o[key] }, check)))
  }
  view.blocks = reader.blocks(o.blocks, 'blocks', 0)
  return { view, images: reader.images }
}

/** What a window says the user picked in the tables of a page, by the tables' ids. */
export function parseTableAsks(value: unknown, path: string): PluginTableAsks {
  const o = record(value, path)
  const ids = Object.keys(o)
  if (ids.length > VIEW_LIMITS.tables)
    return viewBad(path, `has more than ${VIEW_LIMITS.tables} tables`)
  return Object.fromEntries(
    ids.map((id): [string, PluginTableAsk] => {
      if (!PLUGIN_BLOCK_ID.test(id)) return viewBad(`${path}.${id.slice(0, 40)}`, 'is not an id')
      const at = `${path}.${id}`
      const given = record(o[id], at)
      const ask: PluginTableAsk = {}
      const page = optionalNumber(given, 'page', at, 1, VIEW_PAGE_LIMITS.tablePage)
      if (page !== undefined) {
        if (!Number.isInteger(page)) return viewBad(`${at}.page`, 'must be whole')
        ask.page = page
      }
      if (given.sort !== undefined) {
        const sort = record(given.sort, `${at}.sort`)
        const { column } = sort
        if (typeof column !== 'string' || !COLUMN_KEY.test(column)) {
          return viewBad(`${at}.sort.column`, 'is not a name')
        }
        ask.sort = {
          column,
          descending: optionalFlag(sort, 'descending', `${at}.sort`) ?? false,
        }
      }
      return [id, ask]
    }),
  )
}
