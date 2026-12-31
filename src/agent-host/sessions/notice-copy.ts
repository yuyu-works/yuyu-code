import {
  listTemplate,
  template,
  type NoticeTemplateFields,
  type NoticeTemplates,
  type MessageTemplate,
} from '@shared/message-templates'
import { firstLine } from '@shared/outline'
import { isLocalTurnError } from '@shared/plan-limits'
import {
  MAX_THREAD_NOTICE_ITEMS,
  type ThreadNoticeAddedTool,
  type ThreadNoticeCopy,
  type ThreadNoticeWorkItem,
} from '@shared/yuyu/thread-notices'
import { t } from '../i18n'
import { providerFailureOf } from '../providers/turn-failure'

export function isAccountOrModelRefusal(message: string): boolean {
  if (isLocalTurnError(message)) return false
  const kind = providerFailureOf(message)
  return (
    kind === 'balance' ||
    kind === 'quota' ||
    kind === 'key' ||
    kind === 'denied' ||
    kind === 'missing' ||
    /\b(?:invalid model|unknown model|model (?:is )?(?:not (?:available|supported|allowed)|unavailable|unsupported|disabled)|(?:account|subscription) (?:is )?(?:suspended|disabled|expired)|(?:no|do not have) access to (?:this |the )?model)\b/i.test(
      message,
    )
  )
}

export function noticeTemplateFields(notice: NoticeTemplateFields): Required<NoticeTemplateFields> {
  return {
    titleTemplate: notice.titleTemplate ?? null,
    descriptionTemplate: notice.descriptionTemplate ?? null,
    failureKind: notice.failureKind ?? null,
    routeTemplate: notice.routeTemplate ?? null,
    link: notice.link ?? null,
    detail: notice.detail ?? null,
  }
}

/** A notice as the one line a failed session shows of it, for viewers in another language. */
export function noticeLine(
  notice: NoticeTemplates & { description?: string },
): MessageTemplate | undefined {
  const { titleTemplate: title, description, descriptionTemplate: why } = notice
  if (!title || description === undefined) return title
  return template('joined.detail', { title, detail: why ? oneLine(why) : firstLine(description) })
}

function oneLine({ key, params }: MessageTemplate): MessageTemplate {
  // What a full disk stopped is on the notice's second line.
  if (key === 'notice.stopped.diskFullWithDetail') return template('notice.stopped.diskFull')
  if (!params) return { key }
  const cut = Object.entries(params).map(([name, value]) => [
    name,
    typeof value === 'string' ? firstLine(value) : value,
  ])
  return template(key, Object.fromEntries(cut) as MessageTemplate['params'])
}

/** What a command or a role added to a session, for viewers in another language. */
export function addedTemplate(items: readonly ThreadNoticeAddedTool[]): MessageTemplate {
  return listTemplate(items.map(({ kind, name }) => template(`commands.added.${kind}`, { name })))
}

/**
 * Builds the `not_archived_by_agent` busy notice payload, omitting `noticeCopy` when the work list
 * exceeds `MAX_THREAD_NOTICE_ITEMS` so persisted thread pages stay readable with full text intact.
 */
export function notArchivedBusyNotice(
  byAgent: string,
  work: string,
  workItems?: readonly ThreadNoticeWorkItem[],
): NoticeTemplates & {
  severity: 'info'
  title: string
  description: string
  noticeCopy?: Extract<ThreadNoticeCopy, { kind: 'not_archived_by_agent' }>
} {
  return {
    severity: 'info',
    titleTemplate: template('notice.notArchivedByAgent.title', { agent: byAgent }),
    title: t('notice.notArchivedByAgent.title', { agent: byAgent }),
    descriptionTemplate: template('notice.notArchivedByAgent.description', { work }),
    description: t('notice.notArchivedByAgent.description', { work }),
    ...(!workItems || workItems.length <= MAX_THREAD_NOTICE_ITEMS
      ? {
          noticeCopy: {
            kind: 'not_archived_by_agent' as const,
            agent: byAgent,
            reason: 'busy' as const,
            ...(workItems && workItems.length > 0 ? { work: workItems } : {}),
          },
        }
      : {}),
  }
}
