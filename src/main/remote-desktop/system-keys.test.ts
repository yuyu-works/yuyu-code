import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { SystemKeyCapture } from './system-keys'

function viewer() {
  return Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isFocused: () => true,
    webContents: new EventEmitter(),
  }) as unknown as BrowserWindow
}

function helper() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn(() => true),
  })
}

function setup(platform: NodeJS.Platform = 'darwin') {
  const window = viewer()
  const child = helper()
  const launch = vi.fn(() => child)
  const notify = vi.fn()
  const capture = new SystemKeyCapture(platform, launch, notify)
  return { window, child, launch, notify, capture }
}

const ready = '{"ready":true}\n'
function key(keyCode: number, modifiers = 256, down = true, repeat = false) {
  return JSON.stringify({ keyCode, modifiers, down, repeat }) + '\n'
}

describe('macOS system shortcuts', () => {
  it('accepts only a focused Mac viewer and a valid request', () => {
    for (const platform of ['linux', 'win32', 'darwin'] as const) {
      const { window, capture, launch } = setup(platform)
      capture.update(window, -1, true)
      capture.update(window, 1, 'yes')
      if (platform === 'darwin') window.isFocused = () => false
      capture.update(window, 1, true)
      expect(launch).not.toHaveBeenCalled()
    }
  })

  it('routes only complete, valid records from the ready helper to its owner', () => {
    const { window, capture, child, launch, notify } = setup()
    capture.update(window, 1, true)
    capture.update(window, 1, true)
    expect(launch).toHaveBeenCalledTimes(1)
    child.stdout.write(key(48) + ready + 'bad\nnull\n' + key(65535) + key(52))
    child.stdout.write('{"keyCode":48,"down":"yes","modifiers":256,"repeat":false}\n')
    child.stdout.write(key(48).slice(0, 8))
    expect(notify.mock.calls).toEqual([[window, 1, { type: 'ready' }]])
    child.stdout.write(key(48).slice(8) + key(48, 0, false))
    expect(notify.mock.calls.slice(1)).toEqual([
      [
        window,
        1,
        {
          type: 'key',
          code: 'Tab',
          action: 'down',
          repeat: false,
          metaKey: true,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
      ],
      [
        window,
        1,
        {
          type: 'key',
          code: 'Tab',
          action: 'up',
          repeat: false,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
        },
      ],
    ])
    for (const [number, code] of [
      [49, 'Space'],
      [124, 'ArrowRight'],
      [21, 'Digit4'],
      [38, 'KeyJ'],
      [122, 'F1'],
      [90, 'F20'],
      [10, 'IntlBackslash'],
      [76, 'NumpadEnter'],
      [93, 'IntlYen'],
    ] as const) {
      child.stdout.write(key(number, 0x1a00, true, true))
      expect(notify).toHaveBeenLastCalledWith(window, 1, {
        type: 'key',
        code,
        action: 'down',
        repeat: true,
        metaKey: false,
        ctrlKey: true,
        altKey: true,
        shiftKey: true,
      })
    }
    capture.update(viewer(), 1, false)
    capture.update(window, 2, false)
    expect(child.kill).not.toHaveBeenCalled()
    capture.update(window, 1, false)
    expect(child.kill).toHaveBeenCalledOnce()
    expect(child.stdin.writableEnded).toBe(true)
    notify.mockClear()
    child.stdout.write(key(49))
    expect(notify).not.toHaveBeenCalled()
  })

  it.each(['blur', 'closed', 'render-process-gone', 'destroyed'])(
    'stops on %s and removes the other listeners',
    (event) => {
      const { window, capture, child } = setup()
      capture.update(window, 1, true)
      const target = event === 'blur' || event === 'closed' ? window : window.webContents
      ;(target as unknown as EventEmitter).emit(event)
      expect(child.kill).toHaveBeenCalledOnce()
      expect(window.listenerCount('blur')).toBe(0)
      expect(window.webContents.listenerCount('did-start-navigation')).toBe(0)
    },
  )

  it('keeps capturing across subframe loads and same-document navigation until a main frame reload', () => {
    const { window, capture, child } = setup()
    const page = window.webContents as unknown as EventEmitter
    capture.update(window, 1, true)
    page.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    page.emit('did-start-loading')
    page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    expect(child.kill).not.toHaveBeenCalled()
    page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(child.kill).toHaveBeenCalledOnce()
    expect(page.listenerCount('did-start-navigation')).toBe(0)
  })

  it('waits for the old process to close before switching owners', () => {
    const { window, capture, child, launch, notify } = setup()
    const other = viewer()
    const next = helper()
    capture.update(window, 1, true)
    launch.mockReturnValue(next)
    capture.update(other, 2, true)
    expect(child.kill).toHaveBeenCalledOnce()
    expect(launch).toHaveBeenCalledOnce()
    child.emit('close')
    expect(launch).toHaveBeenCalledTimes(2)
    next.stdout.write(ready)
    expect(notify).toHaveBeenLastCalledWith(other, 2, { type: 'ready' })
    capture.update(other, 2, false)
  })

  it('reports missing access once and never retries a dead helper on its own', () => {
    const { window, capture, child, launch, notify } = setup()
    capture.update(window, 1, true)
    child.stdout.write('{"reason":"accessibility"}\n')
    child.emit('close')
    expect(notify.mock.calls).toEqual([[window, 1, { type: 'accessibility' }]])
    expect(launch).toHaveBeenCalledOnce()
    expect(window.listenerCount('blur')).toBe(0)
  })

  it('reports an unexpected exit so the viewer can let go', () => {
    const { window, capture, child, launch, notify } = setup()
    capture.update(window, 1, true)
    child.stdout.write(ready)
    child.emit('close')
    expect(notify).toHaveBeenLastCalledWith(window, 1, { type: 'stopped' })
    expect(launch).toHaveBeenCalledOnce()
  })
})
