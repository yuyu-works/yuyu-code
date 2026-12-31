import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PortRequestError } from '@shared/port-rpc'
import { ArtifactDialogs } from '@renderer/features/artifacts/artifact-dialogs'
import { useExportItems } from '@renderer/features/artifacts/use-export-items'
import * as rpc from '@renderer/lib/host'
import { applyLanguage } from '@renderer/lib/i18n'
import { askArtifactDialog, useArtifactsStore } from '@renderer/stores/artifacts'
import { seedStores } from './fixtures'

const id = 'art_01J9Z3K4V5W6X7Y8Z9A0B1C2D3'
const path = 'docs/plan.md'
const doc = { id, title: 'Plan', version: 2, project: '/project' }
const args = { id, version: 2, path, sync: true }
const first = 'a'.repeat(64)
const second = 'b'.repeat(64)
const method = 'artifacts.saveToProject'
const conflict = (currentHash?: string) =>
  new PortRequestError({
    code: 'conflict',
    message: 'Changed',
    data: currentHash ? { currentHash, reason: 'changed' } : undefined,
  })

beforeEach(async () => {
  await applyLanguage('en')
  seedStores()
})

afterEach(() => {
  cleanup()
  askArtifactDialog(null)
  vi.restoreAllMocks()
})

it('confirms each revision separately when the file changes again before replacement', async () => {
  const save = vi
    .spyOn(rpc, 'host')
    .mockRejectedValueOnce(conflict(first))
    .mockRejectedValueOnce(conflict(second))
    .mockResolvedValueOnce({ path })
  askArtifactDialog({ kind: 'saveToProject', ...doc, synced: path })
  render(<ArtifactDialogs />)
  fireEvent.click(await screen.findByRole('button', { name: 'Save' }))
  const replace = await screen.findByRole('button', { name: 'Replace' })
  expect(save).toHaveBeenNthCalledWith(1, method, { ...args, replace: false })
  fireEvent.click(replace)
  expect(save).toHaveBeenNthCalledWith(2, method, { ...args, replace: true, confirmedHash: first })
  await screen.findByText(/changed again/i)
  expect(save).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
  await waitFor(() => expect(useArtifactsStore.getState().dialog).toBeNull())
  expect(save).toHaveBeenNthCalledWith(3, method, { ...args, replace: true, confirmedHash: second })
})

it('keeps the pending path and lets the user confirm an unverified export once', async () => {
  const save = vi.spyOn(rpc, 'host').mockResolvedValueOnce({ path })
  const { result } = renderHook(() =>
    useExportItems({
      ...doc,
      latest: false,
      files: 1,
      type: 'document',
      projectFile: null,
      projectFilePending: { path, reason: 'unverified', currentHash: first },
    }),
  )
  const item = result.current.find((entry) => entry.label.includes(path))
  expect(item?.label).toMatch(/confirmation/i)
  render(<ArtifactDialogs />)
  await act(async () => item?.onSelect?.())
  await screen.findByDisplayValue(path)
  await screen.findByText(/could not compare/i)
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Replace' }))
  await waitFor(() => expect(useArtifactsStore.getState().dialog).toBeNull())
  expect(save).toHaveBeenCalledExactlyOnceWith(method, {
    ...args,
    replace: true,
    confirmedHash: first,
  })
})

it.each([true, false])('rechecks a historical Office selection with ask=%s', async (ask) => {
  const disk = { size: 21_000_000, mtime: 42 }
  const change = (mtime: number) =>
    new PortRequestError({
      code: 'conflict',
      message: 'Changed',
      data: { currentStamp: { ...disk, mtime } },
    })
  const save = vi
    .spyOn(rpc, 'host')
    .mockRejectedValueOnce(change(42))
    .mockRejectedValueOnce(change(43))
    .mockResolvedValueOnce({ path: 'budget.csv' })
  const { result } = renderHook(() =>
    useExportItems({
      ...doc,
      latest: false,
      head: 3,
      files: 1,
      type: 'sheet',
      projectFile: null,
      officeFile: { path: 'budget.csv', format: 'csv', ask, sync: true },
    }),
  )
  const entry = result.current.find((item) => item.label.includes('budget.csv'))
  render(<ArtifactDialogs />)
  await act(async () => entry?.onSelect?.())
  const button = () => screen.findByRole('button', { name: 'Save back' })
  if (ask) fireEvent.click(await button())
  await screen.findByText(/changed after/i)
  const selected = { id, version: 2, expectedHead: 3, sync: true }
  expect(save).toHaveBeenNthCalledWith(1, 'artifacts.saveBack', selected)
  fireEvent.click(await button())
  await screen.findByText(/changed again/i)
  expect(save).toHaveBeenCalledTimes(2)
  expect(save).toHaveBeenNthCalledWith(2, 'artifacts.saveBack', {
    ...selected,
    replace: true,
    confirmedStamp: disk,
  })
  fireEvent.click(await button())
  await waitFor(() => expect(useArtifactsStore.getState().dialog).toBeNull())
  expect(save).toHaveBeenNthCalledWith(3, 'artifacts.saveBack', {
    ...selected,
    replace: true,
    confirmedStamp: { ...disk, mtime: 43 },
  })
})

it('still asks before replacing a file on a host that returns no hash', async () => {
  const save = vi
    .spyOn(rpc, 'host')
    .mockRejectedValueOnce(conflict())
    .mockResolvedValueOnce({ path })
  askArtifactDialog({ kind: 'saveToProject', ...doc, synced: path })
  render(<ArtifactDialogs />)
  fireEvent.click(await screen.findByRole('button', { name: 'Save' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Replace' }))
  await waitFor(() => expect(useArtifactsStore.getState().dialog).toBeNull())
  expect(save).toHaveBeenNthCalledWith(1, method, { ...args, replace: false })
  expect(save).toHaveBeenNthCalledWith(2, method, { ...args, replace: true })
})
