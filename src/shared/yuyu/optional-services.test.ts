import { expect, it } from 'vitest'
import { HOST_METHODS } from '../agent-host'
import { EXTERNAL_PROVIDERS, isAgentId } from '../agents'
import {
  canStartChat,
  EXTERNAL_BOT_METHODS,
  isExternalProvider,
  parseExternalAccount,
} from '../external-bots'
import { CARD_METHODS } from '../market-card-calls'
import { cardDocument, readCardSaid } from '../market-card-page'
import { isPublishableKind } from '../market-publish'
import { preferredInspectKeys } from '../marketplace-discover'
import { HOST_METHODS_CLOSED, HOST_METHODS_OPEN } from '../plugin-exposure'
import { pluginToolRule } from '../plugin-tools'

it('keeps stored external accounts recognizable without offering or connecting them', () => {
  expect(EXTERNAL_PROVIDERS).toEqual([])
  expect(isAgentId('external~muse-123456789abc')).toBe(false)
  expect(isExternalProvider('muse')).toBe(false)
  expect(parseExternalAccount({ provider: 'muse' })).toEqual({ provider: 'muse' })
  expect(canStartChat({ external: { provider: 'muse' } })).toBe(false)
  expect(canStartChat({})).toBe(true)
})

it('does not advertise external Bots, executable cards or marketplace social calls', () => {
  for (const method of [...EXTERNAL_BOT_METHODS, ...CARD_METHODS, 'market.people']) {
    expect(HOST_METHODS).not.toContain(method)
  }
})

it('ignores executable cards even with a valid kind, channel and frame token', () => {
  expect(isPublishableKind('card')).toBe(false)
  expect(isPublishableKind('workflow')).toBe(true)
  const item = { key: 'one', kind: 'card' as const, valid: true }
  expect(preferredInspectKeys([item], 'auto', true)).toEqual([])
  expect(cardDocument('<p>card</p>', 'key', { mode: 'light', vars: {} })).toBe('')
  expect(readCardSaid({ channel: 'kettu-card', token: 'key', type: 'ready' }, 'key')).toBeNull()
})

it('keeps the decision to lift a side chat restriction with the user', () => {
  expect(HOST_METHODS_CLOSED.trust).toContain('sessions.sideAccess')
  expect(HOST_METHODS_CLOSED.trust).toContain('sessions.sideKeep')
})

it('keeps saving a card exclusive to the session agent without disabling inline UI', () => {
  expect(pluginToolRule('save_card', 'genui')).toEqual({ closed: 'agent' })
  expect(pluginToolRule('render_ui', 'genui')).toEqual({ permission: 'tools', session: true })
})

it('does not expose project skills to plugins with workspace read access', () => {
  expect(HOST_METHODS_OPEN['workspace.read']).not.toContain('projects.skills')
  expect(HOST_METHODS_CLOSED.window).toContain('projects.skills')
})
