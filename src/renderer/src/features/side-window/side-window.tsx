import { lazyPart, Placeholder } from '@renderer/components/lazy-part'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FocusEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  ArrowDown01Icon,
  ArrowMoveUpLeftIcon,
  ArrowUpRight01Icon,
  BubbleChatQuestionIcon,
  Delete02Icon,
  Download04Icon,
  InformationCircleIcon,
  MinusSignIcon,
  MoreHorizontalIcon,
  PencilEdit01Icon,
  PencilEdit02Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import type { IconSvgElement } from '@hugeicons/react'
import { useTranslation } from 'react-i18next'
import type { SessionSummary } from '@shared/agent-host'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/components/ui/dropdown-menu'
import { Button } from '@renderer/components/ui/button'
import { Spinner } from '@renderer/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { exportConversation, exportSideChat } from '@renderer/features/session/export-conversation'
import { isSessionOverlayOpen } from '@renderer/features/session/session-overlay'
import { SessionView } from '@renderer/features/session/session-view'
import { TurnDots } from '@renderer/features/session/turn-dots'
import { pressWaitingCard, firstWaiting } from '@renderer/features/session/waiting-card'
import { Glyph, MenuGlyph } from '@renderer/features/shell/glyph'
import { PaneIcon } from '@renderer/features/shell/panel-button'
import { PaneContext, usePane } from '@renderer/features/split/pane-context'
import { daysBefore, resetDay, tokens } from '@renderer/lib/format'
import { errorMessage } from '@renderer/lib/host'
import { useFormattedShortcut } from '@renderer/lib/shortcuts'
import { agentName } from '@renderer/stores/agents'
import { resolveAttachmentName } from '@renderer/stores/attachments'
import { useKeptPage } from '@renderer/stores/kept-page'
import { useSideChatStore } from '@renderer/stores/side-chat'
import { hostOfSession, useSessionsStore } from '@renderer/stores/sessions'
import { sideAsked, useSideWindow, useSidesStore } from '@renderer/stores/sides'
import { useThreadsStore } from '@renderer/stores/threads'
import {
  asksHere,
  heldPassage,
  hideSide,
  keepSide,
  newSide,
  openApart,
  openSide,
  pickEarlier,
  pickSide,
  sideName,
  sumUpSide,
} from './side-actions'
import { SideChatContext } from './side-context'
import { deleteSide, nameSide } from './side-history'
import { EDGES, useSideFrame } from './use-side-frame'
import { useAskedSides } from './use-sides'
import './side-window.css'

const LegacySideChat = lazyPart(() => import('./legacy-side'))

/**
 * The window of a session's side chats: it comes out of the bottom right corner over whatever is
 * there, and nothing under it moves. What it shows is a session like any other, smaller.
 */
export default function SideWindow({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation(['session', 'common'])
  const shown = useSideWindow(sessionId, (window) => window.shown)
  const openingFresh = useSideWindow(sessionId, (window) => window.openingFresh)
  const side = useSessionsStore((s) => {
    const summary = openingFresh || shown === null ? undefined : s.byId[shown]
    return summary?.side ? summary : undefined
  })
  const setup = useSideWindow(sessionId, (window) => window.setup)
  const error = useSideWindow(sessionId, (window) => window.error)
  const { frame, onMoveStart, onResizeStart, onReset } = useSideFrame()
  const focus = useSideFocus(sessionId, side?.id ?? null, frame)
  const here = useMemo(
    () => (side ? { sideId: side.id, mainId: sessionId } : null),
    [side?.id, sessionId], // eslint-disable-line react-hooks/exhaustive-deps -- its id is all it takes.
  )
  const pane = useSidePane(side)
  const earlier = asksHere(setup) && shown === sessionId
  const readable = side !== undefined && (asksHere(setup) || sideAsked(side) || setup === null)
  return (
    <section
      ref={frame}
      tabIndex={-1}
      aria-label={t('side.title')}
      data-side-window=""
      data-kettu-pane="side-chat"
      className="ks-side-window"
      {...focus}
      {...KEEP_DRAGS}
    >
      <div
        className="ks-side__head"
        onPointerDown={onMoveStart}
        onDoubleClick={(event) => {
          if (!(event.target as Element).closest('button, input')) onReset()
        }}
      >
        <SideHead sessionId={sessionId} side={side} />
      </div>
      {setup && setup.way !== 'old' && setup.way !== 'separate' && !earlier && (
        <EarlierDraft sessionId={sessionId} />
      )}
      {setup?.way === 'old' || earlier ? (
        <Placeholder value={<Spinner className="size-4 text-muted-foreground" />}>
          <LegacySideChat key={sessionId} sessionId={sessionId} />
        </Placeholder>
      ) : readable ? (
        <PaneContext value={pane}>
          <SideChatContext value={here}>
            <SessionView
              key={side.id}
              sessionId={side.id}
              embedded
              // Keep the thread and its stored draft, but no send handler until the host can answer.
              lockedBar={!asksHere(setup) && <></>}
              blank={<Blank sessionId={sessionId} side={side} />}
            />
          </SideChatContext>
        </PaneContext>
      ) : !openingFresh && setup && !asksHere(setup) ? (
        <CannotAsk sessionId={sessionId} />
      ) : (
        <div className="ks-side__note">
          {error ? (
            <>
              <p role="alert">{error}</p>
              <Button size="sm" variant="outline" onClick={() => openSide(sessionId)}>
                {t('common:actions.retry')}
              </Button>
            </>
          ) : asksHere(setup) ? (
            <Button size="sm" variant="outline" onClick={() => openSide(sessionId)}>
              {t('side.new')}
            </Button>
          ) : (
            <Spinner className="size-4 text-muted-foreground" />
          )}
        </div>
      )}
      {EDGES.map((edge) => (
        <span
          key={edge}
          aria-hidden
          className="ks-side__edge"
          data-edge={edge}
          onPointerDown={(event) => onResizeStart(event, edge)}
        />
      ))}
    </section>
  )
}

/** The earlier draft stays on the parent until its author sends it there. */
function EarlierDraft({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation(['sidebar', 'session'])
  const editable = useSideWindow(sessionId, (window) => asksHere(window.setup))
  const draft = useSideChatStore((s) => s.drafts[sessionId])
  if (!draft) return null
  return (
    <details className="mx-3 mb-2 min-h-0 overflow-y-auto text-ui">
      <summary className="cursor-pointer text-secondary">{t('row.draftTooltip')}</summary>
      {editable && (
        <Button size="sm" variant="outline" onClick={() => pickEarlier(sessionId)}>
          {t('session:side.earlier')}
        </Button>
      )}
      <div className="max-h-32 overflow-y-auto break-words whitespace-pre-wrap select-text">
        {draft.quote && <blockquote className="text-secondary">{draft.quote}</blockquote>}
        {draft.text}
        {draft.images.map((image) => {
          const name = resolveAttachmentName(image)
          const src =
            image.data && image.mimeType?.startsWith('image/')
              ? `data:${image.mimeType};base64,${image.data}`
              : image.thumb
          return src?.startsWith('data:image/') ? (
            <img key={image.key} loading="lazy" src={src} alt={name} className="max-w-full" />
          ) : (
            <p key={image.key}>{name}</p>
          )
        })}
      </div>
    </details>
  )
}

// Files dropped on it are for the side chat, not for the session around it.
const keep = (event: DragEvent): void => event.stopPropagation()
const KEEP_DRAGS = { onDragEnter: keep, onDragOver: keep, onDragLeave: keep, onDrop: keep }

/** Notes whether the keyboard is in the window, and has Escape close it. */
function useSideFocus(
  sessionId: string,
  sideId: string | null,
  frame: RefObject<HTMLElement | null>,
) {
  const leave = useCallback(() => useSidesStore.setState({ active: null }), [])
  useEffect(() => leave, [leave])
  useEffect(() => {
    const el = frame.current
    if (!el) return
    // Before the composer sees it, which would take it as stopping the answer.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
      if (event.target instanceof HTMLInputElement || isSessionOverlayOpen(el)) return
      event.preventDefault()
      event.stopPropagation()
      if (sideId && firstWaiting(sideId)) pressWaitingCard(sideId, 'escape', event.repeat)
      else hideSide(sessionId)
    }
    el.addEventListener('keydown', onKeyDown, true)
    return () => el.removeEventListener('keydown', onKeyDown, true)
  }, [sessionId, sideId, frame])
  return {
    onFocus: () => {
      const id = sideId ?? sessionId
      if (useSidesStore.getState().active !== id) useSidesStore.setState({ active: id })
    },
    onBlur: (event: FocusEvent<HTMLElement>) => {
      const next = event.relatedTarget
      // A menu of its own is outside it in the page, and hands the focus back as it closes.
      if (next instanceof Node && !event.currentTarget.contains(next)) {
        if (!(next instanceof Element && next.closest('[data-overlay-layer]'))) leave()
      }
    },
  }
}

/** The pane as the side chat sees it: one of its own, in focus while the keyboard is in it. */
function useSidePane(side: SessionSummary | undefined) {
  const pane = usePane()
  const active = useSidesStore((s) => s.active !== null && s.active === side?.id)
  const { id, projectPath } = side ?? {}
  return useMemo(
    () => ({
      paneId: `${pane?.paneId ?? ''}:side`,
      view: { kind: 'session' as const, sessionId: id ?? '', projectPath: projectPath ?? '' },
      focused: active && (pane?.focused ?? true),
      cornered: false,
      split: false,
    }),
    [pane, active, id, projectPath],
  )
}

function Tool({
  icon,
  label,
  shortcut,
  disabled,
  onClick,
}: {
  icon: IconSvgElement
  label: string
  shortcut?: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className="kp-tool"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        <PaneIcon icon={icon} size={15} />
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {shortcut && <span className="ml-1.5 opacity-60">{shortcut}</span>}
      </TooltipContent>
    </Tooltip>
  )
}

/** The title bar: which side chat it is and the others, and what can be done with it. */
function SideHead({ sessionId, side }: { sessionId: string; side: SessionSummary | undefined }) {
  const { t } = useTranslation(['session', 'common', 'sidebar'])
  const shortcut = useFormattedShortcut('sideChat')
  const sides = useAskedSides(sessionId)
  const digesting = useSideWindow(sessionId, (window) => window.digesting)
  const canAsk = useSideWindow(sessionId, (window) => asksHere(window.setup))
  // Questions on the parent session can also be exported after the host upgrades.
  const old = useThreadsStore(
    (s) => (s.replicas[sessionId]?.state?.session.sideChat?.entries.length ?? 0) > 0,
  )
  const earlier = useSideWindow(sessionId, (window) => window.shown === sessionId)
  const queued = useThreadsStore(
    (s) => (s.replicas[sessionId]?.state?.session.sideChat?.queue?.length ?? 0) > 0,
  )
  const draft = useSideChatStore((s) => !!s.drafts[sessionId])
  const canReturn = canAsk && (old || queued || draft || earlier)
  const mainKept = useKeptPage(sessionId)
  const sideKept = useKeptPage(side?.id ?? '')
  const kept = mainKept || (side !== undefined && sideKept)
  const [renaming, setRenaming] = useState(false)
  const asked = side !== undefined && sideAsked(side)
  const answered = asked && (side.lastTurn != null || side.status === 'ready')
  return (
    <>
      {renaming && side ? (
        <input
          autoFocus
          className="ks-side__rename"
          defaultValue={sideName(side)}
          aria-label={t('side.name')}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === 'Enter') event.currentTarget.blur()
            else if (event.key === 'Escape') {
              event.stopPropagation()
              event.currentTarget.value = ''
              event.currentTarget.blur()
            }
          }}
          onBlur={(event) => {
            nameSide(side.id, event.currentTarget.value)
            setRenaming(false)
          }}
        />
      ) : asked || sides.length > 0 || old || canReturn ? (
        <SideList
          sessionId={sessionId}
          side={side}
          sides={sides}
          old={old}
          canReturn={canReturn}
          earlier={earlier}
        />
      ) : (
        <span className="ks-side__name">{t('side.title')}</span>
      )}
      <span className="flex-1" />
      {asked && (
        <>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="ks-side__sum"
                  disabled={!answered || digesting !== null}
                  onClick={() => void sumUpSide(sessionId, side.id)}
                />
              }
            >
              {digesting === side.id ? (
                <Spinner className="size-3.5" />
              ) : (
                <Glyph icon={ArrowMoveUpLeftIcon} size={14} />
              )}
              <span>{digesting === side.id ? t('side.summingUp') : t('side.sumUp')}</span>
            </TooltipTrigger>
            <TooltipContent>{t('side.sumUpNote')}</TooltipContent>
          </Tooltip>
          {canAsk && (
            <Tool
              icon={PencilEdit02Icon}
              label={t('side.new')}
              onClick={() => newSide(sessionId)}
            />
          )}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<button type="button" className="kp-tool" aria-label={t('side.more')} />}
            >
              <PaneIcon icon={MoreHorizontalIcon} size={15} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem
                disabled={kept}
                onClick={() => {
                  if (!kept) requestAnimationFrame(() => setRenaming(true))
                }}
              >
                <MenuGlyph icon={PencilEdit01Icon} />
                {t('side.rename')}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!canAsk || kept}
                onClick={() => void keepSide(sessionId, side.id)}
              >
                <MenuGlyph icon={ArrowUpRight01Icon} />
                {t('side.keep')}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => exportConversation(side)}>
                <MenuGlyph icon={Download04Icon} />
                {t('sidebar:export.menu')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={kept}
                onClick={() => deleteSide(sessionId, side.id)}
              >
                <MenuGlyph icon={Delete02Icon} />
                {t('side.delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
      <Tool
        icon={MinusSignIcon}
        label={t('side.hide')}
        shortcut={shortcut}
        onClick={() => hideSide(sessionId)}
      />
    </>
  )
}

/** The name of the side chat shown, which opens the list of the session's side chats. */
function SideList({
  sessionId,
  side,
  sides,
  old,
  canReturn,
  earlier,
}: {
  sessionId: string
  side: SessionSummary | undefined
  sides: readonly SessionSummary[]
  old: boolean
  canReturn: boolean
  earlier: boolean
}) {
  const { t } = useTranslation(['session', 'common'])
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const separate = useSideWindow(sessionId, (window) => window.setup?.way === 'separate')
  const waiting = sides.some((one) => one.id !== side?.id && one.status === 'awaiting_permission')
  return (
    // A press on the name may be the start of a drag, so the menu opens with the click after it.
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <button
        ref={anchor}
        type="button"
        className="ks-side__name"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span className="truncate">
          {earlier ? t('side.earlier') : side && sideAsked(side) ? sideName(side) : t('side.new')}
        </span>
        <Glyph icon={ArrowDown01Icon} size={13} />
        {waiting && <span className="shrink-0 text-hint text-tertiary">{t('side.waiting')}</span>}
      </button>
      <DropdownMenuContent anchor={anchor} align="start" className="w-75">
        {sides.map((one) => (
          <DropdownMenuItem key={one.id} onClick={() => pickSide(sessionId, one.id)}>
            <SideMark side={one} />
            <span className="min-w-0 flex-1 truncate">{sideName(one)}</span>
            <span className="shrink-0 text-hint text-tertiary">
              {one.status === 'awaiting_permission'
                ? t('side.waiting')
                : one.status === 'running'
                  ? t('side.replying')
                  : daysBefore(one.updatedAt) === 1
                    ? t('common:time.yesterdayTitle')
                    : resetDay(one.updatedAt)}
            </span>
            <span className="flex w-3.5 shrink-0 justify-center">
              {one.id === side?.id && <Glyph icon={Tick02Icon} size={13} />}
            </span>
          </DropdownMenuItem>
        ))}
        {canReturn && (
          <DropdownMenuItem onClick={() => (earlier ? newSide(sessionId) : pickEarlier(sessionId))}>
            <MenuGlyph icon={earlier ? PencilEdit02Icon : BubbleChatQuestionIcon} />
            {earlier ? t('side.new') : t('side.earlier')}
          </DropdownMenuItem>
        )}
        {separate && side && (
          <DropdownMenuItem onClick={() => openSide(sessionId)}>
            <MenuGlyph icon={BubbleChatQuestionIcon} />
            {t('side.title')}
          </DropdownMenuItem>
        )}
        {old && (
          <>
            {(sides.length > 0 || canReturn) && <DropdownMenuSeparator />}
            <DropdownMenuItem
              onClick={() => {
                const main = useSessionsStore.getState().byId[sessionId]
                if (main) exportSideChat(main)
              }}
            >
              <MenuGlyph icon={Download04Icon} />
              {t('side.exportOld')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SideMark({ side }: { side: SessionSummary }): ReactNode {
  if (side.status === 'running') {
    return <TurnDots phase="working" className="size-3.5" />
  }
  return <MenuGlyph icon={BubbleChatQuestionIcon} />
}

const SUGGESTED = ['progress', 'files', 'missed'] as const

/** What a side chat nothing was asked in yet shows above its composer. */
function Blank({ sessionId, side }: { sessionId: string; side: SessionSummary }) {
  const { t } = useTranslation('session')
  const setup = useSideWindow(sessionId, (window) => window.setup)
  const paneId = usePane()?.paneId
  const quoted = (side.side?.passages?.length ?? 0) > 0
  const agent = agentName(side.agentId, hostOfSession(side))
  return (
    <div className="ks-side__blank">
      <p>{t('side.blank')}</p>
      {!quoted && (
        <div className="ks-side__try">
          {SUGGESTED.map((key) => (
            <Button
              key={key}
              size="sm"
              variant="outline"
              onClick={() => openSide(sessionId, { question: t(`side.suggest.${key}`), paneId })}
            >
              {t(`side.suggest.${key}`)}
            </Button>
          ))}
        </div>
      )}
      {setup?.way === 'uncached' && (
        <p className="ks-side__cost">
          <Glyph icon={InformationCircleIcon} size={15} />
          <span>
            {setup.rereads
              ? t('side.cost', { agent, tokens: tokens(setup.rereads) })
              : t('side.costUnknown', { agent })}
          </span>
        </p>
      )}
    </div>
  )
}

/** Why no side chat can be asked here, and what can be done instead. */
function CannotAsk({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation('session')
  const way = useSideWindow(sessionId, (window) => window.setup?.way)
  const main = useSessionsStore((s) => s.byId[sessionId])
  const kept = useKeptPage(sessionId)
  const canAskOnParent = useThreadsStore(
    (s) => s.replicas[sessionId]?.state?.session.sideChat != null,
  )
  const used = useThreadsStore((s) => s.replicas[sessionId]?.state?.session.usage?.used ?? 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!main) return null
  const agent = agentName(main.agentId, hostOfSession(main))
  const passage = heldPassage(sessionId)
  const apart = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await openApart(sessionId)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  if (way !== 'separate') {
    return (
      <div className="ks-side__cannot">
        <h3>{way === 'old' ? t('side.old.title') : t('side.none.title', { agent })}</h3>
        <p>{t('side.none.body')}</p>
      </div>
    )
  }
  return (
    <div className="ks-side__cannot">
      {canAskOnParent ? (
        <Placeholder value={<Spinner className="size-4 text-muted-foreground" />}>
          <LegacySideChat key={sessionId} sessionId={sessionId} />
        </Placeholder>
      ) : (
        <h3>{t('side.apart.title', { agent })}</h3>
      )}
      <p>
        {used > 0 ? t('side.apart.bodyTokens', { tokens: tokens(used) }) : t('side.apart.body')}
      </p>
      {!canAskOnParent && passage && <blockquote>{passage.text}</blockquote>}
      <Button className="self-start" disabled={busy || kept} onClick={() => void apart()}>
        {busy && <Spinner />}
        {t('side.apart.open')}
      </Button>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  )
}
