// Who uses a computer now, for the buttons that stop them and hand it back. The computer takes both by
// session, and answers a session that does not have it as if that had worked. So the phone looks for the
// sessions first, and looks again afterwards.

import { HostCallError } from '../state/HostSessions';
import type { HostSessions } from '../state/HostSessions';
import type { LiveSessionRequest, LiveSessionUpdate } from '../state/LiveSessions';

/** How often an open page looks again: no event says that a session took the computer. */
const LOOK_EVERY_MS = 3000;
/** How long one answer may take. A dead line can hold a request for much longer. */
const ANSWER_MS = 8000;

export interface ComputerUser {
  sessionId: string;
  title: string;
  /** The app it uses; empty before its first. */
  app: string;
  /** The user took the app over, so the agent waits for them to hand it back. */
  heldByYou: boolean;
}

/** `unknown` is not `idle`: the computer did not say, so a session may well be using it. */
export type ComputerUseState = 'checking' | 'idle' | 'inUse' | 'unknown';

export interface ComputerUseReading {
  state: ComputerUseState;
  users: ComputerUser[];
  /** Why the computer could not say who uses it, or not for every session. */
  failure?: Error;
  canStop: boolean;
  canHandBack: boolean;
}

export function unreadComputerUse(): ComputerUseReading {
  return { state: 'checking', users: [], canStop: false, canHandBack: false };
}

/** Keeps up with who uses the computer while its page is open, and carries out the page's two buttons. */
export class ComputerUseWatch {
  reading: ComputerUseReading = unreadComputerUse();
  /** Used the computer when last heard of, but could not be read since. */
  private unread: ComputerUser[] = [];
  private looks: number = 0;
  private ordering: boolean = false;
  private round: number = 0;
  private timer: ReturnType<typeof setTimeout> | undefined = undefined;
  private readonly host: () => HostSessions;
  private readonly wanted: () => boolean;
  private readonly onChange: (reading: ComputerUseReading) => void;

  /** `host` throws while the computer is not connected; `wanted` is false while there is nothing to look for. */
  constructor(host: () => HostSessions, wanted: () => boolean, onChange: (reading: ComputerUseReading) => void) {
    this.host = host;
    this.wanted = wanted;
    this.onChange = onChange;
  }

  /** Looks now, and then every few seconds until `unwatch`. */
  watch(): void {
    this.unwatch();
    void this.keepLooking(this.round);
  }

  unwatch(): void {
    this.round++;
    clearTimeout(this.timer);
  }

  private async keepLooking(round: number): Promise<void> {
    if (!this.wanted()) {
      this.looks++;
      this.unread = [];
      if (this.reading.state !== 'checking') this.show(unreadComputerUse());
    } else if (!this.ordering) {
      await this.look();
    }
    if (round !== this.round) return;
    this.timer = setTimeout((): void => { void this.keepLooking(round); }, LOOK_EVERY_MS);
  }

  async look(): Promise<void> {
    const look = ++this.looks;
    const before = this.known();
    const users: ComputerUser[] = [];
    const unread: ComputerUser[] = [];
    const failures: Error[] = [];
    try {
      const host = this.host();
      const asked = new Set<string>();
      const read = async (sessionId: string): Promise<void> => {
        if (asked.has(sessionId)) return;
        asked.add(sessionId);
        try {
          const session = (await ask(host, host.wire.sessionState(sessionId))).sessionState;
          const computer = session?.computer ?? null;
          if (session === undefined || computer === null || computer.elsewhere) return;
          users.push({ sessionId, title: session.title, app: computer.app ?? '', heldByYou: computer.heldByYou });
        } catch (err) {
          // Deleted since, and its turn ended with it.
          if (err instanceof HostCallError && err.code === 'not_found') return;
          failures.push(asError(err));
          unread.push(...before.filter((user: ComputerUser): boolean => user.sessionId === sessionId));
        }
      };
      // The phone's list has no routine runs or workflow steps, which use the computer as chats do.
      const listed = ask(host, host.wire.hostRunningWork())
        .then((update: LiveSessionUpdate): Promise<void[]> => Promise.all((update.workingSessionIds ?? []).map(read)));
      const mine = host.wire.runningSessionIds().concat(before.map((user: ComputerUser): string => user.sessionId));
      await Promise.all([
        listed.catch((err: Object): void => { failures.push(asError(err)); }),
        ...mine.map(read),
      ]);
    } catch (err) {
      failures.push(asError(err));
      unread.push(...before);
    }
    if (look !== this.looks) return;
    this.unread = unread;
    this.show({
      state: users.length > 0 ? 'inUse' : failures.length > 0 ? 'unknown' : 'idle',
      users,
      failure: failures[0],
      // Not knowing is no reason to lock the button: a press looks again.
      canStop: users.length > 0 || failures.length > 0,
      canHandBack: users.concat(unread).some(heldByYou),
    });
  }

  /** Stops every session that uses the computer. False when none does; throws why when one may go on. */
  stop(): Promise<boolean> {
    return this.order((): boolean => true,
      (host: HostSessions, sessionId: string): LiveSessionRequest => host.wire.computerStop(sessionId));
  }

  /** Hands back every app the user took over. False when there is none; throws why when one may still be theirs. */
  handBack(): Promise<boolean> {
    return this.order(heldByYou,
      (host: HostSessions, sessionId: string): LiveSessionRequest => host.wire.computerHandBack(sessionId));
  }

  private async order(
    concerns: (user: ComputerUser) => boolean,
    request: (host: HostSessions, sessionId: string) => LiveSessionRequest,
  ): Promise<boolean> {
    const host = this.host();
    let refusals: Error[] = [];
    let ordered = false;
    this.ordering = true;
    try {
      // The sessions already known are told at once. The look after that finds the ones that started since.
      for (let turn = 0; turn < 2; turn++) {
        const users = this.known().filter(concerns);
        refusals = [];
        await Promise.all(users.map(async (user: ComputerUser): Promise<void> => {
          try {
            await ask(host, request(host, user.sessionId));
          } catch (err) {
            refusals.push(asError(err));
          }
        }));
        ordered = ordered || users.length > 0;
        await this.look();
        if (this.reading.failure !== undefined || !this.known().some(concerns)) break;
      }
    } finally {
      this.ordering = false;
    }
    if (this.reading.failure !== undefined) throw refusals[0] ?? this.reading.failure;
    if (this.known().some(concerns)) throw refusals[0] ?? new Error('');
    return ordered;
  }

  private known(): ComputerUser[] {
    return this.reading.users.concat(this.unread);
  }

  private show(reading: ComputerUseReading): void {
    this.reading = reading;
    this.onChange(reading);
  }
}

function heldByYou(user: ComputerUser): boolean {
  return user.heldByYou;
}

function asError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

/** As `host.call`, for an answer someone waits for. */
async function ask(host: HostSessions, request: LiveSessionRequest): Promise<LiveSessionUpdate> {
  let late = false;
  const timer = setTimeout((): void => {
    late = true;
    host.cancelRequest(request.id);
  }, ANSWER_MS);
  try {
    return await host.call(request);
  } catch (err) {
    throw late ? new HostCallError('timeout', 'Request timed out') : err;
  } finally {
    clearTimeout(timer);
  }
}
