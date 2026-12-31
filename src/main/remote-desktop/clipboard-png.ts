import { execFile } from 'node:child_process'
import { MAX_IMAGE_BYTES, imageInfo } from '@shared/remote-desktop-clip'
import { powerShellScriptArgs } from '@shared/windows-shell'
import { resolveWindowsPowerShellPath } from '../windows-locked-files'

// Image data travels only through pipes. Both fetching a promised format and
// converting its pixels can block, so neither runs in the Electron process.
function mac(convert: boolean) {
  const source = convert
    ? 'const data=$.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile'
    : `const board=$.NSPasteboard.generalPasteboard
       const png=board.dataForType($.NSPasteboardTypePNG)
       if(png && Number(png.length))return png
       const data=board.dataForType($.NSPasteboardTypeTIFF)`
  return `
ObjC.import('AppKit')
function image(){
  ${source}
  if(!data || !Number(data.length))return null
  const rep=$.NSBitmapImageRep.imageRepWithData(data)
  if(!rep || !Number(rep.pixelsWide))throw Error('Invalid image')
  if(Number(rep.pixelsWide)*Number(rep.pixelsHigh)>40000000)return $('!').dataUsingEncoding($.NSUTF8StringEncoding)
  return rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG,$.NSDictionary.dictionary)
}
const result=image()
if(result)$.NSFileHandle.fileHandleWithStandardOutput.writeData(result)
`
}

function windows(convert: boolean) {
  const source = convert
    ? `$inputBytes=New-Object System.IO.MemoryStream
       [Console]::OpenStandardInput().CopyTo($inputBytes)
       $inputBytes.Position=0
       $image=[System.Drawing.Image]::FromStream($inputBytes)`
    : `$clipboard=[System.Windows.Forms.Clipboard]
       $raw=$clipboard::GetData('PNG')
       if ($raw -is [System.IO.MemoryStream]) {
         $raw.WriteTo([Console]::OpenStandardOutput())
         exit 0
       }
       $image=$clipboard::GetImage()`
  return `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing,System.Windows.Forms
${source}
if ($null -eq $image) { exit 0 }
try {
  $out=[Console]::OpenStandardOutput()
  if ([long]$image.Width*$image.Height -gt 40000000) { $out.WriteByte(33); exit 0 }
  $png=New-Object System.IO.MemoryStream
  $image.Save($png,[System.Drawing.Imaging.ImageFormat]::Png)
  $png.Position=0
  $png.CopyTo($out)
} finally { $image.Dispose() }
`
}

function png(
  input?: Uint8Array,
  signal?: AbortSignal,
  maxBuffer = MAX_IMAGE_BYTES,
): Promise<Buffer | null | 'large'> {
  return new Promise((resolve, reject) => {
    const win = process.platform === 'win32'
    if (!win && process.platform !== 'darwin') return reject(new Error('No system image reader'))
    const child = execFile(
      win ? resolveWindowsPowerShellPath() : '/usr/bin/osascript',
      win
        ? ['-STA', ...powerShellScriptArgs(windows(!!input))]
        : ['-l', 'JavaScript', '-e', mac(!!input)],
      { encoding: 'buffer', windowsHide: true, signal, maxBuffer },
      (error, data) => {
        if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve('large')
        if (error) return reject(new Error('Could not process the clipboard image'))
        if (data.length === 1 && data[0] === 33) return resolve('large')
        resolve(data.length ? data : null)
      },
    )
    child.stdin?.on('error', () => reject(new Error('Image conversion interrupted')))
    child.stdin?.end(input)
  })
}

export function readSystemPng(): Promise<Uint8Array | null | 'large'> {
  return png()
}

// Linux viewers convert JPEGs in the renderer. Only the local PNG can exceed the wire limit.
function pngLimit({ width, height }: { width: number; height: number }): number {
  const pixels = width * height * 4
  return pixels + Math.ceil(pixels / 20) + 65536
}

export function localImage(
  bytes: Uint8Array,
  platform: NodeJS.Platform,
): ReturnType<typeof imageInfo> {
  if (bytes.length <= MAX_IMAGE_BYTES) return imageInfo(bytes)
  if (platform !== 'linux') return 'large'
  const png = imageInfo(bytes.subarray(0, 24))
  return png && png !== 'large' && png.mime === 'image/png' && bytes.length <= pngLimit(png)
    ? png
    : 'large'
}

export async function convertToPng(bytes: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
  const info = imageInfo(bytes)
  if (!info || info === 'large') throw new Error('Invalid clipboard image')
  const data = await png(bytes, signal, pngLimit(info))
  if (!data || data === 'large') throw new Error('Could not convert image')
  return data
}
