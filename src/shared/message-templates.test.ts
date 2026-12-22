import { describe, expect, expectTypeOf, it } from 'vitest'
import type { HostRequestParams } from './agent-host'
import host from './locales/en/host.json'
import hosts from './locales/en/hosts.json'
import main from './locales/en/main.json'
import yuyu from './locales/en/yuyu.json'
import zhHost from './locales/zh-CN/host.json'
import zhHosts from './locales/zh-CN/hosts.json'
import zhMain from './locales/zh-CN/main.json'
import zhYuyu from './locales/zh-CN/yuyu.json'
import extra from './message-templates.json'
import {
  marketFailureTemplates,
  templateRoots,
  type ProviderFailure,
  type ReviewReason,
  type TemplateKey,
} from './message-templates'
import type { ProjectScriptErrorCode } from './project-scripts'

function placeholders(text: string) {
  return [
    ...new Set(Array.from(text.matchAll(/{{\s*([^},\s]+).*?}}/g), (match) => match[1])),
  ].sort()
}

function compare(key: string, en: unknown, zh: unknown): void {
  if (typeof en === 'string') {
    expect(en.trim(), key).not.toBe('')
    expect(zh, key).toEqual(expect.stringMatching(/\S/))
    expect(placeholders(zh as string), key).toEqual(placeholders(en))
    return
  }
  expect(en, key).toBeTypeOf('object')
  const other = zh as Record<string, unknown>
  for (const [name, value] of Object.entries(en as Record<string, unknown>)) {
    compare(`${key}.${name}`, value, other[name.replace(/_one$/, '_other')])
  }
}

describe('wire message templates', () => {
  it('keeps parameterless market calls compatible with older hosts', () => {
    expectTypeOf<HostRequestParams<'market.account'>>().toEqualTypeOf<void>()
    expectTypeOf<HostRequestParams<'market.published'>>().toEqualTypeOf<void>()
    expectTypeOf<{ query: string; locale: 'zh-CN' }>().toExtend<
      HostRequestParams<'market.search'>
    >()
  })

  it('has matching English and Chinese text and placeholders for every wire key', () => {
    for (const [key, pair] of Object.entries(extra)) compare(key, pair.en, pair['zh-CN'])
    const catalogs = {
      host: [host, zhHost],
      hosts: [hosts, zhHosts],
      main: [main, zhMain],
      yuyu: [yuyu, zhYuyu],
    }
    for (const [ns, roots] of Object.entries(templateRoots)) {
      for (const root of roots) {
        const [en, zh] = catalogs[ns as keyof typeof catalogs].map((catalog) =>
          root.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], catalog),
        )
        compare(root, en, zh)
      }
    }
  })

  it('covers script errors, review reasons, market codes and all nine provider failures', () => {
    expectTypeOf<ProjectScriptErrorCode | NonNullable<ReviewReason['reasonKind']>>().toExtend<
      keyof typeof extra
    >()
    expectTypeOf<`turnFailure.${ProviderFailure}.${'title' | 'next'}`>().toExtend<TemplateKey>()
    for (const key of Object.values(marketFailureTemplates)) {
      if (key.startsWith('market.')) continue
      expect(extra).toHaveProperty(key)
    }
    const kinds = Object.entries(yuyu.turnFailure).filter(
      ([, v]) => typeof v === 'object' && 'title' in v,
    )
    expect(kinds).toHaveLength(9)
    for (const [, entry] of kinds) expect(entry).toHaveProperty('next')
  })
})
