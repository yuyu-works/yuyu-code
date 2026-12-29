import { parseMarkdown } from './Markdown';
import type { MarkdownSpan } from './Markdown';
import { parseWorkbookDocument, sheetColumnName } from './ArtifactModels';

function escape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function spans(parts: MarkdownSpan[]): string {
  return parts.map(part => {
    if (part.image === true && part.url !== undefined) {
      return '<img alt="' + escape(part.text) + '" src="' + escape(part.url) + '">';
    }
    const tag = part.style === 'strong' ? 'strong' : part.style === 'emphasis' ? 'em' :
      part.style === 'strike' ? 's' : part.style === 'code' ? 'code' : 'span';
    return '<' + tag + '>' + escape(part.text).replace(/!\[([^\]]*)\]\(([^\s)]+)\)/g, '<img alt="$1" src="$2">') + '</' + tag + '>';
  }).join('');
}

function paper(body: string, dark: boolean): string {
  return '<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:6%;font:16px/1.55 system-ui;background:' +
    (dark ? '#0e0e10;color:#eee' : '#fff;color:#222') +
    '}img{max-width:100%}pre,td,p{overflow-wrap:anywhere;white-space:pre-wrap}td{padding:4px;border:1px solid #8886}' +
    'h1,h2,h3{line-height:1.2}article{padding:5%;margin-bottom:24px;border:1px solid #8885;min-height:45vh}' +
    '.columns{display:flex;gap:5%}.columns>*{flex:1}iframe{border:0;width:100%;height:70vh}</style>' + body;
}

export function documentPaper(source: string, dark: boolean): string {
  return paper(parseMarkdown(source, { allowReplyCards: false }).map(block => {
    if (block.kind === 'table') return '<table>' + (block.rows ?? []).map(row =>
      '<tr>' + row.map(cell => '<td>' + spans(cell) + '</td>').join('') + '</tr>').join('') + '</table>';
    if (block.kind === 'code') return '<pre>' + escape(block.code ?? '') + '</pre>';
    if (block.kind === 'rule') return '<hr>';
    const tag = block.kind === 'heading' ? 'h' + block.level : block.kind === 'quote' ? 'blockquote' : 'p';
    return '<' + tag + '>' + (block.marker ? escape(block.marker) + ' ' : '') + spans(block.spans) + '</' + tag + '>';
  }).join(''), dark);
}

interface Bullet { text: string; bullets?: string[] }
interface SlideColumn { heading?: string; text?: string; bullets?: (string | Bullet)[] }
interface Slide extends SlideColumn {
  title?: string; subtitle?: string; image?: string; alt?: string; caption?: string;
  left?: SlideColumn; right?: SlideColumn; quote?: string; attribution?: string;
  stats?: {value: string; label?: string}[]; columns?: string[]; rows?: string[][];
}
function column(value: SlideColumn): string {
  return '<section><h3>' + escape(value.heading ?? '') + '</h3>' + escape(value.text ?? '') +
    (value.bullets ?? []).map(b => '<p>• ' + (typeof b === 'string' ? escape(b) :
      escape(b.text) + (b.bullets ?? []).map(s => '<br>　• ' + escape(s)).join('')) + '</p>').join('') + '</section>';
}
export function slidesPaper(source: string): string {
  const deck = JSON.parse(source) as {theme?: string; slides: Slide[]};
  return paper(deck.slides.map(s => '<article><h1>' + escape(s.title ?? '') + '</h1>' +
    escape(s.subtitle ?? '') + column(s) + (s.left && s.right ? '<div class="columns">' + column(s.left) + column(s.right) + '</div>' : '') +
    (s.image ? '<img src="' + escape(s.image) + '" alt="' + escape(s.alt ?? '') + '">' : '') +
    escape(s.caption ?? '') + (s.quote ? '<blockquote>' + escape(s.quote) + '</blockquote>' + escape(s.attribution ?? '') : '') +
    (s.stats ?? []).map(stat => '<h2>' + escape(stat.value) + '</h2>' + escape(stat.label ?? '')).join('') +
    (s.columns ? '<table>' + [s.columns].concat(s.rows ?? []).map(row => '<tr>' +
      row.map(cell => '<td>' + escape(cell) + '</td>').join('') + '</tr>').join('') + '</table>' : '') + '</article>').join(''), deck.theme === 'dark');
}

export function canvasPaper(source: string, dark: boolean): string {
  const canvas = JSON.parse(source) as { pages: { name?: string; file: string }[] };
  return paper(canvas.pages.map(page => '<h3>' + escape(page.name ?? '') + '</h3><iframe sandbox src="' +
    escape(page.file) + '"></iframe>').join(''), dark);
}

export function sheetPaper(source: string, dark: boolean): string {
  const book = parseWorkbookDocument(source);
  if (book === null || book.sheets.length === 0) {
    return paper('<p>Spreadsheet</p>', dark);
  }
  const sheet = book.sheets[0];
  const maxCols = Math.min(sheet.colCount, 8);
  const maxRows = Math.min(sheet.rowCount, 24);
  let html = '<h3>' + escape(book.title ?? sheet.name) + '</h3><table><tr><th></th>';
  for (let c = 0; c < maxCols; c++) {
    html += '<th>' + escape(sheetColumnName(c)) + '</th>';
  }
  html += '</tr>';
  for (let r = 0; r < maxRows; r++) {
    html += '<tr><th>' + String(r + 1) + '</th>';
    for (let c = 0; c < maxCols; c++) {
      const cell = sheet.cellMap[`${r},${c}`];
      const text = cell !== undefined ? cell.formatted : '';
      const fillStyle = cell?.style.fill !== undefined ? ` style="background:${escape(cell.style.fill)}"` : '';
      html += `<td${fillStyle}>${escape(text)}</td>`;
    }
    html += '</tr>';
  }
  html += '</table>';
  return paper(html, dark);
}
