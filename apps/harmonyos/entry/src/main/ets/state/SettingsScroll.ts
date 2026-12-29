/** How far down each page was left, of You or by its route: one that is opened starts at its top, one gone back to keeps its place. */
export class SettingsScroll<Page> {
  private offsets: Map<Page, number> = new Map();

  opened(page: Page): void {
    this.offsets.delete(page);
  }

  moved(page: Page, offset: number): void {
    // Pulled past the top, a page reports less than nothing.
    this.offsets.set(page, Math.max(0, offset));
  }

  offsetOf(page: Page): number {
    return this.offsets.get(page) ?? 0;
  }

  clear(): void {
    this.offsets.clear();
  }
}
