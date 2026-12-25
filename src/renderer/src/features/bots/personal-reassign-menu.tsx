// The Reassign menu of the Personal Agent's receipts: one click hands a job to another Bot or to a
// session of the assistant's own, and may remember the choice for jobs like it.

import { useId, useState, type ComponentProps, type FocusEventHandler } from 'react'
import {
  ArrowDataTransferHorizontalIcon,
  Folder01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import type { BotReassignTarget, BotView } from '@shared/bots'
import { Button } from '@renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { Glyph } from '@renderer/features/shell/glyph'
import { useHostBots } from '@renderer/features/sidebar/bot-group-hooks'
import { basename } from '@renderer/lib/format'
import { botHost } from '@renderer/lib/host'
import { cn } from '@renderer/lib/utils'
import { useBotsStore } from '@renderer/stores/bots'
import { useResolveHostLabel } from '@renderer/stores/hosts'
import { BotAvatar } from './bot-avatar'
import { isSameSelfReassignTarget, personalAgentReassignCandidates } from './personal-agent'
import type { PersonalReassignContext, Reassign } from './use-reassign'
import './personal-agent.css'

type SelfTarget = Extract<BotReassignTarget, { kind: 'self' }>

interface SelfPlace {
  key: string
  name: string
  target: SelfTarget
}

/** Where the assistant may do the job itself: its workspace, then the projects it was granted. */
function useSelfPlaces(assistant: BotView | undefined, home: string | null): SelfPlace[] {
  const { t } = useTranslation('yuyu')
  const hostName = useResolveHostLabel(home)
  const places = new Map<string, SelfPlace>()
  for (const grant of assistant?.grants ?? []) {
    if (grant.kind !== 'project' && grant.kind !== 'folder') continue
    const { hostId, path, name } = grant
    const key = `${hostId ?? ''}\0${path}`
    if (!path || places.has(key)) continue
    places.set(key, {
      key,
      name: [name || basename(path) || path, hostName(hostId, '')].filter(Boolean).join(' · '),
      target: { kind: 'self', hostId, projectPath: path },
    })
  }
  return [
    {
      key: '',
      name: t('personalAgent.reassign.workspaceOption'),
      target: { kind: 'self', hostId: null, projectPath: null },
    },
    ...places.values(),
  ]
}

function BotItem({
  bot,
  name = bot.name,
  note,
  current = false,
  blocked = false,
  onAim,
  onPick,
}: {
  bot: BotView
  name?: string
  note: string
  /** Whether it has the job now, which the row says with a check and takes no click. */
  current?: boolean
  /** Whether the host would refuse it; `note` then says why. */
  blocked?: boolean
  onAim: FocusEventHandler
  onPick: () => void
}) {
  const off = current || blocked
  return (
    <DropdownMenuItem
      disabled={off}
      aria-current={current || undefined}
      className="py-1.5 data-disabled:opacity-100"
      onFocus={off ? undefined : onAim}
      onClick={onPick}
    >
      <BotAvatar
        avatar={bot.avatar}
        name={bot.name}
        botId={bot.id}
        size={18}
        className={cn(blocked && 'opacity-50')}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn('truncate', blocked && 'text-tertiary')}>{name}</span>
        {note && <span className="truncate text-small text-tertiary">{note}</span>}
      </span>
      {current && <Glyph icon={Tick02Icon} size={14} className="text-foreground" />}
    </DropdownMenuItem>
  )
}

function ReassignItems({
  context,
  move,
}: {
  context: PersonalReassignContext
  move: Reassign['move']
}) {
  const { t } = useTranslation('yuyu')
  const { originBotId } = context
  const assistant = useBotsStore((s) => s.byId[originBotId])
  const home = useBotsStore((s) => s.homes[originBotId] ?? botHost(originBotId))
  // In the sidebar's order, where the user knows them from.
  const peers = useHostBots(home)
  const places = useSelfPlaces(assistant, home)
  const noteId = useId()
  const [remember, setRemember] = useState(false)
  // Whom the pointer or the keyboard last rested on, for the words that would be remembered.
  const [aim, setAim] = useState<{ bot: string | null } | null>(null)
  if (!assistant) return null

  const self = context.currentTargetKind === 'self'
  const bots = personalAgentReassignCandidates({
    peers,
    originBotId,
    currentTargetBotId: self ? null : context.currentTargetBotId,
  })
  // The assistant does it where the job is when it may, else in its workspace.
  const here = places.find(({ target }) =>
    isSameSelfReassignTarget({
      currentTargetKind: 'self',
      currentHostId: context.currentHostId,
      currentProjectPath: context.currentProjectPath,
      selectedHostId: target.hostId,
      selectedProjectPath: target.projectPath,
    }),
  )
  const place = here ?? places[0]!
  const others = places.filter((item) => item !== (self ? here : place))

  const ruleOf = (bot: string | null): string =>
    bot === null
      ? t('personalAgent.reassign.rememberDefaultSelf', { title: context.title })
      : t('personalAgent.reassign.rememberDefaultBot', { title: context.title, name: bot })
  const pick = (target: BotReassignTarget, bot: string | null) =>
    move(target, remember ? ruleOf(bot) : null)

  return (
    <>
      {/* In a short window only the Bots scroll; what comes after them stays in sight. */}
      <DropdownMenuGroup className={cn('flex flex-col', bots.length > 2 ? 'min-h-32' : 'shrink-0')}>
        <DropdownMenuLabel className="shrink-0">
          {t('personalAgent.reassign.title')}
        </DropdownMenuLabel>
        {bots.length > 0 ? (
          <div className="relative isolate max-h-66 min-h-0 scroll-fade-y overflow-y-auto overscroll-contain">
            {bots.map(({ bot, current, disabledReason }) => (
              <BotItem
                key={bot.id}
                bot={bot}
                current={current}
                blocked={disabledReason === 'paused' || disabledReason === 'no_handoffs'}
                note={
                  disabledReason === 'current'
                    ? t('personalAgent.reassign.currentTag')
                    : disabledReason === 'paused'
                      ? t('personalAgent.reassign.pausedTag')
                      : disabledReason === 'no_handoffs'
                        ? t('personalAgent.reassign.noHandoffTag')
                        : bot.description
                }
                onAim={() => setAim({ bot: bot.name })}
                onPick={() => pick({ kind: 'bot', botId: bot.id }, bot.name)}
              />
            ))}
          </div>
        ) : (
          <p className="px-2 pb-1.5 text-small text-tertiary">
            {t('personalAgent.reassign.noTargets')}
          </p>
        )}
      </DropdownMenuGroup>
      <DropdownMenuSeparator className="shrink-0" />
      <BotItem
        bot={assistant}
        name={t('personalAgent.reassign.selfOption', { name: assistant.name })}
        current={self}
        note={
          self ? t('personalAgent.reassign.currentTag') : t('personalAgent.reassign.selfOptionDesc')
        }
        onAim={() => setAim({ bot: null })}
        onPick={() => pick(place.target, null)}
      />
      {places.length > 1 && others.length > 0 && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger onFocus={() => setAim({ bot: null })}>
            <Glyph icon={Folder01Icon} size={14} className="mx-0.5" />
            {t('personalAgent.reassign.selfElsewhere')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-72 max-w-75">
            {others.map(({ key, name, target }) => (
              <DropdownMenuItem key={key} onClick={() => pick(target, null)}>
                <span className="truncate">{name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      <DropdownMenuSeparator className="shrink-0" />
      <DropdownMenuCheckboxItem
        checked={remember}
        onCheckedChange={setRemember}
        aria-describedby={noteId}
        className="pr-2 [&>[data-slot=dropdown-menu-checkbox-item-indicator]]:hidden"
      >
        <span aria-hidden className="kpa-check" data-checked={remember ? '' : undefined}>
          {remember && <Glyph icon={Tick02Icon} size={11} />}
        </span>
        {t('personalAgent.reassign.rememberLabel')}
      </DropdownMenuCheckboxItem>
      <p id={noteId} className="kpa-move__note" data-checked={remember ? '' : undefined}>
        {remember && aim ? ruleOf(aim.bot) : t('personalAgent.reassign.rememberHint')}
      </p>
    </>
  )
}

/** The Reassign button of a receipt or a result card, with the menu under it. */
export function PersonalReassignMenu({
  context,
  reassign,
  label,
  variant = 'ghost',
  size = 'xs',
}: {
  context: PersonalReassignContext
  reassign: Reassign
  label: string
} & Pick<ComponentProps<typeof Button>, 'variant' | 'size'>) {
  const { t } = useTranslation('yuyu')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={reassign.busy || reassign.disabled}
        render={<Button type="button" variant={variant} size={size} data-personal-reassign="" />}
      >
        {reassign.busy ? t('personalAgent.reassign.submitting') : label}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="flex w-75 flex-col">
        <ReassignItems context={context} move={reassign.move} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The same menu as an entry of a receipt's More menu. */
export function PersonalReassignSub({
  context,
  reassign,
}: {
  context: PersonalReassignContext
  reassign: Reassign
}) {
  const { t } = useTranslation('yuyu')
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        disabled={reassign.busy || reassign.disabled}
        data-personal-reassign=""
      >
        <Glyph icon={ArrowDataTransferHorizontalIcon} size={14} />
        {t('personalAgent.ticket.reassign')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="flex w-75 flex-col">
        <ReassignItems context={context} move={reassign.move} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
