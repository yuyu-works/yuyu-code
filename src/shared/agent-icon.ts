// The icons users pick for agents in place of the harnesses' own marks: a preset, which is a choice
// like any other and syncs, or a picture of their own, which stays in the client it was picked in.

import { isHarnessId, type HarnessId } from './agents'
import type { SettingsFile } from './settings'

/** The ready-made icons there are besides the harnesses' own marks. */
export type AgentIconPreset = 'openai'

/** The presets a harness offers. A picture of the user's own is for every harness. */
export const AGENT_ICON_PRESETS: Readonly<Partial<Record<HarnessId, readonly AgentIconPreset[]>>> =
  { codex: ['openai'] }

/** The side of the square a picture is drawn into, in pixels. */
export const AGENT_ICON_PX = 128
/** The largest PNG kept for a picture. */
export const AGENT_ICON_MAX_BYTES = 64 * 1024
/** The largest file a picture is read from, and its longest side in pixels. */
export const AGENT_ICON_FILE_MAX_BYTES = 10 * 1024 * 1024
export const AGENT_ICON_FILE_MAX_PX = 8192

const PICTURE_PREFIX = 'data:image/png;base64,'

/** A picture of the user's, always as the PNG drawn from it and never as the file they picked. */
export type AgentPicture = `${typeof PICTURE_PREFIX}${string}`

export type ChosenAgentIcon = AgentIconPreset | AgentPicture

export type AgentIcons = Partial<Record<HarnessId, AgentIconPreset>>
export type AgentIconImages = Partial<Record<HarnessId, AgentPicture>>

export type AgentIconChoices = Pick<SettingsFile['appearance'], 'agentIcons' | 'agentIconImages'>

export const isAgentPicture = (icon: ChosenAgentIcon | null): icon is AgentPicture =>
  icon?.startsWith(PICTURE_PREFIX) === true

/** What a harness's agents show in place of its own mark; null for the mark itself. */
export function chosenAgentIcon(
  { agentIcons, agentIconImages }: AgentIconChoices,
  harness: HarnessId,
): ChosenAgentIcon | null {
  return agentIconImages[harness] ?? agentIcons[harness] ?? null
}

/**
 * The change that gives a harness an icon, or its own mark back with null. It names only what
 * changes: a picture goes over a preset, so the user's other devices keep theirs.
 */
export function agentIconPatch(
  { agentIcons, agentIconImages }: AgentIconChoices,
  harness: HarnessId,
  icon: ChosenAgentIcon | null,
): Partial<AgentIconChoices> {
  if (isAgentPicture(icon)) {
    return { agentIconImages: { ...agentIconImages, [harness]: icon } }
  }
  const { [harness]: preset, ...otherIcons } = agentIcons
  const { [harness]: picture, ...otherImages } = agentIconImages
  return {
    ...((preset ?? null) !== icon && {
      agentIcons: icon === null ? otherIcons : { ...otherIcons, [harness]: icon },
    }),
    ...(picture !== undefined && { agentIconImages: otherImages }),
  }
}

// A PNG's signature, then the header chunk's length and name.
const PNG_START = '\x89PNG\r\n\x1a\n\0\0\0\rIHDR'
// The base64 of the bytes through the width and the height, which follow it.
const PNG_HEAD_CHARS = 32

/** Whether a value is a picture as the app draws one: a PNG, whatever it says, and a small one. */
export function isAgentIconImage(value: unknown): value is AgentPicture {
  if (typeof value !== 'string' || !value.startsWith(PICTURE_PREFIX)) return false
  const base64 = value.slice(PICTURE_PREFIX.length)
  if (
    base64.length < PNG_HEAD_CHARS ||
    base64.length > Math.ceil(AGENT_ICON_MAX_BYTES / 3) * 4 ||
    base64.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)
  ) {
    return false
  }
  const head = atob(base64.slice(0, PNG_HEAD_CHARS))
  const fits = (at: number): boolean => {
    let side = 0
    for (let i = at; i < at + 4; i++) side = side * 256 + head.charCodeAt(i)
    return side >= 1 && side <= AGENT_ICON_PX
  }
  return head.startsWith(PNG_START) && fits(PNG_START.length) && fits(PNG_START.length + 4)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The presets in what was stored, without those this version does not have. */
export function readAgentIcons(raw: unknown): AgentIcons {
  return Object.fromEntries(
    Object.entries(isRecord(raw) ? raw : {}).filter(
      ([harness, icon]) =>
        isHarnessId(harness) &&
        (AGENT_ICON_PRESETS[harness] ?? []).includes(icon as AgentIconPreset),
    ),
  )
}

/** The pictures in what was stored, without those that are damaged. */
export function readAgentIconImages(raw: unknown): AgentIconImages {
  return Object.fromEntries(
    Object.entries(isRecord(raw) ? raw : {}).filter(
      ([harness, image]) => isHarnessId(harness) && isAgentIconImage(image),
    ),
  )
}

const sameSize = (value: Record<string, unknown>, read: object): boolean =>
  Object.keys(value).length === Object.keys(read).length

export const isAgentIcons = (value: unknown): value is AgentIcons =>
  isRecord(value) && sameSize(value, readAgentIcons(value))

export const isAgentIconImages = (value: unknown): value is AgentIconImages =>
  isRecord(value) && sameSize(value, readAgentIconImages(value))

/** Settings, or a change of them, for a log or a report: whose icon is a picture, never which. */
export function withoutAgentPictures<T>(settings: T): T {
  if (!isRecord(settings) || !isRecord(settings.appearance)) return settings
  const { agentIconImages } = settings.appearance
  if (!isRecord(agentIconImages)) return settings
  const marked = Object.fromEntries(Object.keys(agentIconImages).map((id) => [id, '<set>']))
  return { ...settings, appearance: { ...settings.appearance, agentIconImages: marked } }
}
