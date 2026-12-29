import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { DeviceInfo } from '@shared/device-host'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { SaveChip } from '@renderer/features/artifacts/tool-parts'
import { DeviceRow } from '@renderer/features/devices/device-row'
import { DevicesPane } from '@renderer/features/devices/devices-pane'
import { CloudDiagram } from '@renderer/features/onboarding/stage'
import { SessionRef } from '@renderer/features/session/markdown/session-ref'
import { StatusMark } from '@renderer/features/settings/ssh-servers/ssh-servers-workbench'
import { SwarmPane } from '@renderer/features/swarm/swarm-pane'
import { useSwarmUiStore } from '@renderer/features/swarm/swarm-store'
import { MomentMark } from '@renderer/features/team/tasks/history'
import { applyLanguage } from '@renderer/lib/i18n'
import { useDevicesStore } from '@renderer/stores/devices'
import { useThreadsStore } from '@renderer/stores/threads'
import { seedStores } from './fixtures'

beforeEach(() => {
  applyLanguage('en')
  seedStores()
})

afterEach(() => {
  cleanup()
  useDevicesStore.setState(useDevicesStore.getInitialState())
  useSwarmUiStore.setState(useSwarmUiStore.getInitialState())
  useThreadsStore.setState({ replicas: {} })
})

it('shows the device holder state and recording time as text badges', () => {
  const device: DeviceInfo = {
    id: 'android:demo',
    platform: 'android',
    kind: 'physical',
    name: 'Phone',
    osVersion: '15',
    model: null,
    state: 'connected',
    connection: 'usb',
    sessionId: 'running',
    operator: null,
    problems: [],
    input: true,
    bootedByHost: false,
  }
  useDevicesStore.setState({
    devices: [device],
    recording: { deviceId: device.id, since: Date.now() - 3000 },
  })
  const { container, getByRole } = render(
    <TooltipProvider>
      <DeviceRow device={device} />
      <DevicesPane panel="running" />
    </TooltipProvider>,
  )
  expect(getByRole('timer').textContent).toMatch(/0:\d{2}/)
  const badges = container.querySelectorAll('.kp-device-state')
  expect(badges).toHaveLength(2)
  for (const badge of badges) expect.soft(badge.childElementCount).toBe(0)
})

it('keeps a standalone SSH ready indicator and plain text for other states', () => {
  const server = {
    id: 'demo',
    alias: 'demo',
    host: 'example.org',
    port: 22,
    username: 'tester',
    groups: [],
    tier: 'standard' as const,
    note: '',
    updatedAt: 1,
  }
  const { container } = render(
    <TooltipProvider>
      <StatusMark server={server} status="ready" now={1} />
      <StatusMark server={server} status="new_host_key" now={1} />
    </TooltipProvider>,
  )
  expect(container.querySelector('[data-kind="ready"] i')).not.toBeNull()
  const warning = container.querySelector('.ss-status[data-kind="newkey"]')!
  expect(warning.textContent).toBeTruthy()
  expect(warning.querySelector('i')).toBeNull()
})

it('keeps the cloud connection label in onboarding without its dot', () => {
  const { container } = render(<CloudDiagram signedIn="Alex" />)
  const label = container.querySelector('.kob-relay small')!
  expect(label.textContent).toBeTruthy()
  expect(label.querySelector('i')).toBeNull()
})

it('shows the pending save mark only where the editing label is hidden', () => {
  const { container } = render(
    <>
      <SaveChip save={{ state: 'pending' }} onRetry={() => {}} />
      <SaveChip save={{ state: 'pending' }} onRetry={() => {}} compact />
    </>,
  )
  const [full, compact] = container.querySelectorAll('[role="status"]')
  expect(full?.textContent).toBeTruthy()
  expect(compact?.querySelector('.k-vt-save__dot')).toBeTruthy()
  expect(full?.querySelector('.k-vt-save__dot')).toBeNull()
})

it('uses an action icon in the team history waiting row', () => {
  const { container } = render(<MomentMark tone="wait" />)
  expect(container.querySelector('.k-rs__dot')).toBeNull()
  expect(container.querySelector('svg')).not.toBeNull()
})

it('keeps the inline session mark but omits the dot beside its state in the preview', async () => {
  const { container, findByText } = render(
    <TooltipProvider>
      <SessionRef target={{ kind: 'session', id: 'waiting', hostId: null }} fallback={<i />} />
    </TooltipProvider>,
  )
  const link = container.querySelector('[data-session-ref="waiting"]')!
  expect(link.querySelector('[aria-hidden]')).not.toBeNull()
  fireEvent.focus(link)
  const status = await findByText('Waiting for you')
  expect(status.previousElementSibling).toBeNull()
})

it('keeps both live swarm summaries when the sections are collapsed', () => {
  const swarm = {
    swarmId: 'demo',
    title: 'Review',
    status: 'active',
    createdAt: new Date().toISOString(),
    source: 'disk',
    channels: ['general'],
    overview: { doneCount: 0, totalCount: 1, streams: [] },
    posts: [],
    members: [
      {
        name: 'coordinator',
        conversationId: 'coord',
        sessionId: 'running',
        role: 'coordinator',
        state: 'working',
        model: null,
        workspaceMode: 'inherit',
        channels: ['general'],
        lastReadSeq: 0,
        lastPostSeq: 0,
      },
    ],
  }
  useThreadsStore.setState({
    replicas: { running: { state: { order: [], byId: {}, session: { swarm } } } } as never,
  })
  useSwarmUiStore.setState({
    lanesOpenBySwarm: { demo: false },
    boardOpenBySwarm: { demo: false },
  })
  const { container } = render(<SwarmPane panel="running" />)
  const labels = container.querySelectorAll('.ksw-lanes-toggle__status, .ksw-board-toggle__live')
  expect(labels).toHaveLength(2)
  for (const label of labels) expect.soft(label.childElementCount).toBe(0)
})
