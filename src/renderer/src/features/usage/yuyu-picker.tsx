import { useState } from 'react'
import { useUiScale } from '@renderer/lib/ui-scale'
import { useTranslation } from 'react-i18next'
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  ArrowLeft01Icon,
  Cancel01Icon,
  FilterIcon,
  Search01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { harnessOf, type AgentId } from '@shared/thread'
import { Icon } from '@renderer/components/affect/app-shell'
import { AgentMark } from '@renderer/components/agents/agent-mark'
import { GlideList } from '@renderer/components/glide-list'
import { Input } from '@renderer/components/ui/input'
import { Popover, PopoverTrigger, PopoverContent } from '@renderer/components/ui/popover'
import { AGENT_NAMES } from '@renderer/stores/agents'
import { setUsageFilters, useUsageStore } from '@renderer/stores/usage'
import { useHostName } from '@renderer/stores/window-host'
import type { QuotaCardModel } from './use-plan-quota'
import type { UsageCard } from './plan-cards'
import { accountMatches, useRecentAccounts, useUsageName, viewAccount } from './yuyu-names'
import './yuyu-picker.css'

type Props = { cards: readonly QuotaCardModel[]; agents: readonly AgentId[] }
export function AgentFilterControl({ cards, agents }: Props) {
  const { t } = useTranslation('usage')
  const [open, setOpen] = useState(false)
  const name = useUsageName()
  const agent = useUsageStore((s) => s.filters.agent)
  const chip = useUsageStore((s) => s.accountChip)
  const recent = useRecentAccounts()
  const ids = agent === 'all' ? [] : typeof agent === 'string' ? [agent] : agent
  const active = agent !== 'all'
  const current = chip && cards.find((c) => c.key === chip.card)
  const title =
    current?.name ?? (active ? ids.map((id) => name(id, agents)).join(' · ') : t('page.allAgents'))
  const first = chip?.agentId ?? ids[0]
  if (!active && !cards.length && agents.length <= 1) return null
  return (
    <span className={active ? 'k-u-achip' : undefined}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          className={active ? 'k-u-achip__main' : 'k-u-qpick'}
          aria-label={t('page.agents') + ' ' + title}
          title={title}
          data-open={open || undefined}
        >
          {first ? (
            <AgentMark agent={first} hostId={chip?.hostId ?? null} size={14} />
          ) : (
            <Icon icon={FilterIcon} size={14} />
          )}
          <b className={active ? 'k-u-achip__name' : 'k-u-qpick__label'}>{title}</b>
          {chip?.tier && <span className="k-u-achip__tier">· {chip.tier}</span>}
          <span className="k-u-qpick__chev">
            <Icon icon={ArrowDown01Icon} size={13} />
          </span>
        </PopoverTrigger>
        <PopoverContent align="start" className="y-account-picker" aria-label={t('page.agents')}>
          {open && (
            <AccountMenu
              cards={cards}
              agents={agents}
              recent={recent}
              close={() => setOpen(false)}
            />
          )}
        </PopoverContent>
      </Popover>
      {active && (
        <button
          type="button"
          className="k-u-achip__x"
          aria-label={t('drill.clearAgent')}
          onClick={() => setUsageFilters({ agent: 'all' })}
        >
          <Icon icon={Cancel01Icon} size={12} />
        </button>
      )}
    </span>
  )
}

type Choice = {
  key: string
  title: string
  id?: AgentId
  card?: UsageCard
  count?: number
  choose: () => void
  selected?: boolean
  heading?: boolean
}
function AccountMenu({
  cards,
  agents,
  recent,
  close,
}: Props & { recent: string[]; close: () => void }) {
  const { t } = useTranslation('usage')
  const { t: y } = useTranslation('yuyu')
  const [input, setInput] = useState('')
  const [group, setGroup] = useState<string | null>(null)
  const host = useHostName()
  const name = useUsageName()
  const agent = useUsageStore((s) => s.filters.agent)
  const selected = useUsageStore((s) => s.accountChip?.card)
  const query = input.trim().toLocaleLowerCase()
  const entries: Choice[] = []
  const slots = new Map<string, Choice[]>()
  const seen = new Set<AgentId>()
  const byKey = new Map<string, Choice>()
  function add(h: string, choice: Choice) {
    if (!slots.has(h)) slots.set(h, [])
    slots.get(h)!.push(choice)
  }
  for (const { card } of cards) {
    if (!card.places.length) continue
    for (const p of card.places) seen.add(p.agentId)
    const choice = {
      key: card.key,
      title: card.name,
      id: card.agentId,
      card,
      selected: selected === card.key,
      choose: () => {
        close()
        viewAccount(card)
      },
    }
    byKey.set(card.key, choice)
    add(card.harnessId, choice)
  }
  for (const id of agents)
    if (!seen.has(id))
      add(harnessOf(id), {
        key: id,
        id,
        title: name(id, agents),
        selected: agent === id && !selected,
        choose: () => {
          close()
          setUsageFilters({ agent: id })
        },
      })
  const total = byKey.size + agents.filter((id) => !seen.has(id)).length
  const all = t('page.allAgents')
  if (!query)
    entries.push(
      group
        ? { key: 'back', title: all, choose: () => setGroup(null) }
        : {
            key: 'all',
            title: all,
            count: total,
            selected: agent === 'all',
            choose: () => {
              close()
              setUsageFilters({ agent: 'all' })
            },
          },
    )
  for (const [h, items] of slots) {
    if (group && group !== h) continue
    const title = AGENT_NAMES[harnessOf(items[0]!.id!)] ?? h
    if (query)
      entries.push(
        ...items.filter((item) =>
          item.card
            ? accountMatches(item.card, query, host)
            : item.title.toLocaleLowerCase().includes(query),
        ),
      )
    else if (group) {
      const ids = Array.from(
        new Set(items.flatMap((item) => item.card?.places.map((p) => p.agentId) ?? [item.id!])),
      )
      entries.push(
        {
          key: 'group',
          title: y('usagePage.allOf', { name: title }),
          choose: () => {
            close()
            setUsageFilters({ agent: ids.length === 1 ? ids[0]! : ids })
          },
        },
        ...items,
      )
    } else
      entries.push({
        key: h,
        id: items[0]!.id,
        title,
        count: items.length,
        choose: () => setGroup(h),
      })
  }
  if (!query && !group) {
    const last = recent.flatMap((key) => byKey.get(key) ?? [])
    if (last.length)
      entries.push(
        { key: 'recent', heading: true, title: y('usagePage.recent'), choose: () => {} },
        ...last,
      )
  }
  return (
    <>
      <label>
        <Icon icon={Search01Icon} size={14} />
        <Input
          type="search"
          value={input}
          placeholder={y('usagePage.findN', { n: total })}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && query) entries[0]?.choose()
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              e.currentTarget.closest('label')?.nextElementSibling?.querySelector('button')?.focus()
            }
          }}
        />
      </label>
      {entries.length ? (
        <Choices key={JSON.stringify([group, query])} entries={entries} />
      ) : (
        <p>{y('usagePage.none')}</p>
      )}
    </>
  )
}

function Choices({ entries }: { entries: Choice[] }) {
  const height = 32 * useUiScale()
  const [scrollTop, setScrollTop] = useState(0)
  const start = Math.floor(scrollTop / height)
  const from = Math.max(0, Math.min(start, entries.length - 12) - 3)
  return (
    <GlideList
      className="y-picker-list"
      rows="button"
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
        e.preventDefault()
        const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
        const i = buttons.indexOf(e.target as HTMLButtonElement)
        buttons[i + (e.key === 'ArrowUp' ? -1 : 1)]?.focus()
      }}
    >
      <div style={{ height: height * entries.length, paddingTop: from * height }}>
        {entries.slice(from, from + 20).map((item, i) =>
          item.heading ? (
            <p key={item.key}>{item.title}</p>
          ) : (
            <button
              type="button"
              key={item.key}
              onClick={item.choose}
              aria-pressed={item.selected}
              title={item.title}
            >
              {item.id ? (
                <AgentMark agent={item.id} hostId={item.card?.hostId} size={15} />
              ) : (
                <Icon icon={item.key === 'back' ? ArrowLeft01Icon : FilterIcon} size={14} />
              )}
              <span>{item.title}</span>
              {item.count !== undefined && <small className="y-usage-number">{item.count}</small>}
              {item.selected ? (
                <Icon icon={Tick02Icon} size={14} />
              ) : item.count && from + i > 0 ? (
                <Icon icon={ArrowRight01Icon} size={12} />
              ) : null}
            </button>
          ),
        )}
      </div>
    </GlideList>
  )
}
