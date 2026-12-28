import type { ConversationRow, MarkdownSpan } from '../../../../../yuyu_kit/src/main/ets/index';

/** A reply can span multiple rows. Only one block needs a layout controller for the current jump. */
export interface TranscriptHit {
  rowId: string;
  block: number;
  cell: string;
  column: number;
  line: number;
  anchor: string;
}

// Search offsets refer to the source message. Markdown delimiters do not occupy space in Text.
export function transcriptHit(rows: ConversationRow[], entryId: string, pos: number, session: string): TranscriptHit | null {
  if (!Number.isInteger(pos) || pos < 0) return null;
  let cursor = 0;
  for (const row of rows) {
    const entry = row.entries[0];
    if (row.work || entry?.id !== entryId || !row.markdown || !entry.text) continue;
    const source = entry.text;
    const anchor = `transcript:${encodeURIComponent(session)}:${encodeURIComponent(row.id)}:hit`;
    for (let block = 0; block < row.markdown.length; block++) {
      const part = row.markdown[block];
      const code = part.code;
      if (code) {
        const start = source.indexOf(code, cursor);
        if (start < 0) continue;
        cursor = start + code.length;
        if (pos < cursor) {
          const line = code.slice(0, Math.max(0, pos - start)).split('\n').length - 1;
          return { rowId: row.id, block, cell: '', column: 0, line, anchor };
        }
        continue;
      }
      const locate = (spans: MarkdownSpan[], cell: string): TranscriptHit | null => {
        let column = 0;
        for (const span of spans) {
          if (!span.text) continue;
          const start = source.indexOf(span.text, cursor);
          const before = span.style === 'link' ? 3 : span.style === 'code' ? 1 : 0;
          if (start >= 0) {
            cursor = start + span.text.length;
            if (pos < cursor) {
              return { rowId: row.id, block, cell, column: column + before + Math.max(0, pos - start), line: -1, anchor };
            }
          }
          column += before + span.text.length + (span.style === 'code' ? 1 : 0);
        }
        return null;
      };
      const hit = locate(part.spans, '');
      if (hit) return hit;
      const table = part.rows ?? [];
      for (let r = 0; r < table.length; r++) {
        for (let c = 0; c < table[r].length; c++) {
          const match = locate(table[r][c], `/${r}/${c}`);
          if (match) return match;
        }
      }
    }
  }
  return null;
}
