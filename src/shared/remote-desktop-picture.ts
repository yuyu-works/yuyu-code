type Display = { index: number; id?: number }

function displayId(display?: Display): number | undefined {
  const id = display?.id
  return id !== undefined && Number.isSafeInteger(id) && id >= 0 ? id : undefined
}

/** Control and video travel separately. Frames carry an index but no display ID or switch token. */
export class RemoteDesktopPictureTarget {
  private confirmed?: number
  private pending?: Display
  private receipt?: Display
  private overlapping = false
  private numbered = false
  private identity?: Display
  revision = 0

  get selecting(): boolean {
    return this.pending !== undefined
  }

  select(index: number, displays: readonly Display[] = []): number {
    this.overlapping = this.selecting || this.receipt !== undefined
    this.receipt = undefined
    this.pending = { index, id: displayId(displays.find((d) => d.index === index)) }
    return ++this.revision
  }

  reject(revision: number): number | undefined {
    if (revision !== this.revision || !this.pending) return
    this.revision++
    this.pending = undefined
    return this.confirmed
  }

  // A legacy host can reply without sending a list. With competing writes only a report
  // identifies the actual screen. A write receipt can even name an index that was reused.
  written(index: number, display?: Display): boolean {
    const target = this.pending
    if (!target || this.overlapping || target.index !== index) return false
    const id = displayId(display)
    if (target.id !== undefined && id !== undefined && target.id !== id) return false
    this.receipt = target
    this.pending = undefined
    this.numbered = true
    if (display) this.replaced(index, [display])
    return true
  }

  presented(): void {
    if (!this.receipt) return
    this.confirmed = this.receipt.index
    this.receipt = undefined
  }

  // A list without an active screen may move the destination, but cannot confirm it.
  status(displays: readonly Display[]): number | undefined {
    const target = this.pending ?? this.receipt
    if (target?.id === undefined || !displays.length) return
    const moved = displays.find((d) => displayId(d) === target.id)
    if (moved?.index === target.index) return
    if (!moved && displayId(displays.find((d) => d.index === target.index)) === undefined) return
    this.receipt = undefined
    this.pending = target
    this.overlapping = true
    if (moved) target.index = moved.index
    return target.index
  }

  report(index: number, displays: readonly Display[]): number {
    const pending = this.pending ?? this.receipt
    this.receipt = undefined
    const switched = this.confirmed !== undefined && this.confirmed !== index
    if (displays.length || pending || switched) this.numbered = true
    this.confirmed = index
    if (pending) {
      // Remember the actual screen for rollback even when a later request is still pending.
      const byId = pending.id !== undefined && displays.some((d) => displayId(d) !== undefined)
      const wanted = displays.find((d) =>
        byId ? displayId(d) === pending.id : d.index === pending.index,
      )
      if (wanted) {
        pending.index = wanted.index
        pending.id ??= displayId(wanted)
      }
      if (index !== pending.index && (wanted || !displays.length)) {
        this.pending = pending
        return pending.index
      }
      // A populated list without the target confirms that the host had to fall back.
      this.pending = undefined
    }
    this.revision++
    return index
  }

  accepts(index: number): boolean {
    if (this.pending) return false
    if (this.receipt) return this.receipt.index === index
    // Some single-stream hosts advertise a nonzero index but send video on zero.
    return (
      this.confirmed === undefined || index === this.confirmed || (!this.numbered && index === 0)
    )
  }

  replaced(index: number, displays: readonly Display[]): boolean {
    const id = displayId(displays.find((d) => d.index === index))
    if (id === undefined) return false
    const previous = this.identity
    this.identity = { index, id }
    return previous?.index === index && previous.id !== id
  }
}
