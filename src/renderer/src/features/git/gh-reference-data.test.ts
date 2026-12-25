import type { TFunction } from 'i18next'
import { describe, expect, it, vi } from 'vitest'
import type { GitHubReference } from '@shared/git'
import { i18n } from '@renderer/lib/i18n'
import {
  referenceHeadLabel,
  referenceNumberLabel,
  referenceRepoLabel,
  shortReference,
} from './gh-reference-data'

vi.mock('@renderer/lib/platform', () => ({
  isMac: true,
  isWindows: false,
  isWeb: false,
  isHosted: false,
  platform: 'darwin',
  TITLE_ROW: 44,
}))

const STACK_REF: GitHubReference = {
  kind: 'stack',
  owner: 'octo',
  repo: 'demo',
  number: 12,
  url: 'https://github.com/octo/demo/stacks/12',
}

const PR_REF: GitHubReference = {
  kind: 'pull',
  owner: 'octo',
  repo: 'demo',
  number: 34,
  url: 'https://github.com/octo/demo/pull/34',
}

describe('GitHub stack reference label localization', () => {
  it('routes all four stack reference formats through git:ref.stackTitle', () => {
    const tEn = i18n.getFixedT('en', 'git')
    expect(referenceNumberLabel(STACK_REF, tEn)).toBe('Stack #12')
    expect(shortReference(STACK_REF, { owner: 'octo', repo: 'demo' }, tEn)).toBe('Stack #12')
    expect(shortReference(STACK_REF, { owner: 'other', repo: 'app' }, tEn)).toBe(
      'octo/demo Stack #12',
    )
    expect(referenceHeadLabel(STACK_REF, tEn)).toBe('octo/demo · Stack #12')
    expect(referenceRepoLabel(STACK_REF, tEn)).toBe('demo Stack #12')

    const tLocalized = ((key: string, options?: { number?: number }) => {
      if (key === 'ref.stackTitle') return `PR 栈 #${options?.number ?? ''}`
      return key
    }) as unknown as TFunction<'git'>

    expect(referenceNumberLabel(STACK_REF, tLocalized)).toBe('PR 栈 #12')
    expect(shortReference(STACK_REF, { owner: 'octo', repo: 'demo' }, tLocalized)).toBe('PR 栈 #12')
    expect(shortReference(STACK_REF, { owner: 'other', repo: 'app' }, tLocalized)).toBe(
      'octo/demo PR 栈 #12',
    )
    expect(referenceHeadLabel(STACK_REF, tLocalized)).toBe('octo/demo · PR 栈 #12')
    expect(referenceRepoLabel(STACK_REF, tLocalized)).toBe('demo PR 栈 #12')
  })

  it('keeps non-stack pull request and issue numbers formatted with #number', () => {
    const tEn = i18n.getFixedT('en', 'git')
    expect(referenceNumberLabel(PR_REF, tEn)).toBe('#34')
    expect(shortReference(PR_REF, { owner: 'octo', repo: 'demo' }, tEn)).toBe('#34')
    expect(shortReference(PR_REF, { owner: 'other', repo: 'app' }, tEn)).toBe('octo/demo#34')
    expect(referenceHeadLabel(PR_REF, tEn)).toBe('octo/demo #34')
    expect(referenceRepoLabel(PR_REF, tEn)).toBe('demo#34')
  })
})
