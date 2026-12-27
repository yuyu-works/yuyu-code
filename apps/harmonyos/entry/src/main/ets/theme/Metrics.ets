// The measures, type and motion the rebuilt pages share, kept in one place. Sizes are vp.

import { LengthMetrics } from '@kit.ArkUI';

/** Home's list. Nothing a finger can tap is under 44, and a Bot stands clearly above a session. */
export class HomeSize {
  static readonly bot: number = 68;
  static readonly face: number = 48;
  static readonly row: number = 44;
  static readonly part: number = 36;
  static readonly edge: number = 16;
  /** A project's or a computer's mark. */
  static readonly mark: number = 24;
  /** Where the sessions of a project start. */
  static readonly session: number = 50;
  /** Where the work sessions under a Bot's row in a project start: at the Bot's name. */
  static readonly work: number = 77;
  /** Where a Bot's chats start. */
  static readonly chat: number = 66;
  /** Around the row open beside the list. */
  static readonly selectedInset: number = 6;
  static readonly selectedRadius: number = 14;
  /** The room a mark takes at a row's end, so they line up. */
  static readonly endMark: number = 18;
  /** Rows of a computer that is away. */
  static readonly dimmed: number = 0.62;
}

export class TypeSize {
  static readonly tabTitle: number = 28;
  static readonly navTitle: number = 17;
  static readonly title: number = 17;
  static readonly row: number = 16;
  static readonly detail: number = 15;
  static readonly facts: number = 13;
  static readonly small: number = 12;
}

export class BarSize {
  static readonly top: number = 52;
  static readonly button: number = 44;
  static readonly drawerButton: number = 42;
  static readonly avatar: number = 36;
  static readonly edge: number = 16;
  static readonly gap: number = 8;
}

export class DrawerSize {
  static readonly radius: number = 38;
  /** The same for the system's sheets, which log a complaint each time they are drawn without one. */
  static readonly corners: LengthMetrics = LengthMetrics.vp(38);
  static readonly cardRadius: number = 30;
  static readonly cardWidth: number = 384;
  static readonly cardGap: number = 8;
  static readonly cardMargin: number = 12;
  static readonly groupRadius: number = 22;
  /** Left free under the status bar. */
  static readonly topGap: number = 8;
}

export class MenuSize {
  static readonly radius: number = 22;
  static readonly padding: number = 6;
  static readonly rowRadius: number = 16;
  static readonly minWidth: number = 224;
  static readonly row: number = 44;
}

/** Milliseconds. */
export class Motion {
  static readonly fold: number = 220;
  static readonly bar: number = 150;
  static readonly press: number = 120;
  static readonly drawerOpen: number = 420;
  static readonly drawerClose: number = 320;
  static readonly drawerSettle: number = 360;
  static readonly reduced: number = 180;
}
