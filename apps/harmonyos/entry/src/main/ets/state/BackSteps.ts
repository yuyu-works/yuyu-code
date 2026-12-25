/**
 * The one order of going back. Everything that opens over a page or inside one is a step here while it is open, and
 * the step opened last closes first: the dialog or menu, then the page inside a page, then the page itself. The
 * arrow of a page is such a step too, so the arrow and the system's back do the same.
 */
interface BackStep {
  id: number;
  /** The tab it opened in, for one that is not over the whole app. */
  tab: number;
  over: boolean;
  go: () => void;
}

export class BackSteps {
  /** The tab that shows. */
  tab: number = 0;
  private clock: number = 0;
  private steps: BackStep[] = [];

  /** The next number of the order. A page takes one too, so it can be told apart from what opened before it. */
  tick(): number {
    this.clock += 1;
    return this.clock;
  }

  /** `over` is for what lies over the pages, such as a dialog: it closes before a page opened under it. */
  open(go: () => void, over: boolean = false): number {
    const id = this.tick();
    this.steps.push({ id, tab: this.tab, over, go });
    return id;
  }

  close(id: number): void {
    this.steps = this.steps.filter((step: BackStep): boolean => step.id !== id);
  }

  /** Goes one step back inside `page`, the number of the page that shows, or inside the tab without one. */
  back(page?: number): boolean {
    for (let i = this.steps.length - 1; i >= 0; i--) {
      const step = this.steps[i];
      if (step.over || (page === undefined ? step.tab === this.tab : step.id > page)) {
        step.go();
        return true;
      }
    }
    return false;
  }
}

export const backSteps: BackSteps = new BackSteps();
