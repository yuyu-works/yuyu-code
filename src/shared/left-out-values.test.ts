import { expect, it } from 'vitest'
import { IMAGE_AVATAR_STAND_IN, keepOwnAgent, keepOwnAvatar } from './left-out-values'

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
