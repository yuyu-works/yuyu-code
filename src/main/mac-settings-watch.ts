import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Bounds, SettingsVisibility } from './mac-permission-flow'

export interface SettingsWindow {
  visibility: SettingsVisibility
  bounds?: Bounds
  sheet?: Bounds
  released?: boolean
}

// Only geometry, window numbers and owners. A window title would require Screen Recording.
// Read one byte per sample: EOF also shuts the child down if the parent goes away unexpectedly.
const WATCH = `
ObjC.import('AppKit')
ObjC.import('CoreGraphics')
ObjC.bindFunction('CGWindowListCopyWindowInfo', ['id', ['unsigned int', 'unsigned int']])
const input = $.NSFileHandle.fileHandleWithStandardInput
const output = $.NSFileHandle.fileHandleWithStandardOutput
const workspace = $.NSWorkspace.sharedWorkspace
const settings = 'com.apple.systempreferences'
let number = 0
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
    if (!main) return {visibility:auth ? 'sheet' : front === settings ? 'unknown' : 'hidden'}
    number = value(main,'Number')
  }
  const bounds = rect(main)
  const result = {bounds,visibility: auth ? 'sheet' : 'front'}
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

export function watchSettings(
  update: (snapshot: SettingsWindow) => void,
  dragging: () => boolean,
): () => void {
  const child = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', WATCH], {
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines = createInterface({ input: child.stdout })
  let done = false
  let pending = 0
  const timer = setInterval(() => {
    if (pending && Date.now() - pending > 2500) return fail()
    if (pending) return
    pending = Date.now()
    child.stdin.write(dragging() ? 'd' : '\n')
  }, 130)
  function stop(): void {
    if (done) return
    done = true
    clearInterval(timer)
    lines.close()
    child.stdin.end()
    child.kill()
  }
  function fail(): void {
    if (done) return
    stop()
    update({ visibility: 'unknown' })
  }
  child.once('error', fail)
  child.once('exit', fail)
  child.stdin.on('error', fail)
  lines.on('line', (line) => {
    if (done) return
    pending = 0
    try {
      update(JSON.parse(line) as SettingsWindow)
    } catch {
      fail()
    }
  })
  return stop
}
