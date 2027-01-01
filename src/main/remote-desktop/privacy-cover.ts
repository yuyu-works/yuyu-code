import type { Locale } from '@shared/locale'
import { privacyTime, type PrivacyLook, type RemoteDesktopSettings } from '@shared/remote-desktop'
import type {
  RemoteDesktopPrivacyChanged,
  RemoteDesktopPrivacyNoticeCode,
} from '@shared/remote-desktop-privacy'
import type { ScreenLocker } from './screen-lock'
import type { CoverRequest, ScreenCover, CoverState } from './plugin-bridge'

export function privacyContent(
  look: PrivacyLook,
  picture: string | null,
  now: Date,
  language: Locale,
) {
  if (look === 'black') return {}
  if (look === 'picture' && picture) return { image: picture }
  const date =
    language === 'zh-CN'
      ? now.toLocaleDateString(language, { month: 'long', day: 'numeric' }) +
        ' ' +
        now.toLocaleDateString(language, { weekday: 'short' })
      : now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
  return { clock: { date, time: privacyTime(now) } }
}

export interface LocalPictures {
  locale: Locale
  hint: string
  current(): Promise<{ path: string; thumbnail: string } | null>
  choose(): Promise<string | null>
}

export interface PrivacyViewer {
  viewerId: string
  replaces: string | null
  caller: { deviceId: string; via: string; kind: string }
  mode: 'view' | 'control'
}
export interface PrivacyHost<V extends PrivacyViewer> {
  channel(): ScreenCover | undefined
  viewers(): V[]
  windows: boolean
  lock: ScreenLocker
  ask(): Promise<boolean | null>
  idle(): void
  reveal(): void
  changed(): void
  applied?(): void
  send(viewer: V, message: RemoteDesktopPrivacyChanged): void
  notice(viewer: V, code: RemoteDesktopPrivacyNoticeCode, message: string): void
}

type Timer = ReturnType<typeof setTimeout>
type State = RemoteDesktopPrivacyChanged['state']
export type PrivacyPass = Pick<Extract<CoverRequest, { on: true }>, 'passRects' | 'passKeys'>
const controls = (v: PrivacyViewer) =>
  v.mode === 'control' && v.caller.via !== 'local' && v.caller.kind !== 'agent'
const released = (state: CoverState) => !state.inputBlocked && !state.displays.length

/** One writer for previews, remote requests and local changes. The helper owns the actual cover. */
export class PrivacyCover<V extends PrivacyViewer> {
  private channel?: ScreenCover
  private detach?: () => void
  private previewJob?: { take(): Promise<void> }
  private handoff?: Promise<void>
  private manual?: string
  private exempt?: { device: string; ids: Set<string> }
  private automatic = false
  private startedBy?: V
  private autoSetting?: boolean
  private look?: PrivacyLook
  private access: PrivacyPass = {}
  private state: State = 'off'
  private target: 'idle' | 'show' | 'hold' | 'release' = 'idle'
  private writing = false
  private dirty = false
  // A missing acknowledgement cannot prove that the helper released input.
  private mayBeCovered = false
  private confirmed = false
  private coverWrite: 'none' | 'previous' | 'current' = 'none'
  private hadCover = false
  private releaseLocked = false
  private stopping = false
  private version = 0
  private retry?: Timer
  private minute?: Timer
  private deadline?: Timer
  private pending?: ReturnType<typeof Promise.withResolvers<void>>
  private locked = false
  private lockAttempt = 0
  private locking: 'releasing' | 'requested' | null = null
  private lockRequest?: Promise<boolean>
  private stopLock?: Promise<boolean>
  private lockFailures = 0
  private reclaiming = false
  private lockRetryAt = 0
  private lockTimer?: Timer
  private withdrawn?: ScreenCover
  private terminateTimer?: Timer
  private fallback?: string
  private readonly reports = new WeakMap<
    V,
    { last?: RemoteDesktopPrivacyChanged; replies: number; warned: boolean }
  >()

  constructor(
    private readonly settings: () => RemoteDesktopSettings,
    private readonly pictures: () => Promise<LocalPictures>,
    private readonly warn: (message: string) => void,
    private readonly host?: PrivacyHost<V>,
  ) {}

  get busy() {
    return this.target !== 'idle' || !!this.previewJob || !!this.withdrawn
  }
  get covered() {
    return this.target !== 'idle' || !!this.withdrawn
  }
  get canOperate(): boolean {
    if (this.stopping || this.withdrawn || this.target === 'hold') return false
    if (this.target === 'show') return this.confirmed && !this.pending && this.state === 'on'
    return (
      !!this.exempt ||
      !(this.autoSetting ?? this.settings().privacyScreen) ||
      !this.host?.viewers().some(controls)
    )
  }
  get handlesLock() {
    if (this.target === 'release') return this.releaseLocked
    return (this.covered && (this.mayBeCovered || this.state !== 'failed')) || !!this.locking
  }

  get lockFailed() {
    return this.target === 'hold' && this.lockFailures >= 3 && !this.stopping
  }

  reclaim() {
    if (!this.lockFailed || this.reclaiming || this.host?.viewers().some(controls)) return
    // A click may also have triggered a normal input retry. Give the owner a bounded wait.
    clearTimeout(this.lockTimer)
    this.locking = null
    this.reclaiming = true
    void this.lock(true)
  }

  async lockBeforeStop() {
    if (!this.host || (this.target === 'release' && this.releaseLocked)) return
    if (this.locking === 'requested' && (await this.lockRequest?.catch(() => false))) return
    // Turning off Remote Desktop and quitting can overlap.
    await (this.stopLock ??= Promise.resolve(this.host.lock()))
  }

  get supported() {
    return !!this.host?.channel()
  }

  async open(v: V) {
    if (!this.supported) return
    this.sync()
    if (controls(v)) await this.pending?.promise
  }

  /** Called after changing the entire set, including both sides of a handover. */
  sync(
    reason: 'owner' | 'abort' | 'stop' | 'change' = 'change',
    leaving?: V,
    released?: Promise<void>,
  ) {
    const channel = this.host?.channel()
    if (!channel || !this.host) return
    const viewers = this.host.viewers()
    const controller = viewers.find(controls)
    const settings = this.settings()
    this.autoSetting = settings.privacyScreen
    this.look = settings.privacyLook
    this.stopping = reason === 'stop'
    if (!this.stopping) this.stopLock = undefined
    if (this.stopping) {
      this.exempt = undefined
      this.manual = undefined
      this.automatic = false
      clearTimeout(this.lockTimer)
      this.cancelUpdates()
      return
    }
    if (
      this.manual &&
      !viewers.some((v) => v.caller.deviceId === this.manual && v.caller.kind !== 'agent')
    )
      this.manual = undefined
    // Giving up control ends the choice. Losing a transport preserves it for a replacement.
    if (
      !controller &&
      viewers.some((v) => this.exempt?.ids.has(v.viewerId) && v.mode === 'view' && !leaving)
    )
      this.exempt = undefined
    if (controller && this.exempt) {
      const { device, ids } = this.exempt
      if (
        controller.caller.deviceId === device &&
        (ids.has(controller.viewerId) ||
          (controller.replaces && ids.has(controller.replaces)) ||
          viewers.some((v) => v.caller.deviceId === device && ids.has(v.viewerId)))
      ) {
        ids.add(controller.viewerId)
        if (ids.size > 128) ids.delete(ids.values().next().value!)
      } else this.exempt = undefined
    }
    if (controller && this.target === 'hold') this.clearLock()
    this.automatic = !!controller && settings.privacyScreen && !this.exempt
    if (this.automatic || this.manual) {
      if (this.target === 'idle' || this.target === 'release') {
        this.startedBy = controller
        this.show(channel)
      } else if (this.target === 'hold') {
        clearTimeout(this.retry)
        this.target = 'show'
        this.startedBy = undefined
        if (this.state === 'failed') this.refresh()
      }
    } else if (this.target === 'show' || this.target === 'hold') {
      if (!this.mayBeCovered && this.state === 'failed') this.release()
      else if (reason === 'abort' && leaving === this.startedBy) this.release()
      else {
        const newlyHeld = this.target === 'show'
        const mustLock = settings.autoLockOnDisconnect || this.state === 'failed'
        this.hold()
        if (this.locked) void this.checkLock(released)
        else if (reason === 'owner' || (newlyHeld && mustLock)) void this.lock(false, released)
      }
    }
    this.publish()
  }

  settingsChanged() {
    if (!this.supported) return
    const { privacyScreen, privacyLook } = this.settings()
    const disabled = this.autoSetting && !privacyScreen
    const changed = this.look !== privacyLook
    if (this.autoSetting !== privacyScreen) this.exempt = undefined
    if (disabled) {
      this.manual = undefined
      // Removing the cover must not cancel a lock that only waits for the keys.
      if (this.locking === 'releasing') void this.lock(true)
      this.release()
    }
    this.sync()
    if (changed && !disabled) this.updateContent()
  }

  pass(next: PrivacyPass) {
    if (JSON.stringify(next) === JSON.stringify(this.access)) return
    this.access = next
    this.updateContent()
  }

  ready(v: V) {
    if (!this.supported || v.caller.kind === 'agent') return
    const report = this.report(v)
    report.replies++
    this.publish()
  }

  private removable(v: V) {
    return controls(v) || (!this.automatic && this.manual === v.caller.deviceId)
  }

  request(v: V, on: boolean, ownerReadOnly = false) {
    if (!this.supported || v.caller.kind === 'agent' || !this.host?.viewers().includes(v)) return
    if (on && !ownerReadOnly) this.finishReleaseReplies()
    this.report(v).replies++
    if (on && !ownerReadOnly && (this.state !== 'on' || this.target === 'release')) {
      const retry = this.target === 'show' && this.state === 'failed'
      if (this.target !== 'show') this.manual = v.caller.deviceId
      if (controls(v)) this.exempt = undefined
      if (retry) this.refresh()
      this.sync()
    } else if (!on && this.removable(v)) {
      this.manual = undefined
      if (controls(v)) {
        this.automatic = false
        this.exempt = {
          device: v.caller.deviceId,
          ids: new Set(v.replaces ? [v.viewerId, v.replaces] : [v.viewerId]),
        }
      }
      this.release()
    }
    this.publish()
  }

  private report(v: V) {
    if (!this.reports.has(v)) this.reports.set(v, { replies: 0, warned: false })
    return this.reports.get(v)!
  }

  private publish() {
    if (this.pending || !this.host) return
    for (const v of this.host.viewers()) {
      if (v.caller.kind === 'agent') continue
      const report = this.reports.get(v)
      if (!report) continue
      const { state } = this
      const removable = this.removable(v)
      const changed = report.last?.state !== state || report.last.removable !== removable
      const message = { type: 'privacy.changed', state, removable } as const
      const count = Math.max(changed ? 1 : 0, report.replies)
      report.last = message
      report.replies = 0
      for (let i = 0; i < count; i++) this.host.send(v, message)
      const warn = controls(v) && state === 'failed'
      if (warn !== report.warned) {
        report.warned = warn
        if (warn) this.host.notice(v, 'privacy_uncovered', 'The host screen could not be covered.')
        else this.host.notice(v, 'privacy_covered', '')
      }
    }
  }

  private wait() {
    if (this.pending) return
    this.pending = Promise.withResolvers<void>()
    this.deadline = setTimeout(
      () => this.settle(this.target === 'release' ? this.state : 'failed'),
      3000,
    )
  }

  private settle(state: State) {
    this.state = state
    clearTimeout(this.deadline)
    this.pending?.resolve()
    this.pending = undefined
    this.host?.changed()
    this.publish()
  }

  private finishReleaseReplies() {
    if (this.target === 'release' && this.pending) this.settle(this.state)
  }

  private show(channel: ScreenCover) {
    this.finishReleaseReplies()
    this.target = 'show'
    this.wait()
    this.confirmed = false
    this.host?.changed()
    if (!this.channel) {
      this.channel = channel
      this.handoff = this.previewJob?.take()
      this.mayBeCovered = !!this.handoff
      if (this.handoff) this.coverWrite = 'previous'
      const offState = channel.onState((state) => {
        if (!state) return this.lost(channel)
        // A preview or a retiring cover can still report success before the new write.
        if (this.coverWrite !== 'current' || this.stopping) return
        this.mayBeCovered = !released(state)
        this.version++
        this.outcome(state.ok, state.displays)
      })
      const offInput = channel.onLocalInput(() => {
        if (this.stopping) return
        this.host?.reveal()
        if (this.host?.viewers().some(controls) || this.target === 'release') return
        this.manual = undefined
        this.hold()
        this.publish()
        if (this.locked) void this.checkLock()
        else void this.lock()
      })
      this.detach = () => {
        offInput()
        offState()
      }
    }
    this.updateContent()
  }

  private outcome(ok: boolean, displays: number[] = []) {
    if (this.stopping) return
    this.confirmed = ok && displays.length > 0 && !this.dirty
    if (this.mayBeCovered && ok) this.hadCover = true
    if (!this.mayBeCovered && this.target === 'hold') {
      if (this.hadCover) void this.lock(true)
      this.release()
      return
    }
    this.host?.applied?.()
    clearTimeout(this.retry)
    if (!ok) this.clearMinute()
    this.settle(ok ? 'on' : 'failed')
    if (!ok || this.target === 'hold') this.watch(ok)
    if (!ok && this.target === 'hold' && !this.lockFailures) void this.lock(true)
  }

  private hold() {
    if (this.target === 'hold') return
    this.target = 'hold'
    this.watch(this.state !== 'failed')
  }

  /** Only the helper sees local input behind a held cover, so keep checking that it answers. */
  private watch(ok: boolean) {
    clearTimeout(this.retry)
    if (ok && this.minute) return
    this.retry = setTimeout(() => this.refresh(), ok ? 60000 : 5000)
  }

  refresh() {
    if (this.confirmed) {
      this.confirmed = false
      this.host?.changed()
    }
    this.updateContent()
  }

  // A clock or overlay update keeps the previously painted panels in place.
  private updateContent() {
    if (this.stopping || (this.target !== 'show' && this.target !== 'hold')) return
    clearTimeout(this.retry)
    if (this.state === 'failed') this.wait()
    this.enqueue()
  }

  private release(locked = false) {
    if (this.stopping || !this.channel || this.target === 'release') return
    const dismiss = this.lockFailed
    this.clearLock()
    if (this.coverWrite === 'current') this.coverWrite = 'previous'
    this.releaseLocked = locked
    this.target = 'release'
    if (dismiss) this.host?.changed()
    this.cancelUpdates()
    this.wait()
    this.enqueue()
  }

  private clearMinute() {
    clearTimeout(this.minute)
    this.minute = undefined
  }

  private cancelUpdates() {
    this.clearMinute()
    clearTimeout(this.retry)
    this.dirty = false
  }

  private enqueue() {
    this.dirty = true
    if (!this.writing) void this.drain()
  }

  private async drain() {
    this.writing = true
    try {
      if (this.handoff) {
        await this.handoff
        this.handoff = undefined
      }
      while (this.dirty && this.channel) {
        this.dirty = false
        const channel = this.channel
        if (this.target === 'release') {
          // Empty displays do not clear the helper's instructions for the next hotplug.
          if (this.coverWrite !== 'none')
            await this.remove(channel, () => channel !== this.channel || this.target !== 'release')
          if (channel !== this.channel) continue
          this.mayBeCovered = false
          this.hadCover = false
          if (!this.dirty) this.reset()
          continue
        }
        const version = this.version
        try {
          const { locale, current } = await this.pictures()
          const look = this.settings().privacyLook
          const image = look === 'picture' ? (await current().catch(() => null))?.path : null
          if (this.stopping || this.dirty || channel !== this.channel) continue
          const content = privacyContent(
            look,
            image && image !== this.fallback ? image : null,
            new Date(),
            locale,
          )
          this.clearMinute()
          if (content.clock)
            this.minute = setTimeout(() => this.updateContent(), 60000 - (Date.now() % 60000))
          this.coverWrite = 'current'
          this.mayBeCovered = true
          const result = await channel.set({
            on: true,
            lockIfHostGone: true,
            ...content,
            ...this.access,
          })
          if (channel !== this.channel) continue
          if (result.imageFailed && content.image) {
            this.fallback = content.image
            if (!this.stopping) this.dirty = true
          }
          if (this.dirty || version !== this.version) continue
          this.mayBeCovered = !released(result)
          this.outcome(result.ok, result.displays)
        } catch {
          if (channel === this.channel && !this.dirty && version === this.version)
            this.outcome(false)
        }
      }
    } finally {
      this.writing = false
    }
  }

  private reset() {
    this.clearLock()
    this.cancelUpdates()
    this.detach?.()
    this.detach = undefined
    this.channel = undefined
    this.target = 'idle'
    this.stopping = false
    this.stopLock = undefined
    this.mayBeCovered = false
    this.coverWrite = 'none'
    this.hadCover = false
    this.startedBy = undefined
    this.fallback = undefined
    this.settle('off')
    if (!this.busy) this.host?.idle()
  }

  private lost(channel: ScreenCover) {
    const lock = this.mayBeCovered && channel.ended !== 'stop'
    const withdrawn = lock && channel.ended === 'withdrawn'
    if (withdrawn) {
      this.withdrawn = channel
      this.terminateTimer = setTimeout(() => this.terminateWithdrawn(), 10000)
    }
    this.manual = undefined
    this.automatic = false
    this.reset()
    if (!lock) return
    if (this.locked) this.terminateWithdrawn()
    else void this.lock(true)
  }

  private terminateWithdrawn() {
    if (!this.withdrawn) return
    clearTimeout(this.terminateTimer)
    this.withdrawn.terminate()
    this.withdrawn = undefined
    this.host?.changed()
    this.host?.idle()
  }

  lockChanged(locked: boolean) {
    this.locked = locked
    if (locked) this.confirmLock()
  }

  private clearLock() {
    clearTimeout(this.lockTimer)
    this.lockAttempt++
    this.locking = null
    this.lockRequest = undefined
    this.lockFailures = 0
    this.reclaiming = false
    this.lockRetryAt = 0
  }

  private confirmLock() {
    this.terminateWithdrawn()
    if (this.target === 'hold') this.release(true)
    else this.clearLock()
  }

  private async checkLock(released?: Promise<void>) {
    const attempt = ++this.lockAttempt
    const locked = await this.host?.ask().catch(() => null)
    if (attempt !== this.lockAttempt || this.target !== 'hold' || this.stopping) return
    if (locked ?? this.locked) this.confirmLock()
    else {
      this.locked = false
      void this.lock(false, released)
    }
  }

  private async lock(force = false, released?: Promise<void>) {
    const host = this.host
    if (!host || this.locking === 'requested') return
    if (!force && (this.locking || Date.now() < this.lockRetryAt)) return
    this.lockRetryAt = Date.now() + 5000
    clearTimeout(this.lockTimer)
    const attempt = ++this.lockAttempt
    if (released) {
      // A new controller can cancel this wait, and losing the cover must bypass it.
      this.locking = 'releasing'
      await released
      if (attempt !== this.lockAttempt || !this.locking || this.stopping) return
    }
    this.locking = 'requested'
    const failed = () => {
      if (!this.locking || attempt !== this.lockAttempt) return
      clearTimeout(this.lockTimer)
      this.locking = null
      if (this.reclaiming) {
        this.warn('Removing privacy screen at owner request without a confirmed lock')
        this.release()
        return
      }
      this.warn('Could not confirm screen lock')
      if (this.stopping || this.target !== 'hold') return
      if (++this.lockFailures === 3) host.changed()
      else if (this.lockFailures < 3) this.lockTimer = setTimeout(() => void this.lock(true), 5000)
    }
    if (this.reclaiming) this.lockTimer = setTimeout(failed, 3000)
    else if (host.windows)
      this.lockTimer = setTimeout(async () => {
        const locked = await host.ask().catch(() => null)
        if (!this.locking || attempt !== this.lockAttempt) return
        if (locked) this.confirmLock()
        else failed()
      }, 3000)
    try {
      this.lockRequest = Promise.resolve(host.lock())
      void this.lockRequest.then((locked) => {
        if (!this.locking || attempt !== this.lockAttempt || host.windows) return
        if (locked) this.confirmLock()
        else failed()
      }, failed)
    } catch {
      failed()
    }
  }

  private async remove(channel: ScreenCover, cancelled: () => boolean) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 1000))
      if (cancelled()) return
      // The helper can wait up to five seconds for the macOS lock animation.
      const timeout = Promise.withResolvers<'timeout'>()
      const timer = setTimeout(timeout.resolve, 8_000, 'timeout')
      const state = await Promise.race([
        channel.set({ on: false }).catch(() => null),
        timeout.promise,
      ])
      clearTimeout(timer)
      if (cancelled()) return
      if (state === 'timeout') break
      if (state && released(state)) {
        if (attempt) this.warn('Privacy screen release needed a retry')
        return
      }
    }
    if (!cancelled()) {
      this.warn('Privacy screen ended with the helper')
      channel.terminate()
    }
  }

  async preview(channel: ScreenCover) {
    if (this.busy) return
    const { locale, hint, current } = await this.pictures()
    const picture = this.settings().privacyLook === 'picture' ? await current() : null
    if (this.busy) return
    const { enabled, privacyScreen, privacyLook } = this.settings()
    if (!enabled || !privacyScreen) throw new Error('Privacy screen disabled')
    const content = privacyContent(privacyLook, picture?.path ?? null, new Date(), locale)
    const request = { on: true, hint, lockIfHostGone: false } as const
    const done = Promise.withResolvers<boolean>()
    const finished = Promise.withResolvers<void>()
    let ended = false,
      gone = false,
      taken = false,
      removing = false
    let timer: Timer | undefined
    const finish = (failed = false) => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      done.resolve(failed)
    }
    const offState = channel.onState((state) => {
      if (!state) {
        gone = true
        channel.terminate()
      }
      if (!state?.ok) finish(true)
    })
    const offInput = channel.onLocalInput((kind) => {
      if (kind === 'press') finish()
    })
    const detach = () => {
      offState()
      offInput()
    }
    const start = async () => {
      const result = await channel.set({ ...request, ...content })
      if (ended) return
      if (!result.ok) return finish(true)
      timer = setTimeout(() => finish(), 5000)
      if (result.imageFailed && content.image) {
        const clock = privacyContent('clock', null, new Date(), locale)
        const update = await channel.set({ ...request, ...clock })
        if (!update.ok) finish(true)
      }
    }
    const writing = start().catch(() => finish(true))
    this.previewJob = {
      take: () => {
        taken = true
        detach()
        finish()
        return removing ? finished.promise : writing
      },
    }
    try {
      const failed = await done.promise
      if (taken) return
      // A press must release local input even before the first reply.
      removing = true
      await this.remove(channel, () => gone || taken)
      if (failed && !taken) throw new Error('Could not cover the screen')
    } finally {
      detach()
      this.previewJob = undefined
      finished.resolve()
      if (!this.busy) this.host?.idle()
    }
  }
}
