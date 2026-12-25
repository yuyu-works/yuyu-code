import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { LocalImportResult } from '@shared/agent-host'
import { randomId } from '@shared/random-id'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@renderer/components/ui/dialog'
import { Bar } from '@renderer/components/ui/bar'
import { Spinner } from '@renderer/components/ui/spinner'
import { errorMessage, hostAt } from '@renderer/lib/host'

const sources = { codex: 'Codex', 'claude-code': 'Claude Code' }
const PAGE_SIZE = 20

export function ImportLocalDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation(['sidebar', 'common'])
  const [id] = useState(() => randomId())
  const [phase, setPhase] = useState<'scan' | 'preview' | 'import' | 'done'>('scan')
  const [result, setResult] = useState<LocalImportResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(0)
  const [stopping, setStopping] = useState(false)
  const [limit, setLimit] = useState(PAGE_SIZE)

  useEffect(() => {
    let active = true
    const off = window.kettu.agents.onEvent((event) => {
      if (event.type === 'sessions.importProgress' && event.id === id) setDone(event.done)
    })
    void hostAt(null, 'sessions.importLocal', { action: 'scan', id }).then(
      (preview) => {
        if (!active || !preview) return
        setResult(preview)
        setPhase('preview')
      },
      (err) => {
        if (active) setError(errorMessage(err))
      },
    )
    return () => {
      active = false
      off()
      void hostAt(null, 'sessions.importLocal', { action: 'cancel', id }).catch(() => {})
    }
  }, [id])

  const start = async () => {
    setDone(0)
    setPhase('import')
    try {
      setResult(await hostAt(null, 'sessions.importLocal', { action: 'import', id }))
      setPhase('done')
    } catch (err) {
      setError(errorMessage(err))
    }
  }
  const close = () => {
    if (phase !== 'import' || error) return onClose()
    if (stopping) return
    setStopping(true)
    void hostAt(null, 'sessions.importLocal', { action: 'cancel', id }).catch((err) =>
      setError(errorMessage(err)),
    )
  }
  const total = result ? result.codex + result.claude : 0
  const finished = phase === 'done'
  const failures = result?.failures ?? []
  const canStart = phase === 'preview' && total > 0 && !error
  const busy = !error && (phase === 'scan' || phase === 'import')
  const status = stopping
    ? t('import.local.stopping')
    : phase === 'import'
      ? t('import.local.progress', { done, total })
      : done
        ? t('import.local.scanned', { done })
        : t('import.local.scanning')

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {finished
              ? t(result?.cancelled ? 'import.local.cancelled' : 'import.local.finished')
              : t('import.local.title')}
          </DialogTitle>
          <DialogDescription>
            {finished && result
              ? t('import.local.summary', {
                  imported: result.imported,
                  skipped: result.skipped,
                  failed: failures.length,
                })
              : t('import.local.preview')}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : busy ? (
          <div className="grid gap-2">
            <span role="status" className="flex items-center gap-2 text-secondary tabular">
              <Spinner className="size-3.5" />
              {status}
            </span>
            {phase === 'import' && (
              <Bar
                value={total > 0 ? (done / total) * 100 : 0}
                now={done}
                max={total}
                label={status}
              />
            )}
          </div>
        ) : (
          result && (
            <>
              {!finished && (
                <div className="grid gap-2">
                  {(['codex', 'claude-code'] as const).map((source) => (
                    <div key={source} className="flex items-center gap-2">
                      <AgentMark agent={source} size={16} />
                      <span className="flex-1">{sources[source]}</span>
                      <span className="text-secondary tabular">
                        {source === 'codex' ? result.codex : result.claude}
                      </span>
                    </div>
                  ))}
                  {result.skipped > 0 && (
                    <p className="text-meta text-tertiary">
                      {t('import.local.duplicates', { skipped: result.skipped })}
                    </p>
                  )}
                  {total === 0 && failures.length === 0 && (
                    <p className="text-secondary">{t('import.local.noNew')}</p>
                  )}
                </div>
              )}
              {result.needsAgent && <p className="text-secondary">{t('import.local.disabled')}</p>}
              {failures.length > 0 && (
                <div className="grid gap-2">
                  <p className="text-danger">
                    {t('import.local.failures', { failed: failures.length })}
                  </p>
                  <ul className="max-h-40 overflow-y-auto overscroll-contain text-meta text-secondary">
                    {failures.slice(0, limit).map(({ source, name, reason }, index) => (
                      <li key={index} className="break-all">
                        {sources[source]} · {name} · {t(`import.local.${reason}`)}
                      </li>
                    ))}
                  </ul>
                  {limit < failures.length && (
                    <Button variant="ghost" size="xs" onClick={() => setLimit(limit + PAGE_SIZE)}>
                      {t('import.local.more')}
                    </Button>
                  )}
                </div>
              )}
            </>
          )
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy && stopping} onClick={close}>
            {busy || canStart ? t('common:actions.cancel') : t('common:actions.done')}
          </Button>
          {canStart && (
            <Button onClick={() => void start()}>
              {t('import.importCount', { count: total })}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
