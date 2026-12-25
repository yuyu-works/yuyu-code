// The sidebar's Bots of one computer, or of every one shown: a plain list until there is a group,
// then the groups above the Bots in none, dragged as project groups are.

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { Add01Icon, RoboticIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import { botGroupKey, type BotGroupRow } from '@shared/bot-groups'
import type { ProjectDropPlan } from '@shared/project-groups'
import { reorderGlobalBotOrder, type GlobalSidebarBotEntry } from '@shared/sidebar-bots'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { BotAvatar } from '@renderer/features/bots/bot-avatar'
import { usePersonalBotId, usePersonalBotIds } from '@renderer/features/bots/personal-agent'
import { useBotOpenWork } from '@renderer/features/bots/use-bot-open-work'
import { MenuGlyph } from '@renderer/features/shell/glyph'
import { moveBotToGroup, reorderBotGroups, useBotGroupsStore } from '@renderer/stores/bot-groups'
import { setBotOrder } from '@renderer/stores/bot-order'
import { hostGroup } from '@renderer/stores/sessions'
import { openBot, openBotEditor, THIS_COMPUTER, useViewStore } from '@renderer/stores/view'
import {
  dissolveBotGroup,
  openNewBotGroup,
  renameBotGroup,
  setBotGroupCollapsed,
  warnOf,
} from './bot-group-actions'
import {
  useBotGroupRowOf,
  useBotGroupRows,
  useNewBotGroupHost,
  useNewBotTarget,
} from './bot-group-hooks'
import { BotGroupScopeContext } from './bot-group-scope'
import { BotsFoldState } from './bot-head'
import type { GroupItem, GroupSectionDrag } from './group-drag'
import { GroupSection } from './group-section'
import { GroupedRows } from './grouped-rows'
import { HostPickerMenuItem, NewBotHostPickerButton } from './new-bot-button'
import { useOpenWorkMark } from './open-work-mark'
import { RowHostName } from './row-host-name'
import { MenuWhat } from './sidebar-menu-parts'
import { SortableGroup, SortableList } from './sortable-list'

export type RenderBotRow = (
  entry: GlobalSidebarBotEntry,
  handleRef: (element: Element | null) => void,
) => ReactNode

interface BotItem extends GroupItem {
  entry: GlobalSidebarBotEntry
}

/** Keeps the order Bots were dragged into and syncs per-host order across devices. */
function saveBotOrder(
  hostId: string | null,
  merged: boolean,
  entries: readonly GlobalSidebarBotEntry[],
  from: number,
  to: number,
  pinnedCount: number,
): void {
  if (from < 0 || to < 0 || from === to) return
  if (from < pinnedCount || to < pinnedCount) return
  const shown = entries.map((entry) => entry.bot.id)
  if (!merged) {
    const order = [...shown]
    const [moved] = order.splice(from, 1)
    if (!moved) return
    order.splice(to, 0, moved)
    setBotOrder(hostId, order)
    return
  }
  useViewStore.setState((s) => ({
    globalBotOrder: reorderGlobalBotOrder(s.globalBotOrder, shown, from, to),
  }))
  const next = [...entries]
  const [moved] = next.splice(from, 1)
  if (!moved) return
  next.splice(to, 0, moved)
  const own = (list: readonly GlobalSidebarBotEntry[]) =>
    list.filter((entry) => entry.hostId === moved.hostId).map((entry) => entry.bot.id)
  const order = own(next)
  if (order.join() !== own(entries).join()) setBotOrder(moved.hostId, order)
}

/** Keeps where the merged list's groups were dragged, those of computers not shown last. */
function saveGroupOrder(rows: readonly BotGroupRow[], ids: readonly string[]): void {
  const keys = ids.flatMap(
    (id) => rows.find((row) => row.id === id)?.parts.map((part) => botGroupKey(part)) ?? [],
  )
  useViewStore.setState((s) => ({
    globalBotGroupOrder: [...new Set([...keys, ...s.globalBotGroupOrder])],
  }))
}

export function SidebarBotList({
  entries,
  hosts,
  away,
  merged = false,
  renderRow,
}: {
  entries: readonly GlobalSidebarBotEntry[]
  /** The computers listed; just the one without `merged`. */
  hosts: readonly (string | null)[]
  /** Those of them that are offline. */
  away: readonly string[]
  merged?: boolean
  renderRow: RenderBotRow
}) {
  const rows = useBotGroupRows(hosts, merged)
  const scope = useMemo(() => ({ rows, merged }), [rows, merged])
  const hostId = hosts[0] ?? null
  const personalBotId = usePersonalBotId(hostId)
  const personalBotIds = usePersonalBotIds(hosts)
  const pinnedIds = useMemo(
    () =>
      new Set(
        merged
          ? personalBotIds
          : personalBotId && entries[0]?.bot.id === personalBotId
            ? [personalBotId]
            : [],
      ),
    [entries, merged, personalBotId, personalBotIds],
  )
  const pinnedCount = useMemo(
    () => entries.filter((entry) => pinnedIds.has(entry.bot.id)).length,
    [entries, pinnedIds],
  )
  const movable = entries.length > 1 && (merged || !entries[0]?.away)

  return (
    <BotGroupScopeContext value={scope}>
      <div className="kettu-bot-list">
        {rows.length > 0 ? (
          <GroupedBots
            entries={entries}
            rows={rows}
            hosts={hosts}
            away={away}
            merged={merged}
            pinnedIds={pinnedIds}
            pinnedCount={pinnedCount}
            renderRow={renderRow}
          />
        ) : (
          <SortableList
            className="kettu-bot-rows"
            onMove={(from, to) => saveBotOrder(hostId, merged, entries, from, to, pinnedCount)}
            onPress={(id) => openBot(id)}
          >
            {entries.map((entry, index) => (
              <SortableGroup
                key={entry.bot.id}
                id={entry.bot.id}
                index={index}
                disabled={!movable || pinnedIds.has(entry.bot.id)}
                host={merged ? hostGroup(entry.hostId) : undefined}
              >
                {(handleRef) => renderRow(entry, handleRef)}
              </SortableGroup>
            ))}
          </SortableList>
        )}
      </div>
    </BotGroupScopeContext>
  )
}

function GroupedBots({
  entries,
  rows,
  hosts,
  away,
  merged,
  pinnedIds,
  pinnedCount,
  renderRow,
}: {
  entries: readonly GlobalSidebarBotEntry[]
  rows: readonly BotGroupRow[]
  hosts: readonly (string | null)[]
  away: readonly string[]
  merged: boolean
  pinnedIds: ReadonlySet<string>
  pinnedCount: number
  renderRow: RenderBotRow
}) {
  const hostId = hosts[0] ?? null
  const byHost = useBotGroupsStore((s) => s.byHost)
  const rowOf = useBotGroupRowOf(rows)
  const items = useMemo(
    () =>
      entries.map((entry): BotItem => ({
        path: entry.bot.id,
        name: entry.bot.name,
        groupId: rowOf(entry.hostId, entry.bot.id) ?? null,
        entry,
      })),
    [entries, rowOf],
  )
  const draggable = merged || (hostId === null ? true : !away.includes(hostId))

  // A Bot of a computer that is offline or cannot group Bots still moves among its neighbours.
  const allowDrop = useCallback(
    (path: string, plan: ProjectDropPlan) => {
      if (pinnedIds.has(path)) return false
      if (plan.before !== null && pinnedIds.has(plan.before)) return false
      const item = items.find(({ path: id }) => id === path)
      if (!item) return false
      if (plan.groupId === (item.groupId ?? null)) return true
      return !item.entry.away && byHost[item.entry.hostId ?? ''] !== undefined
    },
    [byHost, items, pinnedIds],
  )

  const moveBot = useCallback(
    (path: string, { before, groupId }: ProjectDropPlan) => {
      if (pinnedIds.has(path)) return
      const item = items.find(({ path: id }) => id === path)
      if (!item) return
      const shown = items.map(({ path: id }) => id)
      const rest = shown.filter((id) => id !== path)
      const to = before === null ? rest.length : rest.indexOf(before)
      saveBotOrder(hostId, merged, entries, shown.indexOf(path), to, pinnedCount)
      if (groupId === (item.groupId ?? null)) return
      const row = rows.find(({ id }) => id === groupId) ?? null
      moveBotToGroup(item.entry.hostId, path, row).catch(warnOf)
    },
    [entries, hostId, items, merged, pinnedCount, pinnedIds, rows],
  )

  const reorderGroups = useCallback(
    (ids: string[]) => {
      if (merged) {
        saveGroupOrder(rows, ids)
        return
      }
      const groupIds = ids.flatMap(
        (id) => rows.find((row) => row.id === id)?.parts.map((part) => part.groupId) ?? [],
      )
      reorderBotGroups(hostId, groupIds).catch(warnOf)
    },
    [hostId, merged, rows],
  )

  return (
    <GroupedRows
      items={items}
      groups={rows}
      canDragItems={draggable}
      canDragGroups={draggable}
      rowSelector=".kettu-bot-row"
      allowDrop={allowDrop}
      onMoveItem={moveBot}
      onReorderGroups={reorderGroups}
      renderSection={(row, sectionItems, drag) => (
        <BotGroupSection
          row={row}
          items={sectionItems}
          hosts={hosts}
          away={row.parts.every((part) => part.hostId !== null && away.includes(part.hostId))}
          merged={merged}
          drag={drag}
          renderItem={(item, handleRef) => renderRow(item.entry, handleRef)}
        />
      )}
      renderItem={(item, handleRef) => renderRow(item.entry, handleRef)}
      renderMark={({ entry: { bot } }) => (
        <BotAvatar avatar={bot.avatar} name={bot.name} botId={bot.id} size={18} />
      )}
    />
  )
}

function BotGroupSection({
  row,
  items,
  hosts,
  away,
  merged,
  drag,
  renderItem,
}: {
  row: BotGroupRow
  items: readonly BotItem[]
  hosts: readonly (string | null)[]
  away: boolean
  merged: boolean
  drag: GroupSectionDrag
  renderItem: (item: BotItem, handleRef: (element: Element | null) => void) => ReactNode
}) {
  const { t } = useTranslation('bots')
  const open = useViewStore(
    (s) => !row.parts.some((part) => s.collapsedProjects[botGroupKey(part)]),
  )
  const entries = useMemo(() => items.map((item) => item.entry), [items])
  const workBot = useOpenWorkMark((s) =>
    !open && entries.some(({ bot }) => bot.id === s.botId) ? s.botId : null,
  )
  const work = useBotOpenWork(workBot ?? '', away)
  const holdsShown = useViewStore(
    ({ main }) => main.kind === 'session' && work.some(({ id }) => id === main.sessionId),
  )
  const partHosts = useMemo(() => [...new Set(row.parts.map((part) => part.hostId))], [row.parts])
  const groupHost = useNewBotGroupHost(hosts)
  const [adding, setAdding] = useState(false)
  const addLabel = t('sidebar.groups.newBot')

  return (
    <GroupSection
      group={row}
      items={items}
      collapseKey={row.id}
      open={open}
      away={away}
      busy={adding}
      holdsShown={holdsShown}
      drag={drag}
      what={<MenuWhat name={row.name} hostId={partHosts[0] ?? null} hostIds={partHosts} />}
      hostName={
        merged && partHosts.length > 1 ? null : <RowHostName hostId={partHosts[0] ?? null} />
      }
      status={<BotsFoldState entries={entries} />}
      addItem={<NewBotInGroupItem hosts={partHosts} name={row.name} label={addLabel} />}
      addButton={
        <NewBotHostPickerButton
          hosts={partHosts}
          label={addLabel}
          groupName={row.name}
          buttonClassName="ui-as-chat-row__tool"
          onOpenChange={setAdding}
        />
      }
      renameLabel={t('sidebar.groups.renameAria')}
      emptyText={(key) =>
        t(key === 'projectGroup.emptyHint' ? 'sidebar.groups.emptyHint' : 'sidebar.groups.empty')
      }
      onToggle={() => setBotGroupCollapsed(row.parts, open)}
      onRename={(name) => void renameBotGroup(row, name)}
      onDissolve={() => void dissolveBotGroup(row)}
      onCreateGroup={() => {
        if (groupHost) openNewBotGroup({ hostId: groupHost.hostId, bot: null, merged })
      }}
      renderItem={renderItem}
    />
  )
}

/** New Bot in this group…, asking which computer when the group is on several. */
function NewBotInGroupItem({
  hosts,
  name,
  label,
}: {
  hosts: readonly (string | null)[]
  name: string
  label: string
}) {
  const target = useNewBotTarget(hosts)
  if (target.kind !== 'pick') {
    return (
      <DropdownMenuItem
        disabled={target.kind === 'none'}
        onClick={() => {
          if (target.kind === 'direct') {
            openBotEditor(null, { hostId: target.hostId, groupName: name })
          }
        }}
      >
        <MenuGlyph icon={RoboticIcon} />
        {label}
      </DropdownMenuItem>
    )
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <MenuGlyph icon={Add01Icon} />
        {label}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {target.hostIds.map((hostId) => (
          <HostPickerMenuItem
            key={hostId ?? THIS_COMPUTER}
            hostId={hostId}
            onSelect={() => openBotEditor(null, { hostId, groupName: name })}
          />
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
