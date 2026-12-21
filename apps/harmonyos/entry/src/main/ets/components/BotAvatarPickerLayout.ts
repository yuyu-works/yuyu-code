export interface AvatarPickerLayout {
  compact: boolean;
  sideBySide: boolean;
  listHeight: number;
}

/** Use the sheet's bounds so split windows and large text get the same treatment as a short phone. */
export function avatarPickerLayout(
  width: number,
  height: number,
  topInset: number,
  headHeight: number,
  roomTop: number = 0,
): AvatarPickerLayout {
  // The parent may have already placed part or all of the status bar outside the sheet.
  const available = height - Math.max(0, topInset - Math.max(0, roomTop));
  // A full preview and tabs take about 200 vp before the list even starts.
  const compact = height > 0 && (available < 480 || (width > height && available < 620));
  // Leave room for four labeled characters and four swatches on each row.
  const sideBySide = compact && width >= 520;
  // Keep 12 vp above the sheet and 12 vp between its header and the scroll view.
  const listHeight = height > 0 && headHeight > 0
    ? Math.max(0, Math.min(480, available - headHeight - 24))
    : 480;
  return { compact, sideBySide, listHeight };
}
