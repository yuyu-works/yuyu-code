import type { GitHubRepoSlug } from './GitFilesModels';
import type { MarkdownBlock, MarkdownSpan } from './Markdown';

export interface GitHubReference extends GitHubRepoSlug {
  kind: 'pr' | 'issue';
  number: number;
  url: string;
  href: string;
  key: string;
  label: string;
}

export function parseGitHubReference(href: string): GitHubReference | null {
  const match = /^https:\/\/(?:www\.)?github\.com\/([a-zA-Z0-9][\w-]{0,99})\/([\w.-]{1,100})\/(pull|issues)\/(\d{1,15})(?:[/?#][^\s\\]*)?$/.exec(href);
  if (match === null) return null;
  // Browsers remove dot segments before navigation, including mixed encoded spellings.
  const path = href.split(/[?#]/, 1)[0];
  if (/\/(?:\.|%2e){1,2}(?:\/|$)/i.test(path)) return null;
  const owner = match[1];
  const repo = match[2];
  const number = Number(match[4]);
  if (repo === '.' || repo === '..' || repo.startsWith('-') || number < 1) return null;
  const label = owner + '/' + repo + '#' + number;
  return {
    owner, repo, number, href, label,
    kind: match[3] === 'pull' ? 'pr' : 'issue',
    url: 'https://github.com/' + owner + '/' + repo + '/' + match[3] + '/' + number,
    // GitHub also serves a pull request under its issue address.
    key: label.toLowerCase(),
  };
}

function part(span: MarkdownSpan, text: string, url?: string): MarkdownSpan {
  return {
    text, url, style: url === undefined ? span.style : 'link',
    bold: span.bold || span.style === 'strong', italic: span.italic || span.style === 'emphasis',
    strike: span.strike || span.style === 'strike',
  };
}

/** Only split prose. In particular, a link label must never override its destination. */
export function linkGitHubMentions(spans: MarkdownSpan[], project?: GitHubRepoSlug): MarkdownSpan[] {
  if (!spans.some(s => s.text.includes('#'))) return spans;
  const result: MarkdownSpan[] = [];
  for (const span of spans) {
    if (span.style === 'code' || span.style === 'link' || span.code || !span.text.includes('#')) {
      result.push(span);
      continue;
    }
    const mention = /(?<![\p{L}\p{N}_/&#.-])(?:([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([\w.-]{1,100}))?#(\d{1,9})(?![\p{L}\p{N}_-])/gu;
    let start = 0;
    let match: RegExpExecArray | null;
    while ((match = mention.exec(span.text)) !== null) {
      const owner = match[1] ?? project?.owner;
      const repo = match[2] ?? project?.repo;
      if (owner === undefined || repo === undefined) continue;
      const ref = parseGitHubReference('https://github.com/' + owner + '/' + repo + '/issues/' + match[3]);
      if (ref === null || ref.owner !== owner || ref.repo !== repo) continue;
      if (match.index > start) result.push(part(span, span.text.slice(start, match.index)));
      result.push(part(span, match[0], ref.url));
      start = mention.lastIndex;
    }
    if (start === 0) result.push(span);
    else if (start < span.text.length) result.push(part(span, span.text.slice(start)));
  }
  return result;
}

export function gitHubReferencesIn(blocks: MarkdownBlock[], project?: GitHubRepoSlug): GitHubReference[] {
  const refs = new Map<string, GitHubReference>();
  const collect = (spans: MarkdownSpan[]): void => {
    for (const span of linkGitHubMentions(spans, project)) {
      if (span.style !== 'link' || span.image || span.code || span.url === undefined) continue;
      const ref = parseGitHubReference(span.url);
      if (ref !== null && !refs.has(ref.key)) refs.set(ref.key, ref);
    }
  };
  for (const block of blocks) {
    if (block.kind === 'code') continue;
    collect(block.spans);
    for (const row of block.rows ?? []) row.forEach(collect);
  }
  return Array.from(refs.values());
}
