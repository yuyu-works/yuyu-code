// Tracks edits to a routine's prompt so leaving the field only saves real changes,
// adopts newer remote text when untouched, and preserves unsaved edits across failures.

export interface RoutinePromptSaveAttempt {
  id: number;
  prompt: string;
}

export class RoutinePromptEdit {
  text: string;
  base: string;
  private confirmed: string;
  private lastSaveId: number | null = null;
  private lastConfirmedId: number = 0;
  private nextSaveId: number = 0;

  constructor(prompt: string = '') {
    this.text = prompt;
    this.base = prompt;
    this.confirmed = prompt;
  }

  reset(prompt: string): void {
    this.text = prompt;
    this.base = prompt;
    this.confirmed = prompt;
    this.lastSaveId = null;
    this.lastConfirmedId = 0;
    this.nextSaveId = 0;
  }

  /** Follows a newer prompt from the computer when untouched and not focused. */
  sync(remote: string, focused: boolean): boolean {
    if (focused || this.text !== this.base || remote === this.base) {
      return false;
    }
    this.text = remote;
    this.base = remote;
    this.confirmed = remote;
    return true;
  }

  /**
   * Returns the prompt to save with its attempt id, or null when nothing changed
   * or the draft was cleared to whitespace.
   */
  commit(remote: string, canSync: boolean): RoutinePromptSaveAttempt | null {
    if (this.text === this.base) {
      if (canSync && remote !== this.base) {
        this.text = remote;
        this.base = remote;
        this.confirmed = remote;
      }
      return null;
    }
    if (this.text.trim().length === 0) {
      this.text = remote;
      this.base = remote;
      this.confirmed = remote;
      this.lastSaveId = null;
      return null;
    }
    this.nextSaveId += 1;
    const id = this.nextSaveId;
    const prompt = this.text;
    this.base = prompt;
    this.lastSaveId = id;
    return { id, prompt };
  }

  /**
   * Records a confirmed save so a late failure or earlier response cannot undo it.
   * Returns true when this response is the newest confirmed save.
   */
  succeeded(id: number, prompt: string): boolean {
    const isLatest = id > this.lastConfirmedId;
    if (isLatest) {
      this.lastConfirmedId = id;
      this.confirmed = prompt;
    }
    if (this.lastSaveId === id) {
      this.lastSaveId = null;
    }
    return isLatest;
  }

  /**
   * Marks a failed save attempt so the unconfirmed text counts as unsaved again
   * without disturbing a newer save.
   */
  failed(id: number): void {
    if (this.lastSaveId !== id) return;
    this.lastSaveId = null;
    this.base = this.confirmed;
  }
}
