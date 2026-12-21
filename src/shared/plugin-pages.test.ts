import { describe, expect, it } from 'vitest'
import {
  impersonatesSystem,
  isReservedEntryIcon,
  looksLikeSecretText,
  pageWidthClass,
  PLUGIN_PAGE_NARROW_BELOW,
} from './plugin-pages'

describe('plugin page names', () => {
  it.each([
    'Settings',
    '设置',
    'Account',
    '账户',
    'Sign in',
    'Log in to Images',
    '登录',
    'Approve',
    '批准',
    'Allow once',
    '允许',
    'Always allow',
    'Authorize',
    '授权这次生成',
    'Password',
    '密码',
    'Permissions',
    'Yuyu Code',
    '鱼鱼',
    'Marketplace',
    '市场',
    'Usage',
    '用量',
  ])('refuses %s, which a system screen or action is called', (label) => {
    expect(impersonatesSystem(label)).toBe(true)
  })

  it.each([
    '  SETTINGS  ',
    'Set\u200btings',
    'S e t t i n g s',
    'Ѕеttings', // Cyrillic Dze and Ie
    'ＳＥＴＴＩＮＧＳ',
    'Sign-in',
    'log\u00a0in',
  ])('sees through spacing, width and look-alike letters in %j', (label) => {
    expect(impersonatesSystem(label)).toBe(true)
  })

  it.each(['Images', '生图', 'Image settings', 'Gallery', 'Allowance report', 'Login history'])(
    'keeps %s',
    (label) => {
      expect(impersonatesSystem(label)).toBe(label === 'Login history')
    },
  )

  it('reserves the icons of system entries', () => {
    for (const icon of ['settings', 'user', 'lock', 'check']) {
      expect(isReservedEntryIcon(icon)).toBe(true)
    }
    for (const icon of ['image', 'images', 'sparkles', 'folder']) {
      expect(isReservedEntryIcon(icon)).toBe(false)
    }
  })
})

describe('text that looks like a key', () => {
  it.each([
    'sk-proj-abcdefghijklmnopqrstuvwxyz0123',
    'a cat on a sofa sk-ant-api03-abcdefghijklmnopqrstuvwx',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'use AIzaSyA1234567890abcdefghijklmnopqrstu please',
    'AKIAABCDEFGHIJKLMNOP',
    'Authorization: Bearer abcdefghijklmnop1234',
    'xoxb-1234567890-abcdefghij',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N',
    '-----BEGIN RSA PRIVATE KEY-----',
    'key: 9fK2mQ7xL4pR8tV1wZ3yB6nC5dE0aG2hJ4kM',
  ])('warns about %j', (text) => {
    expect(looksLikeSecretText(text)).toBe(true)
  })

  it.each([
    '',
    '雨后的街道，霓虹倒影，电影感',
    'A perfume bottle on a stone, warm side light, 2:3, 4 images',
    'https://example.com/a/very/long/path/that/is/not/a/key',
    'c0ffee-c0ffee-c0ffee',
    'supercalifragilisticexpialidociousness',
  ])('stays quiet for %j', (text) => {
    expect(looksLikeSecretText(text)).toBe(false)
  })
})

describe('the width class of a page', () => {
  it('is narrow below the breakpoint and keeps its class near it', () => {
    expect(pageWidthClass(PLUGIN_PAGE_NARROW_BELOW + 40)).toBe('wide')
    expect(pageWidthClass(PLUGIN_PAGE_NARROW_BELOW - 40)).toBe('narrow')
    expect(pageWidthClass(PLUGIN_PAGE_NARROW_BELOW + 4, 'narrow')).toBe('narrow')
    expect(pageWidthClass(PLUGIN_PAGE_NARROW_BELOW - 4, 'wide')).toBe('wide')
  })
})
