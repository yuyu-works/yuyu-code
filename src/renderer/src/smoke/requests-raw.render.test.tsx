import { cleanup, render, screen } from '@testing-library/react'
import { useTranslation } from 'react-i18next'
import { afterEach, describe, expect, it } from 'vitest'
import { RAW_FOLDED } from '@shared/model-requests'
import { useRawText } from '@renderer/features/requests/use-raw-text'
import { applyLanguage, currentLocale } from '@renderer/lib/i18n'
import { settle } from './fixtures'

const initialLocale = currentLocale()

afterEach(() => {
  cleanup()
  applyLanguage(initialLocale)
})

function RawTextPreview({ records }: { records: unknown[] }) {
  const { t } = useTranslation('requests')
  const text = useRawText(records, t)
  return <pre data-testid="raw-text">{text ?? ''}</pre>
}

describe('useRawText folded placeholder localization', () => {
  it('localizes folded byte placeholders in en and zh-CN', async () => {
    const records = [{ content: { [RAW_FOLDED]: 2500 } }]

    applyLanguage('en')
    const { rerender } = render(<RawTextPreview records={records} />)
    await settle()
    expect(screen.getByTestId('raw-text').textContent).toContain('… 2.5 KB folded')

    applyLanguage('zh-CN')
    rerender(<RawTextPreview records={[...records]} />)
    await settle()
    const zh = screen.getByTestId('raw-text').textContent ?? ''
    expect(zh).toContain('… 已折叠 2.5 KB')
    expect(zh).not.toContain('folded')
  })
})
