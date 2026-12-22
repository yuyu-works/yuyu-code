// Inline deliverables list for Personal Agent conversations: artifacts open in the right-side
// Artifact Viewer drawer (preview & export), files open in the right-side Bot file preview, and
// code changes open their work session / diff view.

import { useMemo, useState } from 'react'
import {
  Copy01Icon,
  File01Icon,
  FolderOpenIcon,
  GitBranchIcon,
  Globe02Icon,
  Layers01Icon,
  PresentationLineChart01Icon,
  TableIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { emitAppEvent } from '@renderer/app/events'
import { Button } from '@renderer/components/ui/button'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { toast } from '@renderer/components/ui/toast'
import { FileTypeIcon } from '@renderer/features/files/file-type-icon'
import { openGitPane } from '@renderer/features/git/pane/open-pane'
import { flushDraft, readDraft, writeDraft } from '@renderer/features/session/composer/drafts'
import { Glyph } from '@renderer/features/shell/glyph'
import {
  isDeliverableArtifactVisible,
  openDeliverableFile,
} from '@renderer/features/bots/personal-deliverables'
import { bytes } from '@renderer/lib/format'
import { botHost, errorMessage } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { fileManagerName, isWeb } from '@renderer/lib/platform'
import { cn } from '@renderer/lib/utils'
import type { BotDeliverable, BotDeliverableArtifactType } from '@shared/bots'
import { useArtifactsStore } from '@renderer/stores/artifacts'
import { openBotArtifactPreview, openBotSpaceFile, openBotTask } from '@renderer/stores/bot-panel'
import { useBotsStore } from '@renderer/stores/bots'
import { isAway, useOtherHost } from '@renderer/stores/hosts'
import { openBot, openSession } from '@renderer/stores/view'
import '@renderer/features/bots/personal-agent.css'

const ARTIFACT_TYPE_ICON: Record<BotDeliverableArtifactType, typeof File01Icon> = {
  page: Globe02Icon,
  document: File01Icon,
  sheet: TableIcon,
  slides: PresentationLineChart01Icon,
  canvas: Layers01Icon,
}

function ArtifactDeliverableRow({
  botId,
  sessionId,
  item,
}: {
  botId: string
  sessionId?: string
  item: Extract<BotDeliverable, { kind: 'artifact' }>
}) {
  const { t } = useTranslation('yuyu')
  const remoteHost = useOtherHost(item.hostId)
  const offline = Boolean(item.hostId && remoteHost && isAway(remoteHost.connection))
  const kindLabel = t(`personalAgent.deliverables.kinds.${item.artifactType}`)
  const versionLabel = t('personalAgent.deliverables.version', { version: item.version })

  const open = () => {
    openBotArtifactPreview({
      botId,
      artifactId: item.artifactId,
      title: item.title,
      hostId: item.hostId,
      ...(sessionId ? { sessionId } : {}),
      projectPath: item.projectPath || null,
    })
  }

  return (
    <div className="kpa-deliv-row" data-deliverable-kind="artifact">
      <span className="kpa-deliv-row__ic" aria-hidden>
        <Glyph icon={ARTIFACT_TYPE_ICON[item.artifactType]} size={18} />
      </span>
      <span className="kpa-deliv-row__main">
        <span className="kpa-deliv-row__name" title={item.title}>
          {item.title}
        </span>
        <span className="kpa-deliv-row__meta">
          <span>
            {kindLabel} · {versionLabel}
          </span>
          {remoteHost?.name && !offline && <span>· {remoteHost.name}</span>}
          {offline && (
            <span className="kpa-deliv-row__offline">
              ·{' '}
              {remoteHost?.name
                ? t('personalAgent.deliverables.offlineHint', { host: remoteHost.name })
                : t('personalAgent.deliverables.offlineGeneric')}
            </span>
          )}
        </span>
      </span>
      <span className="kpa-deliv-row__acts">
        <Button type="button" variant="ghost" size="dialog" onClick={open}>
          {t('personalAgent.deliverables.open')}
        </Button>
      </span>
    </div>
  )
}

function FileDeliverableRow({
  botId,
  ownerBotId,
  item,
}: {
  /** The Personal Agent workbench currently open (or receiving Bot). */
  botId: string
  /** The Bot whose workspace holds `item.relativePath`. */
  ownerBotId: string
  item: Extract<BotDeliverable, { kind: 'file' }>
}) {
  const { t } = useTranslation('yuyu')
  const home = useBotsStore((s) => s.homes[ownerBotId] ?? null)
  const revealWorkspace = useBotsStore((s) => s.revealWorkspace)
  const remoteHost = useOtherHost(item.hostId)
  const offline = Boolean(item.hostId && remoteHost && isAway(remoteHost.connection))
  const canReveal = !isWeb && home === null && !offline

  const open = () => {
    if (offline) {
      toast(
        remoteHost?.name
          ? t('personalAgent.deliverables.offlineHint', { host: remoteHost.name })
          : t('personalAgent.deliverables.offlineGeneric'),
        undefined,
        { tone: 'warning' },
      )
      return
    }
    void openDeliverableFile({
      botId,
      ownerBotId,
      relativePath: item.relativePath,
      canReveal,
      revealWorkspace,
      openBot,
      openBotSpaceFile,
    })
  }

  return (
    <div className="kpa-deliv-row" data-deliverable-kind="file">
      <span className="kpa-deliv-row__ic" aria-hidden>
        <FileTypeIcon path={item.name} />
      </span>
      <span className="kpa-deliv-row__main">
        <span className="kpa-deliv-row__name" title={item.name}>
          {item.name}
        </span>
        <span className="kpa-deliv-row__meta">
          {item.bytes > 0 && <span>{bytes(item.bytes)}</span>}
          {offline && (
            <span className="kpa-deliv-row__offline">
              {remoteHost?.name
                ? t('personalAgent.deliverables.offlineHint', { host: remoteHost.name })
                : t('personalAgent.deliverables.offlineGeneric')}
            </span>
          )}
        </span>
      </span>
      <span className="kpa-deliv-row__acts">
        {canReveal && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('personalAgent.deliverables.showInFolder', { name: fileManagerName() })}
            title={t('personalAgent.deliverables.showInFolder', { name: fileManagerName() })}
            onClick={() => {
              void revealWorkspace(ownerBotId, item.relativePath).catch((err: unknown) =>
                toast(errorMessage(err), undefined, { tone: 'warning' }),
              )
            }}
          >
            <Glyph icon={FolderOpenIcon} size={14} />
          </Button>
        )}
        <Button type="button" variant="ghost" size="dialog" disabled={offline} onClick={open}>
          {t('personalAgent.deliverables.open')}
        </Button>
      </span>
    </div>
  )
}

function CodeChangeDeliverableRow({
  botId,
  item,
}: {
  botId: string
  item: Extract<BotDeliverable, { kind: 'code_change' }>
}) {
  const { t } = useTranslation('yuyu')
  const req = useBotsStore((s) => s.requestsById[item.requestId])
  const title =
    req?.delivery?.summary || req?.title || t('personalAgent.deliverables.codeChangeTitle')
  const open = () => {
    if (req?.sessionId && req.projectPath) {
      const project = onHost(req.targetHostId, req.projectPath)
      openSession(req.sessionId, project)
      openGitPane(project, { tab: 'commits', panel: req.sessionId })
      return
    }
    openBotTask(botId, 'request', item.requestId)
  }

  return (
    <div className="kpa-deliv-row" data-deliverable-kind="code_change">
      <span className="kpa-deliv-row__ic" aria-hidden>
        <Glyph icon={GitBranchIcon} size={17} />
      </span>
      <span className="kpa-deliv-row__main">
        <span className="kpa-deliv-row__name" title={title}>
          {title}
        </span>
        {req && (
          <span className="kpa-deliv-row__meta">
            <span>{req.projectName}</span>
            {req.branch && <span>· {req.branch}</span>}
          </span>
        )}
      </span>
      <span className="kpa-deliv-row__acts">
        <Button type="button" variant="ghost" size="dialog" onClick={open}>
          {t('personalAgent.deliverables.viewCodeChanges')}
        </Button>
      </span>
    </div>
  )
}

/** Renders a list of normalized deliverables (or skeleton rows while loading). */
export function PersonalDeliverablesList({
  botId,
  ownerBotId,
  sessionId,
  items,
  loading = false,
  variant = 'indent',
}: {
  /** The Personal Agent Bot ID where the Artifact Viewer drawer lives. */
  botId: string
  /** The Bot ID owning workspace files (equals `botId` for self-work, or specialist Bot for handoffs). */
  ownerBotId: string
  /** Optional parent Bot session ID scoping cross-host deliverable artifact proxy reads. */
  sessionId?: string
  items: readonly BotDeliverable[]
  loading?: boolean
  variant?: 'indent' | 'standalone'
}) {
  const { t } = useTranslation('yuyu')
  const botHome = useBotsStore((s) => s.homes[botId] ?? null) ?? botHost(botId)
  const artifactsList = useArtifactsStore((s) => s.list)
  const artifactsDeleted = useArtifactsStore((s) => s.deleted)
  const artifactsHidden = useArtifactsStore((s) => s.hidden)
  const artifactsHostsRead = useArtifactsStore((s) => s.hostsRead)
  const visibleItems = useMemo(() => {
    const state = {
      list: artifactsList,
      deleted: artifactsDeleted,
      hidden: artifactsHidden,
      hostsRead: artifactsHostsRead,
    }
    return items.filter(
      (item) => item.kind !== 'artifact' || isDeliverableArtifactVisible(item, state, botHome),
    )
  }, [items, artifactsList, artifactsDeleted, artifactsHidden, artifactsHostsRead, botHome])

  if (loading) {
    return (
      <div
        className={cn(
          'kpa-deliv-wrap',
          variant === 'indent' ? 'kpa-deliv-wrap--indent' : 'kpa-deliv-wrap--standalone',
        )}
        aria-busy="true"
        aria-label={t('personalAgent.deliverables.loading')}
      >
        {[0, 1].map((idx) => (
          <div key={idx} className="kpa-deliv-row">
            <Skeleton className="h-[34px] w-[30px] rounded-sm" />
            <span className="kpa-deliv-row__main gap-1.5">
              <Skeleton className="h-3.5 w-44" />
              <Skeleton className="h-2.5 w-28" />
            </span>
          </div>
        ))}
      </div>
    )
  }
  if (visibleItems.length === 0) return null
  return (
    <div
      className={cn(
        'kpa-deliv-wrap',
        variant === 'indent' ? 'kpa-deliv-wrap--indent' : 'kpa-deliv-wrap--standalone',
      )}
      data-personal-deliverables=""
    >
      {visibleItems.map((item) => {
        if (item.kind === 'artifact') {
          return (
            <ArtifactDeliverableRow
              key={`art:${item.artifactId}`}
              botId={botId}
              sessionId={sessionId}
              item={item}
            />
          )
        }
        if (item.kind === 'file') {
          return (
            <FileDeliverableRow
              key={`file:${item.relativePath}`}
              botId={botId}
              ownerBotId={ownerBotId}
              item={item}
            />
          )
        }
        return <CodeChangeDeliverableRow key={`code:${item.requestId}`} botId={botId} item={item} />
      })}
    </div>
  )
}

/** Action footer under a Personal Agent result card: preview primary deliverable, copy summary, ask for changes. */
export function PersonalResultFooter({
  botId,
  sessionId,
  title,
  summary,
  deliverables,
  failed,
  onReassign,
}: {
  botId: string
  sessionId: string
  title: string
  summary: string | null
  deliverables: readonly BotDeliverable[]
  failed: boolean
  onReassign?: () => void
}) {
  const { t } = useTranslation('yuyu')
  const [copied, setCopied] = useState(false)
  const botHome = useBotsStore((s) => s.homes[botId] ?? null) ?? botHost(botId)
  const artifactsList = useArtifactsStore((s) => s.list)
  const artifactsDeleted = useArtifactsStore((s) => s.deleted)
  const artifactsHidden = useArtifactsStore((s) => s.hidden)
  const artifactsHostsRead = useArtifactsStore((s) => s.hostsRead)

  const primaryArtifact = useMemo(() => {
    const state = {
      list: artifactsList,
      deleted: artifactsDeleted,
      hidden: artifactsHidden,
      hostsRead: artifactsHostsRead,
    }
    return deliverables.find(
      (item): item is Extract<BotDeliverable, { kind: 'artifact' }> =>
        item.kind === 'artifact' && isDeliverableArtifactVisible(item, state, botHome),
    )
  }, [deliverables, artifactsList, artifactsDeleted, artifactsHidden, artifactsHostsRead, botHome])

  const askForChanges = () => {
    const prompt = t('personalAgent.deliverables.askChangesDraft', { title })
    const existing = readDraft(sessionId).trim()
    writeDraft(sessionId, existing ? `${existing}\n${prompt}` : prompt)
    flushDraft(sessionId)
    emitAppEvent({ kind: 'draft-written', draft: sessionId })
  }

  const copySummary = () => {
    if (!summary) return
    void navigator.clipboard
      ?.writeText(summary)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1800)
      })
      .catch(() => {})
  }

  return (
    <div className="kpa-back-foot">
      {!failed && primaryArtifact && (
        <Button
          type="button"
          size="dialog"
          onClick={() => {
            openBotArtifactPreview({
              botId,
              artifactId: primaryArtifact.artifactId,
              title: primaryArtifact.title,
              hostId: primaryArtifact.hostId,
              sessionId,
              projectPath: primaryArtifact.projectPath || null,
            })
          }}
        >
          {t('personalAgent.deliverables.preview')}
        </Button>
      )}
      {!failed && (
        <Button type="button" variant="outline" size="dialog" onClick={askForChanges}>
          {t('personalAgent.deliverables.askChanges')}
        </Button>
      )}
      {failed && onReassign && (
        <Button type="button" variant="outline" size="dialog" onClick={onReassign}>
          {t('personalAgent.ticket.giveToOther')}
        </Button>
      )}
      {summary && !failed && (
        <Button type="button" variant="ghost" size="dialog" onClick={copySummary}>
          <Glyph icon={copied ? Tick02Icon : Copy01Icon} size={13} />
          {copied
            ? t('personalAgent.deliverables.copied')
            : t('personalAgent.deliverables.copySummary')}
        </Button>
      )}
      <span className="kpa-back-foot__grow" />
    </div>
  )
}
