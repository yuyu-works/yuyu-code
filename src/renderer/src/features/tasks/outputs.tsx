// What a workflow made, as rows that each open where the thing lives: tall ones on the card a
// conversation keeps for it, short ones on its own page.

import { useEffect, type MouseEvent, type ReactNode } from 'react'
import { File01Icon, Folder01Icon, Link01Icon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { githubReferenceOf, type GitHubReference } from '@shared/git'
import type { TaskDeliverable } from '@shared/workflow'
import { mapWslPathToWindows } from '@shared/wsl-path'
import { GlideList } from '@renderer/components/glide-list'
import { KIND_ICON } from '@renderer/features/artifacts/kinds'
import { artifactKind } from '@renderer/features/artifacts/model'
import { parseFileRef } from '@renderer/features/files/file-refs'
import { nameOf } from '@renderer/features/files/paths'
import { useLocalWslDistroForPath } from '@renderer/features/files/wsl-local'
import { ReferenceIcon } from '@renderer/features/git/gh-reference'
import {
  referenceRepoLabel,
  referenceTitleOf,
  useReferenceData,
} from '@renderer/features/git/gh-reference-data'
import { sessionLinkProps, useLinkSessionId } from '@renderer/features/session/open-link'
import { Glyph } from '@renderer/features/shell/glyph'
import { artifactStanding, useArtifactsStore } from '@renderer/stores/artifacts'
import { openFile, revealFolder, useFilesStore } from '@renderer/stores/files'
import { loadReference } from '@renderer/stores/git'
import { openArtifactTab } from '@renderer/stores/view'
import './outputs.css'

/** Where the rows are, which decides how they look and what a click opens beside. */
interface Place {
  look: 'card' | 'list'
  /** The side panel its documents open in. */
  panel: string
  /** The folder its files are in; null where no Files pane is. */
  projectPath: string | null
  hostId: string | null
}

function keyOf(item: TaskDeliverable): string {
  switch (item.kind) {
    case 'pull_request':
    case 'link':
      return `${item.kind}:${item.url}`
    case 'document':
      return `document:${item.artifactId}`
    case 'file':
      return `file:${item.path}`
  }
}

export function OutputRows({ outputs, ...place }: Place & { outputs: TaskDeliverable[] }) {
  return (
    <GlideList
      rows=".k-out"
      className="k-outs"
      glideClassName="rounded-none bg-(--thread-hover)"
      data-look={place.look}
    >
      {outputs.map((item) => (
        <Output key={keyOf(item)} item={item} {...place} />
      ))}
    </GlideList>
  )
}

function Output({ item, ...place }: Place & { item: TaskDeliverable }) {
  switch (item.kind) {
    case 'pull_request': {
      const reference = githubReferenceOf(item.url)
      return reference ? (
        <PullRow reference={reference} {...place} />
      ) : (
        <Row {...place} icon={<Glyph icon={Link01Icon} />} title={item.url} url={item.url} />
      )
    }
    case 'link':
      return (
        <Row
          {...place}
          icon={<Glyph icon={Link01Icon} />}
          title={item.title}
          detail={item.detail}
          url={item.url}
        />
      )
    case 'document':
      return <DocumentRow item={item} {...place} />
    case 'file':
      return <FileRow item={item} {...place} />
  }
}

/** A pull request: its title once GitHub gave it, with its state in the icon. */
function PullRow({ reference, ...place }: Place & { reference: GitHubReference }) {
  const { t } = useTranslation('git')
  const { data } = useReferenceData(reference, place.hostId)
  useEffect(() => loadReference(reference, false, place.hostId), [reference, place.hostId])
  const title = referenceTitleOf(data, t)
  const label = referenceRepoLabel(reference, t)
  return (
    <Row
      {...place}
      icon={<ReferenceIcon kind={reference.kind} data={data} size={16} />}
      title={title ?? label}
      detail={title ? label : null}
      url={reference.url}
    />
  )
}

function DocumentRow({
  item,
  ...place
}: Place & { item: Extract<TaskDeliverable, { kind: 'document' }> }) {
  const { t } = useTranslation('tasks')
  const summary = useArtifactsStore((s) => s.list?.find((a) => a.id === item.artifactId))
  return (
    <Row
      {...place}
      icon={<Glyph icon={summary ? KIND_ICON[artifactKind(summary)] : File01Icon} />}
      title={item.title}
      detail={
        place.look === 'list' && item.version === 1
          ? null
          : t('deliverables.version', { version: item.version })
      }
      open={() => {
        if (artifactStanding(useArtifactsStore.getState(), item.artifactId) === 'hidden') return
        openArtifactTab(place.panel, item.artifactId, { preview: true })
      }}
    />
  )
}

/**
 * A file or folder: one of the project's in the Files pane, any other in this computer's file
 * manager, and one on another computer nowhere.
 */
function FileRow({ item, ...place }: Place & { item: Extract<TaskDeliverable, { kind: 'file' }> }) {
  const { projectPath, hostId } = place
  const inside = projectPath ? parseFileRef(item.path, projectPath, true) : null
  const wslDistro = useLocalWslDistroForPath(projectPath)
  const knownFolder = useFilesStore(
    (s) =>
      !!projectPath && !!inside && s.byProject[projectPath]?.knownFolders.has(inside.path) === true,
  )
  const folder = inside?.trailingSlash === true || knownFolder
  const path = item.path.replace(/\/+$/, '') || item.path
  const local =
    hostId === null ? item.path : wslDistro ? mapWslPathToWindows(item.path, wslDistro) : null
  const open =
    projectPath && inside
      ? () =>
          folder
            ? revealFolder(projectPath, inside.path)
            : openFile(projectPath, inside.path, null, { preview: true })
      : local
        ? () => void window.kettu.shell.showItem(local)
        : undefined
  return (
    <Row
      {...place}
      icon={<Glyph icon={folder ? Folder01Icon : File01Icon} />}
      title={item.title}
      detail={item.detail ?? (nameOf(path) === item.title ? null : nameOf(path))}
      tip={item.path}
      open={open}
    />
  )
}

function Row({
  look,
  icon,
  title,
  detail = null,
  tip = title,
  url,
  open,
}: Place & {
  icon: ReactNode
  title: string
  detail?: string | null
  tip?: string
  /** A web address, which opens as the thread's links do. */
  url?: string
  open?: () => void
}) {
  const { t } = useTranslation('tasks')
  const sessionId = useLinkSessionId()
  const inner =
    look === 'card' ? (
      <>
        <span className="k-out__icon">{icon}</span>
        <span className="k-out__text">
          <b>{title}</b>
          {detail && <small>{detail}</small>}
        </span>
        {(url || open) && <em>{t('return.open')}</em>}
      </>
    ) : (
      <>
        <span className="k-out__icon">{icon}</span>
        <span className="k-out__text">{title}</span>
        {detail && <em>{detail}</em>}
      </>
    )
  if (url)
    return (
      <a className="k-out" title={tip} {...sessionLinkProps(url, sessionId)}>
        {inner}
      </a>
    )
  if (open)
    return (
      <button
        type="button"
        className="k-out"
        title={tip}
        onClick={(event: MouseEvent) => {
          event.stopPropagation()
          open()
        }}
      >
        {inner}
      </button>
    )
  return (
    <div className="k-out" title={tip}>
      {inner}
    </div>
  )
}
