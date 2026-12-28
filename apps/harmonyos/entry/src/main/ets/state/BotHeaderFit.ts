// Who gets the room in the header of a Bot's chat: the title first, then the words of the button for its tasks.

/** The title keeps room for this many characters. */
export const TITLE_CHARS: number = 6;

/** The widths in the header, in vp. */
export interface BotHeaderWidths {
  /** The whole header, 0 until it was measured. */
  header: number;
  /** All that is neither the title's text nor the button: insets, gaps, the back arrow, the picture. */
  taken: number;
  title: number;
  /** `TITLE_CHARS` of the widest characters at the title's size. */
  titleRoom: number;
  /** The button with its words. */
  button: number;
}

/** Whether the button shows only its icon, so that the title can be read. */
export function headerButtonIconOnly(widths: BotHeaderWidths): boolean {
  if (widths.header <= 0) return false;
  return widths.header - widths.taken - widths.button < Math.min(widths.title, widths.titleRoom);
}
