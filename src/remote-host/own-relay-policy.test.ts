import { expect, it, vi } from 'vitest'
import { OwnRelayPolicy } from './own-relay-policy'

const first = { url: 'https://one.example.com', key: 'test-access-key-one' }
const second = { url: 'https://two.example.com', key: 'test-access-key-two' }
const entries = [first, second]

it('keeps all configured relays without a company list', () => {
  const openRelaySocket = vi.fn()
  const policy = new OwnRelayPolicy(openRelaySocket)
  expect(policy.setOrigins(undefined)).toBe(false)
  expect(policy.parse(entries, null).map((entry) => entry.url)).toEqual([first.url, second.url])
  policy.openSocket(first.url, 'pin')
  expect(openRelaySocket).toHaveBeenCalledWith(first.url, 'pin')
})

it('blocks list entries and socket attempts with an empty company list', () => {
  const openRelaySocket = vi.fn()
  const policy = new OwnRelayPolicy(openRelaySocket)
  expect(policy.setOrigins([])).toBe(true)
  expect(policy.parse(entries, null)).toEqual([])
  expect(policy.parse(undefined, first)).toEqual([])
  expect(() => policy.openSocket(first.url)).toThrow('relay_not_allowed')
  expect(openRelaySocket).not.toHaveBeenCalled()
})

it('rechecks a retained socket opener when the list changes', () => {
  const openRelaySocket = vi.fn()
  const policy = new OwnRelayPolicy(openRelaySocket)
  const retry = policy.openSocket
  expect(policy.setOrigins([first.url, second.url])).toBe(true)
  expect(policy.setOrigins([first.url, second.url])).toBe(false)
  expect(policy.setOrigins([second.url])).toBe(true)
  expect(policy.parse(entries, null).map((entry) => entry.url)).toEqual([second.url])
  expect(() => retry(first.url)).toThrow('relay_not_allowed')
  retry(second.url)
  expect(openRelaySocket).toHaveBeenCalledOnce()
  expect(policy.setOrigins(undefined)).toBe(true)
  retry(first.url)
  expect(openRelaySocket).toHaveBeenCalledTimes(2)
})
