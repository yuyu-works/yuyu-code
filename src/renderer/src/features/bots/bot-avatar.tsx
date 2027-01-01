// A Yuyu Code Bot avatar shows a preset's figure acting the Bot's state, in the set the Bot picked
// (a geometric monster or a plush blob), a monogram in one of eight palettes, or an uploaded
// square image in a squircle (26% corner radius).

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { parseStoredAvatarRig, type AvatarRig } from '@shared/avatar-rig'
import {
  botAvatarPreset,
  botAvatarSet,
  type BotAvatar as BotAvatarSpec,
  type BotAvatarPalette,
  type BotAvatarPreset,
  type BotAvatarSet,
  type BotStatus,
} from '@shared/bots'
import { showsExternalMark, type ExternalBotAccount } from '@shared/external-bots'
import { lazyPart } from '@renderer/components/lazy-part'
import { PartBoundary } from '@renderer/components/part-boundary'
import { ThemedAvatar } from '@renderer/components/ui/avatar'
import { useUiPart } from '@renderer/components/ui/ui-part'
import { useDrawnAvatar, useDrawnAvatars } from '@renderer/lib/use-drawn-avatar'
import { cn } from '@renderer/lib/utils'
import { useBotsStore } from '@renderer/stores/bots'
import { useFigureCues, type Scene } from './yuyu/cues'
import { BotFigure, type FigureState } from './yuyu/monster'
import { useFigureMotion } from './yuyu/motion'
import { figureColors } from './yuyu/palette'
import { watchOnScreen } from './yuyu/seen'
import { useStage, type Stage } from './yuyu/stage'
import { useFigureTouch } from './yuyu/touch'
import { ExternalFace } from './external/mark'
import { replayMotions, restsIn, useRestTurns } from './rest-turns'

const BotRig = lazyPart(() => import('./bot-rig').then((m) => ({ default: m.BotRig })))

export type BotAvatarSize =
  12 | 14 | 16 | 18 | 20 | 22 | 24 | 26 | 28 | 30 | 32 | 36 | 38 | 40 | 42 | 44 | 56 | 64

/** Palette background/foreground token styles for monogram and subtle backing fills. */
const PALETTE_STYLE: Record<BotAvatarPalette, CSSProperties> = {
  fox: { backgroundColor: 'var(--bot-avatar-fox-bg)', color: 'var(--bot-avatar-fox-fg)' },
  slate: { backgroundColor: 'var(--bot-avatar-slate-bg)', color: 'var(--bot-avatar-slate-fg)' },
  sage: { backgroundColor: 'var(--bot-avatar-sage-bg)', color: 'var(--bot-avatar-sage-fg)' },
  indigo: { backgroundColor: 'var(--bot-avatar-indigo-bg)', color: 'var(--bot-avatar-indigo-fg)' },
  amber: { backgroundColor: 'var(--bot-avatar-amber-bg)', color: 'var(--bot-avatar-amber-fg)' },
  rose: { backgroundColor: 'var(--bot-avatar-rose-bg)', color: 'var(--bot-avatar-rose-fg)' },
  cyan: { backgroundColor: 'var(--bot-avatar-cyan-bg)', color: 'var(--bot-avatar-cyan-fg)' },
  plum: { backgroundColor: 'var(--bot-avatar-plum-bg)', color: 'var(--bot-avatar-plum-fg)' },
}

function figureStyle(palette: BotAvatarPalette): CSSProperties {
  const style = PALETTE_STYLE[palette] ?? PALETTE_STYLE.fox
  return { ...style, ...figureColors(palette) } as CSSProperties
}

/** A preset's figure, resting, for the picker's grid. */
export function BotPresetGlyph({
  preset,
  palette,
  set = 'geo',
  size,
  className,
}: {
  preset: BotAvatarPreset
  palette: BotAvatarPalette
  set?: BotAvatarSet
  /** The glyph's size in px, which decides how much of the figure is drawn. */
  size: number
  className?: string
}) {
  return (
    <span
      aria-hidden
      className={cn('relative block overflow-hidden rounded-[26%]', className)}
      style={figureStyle(palette)}
    >
      <BotFigure preset={preset} set={set} state="idle" size={size} marks={false} quiet />
    </span>
  )
}

const FIGURE_STATE: Record<BotStatus, FigureState> = {
  idle: 'idle',
  running: 'working',
  needs_you: 'needs',
  paused: 'paused',
}

/** How long the done flourish shows after a Bot's work ends, before it rests again. */
const DONE_MS = 1800

/** Only finishing work plays the flourish. Unread results keep the smile after it ends. */
function useFigureState(
  botId: string | undefined,
  status: BotStatus | undefined,
  unread: boolean,
  scene: Scene | null,
): FigureState {
  const [seen, setSeen] = useState({ botId, status })
  const [done, setDone] = useState(false)
  const [spoiled, setSpoiled] = useState(false)
  if (seen.botId !== botId || seen.status !== status) {
    setSeen({ botId, status })
    setDone(seen.botId === botId && seen.status === 'running' && status === 'idle')
  }
  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(() => setDone(false), DONE_MS)
    return () => window.clearTimeout(timer)
  }, [done])
  // A turn that failed or was cut short is no reason for it. Word of that comes a moment before the
  // status or after it.
  if (done && spoiled) setDone(false)
  useEffect(
    () =>
      scene?.listen((cue) => {
        if (cue === 'failed' || cue === 'stopped') setSpoiled(true)
      }),
    [scene],
  )
  useEffect(() => {
    if (!spoiled) return
    const timer = window.setTimeout(() => setSpoiled(false), DONE_MS)
    return () => window.clearTimeout(timer)
  }, [spoiled])
  if (done) return 'done'
  if (unread && (status === 'idle' || status === undefined)) return 'unread'
  return FIGURE_STATE[status ?? 'idle'] ?? 'idle'
}

/** Computes squircle radius (26%) and monogram font size for any standard avatar size. */
function boxGeometry(size: BotAvatarSize): { radius: number; fontSize: number } {
  const radius = size <= 12 ? 3.5 : Math.max(4, Math.round(size * 0.26))
  const fontSize = Math.max(8, Math.round(size * 0.44))
  return { radius, fontSize }
}

export interface BotAvatarProps {
  avatar: BotAvatarSpec
  name: string
  /** Required when avatar.kind === 'image' and loading the saved file from host storage. */
  botId?: string
  /** The account the Bot stands for, while there is no Bot yet; else it is known by `botId`. */
  external?: Pick<ExternalBotAccount, 'provider' | 'color'>
  /** Direct data URL preview for unsaved uploads inside the Bot editor. */
  imageDataUrl?: string | null
  size?: BotAvatarSize
  status?: BotStatus
  /** The sidebar also accounts for unread chats and the Bot currently being viewed. */
  unread?: boolean
  /**
   * Surface behind the avatar. The sidebar's Bot row names the state itself, so there the avatar
   * draws no badge, mark or light and plays each change of state once instead of looping.
   */
  surface?: 'app' | 'sidebar'
  /**
   * Where the avatar is the page's subject, as on a Bot's own page: it reacts to pokes, strokes, a
   * long press and a drag, its eyes follow the pointer, and left alone it dozes off. In a button it
   * leaves the clicks and the keys to the button; in a card that opens something, only the keys.
   */
  interactive?: boolean | 'in-button' | 'in-card'
  /** What the avatar follows its Bot's work by, and on the Bot's own page the user as well. */
  scene?: Scene | null
  /** The avatars it shares a page with, which it notices and which notice it. */
  stage?: Stage | null
  className?: string
}

/** A pack's still picture, which moves as a whole. */
function PackPicture({
  src,
  name,
  state,
  animate,
  faded,
}: {
  src: string
  name: string
  state: FigureState
  animate: boolean
  faded: boolean
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const rests = restsIn(state)
  useRestTurns(ref, rests && animate, replayMotions)
  return (
    <span
      ref={ref}
      className="kba-pack-live relative block h-full w-full"
      data-state={state}
      data-live={animate ? '' : undefined}
      data-quiet={rests ? '' : undefined}
    >
      <img
        src={src}
        alt={name}
        draggable={false}
        className={cn('kba-pack-live__img', faded && 'opacity-65')}
      />
    </span>
  )
}

const DEFAULT_AVATAR: BotAvatarSpec = { kind: 'preset', preset: 'fox', palette: 'fox' }

/** Squircle Bot avatar; a preset monster acts `status`, other kinds show it in a badge. */
export function BotAvatar({
  avatar: rawAvatar,
  name: rawName,
  botId,
  external: given,
  imageDataUrl,
  size = 32,
  status,
  unread,
  surface = 'app',
  interactive = false,
  scene = null,
  stage = null,
  className,
}: BotAvatarProps) {
  const chosen = rawAvatar ?? DEFAULT_AVATAR
  const name = typeof rawName === 'string' ? rawName : ''
  const themed = useUiPart('ui.avatar')
  const hasUnread = useBotsStore(
    (s) => unread ?? (status === 'idle' && !!botId && s.byId[botId]?.unread === true),
  )
  const figureState = useFigureState(botId, status, hasUnread, scene)
  const packState = figureState === 'unread' ? 'idle' : figureState
  const animate = size >= 32
  const known = useBotsStore((s) => (botId ? s.byId[botId]?.external : undefined))
  const away = useBotsStore((s) => {
    const state = botId ? s.byId[botId]?.externalState?.state : undefined
    return state !== undefined && state !== 'ready'
  })
  const external = given ?? known
  const face = external && !imageDataUrl && showsExternalMark(external.provider, chosen)
  const packStateFile =
    chosen.kind === 'pack' ? (chosen.stateFiles?.[packState] ?? chosen.file) : null
  const primaryFile = chosen.kind === 'image' || chosen.kind === 'pack' ? chosen.file : null
  const rigFile = chosen.kind === 'pack' && chosen.rigFile ? chosen.rigFile : null
  const rigAssetFiles = chosen.kind === 'pack' ? (chosen.rigAssets ?? undefined) : undefined
  const imageKey =
    botId && packStateFile
      ? `${botId}:${packStateFile}`
      : botId && primaryFile && typeof primaryFile === 'string'
        ? `${botId}:${primaryFile}`
        : null
  const fallbackKey =
    botId && chosen.kind === 'pack' && primaryFile && packStateFile !== primaryFile
      ? `${botId}:${primaryFile}`
      : null
  const rigKey = botId && rigFile ? `${botId}:${rigFile}` : null
  const cachedUrl = useBotsStore((s) => (imageKey ? s.avatars[imageKey] : undefined))
  const fallbackUrl = useBotsStore((s) => (fallbackKey ? s.avatars[fallbackKey] : undefined))
  const cachedRigRaw = useBotsStore((s) => (rigKey ? s.avatars[rigKey] : undefined))
  const allAvatars = useBotsStore((s) =>
    rigAssetFiles && rigAssetFiles.length > 0 ? s.avatars : null,
  )
  const ensureAvatarLoaded = useBotsStore((s) => s.ensureAvatarLoaded)

  useEffect(() => {
    if (!botId || imageDataUrl) return
    const targetFile = packStateFile ?? primaryFile
    if (targetFile && !cachedUrl) {
      void ensureAvatarLoaded(botId, targetFile)
    }
    if (fallbackKey && primaryFile && !fallbackUrl) {
      void ensureAvatarLoaded(botId, primaryFile)
    }
    if (rigFile && !cachedRigRaw) {
      void ensureAvatarLoaded(botId, rigFile)
    }
    if (rigAssetFiles) {
      for (const file of rigAssetFiles) {
        if (!allAvatars?.[`${botId}:${file}`]) {
          void ensureAvatarLoaded(botId, file)
        }
      }
    }
  }, [
    botId,
    packStateFile,
    primaryFile,
    rigFile,
    rigAssetFiles,
    imageDataUrl,
    cachedUrl,
    fallbackKey,
    fallbackUrl,
    cachedRigRaw,
    allAvatars,
    ensureAvatarLoaded,
  ])

  const parsedRig: AvatarRig | null = useMemo(
    () => (cachedRigRaw ? parseStoredAvatarRig(cachedRigRaw) : null),
    [cachedRigRaw],
  )
  const rigAssetUrls = useMemo(() => {
    if (!botId || !rigAssetFiles || rigAssetFiles.length === 0 || !allAvatars) return undefined
    const map: Record<string, string> = {}
    for (const file of rigAssetFiles) {
      const url = allAvatars[`${botId}:${file}`]
      if (url) map[file] = url
    }
    return map
  }, [botId, rigAssetFiles, allAvatars])
  const drawnRigAssets = useDrawnAvatars(rigAssetUrls)
  const rigReady =
    parsedRig !== null &&
    (!rigAssetFiles || rigAssetFiles.every((f) => Boolean(drawnRigAssets?.[f])))

  const { fontSize } = boxGeometry(size)
  const drawnImage = useDrawnAvatar(imageDataUrl ?? cachedUrl)
  const drawnFallback = useDrawnAvatar(fallbackUrl)
  const resolvedImage = drawnImage ?? drawnFallback ?? null
  // Only an image that came and could not be drawn: one still on its way says nothing yet.
  const undrawable = !rigReady && drawnImage === null && (!fallbackKey || drawnFallback === null)
  const avatar = undrawable ? DEFAULT_AVATAR : chosen
  // Older hosts still send the ids from before these presets.
  const preset = avatar.kind === 'preset' ? (botAvatarPreset(avatar.preset) ?? 'fox') : null
  // A photo and a pack's own art have no palette.
  const palette =
    avatar.kind === 'image' || (avatar.kind === 'pack' && avatar.mode !== 'tinted')
      ? null
      : (avatar.palette ?? 'fox')
  const paletteStyle = palette ? figureStyle(palette) : PALETTE_STYLE.slate
  const fallbackInitial = [...(name.trim() || 'B')].slice(0, 1).join('').toUpperCase()
  const paused = status === 'paused'
  const quiet = surface === 'sidebar'
  const set = botAvatarSet(avatar)
  const { attach, actor, live, mood, particles } = useFigureMotion({
    state: figureState,
    size,
    enabled: preset !== null && size >= 20,
    quiet,
  })
  const on = live && !!interactive
  const dozes = figureState === 'idle' || figureState === 'unread'
  useFigureCues(actor, { on, scene, state: figureState, dozes, size })
  const box = useRef<HTMLSpanElement>(null)
  useStage(actor, { on, stage, avatar: box, state: figureState })
  const inCard = interactive === 'in-card'
  const touch = useFigureTouch(actor, {
    on,
    within: inCard ? 'card' : interactive === 'in-button' ? 'button' : null,
    avatar: box,
    stage,
    dozes,
    mood,
    set,
    preset: preset ?? 'fox',
    palette: avatar.kind === 'preset' ? avatar.palette : null,
    size,
  })
  const pressable = touch !== undefined && interactive === true
  // Keep the sidebar quiet. Elsewhere a light round the tile says the Bot is at work, and a corner
  // mark the other states from 28 px, except on a plush blob from 32 px, whose props say them.
  const marks = !quiet && preset !== null && size >= 28 && (set === 'geo' || size <= 30)
  const badge = quiet || (preset !== null && size >= 28) ? undefined : status
  const radius = size <= 12 ? '3.5px' : `max(4px, calc(var(--bot-avatar-size, ${size}px) * 0.26))`

  const picture = face ? (
    <ExternalFace provider={external.provider} color={external.color} away={away} />
  ) : avatar.kind === 'pack' && !imageDataUrl && rigReady && parsedRig ? (
    <span role="img" aria-label={name} className="relative block h-full w-full">
      <PartBoundary>
        <BotRig
          rig={parsedRig}
          state={packState}
          rests={restsIn(packState)}
          animate={animate}
          assets={drawnRigAssets}
          className={cn(paused && marks && 'opacity-65')}
        />
      </PartBoundary>
    </span>
  ) : avatar.kind === 'pack' && resolvedImage ? (
    <PackPicture
      src={resolvedImage}
      name={name}
      state={packState}
      animate={animate}
      faded={paused && marks}
    />
  ) : avatar.kind === 'image' && resolvedImage ? (
    <span className="relative block h-full w-full">
      <img
        src={resolvedImage}
        alt={name}
        draggable={false}
        className={cn('h-full w-full object-cover', paused && marks && 'opacity-65')}
        style={
          avatar.crop
            ? {
                transform: `translate(${avatar.crop.x}%, ${avatar.crop.y}%) scale(${avatar.crop.scale})`,
              }
            : undefined
        }
      />
    </span>
  ) : preset ? (
    <span role="img" aria-label={name} className="relative block h-full w-full">
      <BotFigure
        ref={attach}
        preset={preset}
        set={set}
        state={figureState}
        mood={mood}
        size={size}
        marks={marks}
        quiet={quiet}
      />
    </span>
  ) : (
    <span style={{ fontSize, lineHeight: 1 }} className="uppercase">
      {avatar.kind === 'monogram' && typeof avatar.text === 'string' && avatar.text.trim()
        ? avatar.text.trim().slice(0, 2)
        : fallbackInitial}
    </span>
  )
  const showBusy = figureState === 'working' && !quiet
  const showSleep = mood === 'asleep'
  const showBurst = particles.length > 0
  const showBadge = badge !== undefined && badge !== 'idle'
  const mark = (showBusy || showSleep || showBurst || showBadge) && (
    <>
      {showBusy && (
        <span
          ref={watchOnScreen}
          aria-hidden
          className="kbf-busy"
          style={
            {
              '--c': 'var(--thread-fox)',
              ...(palette && figureColors(palette)),
              borderRadius: radius,
            } as CSSProperties
          }
        >
          <i />
        </span>
      )}

      {showSleep && (
        <span ref={watchOnScreen} aria-hidden className="ym-zz">
          <i>z</i>
          <i>z</i>
        </span>
      )}

      {showBurst && (
        <span aria-hidden className="ym-burst">
          {particles.map((p) => (
            <i key={p.id} className="ym-bit" data-kind={p.kind} style={p.style}>
              {p.kind === 'heart' && (
                <svg viewBox="-8.5 -1.5 17 16">
                  <path d="M0 3C-3-1-8 0-8 4C-8 8-3 11 0 14C3 11 8 8 8 4C8 0 3-1 0 3Z" />
                </svg>
              )}
            </i>
          ))}
        </span>
      )}

      {/* Bottom-right status indicator (needs_you / paused; idle stays clean) */}
      {showBadge && badge === 'needs_you' && (
        <span
          aria-hidden
          className={cn(
            'absolute -right-0.5 -bottom-0.5 rounded-full bg-(--attention-dot) ring-2',
            'ring-(--bg-app)',
            size <= 24 ? 'size-[7px]' : size <= 36 ? 'size-[9px]' : 'size-[10px]',
          )}
        />
      )}
      {showBadge && badge === 'paused' && (
        <span
          aria-hidden
          className={cn(
            'absolute -right-0.5 -bottom-0.5 grid place-items-center rounded-full bg-(--bg-subtle) text-(--text-tertiary) ring-2',
            'ring-(--bg-app)',
            size <= 24 ? 'size-[9px]' : 'size-[11px]',
          )}
        >
          <span className="flex gap-[1.5px]">
            <span className="h-[5px] w-[1.5px] rounded-full bg-current" />
            <span className="h-[5px] w-[1.5px] rounded-full bg-current" />
          </span>
        </span>
      )}
    </>
  )
  const room = {
    '--bot-avatar-base': `${size}px`,
    width: 'var(--bot-avatar-size, var(--bot-avatar-base))',
    height: 'var(--bot-avatar-size, var(--bot-avatar-base))',
    ...(pressable && { borderRadius: radius }),
  } as CSSProperties
  const rootClassName = cn(
    // A page of cards still scrolls by a finger that lands on one.
    touch && (inCard ? 'touch-pan-y' : 'touch-none'),
    touch && interactive !== 'in-button' && 'cursor-grab active:cursor-grabbing',
    className,
  )
  // An avatar that reacts to a click takes keyboard focus as well, with the ring on its corners.
  const drawn = (
    <span
      data-kettu-slot="avatar"
      ref={box}
      className={cn('relative inline-flex shrink-0 select-none', rootClassName)}
      data-interactive={touch ? '' : undefined}
      data-no-swipe={touch ? '' : undefined}
      {...(pressable && { role: 'button', tabIndex: 0, 'aria-label': name })}
      {...touch}
      style={room}
    >
      <span
        className={cn(
          'grid h-full w-full place-items-center overflow-hidden border border-(--border-subtle) font-semibold transition-opacity',
          size >= 28 && 'shadow-2xs',
          paused && !preset && 'opacity-55 grayscale',
        )}
        style={{ ...paletteStyle, borderRadius: radius }}
      >
        {picture}
      </span>
      {mark}
    </span>
  )
  if (!themed) return drawn
  return (
    <ThemedAvatar
      of={themed}
      data={{ size, kind: 'bot', name, state: status ?? 'idle' }}
      className={rootClassName}
      picture={
        <span
          className={cn(
            'grid size-full place-items-center overflow-hidden font-semibold',
            paused && !preset && 'opacity-55 grayscale',
          )}
          style={paletteStyle}
        >
          {picture}
        </span>
      }
      mark={mark}
      render={
        <span
          ref={box}
          data-interactive={touch ? '' : undefined}
          data-no-swipe={touch ? '' : undefined}
          {...(pressable && { role: 'button', tabIndex: 0, 'aria-label': name })}
          {...touch}
          style={room}
        />
      }
      fallback={drawn}
    />
  )
}
