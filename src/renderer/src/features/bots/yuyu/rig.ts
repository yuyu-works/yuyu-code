// Where things sit on each preset's figure, in its 512 grid. The boxes were measured once from the
// outlines in monsters.json and the plush outlines below, so nothing is measured at run time.
import type { BotAvatarPreset } from '@shared/bots'

/** x, y, width, height. */
export type Box = readonly [number, number, number, number]

/** A light patch on the body, clipped to it: a shape and how far it is tinted toward white. */
export type Patch =
  | { ellipse: readonly [cx: number, cy: number, rx: number, ry: number]; tint: number }
  | { circle: readonly [cx: number, cy: number, r: number]; tint: number }
  | { rect: readonly [x: number, y: number, w: number, h: number]; tint: number }
  | { path: string; tint: 'paper' }

export interface GeoRig {
  /** Shoulders [left x, left y, right x, right y]; none where the arms are part of the body. */
  shoulders: readonly [number, number, number, number] | null
  /** Feet [left x, right x, y, radius]. */
  feet: readonly [number, number, number, number] | null
  /** Where a hat sits [x, y, width, tilt]. */
  hat: readonly [number, number, number, number]
  /** Headphones [center x, ear y, half width, top y]. */
  phones: readonly [number, number, number, number]
  /** A bow tie [x, y, width]. */
  neck: readonly [number, number, number]
  /** A laptop [center x, top, width]. */
  laptop: readonly [number, number, number]
  /** Where a speech bubble or a "z" floats. */
  pop: readonly [number, number]
  armWidth?: number
  patches?: readonly Patch[]
  extras?: 'cactus' | 'cheeks'
  body: Box
  mouth: Box | null
  pupils: readonly Box[]
}

const SNOW = 'M0 0H512V136Q478 160 446 140T382 146T318 140T254 150T190 140T126 146T62 140T0 150Z'

export const GEO_RIG: Record<BotAvatarPreset, GeoRig> = {
  fox: {
    shoulders: [98, 330, 414, 330],
    feet: [186, 326, 452, 54],
    hat: [246, 72, 161, -8],
    phones: [256, 250, 216, 34],
    neck: [262, 436, 135],
    laptop: [262, 392, 196],
    pop: [440, 70],
    patches: [{ ellipse: [212, 384, 134, 76], tint: 0.42 }],
    body: [48.5, 48, 414.6, 416],
    mouth: [153, 319.2, 110.1, 68.6],
    pupils: [[283.3, 93, 121.4, 121]],
  },
  penguin: {
    shoulders: [100, 330, 408, 330],
    feet: [192, 320, 458, 52],
    hat: [234, 94, 151, -10],
    phones: [250, 205, 140, 62],
    neck: [245, 398, 125],
    laptop: [254, 384, 196],
    pop: [444, 96],
    patches: [{ ellipse: [254, 410, 120, 74], tint: 0.66 }],
    body: [66.5, 22, 377, 446],
    mouth: [223.1, 309.7, 44.1, 55.1],
    pupils: [
      [134.5, 167, 57, 83],
      [240.5, 168, 57, 83],
    ],
  },
  turtle: {
    shoulders: null,
    feet: [212, 304, 462, 44],
    hat: [258, 92, 146, 0],
    phones: [258, 132, 106, 62],
    neck: [258, 412, 120],
    laptop: [258, 388, 180],
    pop: [424, 76],
    extras: 'cactus',
    body: [40.5, 42.5, 432, 422.5],
    mouth: [242.2, 333.6, 29.9, 44.1],
    pupils: [
      [192.5, 239, 51, 51],
      [271, 239, 51, 51],
    ],
  },
  bear: {
    shoulders: [84, 335, 424, 335],
    feet: [182, 330, 426, 52],
    hat: [256, 88, 146, 0],
    phones: [260, 236, 208, 56],
    neck: [256, 438, 125],
    laptop: [256, 392, 190],
    pop: [446, 84],
    extras: 'cheeks',
    body: [45.2, 59.1, 419.9, 380.5],
    mouth: [165.3, 290.5, 178.9, 110.6],
    pupils: [
      [167, 154, 62, 57],
      [284.5, 154, 62, 57],
    ],
  },
  bat: {
    shoulders: [100, 335, 412, 335],
    feet: [180, 332, 446, 54],
    hat: [256, 170, 151, 0],
    phones: [256, 262, 194, 140],
    neck: [256, 452, 125],
    laptop: [256, 398, 200],
    pop: [470, 136],
    patches: [{ rect: [0, 0, 512, 118], tint: 0.42 }],
    body: [47.5, 42.9, 417.2, 404.6],
    mouth: [182.8, 354.5, 147.4, 64.5],
    pupils: [
      [178, 238, 68, 70],
      [332, 215.5, 69, 69],
    ],
  },
  lamb: {
    shoulders: [80, 385, 434, 385],
    feet: [176, 336, 452, 56],
    hat: [256, 80, 112, 0],
    phones: [256, 300, 186, 24],
    neck: [256, 430, 135],
    laptop: [256, 398, 210],
    pop: [430, 124],
    patches: [{ path: SNOW, tint: 'paper' }],
    body: [26.9, 37.7, 458.7, 412.8],
    mouth: null,
    pupils: [
      [142.5, 280.5, 81, 81],
      [292, 280.5, 81, 81],
    ],
  },
  owl: {
    shoulders: [100, 300, 412, 300],
    feet: [202, 310, 452, 48],
    hat: [256, 78, 146, 0],
    phones: [256, 254, 220, 38],
    neck: [256, 394, 125],
    laptop: [256, 372, 190],
    pop: [452, 84],
    patches: [{ circle: [256, 254, 140], tint: 0.4 }],
    body: [45.6, 48.2, 420.6, 414.6],
    mouth: null,
    pupils: [[205.5, 272.5, 101, 99]],
  },
  snail: {
    shoulders: [142, 300, 358, 300],
    feet: null,
    hat: [182, 54, 104, -10],
    phones: [246, 232, 142, 150],
    neck: [250, 386, 120],
    laptop: [236, 362, 170],
    pop: [462, 92],
    patches: [
      { circle: [318, 404, 26], tint: 0.36 },
      { circle: [196, 446, 17], tint: 0.36 },
      { circle: [364, 330, 15], tint: 0.36 },
    ],
    body: [108.6, 26, 304.8, 459.2],
    mouth: [165.2, 242, 168.9, 103.3],
    pupils: [
      [178, 69.5, 53, 53],
      [297.5, 86.5, 50, 51],
    ],
  },
  elephant: {
    shoulders: [62, 300, 450, 300],
    feet: [150, 362, 390, 52],
    hat: [256, 142, 161, 0],
    phones: [256, 255, 240, 110],
    neck: [256, 352, 120],
    laptop: [256, 326, 220],
    pop: [470, 84],
    armWidth: 40,
    patches: [{ rect: [0, 0, 512, 170], tint: 0.28 }],
    body: [27, 121, 457.1, 268],
    mouth: null,
    pupils: [
      [114.5, 224.5, 60, 60],
      [252, 224, 60, 60],
      [386, 224, 60, 60],
    ],
  },
  rabbit: {
    shoulders: [86, 365, 426, 365],
    feet: [182, 330, 454, 54],
    hat: [334, 62, 117, 14],
    phones: [256, 300, 222, 178],
    neck: [260, 432, 130],
    laptop: [258, 384, 200],
    pop: [462, 96],
    patches: [
      { ellipse: [176, 138, 30, 68], tint: 0.5 },
      { ellipse: [334, 138, 30, 68], tint: 0.5 },
    ],
    body: [48.5, 40.5, 416, 412],
    mouth: [208.7, 356.8, 102.6, 39.7],
    pupils: [
      [196, 231, 66, 72],
      [349, 228.5, 66, 72],
    ],
  },
  lion: {
    shoulders: [118, 335, 398, 335],
    feet: [200, 316, 430, 48],
    hat: [262, 106, 146, 6],
    phones: [250, 240, 198, 76],
    neck: [258, 392, 120],
    laptop: [256, 362, 180],
    pop: [452, 74],
    patches: [{ circle: [258, 268, 152], tint: 0.34 }],
    body: [31.8, 54.5, 444.8, 404.5],
    mouth: [239, 300.2, 42.1, 53.4],
    pupils: [
      [193.6, 174.9, 47.9, 59.3],
      [279.6, 174.3, 47.8, 58.4],
    ],
  },
  whale: {
    shoulders: [96, 335, 412, 335],
    feet: [196, 318, 456, 52],
    hat: [236, 110, 146, -24],
    phones: [252, 252, 192, 72],
    neck: [250, 452, 117],
    laptop: [250, 392, 190],
    pop: [478, 140],
    patches: [{ ellipse: [256, 480, 176, 72], tint: 0.5 }],
    body: [62, 34.5, 382, 428.5],
    mouth: [167.7, 318.2, 147.3, 104.8],
    pupils: [
      [122, 187.5, 65, 67],
      [268, 206.5, 65, 66],
    ],
  },
}

export interface PlushShape {
  d: string
  /** The eyes' center and the gap between them. */
  face: readonly [number, number, number]
  box: Box
}

/** The plush set's twelve characters, each in a preset's slot. */
export const PLUSH: Record<BotAvatarPreset, PlushShape> = {
  bat: {
    d: 'M112 252C112 152 178 94 256 94S400 152 400 252V398C400 424 380 434 360 420C344 409 326 410 312 424C296 440 274 442 256 426C238 442 216 440 200 424C186 410 168 409 152 420C132 434 112 424 112 398Z',
    face: [256, 240, 70],
    box: [112, 94, 288, 343],
  },
  lamb: {
    d: 'M150 122C210 110 302 110 362 122C398 128 406 152 408 184C414 232 414 284 408 332C406 364 398 388 362 394C302 406 210 406 150 394C114 388 106 364 104 332C98 284 98 232 104 184C106 152 114 128 150 122Z',
    face: [256, 258, 74],
    box: [99.5, 113, 313, 290],
  },
  owl: {
    d: 'M222 118C238 90 274 90 290 118L418 346C434 376 416 414 380 414H132C96 414 78 376 94 346Z',
    face: [256, 326, 60],
    box: [88.1, 97, 335.8, 317],
  },
  lion: {
    d: 'M160.6 137.5Q178 106 214 106L298 106Q334 106 351.4 137.5L400.6 226.5Q418 258 400.6 289.5L351.4 378.5Q334 410 298 410L214 410Q178 410 160.6 378.5L111.4 289.5Q94 258 111.4 226.5Z',
    face: [256, 262, 70],
    box: [102.7, 106, 306.6, 304],
  },
  penguin: {
    d: 'M94 262A162 162 0 1 0 418 262A162 162 0 1 0 94 262Z',
    face: [256, 266, 70],
    box: [94, 100, 324, 324],
  },
  bear: {
    d: 'M146 384C100 384 72 350 78 310C84 272 116 252 148 256C146 200 192 162 246 168C278 132 340 130 374 170C418 172 448 210 440 254C472 268 484 308 468 340C454 368 426 384 394 384Z',
    face: [266, 290, 68],
    box: [77.2, 140.5, 397.9, 243.5],
  },
  turtle: {
    d: 'M118 258C118 164 180 102 256 102S394 164 394 258V320C394 338 410 344 422 356C436 372 426 392 406 390C392 389 384 380 374 386C368 406 350 416 334 408C320 400 316 390 304 396C298 414 278 424 256 424S214 414 208 396C196 390 192 400 178 408C162 416 144 406 138 386C128 380 120 389 106 390C86 392 76 372 90 356C102 344 118 338 118 320Z',
    face: [256, 246, 68],
    box: [83.5, 102, 345.1, 322],
  },
  snail: {
    d: 'M256 84C292 140 398 226 398 314C398 390 334 440 256 440S114 390 114 314C114 226 220 140 256 84Z',
    face: [256, 334, 64],
    box: [114, 84, 284, 356],
  },
  rabbit: {
    d: 'M104 296C104 188 170 116 256 116S408 188 408 296C408 316 400 330 386 334C388 354 372 366 354 358C348 378 324 384 310 368C302 388 276 392 262 374C254 392 228 390 220 372C206 386 182 382 176 362C158 370 142 358 144 338C116 334 104 316 104 296Z',
    face: [256, 254, 72],
    box: [104, 116, 304, 270.5],
  },
  fox: {
    d: 'M136 214C156 144 248 108 330 122C404 136 436 202 424 274C412 348 352 408 270 414C188 420 118 376 106 306C100 268 122 240 136 214Z',
    face: [268, 266, 72],
    box: [105, 119, 321.5, 295.5],
  },
  elephant: {
    d: 'M217.8 112.2Q256 74 294.2 112.2L399.8 217.8Q438 256 399.8 294.2L294.2 399.8Q256 438 217.8 399.8L112.2 294.2Q74 256 112.2 217.8Z',
    face: [256, 266, 62],
    box: [93.1, 93.1, 325.8, 325.8],
  },
  whale: {
    d: 'M174 180H338C386 180 424 218 424 266S386 352 338 352H174C126 352 88 314 88 266S126 180 174 180Z',
    face: [256, 266, 72],
    box: [88, 180, 336, 172],
  },
}
