// What a script answers for a page, checked before any window sees it. The answer is rebuilt from
// the fields this host knows, so a field it does not know never reaches a window; a field that
// would style, link, mask or script the page is refused with its path, as is a name of the app's
// own. The check also records what the page may send back: its enabled actions, its items and
// the fields it drew, with the values each may take.

import { MEDIA_LIMITS } from '@shared/plugin-media'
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
  PLUGIN_ACTION_ID,
  PLUGIN_FIELD_KEY,
  PLUGIN_VIEW_LIMITS,
  PLUGIN_VIEW_PARAM_KEY,
  PLUGIN_VIEW_TONES,
} from '@shared/plugin-views'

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

export interface ParsedPage {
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
export function parsePageData(raw: unknown): ParsedPage {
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
