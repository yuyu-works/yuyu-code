import type { TFunction } from 'i18next'
import { create } from 'zustand'
import { LOCALES } from '@shared/locale'
import type { Attachment } from '@shared/thread'
import { i18n } from '@renderer/lib/i18n'

/** Default numbered name generated for a pasted image or pasted text before display. */
export type GeneratedAttachmentName =
  { kind: 'image'; number: number } | { kind: 'pastedText'; number: number }

/** Structured attachment failure stored in draft state and translated on display. */
export type DraftAttachmentError =
  | { code: 'folderOtherHost' }
  | { code: 'tooLargeOtherHost'; limit: string }
  | { code: 'notOnDisk' }
  | { code: 'fileOtherHost' }
  | { code: 'unavailableLong' }
  | { code: 'remoteFilesUnsupported'; host?: string }
  | { code: 'imageTooLarge' }
  | { code: 'cannotRead' }
  | { code: 'raw'; message: string }

/** An attachment while a composer holds it: being added, added, or failed. */
export interface DraftAttachment {
  /** The composer's own key, stable while the host's record is still being made. */
  key: string
  name: string
  /** Generated default name metadata for pasted items so display updates on language switch. */
  generatedName?: GeneratedAttachmentName
  /** Project-relative path when attached via a workspace mention in the current root. */
  path?: string
  /** What it is, known before the host's record is: from the paste, the grant or the name. */
  kind: Attachment['type']
  status: 'adding' | 'ready' | 'failed'
  /** The host's record, once added. */
  attachment: Attachment | null
  /** The record's owner. Null means this computer, even if another host uses the same id. */
  hostId?: string | null
  thumb: string | null
  /** What is sent, in bytes. */
  size: number | null
  /** The image's own pixel size, and the size it is scaled to when it is too large. */
  pixels: { width: number; height: number } | null
  scaled: { width: number; height: number } | null
  error: DraftAttachmentError | null
  /** Failed because the host no longer holds its record, as when a kept draft outlived it. */
  gone?: boolean
}

/** Resolves a draft attachment's display name in the active interface language. */
export function resolveAttachmentName(
  item: { name: string; generatedName?: GeneratedAttachmentName },
  t?: TFunction<'composer'>,
): string {
  if (!item.generatedName) return item.name
  const key =
    item.generatedName.kind === 'image' ? 'attachments.imageName' : 'attachments.pastedTextName'
  return t
    ? t(key, { number: item.generatedName.number })
    : i18n.t(`composer:${key}`, { number: item.generatedName.number })
}

/** Resolves a stored draft attachment error in the active interface language. */
export function resolveAttachmentError(
  error: DraftAttachmentError | null | undefined,
  t?: TFunction<'composer'>,
): string | null {
  if (!error) return null
  switch (error.code) {
    case 'folderOtherHost':
      return t ? t('attachments.folderOtherHost') : i18n.t('composer:attachments.folderOtherHost')
    case 'tooLargeOtherHost':
      return t
        ? t('attachments.tooLargeOtherHost', { limit: error.limit })
        : i18n.t('composer:attachments.tooLargeOtherHost', { limit: error.limit })
    case 'notOnDisk':
      return t ? t('attachments.notOnDisk') : i18n.t('composer:attachments.notOnDisk')
    case 'fileOtherHost':
      return t ? t('attachments.fileOtherHost') : i18n.t('composer:attachments.fileOtherHost')
    case 'unavailableLong':
      return t ? t('attachments.unavailableLong') : i18n.t('composer:attachments.unavailableLong')
    case 'remoteFilesUnsupported':
      return error.host
        ? t
          ? t('attachments.remoteFilesUnsupported', { host: error.host })
          : i18n.t('composer:attachments.remoteFilesUnsupported', { host: error.host })
        : t
          ? t('attachments.remoteFilesUnsupportedUnnamed')
          : i18n.t('composer:attachments.remoteFilesUnsupportedUnnamed')
    case 'imageTooLarge':
      return t ? t('attachments.imageTooLarge') : i18n.t('composer:attachments.imageTooLarge')
    case 'cannotRead':
      return t ? t('attachments.cannotRead') : i18n.t('composer:attachments.cannotRead')
    case 'raw':
      return error.message
  }
}

/** Next sequence number for generated attachment names across structured and restored items. */
export function nextGeneratedAttachmentNumber(
  items: ReadonlyArray<{ name: string; generatedName?: GeneratedAttachmentName }>,
  kind: GeneratedAttachmentName['kind'],
): number {
  const key =
    kind === 'image' ? 'composer:attachments.imageName' : 'composer:attachments.pastedTextName'
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const patterns = LOCALES.map((lng) => {
    const [before = '', after = ''] = i18n.t(key, { lng, number: '\u0000' }).split('\u0000')
    return new RegExp(`^${escape(before)}(\\d+)${escape(after)}$`)
  })
  let highest = 0
  for (const item of items) {
    if (item.generatedName?.kind === kind) {
      highest = Math.max(highest, item.generatedName.number)
      continue
    }
    for (const pattern of patterns) {
      const match = pattern.exec(item.name)
      if (match) highest = Math.max(highest, Number(match[1]))
    }
  }
  return highest + 1
}

interface AttachmentsStore {
  /** By draft: a session's id, or New session's draft key. */
  byDraft: Record<string, DraftAttachment[]>
}

export const useAttachmentsStore = create<AttachmentsStore>()(() => ({ byDraft: {} }))

const EMPTY: DraftAttachment[] = []

export function draftAttachments(draft: string): DraftAttachment[] {
  return useAttachmentsStore.getState().byDraft[draft] ?? EMPTY
}

/** A composer's attachments, for a selector; the same empty list when it has none. */
export function selectDraft(draft: string) {
  return (s: AttachmentsStore): DraftAttachment[] => s.byDraft[draft] ?? EMPTY
}

export function setDraftAttachments(draft: string, items: DraftAttachment[]): void {
  useAttachmentsStore.setState((s) => {
    const byDraft = { ...s.byDraft }
    if (items.length > 0) byDraft[draft] = items
    else delete byDraft[draft]
    return { byDraft }
  })
}

export function patchDraftAttachment(
  draft: string,
  key: string,
  changes: Partial<DraftAttachment>,
): void {
  const items = draftAttachments(draft)
  if (!items.some((item) => item.key === key)) return
  setDraftAttachments(
    draft,
    items.map((item) => (item.key === key ? { ...item, ...changes } : item)),
  )
}

/** 按唯一附件 key 反查其当前所在草稿 key，用于新建会话切换目标迁移附件后的异步回调定位。 */
export function findAttachmentDraft(key: string): string | null {
  const { byDraft } = useAttachmentsStore.getState()
  for (const [draft, items] of Object.entries(byDraft)) {
    if (items.some((item) => item.key === key)) return draft
  }
  return null
}
