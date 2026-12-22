// A Markdown text without its marks, to paste into a chat or a mail (#408).

import { parseMarkdown } from './Markdown';
import type { MarkdownBlock, MarkdownSpan } from './Markdown';

function plainSpans(spans: ReadonlyArray<MarkdownSpan>): string {
  let out = '';
  for (let i = 0; i < spans.length; i++) {
    const label = spans[i].text;
    // Only web and mail addresses mean anything outside the app. The parser leaves out the kind "web".
    const kind = spans[i].linkKind ?? 'web';
    const address = kind === 'web' || kind === 'mailto' ? (spans[i].url ?? '').replace(/^mailto:/i, '') : '';
    if (address.length === 0 || label === address) out += label;
    else out += label.length > 0 ? `${label} (${address})` : address;
  }
  return out;
}

function plainItem(block: MarkdownBlock): string {
  const indent = '  '.repeat(block.level ?? 0);
  let bullet = `${block.marker === undefined || block.task !== undefined || block.marker === '•' ? '-' : block.marker} `;
  if (block.task !== undefined) bullet += block.task ? '[x] ' : '[ ] ';
  return indent + (block.continued === true ? '  ' : bullet) +
    plainSpans(block.spans).split('\n').join(`\n${indent}  `);
}

/** Line breaks, list markers and the links' addresses stay; a table's cells come apart by tabs. */
export function markdownPlainText(markdown: string): string {
  const blocks = parseMarkdown(markdown);
  let out = '';
  let afterItem = false;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const item = block.kind === 'list';
    let line = '';
    if (item) line = plainItem(block);
    else if (block.kind === 'code') line = block.code ?? '';
    else if (block.kind === 'table') {
      line = (block.rows ?? []).map((row: MarkdownSpan[][]): string =>
        row.map((cell: MarkdownSpan[]): string => plainSpans(cell)).join('\t')).join('\n');
    } else line = plainSpans(block.spans);
    line = line.replace(/^\n+|\n+$/g, '');
    if (line.trim().length === 0) continue;
    if (out.length > 0) out += item && afterItem ? '\n' : '\n\n';
    out += line;
    afterItem = item;
  }
  return out;
}
