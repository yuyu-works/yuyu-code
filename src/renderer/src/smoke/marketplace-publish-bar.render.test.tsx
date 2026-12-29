import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { DraftBar } from '@renderer/features/marketplace/publish-page'
import marketStyles from '@renderer/features/marketplace/market-parts.css?raw'
import { applyLanguage } from '@renderer/lib/i18n'

afterEach(cleanup)

it('keeps both publication modes at their natural width when the toolbar runs out of room', () => {
  applyLanguage('en')
  const { container } = render(
    <TooltipProvider>
      <style>{marketStyles}</style>
      <DraftBar
        mode="edit"
        onMode={vi.fn()}
        onBack={vi.fn()}
        standing={<span>Draft</span>}
        language={<button>Language</button>}
        left={null}
      >
        <button>Publish</button>
      </DraftBar>
    </TooltipProvider>,
  )
  const bar = container.querySelector('.mkt-draftbar')!
  const toggle = bar.querySelector('.ui-segc')!
  expect(toggle.querySelectorAll('.ui-segc__opt')).toHaveLength(2)
  expect(getComputedStyle(toggle).flexShrink).toBe('0')
  expect(getComputedStyle(bar).flexWrap).toBe('wrap')
})
