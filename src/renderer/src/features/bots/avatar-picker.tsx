// Bot avatar picker: a character from the built-in sets (geometric and plush monsters) or an
// installed avatar pack, a 1-2 character monogram in one of eight palettes, or a center-cropped
// local image of at most 64 KB.

import {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { ArrowRight01Icon, ImageUploadIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  mergeAvatarPickerPacks,
  resolveAvatarLocalizedName,
  resolveAvatarPackLocaleText,
  type AvatarPackAvatar,
  type AvatarPickerPackEntry,
  type InstalledAvatarPack,
} from '@shared/avatar-packs'
import { collectAvatarRigAssets } from '@shared/avatar-rig'
import { BOT_AVATAR_EXT, BOT_AVATAR_TARGET_PX, encodeSquareAvatar } from '@shared/bot-avatar-image'
import {
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PRESETS,
  BOT_AVATAR_SETS,
  botAvatarSet,
  type BotAvatar as BotAvatarSpec,
  type BotAvatarMimeType,
  type BotAvatarPalette,
  type BotAvatarPreset,
  type BotAvatarSet,
} from '@shared/bots'
import { Icon } from '@renderer/components/affect/app-shell'
import { observeInView } from '@renderer/features/artifacts/use-in-view'
import { useStableCallback } from '@renderer/features/session/composer/use-stable-callback'
import { Segmented, SetButton, SetInput } from '@renderer/features/settings/controls'
import { moveGridFocus } from '@renderer/lib/grid-focus'
import { useDrawnAvatar, useDrawnAvatars } from '@renderer/lib/use-drawn-avatar'
import {
  currentAvatar,
  FIRST_CHARACTER,
  pickPreset,
  presetBase,
  sameAvatar,
  sendPick,
  showAvatar,
  type Picks,
  type PresetPick,
} from './avatar-picks'
import {
  avatarPackHostKey,
  EMPTY_AVATAR_PACKS,
  retainAvatarPackAssets,
  useAvatarPacksStore,
} from '@renderer/stores/avatar-packs'
import { openMarketplace } from '@renderer/stores/view'
import { BotAvatar, BotPresetGlyph } from './bot-avatar'
import { BotRig } from './bot-rig'
import './bot-editor.css'

type Tab = 'preset' | 'monogram' | 'upload'

const SWATCH_COLOR: Record<BotAvatarPalette, CSSProperties> = {
  fox: { backgroundColor: 'var(--bot-avatar-fox-fg)' },
  slate: { backgroundColor: 'var(--bot-avatar-slate-fg)' },
  sage: { backgroundColor: 'var(--bot-avatar-sage-fg)' },
  indigo: { backgroundColor: 'var(--bot-avatar-indigo-fg)' },
  amber: { backgroundColor: 'var(--bot-avatar-amber-fg)' },
  rose: { backgroundColor: 'var(--bot-avatar-rose-fg)' },
  cyan: { backgroundColor: 'var(--bot-avatar-cyan-fg)' },
  plum: { backgroundColor: 'var(--bot-avatar-plum-fg)' },
}

const TINTED_TILE_STYLE: Record<BotAvatarPalette, CSSProperties> = {
  fox: {
    backgroundColor: 'var(--bot-avatar-fox-bg)',
    color: 'var(--bot-avatar-fox-fg)',
    '--c': 'var(--bot-avatar-fox-paper)',
  } as CSSProperties,
  slate: {
    backgroundColor: 'var(--bot-avatar-slate-bg)',
    color: 'var(--bot-avatar-slate-fg)',
    '--c': 'var(--bot-avatar-slate-paper)',
  } as CSSProperties,
  sage: {
    backgroundColor: 'var(--bot-avatar-sage-bg)',
    color: 'var(--bot-avatar-sage-fg)',
    '--c': 'var(--bot-avatar-sage-paper)',
  } as CSSProperties,
  indigo: {
    backgroundColor: 'var(--bot-avatar-indigo-bg)',
    color: 'var(--bot-avatar-indigo-fg)',
    '--c': 'var(--bot-avatar-indigo-paper)',
  } as CSSProperties,
  amber: {
    backgroundColor: 'var(--bot-avatar-amber-bg)',
    color: 'var(--bot-avatar-amber-fg)',
    '--c': 'var(--bot-avatar-amber-paper)',
  } as CSSProperties,
  rose: {
    backgroundColor: 'var(--bot-avatar-rose-bg)',
    color: 'var(--bot-avatar-rose-fg)',
    '--c': 'var(--bot-avatar-rose-paper)',
  } as CSSProperties,
  cyan: {
    backgroundColor: 'var(--bot-avatar-cyan-bg)',
    color: 'var(--bot-avatar-cyan-fg)',
    '--c': 'var(--bot-avatar-cyan-paper)',
  } as CSSProperties,
  plum: {
    backgroundColor: 'var(--bot-avatar-plum-bg)',
    color: 'var(--bot-avatar-plum-fg)',
    '--c': 'var(--bot-avatar-plum-paper)',
  } as CSSProperties,
}

function PickerPackTile({
  pack,
  avatar,
  active,
  palette,
  hostId,
  seen,
}: {
  pack: InstalledAvatarPack
  avatar: AvatarPackAvatar
  active: boolean
  palette: BotAvatarPalette
  hostId: string | null
  /** Whether the list was scrolled here yet; until then the tile holds the image's place. */
  seen: boolean
}) {
  const hKey = avatarPackHostKey(hostId)
  const rigPaths = useMemo(
    () => (active && seen && avatar.rig ? collectAvatarRigAssets(avatar.rig) : []),
    [active, seen, avatar.rig],
  )
  const allAssets = useAvatarPacksStore((s) => (rigPaths.length > 0 ? s.assets : null))
  const ensureAsset = useAvatarPacksStore((s) => s.ensureAsset)

  useEffect(() => {
    if (rigPaths.length === 0) return
    return retainAvatarPackAssets(rigPaths.map((rel) => `${hKey}:${pack.id}:${rel}`))
  }, [rigPaths, hKey, pack.id])

  useEffect(() => {
    for (const rel of rigPaths) {
      if (!allAssets?.[`${hKey}:${pack.id}:${rel}`]) {
        void ensureAsset(pack.id, rel, hostId)
      }
    }
  }, [rigPaths, allAssets, hKey, pack.id, hostId, ensureAsset])

  const rigAssets = useMemo(() => {
    if (rigPaths.length === 0 || !allAssets) return undefined
    const map: Record<string, string> = {}
    for (const rel of rigPaths) {
      const url = allAssets[`${hKey}:${pack.id}:${rel}`]
      if (url) map[rel] = url
    }
    return map
  }, [rigPaths, allAssets, hKey, pack.id])
  const drawnRigAssets = useDrawnAvatars(rigAssets)
  const rigReady =
    active && seen && Boolean(avatar.rig) && rigPaths.every((rel) => Boolean(drawnRigAssets?.[rel]))

  const previewUrl = useDrawnAvatar(seen ? pack.previews?.[avatar.id] : null)
  const tileStyle = avatar.mode === 'tinted' ? TINTED_TILE_STYLE[palette] : TINTED_TILE_STYLE.slate

  return (
    <span className="kbe-preset-btn__img overflow-hidden block" style={tileStyle}>
      {rigReady && avatar.rig ? (
        <BotRig rig={avatar.rig} state="idle" animate assets={drawnRigAssets} />
      ) : previewUrl ? (
        <img
          src={previewUrl}
          alt=""
          decoding="async"
          draggable={false}
          className="h-full w-full object-cover"
        />
      ) : previewUrl === null ? (
        <BotPresetGlyph preset="fox" palette="fox" size={42} className="size-full" />
      ) : null}
    </span>
  )
}

/** A character's address in the list: its group, then its id there. */
const tileKey = (group: string, id: string) => `${group}/${id}`
const packGroup = (packId: string) => `pack:${packId}`

/** The character `key` names in `group`, so a group renders again only for its own changes. */
const inGroup = (key: string | undefined, group: string) =>
  key?.startsWith(`${group}/`) ? key.slice(group.length + 1) : undefined

/** The installed avatar a Bot's own copy came from; null once its pack is gone. */
function findPackAvatar(
  entries: AvatarPickerPackEntry[],
  { packId, avatarId }: Extract<BotAvatarSpec, { kind: 'pack' }>,
) {
  const entry = entries.find(({ pack }) => pack.id === packId)
  const avatar = entry?.pack.avatars.find(({ id }) => id === avatarId)
  return entry && avatar ? { entry, avatar } : null
}

function AvatarTile({
  tile,
  name,
  selected,
  tabStop,
  onPick,
  children,
}: {
  tile: string
  name: string
  selected: boolean
  tabStop: boolean
  onPick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      tabIndex={tabStop ? 0 : -1}
      title={name}
      data-avatar-tile={tile}
      data-active={selected ? 'true' : undefined}
      onClick={onPick}
      className="kbe-preset-btn"
    >
      {children}
      <span className="kbe-preset-btn__name">{name}</span>
    </button>
  )
}

function AvatarGroup({
  name,
  note,
  ref,
  children,
}: {
  name: string
  note?: string
  ref?: Ref<HTMLDivElement>
  children: ReactNode
}) {
  const label = useId()
  return (
    <div ref={ref} role="group" aria-labelledby={label} className="kbe-group">
      <div id={label} role="presentation" className="kbe-group__head">
        <span className="kbe-group__name">{name}</span>
        {note && <span className="kbe-group__note">{note}</span>}
      </div>
      <div role="presentation" className="kbe-preset-grid">
        {children}
      </div>
    </div>
  )
}

const SetGroup = memo(function SetGroup({
  set,
  palette,
  selected,
  tabStop,
  onPick,
}: {
  set: BotAvatarSet
  palette: BotAvatarPalette
  selected: string | undefined
  tabStop: string | undefined
  onPick: (set: BotAvatarSet, preset: BotAvatarPreset) => void
}) {
  const { t } = useTranslation('bots')
  const { t: own } = useTranslation('yuyu')
  return (
    <AvatarGroup name={own(`avatar.sets.${set}`)}>
      {BOT_AVATAR_PRESETS.map((preset) => (
        <AvatarTile
          key={preset}
          tile={tileKey(set, preset)}
          name={set === 'blob' ? own(`avatar.plush.${preset}`) : t(`avatar.presets.${preset}`)}
          selected={selected === preset}
          tabStop={tabStop === preset}
          onPick={() => onPick(set, preset)}
        >
          <BotPresetGlyph
            preset={preset}
            palette={palette}
            set={set}
            size={42}
            className="kbe-preset-btn__img"
          />
        </AvatarTile>
      ))}
    </AvatarGroup>
  )
})

const PackGroup = memo(function PackGroup({
  entry,
  palette,
  selected,
  selectedPalette,
  tabStop,
  onPick,
}: {
  entry: AvatarPickerPackEntry
  /** The color of a tinted avatar its pack gives none. */
  palette: BotAvatarPalette
  selected: string | undefined
  selectedPalette: BotAvatarPalette | undefined
  tabStop: string | undefined
  onPick: (
    entry: AvatarPickerPackEntry,
    avatar: AvatarPackAvatar,
    palette: BotAvatarPalette,
  ) => void
}) {
  const { t, i18n } = useTranslation('bots')
  const { pack, sourceHostId } = entry
  const group = useRef<HTMLDivElement>(null)
  // Many packs hold hundreds of images, so a group decodes its own once it is scrolled to.
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    if (seen || !group.current) return
    return observeInView(group.current, (inView) => {
      if (inView) setSeen(true)
    })
  }, [seen])

  return (
    <AvatarGroup
      ref={group}
      name={resolveAvatarPackLocaleText(pack, i18n.language).name}
      note={t('avatar.packStatesCount', { count: pack.states.length })}
    >
      {pack.avatars.map((avatar) => {
        const active = selected === avatar.id
        // A tile shows the colors picking it gives.
        const shown = (active && selectedPalette) || (avatar.defaultPalette ?? palette)
        return (
          <AvatarTile
            key={avatar.id}
            tile={tileKey(packGroup(pack.id), avatar.id)}
            name={resolveAvatarLocalizedName(avatar.name, avatar.locales, i18n.language)}
            selected={active}
            tabStop={tabStop === avatar.id}
            onPick={() => onPick(entry, avatar, shown)}
          >
            <PickerPackTile
              pack={pack}
              avatar={avatar}
              active={active}
              palette={shown}
              hostId={sourceHostId}
              seen={seen}
            />
          </AvatarTile>
        )
      })}
    </AvatarGroup>
  )
})

/** The arrow keys pick the color next to the focused one, as in any radio group. */
function pickNextColor(event: KeyboardEvent<HTMLElement>): void {
  const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown'
  if (!forward && event.key !== 'ArrowLeft' && event.key !== 'ArrowUp') return
  const swatches = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'))
  const at = swatches.indexOf(event.target as HTMLElement)
  const next = swatches.at((at + (forward ? 1 : -1)) % swatches.length)
  event.preventDefault()
  next?.focus()
  next?.click()
}

function PaletteRow({
  value,
  off = false,
  onPick,
}: {
  value: BotAvatarPalette
  /** Whether the avatar has no color to pick. The row then keeps its room, so nothing moves. */
  off?: boolean
  onPick: (palette: BotAvatarPalette) => void
}) {
  const { t } = useTranslation('bots')
  return (
    <div
      className="kbe-palette-row"
      role="radiogroup"
      aria-label={t('avatar.paletteLabel')}
      data-off={off ? '' : undefined}
      onKeyDown={pickNextColor}
    >
      {BOT_AVATAR_PALETTES.map((palette) => {
        const active = value === palette
        return (
          <button
            key={palette}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={t(`avatar.palettes.${palette}`)}
            title={t(`avatar.palettes.${palette}`)}
            tabIndex={active ? 0 : -1}
            data-active={active ? 'true' : undefined}
            onClick={() => onPick(palette)}
            className="kbe-swatch"
            style={SWATCH_COLOR[palette]}
          />
        )
      })}
    </div>
  )
}

export interface PendingAvatarUpload {
  mimeType: BotAvatarMimeType
  dataBase64: string
  previewUrl: string
}

export interface PendingPackAvatarSelection {
  packId: string
  avatarId: string
  mode: AvatarPackAvatar['mode']
  palette?: BotAvatarPalette
  previewUrl: string | null
  /** Host where the selected pack is installed (`null` for this computer / local host). */
  sourceHostId?: string | null
}

function drawSquareCanvas(bitmap: ImageBitmap, size: number): HTMLCanvasElement | null {
  const side = Math.min(bitmap.width, bitmap.height)
  const sx = Math.floor((bitmap.width - side) / 2)
  const sy = Math.floor((bitmap.height - side) / 2)
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.clearRect(0, 0, size, size)
  ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size)
  return canvas
}

function canvasHasTransparency(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext('2d')
  if (!ctx) return true
  try {
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    for (let i = 3; i < data.length; i += 4) {
      if (data[i]! < 255) return true
    }
    return false
  } catch {
    return true
  }
}

/** Center-crops an uploaded image to 160x160 and compresses it to <= 64 KB on canvas. */
async function compressSquareAvatar(file: File): Promise<PendingAvatarUpload | null> {
  const bitmap = await createImageBitmap(file)
  try {
    const primary = drawSquareCanvas(bitmap, BOT_AVATAR_TARGET_PX)
    if (!primary) return null
    const canvases = new Map<number, HTMLCanvasElement>([[BOT_AVATAR_TARGET_PX, primary]])
    let transparent: boolean | null = null
    return encodeSquareAvatar({
      hasTransparency: () => {
        transparent ??= canvasHasTransparency(primary)
        return transparent
      },
      toDataURL: (size, mime, quality) => {
        let canvas = canvases.get(size)
        if (!canvas) {
          const drawn = drawSquareCanvas(bitmap, size)
          if (!drawn) return ''
          canvas = drawn
          canvases.set(size, canvas)
        }
        return quality === undefined ? canvas.toDataURL(mime) : canvas.toDataURL(mime, quality)
      },
    })
  } finally {
    bitmap.close()
  }
}

export function AvatarPicker({
  value,
  name,
  botId,
  hostId = null,
  pendingUpload,
  onChange,
  onUploadReady,
  onPackSelect,
}: {
  value: BotAvatarSpec
  name: string
  botId?: string
  hostId?: string | null
  pendingUpload: PendingAvatarUpload | null
  onChange: (next: BotAvatarSpec) => void
  onUploadReady: (upload: PendingAvatarUpload | null) => void
  onPackSelect?: (selection: PendingPackAvatarSelection) => void
}) {
  const { t } = useTranslation('bots')
  const [tab, setTab] = useState<Tab>(
    value.kind === 'image' ? 'upload' : value.kind === 'monogram' ? 'monogram' : 'preset',
  )
  const [uploadError, setUploadError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const prevKindRef = useRef(value.kind)

  const hKey = avatarPackHostKey(hostId)
  const localKey = avatarPackHostKey(null)
  const targetPacks: InstalledAvatarPack[] = useAvatarPacksStore(
    (s) => s.packsByHost[hKey] ?? EMPTY_AVATAR_PACKS,
  )
  const localPacks: InstalledAvatarPack[] = useAvatarPacksStore(
    (s) => s.packsByHost[localKey] ?? EMPTY_AVATAR_PACKS,
  )
  const refreshPacks = useAvatarPacksStore((s) => s.refresh)

  const packEntries = useMemo(
    () => mergeAvatarPickerPacks(hostId, targetPacks, localPacks),
    [hostId, targetPacks, localPacks],
  )

  useEffect(() => {
    void refreshPacks(hostId)
    if (hostId !== null) void refreshPacks(null)
  }, [hostId, refreshPacks])

  useEffect(() => {
    if (prevKindRef.current === value.kind) return
    prevKindRef.current = value.kind
    setTab(value.kind === 'image' ? 'upload' : value.kind === 'monogram' ? 'monogram' : 'preset')
  }, [value.kind])

  // Bot settings pass a pick back only once the host has saved it, so until then the picker shows
  // and builds on its own last pick.
  const [picks, setPicks] = useState<Picks>({ sent: [], shown: value })
  if (!sameAvatar(picks.shown, value)) setPicks(showAvatar(picks, value))
  const avatar = currentAvatar(picks)

  // A monogram, an upload or a pack's avatar stores no character, so coming back to the characters
  // finds the last one here.
  const [kept, setKept] = useState(FIRST_CHARACTER)
  if (avatar.kind === 'preset' && avatar !== kept) setKept(avatar)
  const character = presetBase(avatar, kept)
  const packed = avatar.kind === 'pack' ? findPackAvatar(packEntries, avatar) : null
  const currentPalette = (avatar.kind !== 'image' && avatar.palette) || character.palette
  const currentText =
    avatar.kind === 'monogram' ? avatar.text : [...(name.trim() || 'B')].slice(0, 2).join('')

  const send = (next: BotAvatarSpec) => {
    setPicks((now) => sendPick(now, next))
    onChange(next)
  }
  const choose = (pick: PresetPick) => send(pickPreset(avatar, kept, pick))

  const selected =
    avatar.kind === 'preset'
      ? tileKey(botAvatarSet(avatar), character.preset)
      : avatar.kind === 'pack'
        ? tileKey(packGroup(avatar.packId), avatar.avatarId)
        : undefined
  // The list is one Tab stop: the character focused last, else the one selected, else the first.
  const [focused, setFocused] = useState<string>()
  const tiles = useMemo(
    () => [
      ...BOT_AVATAR_SETS.flatMap((set) => BOT_AVATAR_PRESETS.map((id) => tileKey(set, id))),
      ...packEntries.flatMap(({ pack }) =>
        pack.avatars.map(({ id }) => tileKey(packGroup(pack.id), id)),
      ),
    ],
    [packEntries],
  )
  const tabStop = [focused, selected].find((key) => key && tiles.includes(key)) ?? tiles[0]

  const pickCharacter = useStableCallback((set: BotAvatarSet, preset: BotAvatarPreset) => {
    // The one selected stays as it is stored, in a set only a newer app draws too.
    if (selected === tileKey(set, preset)) send(avatar)
    else choose({ set, preset })
  })

  const pickPackAvatar = useStableCallback(
    (
      { pack, sourceHostId }: AvatarPickerPackEntry,
      av: AvatarPackAvatar,
      color: BotAvatarPalette,
    ) => {
      onUploadReady(null)
      const palette = av.mode === 'tinted' ? color : undefined
      onPackSelect?.({
        packId: pack.id,
        avatarId: av.id,
        mode: av.mode,
        ...(palette ? { palette } : {}),
        previewUrl: pack.previews?.[av.id] ?? null,
        sourceHostId,
      })
      onChange({
        kind: 'pack',
        packId: pack.id,
        avatarId: av.id,
        mode: av.mode,
        ...(palette ? { palette } : {}),
        file: `avatar-idle.${av.states.idle.split('.').pop() ?? 'svg'}`,
      })
    },
  )

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setUploadError(null)
    try {
      const compressed = await compressSquareAvatar(file)
      if (!compressed) {
        setUploadError(t('avatar.uploadTooLarge'))
        return
      }
      onUploadReady(compressed)
      onChange({ kind: 'image', file: `avatar.${BOT_AVATAR_EXT[compressed.mimeType]}` })
    } catch {
      setUploadError(t('avatar.uploadTooLarge'))
    }
  }

  return (
    <>
      <div className="kbe-row kbe-row--attached">
        <span className="kbe-label">
          <b>{t('avatar.title')}</b>
          <small>{t('avatar.subtitle')}</small>
        </span>
        <Segmented<Tab>
          label={t('avatar.title')}
          size="md"
          value={tab}
          options={[
            { value: 'preset', label: t('avatar.tabPresets') },
            { value: 'monogram', label: t('avatar.tabMonogram') },
            { value: 'upload', label: t('avatar.tabUpload') },
          ]}
          onChange={(id) => {
            setTab(id)
            if (id === 'preset') {
              onUploadReady(null)
              // Coming back from a look at the other tabs leaves a character as it is.
              if (avatar.kind !== 'preset' && avatar.kind !== 'pack') choose({})
            } else if (id === 'monogram') {
              onUploadReady(null)
              send({
                kind: 'monogram',
                text: currentText || 'B',
                palette: currentPalette,
              })
            }
          }}
        />
      </div>

      <div className="kbe-subblock" data-tab={tab}>
        {tab === 'preset' && (
          <>
            <div
              role="listbox"
              aria-label={t('avatar.tabPresets')}
              className="kbe-groups"
              onKeyDown={(event) => moveGridFocus(event, '[data-avatar-tile]')}
              onFocus={(event) => setFocused(event.target.dataset.avatarTile)}
            >
              {BOT_AVATAR_SETS.map((set) => (
                <SetGroup
                  key={set}
                  set={set}
                  palette={character.palette}
                  selected={inGroup(selected, set)}
                  tabStop={inGroup(tabStop, set)}
                  onPick={pickCharacter}
                />
              ))}
              {packEntries.map((entry) => {
                const group = packGroup(entry.pack.id)
                const picked = inGroup(selected, group)
                return (
                  <PackGroup
                    key={entry.pack.id}
                    entry={entry}
                    palette={character.palette}
                    selected={picked}
                    selectedPalette={picked ? currentPalette : undefined}
                    tabStop={inGroup(tabStop, group)}
                    onPick={pickPackAvatar}
                  />
                )
              })}
            </div>
            <div className="kbe-foot">
              <PaletteRow
                value={currentPalette}
                off={avatar.kind === 'pack' && packed?.avatar.mode !== 'tinted'}
                onPick={(palette) =>
                  packed
                    ? pickPackAvatar(packed.entry, packed.avatar, palette)
                    : choose({ palette })
                }
              />
              <button
                type="button"
                className="kbe-foot__link"
                onClick={() => openMarketplace({ tab: 'themes', hostId })}
              >
                {t('avatar.browsePacks')}
                <Icon icon={ArrowRight01Icon} size={13} />
              </button>
            </div>
          </>
        )}

        {tab === 'monogram' && (
          <div className="kbe-monogram-bar">
            <div className="kbe-monogram-lead">
              <BotAvatar
                avatar={avatar}
                name={name || 'Bot'}
                botId={botId}
                imageDataUrl={pendingUpload?.previewUrl ?? null}
                size={40}
              />
              <SetInput
                type="text"
                maxLength={2}
                aria-label={t('avatar.monogramLabel')}
                value={avatar.kind === 'monogram' ? avatar.text : currentText}
                onChange={(e) =>
                  send({
                    kind: 'monogram',
                    text: e.target.value.slice(0, 2) || 'B',
                    palette: currentPalette,
                  })
                }
                className="kbe-monogram-input"
              />
            </div>
            <PaletteRow
              value={currentPalette}
              onPick={(palette) => send({ kind: 'monogram', text: currentText || 'B', palette })}
            />
          </div>
        )}

        {tab === 'upload' && (
          <div className="flex flex-col gap-2">
            <div className="kbe-upload-bar">
              <BotAvatar
                avatar={avatar}
                name={name || 'Bot'}
                botId={botId}
                imageDataUrl={pendingUpload?.previewUrl ?? null}
                size={44}
              />
              <div className="kbe-upload-meta">
                <b>{t('avatar.uploadTitle')}</b>
                <small>{t('avatar.uploadHint', { tab: t('avatar.tabPresets') })}</small>
              </div>
              <input
                ref={inputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => void handleFile(e)}
              />
              <SetButton
                variant="secondary"
                icon={<Icon icon={ImageUploadIcon} size={14} />}
                onClick={() => inputRef.current?.click()}
              >
                {t('avatar.uploadButton')}
              </SetButton>
            </div>
            {uploadError && <p className="text-caption text-danger">{uploadError}</p>}
          </div>
        )}
      </div>
    </>
  )
}
