import type { MarkdownSpan } from './Markdown';
import type { ThreadRefTarget } from './MarkdownLinks';
import type { ThreadRefMark } from './ThreadRefs';

/** The mark occupies the first UTF-16 unit. A long press also covers the title and host. */
export interface ThreadRefRange {
  start: number;
  end: number;
  target: ThreadRefTarget;
  mark: ThreadRefMark;
}

export type InlineMathForm = 'image' | 'error' | 'padded';

function inlineLength(span: MarkdownSpan, linkText: (span: MarkdownSpan) => string,
  mathForm: (span: MarkdownSpan) => InlineMathForm): number {
  if (span.threadRef?.role === 'mark') return 1;
  // ArkUI counts two units for the symbol and one for the narrow space after it.
  if (span.style === 'link') return 3 + linkText(span).length;
  if (span.style !== 'code') return span.text.length;
  if (span.inlineMath === true) {
    const form = mathForm(span);
    if (form === 'image') return 1;
    if (form === 'error') return span.text.length;
  }
  return span.text.length + 2;
}

/** Walk the placed spans in the same order as the Text component. */
export function threadRefRanges(spans: MarkdownSpan[], linkText: (span: MarkdownSpan) => string,
  mathForm: (span: MarkdownSpan) => InlineMathForm): ThreadRefRange[] {
  const ranges: ThreadRefRange[] = [];
  let at = 0;
  for (const span of spans) {
    const end = at + inlineLength(span, linkText, mathForm);
    const part = span.threadRef;
    if (part?.view !== undefined) {
      const last = ranges[ranges.length - 1];
      if (part.role === 'mark') {
        ranges.push({ start: at, end, target: part.target, mark: part.view.mark });
      } else if (last !== undefined && last.end === at) {
        last.end = end;
      }
    }
    at = end;
  }
  return ranges;
}
