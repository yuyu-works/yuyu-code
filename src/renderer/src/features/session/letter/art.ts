// The envelope's drawings, made into bitmaps before anything moves: its layers are SVG with filters
// and patterns, which would be drawn again in every frame. They are made when a letter opens and
// let go with it, some 9 MB at twice the size.
import backUrl from '../../../assets/letter/back.svg?url&no-inline'
import flapUrl from '../../../assets/letter/flap.svg?url&no-inline'
import liningUrl from '../../../assets/letter/lining.svg?url&no-inline'
import pocketUrl from '../../../assets/letter/pocket.svg?url&no-inline'
import postUrl from '../../../assets/letter/post.png?url&no-inline'
import sealUrl from '../../../assets/letter/seal.svg?url&no-inline'

/** The envelope's size in the drawings and on the stage, and the seal's place on it. */
export const ENVELOPE = { width: 420, height: 270 }
export const SEAL = { size: 76, x: 210, y: 157 }
/** Bitmap pixels to one of the drawing's. */
const FINE = 2
const FINE_SEAL = 3
/** Between the pixels the pet holds and the envelope itself, on its way over. */
const COARSE = [
  [26, 17],
  [48, 31],
  [92, 59],
  [190, 122],
] as const
/** How the seal breaks, from its middle. */
const CRACK = [
  [-1, -50],
  [4, -30],
  [-4, -15],
  [6, -3],
  [-3, 12],
  [4, 25],
  [-1, 50],
] as const

export interface Art {
  back: HTMLCanvasElement
  pocket: HTMLCanvasElement
  flap: HTMLCanvasElement
  lining: HTMLCanvasElement
  /** The seal's halves, and the crack between them. */
  seal: [left: HTMLCanvasElement, right: HTMLCanvasElement, crack: HTMLCanvasElement]
  /** The whole envelope, from the pet's pixels to ever finer ones. */
  steps: HTMLCanvasElement[]
  whole: HTMLCanvasElement
  /** The paper's grain, as a `background-image`. */
  grain: string
}

const token = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim()

async function picture(url: string): Promise<HTMLImageElement> {
  const image = new Image()
  image.src = url
  await image.decode()
  return image
}

function sheet(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  return [canvas, context]
}

function bitmap(image: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const [canvas, context] = sheet(width, height)
  context.drawImage(image, 0, 0, width, height)
  return canvas
}

/** The seal cut along its crack: what is left of it, or right. */
function half(seal: HTMLImageElement, side: -1 | 1): HTMLCanvasElement {
  const size = SEAL.size * FINE_SEAL
  const [canvas, context] = sheet(size, size)
  context.setTransform(FINE_SEAL, 0, 0, FINE_SEAL, size / 2, size / 2)
  context.beginPath()
  context.moveTo(50 * side, -50)
  for (const [x, y] of CRACK) context.lineTo(x, y)
  context.lineTo(50 * side, 50)
  context.clip()
  context.drawImage(seal, -SEAL.size / 2, -SEAL.size / 2, SEAL.size, SEAL.size)
  return canvas
}

function crackLine(): HTMLCanvasElement {
  const size = SEAL.size * FINE_SEAL
  const [canvas, context] = sheet(size, size)
  context.setTransform(FINE_SEAL, 0, 0, FINE_SEAL, size / 2, size / 2)
  context.strokeStyle = token('--letter-wax-crack')
  context.lineWidth = 1.8
  context.beginPath()
  for (const [x, y] of CRACK) context.lineTo(x, y)
  context.stroke()
  return canvas
}

function grain(): string {
  const [canvas, context] = sheet(160, 160)
  const dots = context.createImageData(160, 160)
  for (let at = 3; at < dots.data.length; at += 4) dots.data[at] = Math.random() ** 2 * 26
  context.putImageData(dots, 0, 0)
  context.globalCompositeOperation = 'source-in'
  context.fillStyle = token('--letter-grain')
  context.fillRect(0, 0, 160, 160)
  return `url("${canvas.toDataURL()}")`
}

async function draw(): Promise<Art> {
  const [back, pocket, flap, lining, seal, post] = await Promise.all(
    [backUrl, pocketUrl, flapUrl, liningUrl, sealUrl, postUrl].map(picture),
  )
  const { width, height } = ENVELOPE
  const layer = (image: HTMLImageElement) => bitmap(image, width * FINE, height * FINE)
  const layers = {
    back: layer(back!),
    pocket: layer(pocket!),
    flap: layer(flap!),
    lining: layer(lining!),
  }
  const [whole, context] = sheet(width, height)
  whole.style.imageRendering = 'auto'
  for (const part of [layers.back, layers.pocket, layers.flap]) {
    context.drawImage(part, 0, 0, width, height)
  }
  const { size, x, y } = SEAL
  context.drawImage(seal!, x - size / 2, y - size / 2, size, size)
  return {
    ...layers,
    whole,
    seal: [half(seal!, -1), half(seal!, 1), crackLine()],
    steps: [
      bitmap(post!, post!.naturalWidth, post!.naturalHeight),
      ...COARSE.map(([w, h]) => bitmap(whole, w, h)),
    ],
    grain: grain(),
  }
}

let made: Promise<Art> | null = null

/** The drawings, made once for the letter that is about to open. */
export function readyArt(): Promise<Art> {
  made ??= draw().catch((error: unknown) => {
    made = null
    throw error
  })
  return made
}

export function dropArt(): void {
  made = null
}
