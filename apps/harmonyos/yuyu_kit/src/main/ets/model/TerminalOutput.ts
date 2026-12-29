// Joins a terminal's replay with the output that follows it, so a screen draws each character once.
// docs/terminals.md has the rule, which is the same for every client.

/** What the screen does next: starts over from `replay`, which is never acknowledged, when there is
 * one, and then draws `output` and acknowledges it. */
export interface TerminalOutputStep {
  replay: string | null;
  output: string;
}

/**
 * The host answers `terminals.attach` with everything the terminal has printed until then, and
 * sends what it prints next as `terminal.data`, both on one ordered channel. So output that comes
 * before the answer is in the replay already, and output after it is new. `answered` tells the
 * moment the answer starts to arrive: a long replay comes in parts, with new output between them.
 */
export class TerminalOutput {
  private mark: number = 0;
  // The answer has started: what comes from now on is not in the replay.
  private placed: boolean = false;
  private hasReplay: boolean = false;
  // Output from before the answer, kept only for an attach that fails.
  private before: string = '';
  // Output from after the answer started, while the rest of the replay is still on its way.
  private held: string = '';
  // A `terminal.replay` that came after the answer started, newer than the attach's own.
  private newer: string | null = null;

  /** An attach goes out. An earlier one no longer counts; the number names this one. */
  attach(): number {
    this.mark++;
    this.placed = false;
    this.hasReplay = false;
    this.clear();
    return this.mark;
  }

  /** The answer to an attach starts to arrive. */
  answered(mark: number): void {
    if (mark === this.mark) this.placed = true;
  }

  /** A `terminal.data` event. Null when nothing is to be drawn now. */
  data(data: string): TerminalOutputStep | null {
    if (this.placed && this.hasReplay) return { replay: null, output: data };
    if (this.placed) this.held += data;
    else this.before += data;
    return null;
  }

  /** A `terminal.replay` event. One from before the answer is older than the attach's replay. */
  replay(replay: string): TerminalOutputStep | null {
    if (!this.placed) return null;
    if (this.hasReplay) return { replay, output: '' };
    this.newer = replay;
    this.held = '';
    return null;
  }

  /** An attach returned. Null when a later one replaced it. */
  attached(mark: number, replay: string): TerminalOutputStep | null {
    if (mark !== this.mark || this.hasReplay) return null;
    const step: TerminalOutputStep = { replay: this.newer ?? replay, output: this.held };
    this.placed = true;
    this.hasReplay = true;
    this.clear();
    return step;
  }

  /** An attach failed, so no replay holds what came: all of it is drawn. Null when a later one replaced it. */
  failed(mark: number): TerminalOutputStep | null {
    if (mark !== this.mark || this.hasReplay) return null;
    const step: TerminalOutputStep = { replay: null, output: this.before + this.held };
    this.placed = true;
    this.hasReplay = true;
    this.clear();
    return step;
  }

  private clear(): void {
    this.before = '';
    this.held = '';
    this.newer = null;
  }
}
