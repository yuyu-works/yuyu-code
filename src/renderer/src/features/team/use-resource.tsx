import { useRef } from 'react'
import { PASTED_TEXT_CHARS } from '@shared/attachments'
import type { DecryptedResourceVersion, TeamDetailSnapshot } from '@shared/teams'
import { currentNewSessionDraft } from '@renderer/app/actions'
import { emitAppEvent } from '@renderer/app/events'
import { toast } from '@renderer/components/ui/toast'
import { attachPastedText } from '@renderer/features/session/composer/attachments'
import { flushDraft, readDraft, writeDraft } from '@renderer/features/session/composer/drafts'
import { hostOfPath } from '@renderer/lib/host-paths'
import { i18n } from '@renderer/lib/i18n'
import { isWeb } from '@renderer/lib/platform'
import { useTimedValue } from '@renderer/lib/use-timed-value'
import { useProjectsStore } from '@renderer/stores/projects'
import { selectActiveTeam, useTeamsStore } from '@renderer/stores/teams'
import { openNewSession, useViewStore } from '@renderer/stores/view'
import { useTeamWorkspaceText } from './team-i18n'
import { Button } from './team-parts'

interface Preview {
  detail: TeamDetailSnapshot
  projectId: string | null
  resource: DecryptedResourceVersion
}

function usable({ detail, projectId, resource }: Preview) {
  const { summary } = detail
  if (
    isWeb ||
    summary.myDeviceStatus !== 'approved' ||
    summary.removedInfo ||
    summary.deviceNotAllowed ||
    summary.lockState.level !== 'none' ||
    resource.withdrawn ||
    !resource.body
  )
    return false
  if (resource.scope === 'project' && resource.projectId !== projectId) return false
  if (!projectId) return true
  const project = detail.projects.find((item) => item.projectId === projectId)
  return !!project?.myRole && project.lockState.level === 'none'
}

/** A snapshot can change while leaving the team view. Only reuse this exact readable version. */
function current({ detail, projectId, resource }: Preview) {
  const snapshot = useTeamsStore.getState().snapshot
  const latest = snapshot?.byTeamId[detail.summary.teamId]
  if (
    !latest ||
    snapshot?.isWebShrinkOnly ||
    latest.summary.myAccountId !== detail.summary.myAccountId
  )
    return null
  const version = latest.resources.find(
    (item) =>
      item.resourceId === resource.resourceId &&
      item.version === resource.version &&
      item.scope === resource.scope &&
      item.digestHex === resource.digestHex,
  )
  return version && usable({ detail: latest, projectId, resource: version }) ? latest : null
}

async function addToDraft(preview: Preview) {
  if (!current(preview)) return
  const view = useViewStore.getState().main
  if (useTeamsStore.getState().snapshot?.activeTeamId && !(await selectActiveTeam(null))) return
  const detail = current(preview)
  if (!detail || useViewStore.getState().main !== view) return
  const binding = detail.projects.find((item) => item.projectId === preview.projectId)?.localBinding
  const path =
    binding?.status === 'bound' &&
    hostOfPath(binding.localPath) === null &&
    useProjectsStore.getState().projects.some((project) => project.path === binding.localPath)
      ? binding.localPath
      : null
  // A resource is plain user input. Never inherit a remote host or a bot from an earlier draft.
  openNewSession(path, null, false, null)
  if (useViewStore.getState().main.kind !== 'new') return
  const draft = currentNewSessionDraft()
  const { body } = preview.resource
  if (body.length > PASTED_TEXT_CHARS) {
    if (attachPastedText(draft, body, null)) {
      toast(i18n.t('composer:attachments.limit'), undefined, { tone: 'warning' })
      return
    }
  } else {
    const previous = readDraft(draft)
    writeDraft(draft, previous ? previous + '\n\n' + body : body)
  }
  flushDraft(draft)
  emitAppEvent({ kind: 'draft-written', draft })
}

export function ResourceActions(preview: Preview) {
  const { t } = useTeamWorkspaceText(!preview.detail.summary.company)
  const [copied, setCopied] = useTimedValue(false, 1800)
  const opening = useRef(false)
  if (!usable(preview)) return null
  const copy = async () => {
    if (!current(preview)) return
    try {
      await navigator.clipboard.writeText(preview.resource.body)
      setCopied(true)
    } catch {
      toast(i18n.t('common:copyFailed'), undefined, { tone: 'warning' })
    }
  }
  const open = async () => {
    if (opening.current) return
    opening.current = true
    try {
      await addToDraft(preview)
    } finally {
      opening.current = false
    }
  }
  return (
    <div className="yy-team-buttons flex-wrap px-4 py-3">
      <Button size="sm" variant="secondary" onClick={() => void copy()}>
        {t(copied ? 'teamWorkspace.common.copied' : 'teamWorkspace.common.copy')}
      </Button>
      <Button size="sm" variant="secondary" onClick={() => void open()}>
        {t('teamWorkspace.resources.addToDraft')}
      </Button>
      <span className="yy-team-dock-note">{t('teamWorkspace.resources.modelNotice')}</span>
    </div>
  )
}
