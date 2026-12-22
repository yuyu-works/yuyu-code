import { describe, expect, it } from 'vitest'
import {
  AGENT_ICON_MAX_BYTES,
  AGENT_ICON_PX,
  agentIconPatch,
  chosenAgentIcon,
  isAgentIconImage,
  isAgentIconImages,
  isAgentIcons,
  withoutAgentPictures,
  type AgentIconChoices,
  type AgentPicture,
  type ChosenAgentIcon,
} from './agent-icon'
import { DEFAULT_SETTINGS } from './settings'

/** What a PNG of `side` pixels starts with, padded to `bytes`: all that a stored picture's check reads. */
function png(side: number, bytes = 64): AgentPicture {
  const data = Buffer.alloc(bytes)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(data)
  data.writeUInt32BE(side, 16)
  data.writeUInt32BE(side, 20)
  return `data:image/png;base64,${data.toString('base64')}`
}

const PICTURE = png(AGENT_ICON_PX)

function pick(from: AgentIconChoices, icon: ChosenAgentIcon | null): AgentIconChoices {
  return { ...from, ...agentIconPatch(from, 'codex', icon) }
}

describe("an agent's icon", () => {
  const untouched: AgentIconChoices = DEFAULT_SETTINGS.appearance

  it('is its own mark until the user picks another', () => {
    expect(chosenAgentIcon(untouched, 'codex')).toBeNull()
    expect(chosenAgentIcon(untouched, 'claude-code')).toBeNull()
  })

  it('is the preset the user picks, on that agent alone', () => {
    const chosen = pick(untouched, 'openai')
    expect(chosenAgentIcon(chosen, 'codex')).toBe('openai')
    expect(chosenAgentIcon(chosen, 'claude-code')).toBeNull()
  })

  it("is the user's picture over a preset, which other devices keep", () => {
    const preset = pick(untouched, 'openai')
    expect(agentIconPatch(preset, 'codex', PICTURE)).toEqual({
      agentIconImages: { codex: PICTURE },
    })
    expect(chosenAgentIcon(pick(preset, PICTURE), 'codex')).toBe(PICTURE)
  })

  it('leaves no picture behind once a preset or the default is picked', () => {
    const pictured = pick(pick(untouched, 'openai'), PICTURE)
    expect(pick(pictured, 'openai')).toMatchObject({
      agentIcons: { codex: 'openai' },
      agentIconImages: {},
    })
    const restored = pick(pictured, null)
    expect(restored).toMatchObject({ agentIcons: {}, agentIconImages: {} })
    expect(chosenAgentIcon(restored, 'codex')).toBeNull()
  })

  it("changes nothing of the other agents'", () => {
    const both = { agentIcons: {}, agentIconImages: { codex: PICTURE, pi: PICTURE } }
    expect(agentIconPatch(both, 'codex', null)).toEqual({ agentIconImages: { pi: PICTURE } })
    expect(agentIconPatch(both, 'claude-code', null)).toEqual({})
  })
})

describe('what is taken as an icon', () => {
  it('takes only the presets a harness has', () => {
    expect(isAgentIcons({})).toBe(true)
    expect(isAgentIcons({ codex: 'openai' })).toBe(true)
    for (const bad of [
      { 'claude-code': 'openai' },
      { codex: 'claude' },
      { codex: PICTURE },
      { nobody: 'openai' },
      ['openai'],
      null,
    ]) {
      expect(isAgentIcons(bad), JSON.stringify(bad)?.slice(0, 60)).toBe(false)
    }
  })

  it('takes a picture only as a small PNG', () => {
    expect(isAgentIconImage(PICTURE)).toBe(true)
    expect(isAgentIconImage(png(96, AGENT_ICON_MAX_BYTES))).toBe(true)
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')
    // Its size is where a PNG has it, so that only the signature tells.
    const gif = Buffer.from(PICTURE.slice(PICTURE.indexOf(',') + 1), 'base64')
    gif.write('GIF89a')
    for (const [why, bad] of [
      ['too many bytes', png(AGENT_ICON_PX, AGENT_ICON_MAX_BYTES + 3)],
      ['too many pixels', png(AGENT_ICON_PX + 1)],
      ['no pixels', png(0)],
      ['an SVG', `data:image/svg+xml;base64,${svg.toString('base64')}`],
      ['an SVG said to be a PNG', `data:image/png;base64,${svg.toString('base64')}`],
      ['a GIF said to be a PNG', `data:image/png;base64,${gif.toString('base64')}`],
      ['cut short', PICTURE.slice(0, 40)],
      ['an address', 'https://example.com/icon.png'],
      ['more than base64', `${PICTURE}" onload="x`],
      ['a preset', 'openai'],
      ['nothing', null],
    ] as const) {
      expect(isAgentIconImage(bad), why).toBe(false)
    }
  })

  it('takes pictures for the harnesses there are', () => {
    expect(isAgentIconImages({ codex: PICTURE, pi: PICTURE })).toBe(true)
    expect(isAgentIconImages({ nobody: PICTURE })).toBe(false)
    expect(isAgentIconImages({ codex: 'openai' })).toBe(false)
  })
})

describe('a settings change in the log', () => {
  it('says which agents have a picture, and holds none', () => {
    const patch = { appearance: { theme: 'dark', agentIconImages: { codex: PICTURE } } }
    expect(withoutAgentPictures(patch)).toEqual({
      appearance: { theme: 'dark', agentIconImages: { codex: '<set>' } },
    })
    expect(patch.appearance.agentIconImages.codex).toBe(PICTURE)
    for (const other of [{ general: { sendKey: 'enter' } }, { appearance: null }, null, 'x']) {
      expect(withoutAgentPictures(other)).toBe(other)
    }
  })
})
