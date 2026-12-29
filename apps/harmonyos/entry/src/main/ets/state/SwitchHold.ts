/**
 * What a switch shows while its flip is being saved. The flip shows at once and is held until the data agrees
 * or the saving is over; from then on the switch shows what is really on.
 */
export class SwitchHold {
  private wanted: boolean | undefined = undefined;
  private round: number = 0;

  shows(real: boolean): boolean {
    return this.wanted === undefined ? real : this.wanted;
  }

  /**
   * The system's switch also reports a change when the data moves it, which must not be saved again. Gives the
   * number of the flip, or 0 for such a report.
   */
  flip(next: boolean, real: boolean): number {
    if (next === this.shows(real)) return 0;
    this.wanted = next;
    this.round += 1;
    return this.round;
  }

  /** The data changed: a flip it agrees with is done. */
  follow(real: boolean): void {
    if (this.wanted === real) this.wanted = undefined;
  }

  /** The saving of a flip is over, whether it worked or not. */
  over(round: number): void {
    if (round === this.round) this.wanted = undefined;
  }
}
