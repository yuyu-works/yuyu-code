import { useRef, useState, useLayoutEffect, useMemo, type ReactNode, type RefObject } from 'react'
import { useUiScale } from '@renderer/lib/ui-scale'
import { useTranslation } from 'react-i18next'
import { Search01Icon, ArrowDown01Icon, Cancel01Icon } from '@hugeicons/core-free-icons'
import { agents, listGroups, kindOf, type Segment } from '@shared/yuyu/usage-accounts'
import { Dropdown, Icon } from '@renderer/components/affect/app-shell'
import { SegmentedControl } from '@renderer/components/affect/segmented-control'
import { AGENT_NAMES } from '@renderer/stores/agents'
import { useLabels, ordinal, type Account, type Board } from './yuyu-board'
import { AccountGrid, Legend, GroupName } from './yuyu-grid'
import { Side, Slot, Summary } from './yuyu-summary'

export function Search({ board: b }: { board: Board }) {
  const { t } = useTranslation('usage')
  const { t: y } = useTranslation('yuyu')
  const choices = [
    { id: '', label: t('page.allAgents') },
    ...b.choices.map(({ agent }) => ({
      id: agent!,
      label: AGENT_NAMES[agent as keyof typeof AGENT_NAMES] ?? agent!,
    })),
  ]
  const placeholder = y('usagePage.findN', { n: b.all.length })
  return (
    <>
      <label className="y-find">
        <Icon icon={Search01Icon} size={14} />
        <input
          type="search"
          aria-label={placeholder}
          placeholder={placeholder}
          value={b.query}
          onChange={(e) => b.update({ query: e.target.value })}
        />
      </label>
      <Dropdown
        align="start"
        title={t('page.agents')}
        items={choices.map(({ label, id }) => ({
          label,
          checked: b.agent === id,
          onSelect: () => b.update({ agent: id }),
        }))}
        trigger={({ open, toggle }) => (
          <button type="button" className="k-u-qpick" aria-expanded={open} onClick={toggle}>
            <b>{choices.find((c) => c.id === b.agent)?.label ?? t('page.allAgents')}</b>
            <Icon icon={ArrowDown01Icon} size={13} />
          </button>
        )}
      />
    </>
  )
}
export function LayoutSwitch({ board: b }: { board: Board }) {
  const { t } = useTranslation('yuyu')
  return (
    <SegmentedControl<'cards' | 'list'>
      aria-label={t('usagePage.layout')}
      variant="tray"
      size="md"
      value={b.mode}
      onChange={b.setMode}
      options={[
        { value: 'cards', label: t('usagePage.cards') },
        { value: 'list', label: t('usagePage.list') },
      ]}
    />
  )
}

type Root = RefObject<HTMLDivElement | null>
type Props = {
  board: Board
  now: number
  flat: boolean
  root?: Root
  pinned?: number
  items: Account[]
  render: (a: Account, index: number) => ReactNode
}
type Entry =
  | { account: Account; index: number }
  | { section: Segment; total: number; more: boolean; slot?: number }
  | { ok: Account[] }
function useViewport(root: Root | undefined, large: boolean, total: number) {
  const ref = useRef<HTMLDivElement>(null)
  const scale = useUiScale()
  const stride = (large ? 190 : 32) * scale
  const [range, setRange] = useState({ start: 0, end: 32, cols: 3 })
  useLayoutEffect(() => {
    const el = ref.current
    // A child layout effect can run before the parent scroll ref is attached.
    const port = root?.current ?? el?.closest<HTMLDivElement>('.k-u')
    if (!port || !el) return
    function measure() {
      if (!el || !port) return
      const top = port.getBoundingClientRect().top - el.getBoundingClientRect().top
      const cols = large
        ? el.clientWidth < 480 * scale
          ? 1
          : el.clientWidth < 740 * scale || port.clientWidth <= 940 * scale
            ? 2
            : 3
        : 1
      const start = Math.max(0, Math.floor(top / stride) - (large ? 1 : 5)) * cols
      const end =
        Math.max(0, Math.ceil((top + port.clientHeight) / stride) + (large ? 1 : 5)) * cols
      setRange((prev) =>
        prev.start === start && prev.end === end && prev.cols === cols
          ? prev
          : { start, end, cols },
      )
    }
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(port)
    if (el.parentElement) resize.observe(el.parentElement)
    port.addEventListener('scroll', measure, { passive: true })
    return () => {
      resize.disconnect()
      port.removeEventListener('scroll', measure)
    }
  }, [large, root, total, stride, scale])
  return { ref, stride, ...range }
}

// Keep the sortable source mounted when scrolling beyond the overscan. Include
// its complete grid row so the cards in view stay in their original columns.
function visibleRows(
  total: number,
  first: number,
  last: number,
  cols: number,
  stride: number,
  pinned?: number,
) {
  const indices = Array.from({ length: last - first }, (_, i) => first + i)
  let paddingTop = Math.ceil(first / cols) * stride
  let paddingBottom = Math.ceil((total - last) / cols) * stride
  if (pinned !== undefined && (pinned < first || pinned >= last)) {
    const start = Math.floor(pinned / cols) * cols
    const row = Array.from({ length: Math.min(cols, total - start) }, (_, i) => start + i)
    if (pinned < first) {
      indices.unshift(...row)
      paddingTop -= stride
    } else {
      indices.push(...row)
      paddingBottom -= stride
    }
  }
  return { indices, padding: { paddingTop, paddingBottom } }
}

function Cards({ items, root, render, pinned }: Props) {
  const { ref, stride, start, end, cols } = useViewport(root, true, items.length)
  const virtual = items.length > 24
  const first = virtual ? Math.min(start, items.length) : 0
  const last = virtual ? Math.min(items.length, end) : items.length
  const { indices, padding } = visibleRows(items.length, first, last, cols, stride, pinned)
  return (
    <div
      ref={ref}
      className="y-cards"
      data-virtual={virtual || undefined}
      style={{
        gridTemplateColumns: 'repeat(' + cols + ',minmax(0,1fr))',
        ...padding,
      }}
    >
      {indices.map((i) => render(items[i]!, i))}
    </div>
  )
}

function Enough({ items, board }: { items: Account[]; board: Board }) {
  const index = new Map(items.map((a) => [a.id, a]))
  return (
    <div className="y-enough">
      {agents(items, Infinity).map((row) => (
        <button
          key={row.agent}
          type="button"
          onClick={() => board.update({ segment: 'ok', agent: row.agent! })}
        >
          <GroupName row={row} first={index.get(row.ids[0]!)!} />›
        </button>
      ))}
    </div>
  )
}

function Rows({ board: b, now, items, render, root, flat, pinned }: Props) {
  const { t } = useTranslation('yuyu')
  const labels = useLabels()
  const entries = useMemo(() => {
    const result: Entry[] = []
    const grouped = !flat && (b.segment === 'all' || b.segment === 'used')
    for (const g of listGroups(items, b.segment, flat, now, ordinal)) {
      if (grouped)
        result.push({ section: g.key, total: g.total, more: g.total > g.rows.length, slot: g.slot })
      if (grouped && g.key === 'ok') result.push({ ok: items.filter((a) => kindOf(a) === 'ok') })
      g.rows.forEach((account, index) => result.push({ account, index }))
    }
    return result
  }, [b.segment, items, flat, now])
  const { ref, stride, start, end } = useViewport(root, false, entries.length)
  // All expanded sections contain only fixed-height rows. The collapsed overview
  // has at most sixteen rows, plus its agent buttons.
  const overview = !flat && b.segment === 'all'
  const first = overview ? 0 : Math.min(start, entries.length)
  const last = overview ? entries.length : Math.min(end, entries.length)
  const { indices, padding } = visibleRows(entries.length, first, last, 1, stride, pinned)
  return (
    <section className="k-u-card y-table">
      <header className="y-cols">
        <span>{t('usagePage.account')}</span>
        <span>{t('usagePage.plan')}</span>
        <span>{t('usagePage.week')}</span>
        <span>{t('usagePage.hours')}</span>
        <span>{t('usagePage.resetLabel')}</span>
        <span>{t('usagePage.sub')}</span>
      </header>
      <div ref={ref} style={padding}>
        {indices.map((i) => {
          const entry = entries[i]!
          if ('account' in entry) return render(entry.account, entry.index)
          if ('ok' in entry) return <Enough items={entry.ok} key="enough" board={b} />
          return (
            <header className="y-section" key={entry.section + String(entry.slot)}>
              <b>{entry.slot === undefined ? labels[entry.section] : <Slot slot={entry.slot} />}</b>
              <span className="y-usage-number">
                {t('usagePage.groupCount', { count: entry.total })}
              </span>
              {entry.slot === undefined &&
                (entry.section === 'used' ||
                  entry.section === 'early' ||
                  entry.section === 'ok') && <span>· {t(`usagePage.group.${entry.section}`)}</span>}
              {entry.more && (
                <button type="button" onClick={() => b.update({ segment: entry.section })}>
                  {t('usagePage.seeAll')} ›
                </button>
              )}
            </header>
          )
        })}
      </div>
    </section>
  )
}

export function AccountList(props: Props) {
  const { board: b, now, items, root } = props
  const { t } = useTranslation('yuyu')
  const labels = useLabels()
  const keys: Segment[] = ['all', 'need', 'used', 'early', 'ok']
  if (b.counts.blank || b.segment === 'blank') keys.push('blank')
  const choose = (segment: Segment) => b.update({ segment, slot: null })
  const list = b.mode === 'list'
  const pending = b.all.filter((a) => a.state === 'reading').length
  useLayoutEffect(() => {
    root?.current?.scrollTo({ top: 0 })
  }, [root, b.segment, b.agent, b.query, b.mode, b.slot])
  return (
    <>
      {list ? (
        <div className="y-filters">
          <SegmentedControl<Segment>
            variant="tray"
            aria-label={t('usagePage.status')}
            value={b.segment}
            onChange={choose}
            options={keys.map((value) => ({
              value,
              label: labels[value],
              count: value === 'all' ? b.matches.length : b.counts[value],
            }))}
          />
          {pending > 0 && (
            <span className="y-meta" role="status">
              {t('usagePage.progress', { n: b.all.length - pending, total: b.all.length })}
            </span>
          )}
          <Legend />
          {b.slot !== null && (
            <button className="k-u-qpick" type="button" onClick={() => choose('used')}>
              <Slot slot={b.slot} />
              <Icon icon={Cancel01Icon} size={14} />
            </button>
          )}
        </div>
      ) : (
        <Summary items={b.matches} />
      )}
      <div className="y-columns">
        <div className="y-main">
          {list && <AccountGrid items={b.all} selected={b.selected} now={now} choose={choose} />}
          {!items.length ? (
            <p>{t('usagePage.none')}</p>
          ) : list ? (
            <Rows {...props} />
          ) : (
            <Cards {...props} />
          )}
        </div>
        <Side items={b.all} now={now} onSlot={b.showSlot} />
      </div>
    </>
  )
}
