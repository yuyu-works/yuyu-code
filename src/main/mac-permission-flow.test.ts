import { describe, expect, it } from 'vitest'
import { dockPermission, ownsPermissionFrame, PermissionFlow } from './mac-permission-flow'

const work = { x: 0, y: 26, width: 1440, height: 874 }
const settings = { x: 200, y: 100, width: 740, height: 625 }
describe('System Settings placement', () => {
  it('follows the content with a ten point gap', () => {
    expect(dockPermission(work, settings, 120)).toEqual({ x: 444, y: 735, width: 484, height: 120 })
  })
  it('uses the lowest available space when there is no room below', () => {
    expect(dockPermission(work, { ...settings, y: 180 }, 120)?.y).toBe(772)
    expect(dockPermission(work, { ...settings, y: 275 }, 120)?.y).toBe(772)
  })
  it('uses the display on the left and keeps narrow windows in bounds', () => {
    expect(dockPermission({ ...work, x: -1440 }, { ...settings, x: -1240 }, 120)?.x).toBe(-996)
    expect(dockPermission(work, { ...settings, width: 400, x: 1040 }, 120)?.x).toBe(948)
    expect(dockPermission(work, null, 120)).toMatchObject({ x: 478, y: 772 })
  })
  it('moves out of the way of a system sheet', () => {
    const sheet = { x: 400, y: 450, width: 540, height: 380 }
    const panel = dockPermission(work, { ...settings, y: 275 }, 120, sheet)
    expect(panel && (panel.y + panel.height <= sheet.y || panel.x >= sheet.x + sheet.width)).toBe(
      true,
    )
  })
  it('hides when the sheet blocks all four sides', () => {
    expect(
      dockPermission({ x: 0, y: 0, width: 1024, height: 650 }, settings, 179, {
        x: 180,
        y: 140,
        width: 660,
        height: 395,
      }),
    ).toBeNull()
  })
})

const screen = 'screen-recording'
const control = 'accessibility'
const missing = { [screen]: false, [control]: false }
const granted = { [screen]: true, [control]: true }
describe('Mac permission sequence', () => {
  it('skips grants, respects the clicked permission and limits single requests', () => {
    expect(new PermissionFlow(screen, true, { ...missing, [screen]: true }, 0).state).toMatchObject(
      { permission: control, count: 1 },
    )
    expect(new PermissionFlow(control, false, missing, 0).state).toMatchObject({
      permission: control,
      count: 1,
    })
    expect(new PermissionFlow(screen, true, granted, 0).state).toBeNull()
    expect(new PermissionFlow('full-disk-access', true, {}, 0).state).toMatchObject({
      permission: 'full-disk-access',
      count: 1,
    })
  })
  it('advances once and only on a positive answer, then returns while still in Settings', () => {
    const flow = new PermissionFlow(screen, true, missing, 0)
    flow.observe({}, 100)
    expect(flow.state).toMatchObject({ stage: 'guide', permission: screen, count: 2, index: 1 })
    flow.observe({ ...missing, [screen]: true }, 200)
    expect(flow.state).toMatchObject({ stage: 'granted', next: control })
    expect(flow.tick(1700, 'hidden')).toBe('wait')
    expect(flow.tick(1800, 'front')).toBe('check')
    expect(flow.tick(1850, 'front', { ...missing, [screen]: true })).toBe('open')
    expect(flow.state).toMatchObject({ stage: 'guide', permission: control, index: 2 })
    flow.observe(granted, 2000)
    expect(flow.tick(3500, 'front')).toBe('check')
    expect(flow.tick(3500, 'front', granted)).toBe('wait')
    expect(flow.state?.stage).toBe('done')
    expect(flow.tick(5400, 'front')).toBe('return')
  })
  it('does not reopen an already granted second pane or steal focus', () => {
    const flow = new PermissionFlow(control, true, missing, 0)
    flow.observe(granted, 100)
    expect(flow.state?.next).toBeUndefined()
    flow.tick(1600, 'front', granted)
    expect(flow.tick(3500, 'hidden')).toBe('close')
  })
  it('requires a fresh answer for both permissions before showing all allowed', () => {
    const flow = new PermissionFlow(screen, true, { [screen]: true }, 0)
    flow.observe({ [control]: true }, 100)
    expect(flow.state?.stage).toBe('granted')
    flow.tick(1600, 'hidden', { [screen]: false, [control]: true })
    expect(flow.state).toMatchObject({ stage: 'granted', next: screen, count: 2 })
    expect(flow.tick(1700, 'front', { [control]: true, [screen]: false })).toBe('open')
    flow.observe(granted, 1800)
    expect(flow.state).toMatchObject({ stage: 'granted', permission: screen })
  })
  it('stops on close even during the transition or a late reply', () => {
    const flow = new PermissionFlow(screen, true, missing, 0)
    flow.observe({ [screen]: true }, 100)
    flow.close()
    flow.observe(granted, 200)
    expect(flow.tick(1700, 'front')).toBe('close')
    const another = new PermissionFlow(screen, true, missing, 0)
    expect(another.tick(100, 'closed')).toBe('close')
    expect(another.state).toBeNull()
  })
  it('reuses a repeated request and expires after ten idle minutes', () => {
    const flow = new PermissionFlow(screen, true, missing, 0)
    expect(flow.repeat(screen, true, 5000)).toBe(true)
    expect(flow.repeat(control, false, 6000)).toBe(false)
    expect(flow.tick(604999, 'front')).toBe('wait')
    expect(flow.tick(605000, 'front')).toBe('close')
  })
})

it('accepts IPC only from the live permission page main frame', () => {
  const frame = { url: 'permission' }
  const owner = { mainFrame: frame }
  const page = (url: string) => (url === 'permission' ? 'computer-overlay' : 'index')
  const event = { sender: owner, senderFrame: frame }
  expect(ownsPermissionFrame(owner, event, page)).toBe(true)
  expect(ownsPermissionFrame(owner, { ...event, sender: { mainFrame: frame } }, page)).toBe(false)
  expect(ownsPermissionFrame(owner, { ...event, senderFrame: { ...frame } }, page)).toBe(false)
  expect(ownsPermissionFrame(owner, { ...event, senderFrame: null }, page)).toBe(false)
  expect(ownsPermissionFrame(null, event, page)).toBe(false)
  frame.url = 'main'
  expect(ownsPermissionFrame(owner, event, page)).toBe(false)
})

describe('final permission checks', () => {
  it.each([true, false])('checks again and stays on a revoked current item (both=%s)', (both) => {
    const flow = new PermissionFlow(screen, both, missing, 0)
    flow.observe(granted, 0)
    expect(flow.tick(1500, 'front')).toBe('check')
    expect(flow.tick(1500, 'front', missing)).toBe('wait')
    expect(flow.state).toMatchObject({ stage: 'guide', permission: screen })
    flow.observe(granted, 2000)
    flow.tick(3500, 'front', granted)
    expect(flow.state?.stage).toBe('done')
  })

  it.each([true, false])('retries unknown grants three times (both=%s)', (both) => {
    const flow = new PermissionFlow(screen, both, missing, 0)
    flow.observe(granted, 0)
    const partial = both ? { [screen]: true } : {}
    for (const now of [1500, 3000]) {
      expect(flow.tick(now, 'front', partial)).toBe('wait')
      expect(flow.state?.stage).toBe('granted')
      expect(flow.tick(now + 1499, 'front')).toBe('wait')
    }
    expect(flow.tick(4500, 'front', partial)).toBe('close')
    expect(flow.state).toBeNull()
  })

  it('waits for Settings and checks again on return before changing pages', () => {
    const flow = new PermissionFlow(screen, true, missing, 0)
    flow.observe({ [screen]: true }, 0)
    expect(flow.tick(1500, 'unknown', { [screen]: true })).toBe('wait')
    expect(flow.tick(3000, 'sheet')).toBe('wait')
    expect(flow.tick(4500, 'front')).toBe('check')
    expect(flow.tick(4600, 'front', missing)).toBe('wait')
    expect(flow.state?.permission).toBe(screen)
    flow.observe({ [screen]: true }, 5000)
    expect(flow.tick(6500, 'front', { [screen]: true })).toBe('open')
  })

  it('abandons an automatic page change after five seconds without placement', () => {
    const flow = new PermissionFlow(screen, true, missing, 0)
    flow.observe({ [screen]: true }, 0)
    expect(flow.tick(1500, 'unknown')).toBe('wait')
    expect(flow.tick(6499, 'unknown')).toBe('wait')
    expect(flow.tick(6500, 'unknown')).toBe('close')
  })

  it('treats a stale front sample as unknown on return', () => {
    const flow = new PermissionFlow(control, false, missing, 0)
    flow.observe(granted, 0)
    flow.tick(1500, 'front', granted)
    expect(flow.tick(3400, 'front', undefined, 2300)).toBe('close')
  })
})
