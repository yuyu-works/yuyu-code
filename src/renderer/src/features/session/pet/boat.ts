// One clock for the boat. A breeze ends in a still picture, with just one alarm for the
// next breeze or bedtime. The settings tile plays one breeze on demand and never sets an alarm.
import type { PetActor } from './actor'
import { CLICKS_MS, LOOK_MS, NAP_MS } from './acts'

type Motion = 'sway' | 'breeze' | 'look' | 'rock' | 'spin' | 'sleep' | 'send' | 'back'
const ROCK_ANGLE = (14 * Math.PI) / 180
export const HULL_CORNER = { x: 14.6, y: 3 }
export const WATER_OVERLAP = 0.6
const duration: Record<Motion, number> = {
  sway: 6000,
  breeze: 3000,
  look: LOOK_MS,
  rock: 1800,
  spin: 2200,
  sleep: 2000,
  send: 1350,
  back: 1700,
}

export interface BoatFrame {
  time: number
  x: number
  y: number
  roll: number
  turn: number
  wind: number
  chop: number
  lower: number
  opacity: number
  departing: boolean
  ripples: { x: number; at: number; radius: number; splash?: -1 | 1 }[]
}

const rest = (asleep = false): BoatFrame => ({
  time: 0,
  x: 0,
  y: 0,
  roll: 0,
  turn: 1,
  wind: asleep ? 0 : 0.24,
  chop: asleep ? 0 : 1,
  lower: asleep ? 1 : 0,
  opacity: 1,
  departing: false,
  ripples: [],
})

function smooth(n: number) {
  const t = Math.max(0, Math.min(n, 1))
  return t * t * (3 - 2 * t)
}

type Boat = Omit<PetActor, 'dress' | 'swap'> & {
  breeze(): void
  holdSent(): void
  stop(): void
}

export function createBoat(
  draw: (frame: BoatFrame) => void,
  gone?: () => void,
  parked = false,
): Boat {
  let pose = parked ? { ...rest(), opacity: 0 } : rest()
  let paused = true
  let still = false
  let asleep = false
  let away: 'sent' | 'leaving' | 'gone' | null = parked ? 'sent' : null
  let motion: Motion | null = null
  let started = 0
  let last = 0
  let wakeAt = 0
  let napAt = 0
  let clicks: number[] = []
  let rockFrom = 0
  let vx = 0,
    vy = 0,
    spin = 0
  let frame: number | undefined
  let alarm: ReturnType<typeof setTimeout> | undefined

  function stop() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    clearTimeout(alarm)
    frame = alarm = undefined
    motion = null
  }

  function settle() {
    stop()
    pose = rest(asleep)
    vx = vy = spin = wakeAt = 0
    draw(pose)
    if (paused || still || asleep || !gone || away) return
    const untilNap = napAt - performance.now()
    const breeze = 20_000 + Math.random() * 20_000
    alarm = setTimeout(
      () => play(untilNap <= breeze ? 'sleep' : 'breeze'),
      Math.min(breeze, untilNap),
    )
  }

  function play(next: Motion) {
    if (motion === 'look' && next === 'look') {
      started = performance.now()
      return
    }
    stop()
    motion = next
    started = last = performance.now()
    pose.departing = next === 'send'
    if (next === 'back') {
      pose = { ...rest(), x: 150, opacity: 0 }
      vx = vy = spin = wakeAt = 0
      draw(pose)
    }
    frame = requestAnimationFrame(tick)
  }

  function finishDeparture() {
    stop()
    pose.opacity = 0
    draw(pose)
    if (away === 'leaving') {
      away = 'gone'
      gone?.()
    }
  }

  function tick() {
    if (!motion) return
    const now = performance.now()
    const elapsed = now - started
    const slow = motion === 'sway' || motion === 'breeze' || motion === 'sleep'
    if (slow && now - last < 1000 / 30 - 0.5 && elapsed < duration[motion]) {
      frame = requestAnimationFrame(tick)
      return
    }
    if (motion === 'breeze' && gone && now >= napAt) return play('sleep')
    if (elapsed >= duration[motion]) {
      if (motion === 'send') return finishDeparture()
      if (motion === 'look' || motion === 'back') return play('sway')
      asleep = motion === 'sleep'
      return settle()
    }

    // Bound the spring step even on a slow display or after a long task.
    let left = Math.min(0.1, (now - last) / 1000)
    last = now
    while (left > 0) {
      const dt = Math.min(left, 1 / 60)
      left -= dt
      advance(motion, elapsed / 1000 - left, dt)
    }
    draw(pose)
    frame = requestAnimationFrame(tick)
  }

  function advance(act: Motion, seconds: number, dt: number) {
    const t = (pose.time += dt)
    const phase = (seconds * 1000) / duration[act]
    const settling = act === 'sway' || act === 'breeze' || act === 'rock' || act === 'spin'
    const force = settling ? 1 - smooth((phase - 0.35) / 0.65) : 1
    const sleeping = act === 'sleep'
    const gust = Math.max(0, 1 - seconds * 1.4)
    let wind = 0.24 + 0.12 * Math.sin(t * 0.8) * force
    let roll = (0.055 * Math.sin(t * 1.35) + 0.03 * Math.sin(t * 0.83 + 1)) * force
    let x = 3 * Math.sin(t * 0.42) * force
    pose.turn = 1
    if (act === 'breeze') wind += 0.45 * Math.sin(Math.PI * phase)
    if (act === 'rock') wind += 2 * gust
    if (act === 'look') {
      x = -26 - 8 * gust
      wind = 0.62 + 0.38 * gust
      roll -= 0.05
    }
    if (act === 'spin') {
      pose.turn = Math.cos(4 * Math.PI * smooth(seconds / 1.7))
      roll += Math.sin(seconds * 9) * 0.1 * (1 - phase)
    }
    if (sleeping) {
      x = wind = 0
      roll *= (1 - phase) * 0.5
    }
    if (act === 'back') {
      wind = 0.24 + 0.8 * (1 - smooth(seconds / 1.3))
      x = 0
      pose.opacity = smooth(seconds / 0.55)
    }
    if (act !== 'back' && pose.opacity < 1) {
      // Typing or a click can take over before the returning boat has faded in.
      pose.opacity = Math.min(1, pose.opacity + dt / 0.55)
    }
    if (act === 'send') {
      vx -= (60 + 620 * seconds) * dt
      wind = 1.2
      roll -= 0.13
      pose.opacity = 1 - smooth((phase - 0.7) / 0.3)
    } else {
      const back = act === 'back'
      vx += ((x - pose.x) * (back ? 14 : 9) - vx * (back ? 6 : 5)) * dt
    }
    pose.x += vx * dt
    if (act === 'rock') {
      // Two diminishing swings. Another tap starts from here without adding momentum.
      const wave = Math.sin(phase * 4 * Math.PI) * (1 - smooth((phase - 0.125) / 0.875))
      pose.roll = rockFrom + (ROCK_ANGLE * wave - rockFrom) * smooth(phase * 8)
    } else {
      spin += ((roll - pose.roll) * 46 - spin * 3.6) * dt
      pose.roll += spin * dt
    }
    const ease = 1 - Math.exp(-3 * dt)
    pose.wind += (wind - pose.wind) * (1 - Math.exp(-3.4 * dt))
    pose.chop += ((sleeping ? 0 : act === 'send' ? 1.5 : 1) - pose.chop) * ease
    pose.lower += ((sleeping ? 1 : 0) - pose.lower) * ease
    vy += ((Math.sin(t * 1.7) * 0.9 * pose.chop * force - pose.y) * 90 - vy * 9) * dt
    pose.y += vy * dt
    // After turning and rolling, even the higher bottom corner must reach the clip edge.
    if (Math.abs(pose.roll) > ROCK_ANGLE) {
      pose.roll = Math.sign(pose.roll) * ROCK_ANGLE
      if (spin * pose.roll > 0) spin = 0
    }
    const tilt = HULL_CORNER.x * Math.abs(pose.turn * Math.sin(pose.roll))
    const minY = WATER_OVERLAP + tilt - HULL_CORNER.y * Math.cos(pose.roll)
    if (pose.y < minY) {
      pose.y = minY
      vy = Math.max(0, vy)
    }
    if (Math.abs(vx) > 34 && t >= wakeAt) {
      wakeAt = t + 0.06
      pose.ripples.push({
        at: t,
        x: pose.x - Math.sign(vx) * 17,
        radius: 4 + Math.min(9, Math.abs(vx) / 40),
      })
    }
    if (pose.ripples.length) pose.ripples = pose.ripples.filter((r) => t - r.at < 0.7)
  }

  function stir() {
    napAt = performance.now() + NAP_MS
    asleep = false
  }
  function depart(reason: 'sent' | 'leaving') {
    if (away === reason) return
    if (away === 'sent' && reason === 'leaving') {
      away = 'leaving'
      if (motion === 'send' && !still && !paused) return
      return finishDeparture()
    }
    if (away === 'leaving' && reason === 'sent') {
      away = 'sent'
      if (motion === 'send' && !still && !paused) return
      return finishDeparture()
    }
    away = reason
    if (still || paused) return finishDeparture()
    play('send')
  }
  function comeBack() {
    away = null
    stir()
    if (still || paused) return settle()
    play('back')
  }
  function holdSent() {
    stop()
    away = 'sent'
    pose = { ...rest(), opacity: 0 }
    vx = vy = spin = wakeAt = 0
    draw(pose)
  }

  draw(pose)
  return {
    stop,
    holdSent,
    breeze() {
      if (!motion && !paused && !still) play('breeze')
    },
    leave: () => depart('leaving'),
    comeBack,
    sent() {
      if (!still && away !== 'gone') depart('sent')
    },
    notSent() {
      if (away === 'sent') comeBack()
    },
    typed(empty) {
      if (paused || still || away) return
      stir()
      if (!empty) spin = Math.max(-1, spin - 0.5)
      play(empty ? 'sway' : 'look')
    },
    pressed() {
      if (paused || still || away || motion === 'spin') return
      stir()
      const now = performance.now()
      clicks = [...clicks.filter((at) => now - at < CLICKS_MS), now]
      if (clicks.length === 3) {
        clicks = []
        return play('spin')
      }
      rockFrom = pose.roll
      spin = 0
      pose.ripples.push(
        { x: pose.x - 12, at: pose.time, radius: 7, splash: -1 },
        { x: pose.x + 12, at: pose.time + 0.08, radius: 7, splash: 1 },
      )
      play('rock')
    },
    setStill(on) {
      if (still === on) return
      still = on
      if (away === 'leaving') return finishDeparture()
      if (away === 'gone') return
      away = null
      stir()
      if (motion || pose.lower || !pose.opacity || alarm !== undefined) settle()
      else if (!on && !paused && gone) play('sway')
    },
    setPaused(on) {
      if (paused === on) return
      paused = on
      if (away === 'leaving' || away === 'sent') return finishDeparture()
      if (away || still || asleep) return
      if (on) {
        if (motion === 'sleep') asleep = true
        return settle()
      }
      stir()
      if (gone) play('sway')
    },
  }
}
