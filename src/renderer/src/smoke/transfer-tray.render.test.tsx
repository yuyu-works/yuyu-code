import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLIP_JOB_PREFIX } from '@shared/remote-desktop-files'
import type { RemoteTransferItem } from '@shared/remote/transfers'
import { TransferTray } from '@renderer/features/files/transfer-tray'
import { applyLanguage } from '@renderer/lib/i18n'
import { useTransfersStore } from '@renderer/stores/transfers'
import { seedStores } from './fixtures'

const initial = useTransfersStore.getState()

beforeEach(() => seedStores())

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window.kettu, 'remote')
  useTransfersStore.setState(initial, true)
  applyLanguage('en')
})

const item = (id: string, name: string, more: Partial<RemoteTransferItem>): RemoteTransferItem => ({
  id,
  hostId: 'studio',
  direction: 'download',
  kind: 'file',
  name,
  bytesDone: 1,
  bytesTotal: 2,
  state: 'running',
  startedAt: 1,
  updatedAt: 1,
  ...more,
})

it.each([
  [
    'en',
    [
      'Cancel a.zip',
      'Show in folder b.zip',
      'Dismiss b.zip',
      'Try again c.zip',
      'Dismiss c.zip',
      'Cancel d.zip and the rest of its batch',
      'Try again e.zip',
      'Cancel e.zip and the rest of its batch',
      'Dismiss f.zip',
    ],
  ],
  [
    'zh-CN',
    [
      '取消 a.zip',
      '在文件夹中显示 b.zip',
      '关闭 b.zip',
      '重试 c.zip',
      '关闭 c.zip',
      '取消 d.zip 和同一批的其余文件',
      '重试 e.zip',
      '取消 e.zip 和同一批的其余文件',
      '关闭 f.zip',
    ],
  ],
] as const)('tells the transfer buttons apart in %s', (lang, names) => {
  applyLanguage(lang)
  const cancel = vi.fn(async () => {})
  Object.assign(window.kettu, {
    remote: { cancelTransfer: cancel, onTransferEvent: () => () => {} },
  })
  render(<TransferTray />)
  act(() =>
    useTransfersStore.setState({
      items: [
        item('a', 'a.zip', {}),
        item('b', 'b.zip', { state: 'done', savedPath: '/tmp/b.zip' }),
        item('c', 'c.zip', { state: 'error', failure: 'disk_full' }),
        item(`${CLIP_JOB_PREFIX}d`, 'd.zip', {}),
        item(`${CLIP_JOB_PREFIX}e`, 'e.zip', {
          state: 'error',
          failure: 'connection_lost',
          retryable: true,
        }),
        item(`${CLIP_JOB_PREFIX}f`, 'f.zip', {
          state: 'error',
          failure: 'disk_full',
          retryable: false,
        }),
      ],
    }),
  )
  const buttons = [...document.querySelectorAll('li button')]
  expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(names)
  for (const button of buttons) expect(button.classList).toContain('size-7')
  fireEvent.click(screen.getByRole('button', { name: names[5] }))
  fireEvent.click(screen.getByRole('button', { name: names[7] }))
  expect(cancel.mock.calls).toEqual([[`${CLIP_JOB_PREFIX}d`], [`${CLIP_JOB_PREFIX}e`]])
})

it('clears completed, cancelled, and unconfirmed transfers while keeping running and failed rows', () => {
  const cancel = vi.fn(async () => {})
  Object.assign(window.kettu, {
    remote: { cancelTransfer: cancel, onTransferEvent: () => () => {} },
  })
  render(<TransferTray />)
  act(() =>
    useTransfersStore.setState({
      items: [
        item('r', 'running.zip', { state: 'running' }),
        item('d', 'done.zip', { state: 'done', savedPath: '/tmp/done.zip' }),
        item('e', 'failed.zip', {
          state: 'error',
          failure: 'connection_lost',
          retryable: true,
        }),
        item('c', 'cancelled.zip', { state: 'cancelled' }),
        item('u', 'unconfirmed.zip', { state: 'unconfirmed' }),
      ],
    }),
  )

  fireEvent.click(screen.getByRole('button', { name: 'Clear done' }))

  expect(useTransfersStore.getState().items.map((entry) => entry.id)).toEqual(['r', 'e'])
  expect(cancel).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Clear done' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Try again failed.zip' })).toBeTruthy()

  act(() =>
    useTransfersStore.setState({
      items: [
        item('e', 'failed.zip', {
          state: 'error',
          failure: 'connection_lost',
          retryable: true,
        }),
        item('c2', 'cancelled-only.zip', { state: 'cancelled' }),
        item('u2', 'unconfirmed-only.zip', { state: 'unconfirmed' }),
      ],
    }),
  )

  fireEvent.click(screen.getByRole('button', { name: 'Clear done' }))
  expect(useTransfersStore.getState().items.map((entry) => entry.id)).toEqual(['e'])
  expect(cancel).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Dismiss failed.zip' }))

  expect(useTransfersStore.getState().items).toEqual([])
  expect(cancel.mock.calls).toEqual([['e']])
})

it.each([
  ['en', 'Clear done', 'Clear failed'],
  ['zh-CN', '清除已完成', '清除失败的'],
] as const)(
  'shows %s clear-failed action when two or more failed rows remain and no done rows exist',
  (lang, clearDoneLabel, clearFailedLabel) => {
    applyLanguage(lang)
    const cancel = vi.fn(async () => {})
    Object.assign(window.kettu, {
      remote: { cancelTransfer: cancel, onTransferEvent: () => () => {} },
    })
    render(<TransferTray />)

    act(() =>
      useTransfersStore.setState({
        items: [
          item('r', 'running.zip', { state: 'running' }),
          item('d', 'done.zip', { state: 'done', savedPath: '/tmp/done.zip' }),
          item('e1', 'failed-1.zip', {
            state: 'error',
            failure: 'connection_lost',
            retryable: true,
          }),
          item('e2', 'failed-2.zip', {
            state: 'error',
            failure: 'disk_full',
            retryable: false,
          }),
        ],
      }),
    )

    expect(screen.getByRole('button', { name: clearDoneLabel })).toBeTruthy()
    expect(screen.queryByRole('button', { name: clearFailedLabel })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: clearDoneLabel }))
    expect(useTransfersStore.getState().items.map((entry) => entry.id)).toEqual(['r', 'e1', 'e2'])
    expect(cancel).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: clearDoneLabel })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: clearFailedLabel }))
    expect(useTransfersStore.getState().items.map((entry) => entry.id)).toEqual(['r'])
    expect(cancel.mock.calls).toEqual([['e1'], ['e2']])
    expect(screen.queryByRole('button', { name: clearFailedLabel })).toBeNull()

    act(() =>
      useTransfersStore.setState({
        items: [item('e3', 'single-failed.zip', { state: 'error', failure: 'disk_full' })],
      }),
    )
    expect(screen.queryByRole('button', { name: clearDoneLabel })).toBeNull()
    expect(screen.queryByRole('button', { name: clearFailedLabel })).toBeNull()

    act(() =>
      useTransfersStore.setState({
        items: [
          item('e4', 'all-failed-1.zip', {
            state: 'error',
            failure: 'no_access',
            retryable: true,
          }),
          item('e5', 'all-failed-2.zip', {
            state: 'error',
            failure: 'not_found',
            retryable: false,
          }),
        ],
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: clearFailedLabel }))
    expect(useTransfersStore.getState().items).toEqual([])
    expect(cancel.mock.calls).toEqual([['e1'], ['e2'], ['e4'], ['e5']])
    expect(screen.queryByRole('complementary')).toBeNull()
  },
)
