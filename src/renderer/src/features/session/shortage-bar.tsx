// The tray's row while the session's computer is short of memory or disk space: what is short and
// how much is left, and opened, what uses the most, each with a button where it can be stopped.

import { memo, useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  Alert02Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
} from '@hugeicons/core-free-icons'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import type { HostShortage, ShortageProcess, ShortageStopResult } from '@shared/yuyu/host-shortage'
import { Skeleton } from '@renderer/components/ui/skeleton'
import { diskBytes, memoryBytes, rateText } from '@renderer/features/settings/host-load-text'
import { openHostSettingsItem } from '@renderer/features/settings/host-sections'
import { Glyph } from '@renderer/features/shell/glyph'
import { hostAt } from '@renderer/lib/host'
import { dismissShortage, useShortage } from '@renderer/stores/host-shortage'
import { useOtherHost } from '@renderer/stores/hosts'

export interface ShortageBarProps {
  hostId: string | null
  open: boolean
  onOpenChange(open: boolean): void
}

export const ShortageBar = memo(function ShortageBar({
  hostId,
  open,
  onOpenChange,
}: ShortageBarProps) {
  const { t } = useTranslation('yuyu')
  const { shortage, app } = useShortage(hostId)
  const host = useOtherHost(hostId)?.name ?? null
  const ended = open && !shortage
  useEffect(() => {
    if (ended) onOpenChange(false)
  }, [ended, onOpenChange])
  const notice = app && (
    <div className="ks-row" data-tone="amber" role="status" style={{ height: 'auto' }}>
      <span className="py-1">{t(`shortage.${app}`)}</span>
    </div>
  )
  if (!shortage) return notice ? <div className="ks-tray__section">{notice}</div> : null

  const { memory, disk, processes } = shortage
  const kind = memory && disk ? 'both' : memory ? 'memory' : 'disk'
  const title = host ? t(`shortage.titleOn.${kind}`, { host }) : t(`shortage.title.${kind}`)
  const left =
    memory && disk
      ? t('shortage.leftBoth', {
          memory: memoryBytes(memory.available),
          disk: diskBytes(disk.free),
        })
      : memory
        ? t('shortage.left', {
            left: memoryBytes(memory.available),
            total: memoryBytes(memory.total),
          })
        : disk
          ? t('shortage.left', { left: diskBytes(disk.free), total: diskBytes(disk.total) })
          : ''
  const largest = memory ? processes?.[0] : undefined
  // With nothing writing a lot there is nothing to open: only freeing space helps the disk.
  const opens = open || memory !== undefined || (processes?.length ?? 0) > 0
  const clean = disk && (
    <button
      type="button"
      className="ks-tray-btn ks-tray-btn--primary"
      onClick={() => {
        onOpenChange(false)
        openHostSettingsItem(hostId, 'storage', null)
      }}
    >
      {t('shortage.clean')}
    </button>
  )

  return (
    <div
      className="ks-tray__section"
      data-section="shortage"
      role={open ? 'group' : 'status'}
      aria-label={title}
    >
      {notice}
      <div className={open ? 'ks-row ks-row--head' : 'ks-row'} data-tone="amber">
        <span className="ks-row__mark" aria-hidden>
          <Glyph icon={Alert02Icon} size={15} />
        </span>
        <span className="ks-row__text" title={`${title} · ${left}`}>
          <b>{title}</b>
          <i aria-hidden>·</i>
          <span>{left}</span>
          {!open && largest && (
            <>
              <i aria-hidden>·</i>
              <span className="ks-row__sub">
                {t('shortage.largest', {
                  name: nameOf(largest, t),
                  size: memoryBytes(largest.memory),
                })}
              </span>
            </>
          )}
        </span>
        <div className="ks-row__end">
          {clean}
          {opens && (
            <button
              type="button"
              className="ks-more"
              aria-expanded={open}
              aria-label={open ? t('shortage.hide') : t('shortage.show')}
              {...(open ? { 'data-tray-collapse': '' } : {})}
              onClick={() => onOpenChange(!open)}
            >
              <span className="ks-shortage__label">
                {open ? t('shortage.hide') : t('shortage.show')}
              </span>
              <Glyph icon={open ? ArrowDown01Icon : ArrowUp01Icon} size={12} />
            </button>
          )}
          <button
            type="button"
            className="ks-ibtn"
            title={t('shortage.dismissNote')}
            aria-label={t('shortage.dismiss')}
            onClick={() => {
              onOpenChange(false)
              dismissShortage(hostId)
            }}
          >
            <Glyph icon={Cancel01Icon} size={14} />
          </button>
        </div>
      </div>
      {open && <ShortageList hostId={hostId} shortage={shortage} />}
    </div>
  )
})

type Outcome = ShortageStopResult['outcome']
type RowState = Outcome | 'stopping' | 'confirming'

interface Row {
  process: ShortageProcess
  state: RowState | null
}

const ENDED: ReadonlySet<RowState | null> = new Set<RowState | null>(['stopped', 'gone'])

/**
 * The rows after a new listing, in the order they first showed, so none moves under the pointer.
 * One that was stopped stays to say so.
 */
function merged(rows: readonly Row[], processes: readonly ShortageProcess[]): Row[] {
  const now = new Map(processes.map((process) => [process.id, process]))
  const kept = rows.flatMap((row) => {
    const process = now.get(row.process.id)
    now.delete(row.process.id)
    if (process) return [{ process, state: row.state }]
    return ENDED.has(row.state) || row.state === 'stopping' ? [row] : []
  })
  return [...kept, ...[...now.values()].map((process) => ({ process, state: null }))]
}

function ShortageList({ hostId, shortage }: { hostId: string | null; shortage: HostShortage }) {
  const { t } = useTranslation('yuyu')
  const { processes } = shortage
  const [seen, setSeen] = useState(processes)
  const [rows, setRows] = useState<Row[]>(() => merged([], processes ?? []))
  if (processes !== seen) {
    setSeen(processes)
    if (processes) setRows(merged(rows, processes))
  }

  const mark = useCallback((id: string, state: RowState | null) => {
    setRows((current) => current.map((row) => (row.process.id === id ? { ...row, state } : row)))
  }, [])
  const stop = useCallback(
    (process: ShortageProcess) => {
      mark(process.id, 'stopping')
      hostAt(hostId, 'host.shortage.stop', {
        id: process.id,
        confirmed: process.stop === 'confirm',
      }).then(
        ({ outcome }) => mark(process.id, outcome),
        () => mark(process.id, 'failed'),
      )
    },
    [hostId, mark],
  )

  if (rows.length === 0) {
    if (processes === null && !shortage.unlisted) {
      return (
        <div className="ks-shortage-list" role="status" aria-label={t('shortage.loading')}>
          {[0, 1, 2].map((index) => (
            <div key={index} className="ks-row">
              <Skeleton className="h-3 w-40" />
            </div>
          ))}
        </div>
      )
    }
    return (
      <div className="ks-row">
        <span className="ks-row__mark" aria-hidden />
        <span className="ks-row__text ks-row__sub">
          {shortage.unlisted
            ? t('shortage.unlisted')
            : shortage.memory
              ? t('shortage.noneLarge')
              : t('shortage.noneWriting')}
        </span>
      </div>
    )
  }
  return (
    <div className="ks-shortage-list" role="list">
      {rows.map((row) => (
        <ShortageRow key={row.process.id} row={row} onMark={mark} onStop={stop} />
      ))}
    </div>
  )
}

function ShortageRow({
  row: { process, state },
  onMark,
  onStop,
}: {
  row: Row
  onMark(id: string, state: RowState | null): void
  onStop(process: ShortageProcess): void
}) {
  const { t } = useTranslation(['yuyu', 'common'])
  const { id } = process
  const name = nameOf(process, t)
  const asks = process.stop === 'confirm'
  const word = process.kind === 'app' ? t('shortage.quit') : t('shortage.stop')

  if (state === 'confirming') {
    const ask =
      process.kind === 'app' ? t('shortage.quitAsk', { name }) : t('shortage.stopAsk', { name })
    const note = process.terminals
      ? t('shortage.quitTerminals')
      : process.kind === 'app'
        ? t('shortage.quitNote')
        : process.kind === 'simulator'
          ? t('shortage.simulatorNote')
          : t('shortage.stopNote')
    return (
      <div role="listitem" className="ks-row" data-tone="amber">
        <span className="ks-row__mark" aria-hidden>
          <Glyph icon={Alert02Icon} size={15} />
        </span>
        <span className="ks-row__text" role="alert" title={`${ask} ${note}`}>
          <b>{ask}</b>
          <i aria-hidden>·</i>
          <span className="ks-row__sub">{note}</span>
        </span>
        <div className="ks-row__end">
          <button
            type="button"
            className="ks-tray-btn ks-tray-btn--ghost"
            data-tray-cancel-confirm=""
            onClick={() => onMark(id, null)}
          >
            {t('actions.cancel', { ns: 'common' })}
          </button>
          <button
            type="button"
            className="ks-tray-btn ks-tray-btn--danger"
            onClick={() => onStop(process)}
          >
            {word}
          </button>
        </div>
      </div>
    )
  }

  const ended = ENDED.has(state)
  const note = ended ? null : detail(process, t)
  let end: ReactNode = null
  if (ended) {
    end = (
      <span className="ks-shortage__done" role="status">
        <Glyph icon={CheckmarkCircle02Icon} size={13} />
        {state === 'gone'
          ? t('shortage.outcome.gone')
          : process.kind === 'app'
            ? t('shortage.outcome.quit')
            : t('shortage.outcome.stopped')}
      </span>
    )
  } else if (state === 'asked' || state === 'refused') {
    end = (
      <span className="ks-row__sub" role="status">
        {t(`shortage.outcome.${state}`)}
      </span>
    )
  } else if (process.stop) {
    const stopping = state === 'stopping'
    end = (
      <button
        type="button"
        className={`ks-tray-btn ${asks ? 'ks-tray-btn--quiet' : 'ks-tray-btn--danger'}`}
        disabled={stopping}
        aria-label={`${word} ${name}`}
        onClick={() => (asks ? onMark(id, 'confirming') : onStop(process))}
      >
        {stopping ? t('shortage.stopping') : asks ? `${word}…` : word}
      </button>
    )
  }
  return (
    <div role="listitem" className="ks-row" data-item="" data-ended={ended ? '' : undefined}>
      <span className="ks-row__mark" aria-hidden />
      <span className="ks-row__text" title={note ? `${name} · ${note}` : name}>
        <b>{name}</b>
        {note && (
          <>
            <i aria-hidden>·</i>
            <span className="ks-row__sub">{note}</span>
          </>
        )}
        {state === 'failed' && (
          <>
            <i aria-hidden>·</i>
            <span role="alert" className="ks-row__error">
              {t('shortage.outcome.failed')}
            </span>
          </>
        )}
      </span>
      <div className="ks-row__end">
        {!ended && (
          <span className="ks-shortage__size">
            {process.writing === undefined
              ? memoryBytes(process.memory)
              : t('shortage.writing', { rate: rateText(process.writing) })}
          </span>
        )}
        {end}
      </div>
    </div>
  )
}

type Translate = ReturnType<typeof useTranslation<['yuyu', 'common']>>['t']

/** A simulated device is named as one, or it reads like the phone itself. */
function nameOf({ kind, name }: ShortageProcess, t: TFunction<'yuyu'>): string {
  return kind === 'simulator' ? t('shortage.simulator', { name }) : name
}

/** Whose it is, and what stopping it does, or why it cannot be stopped here. */
function detail(process: ShortageProcess, t: Translate): string {
  const { kind, stop, session, count } = process
  const parts: string[] = []
  if (session) {
    const title = session.title ?? t('shortage.untitled')
    parts.push(
      session.others > 0
        ? t('shortage.sessions', { title, count: session.others })
        : t('shortage.session', { title }),
    )
  }
  if (kind === 'self' || kind === 'system' || kind === 'shell') {
    parts.push(t(`shortage.kept.${kind}`))
  } else if (!stop) {
    parts.push(t(process.holdsHost ? 'shortage.kept.holds' : 'shortage.kept.elsewhere'))
  } else if (kind === 'agent') {
    parts.push(session?.busy ? t('shortage.agentBusy') : t('shortage.agentIdle'))
  } else if (kind === 'command') {
    parts.push(stop === 'now' ? t('shortage.command') : t('shortage.commandElsewhere'))
  } else {
    parts.push(t('shortage.processes', { count }))
  }
  return parts.join(' · ')
}
