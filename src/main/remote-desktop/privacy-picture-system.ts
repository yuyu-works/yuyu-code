import { app, BrowserWindow, dialog, nativeImage } from 'electron'
import { writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { remote as en } from '@shared/locales/en/settings.json'
import { remote as zh } from '@shared/locales/zh-CN/settings.json'
import { locale, t } from '../i18n'
import {
  convertMacPicture,
  PrivacyPictures,
  windowsPictureSize,
  pictureSize,
  LIMIT,
  TIMEOUT,
} from './privacy-picture'

async function loadThumbnail(path: string, edge: number): Promise<Electron.NativeImage> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const image = await Promise.race([
      nativeImage.createThumbnailFromPath(path, { width: edge, height: edge }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error()), TIMEOUT)
      }),
    ])
    if (image.isEmpty()) throw new Error()
    return image
  } finally {
    clearTimeout(timer)
  }
}

async function convertWindowsPicture(
  source: string,
  target: string,
  signal: AbortSignal,
): Promise<void> {
  const original = await pictureSize(source)
  signal.throwIfAborted()
  const image = await loadThumbnail(
    source,
    Math.min(LIMIT, Math.max(original.width, original.height)),
  )
  signal.throwIfAborted()
  const actual = image.getSize()
  const size = windowsPictureSize(original, actual)
  const fitted =
    size.width === actual.width && size.height === actual.height
      ? image
      : image.resize({ ...size, quality: 'best' })
  await writeFile(target, fitted.toJPEG(88), { flag: 'wx', signal })
}

const WIDTH = 224
const HEIGHT = 140
async function thumbnail(path: string): Promise<string> {
  const original = await pictureSize(path, true)
  const edge = Math.min(
    LIMIT,
    Math.ceil(
      Math.max(original.width, original.height) *
        Math.max(WIDTH / original.width, HEIGHT / original.height),
    ),
  )
  const image = await loadThumbnail(path, edge)
  const { width, height } = image.getSize()
  const scale = Math.min(width / WIDTH, height / HEIGHT)
  const w = Math.max(1, Math.round(WIDTH * scale))
  const h = Math.max(1, Math.round(HEIGHT * scale))
  const thumb = image
    .crop({ x: Math.floor((width - w) / 2), y: Math.floor((height - h) / 2), width: w, height: h })
    .resize({ width: WIDTH, height: HEIGHT, quality: 'best' })
  if (thumb.isEmpty()) throw new Error()
  return thumb.toDataURL()
}

const mac = process.platform === 'darwin'
const store = new PrivacyPictures(
  join(app.getPath('userData'), 'privacy-screen'),
  mac ? convertMacPicture : convertWindowsPicture,
  thumbnail,
)
app.once('will-quit', () => store.stop())

export function cleanPrivacyPictures() {
  return store.cleanup()
}

export function localPictures() {
  const extensions = ['png', 'jpg', 'jpeg', 'webp', ...(mac ? ['heic', 'heif', 'tiff'] : ['bmp'])]
  return {
    locale: locale(),
    hint: (locale() === 'zh-CN' ? zh : en).remoteDesktop.privacy.hint,
    current: () => store.current(),
    async choose(): Promise<string | null> {
      const options: Electron.OpenDialogOptions = {
        properties: ['openFile', 'dontAddToRecent'],
        filters: [{ name: t('dialogs.imagesFilter'), extensions }],
      }
      const window = BrowserWindow.getFocusedWindow()
      const { canceled, filePaths } = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options)
      const [source] = filePaths
      if (canceled || !source) return null
      if (!extensions.includes(extname(source).slice(1).toLowerCase()))
        throw new Error('Cannot open picture')
      return store.replace(source)
    },
  }
}
