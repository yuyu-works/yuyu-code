import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BreakdownTable } from '@renderer/features/usage/breakdown-table'

vi.mock('@renderer/lib/ui-scale', () => ({ useUiScale: () => 1 }))

afterEach(cleanup)

it('keeps the full project list scrollable while mounting only the viewport and its edges', () => {
  const { container } = render(
    <BreakdownTable count={7_000} columns={3} expanded header={<th>Project</th>}>
      {(i) => (
        <tr key={i}>
          <td>Project {i}</td>
        </tr>
      )}
    </BreakdownTable>,
  )
  const scroller = container.querySelector<HTMLDivElement>('.k-u-bd__scroll')!
  const rows = () => container.querySelectorAll('tbody tr')
  expect(rows().length).toBeLessThan(20)
  expect(rows()[0]?.textContent).toBe('Project 0')
  scroller.scrollTop = 26 * 7_000 - 338
  fireEvent.scroll(scroller)
  expect(rows().length).toBeLessThan(20)
  expect(rows()[rows().length - 1]?.textContent).toBe('Project 6999')
  expect(container.querySelector('table')?.getAttribute('aria-rowcount')).toBe('7001')
})
