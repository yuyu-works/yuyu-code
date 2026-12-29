import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  applyBuiltinPreset,
  BUILTIN_GROUP_SKILL,
  BUILTIN_MCP_PRESETS,
  BUILTIN_SKILL_GROUP,
  isBuiltinToolDisabled,
  isYuyuBuiltinGroup,
  YUYU_BUILTIN_GROUPS,
  matchBuiltinPreset,
  toggleBuiltinGroup,
  toggleBuiltinTool,
} from './yuyu-builtin'

describe('BUILTIN_MCP_PRESETS', () => {
  it('keeps full preset empty and minimal preset leaving only memory and plan enabled', () => {
    expect(BUILTIN_MCP_PRESETS.full).toEqual([])
    const minimalEnabled = YUYU_BUILTIN_GROUPS.filter(
      (group) => !BUILTIN_MCP_PRESETS.minimal.includes(group),
    )
    expect(minimalEnabled).toEqual(['memory', 'plan'])
  })

  it('disables artifacts in the coding preset while keeping core coding groups enabled (#5391)', () => {
    expect(BUILTIN_MCP_PRESETS.coding).toContain('artifacts')
    const codingEnabled = YUYU_BUILTIN_GROUPS.filter(
      (group) => !BUILTIN_MCP_PRESETS.coding.includes(group),
    )
    expect(codingEnabled).toEqual(['browser', 'terminal', 'memory', 'plan', 'ssh'])
  })
})

describe('applyBuiltinPreset and matchBuiltinPreset', () => {
  it('applies and matches full, coding, and minimal presets cleanly', () => {
    for (const preset of ['full', 'coding', 'minimal'] as const) {
      const applied = applyBuiltinPreset(preset)
      expect(applied.disabledTools).toEqual([])
      expect(matchBuiltinPreset(applied)).toBe(preset)
    }

    const coding = applyBuiltinPreset('coding')
    expect(coding.disabledGroups).toContain('artifacts')
    expect(isBuiltinToolDisabled(coding, 'artifacts', 'create_artifact')).toBe(true)
    expect(isBuiltinToolDisabled(coding, 'browser', 'browser_navigate')).toBe(false)
    expect(isBuiltinToolDisabled(coding, 'terminal', 'terminal_run')).toBe(false)
    expect(isBuiltinToolDisabled(coding, 'ssh', 'ssh_exec')).toBe(false)
  })

  it('treats legacy pre-#5391 coding selections (without artifacts) as custom without overwriting', () => {
    const legacyCoding = BUILTIN_MCP_PRESETS.coding.filter((group) => group !== 'artifacts')
    expect(matchBuiltinPreset({ disabledGroups: legacyCoding, disabledTools: [] })).toBeNull()
  })

  it('returns null from matchBuiltinPreset when any per-tool override is present', () => {
    const coding = applyBuiltinPreset('coding')
    expect(
      matchBuiltinPreset({
        disabledGroups: coding.disabledGroups,
        disabledTools: ['browser_navigate'],
      }),
    ).toBeNull()
  })

  it('filters preset groups against availableGroups when provided', () => {
    const available = new Set(['artifacts', 'browser', 'memory', 'plan'] as const)
    const applied = applyBuiltinPreset('coding', available)
    expect(applied.disabledGroups).toEqual(['artifacts'])
    expect(matchBuiltinPreset(applied, available)).toBe('coding')
  })
})

describe('group and tool toggling', () => {
  it('toggles artifacts group and single tools without contradicting state', () => {
    const artifactTools = ['create_artifact', 'update_artifact', 'read_artifact', 'list_artifacts']
    const off = toggleBuiltinGroup(undefined, 'artifacts', artifactTools, false)
    expect(off.disabledGroups).toEqual(['artifacts'])
    expect(isBuiltinToolDisabled(off, 'artifacts', 'create_artifact')).toBe(true)

    const oneOn = toggleBuiltinTool(off, 'artifacts', artifactTools, 'read_artifact', true)
    expect(oneOn.disabledGroups).toEqual([])
    expect(oneOn.disabledTools).toEqual(['create_artifact', 'list_artifacts', 'update_artifact'])
    expect(isBuiltinToolDisabled(oneOn, 'artifacts', 'read_artifact')).toBe(false)
    expect(isBuiltinToolDisabled(oneOn, 'artifacts', 'create_artifact')).toBe(true)

    const backOff = toggleBuiltinTool(oneOn, 'artifacts', artifactTools, 'read_artifact', false)
    expect(backOff.disabledGroups).toEqual(['artifacts'])
    expect(backOff.disabledTools).toEqual([])
  })

  it('maps artifacts group to kettu-artifacts skill bidirectionally', () => {
    expect(isYuyuBuiltinGroup('artifacts')).toBe(true)
    expect(isYuyuBuiltinGroup('unknown')).toBe(false)
    expect(BUILTIN_GROUP_SKILL.artifacts).toBe('kettu-artifacts')
    expect(BUILTIN_SKILL_GROUP['kettu-artifacts']).toBe('artifacts')
  })

  it('keeps BUILTIN_SKILL_GROUP in sync with the shared tool-name-samples builtinSkills list', () => {
    const samples = JSON.parse(
      readFileSync(new URL('./yuyu/tool-name-samples.json', import.meta.url), 'utf8'),
    ) as { builtinSkills: string[] }
    expect(Object.keys(BUILTIN_SKILL_GROUP)).toEqual(samples.builtinSkills)
  })
})
