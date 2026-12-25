import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { RowStatus } from '@renderer/features/marketplace/installed-rows'

afterEach(() => {
  cleanup()
})

describe('Marketplace RowStatus', () => {
  it('renders ok and off states as text tags without colored status dots', () => {
    const { container } = render(
      <div>
        <RowStatus tone="ok">正常</RowStatus>
        <RowStatus tone="off">已关闭</RowStatus>
        <RowStatus tone="warn">需要关注</RowStatus>
      </div>,
    )
    expect(screen.getByText('正常')).toBeTruthy()
    expect(screen.getByText('已关闭')).toBeTruthy()
    expect(screen.getByText('需要关注')).toBeTruthy()
    expect(container.querySelectorAll('.mk5-status > i')).toHaveLength(0)
    expect(container.querySelector('.mk5-status[data-tone="ok"]')).toBeTruthy()
    expect(container.querySelector('.mk5-status[data-tone="off"]')).toBeTruthy()
    expect(container.querySelector('.mk5-status[data-tone="warn"] svg')).toBeTruthy()
  })
})
