/**
 * The one order of going back. Everything that opens over a page or inside one is a step here while it is open, and
 * the step opened last closes first: the dialog or menu, then the page inside a page, then the page itself. The
 * arrow of a page is such a step too, so the arrow and the system's back do the same.
 */
interface BackStep {
  id: number;
  /** The tab it opened in, for one that is not over the whole app. */
  tab: number;
  page?: number;
  over: boolean;
  covers: boolean;
  go: () => void;
}

export class BackSteps {
  /** The tab that shows. */
  tab: number = 0;
  /** The visible route in the shell. Its number stays the same when brought forward. */
  page?: number;
  private clock: number = 0;
  private steps: BackStep[] = [];
  private panels: Set<() => boolean> = new Set();
  private observers: Set<() => void> = new Set();

  /** The next number of the order. A page takes one too, so it can be told apart from what opened before it. */
  tick(): number {
    this.clock += 1;
    return this.clock;
  }

  /** `over` is for what lies over the pages, such as a dialog: it closes before a page opened under it. */
  open(go: () => void, over: boolean = false, covers: boolean = false): number {
    const id = this.tick();
    this.steps.push({ id, tab: this.tab, page: this.page, over, covers, go });
    if (covers) this.notifyCover();
    return id;
  }

  private visible(step: BackStep): boolean {
    return step.over || (step.page === this.page && (step.page !== undefined || step.tab === this.tab));
  }

  /** An overlay blocks the page. Navigation arrows (including in a docked column) do not. */
  get covered(): boolean {
    return this.steps.some((step: BackStep): boolean => step.covers && this.visible(step)) ||
      Array.from(this.panels).some((current: () => boolean): boolean => current());
  }

  registerPanel(current: () => boolean): () => void {
    this.panels.add(current);
    return (): void => { this.panels.delete(current); };
  }

  watchCover(cancel: () => void): () => void {
    this.observers.add(cancel);
    return (): void => { this.observers.delete(cancel); };
  }

  notifyCover(): void {
    this.observers.forEach((cancel: () => void): void => cancel());
  }

  close(id: number): void {
    this.steps = this.steps.filter((step: BackStep): boolean => step.id !== id);
  }

  /** Goes one step back inside `page`, the number of the page that shows, or inside the tab without one. */
  back(page?: number, overlaysOnly: boolean = false): boolean {
    for (let i = this.steps.length - 1; i >= 0; i--) {
      const step = this.steps[i];
      if (overlaysOnly && !step.covers && !step.over) continue;
      if (!step.over && step.page !== this.page) continue;
      if (step.over || (page === undefined ? step.tab === this.tab : step.id > page)) {
        step.go();
        return true;
      }
    }
    return false;
  }
}

export const backSteps: BackSteps = new BackSteps();
