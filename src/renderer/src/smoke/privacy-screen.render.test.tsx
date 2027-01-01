import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ComputerOverlayApi, ComputerOverlayState } from '@shared/computer-overlay'
import { stopShortcutText } from '@shared/computer-use'
import { applyOverlayLanguage } from '@renderer/components/control/overlay-i18n'
import { FloatingLabel } from '@renderer/features/computer-overlay/floating-label'
import type { RemoteDesktopHostStatus } from '@shared/remote-desktop'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { ThisComputerStatusButton } from '@renderer/features/remote-desktop/this-computer-popover'
import { useRemoteDesktopRows } from '@renderer/features/remote-desktop/settings-rows'
import { Row } from '@renderer/features/settings/rows'
import { applyLanguage } from '@renderer/lib/i18n'
import { useSettingsStore } from '@renderer/stores/settings'
import { openSettings } from '@renderer/stores/view'

vi.mock('@shared/yuyu/features', async (original) => ({
  ...(await original<typeof import('@shared/yuyu/features')>()),
  PRIVACY_SCREEN: true,
}))

const original = window.kettu
afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'kettu', { value: original, configurable: true })
})

function PrivacyRow() {
  const row = useRemoteDesktopRows(true).rows.find((item) => item.id === 'remote-desktop-privacy')
  return row ? <Row row={row} /> : null
}

async function mount({
  on = true,
  thumbnail = null,
  supported = true,
}: { on?: boolean; thumbnail?: string | null; supported?: boolean } = {}) {
  applyLanguage('en')
  openSettings('remote')
  const settings = structuredClone(DEFAULT_SETTINGS)
  Object.assign(settings.remoteDesktop, {
    enabled: true,
    privacyScreen: on,
    privacyLook: thumbnail ? 'picture' : 'clock',
  })
  useSettingsStore.setState({ loaded: true, settings })
  const update = vi.fn(async ({ remoteDesktop }) => {
    useSettingsStore.setState(({ settings: file }) => ({
      settings: { ...file, remoteDesktop: { ...file.remoteDesktop, ...remoteDesktop } },
    }))
  })
  const choose = vi.fn(async () => 'data:image/jpeg;base64,AA==')
  const preview = vi.fn(async () => {})
  const request = vi.fn(async (method: string) => {
    if (method === 'remoteDesktop.privacyInfo') return { supported, thumbnail }
    if (method === 'remoteDesktop.choosePrivacyPicture') return choose()
    if (method === 'remoteDesktop.previewPrivacy') return preview()
    return {
      supported: true,
      installed: true,
      enabled: true,
      permissions: { screenRecording: true, accessibility: true },
      permissionsReady: true,
      hardwareEncoder: false,
      displays: [],
      activeController: null,
      viewerCount: 0,
      agentOperator: null,
    } satisfies RemoteDesktopHostStatus
  })
  Object.defineProperty(window, 'kettu', {
    configurable: true,
    value: new Proxy(original, {
      get(target, key) {
        if (key === 'remoteDesktop') return { request, onEvent: () => () => {} }
        if (key === 'settings') return { update }
        return Reflect.get(target, key)
      },
    }),
  })
  const view = render(<PrivacyRow />)
  await act(async () => {})
  expect(request).toHaveBeenCalledWith('remoteDesktop.privacyInfo', {})
  return { view, choose, preview, update, request }
}

it('starts without a picture, selects a pick, and restores focus after each local action', async () => {
  const { preview, update } = await mount()
  expect(screen.queryByText('Your picture')).toBeNull()
  const pick = screen.getByRole('button', { name: 'Choose…' })
  await act(async () => {
    fireEvent.click(pick)
  })
  expect(update).toHaveBeenCalledWith({ remoteDesktop: { privacyLook: 'picture' } })
  expect(document.activeElement).toBe(pick)
  expect(screen.getByRole('button', { name: 'Your picture', pressed: true })).toBeTruthy()
  const button = screen.getByRole('button', { name: 'Preview' })
  await act(async () => {
    fireEvent.click(button)
  })
  expect(preview).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(button)
})

it('keeps the picture when switching to black and on a failed replacement', async () => {
  const { choose } = await mount({ thumbnail: 'data:image/jpeg;base64,AA==' })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Black' }))
  })
  choose.mockRejectedValueOnce(new Error('unreadable'))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Replace…' }))
  })
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Black', pressed: true })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Your picture', pressed: false })).toBeTruthy()
})

it('shows just the switch while off', async () => {
  await mount({ on: false })
  expect(screen.getByRole('switch', { name: 'Privacy screen', checked: false })).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
})

it('hides the whole row when the helper reports no support', async () => {
  const { view } = await mount({ supported: false })
  expect(view.container.childElementCount).toBe(0)
})

it.each([
  ['en', "Couldn't lock the screen, so the privacy screen stays on", 'Remove privacy screen'],
  ['zh-CN', '没能锁上屏幕，隐私屏先留着', '撤掉隐私屏'],
] as const)(
  'keeps the local privacy recovery action visible in %s',
  async (locale, message, action) => {
    await applyOverlayLanguage(locale)
    vi.useFakeTimers()
    try {
      const api = {
        platform: 'darwin',
        act: vi.fn(),
        resize: vi.fn(),
      } as unknown as ComputerOverlayApi
      const state: ComputerOverlayState = {
        agentId: '',
        agentName: '',
        app: null,
        appIcon: null,
        control: 'you',
        act: null,
        frame: null,
        remoteDesktop: {
          mode: 'view',
          viewerCount: 0,
          deviceName: '',
          covered: true,
          lockFailed: true,
        },
      }
      const view = render(<FloatingLabel api={api} state={state} />)
      expect(screen.getByText(message)).toBeTruthy()
      expect(screen.getAllByRole('button')).toHaveLength(1)
      const button = screen.getByRole('button')
      expect(button.textContent).toContain(action)
      expect(button.querySelector('kbd')?.textContent).toBe(stopShortcutText('', 'darwin'))
      await act(() => vi.advanceTimersByTimeAsync(10000))
      expect(screen.getByRole('button')).toBe(button)
      fireEvent.pointerLeave(view.container.firstElementChild!)
      await act(() => vi.advanceTimersByTimeAsync(1000))
      fireEvent.click(screen.getByRole('button'))
      expect(api.act).toHaveBeenCalledWith('rd-disconnect')
    } finally {
      vi.useRealTimers()
    }
  },
)

it.each([true, false])(
  'respects privacy support (%s) inside the hub popover',
  async (supported) => {
    const { view, request, preview } = await mount({
      supported,
      thumbnail: 'data:image/jpeg;base64,AA==',
    })
    view.unmount()
    request.mockClear()
    render(<ThisComputerStatusButton status={null} />)
    expect(request).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button'))
    await act(async () => {})
    expect(request).toHaveBeenCalledWith('remoteDesktop.privacyInfo', {})
    if (!supported) {
      expect(screen.getByRole('switch', { name: 'Allow remote access' })).toBeTruthy()
      expect(screen.queryByRole('switch', { name: 'Privacy screen' })).toBeNull()
      return
    }
    expect(screen.getByRole('switch', { name: 'Privacy screen', checked: true })).toBeTruthy()
    expect(document.querySelector('.k-rd-pop .kettu-sd .k-privacy-looks')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Your picture', pressed: true })).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    })
    expect(preview).toHaveBeenCalledOnce()
  },
)
