import type { PermissionProgress } from '@shared/computer-overlay'
import type { MacPermission } from '@shared/yuyu/mac-permissions'

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

function overlaps(a: Bounds, b: Bounds): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

export function dockPermission(
  work: Bounds,
  settings: Bounds | null,
  height: number,
  sheet?: Bounds,
): Bounds {
  const width = Math.min(484, work.width - 16)
  const left = work.x + 8,
    right = work.x + work.width - width - 8
  const top = work.y + 8,
    bottom = work.y + work.height - height - 8
  const clampX = (x: number) => Math.max(left, Math.min(right, Math.round(x)))
  const clampY = (y: number) => Math.max(top, Math.min(bottom, Math.round(y)))
  const x = clampX(
    settings
      ? settings.x + Math.min(244, Math.max(0, settings.width - width - 12))
      : work.x + (work.width - width) / 2,
  )
  const edge = settings ? settings.y + settings.height : bottom - 10
  const y = clampY(edge + 10 <= bottom ? edge + 10 : edge - 40 - height)
  const panel = { x, y, width, height }
  if (!sheet || !overlaps(panel, sheet)) return panel
  return (
    [
      { ...panel, y: clampY(sheet.y + sheet.height + 10) },
      { ...panel, y: clampY(sheet.y - height - 10) },
      { ...panel, x: clampX(sheet.x + sheet.width + 10) },
      { ...panel, x: clampX(sheet.x - width - 10) },
    ].find((rect) => !overlaps(rect, sheet)) ?? panel
  )
}

type Frame = { url: string }
export function ownsPermissionFrame(
  owner: { mainFrame: Frame } | null,
  event: { sender: object; senderFrame: Frame | null },
  page: (url: string) => string | null,
): boolean {
  const frame = event.senderFrame
  return (
    owner !== null &&
    event.sender === owner &&
    frame !== null &&
    frame === owner.mainFrame &&
    page(frame.url) === 'computer-overlay'
  )
}

export type SettingsVisibility = 'front' | 'sheet' | 'hidden' | 'closed' | 'unknown'
export type Grants = Partial<Record<MacPermission, boolean>>

export function requestedPermissions(first: MacPermission, both: boolean): MacPermission[] {
  if (!both || first === 'full-disk-access') return [first]
  return [first, first === 'accessibility' ? 'screen-recording' : 'accessibility']
}

/** All times come from the caller. A missing answer never counts as a grant. */
export class PermissionFlow {
  state: PermissionProgress | null
  private deadline = 0
  private changeAt = 0
  private unknownSince?: number
  private misses = 0
  private confirmed = new Set<MacPermission>()

  constructor(
    private first: MacPermission,
    private both: boolean,
    grants: Grants,
    now: number,
  ) {
    const required = requestedPermissions(first, both)
    for (const kind of required) if (grants[kind]) this.confirmed.add(kind)
    const pending = required.filter((kind) => !this.confirmed.has(kind))
    this.state = pending.length
      ? {
          stage: 'guide',
          permission: pending[0]!,
          next: pending[1],
          index: 1,
          count: pending.length,
        }
      : null
    this.touch(now)
  }

  touch(now: number): void {
    this.deadline = now + 600_000
  }

  repeat(first: MacPermission, both: boolean, now: number): boolean {
    if (!this.state || this.first !== first || this.both !== both) return false
    this.touch(now)
    return true
  }

  observe(grants: Grants, now: number): void {
    const state = this.state
    if (!state || state.stage !== 'guide') return
    this.updateOther(state, grants)
    if (grants[state.permission] !== true) return
    this.confirmed.add(state.permission)
    this.touch(now)
    state.stage = 'granted'
    this.changeAt = now + 1500
  }

  private updateOther(state: PermissionProgress, grants: Grants): MacPermission | undefined {
    const other = requestedPermissions(state.permission, this.both)[1]
    if (!other) return
    if (grants[other]) this.confirmed.add(other)
    if (grants[other] === false || !this.confirmed.has(other)) {
      state.next = other
      state.index = 1
      state.count = 2
    } else if (state.next) {
      state.next = undefined
      state.count = state.index
    }
    return other
  }

  close(): void {
    this.state = null
  }

  tick(
    now: number,
    visibility: SettingsVisibility,
    grants?: Grants,
    sampledAt = now,
  ): 'wait' | 'close' | 'check' | 'open' | 'return' {
    const state = this.state
    if (!state || visibility === 'closed' || now >= this.deadline) {
      this.close()
      return 'close'
    }
    if (state.stage === 'guide' || now < this.changeAt) return 'wait'
    if (visibility === 'front' && now - sampledAt > 1000) visibility = 'unknown'
    if (state.stage === 'done') {
      this.close()
      return visibility === 'front' ? 'return' : 'close'
    }
    if (visibility !== 'unknown') this.unknownSince = undefined
    if (grants) {
      const other = this.updateOther(state, grants)
      const current = grants[state.permission]
      const unknown = current === undefined || (other && grants[other] === undefined)
      if (current === false || state.next || !unknown) this.misses = 0
      if (current === false) {
        this.unknownSince = undefined
        state.stage = 'guide'
        return 'wait'
      }
      if (!state.next) {
        if (unknown) {
          if (++this.misses >= 3) {
            this.close()
            return 'close'
          }
          this.changeAt = now + 1500
        } else {
          state.stage = 'done'
          this.changeAt = now + 1900
        }
        return 'wait'
      }
    }
    if (state.next && visibility !== 'front') {
      if (visibility === 'unknown') {
        this.unknownSince ??= now
        if (now - this.unknownSince >= 5000) {
          this.close()
          return 'close'
        }
      }
      return 'wait'
    }
    if (!grants || !state.next) return 'check'
    this.state = { stage: 'guide', permission: state.next, index: 2, count: 2 }
    return 'open'
  }
}
