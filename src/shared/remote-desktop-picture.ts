type Display = { index: number; id?: number }

function displayId(display?: Display): number | undefined {
  const id = display?.id
  return id !== undefined && Number.isSafeInteger(id) && id >= 0 ? id : undefined
}

function matchesDisplayId(expected?: number, actual?: number): boolean {
  return expected === undefined || actual === undefined || expected === actual
}

function sameDisplay(a: Display, b: Display): boolean {
  return a.id !== undefined && b.id !== undefined ? a.id === b.id : a.index === b.index
}

function findDisplay(target: Display, displays: readonly Display[]): Display | undefined {
  const byId = target.id !== undefined && displays.some((d) => displayId(d) !== undefined)
  return displays.find((d) => (byId ? displayId(d) === target.id : d.index === target.index))
}

/** Control and video travel separately. Frames carry an index but no display ID or switch token. */
export class RemoteDesktopPictureTarget {
  private confirmed?: Display
  private pending?: Display
  private receipt?: Display
  private rejected?: Display
  private displays: readonly Display[] = []
  private overlapping = false
  private reports = false
  private writing = false
  private queued = false
  private needsReport = false
  private numbered = false
  private identity?: Display
  revision = 0

  get selecting(): boolean {
    return this.pending !== undefined
  }

  select(index: number, displays: readonly Display[] = []): number {
    this.overlapping = this.selecting || this.receipt !== undefined
    this.needsReport = false
    this.rejected = undefined
    // Keep the last successful receipt separate from the last picture until the next write settles.
    if (displays.length) this.displays = displays
    this.pending = { index, id: displayId(this.displays.find((d) => d.index === index)) }
    return ++this.revision
  }

  private locate(target?: Display): Display | undefined {
    if (!target || !this.displays.length) return target
    const found = findDisplay(target, this.displays)
    if (target.id !== undefined && displayId(found) === undefined) return
    return found && { index: found.index, id: target.id ?? displayId(found) }
  }

  reject(revision: number): number | undefined {
    if (revision !== this.revision || !this.pending) return
    this.revision++
    const active = this.rollback(this.pending)
    // A failed write restores just the index in the viewer. Remember its ID before
    // decoding starts so a later list can invalidate a frame at that same index.
    if (active?.id !== undefined) this.identity = active
    return active?.index
  }

  // The list can change on either side of a rejection. Keep an undrawn receipt
  // separate from the last picture so a late removal can still recover that picture.
  private rollback(requested: Display): Display | undefined {
    // On a reporting host a successful write can still be in transit to the capture
    // process. Neither the old picture nor a list of screens settles that switch.
    if (this.reports && this.receipt) {
      this.pending = this.locate(this.receipt) ?? this.receipt
      this.needsReport = true
      return
    }
    this.rejected = requested
    const receipt = this.locate(this.receipt)
    const active =
      receipt ??
      this.locate(this.confirmed) ??
      (this.displays.length === 1 ? this.locate(requested) : undefined)
    this.pending = active ? undefined : requested
    this.needsReport = !active
    if (!active) return
    this.receipt = receipt
    if (!receipt) this.confirmed = active
    return active
  }

  // Serialize RPC writes and coalesce further choices while one is outstanding. The opening
  // list alone doesn't tell us whether the host will ever send an active display report.
  async writeSelection(
    send: (index: number) => Promise<{ activeDisplayIndex: number; display?: Display } | undefined>,
    current: () => boolean,
  ): Promise<number | undefined> {
    if (this.writing) {
      this.queued = true
      return
    }
    this.writing = true
    try {
      do {
        this.queued = false
        if (!current() || !this.pending || this.needsReport) return
        const { index, id } = this.pending
        const revision = this.revision
        const confirmed = this.confirmed
        const result = await send(index).catch(() => undefined)
        if (!current()) return
        if (revision !== this.revision) {
          // A report for this write can precede its receipt while a return is queued.
          const reported =
            this.confirmed &&
            this.confirmed !== confirmed &&
            sameDisplay(this.confirmed, { index, id })
          if (
            this.queued &&
            !reported &&
            result?.activeDisplayIndex === index &&
            matchesDisplayId(id, displayId(result.display))
          ) {
            this.receipt = { index, id: id ?? displayId(result.display) }
            this.numbered = true
          }
          continue
        }
        if (result?.activeDisplayIndex !== index) return this.reject(revision)
        if (this.written(index, result.display)) return index
      } while (this.queued)
    } finally {
      this.writing = false
      this.queued = false
    }
  }

  // Only a serialized write to a receipt-only host can settle a rapid reversal.
  written(index: number, display?: Display): boolean {
    const target = this.pending
    if (!target || this.needsReport || target.index !== index) return false
    if (this.overlapping && !this.writing) return false
    const id = displayId(display)
    if (!matchesDisplayId(target.id, id)) return false
    target.id ??= id
    this.receipt = target
    if (this.reports) return false
    this.pending = undefined
    this.numbered = true
    this.replaced(index, [target])
    return true
  }

  presented(): void {
    if (!this.receipt) return
    this.confirmed = this.receipt
    this.receipt = undefined
  }

  // A list without an active screen may move the destination, but cannot confirm it.
  status(displays: readonly Display[], reselect?: (revision: number) => void): number | undefined {
    if (!displays.length) return
    this.displays = displays
    if (this.rejected) return this.rollback(this.rejected)?.index
    const selection = this.pending ?? this.receipt
    const target = selection ?? this.confirmed
    if (!target) return
    const current = displays.find((d) => d.index === target.index)
    const moved =
      target.id === undefined ? undefined : displays.find((d) => displayId(d) === target.id)
    if (moved?.index === target.index) return
    // A different ID at the old index is a replacement only if the original is gone.
    if (!moved && current && !selection) {
      const id = displayId(current)
      if (id !== undefined && id !== target.id) this.confirmed = { index: target.index, id }
      return
    }
    // An unnumbered entry is inconclusive. A missing index in a populated list retires
    // even a confirmed decoder, before its next output can re-enable input.
    if (current && target.id === undefined) return
    if (!moved && current && displayId(current) === undefined) return
    // Moving a successful selection does not undo its receipt.
    this.pending = { ...target, index: moved?.index ?? target.index }
    this.needsReport = !moved || (this.reports && !this.queued)
    // Older hosts never follow the list with an active display report.
    if (moved && !this.reports) {
      this.revision++
      if (this.writing) this.queued = true
      else reselect?.(this.revision)
    }
    return this.pending.index
  }

  report(index: number, displays: readonly Display[]): number {
    if (displays.length) this.displays = displays
    const pending = this.rejected ? undefined : (this.pending ?? this.receipt)
    this.rejected = undefined
    const previous = this.confirmed
    if (previous !== undefined) this.reports = true
    const switched = previous !== undefined && previous.index !== index
    if (displays.length || pending || switched) this.numbered = true
    this.confirmed = { index, id: displayId(this.displays.find((d) => d.index === index)) }
    if (pending) {
      // Remember the actual screen for rollback even when a later request is still pending.
      const wanted = findDisplay(pending, displays)
      if (wanted) {
        pending.index = wanted.index
        pending.id ??= displayId(wanted)
      }
      // While the return write is in flight, a repeat of the original screen
      // cannot cancel the unconfirmed receipt for the intervening switch.
      const repeatedDuringReturn =
        this.writing &&
        this.receipt &&
        previous &&
        sameDisplay(previous, this.confirmed) &&
        !sameDisplay(this.receipt, this.confirmed) &&
        (!displays.length || findDisplay(this.receipt, displays) !== undefined)
      if (
        (this.queued || repeatedDuringReturn || index !== pending.index) &&
        (wanted || !displays.length)
      ) {
        if (this.receipt && sameDisplay(this.receipt, this.confirmed)) this.receipt = undefined
        this.pending = pending
        return pending.index
      }
    }
    // A populated list without the target confirms that the host had to fall back.
    this.receipt = undefined
    this.pending = undefined
    // An index-only report still starts a decoder for the last known monitor.
    if (!displays.length && this.confirmed.id !== undefined) this.identity = this.confirmed
    this.revision++
    return index
  }

  accepts(index: number): boolean {
    if (this.pending) return false
    if (this.receipt) return this.receipt.index === index
    // Some single-stream hosts advertise a nonzero index but send video on zero.
    return (
      this.confirmed === undefined ||
      index === this.confirmed.index ||
      (!this.numbered && index === 0)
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
