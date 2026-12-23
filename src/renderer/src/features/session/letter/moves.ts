// How the letter moves: over from the pet, out of its envelope, unfolded, and back to where it
// belongs. It moves the parts letter-stage.tsx lays out, by their names, and knows nothing of what
// the letter says. Every move is a transform or an opacity.
import { ENVELOPE, type Art } from './art'
import type { Sparks } from './sparks'

const OUT = 'cubic-bezier(0.16, 1, 0.3, 1)'
const IN_OUT = 'cubic-bezier(0.65, 0, 0.35, 1)'
const AWAY = 'cubic-bezier(0.5, 0, 0.8, 0.4)'
const FALL = 'cubic-bezier(0.4, 0, 0.9, 0.6)'
/** How much faster it goes once its user has clicked again. */
const HURRY = 4

/** How far the envelope sits above the middle of the window. */
const RAISED = 15
/** What the letter leaves free above and below, with room for the pet on its edge. */
const MARGIN = 48
/** It gets no smaller than this in a low window, and scrolls instead. */
const LEAST = 0.8
/** Its place in the envelope, from the envelope's top. */
const TUCKED = 12
/** How far off the flap and the letter's fold turn. */
const FLAP_FAR = 1300
const FOLD_FAR = 1500

/** How the letter lies on the stage, in the scene's own pixels; `scale` is the scene's. */
interface Fit {
  scale: number
  tucked: number
  drawn: number
  /** Where its top is: pulled out of the envelope, folded in the middle, and unfolded. */
  out: number
  folded: number
  unfolded: number
}

export interface Moves {
  /** Fits the stage to the window, at first and whenever either changes. */
  fit(): void
  /** The envelope flies over from the pet, from its pixels into the real one. */
  come(art: Art, from: DOMRect): Promise<void>
  /** Breaks the seal, opens the flap, and pulls the letter out and open. */
  unseal(): Promise<void>
  /** An unsealed letter comes up by itself. */
  arrive(from: DOMRect | null): Promise<void>
  /** Light runs over the ticket. */
  shine(): void
  /** The ticket is stamped, with fireworks. */
  stamp(): Promise<void>
  /** Back to where it belongs, or out of sight. */
  leave(to: DOMRect | null): Promise<void>
  hurry(): void
  stop(): void
}

const middle = ({ left, top, width, height }: DOMRect) => ({
  x: left + width / 2,
  y: top + height / 2,
})
const lying = (y: number, scale: number): Keyframe => ({
  transform: `translateY(${y}px) scale(${scale})`,
})

/** The moves of the stage in `root`. A letter that goes meanwhile ends whatever is under way. */
export function createMoves(root: HTMLElement, sparks: Sparks): Moves {
  const gone = new Error('The letter went away')
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let rate = 1
  let over = false
  let fit: Fit = { scale: 1, tucked: 1, drawn: 1, out: 0, folded: 0, unfolded: 0 }

  const part = (name: string): HTMLElement | null => root.querySelector(`[data-part='${name}']`)
  const move = (
    element: Element | null,
    frames: Keyframe[],
    options: KeyframeAnimationOptions,
  ): Promise<void> => {
    if (!element || over) return Promise.resolve()
    const animation = element.animate(frames, { fill: 'forwards', ...options })
    animation.playbackRate = rate
    return animation.finished.then(
      () => {},
      () => {},
    )
  }
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      run()
    }, ms / rate)
    timers.add(timer)
  }
  const pause = (ms: number) => new Promise<void>((done) => later(ms, done))
  /** Waits for a move, and goes no further once the letter has gone. */
  const after = async (step: Promise<unknown>) => {
    await step
    if (over) throw gone
  }
  const play = async (steps: () => Promise<void>) => {
    try {
      await steps()
    } catch (error) {
      if (error !== gone) throw error
    }
  }
  const settle = (element: HTMLElement | null, style: Partial<CSSStyleDeclaration>) => {
    if (!element) return
    Object.assign(element.style, style)
    for (const animation of element.getAnimations()) animation.cancel()
  }
  /** Turns an element about its top edge, and shows its other side half-way. */
  const turn = async (
    element: HTMLElement | null,
    [from, to]: [number, number],
    duration: number,
    far: number,
    halfway: () => void,
  ) => {
    const at = (degrees: number): Keyframe => ({
      transform: `perspective(${far}px) rotateX(${degrees}deg)`,
    })
    const half = (from + to) / 2
    await after(
      move(element, [at(from), at(half)], {
        duration: duration * 0.46,
        easing: 'cubic-bezier(0.5, 0, 0.85, 0.55)',
      }),
    )
    halfway()
    await after(
      move(element, [at(half), at(to)], {
        duration: duration * 0.54,
        easing: 'cubic-bezier(0.15, 0.45, 0.35, 1)',
      }),
    )
  }

  const measure = () => {
    const { clientWidth: width, clientHeight: height } = root
    const scene = part('scene')
    const letter = part('letter')
    const sheet = part('sheet')
    if (!scene || !letter || !sheet) return
    const scale = Math.min(1, (width - 40) / ENVELOPE.width, (height - 150) / 330)
    scene.style.transform = `scale(${scale})`
    const hint = part('hint')
    if (hint) hint.style.top = `calc(50% + ${Math.round(140 * scale) + 24}px)`
    const wide = sheet.offsetWidth
    const high = sheet.offsetHeight
    letter.style.marginLeft = `${-wide / 2}px`
    const tucked = Math.min(384 / wide, 246 / (high / 2))
    const room = height - 2 * MARGIN
    const shown = Math.min(1, Math.max(LEAST, room / high))
    // From the window's pixels to the scene's, which are scaled about its own middle.
    const down = (y: number) => (y - (height / 2 - RAISED)) / scale + ENVELOPE.height / 2
    const long = shown * high > room
    const top = long ? MARGIN + 8 : (height - shown * high) / 2 + 20
    fit = {
      scale,
      tucked,
      drawn: shown / scale,
      out: TUCKED - (high / 2) * tucked * 0.93,
      folded: down((height - (shown * high) / 2) / 2),
      unfolded: down(top),
    }
    const end = part('end')
    if (end) end.style.top = long ? `${top + shown * high + MARGIN / 2}px` : '0'
  }
  /** Leaves the unfolded letter in its place without an animation, so that it can be fitted. */
  const rest = () =>
    settle(part('letter'), lying(fit.unfolded, fit.drawn) as Partial<CSSStyleDeclaration>)

  /** The envelope on its way: each way at its own pace, which makes an arc of it. */
  const fly = async (art: Art, from: DOMRect) => {
    const flight = part('flight')
    const scene = part('scene')
    const shown = [part('tilt'), part('shadow')]
    if (!flight || !scene) return
    const stage = root.getBoundingClientRect()
    const to = scene.getBoundingClientRect()
    const start = middle(from)
    const end = middle(to)
    const [x, y] = [start.x - end.x, start.y - end.y]
    const small = from.width / to.width
    const duration = 1180
    const across = document.createElement('div')
    const upright = document.createElement('div')
    const sized = document.createElement('div')
    across.style.cssText = `left:${to.left - stage.left}px;top:${to.top - stage.top}px;width:${to.width}px;height:${to.height}px`
    across.append(upright)
    upright.append(sized)
    sized.append(...art.steps)
    art.steps.forEach((step, n) => step.toggleAttribute('data-on', n === 0))
    flight.replaceChildren(across)

    void move(across, [{ transform: `translateX(${x}px)` }, { transform: 'none' }], {
      duration,
      easing: 'cubic-bezier(0.5, 0, 0.2, 1)',
      fill: 'both',
    })
    void move(
      upright,
      [
        { transform: `translateY(${y}px)` },
        {
          transform: `translateY(${y - 46}px)`,
          offset: 0.22,
          easing: 'cubic-bezier(0.5, 0, 0.15, 1)',
        },
        { transform: 'none' },
      ],
      { duration, easing: 'cubic-bezier(0.2, 0.8, 0.4, 1)', fill: 'both' },
    )
    const flying = sized.animate(
      [
        { transform: `scale(${small}) rotate(0deg)` },
        { transform: `scale(${small * 1.35}) rotate(-9deg)`, offset: 0.2 },
        { transform: 'scale(1.035) rotate(1.2deg)', offset: 0.86 },
        { transform: 'none' },
      ],
      { duration, easing: 'cubic-bezier(0.5, 0, 0.25, 1)', fill: 'both' },
    )
    flying.playbackRate = rate

    // When each finer picture takes over, and then the envelope itself.
    const cues = [470, 610, 740, 860]
    const landing = 960
    let seen = 0
    let landed = false
    await after(
      new Promise<void>((done) => {
        const step = () => {
          const now = Number(flying.currentTime ?? duration)
          while (seen < cues.length && now >= cues[seen]!) {
            seen += 1
            art.steps[seen]?.toggleAttribute('data-on', true)
            sparks.dust(end.x - stage.left, end.y - stage.top, 8, 1.1)
          }
          if (!landed && now >= landing) {
            landed = true
            for (const element of shown) {
              void move(element, [{ opacity: 0 }, { opacity: 1 }], { duration: 200 })
            }
          }
          if (over || flying.playState !== 'running') done()
          else requestAnimationFrame(step)
        }
        step()
      }),
    )
    flight.replaceChildren()
  }

  const open = async () => {
    const seal = part('seal')
    const letter = part('letter')
    if (!seal || !letter) return
    const [left, right, crack] = [...seal.querySelectorAll('canvas')]
    const stage = root.getBoundingClientRect()
    const spot = middle(seal.getBoundingClientRect())
    void move(part('hint'), [{ opacity: 1 }, { opacity: 0 }], { duration: 160 })
    await after(
      move(
        seal,
        [{ transform: 'scale(1)' }, { transform: 'scale(0.9)' }, { transform: 'scale(1.03)' }],
        { duration: 230 },
      ),
    )
    void move(crack ?? null, [{ opacity: 0 }, { opacity: 1 }], { duration: 60 })
    await after(pause(150))
    sparks.crumbs(spot.x - stage.left, spot.y - stage.top)
    void move(crack ?? null, [{ opacity: 1 }, { opacity: 0 }], { duration: 40 })
    seal.toggleAttribute('data-broken', true)
    const drop = (x: number, y: number, tilt: number): Keyframe[] => [
      { transform: 'none', opacity: 1 },
      {
        transform: `translate(${Math.sign(x) * 15}px, -9px) rotate(${tilt / 5}deg)`,
        opacity: 1,
        offset: 0.28,
      },
      { transform: `translate(${x}px, ${y}px) rotate(${tilt}deg)`, opacity: 0 },
    ]
    void move(left ?? null, drop(-34, 110, -64), { duration: 720, easing: FALL })
    void move(right ?? null, drop(38, 120, 58), { duration: 760, easing: FALL })
    await after(pause(190))

    part('sheen')?.toggleAttribute('data-off', true)
    void move(part('flip'), [{ transform: 'rotateX(180deg)' }, { transform: 'rotateX(180deg)' }], {
      duration: 1,
    })
    letter.style.transform = lying(TUCKED, fit.tucked).transform as string
    letter.toggleAttribute('data-out', true)
    const flap = part('flap')
    await turn(flap, [0, 180], 820, FLAP_FAR, () => flap?.toggleAttribute('data-open', true))
    seal.style.visibility = 'hidden'

    await after(
      move(letter, [lying(TUCKED, fit.tucked), lying(fit.out, fit.tucked)], {
        duration: 760,
        easing: 'cubic-bezier(0.3, 0, 0.1, 1)',
      }),
    )
    for (const name of ['back', 'pocket', 'shadow']) {
      void move(
        part(name),
        [
          { transform: 'none', opacity: 1 },
          { transform: 'translateY(150px)', opacity: 0 },
        ],
        { duration: 560, easing: AWAY },
      )
    }
    const opened = `perspective(${FLAP_FAR}px) rotateX(180deg)`
    void move(
      flap,
      [
        { transform: opened, opacity: 1 },
        { transform: `translateY(150px) ${opened}`, opacity: 0 },
      ],
      { duration: 560, easing: AWAY },
    )
    await after(
      move(letter, [lying(fit.out, fit.tucked), lying(fit.folded, fit.drawn)], {
        duration: 700,
        easing: IN_OUT,
      }),
    )
    await after(pause(160))

    const unfolding = 900
    void move(part('shade'), [{ opacity: 0 }, { opacity: 0.2, offset: 0.5 }, { opacity: 0 }], {
      duration: unfolding,
    })
    void move(letter, [lying(fit.folded, fit.drawn), lying(fit.unfolded, fit.drawn)], {
      duration: unfolding,
      easing: IN_OUT,
    })
    const flip = part('flip')
    await turn(flip, [180, 0], unfolding, FOLD_FAR, () => flip?.toggleAttribute('data-over', true))
    rest()
  }

  return {
    fit() {
      sparks.resize()
      measure()
      if (part('letter')?.hasAttribute('data-rest')) rest()
    },
    come: (art, from) =>
      play(async () => {
        sparks.drift(true)
        void move(part('sky'), [{ opacity: 0 }, { opacity: 1 }], {
          duration: 620,
          easing: 'ease-out',
        })
        await fly(art, from)
        void move(
          part('hint'),
          [
            { opacity: 0, transform: 'translateY(6px)' },
            { opacity: 1, transform: 'none' },
          ],
          { duration: 500, delay: 260, easing: OUT },
        )
      }),
    async unseal() {
      await play(open)
      rate = 1
    },
    arrive: (from) =>
      play(async () => {
        sparks.drift(true)
        void move(part('sky'), [{ opacity: 0 }, { opacity: 1 }], {
          duration: 420,
          easing: 'ease-out',
        })
        const scene = part('scene')
        const sheet = part('sheet')
        if (!scene || !sheet) return
        const to = middle(sheet.getBoundingClientRect())
        const start = from ? middle(from) : { x: to.x, y: to.y + 28 }
        const small = from ? 0.05 : 0.96
        await after(
          move(
            scene,
            [
              {
                transform: `translate(${start.x - to.x}px, ${start.y - to.y}px) scale(${fit.scale * small})`,
                opacity: 0,
              },
              { transform: `scale(${fit.scale})`, opacity: 1 },
            ],
            { duration: from ? 620 : 420, easing: OUT },
          ),
        )
        settle(scene, { transform: `scale(${fit.scale})` })
      }),
    shine() {
      void move(
        part('sweep'),
        [
          { transform: 'skewX(-20deg) translateX(0)', opacity: 0 },
          { opacity: 0.9, offset: 0.3 },
          { transform: 'skewX(-20deg) translateX(480%)', opacity: 0 },
        ],
        { duration: 1150, delay: 160, easing: 'ease-in-out' },
      )
    },
    stamp: () =>
      play(async () => {
        const ticket = part('ticket')
        await after(
          move(
            part('stamp'),
            [
              { opacity: 0, transform: 'rotate(-30deg) scale(2.6)' },
              { opacity: 1, transform: 'rotate(-14deg) scale(1)' },
            ],
            { duration: 230, easing: 'cubic-bezier(0.6, 0, 0.9, 0.4)' },
          ),
        )
        if (!ticket) return
        void move(
          ticket,
          [
            { transform: 'none' },
            { transform: 'translateY(4px) rotate(-0.5deg)' },
            { transform: 'none' },
          ],
          { duration: 260, easing: 'ease-out', fill: 'none' },
        )
        const stage = root.getBoundingClientRect()
        const spot = middle(ticket.getBoundingClientRect())
        sparks.dust(spot.x - stage.left, spot.y - stage.top, 120, 1.35)
        const places = [
          [0.13, 0.3],
          [0.88, 0.24],
          [0.2, 0.72],
          [0.83, 0.64],
        ] as const
        places.forEach(([x, y], n) =>
          later(160 + n * 330, () => {
            if (!over) sparks.burst(stage.width * x, stage.height * y, n % 3)
          }),
        )
      }),
    async leave(to) {
      rate = 1
      sparks.drift(false)
      const scene = part('scene')
      const from = part('letter')?.hasAttribute('data-rest') ? part('sheet') : part('tilt')
      const mid = part('flight')?.hasChildNodes() || part('letter')?.hasAttribute('data-out')
      const resting = part('letter')?.hasAttribute('data-rest')
      if (!scene || !from || !to || (mid && !resting)) {
        // Half-way through a move there is nothing whole to send back.
        await move(root, [{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease-in' })
        return
      }
      part('guest')?.toggleAttribute('data-off', true)
      void move(part('hint'), [{ opacity: 0 }, { opacity: 0 }], { duration: 1 })
      const small = 0.05
      const target = middle(to)
      const hub = middle(scene.getBoundingClientRect())
      const held = middle(from.getBoundingClientRect())
      // The letter's middle is not the scene's, which it shrinks about.
      const x = target.x - hub.x - (held.x - hub.x) * small
      const y = target.y - hub.y - (held.y - hub.y) * small
      void move(
        scene,
        [
          { transform: `scale(${fit.scale})`, opacity: 1 },
          { transform: `translate(${x}px, ${y}px) scale(${fit.scale * small})`, opacity: 0.2 },
        ],
        { duration: 560, easing: 'cubic-bezier(0.6, 0, 0.3, 1)' },
      )
      await move(part('sky'), [{ opacity: 1 }, { opacity: 0 }], {
        duration: 540,
        easing: 'ease-in',
      })
    },
    hurry() {
      rate = HURRY
      for (const animation of root.getAnimations({ subtree: true })) {
        if (!('animationName' in animation || 'transitionProperty' in animation)) {
          animation.playbackRate = rate
        }
      }
    },
    stop() {
      over = true
      sparks.stop()
      for (const timer of timers) clearTimeout(timer)
      timers.clear()
    },
  }
}
