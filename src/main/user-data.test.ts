import { expect, it } from 'vitest'
import { configureMacKeychain } from './user-data'

it('only uses the mock keychain for isolated development, even with a supplied switch', () => {
  const switches = new Set<string>()
  const commandLine = {
    appendSwitch: (name: string) => switches.add(name),
    removeSwitch: (name: string) => switches.delete(name),
  }
  const isolated = {
    isPackaged: false,
    isolatedData: '/tmp/profile',
    userData: '/tmp/profile',
    home: '/Users/dev',
    systemHome: '/Users/dev',
  }
  const mock = 'use-mock-keychain'
  expect(configureMacKeychain(commandLine, isolated)).toBe(true)
  expect(switches.has(mock)).toBe(true)

  expect(configureMacKeychain(commandLine, { ...isolated, isPackaged: true })).toBe(true)
  expect(switches.has(mock)).toBe(false)

  const regular = { ...isolated, isolatedData: undefined, userData: '/Users/dev/profile' }
  expect(configureMacKeychain(commandLine, regular)).toBe(true)
  expect(switches.has(mock)).toBe(false)

  const redirected = { ...regular, home: '/tmp', userData: '/tmp/profile' }
  expect(configureMacKeychain(commandLine, redirected)).toBe(true)
  expect(switches.has(mock)).toBe(true)
  expect(configureMacKeychain(commandLine, { ...regular, home: '/tmp' })).toBe(false)
  expect(switches.has(mock)).toBe(false)
  expect(configureMacKeychain(commandLine, { ...isolated, userData: regular.userData })).toBe(false)
  expect(switches.has(mock)).toBe(false)
})
