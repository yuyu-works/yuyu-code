// Pure slide geometry and desktop-aligned typography scaling helpers for ArtifactSlidesViewer.
// Coordinates match desktop slides.css / artifact-slides.ts (1280x720 for 16:9, 960x720 for 4:3).

export interface SlideTypographyMetrics {
  readonly BASE_LINE_HEIGHT: number;
  readonly ELEMENT_TEXT_LINE_HEIGHT: number;
  readonly BULLET_LINE_HEIGHT: number;
  readonly TABLE_LINE_HEIGHT: number;
  readonly TITLE_LINE_HEIGHT: number;
  readonly DISPLAY_LINE_HEIGHT: number;
  readonly QUOTE_LINE_HEIGHT: number;
  readonly STAT_VALUE_LINE_HEIGHT: number;

  readonly DEFAULT_ELEMENT_TEXT_PX: number;
  readonly DEFAULT_ELEMENT_TABLE_PX: number;

  readonly LAYOUT_TITLE_PX: number;
  readonly LAYOUT_COVER_TITLE_PX: number;
  readonly LAYOUT_SECTION_TITLE_PX: number;
  readonly LAYOUT_SUBTITLE_PX: number;
  readonly LAYOUT_BULLET_PX: number;
  readonly LAYOUT_SUB_BULLET_PX: number;
  readonly LAYOUT_COLUMN_HEADING_PX: number;
  readonly LAYOUT_COLUMN_TEXT_PX: number;
  readonly LAYOUT_CAPTION_PX: number;
  readonly LAYOUT_QUOTE_PX: number;
  readonly LAYOUT_ATTRIBUTION_PX: number;
  readonly LAYOUT_STAT_VALUE_PX: number;
  readonly LAYOUT_STAT_LABEL_PX: number;
  readonly LAYOUT_TABLE_PX: number;
  readonly LAYOUT_TABLE_DENSE_PX: number;
  readonly LAYOUT_TABLE_DENSE_ROW_THRESHOLD: number;

  readonly SLIDE_PAD_TOP_PX: number;
  readonly SLIDE_PAD_HORIZONTAL_PX: number;
  readonly SLIDE_PAD_BOTTOM_PX: number;
  readonly TITLE_MIN_HEIGHT_PX: number;
  readonly TITLE_MARGIN_BOTTOM_PX: number;
  readonly BODY_GAP_PX: number;
  readonly COLUMN_GAP_PX: number;
  readonly COVER_GAP_PX: number;
  readonly ACCENT_WIDTH_PX: number;
  readonly ACCENT_HEIGHT_PX: number;
  readonly QUOTE_MARGIN_X_PX: number;
  readonly QUOTE_GAP_PX: number;
  readonly FIGURE_GAP_PX: number;
  readonly STAT_GAP_PX: number;
}

export const SLIDE_TYPOGRAPHY: SlideTypographyMetrics = {
  BASE_LINE_HEIGHT: 1.3,
  ELEMENT_TEXT_LINE_HEIGHT: 1.2,
  BULLET_LINE_HEIGHT: 1.35,
  TABLE_LINE_HEIGHT: 1.3,
  TITLE_LINE_HEIGHT: 1.15,
  DISPLAY_LINE_HEIGHT: 1.08,
  QUOTE_LINE_HEIGHT: 1.25,
  STAT_VALUE_LINE_HEIGHT: 1.1,

  DEFAULT_ELEMENT_TEXT_PX: 28,
  DEFAULT_ELEMENT_TABLE_PX: 20,

  LAYOUT_TITLE_PX: 50,
  LAYOUT_COVER_TITLE_PX: 71,
  LAYOUT_SECTION_TITLE_PX: 60,
  LAYOUT_SUBTITLE_PX: 36,
  LAYOUT_BULLET_PX: 32,
  LAYOUT_SUB_BULLET_PX: 28,
  LAYOUT_COLUMN_HEADING_PX: 36,
  LAYOUT_COLUMN_TEXT_PX: 32,
  LAYOUT_CAPTION_PX: 21,
  LAYOUT_QUOTE_PX: 53,
  LAYOUT_ATTRIBUTION_PX: 28,
  LAYOUT_STAT_VALUE_PX: 78,
  LAYOUT_STAT_LABEL_PX: 28,
  LAYOUT_TABLE_PX: 25,
  LAYOUT_TABLE_DENSE_PX: 20,
  LAYOUT_TABLE_DENSE_ROW_THRESHOLD: 10,

  SLIDE_PAD_TOP_PX: 51,
  SLIDE_PAD_HORIZONTAL_PX: 77,
  SLIDE_PAD_BOTTOM_PX: 64,
  TITLE_MIN_HEIGHT_PX: 115,
  TITLE_MARGIN_BOTTOM_PX: 20,
  BODY_GAP_PX: 38,
  COLUMN_GAP_PX: 14,
  COVER_GAP_PX: 20,
  ACCENT_WIDTH_PX: 102,
  ACCENT_HEIGHT_PX: 8,
  QUOTE_MARGIN_X_PX: 51,
  QUOTE_GAP_PX: 28,
  FIGURE_GAP_PX: 14,
  STAT_GAP_PX: 8,
};

export interface SlideFittedSize {
  width: number;
  height: number;
  scale: number;
}

/**
 * Fits a slide of logical dimensions `slideWidth x slideHeight` into `availableWidth x availableHeight`
 * while preserving aspect ratio and never overflowing either axis.
 */
export function fitSlideSize(
  availableWidth: number,
  availableHeight: number,
  slideWidth: number,
  slideHeight: number,
): SlideFittedSize {
  if (!Number.isFinite(availableWidth) || !Number.isFinite(availableHeight) ||
    !Number.isFinite(slideWidth) || !Number.isFinite(slideHeight) ||
    availableWidth <= 0 || availableHeight <= 0 ||
    slideWidth <= 0 || slideHeight <= 0) {
    return { width: 0, height: 0, scale: 0 };
  }
  const scale = Math.min(availableWidth / slideWidth, availableHeight / slideHeight);
  return {
    width: slideWidth * scale,
    height: slideHeight * scale,
    scale,
  };
}

export function slideElementTextFontPx(explicitSizePx?: number): number {
  if (explicitSizePx !== undefined && Number.isFinite(explicitSizePx) && explicitSizePx > 0) {
    return explicitSizePx;
  }
  return SLIDE_TYPOGRAPHY.DEFAULT_ELEMENT_TEXT_PX;
}

export function slideTableFontPx(
  explicitSizePx: number | undefined,
  rowCount: number,
  isElementTable: boolean,
): number {
  if (explicitSizePx !== undefined && Number.isFinite(explicitSizePx) && explicitSizePx > 0) {
    return explicitSizePx;
  }
  if (isElementTable) return SLIDE_TYPOGRAPHY.DEFAULT_ELEMENT_TABLE_PX;
  return rowCount > SLIDE_TYPOGRAPHY.LAYOUT_TABLE_DENSE_ROW_THRESHOLD
    ? SLIDE_TYPOGRAPHY.LAYOUT_TABLE_DENSE_PX
    : SLIDE_TYPOGRAPHY.LAYOUT_TABLE_PX;
}

export function slideVp(px: number, scale: number): number {
  if (!Number.isFinite(px) || !Number.isFinite(scale) || scale <= 0) return 0;
  return px * scale;
}

/**
 * Formats a slide-coordinate font size in `vp` scaled strictly with `scale` so system font scaling
 * cannot break slide layout proportions.
 */
export function slideFontVpStr(sizePx: number, scale: number): string {
  const vp = slideVp(sizePx, scale);
  return `${(vp > 0 ? vp : 0).toFixed(2)}vp`;
}

export function slideLineHeightVpStr(
  sizePx: number,
  scale: number,
  lineHeightMultiplier: number,
): string {
  if (!Number.isFinite(lineHeightMultiplier) || lineHeightMultiplier <= 0) return '0.00vp';
  const vp = slideVp(sizePx, scale) * lineHeightMultiplier;
  return `${(vp > 0 ? vp : 0).toFixed(2)}vp`;
}
