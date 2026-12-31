import { useLabels } from './yuyu-board'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useUiScale } from '@renderer/lib/ui-scale'
import { useTranslation } from 'react-i18next'
import { agents, cell, count, fit, states, type Segment } from '@shared/yuyu/usage-accounts'
import { AGENT_NAMES } from '@renderer/stores/agents'
import { AccountMark } from './plan-window-rows'
import type { Account } from './yuyu-board'
import { viewAccount } from './yuyu-names'
import { Preview } from './yuyu-dials'

const opacity = [0.15, 0.32, 0.52, 0.74, 1]
export function Legend() {
  const { t } = useTranslation('yuyu')
  const labels = useLabels()
  return (
    <span className="y-legend" aria-hidden>
      <span>
        {t('usagePage.one')} {t('usagePage.less')}
        {opacity.map((alpha) => (
          <i key={alpha} style={{ opacity: alpha }} />
        ))}
        {t('usagePage.more')}
      </span>
      {(['early', 'used', 'need'] as const).map((k) => (
        <span key={k}>
          <i data-kind={k} />
          {labels[k]}
        </span>
      ))}
    </span>
  )
}
type Group = ReturnType<typeof agents>[number]
export function GroupName({ row, first }: { row: Group; first: Account }) {
  const { t } = useTranslation('yuyu')
  return (
    <span className="y-who">
      {row.agent ? <AccountMark card={first.model.card} size={16} /> : <span />}
      <b>
        {row.agent
          ? (AGENT_NAMES[first.model.card.harnessId] ?? row.agent)
          : t('usagePage.others', { n: row.kinds })}
      </b>
      <span className="y-usage-number">{row.count}</span>
      {row.average !== null && <small>{t('usagePage.avg', { p: row.average })}</small>}
    </span>
  )
}

type GridProps = {
  items: Account[]
  now: number
  selected?: Set<string>
  choose?: (key: Segment) => void
}
function gridColors(el: HTMLElement) {
  const style = getComputedStyle(el)
  const token = (key: string) => style.getPropertyValue('--' + key).trim()
  const bad = token('limit-bad')
  return {
    used: bad,
    need: bad,
    early: token('limit-warn'),
    blank: token('thread-faint'),
    ok: token('limit-ok'),
  }
}

type Surface = { width: number; ratio: number; colors: ReturnType<typeof gridColors> }

export const AccountGrid = memo(function AccountGrid({ items, now, selected, choose }: GridProps) {
  const ref = useRef<HTMLDivElement>(null)
  const scale = useUiScale()
  const [surface, setSurface] = useState<Surface | null>(null)
  const width = surface?.width ?? 0
  const rows = useMemo(() => {
    const index = new Map(items.map((a) => [a.id, a]))
    return agents(items).map((group) => ({ group, list: group.ids.map((id) => index.get(id)!) }))
  }, [items])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // Read the grid once before any canvas writes. CSS owns the width of the name column.
    const measure = () => el.querySelector<HTMLElement>('.y-grid-plot')?.clientWidth ?? 0
    const refresh = () => {
      const width = measure()
      const colors = gridColors(el)
      setSurface({ width, colors, ratio: window.devicePixelRatio || 1 })
    }
    refresh()
    const resize = new ResizeObserver(() => {
      const width = measure()
      setSurface((prev) => (!prev || prev.width === width ? prev : { ...prev, width }))
    })
    resize.observe(el)
    const theme = new MutationObserver(refresh)
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-installed-theme', 'data-contrast', 'class', 'style'],
    })
    const contrast = window.matchMedia('(prefers-contrast: more)')
    contrast.addEventListener('change', refresh)
    let resolution = window.matchMedia('(resolution: ' + window.devicePixelRatio + 'dppx)')
    function onResolution() {
      resolution.removeEventListener('change', onResolution)
      refresh()
      resolution = window.matchMedia('(resolution: ' + window.devicePixelRatio + 'dppx)')
      resolution.addEventListener('change', onResolution)
    }
    resolution.addEventListener('change', onResolution)
    return () => {
      resize.disconnect()
      theme.disconnect()
      contrast.removeEventListener('change', refresh)
      resolution.removeEventListener('change', onResolution)
    }
  }, [scale])
  const layout = useMemo(
    () =>
      fit(
        rows.map((r) => r.group.count),
        { width, height: 178 * scale, from: 20, min: 33 * scale, between: 13 },
      ),
    [rows, width, scale],
  )
  return (
    <div ref={ref} className="k-u-card y-grid">
      {rows.map(({ group, list }) => (
        <div className="y-kind" key={group.agent ?? ''}>
          <GroupName row={group} first={list[0]!} />
          <div className="y-grid-plot">
            {!surface || !width ? null : layout ? (
              <Cells layout={layout} surface={surface} items={list} selected={selected} now={now} />
            ) : (
              <Proportion items={list} choose={choose} />
            )}
          </div>
        </div>
      ))}
    </div>
  )
})

function Proportion({ items, choose }: Pick<GridProps, 'items' | 'choose'>) {
  const labels = useLabels()
  const totals = count(items)
  return (
    <div className="y-proportion">
      {states.map(
        (k) =>
          totals[k] > 0 && (
            <button
              key={k}
              type="button"
              disabled={!choose}
              title={labels[k] + ' ' + totals[k]}
              onClick={() => choose?.(k)}
              aria-label={labels[k] + ' ' + totals[k]}
              data-kind={k}
              style={{ flex: totals[k] }}
            />
          ),
      )}
    </div>
  )
}

type Layout = NonNullable<ReturnType<typeof fit>>
function Cells({
  layout,
  surface,
  items,
  selected,
  now,
}: GridProps & { surface: Surface; layout: Layout }) {
  const { width, ratio, colors } = surface
  const canvas = useRef<HTMLCanvasElement>(null)
  const [active, setActive] = useState(-1)
  const close = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const { size, gap, columns } = layout
  const stride = size + gap
  const height = Math.ceil(items.length / columns) * stride - gap
  const radius = size >= 14 ? 4 : size >= 10 ? 3 : 1.8
  const old = useRef<{ colors: string; marks: string[] } | null>(null)
  useLayoutEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    if (!el || !ctx) return
    const signature = JSON.stringify([width, height, columns, size, ratio, colors])
    const before = old.current?.colors === signature ? old.current.marks : []
    if (!before.length) {
      el.width = Math.ceil(width * ratio)
      el.height = Math.ceil(height * ratio)
      ctx.setTransform(el.width / width, 0, 0, el.height / height, 0, 0)
    }
    const marks: string[] = []
    for (let i = 0; i < Math.max(before.length, items.length); i++) {
      const a = items[i]
      const value = a ? cell(a) : 'blank'
      const dim = a && selected && !selected.has(a.id)
      const mark = String(value) + (dim ? 'd' : '')
      if (a) marks.push(mark)
      if (a && before[i] === mark) continue
      const x = (i % columns) * stride,
        y = Math.floor(i / columns) * stride
      ctx.clearRect(x - 0.5, y - 0.5, size + 1, size + 1)
      if (!a) continue
      const inset = value === 'need' ? 0.75 : 0
      ctx.globalAlpha =
        (dim ? 0.16 : 1) *
        (typeof value === 'number' ? opacity[value]! : value === 'blank' ? 0.38 : 1)
      ctx.beginPath()
      ctx.roundRect(x + inset, y + inset, size - 2 * inset, size - 2 * inset, radius)
      if (inset) {
        ctx.strokeStyle = colors.need
        ctx.lineWidth = 1.5
        ctx.stroke()
      } else {
        ctx.fillStyle = typeof value === 'number' ? colors.ok : colors[value]
        ctx.fill()
      }
    }
    old.current = { colors: signature, marks }
  }, [items, width, height, columns, size, stride, radius, selected, colors, ratio])
  useEffect(() => () => clearTimeout(close.current), [])
  const a = items[active]
  const left = (active % columns) * stride,
    top = Math.floor(active / columns) * stride
  const enter = () => clearTimeout(close.current)
  const leave = () => {
    enter()
    close.current = setTimeout(() => setActive(-1), 110)
  }
  const { t } = useTranslation('usage')
  return (
    <div
      className="y-cells"
      onPointerEnter={enter}
      onPointerLeave={leave}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) leave()
      }}
    >
      <canvas
        ref={canvas}
        data-stride={stride}
        tabIndex={0}
        aria-label={t('subscription.ringHint')}
        style={{ width, height }}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          const x = e.clientX - rect.left,
            y = e.clientY - rect.top
          const col = Math.floor(x / stride),
            i = Math.floor(y / stride) * columns + col
          if (col < columns && i < items.length && x % stride < size && y % stride < size) {
            enter()
            setActive(i)
          }
        }}
        onFocus={() => {
          enter()
          setActive((v) => (v < 0 ? 0 : v))
        }}
        onClick={(e) => {
          const x = e.nativeEvent.offsetX,
            y = e.nativeEvent.offsetY
          const col = Math.floor(x / stride)
          const hit = items[Math.floor(y / stride) * columns + col]
          if (hit && col < columns && x % stride < size && y % stride < size)
            viewAccount(hit.model.card)
        }}
        onKeyDown={(e) => {
          const delta = { ArrowUp: -columns, ArrowDown: columns, ArrowLeft: -1, ArrowRight: 1 }[
            e.key
          ]
          if (delta) {
            e.preventDefault()
            setActive(Math.max(0, Math.min(items.length - 1, active + delta)))
          }
          if (e.key === 'Enter' && a) viewAccount(a.model.card)
          if (e.key === 'Escape') setActive(-1)
        }}
      />
      {a && (
        <>
          <i style={{ left, top, width: size, height: size, borderRadius: radius }} />
          <div
            className="y-cell-preview"
            style={{
              left: Math.max(-120, Math.min(width - 300, left + size / 2 - 150)),
              top: top + size + 6,
            }}
          >
            <Preview a={a} now={now} />
          </div>
        </>
      )}
    </div>
  )
}
