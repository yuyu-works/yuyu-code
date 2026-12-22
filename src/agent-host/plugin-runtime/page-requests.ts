// The checks of a window's page requests, before the host looks at what they name. What a page
// may send back is checked again against the page the window drew, in pages.ts.

import { PAGE_WIDTH_CLASSES, type PageWidthClass } from '@shared/plugin-pages'
import { PLUGIN_ACTION_ID, PLUGIN_VIEW_ID } from '@shared/plugin-views'
import { PLUGIN_ID } from '@shared/plugins'
import { invalidParams } from '../errors'
import { PageDataError, parsePageParams } from './page-data'

const INSTANCE = /^pg_[A-Za-z0-9_-]{16,64}$/
const ITEM_ID = /^[A-Za-z0-9_.:-]{1,128}$/
const MEDIA_REF = /^[a-z]{2,8}_[A-Za-z0-9_-]{8,128}$/

type Raw = Record<string, unknown>

function fields(params: unknown): Raw {
  if (typeof params !== 'object' || params === null || Array.isArray(params))
    throw invalidParams('params must be an object')
  return params as Raw
}

function matching(o: Raw, key: string, re: RegExp): string {
  const value = o[key]
  if (typeof value !== 'string' || !re.test(value)) throw invalidParams(`${key} is not valid`)
  return value
}

function optionalMatching(o: Raw, key: string, re: RegExp): string | undefined {
  return o[key] === undefined ? undefined : matching(o, key, re)
}

function widthClass(o: Raw): PageWidthClass {
  const value = o.widthClass
  if (!(PAGE_WIDTH_CLASSES as readonly unknown[]).includes(value))
    throw invalidParams('widthClass is not valid')
  return value as PageWidthClass
}

export function pageDataParams(params: unknown) {
  const o = fields(params)
  let pageParams
  try {
    pageParams = o.params === undefined ? undefined : parsePageParams(o.params)
  } catch (error) {
    if (error instanceof PageDataError) throw invalidParams(error.message)
    throw error
  }
  const cursor = o.cursor
  if (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 512))
    throw invalidParams('cursor is not valid')
  const instance = optionalMatching(o, 'instance', INSTANCE)
  return {
    pluginId: matching(o, 'pluginId', PLUGIN_ID),
    pageId: matching(o, 'pageId', PLUGIN_VIEW_ID),
    widthClass: widthClass(o),
    ...(instance === undefined ? {} : { instance }),
    ...(pageParams === undefined ? {} : { params: pageParams }),
    ...(cursor === undefined ? {} : { cursor }),
  }
}

export function pageActionParams(params: unknown) {
  const o = fields(params)
  const { revision, values } = o
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)
    throw invalidParams('revision is not valid')
  if (
    values !== undefined &&
    (typeof values !== 'object' || values === null || Array.isArray(values))
  )
    throw invalidParams('values must be an object')
  const item = optionalMatching(o, 'item', ITEM_ID)
  return {
    pluginId: matching(o, 'pluginId', PLUGIN_ID),
    instance: matching(o, 'instance', INSTANCE),
    revision,
    action: matching(o, 'action', PLUGIN_ACTION_ID),
    ...(values === undefined ? {} : { values: values as Record<string, unknown> }),
    ...(item === undefined ? {} : { item }),
  }
}

export function pageCloseParams(params: unknown) {
  const o = fields(params)
  return {
    pluginId: matching(o, 'pluginId', PLUGIN_ID),
    instance: matching(o, 'instance', INSTANCE),
  }
}

export function pageMediaParams(params: unknown) {
  const o = fields(params)
  return { ...pageCloseParams(params), ref: matching(o, 'ref', MEDIA_REF) }
}
