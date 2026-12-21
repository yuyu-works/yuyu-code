// Bot avatar picker: one of twelve characters in a set (geometric monsters, which can wear an
// outfit, or plush blobs) or a 1-2 character monogram, either in one of eight palettes, or a
// center-cropped local image of at most 64 KB.

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties } from 'react'
import { ArrowRight01Icon, ImageUploadIcon } from '@hugeicons/core-free-icons'
import { useTranslation } from 'react-i18next'
import {
  mergeAvatarPickerPacks,
  resolveAvatarLocalizedName,
  type AvatarPackAvatar,
  type InstalledAvatarPack,
} from '@shared/avatar-packs'
import { collectAvatarRigAssets } from '@shared/avatar-rig'
import {
  BOT_AVATAR_MAX_BYTES,
  BOT_AVATAR_OUTFITS,
  BOT_AVATAR_PALETTES,
  BOT_AVATAR_PRESETS,
  BOT_AVATAR_SETS,
  botAvatarOutfit,
  botAvatarSet,
  type BotAvatar as BotAvatarSpec,
  type BotAvatarMimeType,
  type BotAvatarOutfit,
  type BotAvatarPalette,
  type BotAvatarPreset,
  type BotAvatarSet,
} from '@shared/bots'
import { Icon } from '@renderer/components/affect/app-shell'
import { Segmented, SetButton, SetInput } from '@renderer/features/settings/controls'
import {
  currentAvatar,
  pickPreset,
  presetBase,
  sameAvatar,
  sendPick,
  showAvatar,
  type Look,
  type Picks,
  type PresetPick,
} from './avatar-picks'
import {
  avatarPackHostKey,
  EMPTY_AVATAR_PACKS,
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
  avName,
}: {
  pack: InstalledAvatarPack
  avatar: AvatarPackAvatar
  active: boolean
  palette: BotAvatarPalette
  hostId: string | null
  avName: string
}) {
  const hKey = avatarPackHostKey(hostId)
  const rigPaths = useMemo(
    () => (active && avatar.rig ? collectAvatarRigAssets(avatar.rig) : []),
    [active, avatar.rig],
  )
  const allAssets = useAvatarPacksStore((s) => (rigPaths.length > 0 ? s.assets : null))
  const ensureAsset = useAvatarPacksStore((s) => s.ensureAsset)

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
  const rigReady =
    active && Boolean(avatar.rig) && rigPaths.every((rel) => Boolean(rigAssets?.[rel]))

  const previewUrl = pack.previews?.[avatar.id]
  const tileStyle = avatar.mode === 'tinted' ? TINTED_TILE_STYLE[palette] : TINTED_TILE_STYLE.slate

  return (
    <span className="kbe-origami-btn__img overflow-hidden block" style={tileStyle}>
      {rigReady && avatar.rig ? (
        <BotRig rig={avatar.rig} state="idle" animate assets={rigAssets} />
      ) : previewUrl ? (
        <img
          src={previewUrl}
          alt={avName}
          draggable={false}
          className="h-full w-full object-cover"
        />
      ) : null}
    </span>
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

/** Center-crops an uploaded image to 160x160 and compresses it to <= 64 KB on canvas. */
async function compressSquareAvatar(file: File): Promise<PendingAvatarUpload | null> {
  const bitmap = await createImageBitmap(file)
  try {
    const side = Math.min(bitmap.width, bitmap.height)
    const sx = Math.floor((bitmap.width - side) / 2)
    const sy = Math.floor((bitmap.height - side) / 2)
    const target = 160
    const canvas = document.createElement('canvas')
    canvas.width = target
    canvas.height = target
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, target, target)

    const attempts: Array<{ mime: BotAvatarMimeType; quality: number }> = [
      { mime: 'image/webp', quality: 0.85 },
      { mime: 'image/webp', quality: 0.65 },
      { mime: 'image/jpeg', quality: 0.75 },
      { mime: 'image/jpeg', quality: 0.5 },
    ]
    for (const attempt of attempts) {
      const dataUrl = canvas.toDataURL(attempt.mime, attempt.quality)
      const base64 = dataUrl.split(',')[1] ?? ''
      const approxBytes = Math.ceil((base64.length * 3) / 4)
      if (approxBytes > 0 && approxBytes <= BOT_AVATAR_MAX_BYTES) {
        return { mimeType: attempt.mime, dataBase64: base64, previewUrl: dataUrl }
      }
    }
    return null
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
  const { t, i18n } = useTranslation('bots')
  const { t: own } = useTranslation('yuyu')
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

  // A monogram or an upload stores no set, so coming back to the characters keeps the last look.
  const [kept, setKept] = useState<Look>(() =>
    value.kind === 'preset' ? { set: value.set, outfit: value.outfit } : {},
  )
  const { preset: currentPreset, palette: currentPalette, look } = presetBase(avatar, kept)
  const currentText =
    avatar.kind === 'monogram' ? avatar.text : [...(name.trim() || 'B')].slice(0, 2).join('')
  const drawn: BotAvatarSpec = {
    kind: 'preset',
    preset: currentPreset,
    palette: currentPalette,
    ...look,
  }
  const currentSet = botAvatarSet(drawn)
  const currentOutfit = botAvatarOutfit(drawn)
  // The outfit put away while trying the plush set, which wears none.
  const [worn, setWorn] = useState(look.outfit)

  const send = (next: BotAvatarSpec) => {
    setPicks((now) => sendPick(now, next))
    onChange(next)
  }
  const choose = (pick: PresetPick) => {
    const made = pickPreset(avatar, kept, worn, pick)
    setWorn(made.worn)
    setKept({ set: made.avatar.set, outfit: made.avatar.outfit })
    send(made.avatar)
  }
  const presetName = (preset: BotAvatarPreset, full: boolean) =>
    currentSet === 'blob'
      ? own(`avatar.plush.${preset}`)
      : full
        ? t(`avatar.presets.${preset}`)
        : t(`avatar.shortPresets.${preset}`)

  const paletteRow = (pick: (palette: BotAvatarPalette) => void) => (
    <div className="kbe-palette-row" role="radiogroup" aria-label={t('avatar.paletteLabel')}>
      {BOT_AVATAR_PALETTES.map((palette) => {
        const active = currentPalette === palette
        return (
          <button
            key={palette}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={t(`avatar.palettes.${palette}`)}
            title={t(`avatar.palettes.${palette}`)}
            data-active={active ? 'true' : undefined}
            onClick={() => pick(palette)}
            className="kbe-swatch"
            style={SWATCH_COLOR[palette]}
          />
        )
      })}
    </div>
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
      onChange({ kind: 'image', file: 'avatar.webp' })
    } catch {
      setUploadError(t('avatar.uploadTooLarge'))
    }
  }

  const pickPackCharacter = (
    pack: InstalledAvatarPack,
    av: AvatarPackAvatar,
    sourceHostId: string | null,
  ) => {
    onUploadReady(null)
    const palette = av.mode === 'tinted' ? (av.defaultPalette ?? currentPalette) : undefined
    const previewUrl = pack.previews?.[av.id] ?? null
    if (onPackSelect) {
      onPackSelect({
        packId: pack.id,
        avatarId: av.id,
        mode: av.mode,
        ...(palette ? { palette } : {}),
        previewUrl,
        sourceHostId,
      })
    }
    onChange({
      kind: 'pack',
      packId: pack.id,
      avatarId: av.id,
      mode: av.mode,
      ...(palette ? { palette } : {}),
      file: `avatar-idle.${av.states.idle.split('.').pop() ?? 'svg'}`,
    })
  }

  const handlePaletteChange = (palette: BotAvatarPalette) => {
    if (value.kind === 'pack') {
      const entry = packEntries.find((e) => e.pack.id === value.packId)
      const av = entry?.pack.avatars.find((a) => a.id === value.avatarId)
      if (onPackSelect && entry && av && av.mode === 'tinted') {
        onPackSelect({
          packId: entry.pack.id,
          avatarId: av.id,
          mode: av.mode,
          palette,
          previewUrl: entry.pack.previews?.[av.id] ?? null,
          sourceHostId: entry.sourceHostId,
        })
      }
      onChange({ ...value, palette })
      return
    }
    onChange({ kind: 'preset', preset: currentPreset, palette })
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
              choose({})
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

      <div className="kbe-subblock">
        {tab === 'preset' && (
          <>
            <div className="kbe-look">
              <span className="kbe-look__label">{own('avatar.set')}</span>
              <Segmented<BotAvatarSet>
                label={own('avatar.set')}
                size="sm"
                value={currentSet}
                options={BOT_AVATAR_SETS.map((set) => ({
                  value: set,
                  label: own(`avatar.sets.${set}`),
                }))}
                onChange={(set) => choose({ set })}
              />
            </div>
            <div className="kbe-preset-grid">
              {BOT_AVATAR_PRESETS.map((preset) => {
                const active = avatar.kind === 'preset' && currentPreset === preset
                return (
                  <button
                    key={preset}
                    type="button"
                    title={presetName(preset, true)}
                    aria-pressed={active}
                    data-active={active ? 'true' : undefined}
                    onClick={() => choose({ preset })}
                    className="kbe-preset-btn"
                  >
                    <BotPresetGlyph
                      preset={preset}
                      palette={currentPalette}
                      set={currentSet}
                      outfit={currentOutfit}
                      size={42}
                      className="kbe-preset-btn__img"
                    />
                    <span className="kbe-preset-btn__name">{presetName(preset, false)}</span>
                  </button>
                )
              })}
            </div>
            {paletteRow((palette) => choose({ palette }))}
            <div className="kbe-look">
              <span className="kbe-look__label">{own('avatar.outfit')}</span>
              {currentSet === 'geo' ? (
                <Segmented<BotAvatarOutfit>
                  label={own('avatar.outfit')}
                  size="sm"
                  value={currentOutfit}
                  options={BOT_AVATAR_OUTFITS.map((outfit) => ({
                    value: outfit,
                    label: own(`avatar.outfits.${outfit}`),
                  }))}
                  onChange={(outfit) => choose({ outfit })}
                />
              ) : (
                <span className="kbe-look__hint">{own('avatar.noOutfit')}</span>
              )}
            </div>
            {packEntries.map(({ pack, sourceHostId }) => (
              <div
                key={pack.id}
                className="border-t border-(--border-subtle) pt-3 flex flex-col gap-2"
              >
                <div className="flex items-center justify-between gap-2 text-caption">
                  <span className="font-medium text-(--text-primary)">{pack.name}</span>
                  <span className="text-(--text-tertiary)">
                    {t('avatar.packStatesCount', { count: pack.states.length })}
                  </span>
                </div>
                <div className="kbe-origami-grid">
                  {pack.avatars.map((av) => {
                    const active =
                      value.kind === 'pack' && value.packId === pack.id && value.avatarId === av.id
                    const avName = resolveAvatarLocalizedName(av.name, av.locales, i18n.language)
                    return (
                      <button
                        key={av.id}
                        type="button"
                        title={avName}
                        aria-pressed={active}
                        data-active={active ? 'true' : undefined}
                        onClick={() => pickPackCharacter(pack, av, sourceHostId)}
                        className="kbe-origami-btn"
                      >
                        <PickerPackTile
                          pack={pack}
                          avatar={av}
                          active={active}
                          palette={currentPalette}
                          hostId={sourceHostId}
                          avName={avName}
                        />
                        <span className="kbe-origami-btn__name">{avName}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}

            {paletteRow(handlePaletteChange)}

            <div className="flex items-center justify-between gap-2 border-t border-(--border-subtle) pt-2.5 text-caption text-(--text-tertiary)">
              <span>{t('avatar.packsHint')}</span>
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 font-medium text-(--control-on) hover:underline"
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
            {paletteRow((palette) => send({ kind: 'monogram', text: currentText || 'B', palette }))}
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
                <small>{t('avatar.uploadHint')}</small>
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
