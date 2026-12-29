import './computer-overlay.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { ComputerOverlayApi, PermissionPanelApi } from '@shared/computer-overlay'
import { initOverlayRuntime } from '@renderer/components/control/overlay-runtime'
import { OverlayRoot } from './overlay-root'

const api = window.kettu as unknown as ComputerOverlayApi | PermissionPanelApi
document.documentElement.dataset.overlay = api.part

async function start(): Promise<void> {
  const root = createRoot(document.getElementById('root')!)
  if (api.part === 'permission') {
    const { PermissionPanel } = await import('./permission-panel')
    root.render(
      <StrictMode>
        <PermissionPanel api={api} />
      </StrictMode>,
    )
    return
  }
  const sync = api.part === 'label' ? (await import('./label-i18n')).applyLabelLanguage : undefined
  await initOverlayRuntime(sync)
  root.render(
    <StrictMode>
      <OverlayRoot />
    </StrictMode>,
  )
}

void start().catch((error: unknown) => console.error('The computer overlay could not start', error))
