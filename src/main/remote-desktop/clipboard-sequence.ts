import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { powerShellScriptArgs } from '@shared/windows-shell'
import { resolveWindowsPowerShellPath } from '../windows-locked-files'

// Electron has no change number. One byte requests only metadata, never clipboard contents.
// Keep the reader warm across the four input probes, and exit on EOF from the app.
const mac = String.raw`
ObjC.import('AppKit')
const input=$.NSFileHandle.fileHandleWithStandardInput
const output=$.NSFileHandle.fileHandleWithStandardOutput
const board=$.NSPasteboard.generalPasteboard
while(Number(input.readDataOfLength(1).length)){
  output.writeData($(String(board.changeCount)+'\n').dataUsingEncoding($.NSUTF8StringEncoding))
}
`
const windows = String.raw`
$ErrorActionPreference='Stop'
Add-Type -Namespace Desktop -Name Board -MemberDefinition '
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  public static extern uint GetClipboardSequenceNumber();'
$inputStream=[Console]::OpenStandardInput()
while ($inputStream.ReadByte() -ge 0) {
  [Console]::WriteLine([Desktop.Board]::GetClipboardSequenceNumber())
}
`

let read: (() => Promise<number | null>) | undefined
function start() {
  const win = process.platform === 'win32'
  const child = spawn(
    win ? resolveWindowsPowerShellPath() : '/usr/bin/osascript',
    win ? powerShellScriptArgs(windows) : ['-l', 'JavaScript', '-e', mac],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
  )
  const waiting: ((n: number | null) => void)[] = []
  const ask = () =>
    new Promise<number | null>((resolve) => {
      const deadline = setTimeout(() => {
        stop()
        child.kill()
      }, 500)
      waiting.push((value) => {
        clearTimeout(deadline)
        resolve(value)
      })
      child.stdin.write('?')
    })
  const stop = () => {
    if (read === ask) read = undefined
    for (const done of waiting.splice(0)) done(null)
  }
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    const value = Number(line)
    waiting.shift()?.(line && Number.isSafeInteger(value) && value >= (win ? 1 : 0) ? value : null)
  })
  child.once('close', stop)
  child.once('error', stop)
  child.stdin.on('error', () => {
    stop()
    child.kill()
  })
  return ask
}

export async function clipboardSequence(): Promise<number | null> {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return null
  return (read ??= start())()
}
