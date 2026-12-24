// Three groups of five digits, as they are typed one after the other.

import type { TeamExpectedDigits } from '../../../../../yuyu_kit/src/main/ets/index';

/** What a full group turned out to be. The others are ''. */
export type TeamGroupResult = '' | 'right' | 'wrong';

const GROUPS = 3;
const LENGTH = 5;

export class TeamDigitEntry {
  readonly groups: string[] = ['', '', ''];
  /** The one that takes what is typed. */
  active = 0;

  results(expected: TeamExpectedDigits | null): TeamGroupResult[] {
    return this.groups.map((group: string, index: number): TeamGroupResult =>
      group.length < LENGTH || expected === null ? '' : expected.matches(group, index) ? 'right' : 'wrong');
  }

  /** Goes to a group. Those after the first that is not right have to wait. */
  go(index: number, expected: TeamExpectedDigits): void {
    this.active = Math.min(index, this.firstOpen(expected));
  }

  /**
   * Takes digits that were typed one by one, or pasted for the group at hand or for all three. A group that is full
   * and wrong starts anew.
   */
  type(text: string, expected: TeamExpectedDigits): void {
    const typed = text.replace(/\s/g, '');
    if (!/^[0-9]+$/.test(typed)) {
      return;
    }
    const { groups } = this;
    if (typed.length === 1) {
      this.active = this.firstOpen(expected);
      const group = groups[this.active];
      groups[this.active] = group.length < LENGTH ? group + typed :
        expected.matches(group, this.active) ? group : typed;
    } else if (typed.length === LENGTH) {
      groups[this.active] = typed;
    } else if (typed.length === GROUPS * LENGTH) {
      groups.forEach((_: string, index: number): void => {
        groups[index] = typed.substring(index * LENGTH, (index + 1) * LENGTH);
      });
    } else {
      return;
    }
    if (groups[this.active].length === LENGTH) {
      this.active = this.firstOpen(expected);
    }
  }

  /** Takes the last digit away. A group that is empty after that hands over to the one before it. */
  erase(): void {
    const { groups } = this;
    groups[this.active] = groups[this.active].slice(0, -1);
    if (groups[this.active].length === 0 && this.active > 0) {
      this.active--;
    }
  }

  /** The first group that is not right yet, or the last one. */
  private firstOpen(expected: TeamExpectedDigits): number {
    const index = this.groups.findIndex((group: string, at: number): boolean => !expected.matches(group, at));
    return index < 0 ? GROUPS - 1 : index;
  }
}
