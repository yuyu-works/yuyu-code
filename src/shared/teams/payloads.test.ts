import { describe, expect, it } from 'vitest'
import {
  decodeActivationTable,
  decodeProjectMetadata,
  decodeRepoLocator,
  decodeResourceVersion,
  decodeWithdrawalList,
  diffPlainTextLines,
  encodeActivationTable,
  encodeProjectMetadata,
  encodeRepoLocator,
  encodeResourceVersion,
  encodeWithdrawalList,
  validatePlainTextResource,
} from './payloads'

const SAMPLE_ID = '11111111-1111-4111-8111-111111111111'
const SAMPLE_DIGEST = 'a'.repeat(64)

describe('team encrypted object payload codecs (types 1-5)', () => {
  it('round-trips project metadata (type 1) including non-NFC UTF-8 text', () => {
    const nonNfc = 'Cafe\u0301 Mobile'
    const raw = encodeProjectMetadata({ name: nonNfc, description: 'iOS and Android client' })
    expect(decodeProjectMetadata(raw)).toEqual({
      name: nonNfc,
      description: 'iOS and Android client',
    })
  })

  it('round-trips repository locator (type 2) and rejects URLs with query/fragment/credentials', () => {
    const raw = encodeRepoLocator({
      hostType: 'gitlab',
      canonicalUrl: 'https://git.shanque.example/mobile/app',
      immutableRepoId: 'proj-981',
      defaultBranch: 'main',
      displayName: 'mobile/app',
    })
    expect(decodeRepoLocator(raw)).toEqual({
      hostType: 'gitlab',
      canonicalUrl: 'https://git.shanque.example/mobile/app',
      immutableRepoId: 'proj-981',
      defaultBranch: 'main',
      displayName: 'mobile/app',
    })
    expect(() =>
      encodeRepoLocator({
        hostType: 'github',
        canonicalUrl: 'https://user@github.com/org/repo',
      }),
    ).toThrow()
  })

  it('round-trips plain-text skill and prompt versions (type 3) and rejects oversized or binary bodies', () => {
    const raw = encodeResourceVersion({
      kind: 'skill',
      name: 'Mobile coding guide',
      body: '# Rules\n\nAlways add a test first.',
      summary: 'Updated test guidance',
    })
    expect(decodeResourceVersion(raw)).toEqual({
      kind: 'skill',
      name: 'Mobile coding guide',
      body: '# Rules\n\nAlways add a test first.',
      summary: 'Updated test guidance',
    })

    expect(
      validatePlainTextResource({
        kind: 'prompt',
        name: 'Review checklist',
        body: 'Check edge cases\0binary',
      }).ok,
    ).toBe(false)

    expect(
      validatePlainTextResource({
        kind: 'skill',
        name: 'Huge',
        body: 'x'.repeat(260 * 1024),
      }).ok,
    ).toBe(false)
  })

  it('round-trips activation table (type 4) and withdrawal list (type 5)', () => {
    const actRaw = encodeActivationTable({
      entries: [{ resourceId: SAMPLE_ID, scope: 'team', version: 2, digestHex: SAMPLE_DIGEST }],
    })
    expect(decodeActivationTable(actRaw)).toEqual({
      entries: [{ resourceId: SAMPLE_ID, scope: 'team', version: 2, digestHex: SAMPLE_DIGEST }],
    })

    const wRaw = encodeWithdrawalList({
      entries: [
        {
          resourceId: SAMPLE_ID,
          scope: 'project',
          version: 1,
          reason: 'security',
          mode: 'security-stop',
        },
      ],
    })
    expect(decodeWithdrawalList(wRaw)).toEqual({
      entries: [
        {
          resourceId: SAMPLE_ID,
          scope: 'project',
          version: 1,
          reason: 'security',
          mode: 'security-stop',
        },
      ],
    })
  })

  it('computes clean line diffs between resource versions', () => {
    const diff = diffPlainTextLines('line 1\nold line\nline 3', 'line 1\nnew line\nline 3\nline 4')
    expect(diff).toEqual([
      { kind: 'same', text: 'line 1' },
      { kind: 'removed', text: 'old line' },
      { kind: 'added', text: 'new line' },
      { kind: 'same', text: 'line 3' },
      { kind: 'added', text: 'line 4' },
    ])
  })
})
