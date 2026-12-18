import { expect, it } from 'vitest'
import { IMAGE_AVATAR_STAND_IN, keepOwnAgent, keepOwnAvatar, unsetInput } from './left-out-values'

it('keeps an image and an account that a synced item cannot carry', () => {
  const image = { kind: 'image', image: 'data:image/png;base64,AA==' } as unknown as Parameters<
    typeof keepOwnAvatar
  >[1]
  const picked = { ...IMAGE_AVATAR_STAND_IN, palette: 'owl' } as unknown as typeof image
  expect(keepOwnAvatar({ ...IMAGE_AVATAR_STAND_IN }, image)).toBe(image)
  expect(keepOwnAvatar(picked, image)).toBe(picked)
  expect(keepOwnAgent('claude-code', 'claude-code~0123456789abcdef')).toBe(
    'claude-code~0123456789abcdef',
  )
  expect(keepOwnAgent('codex', 'claude-code~0123456789abcdef')).toBe('codex')
})

it('tells a required value that did not sync from one that is filled or optional', () => {
  const spec = {
    type: 'stdio' as const,
    command: 'server',
    args: [],
    env: [
      { name: 'TOKEN', input: true as const, secret: true, required: true },
      { name: 'REGION', input: true as const, secret: false, required: true },
      { name: 'PROXY', input: true as const, secret: true, required: false },
    ],
  }
  expect(unsetInput(spec, [])).toBe('key')
  expect(unsetInput(spec, ['TOKEN'])).toBe('value')
  expect(unsetInput(spec, ['TOKEN', 'REGION'])).toBeNull()
  expect(unsetInput(spec, undefined)).toBeNull()
})
