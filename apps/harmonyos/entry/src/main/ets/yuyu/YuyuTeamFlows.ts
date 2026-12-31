// Keeps the flow whose pages are open over the app: it hands on what they show and what the user taps, and has the flow
// look again from time to time.

import type { TeamDigitEntry } from './YuyuTeamDigits';
import type { TeamFlow, TeamFlowHost, TeamStage, TeamStepView } from './YuyuTeamFlow';

/** Shows steps. */
export interface TeamFlowsHost extends TeamFlowHost {
  /** What the pages show from now on, or null when they are closed. */
  show(view: TeamStepView | null): void;
}

/** A step takes no taps before this. The second tap of a double one was meant for the step before. */
const SETTLING_MS = 500;
/** The time that is left shows on some pages. */
const TICK_MS = 1000;

export class TeamFlows implements TeamStage {
  readonly host: TeamFlowsHost;
  readonly reminders: Map<string, number> = new Map<string, number>();
  readonly entries: Map<string, TeamDigitEntry> = new Map<string, TeamDigitEntry>();
  private flow: TeamFlow | null = null;
  /** Makes the one that opens once this one is closed. */
  private next: (() => TeamFlow) | null = null;
  /** What shows, as text. */
  private shown = '';
  private stepId = '';
  private stepSince = 0;
  private isInFront = true;
  /** Goes up whenever the one that looks again from time to time has to begin anew. */
  private round = 0;

  constructor(host: TeamFlowsHost) {
    this.host = host;
  }

  get isOpen(): boolean {
    return this.flow !== null;
  }

  /** Opens the pages of a flow in place of what is open. */
  open(flow: TeamFlow): void {
    this.flow?.end();
    this.flow = flow;
    this.stepId = '';
    this.update();
    if (this.flow === flow && !this.host.isBlocked() && !flow.needsUpdate()) flow.begin();
    this.follow();
  }

  /** The same, but not before the pages that are open now are closed. Only the last one of these waits. */
  openAfter(make: () => TeamFlow): void {
    if (this.flow === null) {
      this.open(make());
    } else {
      this.next = make;
    }
  }

  /** In the background nothing is looked at. */
  setInFront(isInFront: boolean): void {
    if (this.isInFront !== isInFront) {
      this.isInFront = isInFront;
      this.update();
      this.follow();
    }
  }

  /** Has the pages show how things stand. The app calls it whenever something about a team is different. */
  update(): void {
    const { flow } = this;
    if (flow !== null && this.host.isBlocked()) {
      // The same step shows again after that.
      this.stepId = '';
      if (this.shown.length > 0) {
        this.shown = '';
        this.host.show(null);
      }
      return;
    }
    if (flow !== null && !flow.needsUpdate()) flow.settle();
    if (flow === null || flow !== this.flow) {
      return;
    }
    const view = flow.view();
    if (view === null) {
      this.close();
      return;
    }
    const stepId = flow.needsUpdate() ? 'update-required' : `${view.id} ${view.question?.title ?? ''}`;
    if (stepId !== this.stepId) {
      this.stepId = stepId;
      this.stepSince = this.host.now();
    }
    const text = JSON.stringify(view);
    if (text !== this.shown) {
      this.shown = text;
      this.host.show(view);
    }
  }

  close(): void {
    if (this.flow !== null) {
      this.flow.end();
      this.flow = null;
      this.shown = '';
      this.round++;
      this.host.show(null);
      const { next } = this;
      if (next !== null) {
        this.next = null;
        this.open(next());
      }
    }
  }

  press(act: string, id: string = ''): void {
    const passed = this.host.now() - this.stepSince;
    if (this.host.isBlocked() || (passed >= 0 && passed < SETTLING_MS)) {
      return;
    }
    this.flow?.press(act, id);
    this.update();
  }

  goBack(): void {
    this.flow?.goBack();
    this.update();
  }

  type(text: string): void {
    this.flow?.type(text);
    this.update();
  }

  erase(): void {
    this.flow?.erase();
    this.update();
  }

  goToGroup(index: number): void {
    this.flow?.goToGroup(index);
    this.update();
  }

  /** What a camera reads from this phone, or ''. */
  code(): string {
    return this.flow?.code() ?? '';
  }

  private follow(): void {
    const round = ++this.round;
    if (this.flow !== null && this.isInFront) {
      this.tick(round);
      void this.look(this.flow, round);
    }
  }

  private tick(round: number): void {
    this.host.after(TICK_MS, (): void => {
      if (round === this.round) {
        this.update();
        this.tick(round);
      }
    });
  }

  private async look(flow: TeamFlow, round: number): Promise<void> {
    while (round === this.round && !flow.needsUpdate()) {
      const pause = this.host.isBlocked() ? TICK_MS : await flow.look();
      this.update();
      await new Promise<void>((resolve: () => void): void => this.host.after(pause, resolve));
    }
  }
}
