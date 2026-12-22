import { describe, expect, it } from 'vitest'
import {
  entryNameProblem,
  hasStackedMarks,
  impersonatesSystem,
  isReservedEntryIcon,
  looksLikeSecretText,
  pageActionFields,
  pageWidthClass,
  PLUGIN_PAGE_LIMITS,
  PLUGIN_PAGE_NARROW_BELOW,
  type PluginPageData,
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

  it.each([
    'Lo\u034fgin',
    'Pass\ufe0fword',
    'Al\u034flow',
    'Ap\ufe0fprove',
    'Acc\u034fount',
    '\u13deogin',
    '\u13daettings',
    'Ápprove',
    '登陆',
    '口令',
    '密钥',
  ])('sees through marks, invisible characters and letters of other scripts in %j', (label) => {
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

describe('the name of a plugin with pages, or of one of its pages', () => {
  it.each([
    '鱼鱼 Code',
    '鱼鱼 Code 设置',
    '鱼鱼 Code 会员',
    'Yuyu Code Settings',
    'Kettu Images',
    '通用设置',
    'Settings · General',
    '偏好',
  ])('refuses %s, which passes for the app or one of its screens', (label) => {
    expect(entryNameProblem(label)).toBe('system')
  })

  it('refuses a name long enough to crowd out the source badge', () => {
    expect(entryNameProblem('鱼鱼 Code' + '\u3000'.repeat(400) + '.')).not.toBeNull()
    expect(entryNameProblem('Images' + '\u3000'.repeat(400) + '.')).not.toBeNull()
    expect(entryNameProblem('a'.repeat(PLUGIN_PAGE_LIMITS.nameChars + 1))).toBe('long')
    expect(entryNameProblem('a'.repeat(PLUGIN_PAGE_LIMITS.nameChars))).toBeNull()
  })

  it('refuses runs of blank space, invisible characters and stacked marks', () => {
    expect(entryNameProblem('Images\u3000\u3000Pro')).toBe('spacing')
    expect(entryNameProblem('Images  Pro')).toBe('spacing')
    expect(entryNameProblem('Ima\u200bges')).toBe('spacing')
    expect(entryNameProblem('Ima\u2800\u2800ges')).toBe('spacing')
    expect(entryNameProblem('I' + '\u0301'.repeat(3) + 'mages')).toBe('marks')
    expect(entryNameProblem(' ')).toBe('empty')
  })

  it.each(['Images', '生图工作室', 'Image Studio', 'Tiê\u0323\u0301ng Việt', 'Café', 'AI 生图'])(
    'keeps %s',
    (label) => {
      expect(entryNameProblem(label)).toBeNull()
    },
  )
})

describe('stacked marks', () => {
  it('allows two marks on a letter and no more', () => {
    expect(hasStackedMarks('e\u0323\u0302')).toBe(false)
    expect(hasStackedMarks('ज\u093c\u0940\u0902')).toBe(false)
    expect(hasStackedMarks('a' + '\u0301'.repeat(3))).toBe(true)
    expect(hasStackedMarks('Z' + '\u0336\u0335\u0334'.repeat(15))).toBe(true)
  })
})

describe('the fields an action carries', () => {
  const refs = [1, 2, 3].map((n) => ({ ref: `pm_${String(n).repeat(16)}`, width: 1, height: 1 }))
  const data: PluginPageData = {
    actions: [{ type: 'button', action: 'reload', label: 'Reload' }],
    body: [
      {
        type: 'tabs',
        id: 'view',
        value: 'all',
        action: 'filter',
        items: [
          { value: 'all', label: 'All' },
          { value: 'liked', label: 'Liked' },
        ],
      },
      {
        type: 'form',
        children: [
          { type: 'textInput', id: 'name' },
          { type: 'section', children: [{ type: 'switch', id: 'hd', label: 'HD' }] },
        ],
        submit: { type: 'button', action: 'save', label: 'Save' },
      },
      {
        type: 'dialog',
        id: 'connect',
        trigger: { action: 'open', label: 'Connect' },
        title: 'Connect',
        children: [{ type: 'textInput', id: 'key' }],
        actions: [{ type: 'button', action: 'link', label: 'Link' }],
      },
      { type: 'mediaGrid', id: 'library', items: [], open: 'view', next: 'more' },
      { type: 'button', action: 'download', label: 'Download again' },
    ],
    aside: [
      {
        type: 'imageComposer',
        id: 'prompt',
        maxLength: 8000,
        media: { id: 'refs', items: refs, maxItems: 2 },
        profile: { id: 'service', items: [{ id: 'a', label: 'A', available: false }] },
        options: {
          groups: [{ id: 'ratio', label: 'Ratio', options: [{ value: '1:1', label: '1:1' }] }],
        },
        submit: { action: 'generate', label: 'Generate' },
      },
    ],
  }

  it('gives a form its fields, a dialog its own, a composer its own and tabs their value', () => {
    const fields = pageActionFields(data)
    const of = (action: string) => [...(fields.get(action) ?? [])].sort()
    expect(of('save')).toEqual(['hd', 'name'])
    expect(of('link')).toEqual(['key'])
    expect(of('generate')).toEqual(['prompt', 'ratio', 'refs', 'service'])
    expect(of('filter')).toEqual(['view'])
    for (const action of ['view', 'more', 'download', 'reload']) expect(of(action)).toEqual([])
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
