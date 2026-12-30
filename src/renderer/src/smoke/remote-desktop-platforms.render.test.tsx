import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const { kettu } = window
afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'kettu', { configurable: true, value: kettu })
})

it.each(['linux', 'web', 'web-unsupported'])(
  'shows only the remote screen on %s',
  async (client) => {
    const web = client !== 'linux'
    const request = vi.fn(async () => ({
      supported: client !== 'web-unsupported',
      installed: true,
      enabled: true,
      permissionsReady: true,
      permissions: { screenRecording: true, accessibility: true },
      hardwareEncoder: false,
      displays: [],
      viewerCount: 0,
      activeController: null,
      agentOperator: null,
    }))
    const onEvent = () => () => {}
    Object.defineProperty(window, 'kettu', {
      configurable: true,
      value: Object.create(kettu, {
        client: { value: web ? 'web' : 'desktop' },
        platform: { value: web ? 'darwin' : 'linux' },
        screenWindows: { value: undefined },
        remoteDesktop: { value: { request, onEvent } },
        hosts: { value: { request, onSession: onEvent } },
      }),
    })
    vi.resetModules()
    const { TooltipProvider } = await import('@renderer/components/ui/tooltip')
    const { RemoteDesktopHub } =
      await import('@renderer/features/remote-desktop/remote-desktop-hub')
    const { useWebHostStore } = await import('@renderer/stores/web-host')
    const { seedStores, settle } = await import('./fixtures')
    seedStores()
    if (web)
      useWebHostStore.setState({
        host: {
          id: 'browser',
          name: 'Office',
          platform: 'darwin',
          version: null,
          address: null,
          lastOnlineAt: null,
          connection: { state: 'online', peer: true },
          device: { id: null, name: 'Browser' },
        },
      })
    const { container } = render(
      <TooltipProvider>
        <RemoteDesktopHub />
      </TooltipProvider>,
    )
    await settle()
    if (client === 'web-unsupported') {
      expect(screen.getByText('Remote Desktop is not supported on this computer.')).toBeTruthy()
      expect(screen.queryByText(/Install Yuyu Code on another/)).toBeNull()
      expect(screen.queryByRole('button', { name: 'Add computer' })).toBeNull()
      return
    }
    expect(
      screen.getByRole('button', { name: web ? 'Connect to Office' : 'Connect to Studio' }),
    ).toBeTruthy()
    expect(container.querySelector('.k-rd-own')).toBeNull()
    if (web) {
      expect(screen.queryByText('Studio')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Add computer' })).toBeNull()
      expect(request).toHaveBeenCalledWith('remoteDesktop.status', {})
    } else {
      expect(screen.getByRole('button', { name: 'Add computer' })).toBeTruthy()
      expect(request).toHaveBeenCalledWith('studio', 'remoteDesktop.status', {})
    }
    expect(request).toHaveBeenCalledOnce()
  },
  60000,
)
