import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ModelPicker } from '@renderer/components/affect/model-picker'

afterEach(cleanup)

describe('Model picker key hints', () => {
  it('shows three separate keys and localized movement and selection labels', () => {
    for (const labels of [
      { move: 'Move', select: 'Select' },
      { move: '移动', select: '选择' },
    ]) {
      const { container, unmount } = render(<ModelPicker models={[]} open labels={labels} />)
      const hints = container.querySelector('.ui-mdpc__keys')

      expect(hints?.querySelectorAll('kbd')).toHaveLength(3)
      expect(hints?.querySelectorAll('.ui-mdpc__key-hint')).toHaveLength(2)
      expect(hints?.textContent).toContain(labels.move)
      expect(hints?.textContent).toContain(labels.select)
      expect(hints?.closest('[aria-hidden="true"]')).not.toBeNull()

      unmount()
    }
  })
})
