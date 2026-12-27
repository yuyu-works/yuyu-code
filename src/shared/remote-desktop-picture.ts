type Display = { index: number; id?: number }

function displayId(display?: Display): number | undefined {
  const id = display?.id
  return id !== undefined && Number.isSafeInteger(id) && id >= 0 ? id : undefined
}

function matchesDisplayId(expected?: number, actual?: number): boolean {
  return expected === undefined || actual === undefined || expected === actual
}

/** Control and video travel separately. Frames carry an index but no display ID or switch token. */
export class RemoteDesktopPictureTarget {
  private confirmed?: number
  private pending?: Display
  private receipt?: Display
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
    // On older hosts the last successful write is the only rollback point until a frame draws.
    if (this.receipt && !this.reports) this.confirmed = this.receipt.index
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
        const result = await send(index).catch(() => undefined)
        if (!current()) return
        if (revision !== this.revision) {
          // A receipt-only host has switched even if the user already chose another screen.
          // Keep the rollback point without admitting frames while the next write is pending.
          if (
            this.queued &&
            !this.reports &&
            result?.activeDisplayIndex === index &&
            matchesDisplayId(id, displayId(result.display))
          ) {
            this.confirmed = index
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
    if (this.overlapping && (this.reports || !this.writing)) return false
    const id = displayId(display)
    if (!matchesDisplayId(target.id, id)) return false
    target.id ??= id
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
    this.needsReport = !this.queued || !moved
    if (moved) target.index = moved.index
    return target.index
  }

  report(index: number, displays: readonly Display[]): number {
    const pending = this.pending ?? this.receipt
    this.receipt = undefined
    if (this.confirmed !== undefined) this.reports = true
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
      if ((this.queued || index !== pending.index) && (wanted || !displays.length)) {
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
