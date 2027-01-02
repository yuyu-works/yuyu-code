// What this computer can still do about the conversation a workflow started from, once it is not
// simply there: archived, away, deleted, or never kept by an older host.

import { useState, type ReactNode } from 'react'
import {
  Archive03Icon,
  Delete02Icon,
  HelpCircleIcon,
  Unlink04Icon,
  WifiDisconnected01Icon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import { artifactLink } from '@shared/artifact-links'
import type { TaskDeliverable, TaskSummary, TaskView } from '@shared/workflow'
import { unarchiveSession } from '@renderer/app/actions'
import { emitAppEvent } from '@renderer/app/events'
import { Button } from '@renderer/components/ui/button'
import { toast } from '@renderer/components/ui/toast'
import {
  attachArtifactToDraft,
  droppedArtifact,
} from '@renderer/features/session/composer/artifact-attachments'
import {
  newSessionDraftId,
  readDraft,
  writeDraft,
} from '@renderer/features/session/composer/drafts'
import { Glyph } from '@renderer/features/shell/glyph'
import { HostAwayAction } from '@renderer/features/shell/host-away-action'
import { errorMessage } from '@renderer/lib/host'
import { hostOfPath } from '@renderer/lib/host-paths'
import { i18n } from '@renderer/lib/i18n'
import { openSessionHome } from '@renderer/features/bots/open-bot-chat'
import { useSessionsStore } from '@renderer/stores/sessions'
import { openNewSession } from '@renderer/stores/view'
import type { SourceState } from './use-workflow-source'
import './source-notice.css'

/** Something to know before reading on, across the width of the page: its icon carries the tone. */
export function Notice({
  icon,
  tone = 'wait',
  title,
  body,
  action,
}: {
  icon: IconSvgElement
  tone?: 'wait' | 'bad'
  title: ReactNode
  body?: ReactNode
  action?: ReactNode
}) {
  return (
    <div role="status" className="k-wfn" data-tone={tone}>
      <Glyph icon={icon} size={18} className="k-wfn__icon" />
      <span className="k-wfn__text">
        <b>{title}</b>
        {body && <small>{body}</small>}
      </span>
      {action}
    </div>
  )
}

/** One output of a workflow as a line of a message, for what no attachment stands for. */
function outputLine(item: TaskDeliverable): string {
  switch (item.kind) {
    case 'pull_request':
      return item.url
    case 'link':
      return `${item.title} ${item.url}`
    case 'file':
      return item.path
    case 'document':
      return `[${item.title}](${artifactLink(item.artifactId)})`
  }
}

/** Opens a new conversation holding what the workflow made, with a line written but not sent. */
function carryOn(task: TaskSummary, outputs: readonly TaskDeliverable[]): void {
  const draft = newSessionDraftId({ projectPath: task.projectPath })
  const lines = [i18n.t('tasks:return.draft', { title: task.title })]
  for (const item of outputs) {
    const artifact = item.kind === 'document' ? droppedArtifact(item.artifactId) : null
    if (artifact) attachArtifactToDraft(draft, artifact)
    else lines.push(outputLine(item))
  }
  const text = lines.join('\n')
  const written = readDraft(draft)
  if (!written.includes(text)) writeDraft(draft, [written, text].filter(Boolean).join('\n\n'))
  openNewSession(task.projectPath, null, false, hostOfPath(task.projectPath))
  emitAppEvent({ kind: 'draft-written', draft, focus: true })
}

interface Lack {
  icon: IconSvgElement
  title: string
  body?: string
  action: ReactNode
}

/** What is missing of the conversation, in words, with the one thing to do about it. */
function useLack(
  task: TaskSummary,
  view: TaskView | undefined,
  source: SourceState,
  primary: boolean,
): Lack | null {
  const { t } = useTranslation('tasks')
  const [busy, setBusy] = useState(false)
  const button = (label: string, onClick: () => void, disabled = busy) => (
    <Button
      size="sm"
      variant={primary ? 'default' : 'outline'}
      className="k-wfn__btn"
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </Button>
  )
  const outputs = view?.deliverables ?? []
  const carry = outputs.length
    ? button(t('return.carry'), () => carryOn(task, outputs), !view)
    : button(t('page.newSession'), () =>
        openNewSession(task.projectPath, null, false, hostOfPath(task.projectPath)),
      )
  switch (source.kind) {
    case 'archived': {
      const { session } = source
      const restore = async () => {
        setBusy(true)
        try {
          await unarchiveSession(session)
          const restored = useSessionsStore.getState().byId[session.id] ?? {
            ...session,
            archivedAt: null,
          }
          openSessionHome(restored)
        } catch (error) {
          toast(errorMessage(error))
        } finally {
          setBusy(false)
        }
      }
      const returns = task.status === 'running' || task.status === 'done'
      return {
        icon: Archive03Icon,
        title: t('return.archived'),
        body: t(returns ? 'return.restoreBody' : 'return.restoreOnly'),
        action: button(t('return.restore'), () => void restore()),
      }
    }
    case 'away':
      return {
        icon: WifiDisconnected01Icon,
        title: t('return.offline', { name: source.host.name }),
        body: t(task.from ? 'return.snapshot' : 'return.snapshotOnly'),
        action: (
          <HostAwayAction
            connection={source.host.connection}
            hostId={source.host.id}
            isWsl={source.host.wsl !== undefined}
            className="k-wfn__btn"
          />
        ),
      }
    case 'deleted':
      return {
        icon: Delete02Icon,
        title: t('return.deleted'),
        body: t(outputs.length ? 'return.deletedBody' : 'return.deletedEmpty'),
        action: carry,
      }
    case 'missing':
      return {
        icon: Unlink04Icon,
        title: t('return.missing'),
        body: t('return.missingBody'),
        action: carry,
      }
    case 'unknown':
      return {
        icon: HelpCircleIcon,
        title: t('return.checkSource'),
        action: button(t('page.retry'), source.retry),
      }
    default:
      return null
  }
}

interface Props {
  task: TaskSummary
  view: TaskView | undefined
  source: SourceState
}

/** Over the workflow, while its conversation is not simply there. */
export function SourceNotice({ task, view, source }: Props) {
  const lack = useLack(task, view, source, false)
  return lack && <Notice {...lack} />
}

const SENTENCE_END = /(?<=\u3002)|(?<=\.)\s+/

/** In place of a conversation that is gone: what became of it, and how to go on without it. */
export function LostSource({ task, view, source }: Props) {
  const lack = useLack(task, view, source, true)
  if (!lack) return null
  return (
    <div className="k-wfl">
      <span className="k-wfl__tile">
        <Glyph icon={lack.icon} size={22} />
      </span>
      <h2>{lack.title}</h2>
      <p>
        {lack.body?.split(SENTENCE_END).map((sentence) => (
          <span key={sentence}>{sentence}</span>
        ))}
      </p>
      {lack.action}
    </div>
  )
}
