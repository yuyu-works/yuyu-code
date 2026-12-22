// Inline deliverables list and "Send back" result footer for Personal Agent conversations:
// artifacts open in the right-side Artifact Viewer drawer, workspace files (including specialist
// Bots' files) preview in-place in the right column, and code changes open their session/diff.

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ArrowDown01Icon,
  Copy01Icon,
  Download04Icon,
  File01Icon,
  FolderOpenIcon,
  GitBranchIcon,
  Globe02Icon,
  Layers01Icon,
  PresentationLineChart01Icon,
  TableIcon,
  Tick02Icon,
  ViewIcon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { HandoffReply } from '@shared/bot-handoff-reply'
import type { BotDeliverable, BotDeliverableArtifactType } from '@shared/bots'
import { emitAppEvent } from '@renderer/app/events'
import { Button } from '@renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { toast } from '@renderer/components/ui/toast'
import { exportWith } from '@renderer/features/artifacts/menu-entries'
import {
  canSaveProxiedFolders,
  executeDeliverableArtifactExport,
  resolveDeliverableArtifactAction,
} from '@renderer/features/artifacts/proxy'
import {
  isDeliverableArtifactVisible,
  markdownToPlainText,
  openDeliverableFile,
} from '@renderer/features/bots/personal-deliverables'
import { FileTypeIcon } from '@renderer/features/files/file-type-icon'
import { openGitPane } from '@renderer/features/git/pane/open-pane'
import { flushDraft, readDraft, writeDraft } from '@renderer/features/session/composer/drafts'
import { Glyph } from '@renderer/features/shell/glyph'
import { bytes, clockTime } from '@renderer/lib/format'
import { botHost, errorMessage, hintArtifactHost } from '@renderer/lib/host'
import { onHost } from '@renderer/lib/host-paths'
import { fileManagerName, isWeb } from '@renderer/lib/platform'
import { cn } from '@renderer/lib/utils'
import { artifactListShown, useArtifactsStore } from '@renderer/stores/artifacts'
import { openBotArtifactPreview, openBotSpaceFile, openBotTask } from '@renderer/stores/bot-panel'
import { useBotsStore } from '@renderer/stores/bots'
import { isAway, useOtherHost } from '@renderer/stores/hosts'
import { openSession } from '@renderer/stores/view'
import '@renderer/features/bots/personal-agent.css'

const ARTIFACT_TYPE_ICON: Record<BotDeliverableArtifactType, typeof File01Icon> = {
  page: Globe02Icon,
  document: File01Icon,
  sheet: TableIcon,
  slides: PresentationLineChart01Icon,
  canvas: Layers01Icon,
}

/** The job's files that are still there, by the artifact lists as they stand now. */
function useVisibleDeliverables(
  items: readonly BotDeliverable[],
  botHome: string | null,
): readonly BotDeliverable[] {
  const hasArtifacts = items.some((item) => item.kind === 'artifact')
  useEffect(() => {
    if (!hasArtifacts) return
    artifactListShown(true)
    return () => artifactListShown(false)
  }, [hasArtifacts])
  const list = useArtifactsStore((s) => s.list)
  const deleted = useArtifactsStore((s) => s.deleted)
  const hidden = useArtifactsStore((s) => s.hidden)
  const hostsRead = useArtifactsStore((s) => s.hostsRead)
  const behind = useArtifactsStore((s) => s.behind)
  return useMemo(() => {
    const state = { list, deleted, hidden, hostsRead, behind }
    return items.filter(
      (item) => item.kind !== 'artifact' || isDeliverableArtifactVisible(item, state, botHome),
    )
  }, [items, list, deleted, hidden, hostsRead, behind, botHome])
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
  const botHome = useBotsStore((s) => s.homes[botId] ?? null) ?? botHost(botId)
  const botHomeHost = useOtherHost(botHome)
  const botHomeAway = Boolean(botHome !== null && botHomeHost && isAway(botHomeHost.connection))
  const remoteHost = useOtherHost(item.hostId)
  const actionPlan = resolveDeliverableArtifactAction({
    isWeb,
    botHome,
    botHomeName: botHomeHost?.name ?? null,
    botHomeAway,
    targetHostId: item.hostId,
    sourceHostName: remoteHost?.name ?? null,
    sourceHostKnown: Boolean(remoteHost),
    sourceHostAway: Boolean(remoteHost && isAway(remoteHost.connection)),
    sessionId,
    artifactType: item.artifactType,
    canSaveFolders: canSaveProxiedFolders(),
  })
  const offline = actionPlan.offline
  const offlineHostName = actionPlan.offlineHostName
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
              {offlineHostName
                ? t('personalAgent.deliverables.offlineHint', { host: offlineHostName })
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
  const home = useBotsStore((s) => s.homes[ownerBotId] ?? null) ?? botHost(ownerBotId)
  const homeHost = useOtherHost(home)
  const homeAway = Boolean(home !== null && homeHost && isAway(homeHost.connection))
  const revealWorkspace = useBotsStore((s) => s.revealWorkspace)
  const remoteHost = useOtherHost(item.hostId)
  const remoteAway = Boolean(item.hostId && remoteHost && isAway(remoteHost.connection))
  const offline = homeAway || remoteAway
  const offlineHostName = homeAway ? (homeHost?.name ?? null) : (remoteHost?.name ?? null)
  const canReveal = !isWeb && home === null && !offline

  const open = () => {
    if (offline) {
      toast(
        offlineHostName
          ? t('personalAgent.deliverables.offlineHint', { host: offlineHostName })
          : t('personalAgent.deliverables.offlineGeneric'),
        undefined,
        { tone: 'warning' },
      )
      return
    }
    openDeliverableFile({
      botId,
      ownerBotId,
      relativePath: item.relativePath,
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
              {offlineHostName
                ? t('personalAgent.deliverables.offlineHint', { host: offlineHostName })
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
  ownerBotId,
  item,
}: {
  ownerBotId: string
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
    openBotTask(ownerBotId, 'request', item.requestId)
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
  /** The Personal Agent Bot ID where the right-side preview drawer/column lives. */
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
  const visibleItems = useVisibleDeliverables(items, botHome)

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
        return (
          <CodeChangeDeliverableRow
            key={`code:${item.requestId}`}
            ownerBotId={ownerBotId}
            item={item}
          />
        )
      })}
    </div>
  )
}

/** The foot of a result card of the Personal Agent: the words to send on, then what to do with the result. */
export function PersonalResultFooter({
  botId,
  ownerBotId = botId,
  sessionId,
  title,
  summary,
  reply,
  deliverables,
  failed,
  reassign,
}: {
  botId: string
  ownerBotId?: string
  sessionId: string
  title: string
  summary: string | null
  /** The words the Bot wrote for the user to send on. */
  reply?: HandoffReply
  deliverables: readonly BotDeliverable[]
  failed: boolean
  /** The way to give a failed job to another Bot. */
  reassign?: ReactNode
}) {
  const { t } = useTranslation('yuyu')
  const [copiedAt, setCopiedAt] = useState<number | null>(null)
  const botHome = useBotsStore((s) => s.homes[botId] ?? null) ?? botHost(botId)
  const ownerHome = useBotsStore((s) => s.homes[ownerBotId] ?? null) ?? botHost(ownerBotId)
  const revealWorkspace = useBotsStore((s) => s.revealWorkspace)
  const visible = useVisibleDeliverables(deliverables, botHome)

  const primaryArtifact = visible.find(
    (item): item is Extract<BotDeliverable, { kind: 'artifact' }> => item.kind === 'artifact',
  )

  const primaryFile = useMemo(
    () =>
      deliverables.find(
        (item): item is Extract<BotDeliverable, { kind: 'file' }> => item.kind === 'file',
      ) ?? null,
    [deliverables],
  )

  const botHomeHost = useOtherHost(botHome)
  const botHomeAway = Boolean(botHome !== null && botHomeHost && isAway(botHomeHost.connection))
  const ownerHomeHost = useOtherHost(ownerHome)
  const ownerHomeAway = Boolean(
    ownerHome !== null && ownerHomeHost && isAway(ownerHomeHost.connection),
  )
  const primaryArtifactHost = useOtherHost(primaryArtifact?.hostId ?? null)
  const primaryArtifactPlan = primaryArtifact
    ? resolveDeliverableArtifactAction({
        isWeb,
        botHome,
        botHomeName: botHomeHost?.name ?? null,
        botHomeAway,
        targetHostId: primaryArtifact.hostId,
        sourceHostName: primaryArtifactHost?.name ?? null,
        sourceHostKnown: Boolean(primaryArtifactHost),
        sourceHostAway: Boolean(primaryArtifactHost && isAway(primaryArtifactHost.connection)),
        sessionId,
        artifactType: primaryArtifact.artifactType,
        canSaveFolders: canSaveProxiedFolders(),
      })
    : null
  const primaryArtifactOffline = primaryArtifactPlan?.offline ?? false
  const primaryArtifactFolderBlocked = Boolean(
    primaryArtifactPlan &&
    primaryArtifactPlan.route.proxy &&
    !primaryArtifactPlan.exportFormat &&
    !canSaveProxiedFolders(),
  )
  const primaryFileHost = useOtherHost(primaryFile?.hostId ?? null)
  const primaryFileOffline = Boolean(
    ownerHomeAway || (primaryFile?.hostId && primaryFileHost && isAway(primaryFileHost.connection)),
  )
  const canRevealFile = Boolean(primaryFile && !isWeb && ownerHome === null && !primaryFileOffline)

  const askForChanges = () => {
    const prompt = t('personalAgent.deliverables.askChangesDraft', { title })
    const existing = readDraft(sessionId).trim()
    writeDraft(sessionId, existing ? `${existing}\n${prompt}` : prompt)
    flushDraft(sessionId)
    emitAppEvent({ kind: 'draft-written', draft: sessionId })
  }

  const words = useMemo(() => markdownToPlainText(reply?.text ?? ''), [reply])
  const copyWords = () => {
    const plain = words || markdownToPlainText(summary ?? '')
    if (!plain) return
    void navigator.clipboard.writeText(plain).then(
      () => setCopiedAt(Date.now()),
      (error: unknown) => toast(errorMessage(error), undefined, { tone: 'warning' }),
    )
  }

  const openPrimary = () => {
    if (primaryArtifact) {
      openBotArtifactPreview({
        botId,
        artifactId: primaryArtifact.artifactId,
        title: primaryArtifact.title,
        hostId: primaryArtifact.hostId,
        sessionId,
        projectPath: primaryArtifact.projectPath || null,
      })
      return
    }
    if (primaryFile) {
      openDeliverableFile({
        botId,
        ownerBotId,
        relativePath: primaryFile.relativePath,
        openBotSpaceFile,
      })
    }
  }

  const exportPrimaryArtifact = () => {
    if (!primaryArtifact || !primaryArtifactPlan || !primaryArtifactPlan.canExport) return
    exportWith(primaryArtifact.title, () =>
      executeDeliverableArtifactExport({
        plan: primaryArtifactPlan,
        artifactId: primaryArtifact.artifactId,
        version: primaryArtifact.version,
        hintHost: hintArtifactHost,
        directExportAs: window.kettu.artifacts.exportAs,
        directExportFiles: window.kettu.artifacts.export,
      }),
    )
  }

  const copyLabel = words
    ? t('personalAgent.deliverables.sendBackCopyReply')
    : t('personalAgent.deliverables.sendBackCopyResult')
  const hasSendBackActions = Boolean(words || summary || primaryArtifact || primaryFile)

  return (
    <>
      {words && (
        <div className="kpa-reply" data-personal-reply="">
          <div className="kpa-reply__main">
            <span className="kpa-reply__label">{reply?.label}</span>
            <p className="kpa-reply__words">{words}</p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={copyLabel}
            title={copyLabel}
            onClick={copyWords}
          >
            <Glyph icon={Copy01Icon} size={14} />
          </Button>
        </div>
      )}
      <div className="kpa-back-foot">
        {!failed && hasSendBackActions && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button type="button" size="dialog" data-personal-send-back="">
                  {t('personalAgent.deliverables.sendBack')}
                  <Glyph icon={ArrowDown01Icon} size={13} />
                </Button>
              }
            />
            <DropdownMenuContent align="start">
              {(words || summary) && (
                <DropdownMenuItem onClick={copyWords}>
                  <Glyph icon={Copy01Icon} size={14} />
                  {copyLabel}
                </DropdownMenuItem>
              )}
              {(primaryArtifact || primaryFile) && (
                <DropdownMenuItem
                  disabled={primaryArtifact ? primaryArtifactOffline : primaryFileOffline}
                  onClick={openPrimary}
                >
                  <Glyph icon={ViewIcon} size={14} />
                  {t('personalAgent.deliverables.preview')}
                </DropdownMenuItem>
              )}
              {primaryArtifact && !primaryArtifactFolderBlocked && (
                <DropdownMenuItem
                  disabled={!primaryArtifactPlan?.canExport}
                  onClick={exportPrimaryArtifact}
                >
                  <Glyph icon={Download04Icon} size={14} />
                  {t('personalAgent.deliverables.sendBackExport')}
                </DropdownMenuItem>
              )}
              {canRevealFile && primaryFile && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => {
                      void revealWorkspace(ownerBotId, primaryFile.relativePath).catch(
                        (err: unknown) => toast(errorMessage(err), undefined, { tone: 'warning' }),
                      )
                    }}
                  >
                    <Glyph icon={FolderOpenIcon} size={14} />
                    {t('personalAgent.deliverables.showInFolder', { name: fileManagerName() })}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!failed && (
          <Button type="button" variant="outline" size="dialog" onClick={askForChanges}>
            {t('personalAgent.deliverables.askChanges')}
          </Button>
        )}
        {failed && reassign}
        <span className="kpa-back-foot__grow" />
        {!failed && copiedAt !== null && (
          <span className="kpa-back-foot__sent" role="status">
            <Glyph icon={Tick02Icon} size={13} />
            {t('personalAgent.deliverables.copiedAt', { time: clockTime(copiedAt) })}
          </span>
        )}
      </div>
    </>
  )
}
