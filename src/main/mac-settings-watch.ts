import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Bounds, SettingsVisibility } from './mac-permission-flow'

export interface SettingsWindow {
  visibility: SettingsVisibility
  bounds?: Bounds
  sheet?: Bounds
  released?: boolean
  number?: number
}

// Only geometry, window numbers and owners. A window title would require Screen Recording.
// Read one byte per sample: EOF also shuts the child down if the parent goes away unexpectedly.
const watchScript = (previous: number) => `
ObjC.import('AppKit')
ObjC.import('CoreGraphics')
ObjC.bindFunction('CGWindowListCopyWindowInfo', ['id', ['unsigned int', 'unsigned int']])
const input = $.NSFileHandle.fileHandleWithStandardInput
const output = $.NSFileHandle.fileHandleWithStandardOutput
const workspace = $.NSWorkspace.sharedWorkspace
const settings = 'com.apple.systempreferences'
let number = ${previous}
function value(row, key) { return ObjC.unwrap(row.objectForKey('kCGWindow' + key)) }
function rect(row) {
  const b = ObjC.deepUnwrap(row.objectForKey('kCGWindowBounds'))
  return {x:b.X, y:b.Y, width:b.Width, height:b.Height}
}
function dialog(owner) {
  return /^(SecurityAgent|authorizationhost|CoreAuthUI|LocalAuthentication|OpenAndSavePanelService|UserNotificationCenter|CoreServicesUIAgent)$/.test(owner)
}
function sample() {
  const front = ObjC.unwrap(workspace.frontmostApplication.bundleIdentifier) || ''
  const auth = /^com[.]apple[.](SecurityAgent|LocalAuthentication|CoreAuthUI|appkit[.]xpc[.]openAndSavePanelService)/i.test(front)
  const running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(settings)
  if (Number(running.count) === 0) return {visibility:number ? 'closed' : auth ? 'sheet' : 'unknown'}
  const pid = running.objectAtIndex(0).processIdentifier
  let main
  if (number) {
    const one = $.CGWindowListCopyWindowInfo(8, number)
    if (Number(one.count) === 0) return {visibility:'closed'}
    main = one.objectAtIndex(0)
    if (value(main,'OwnerPID') !== pid) return {visibility:'closed'}
  } else {
    const all = $.CGWindowListCopyWindowInfo(1, 0)
    for (let i=0; i<all.count; ++i) {
      const row = all.objectAtIndex(i)
      if (value(row,'OwnerPID') !== pid || value(row,'Layer') !== 0) continue
      const b = rect(row)
      if (b.width < 500 || b.height < 360) continue
      if (!main || b.width*b.height > rect(main).width*rect(main).height) main = row
    }
    if (!main) return {visibility:auth ? 'sheet' : !front || front === settings ? 'unknown' : 'hidden'}
    number = value(main,'Number')
  }
  const bounds = rect(main)
  const result = {bounds,number,visibility: auth ? 'sheet' : front === settings ? 'front' : 'unknown'}
  if (!value(main,'IsOnscreen') || (front && front !== settings && !auth)) {
    result.visibility='hidden'
    return result
  }
  const above = $.CGWindowListCopyWindowInfo(2, number)
  for (let i=0; i<above.count; ++i) {
    const row = above.objectAtIndex(i)
    if (!value(row,'IsOnscreen') || value(row,'Alpha') === 0) continue
    const b = rect(row)
    if (b.width<20 || b.height<20 || b.x>=bounds.x+bounds.width || b.y>=bounds.y+bounds.height ||
        b.x+b.width<=bounds.x || b.y+b.height<=bounds.y) continue
    if (value(row,'OwnerPID') === pid || dialog(value(row,'OwnerName'))) {
      if (!result.sheet && b.width>100 && b.height>60) {
        result.sheet=b
        result.visibility='sheet'
      }
    } else if (value(row,'Layer') === 0) {
      result.visibility='hidden'
      break
    }
  }
  return result
}
while (true) {
  const request = input.readDataOfLength(1)
  // NSUInteger comes through the bridge as a string, including "0" at EOF.
  if (Number(request.length) === 0) break
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.001))
  const result = sample()
  if (ObjC.unwrap($.NSString.alloc.initWithDataEncoding(request,$.NSUTF8StringEncoding)) === 'd') {
    result.released = (Number($.NSEvent.pressedMouseButtons) & 1) === 0
  }
  output.writeData($(JSON.stringify(result) + '\\n').dataUsingEncoding($.NSUTF8StringEncoding))
}
`

interface Worker {
  sample(dragging: boolean): void
  stop(): void
}

function launch(
  previous: number,
  reply: (snapshot: SettingsWindow) => void,
  fail: () => void,
): Worker {
  const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', watchScript(previous)], {
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines = createInterface({ input: child.stdout })
  child.once('error', fail)
  child.once('exit', fail)
  child.stdin.on('error', fail)
  lines.on('error', fail)
  lines.on('line', (line) => {
    let snapshot: SettingsWindow
    try {
      snapshot = JSON.parse(line) as SettingsWindow
    } catch {
      return fail()
    }
    reply(snapshot)
  })
  return {
    sample: (dragging) => child.stdin.write(dragging ? 'd' : '\n'),
    stop() {
      lines.close()
      child.stdin.end()
      child.kill()
    },
  }
}

export function superviseSettings(
  update: (snapshot: SettingsWindow) => void,
  dragging: () => boolean,
  start: typeof launch,
  schedule: (run: () => void, ms: number) => () => void,
): () => void {
  let closed = false
  let failures = 0
  let previous = 0
  let cancel: (() => void) | undefined
  let worker: Worker | undefined

  function begin(): void {
    if (closed) return
    let answered = false
    let ended = false
    function fail(): void {
      if (closed || ended) return
      ended = true
      cancel?.()
      worker?.stop()
      worker = undefined
      if (!answered) failures++
      update({ visibility: 'unknown', released: true })
      if (!closed && failures < 5) cancel = schedule(begin, 1000)
    }
    function sample(): void {
      if (closed || ended) return
      cancel = schedule(fail, answered ? 2500 : 10000)
      worker?.sample(dragging())
    }
    function reply(snapshot: SettingsWindow): void {
      if (closed || ended) return
      cancel?.()
      answered = true
      failures = 0
      // Reuse the window number so a close during a restart is still observable.
      if (snapshot.number && Number.isSafeInteger(snapshot.number)) previous = snapshot.number
      cancel = schedule(sample, 130)
      update(snapshot)
    }
    try {
      worker = start(previous, reply, fail)
      sample()
    } catch {
      fail()
    }
  }
  begin()
  return () => {
    if (closed) return
    closed = true
    cancel?.()
    worker?.stop()
  }
}

export function watchSettings(
  update: (snapshot: SettingsWindow) => void,
  dragging: () => boolean,
): () => void {
  return superviseSettings(update, dragging, launch, (run, ms) => {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  })
}
