// Counts what may have changed the requests a session waits with. The session's `updatedAt` does not
// say: the computer leaves it alone when a request is withdrawn, replaced or answered on another device.

import type { OpenRequest } from './OpenRequests';

function hostOf(fullSessionId: string): string {
  const slash = fullSessionId.indexOf('/');
  return slash > 0 ? fullSessionId.substring(0, slash) : '';
}

/** Session ids come with their computer, as `host/session`. */
export class RequestRounds {
  private all: number = 0;
  private hosts: Map<string, number> = new Map();
  private sessions: Map<string, number> = new Map();
  /** How many requests each session last waited with; one not in here waits with none. */
  private counts: Map<string, number> = new Map();

  /** What a session's requests are read at: they are read again once this is another. */
  of(sessionId: string): string {
    return `${this.all}.${this.hosts.get(hostOf(sessionId)) ?? 0}.${this.sessions.get(sessionId) ?? 0}`;
  }

  /** The requests of every session may be others now. */
  nextAll(): void {
    this.all += 1;
  }

  /** The requests of every session of a computer may be others now. */
  nextHost(hostId: string): void {
    this.hosts.set(hostId, (this.hosts.get(hostId) ?? 0) + 1);
  }

  next(sessionId: string): void {
    this.sessions.set(sessionId, (this.sessions.get(sessionId) ?? 0) + 1);
  }

  /**
   * Takes the number of requests each waiting session has now, all of them at once. Every change
   * counts, also one that is undone right after: another request may then wait in the place of the
   * one before.
   */
  counted(waiting: Map<string, number>): void {
    this.counts.forEach((_count: number, id: string): void => {
      if (!waiting.has(id)) this.next(id);
    });
    waiting.forEach((count: number, id: string): void => {
      const before = this.counts.get(id);
      if (before !== undefined && before !== count) this.next(id);
    });
    this.counts = new Map(waiting);
  }
}

/** Whether two reads found the same requests, so that nothing has to be drawn again. */
export function sameOpenRequests(a: OpenRequest[], b: OpenRequest[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b);
}
