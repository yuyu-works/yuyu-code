/** Control and video travel separately. Frames carry an index but no display ID or switch token. */
export class RemoteDesktopPictureTarget {
  private confirmed?: number
  private pending?: number
  private numbered = false
  private identity?: { index: number; id: number }
  revision = 0

  select(index: number): number {
    this.pending = index
    return ++this.revision
  }

  reject(revision: number): number | undefined {
    if (revision !== this.revision || this.pending === undefined) return
    this.revision++
    this.pending = undefined
    return this.confirmed
  }

  report(index: number, displays: readonly { index: number }[]): number {
    const pending = this.pending
    // A populated list can also confirm the host fell back after the target was unplugged.
    if (pending !== undefined && index !== pending) {
      if (!displays.length || displays.some((d) => d.index === pending)) return pending
    }
    const switched = this.confirmed !== undefined && this.confirmed !== index
    if (displays.length || pending !== undefined || switched) this.numbered = true
    this.revision++
    this.pending = undefined
    this.confirmed = index
    return index
  }

  accepts(index: number): boolean {
    if (this.pending !== undefined) return false
    // Some single-stream hosts advertise a nonzero index but send video on zero.
    return (
      this.confirmed === undefined || index === this.confirmed || (!this.numbered && index === 0)
    )
  }

  replaced(index: number, displays: readonly { index: number; id: number }[]): boolean {
    const id = displays.find((d) => d.index === index)?.id
    if (id === undefined || !Number.isSafeInteger(id) || id < 0) return false
    const previous = this.identity
    this.identity = { index, id }
    return previous?.index === index && previous.id !== id
  }
}
