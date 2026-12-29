/**
 * Computes the scroll offset needed to keep a focused input field inside the
 * transcript Scroll viewport (above the soft keyboard), or `null` when it already fits.
 */
export function scrollOffsetToShowField(
  currentY: number,
  viewportTop: number,
  viewportHeight: number,
  fieldTop: number,
  fieldHeight: number,
  margin: number = 16,
): number | null {
  if (viewportHeight <= 0 || fieldHeight <= 0) return null;
  const pad = Math.min(margin, Math.max(0, (viewportHeight - fieldHeight) / 2));
  const relTop = fieldTop - viewportTop;
  const relBottom = relTop + fieldHeight;
  if (relBottom > viewportHeight - pad) {
    return Math.max(0, currentY + (relBottom - (viewportHeight - pad)));
  }
  if (relTop < pad) {
    return Math.max(0, currentY + (relTop - pad));
  }
  return null;
}
