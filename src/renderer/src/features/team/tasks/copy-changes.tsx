import { useEffect, useState } from 'react'
import type { CopyRequest, TeamCopyChanges, TeamCopyFile, TeamTaskErrorCode } from '@shared/teams'
import { Diff } from '@renderer/features/session/markdown'
import { storageBytes } from '@renderer/lib/format'
import { useTeamDetail } from '@renderer/stores/teams'
import { Button, TeamQuiet, TeamLine } from '../team-parts'
import { ask } from './client'
import { TaskDialog } from './dialogs'
import { useTaskText } from './text'

function FileChange({ file }: { file: TeamCopyFile }) {
  const t = useTaskText()
  const [open, setOpen] = useState(false)
  const note =
    file.kind === 'text'
      ? storageBytes(file.bytes)
      : t(file.kind === 'binary' ? 'changes.binary' : 'changes.large') +
        ' · ' +
        storageBytes(file.bytes)
  return (
    <li className="min-w-0">
      {file.patch ? (
        <button
          type="button"
          className="yy-copy-file"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="yy-team-mono">{file.path}</span>
          <span>{note}</span>
        </button>
      ) : (
        <div className="yy-copy-file">
          <span className="yy-team-mono">{file.path}</span>
          <span>{note}</span>
        </div>
      )}
      {file.patch && open && (
        <div className="overflow-auto">
          <Diff layout="unified" path={file.path} oldText={null} newText="" patch={file.patch} />
        </div>
      )}
    </li>
  )
}

function Files({ files, title }: { files: TeamCopyFile[]; title: string }) {
  if (!files.length) return null
  return (
    <div className="yy-copy-section">
      <h4>
        {title} · {files.length}
      </h4>
      <ul>
        {files.map((file, i) => (
          <FileChange key={file.path + i} file={file} />
        ))}
      </ul>
    </div>
  )
}

export function CopyChanges({ request, secondary }: { request: CopyRequest; secondary?: boolean }) {
  const t = useTaskText()
  const { teamId, projectId, taskId, attemptId, myAccountId } = request
  const summary = useTeamDetail(teamId)?.summary
  const [data, setData] = useState<TeamCopyChanges>()
  const [error, setError] = useState<TeamTaskErrorCode>()
  const [reading, setReading] = useState(true)
  const [reload, setReload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [saved, setSaved] = useState<boolean>()
  const expired = summary?.connection === 'signed-out'
  const allowed = summary?.myAccountId === myAccountId
  useEffect(() => {
    if (!allowed || expired) return
    let live = true
    void ask((client) =>
      client.copyChanges({ teamId, projectId, taskId, attemptId, myAccountId }),
    ).then((result) => {
      if (!live) return
      setReading(false)
      if (result.ok) {
        setData(result.data)
        setError(undefined)
      } else setError(result.code)
    })
    return () => {
      live = false
    }
  }, [teamId, projectId, taskId, attemptId, myAccountId, allowed, expired, reload])
  const problem =
    expired || error === 'signed_out' || error === 'reauth_required'
      ? 'expired'
      : !allowed || error === 'account_changed' || error === 'no_access' || error === 'not_allowed'
        ? 'denied'
        : error === 'not_found'
          ? 'gone'
          : error
            ? 'failed'
            : null
  const visible = !problem || problem === 'failed' ? data : undefined
  async function save() {
    if (!visible?.patch || saving) return
    setSaving(true)
    try {
      // Save precisely the snapshot that the member reviewed, even if the folder changed since.
      const result = await window.kettu.dialogs.exportFile('team-task.patch', visible.patch)
      setSaved(result ? true : undefined)
    } catch {
      setSaved(false)
    } finally {
      setSaving(false)
      setConfirm(false)
    }
  }
  return (
    <section aria-label={t('changes.title')} className="yy-copy-changes">
      {summary?.connection === 'offline' && <TeamQuiet text={t('changes.offline')} />}
      <TeamLine title={t('changes.title')}>
        <Button
          size="sm"
          variant="secondary"
          disabled={!allowed || expired || saving || reading}
          onClick={() => {
            setReading(true)
            setSaved(undefined)
            setReload((n) => n + 1)
          }}
        >
          {t(error ? 'changes.retry' : 'changes.refresh')}
        </Button>
      </TeamLine>
      {reading && !expired && allowed && (
        <TeamQuiet text={<span role="status">{t('changes.loading')}</span>} />
      )}
      {problem && <TeamQuiet text={<span role="alert">{t(`changes.${problem}`)}</span>} />}
      {visible && (
        <>
          <Files title={t('changes.committed')} files={visible.committed} />
          <Files title={t('changes.pending')} files={visible.pending} />
          {visible.limited ? (
            <TeamQuiet text={t('changes.limited')} />
          ) : !visible.fileCount ? (
            <TeamQuiet
              text={t(
                visible.committed.length || visible.pending.length
                  ? 'changes.net'
                  : 'changes.empty',
              )}
            />
          ) : (
            <>
              {visible.sensitive && (
                <TeamQuiet text={<span role="alert">{t('changes.warning')}</span>} />
              )}
              <TeamQuiet text={t('changes.files', { n: visible.fileCount })}>
                <Button
                  size="sm"
                  variant={secondary ? 'secondary' : 'primary'}
                  disabled={reading || saving || !!problem}
                  onClick={() => setConfirm(true)}
                >
                  {t('changes.export')}
                </Button>
              </TeamQuiet>
              {saved !== undefined && (
                <TeamQuiet
                  text={
                    <span role="status">{t(saved ? 'changes.saved' : 'changes.saveFailed')}</span>
                  }
                />
              )}
              {confirm && (
                <TaskDialog
                  open
                  title={t('changes.export')}
                  body={t('changes.files', { n: visible.fileCount })}
                  keep={t('changes.cancel')}
                  action={t('changes.save')}
                  sending={saving}
                  failure={null}
                  onAct={() => void save()}
                  onClose={() => setConfirm(false)}
                >
                  {visible.sensitive && (
                    <p role="alert" className="text-small text-danger">
                      {t('changes.warning')}
                    </p>
                  )}
                </TaskDialog>
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}
