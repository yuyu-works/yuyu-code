import type { ArtifactSummary, SessionSummary } from '../../../../../yuyu_kit/src/main/ets/model/DomainModels';
import type { SearchRoutine } from './LiveSessions';

export interface SearchGroups {
  sessions: SessionSummary[];
  artifacts: ArtifactSummary[];
  routines: SearchRoutine[];
}

export interface SearchPart {
  text: string;
  marked: boolean;
}

interface SearchRow<T> {
  item: T;
  title: string;
  metadata: string;
}

interface SearchRange {
  start: number;
  end: number;
}

function foldSearch(text: string): string {
  // Sigma must fold the same way in whole titles and individual code points.
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ');
}

function searchWords(query: string): string[] {
  return foldSearch(query).split(/\s+/).filter((word: string): boolean => word.length > 0);
}

function findRows<T>(rows: SearchRow<T>[], words: string[]): T[] {
  const titles: T[] = [];
  const metadata: T[] = [];
  for (const row of rows) {
    if (words.every((word: string): boolean => row.title.includes(word))) titles.push(row.item);
    else if (words.every((word: string): boolean => row.title.includes(word) || row.metadata.includes(word))) {
      metadata.push(row.item);
    }
  }
  return titles.concat(metadata);
}

export class SearchCatalog {
  private readonly sessions: SearchRow<SessionSummary>[];
  private readonly artifacts: SearchRow<ArtifactSummary>[];
  private readonly routines: SearchRow<SearchRoutine>[];

  constructor(sessions: SessionSummary[], artifacts: ArtifactSummary[], routines: SearchRoutine[], hostId: string | null) {
    this.sessions = sessions.filter((session: SessionSummary): boolean => !hostId || session.hostId === hostId)
      .sort((a: SessionSummary, b: SessionSummary): number => b.updatedAt - a.updatedAt)
      .map((session: SessionSummary): SearchRow<SessionSummary> => ({ item: session, title: foldSearch(session.title),
        metadata: foldSearch([session.projectName, session.projectPath, session.branch ?? ''].join('\n')) }));
    this.artifacts = artifacts.filter((artifact: ArtifactSummary): boolean => !hostId || artifact.hostId === hostId)
      .sort((a: ArtifactSummary, b: ArtifactSummary): number => b.updatedAt - a.updatedAt)
      .map((artifact: ArtifactSummary): SearchRow<ArtifactSummary> => ({ item: artifact, title: foldSearch(artifact.title),
        metadata: foldSearch(artifact.project) }));
    this.routines = routines.filter((routine: SearchRoutine): boolean => !hostId || routine.hostId === hostId)
      .map((routine: SearchRoutine): SearchRow<SearchRoutine> => ({ item: routine, title: foldSearch(routine.name),
        metadata: foldSearch(routine.prompt) }))
      .sort((a: SearchRow<SearchRoutine>, b: SearchRow<SearchRoutine>): number => a.title.localeCompare(b.title));
  }

  find(query: string): SearchGroups {
    const words = searchWords(query);
    return { sessions: findRows(this.sessions, words), artifacts: findRows(this.artifacts, words),
      routines: findRows(this.routines, words) };
  }
}

export function highlightSearch(text: string, query: string): SearchPart[] {
  if (text.length === 0) return [];
  const words = searchWords(query);
  if (words.length === 0) return [{ text, marked: false }];
  let folded = '';
  let offset = 0;
  const starts: number[] = [];
  const ends: number[] = [];
  let previousStart = 0;
  for (const point of text) {
    const part = foldSearch(point);
    const end = offset + point.length;
    // Keep accents attached to every folded unit of the preceding character, including Hangul syllables.
    if (part.length === 0) {
      for (let index = previousStart; index < ends.length; index++) ends[index] = end;
    } else {
      previousStart = ends.length;
    }
    for (let index = 0; index < part.length; index++) {
      starts.push(offset);
      ends.push(end);
    }
    folded += part;
    offset = end;
  }
  const ranges: SearchRange[] = [];
  for (const word of words) {
    let index = folded.indexOf(word);
    while (index >= 0) {
      ranges.push({ start: starts[index], end: ends[index + word.length - 1] });
      index = folded.indexOf(word, index + 1);
    }
  }
  ranges.sort((a: SearchRange, b: SearchRange): number => a.start - b.start);
  const merged: SearchRange[] = [];
  for (const range of ranges) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push(range);
  }
  const parts: SearchPart[] = [];
  offset = 0;
  for (const range of merged) {
    if (offset < range.start) parts.push({ text: text.slice(offset, range.start), marked: false });
    parts.push({ text: text.slice(range.start, range.end), marked: true });
    offset = range.end;
  }
  if (offset < text.length) parts.push({ text: text.slice(offset), marked: false });
  return parts;
}

export function conversationQueryReady(query: string): boolean {
  return Array.from(searchWords(query).join('')).length >= 2;
}
