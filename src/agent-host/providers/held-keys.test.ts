import { describe, expect, it } from 'vitest'
import { holdCredentials, mayGoTo, parseHeldCredentials } from './key-hosts'

const RELAY = { chat: 'https://relay.example/v1' }
const HOME = { chat: 'https://api.vendor.example/v1' }
const ABROAD = { chat: 'https://api.vendor.example.org/v1' }
const PRESET = { endpoints: HOME, routes: [{ id: 'abroad', name: 'Abroad', endpoints: ABROAD }] }
const at = ({ chat }: { chat: string }): string[] => [new URL(chat).origin]

describe('where a key may go', () => {
  it('is where it was given for, to every address', () => {
    expect(mayGoTo(at(RELAY), { chat: 'https://relay.example/v2' }, null)).toBe(true)
    for (const chat of [
      'http://relay.example/v1',
      'https://relay.example:8443/v1',
      'https://relay.example.org/v1',
    ]) {
      expect(mayGoTo(at(RELAY), { chat }, null)).toBe(false)
    }
    expect(mayGoTo(at(RELAY), { ...RELAY, anthropic: HOME.chat }, null)).toBe(false)
    expect(mayGoTo([], RELAY, null)).toBe(false)
  })

  it("is any of one vendor's addresses, but no way in or out of them", () => {
    expect(mayGoTo(at(HOME), ABROAD, PRESET)).toBe(true)
    expect(mayGoTo(at(HOME), RELAY, PRESET)).toBe(false)
    expect(mayGoTo(at(RELAY), HOME, PRESET)).toBe(false)
    expect(mayGoTo([], HOME, PRESET)).toBe(false)
  })

  it('is also where a newer preset on another computer has the vendor', () => {
    const MOVED = { chat: 'https://api.moved.example/v1' }
    expect(mayGoTo(at(HOME), MOVED, PRESET)).toBe(false)
    expect(mayGoTo(at(HOME), MOVED, PRESET, at(MOVED))).toBe(true)
    expect(mayGoTo(at(RELAY), MOVED, PRESET, at(MOVED))).toBe(false)
    expect(mayGoTo(at(HOME), RELAY, PRESET, at(MOVED))).toBe(false)
    expect(mayGoTo(at(HOME), MOVED, null, at(MOVED))).toBe(false)
  })
})

describe('credentials whose addresses changed without their user', () => {
  it('keep the first addresses they were given for', () => {
    const headers = { 'X-Api-Key': 'fake' }
    const moved = holdCredentials({ endpoints: HOME, headers }, RELAY, null)
    expect(moved.headers).toEqual({})
    const again = holdCredentials({ endpoints: RELAY, ...moved }, ABROAD, null)
    expect(again.held).toEqual({
      keyOrigins: at(HOME),
      headers: { values: headers, origins: at(HOME) },
    })
    expect(holdCredentials({ endpoints: ABROAD, ...again }, HOME, null)).toEqual({
      headers,
      held: undefined,
    })
  })

  it('stay held when what says so is damaged', () => {
    expect(parseHeldCredentials({ keyOrigins: 'https://api.vendor.example' })).toEqual({
      keyOrigins: [],
    })
    expect(parseHeldCredentials({ keyOrigins: [1, 'https://api.vendor.example'] })).toEqual({
      keyOrigins: ['https://api.vendor.example'],
    })
    expect(parseHeldCredentials(undefined)).toBeUndefined()
  })
})
