/** Where a conversation was being read when the page of its workflow took its place. */
export interface ReadingPlace {
  sessionId: string;
  entryId: string;
  /** How much of that entry's row was out of sight, in vp. */
  above: number;
  expandedKeys: string[];
}

interface PlaceLeft {
  width: number;
  offset: number;
}

// The screen can turn while a video covers a thread. The text then takes fewer lines, the list draws in to fit
// them, and turning back does not undo that.
export class ThreadPlace {
  private width = 0;
  private drawnIn = 0;
  private left: PlaceLeft | undefined = undefined;

  // False when the list only drew in to its end, because the text got shorter or the page taller.
  scrolled(dy: number, byHand: boolean, atEnd: boolean): boolean {
    if (!byHand && dy < 0 && atEnd) {
      this.drawnIn -= dy;
      return false;
    }
    if (dy !== 0) this.left = undefined;
    return true;
  }

  // Returns the offset to go back to when the page has the width again that it was read at.
  laidOut(width: number, offset: number): number | undefined {
    const before = offset + this.drawnIn;
    this.drawnIn = 0;
    if (width === this.width) return undefined;
    const back = this.left?.width === width ? this.left.offset : undefined;
    if (back !== undefined) {
      this.left = undefined;
    } else if (this.left === undefined && this.width > 0) {
      this.left = { width: this.width, offset: before };
    }
    this.width = width;
    return back;
  }
}
