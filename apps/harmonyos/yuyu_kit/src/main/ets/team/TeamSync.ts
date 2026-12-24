// The teams of one account on one server, as this device has them. What was saved shows at once, and stays when nobody
// can be asked. Whatever changes a team waits its turn, so two passes never write the same files.

import { AccountError } from '../protocol/AccountClient';
import type { AccountRequest, AccountResponse, ServerSigner } from '../protocol/AccountClient';
import type { TeamContent, TeamContentNotice, TeamSavedContent, TeamWaitingDevice } from './TeamContent';
import { asTeamRequestError, TeamApi } from './TeamHttp';
import type { TeamListing, TeamSender } from './TeamHttp';
import { TeamPass, TeamSigner } from './TeamPass';
import type { TeamConnection, TeamPassEnd, TeamPlace, TeamWork } from './TeamPass';
import type { TeamRecord } from './TeamRecord';
import { isTeamAwaited, TeamStoreError } from './TeamStore';
import type { TeamFarewell, TeamKeys, TeamScopeKeys, TeamSecret, TeamStore } from './TeamStore';

/** Why nothing new is opened in a team or project, and since when, in milliseconds. */
export interface TeamPause {
  reason: string;
  at: number;
  /** The user had it checked again since, and it did not pass. */
  isStillWrong: boolean;
}

/** A team the way pages show it. */
export interface TeamSnapshot {
  teamId: string;
  name: string;
  connection: TeamConnection;
  /** Why nothing of the team is left on this device, or null. */
  farewell: TeamFarewell | null;
  /**
   * `lost` when this device was approved once and its keys did not come along, as after a move to another phone.
   * `unknown` while its files cannot be read.
   */
  approval: 'approved' | 'none' | 'lost' | 'unknown';
  /** What the record calls this device, or '' as long as it is not approved. */
  deviceId: string;
  /** The server is being restored from a backup, or was a short time ago and does not know the team again yet. */
  isRestoring: boolean;
  /** Everything is being checked again from the start. */
  isChecking: boolean;
  /** By project, and as '' for the team itself. */
  pauses: Map<string, TeamPause>;
  content: TeamContent | null;
}

/** What came of asking a server which teams there are. */
export type TeamListAnswer = 'waiting' | 'told' | 'failed';

export interface TeamSyncOptions {
  place: TeamPlace;
  store: TeamStore;
  /** Sends a request as the account. */
  sender: TeamSender;
  signer: () => Promise<ServerSigner>;
  /** In milliseconds. */
  now: () => number;
  /** Runs something later, unless the result is called first. */
  after: (delayMs: number, run: () => void) => () => void;
  /** The team to ask about before all others, or ''. */
  first: () => string;
  /** Something that `teams` tells may be different now. */
  changed: () => void;
}

interface Entry {
  work: TeamWork;
  listing: TeamListing | null;
  connection: TeamConnection;
  isChecking: boolean;
  /** Since when each scope was paused that did not pass the last time the user had it checked. */
  checked: Map<string, number>;
  /** What is not saved yet. */
  hasNewRows: boolean;
  hasNewKeys: boolean;
  /** The content as it was saved last, without its time, and that time. */
  savedText: string;
  savedAt: number;
  /** Which refresh asked about it last. */
  askedIn: number;
}

const CONTENT_FORMAT = 1;
const MOST_REQUESTS = 6;
/** How often a team is looked at in a row while its records refer to more than the server gives. */
const MOST_LOOKS = 3;
/** How far the saved time of a content that stays the same may fall behind. */
const SAVE_AGAIN_MS = 10 * 60 * 1000;
/** After this long a server takes as many requests again as before. */
const REST_MS = 60 * 1000;

/** Lets only so many requests out at once: a first pass over a big team has hundreds. */
function inTurn(sender: TeamSender, most: number): TeamSender {
  const waiting: (() => void)[] = [];
  let running = 0;
  return async (request: AccountRequest): Promise<AccountResponse> => {
    if (running < most) {
      running++;
    } else {
      await new Promise<void>((resolve: () => void): void => {
        waiting.push(resolve);
      });
    }
    try {
      return await sender(request);
    } finally {
      const next = waiting.shift();
      if (next !== undefined) {
        next();
      } else {
        running--;
      }
    }
  };
}

/** Waits for all of it, and only then fails if any of it did. */
async function allDone<T>(work: Promise<T>[]): Promise<void> {
  for (const end of await Promise.allSettled(work)) {
    if (end.status === 'rejected') {
      throw end.reason as Error;
    }
  }
}

function readContent(text: string | null): TeamSavedContent | null {
  if (text === null) {
    return null;
  }
  const file = JSON.parse(text) as { format: number; content: TeamSavedContent };
  return file.format === CONTENT_FORMAT ? file.content : null;
}

/**
 * Without the requests whose time ran out since they were read. One whose time was up before that, by a clock that is
 * wrong, still waits as long as the server says so.
 */
function upToDate(view: TeamContent, now: number): TeamContent {
  const isOver = ({ expiresAt }: TeamWaitingDevice): boolean => view.savedAt < expiresAt && expiresAt <= now;
  return view.waiting.some(isOver) ?
    { ...view, waiting: view.waiting.filter((device: TeamWaitingDevice): boolean => !isOver(device)) } : view;
}

function timeless(content: TeamSavedContent): string {
  return JSON.stringify({ ...content, view: { ...content.view, savedAt: 0 } });
}

function wipe(keys: TeamKeys): void {
  keys.content.bytes().fill(0);
  keys.device?.signSeed.bytes().fill(0);
  keys.device?.kemSecret.bytes().fill(0);
  keys.scopes.forEach((scope: TeamScopeKeys): void => {
    scope.keys.forEach((key: TeamSecret): void => {
      key.bytes().fill(0);
    });
  });
}

export class TeamSync {
  private readonly place: TeamPlace;
  private readonly store: TeamStore;
  private readonly sender: TeamSender;
  private readonly signer: TeamSigner;
  private readonly now: () => number;
  private readonly after: (delayMs: number, run: () => void) => () => void;
  private readonly first: () => string;
  private readonly changed: () => void;
  private readonly entries = new Map<string, Entry>();
  /** Teams whose files cannot be read now, with their names if the server told. Nothing is written over them. */
  private readonly unreadable = new Map<string, string>();
  private tail: Promise<void> = Promise.resolve();
  /** A refresh that has not begun yet. */
  private next: Promise<void> | null = null;
  private isNextQuiet = true;
  /** How many there were so far. */
  private refreshes = 0;
  private answer: TeamListAnswer = 'waiting';
  /** Ends each wait for an answer. */
  private readonly asking = new Set<() => void>();
  private isClosed = false;

  constructor(options: TeamSyncOptions) {
    this.place = options.place;
    this.store = options.store;
    const { sender, signer } = options;
    this.sender = inTurn((request: AccountRequest): Promise<AccountResponse> =>
      this.untilClosed((): Promise<AccountResponse> => sender(request)), MOST_REQUESTS);
    this.signer = new TeamSigner((): Promise<ServerSigner> => this.untilClosed(signer));
    this.now = options.now;
    this.after = options.after;
    this.first = options.first;
    this.changed = options.changed;
  }

  /** Every team there is something to say about, by name. */
  teams(): TeamSnapshot[] {
    const unread = [...this.unreadable].map(([teamId, name]): TeamSnapshot => ({
      teamId, name, connection: 'waiting', farewell: null, approval: 'unknown', deviceId: '', isRestoring: false,
      isChecking: false, pauses: new Map<string, TeamPause>(), content: null,
    }));
    return [...this.entries.values()].map((entry: Entry): TeamSnapshot => this.snapshot(entry)).concat(unread)
      .sort((a: TeamSnapshot, b: TeamSnapshot): number =>
        a.name.localeCompare(b.name) || a.teamId.localeCompare(b.teamId));
  }

  /** Whether the server has said which teams there are. Without teams that is all there is to know. */
  listAnswer(): TeamListAnswer {
    return this.answer;
  }

  /** Shows what was saved, before anybody is asked. */
  open(): Promise<void> {
    return this.inOrder(async (): Promise<void> => {
      const teams = await this.store.teams();
      await allDone(teams.map((teamId: string): Promise<Entry | null> => this.entry(teamId, '')));
      this.show();
    });
  }

  /** Brings every team up to date. Calls that come before it begins share one. `isQuiet` when nobody waits for it. */
  refresh(isQuiet: boolean = false): Promise<void> {
    this.isNextQuiet = this.isNextQuiet && isQuiet;
    this.next = this.next ?? this.inOrder((): Promise<void> => {
      const quiet = this.isNextQuiet;
      this.next = null;
      this.isNextQuiet = true;
      return this.refreshAll(quiet);
    });
    return this.next;
  }

  /** Checks a team again from its first commit on, however long that takes. A pause ends when all of it passes. */
  resync(teamId: string): Promise<void> {
    const entry = this.entries.get(teamId);
    if (entry === undefined) {
      return Promise.resolve();
    }
    entry.isChecking = true;
    this.changed();
    return this.inOrder(async (): Promise<void> => {
      try {
        const api = new TeamApi(this.sender, true, false, (): Promise<void> => this.wait(REST_MS));
        const listings = await this.list(api);
        if (listings !== null) {
          await this.bring(teamId, api, listings, true);
        }
        if (entry.connection === 'online') {
          entry.checked = new Map([...entry.work.saved.keys.scopes]
            .map(([scope, { faultAt }]): [string, number] => [scope, faultAt]));
        }
      } finally {
        entry.isChecking = false;
        this.changed();
      }
    });
  }

  /** Somebody has read a notice, which does not come up again. */
  dismiss(teamId: string, noticeId: string): Promise<void> {
    const entry = this.entries.get(teamId);
    const content = entry?.work.content ?? null;
    if (entry === undefined || content === null || content.dismissed.includes(noticeId)) {
      return Promise.resolve();
    }
    const notices = content.view.notices.map((notice: TeamContentNotice): TeamContentNotice =>
      ({ ...notice, isNew: notice.isNew && notice.id !== noticeId }));
    entry.work.content = {
      ...content, view: { ...content.view, notices }, dismissed: [...content.dismissed, noticeId],
    };
    this.changed();
    return this.inOrder((): Promise<void> => this.save(entry));
  }

  /** Takes a team off this device: one the account is no longer in, or one that its server no longer has. */
  remove(teamId: string): Promise<void> {
    return this.inOrder(async (): Promise<void> => {
      const entry = this.entries.get(teamId);
      const isGone = entry !== undefined && (entry.work.saved.farewell !== null ||
        entry.work.saved.keys.scopes.get('')?.fault === 'team_missing');
      if (isGone) {
        await this.store.forget(teamId);
        this.entries.delete(teamId);
        this.changed();
      }
    });
  }

  /** Ends all of it when another account or server takes over. From now on nothing is saved or shown any more. */
  close(): Promise<void> {
    this.isClosed = true;
    this.asking.forEach((stop: () => void): void => stop());
    return this.inOrder(async (): Promise<void> => {
      this.entries.forEach(({ work }: Entry): void => wipe(work.saved.keys));
      this.entries.clear();
      this.unreadable.clear();
    });
  }

  /** Asks the server, and stops waiting for the answer when all of this ends. */
  private untilClosed<T>(ask: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve: (answer: T) => void, reject: (error: Error) => void): void => {
      const stop = (): void => reject(new AccountError('cancelled'));
      if (this.isClosed) {
        stop();
        return;
      }
      this.asking.add(stop);
      ask().then(resolve, reject).finally((): void => {
        this.asking.delete(stop);
      });
    });
  }

  private wait(delayMs: number): Promise<void> {
    return this.untilClosed((): Promise<void> => new Promise<void>((resolve: () => void): void => {
      this.after(delayMs, resolve);
    }));
  }

  private inOrder(run: () => Promise<void>): Promise<void> {
    const turn = this.tail.then(run);
    this.tail = turn.catch((): void => {
      // Whoever asked for it hears about it.
    });
    return turn;
  }

  /** The account's teams on the server, or null after taking down why they cannot be told. */
  private async list(api: TeamApi): Promise<TeamListing[] | null> {
    try {
      return await api.teams();
    } catch (error) {
      const { trouble } = asTeamRequestError(error);
      if (trouble === 'refused') {
        // A server that has no teams refuses the list itself.
        this.answer = 'told';
      } else if (this.answer === 'waiting') {
        this.answer = 'failed';
      }
      this.entries.forEach((entry: Entry): void => {
        entry.connection = trouble === 'signed-out' ? 'signed-out' : 'offline';
      });
      this.show();
      return null;
    }
  }

  private async refreshAll(isQuiet: boolean): Promise<void> {
    const api = new TeamApi(this.sender, true, isQuiet);
    const listings = await this.list(api);
    if (listings === null) {
      return;
    }
    // They show up together. One that cannot be opened is tried again below, where that counts.
    await Promise.allSettled(listings.map(({ id, name }: TeamListing): Promise<Entry | null> => this.entry(id, name)));
    this.answer = 'told';
    this.show();
    const ids = new Set([
      ...listings.map(({ id }: TeamListing): string => id), ...this.entries.keys(), ...this.unreadable.keys(),
    ]);
    await this.bringAll([...ids], api, listings);
  }

  /**
   * Brings teams up to date, one after the other: the open one, and then those that were looked at the longest ago.
   * When the server was asked enough, the others wait for the next time.
   */
  private async bringAll(ids: string[], api: TeamApi, listings: TeamListing[]): Promise<void> {
    this.refreshes++;
    const first = this.first();
    const turnOf = (teamId: string): number => teamId === first ? -1 : this.entries.get(teamId)?.askedIn ?? 0;
    const inTurn = ids.map((teamId: string): [string, number] => [teamId, turnOf(teamId)])
      .sort((a: [string, number], b: [string, number]): number => a[1] - b[1]);
    const failures: Error[] = [];
    for (const [teamId] of inTurn) {
      try {
        await this.bring(teamId, api, listings, false);
      } catch (error) {
        failures.push(error as Error);
      }
    }
    if (failures.length > 0) {
      throw failures[0];
    }
  }

  /** Brings one team up to date. */
  private async bring(teamId: string, api: TeamApi, listings: TeamListing[], isChecking: boolean): Promise<void> {
    const listing = listings.find(({ id }: TeamListing): boolean => id === teamId) ?? null;
    const entry = await this.entry(teamId, listing?.name ?? '');
    if (entry === null) {
      this.show();
      return;
    }
    const { farewell, keys, rows } = entry.work.saved;
    if (farewell !== null && (listing === null || farewell.reason === 'revoked')) {
      if (listing === null && farewell.reason === 'revoked') {
        // Only this device was out until now.
        await this.store.sayFarewell(teamId, { ...farewell, reason: 'removed' });
        await this.renew(entry);
      }
      entry.connection = 'online';
      this.show();
      return;
    }
    if (farewell !== null) {
      // The account is in the team again, and this device starts anew.
      await this.store.forget(teamId);
      await this.renew(entry);
    } else if (listing === null && rows.scopes.size === 0 && keys.device === null) {
      // There never was anything but a name.
      await this.store.forget(teamId);
      this.entries.delete(teamId);
      this.show();
      return;
    }
    entry.listing = listing;
    if (api.hasAskedEnough) {
      // The server is there, and answered everything it was asked.
      entry.connection = 'online';
      this.show();
      return;
    }
    entry.askedIn = this.refreshes;
    this.show();
    const isServerRestoring = listings.some(({ isRestoring }: TeamListing): boolean => isRestoring);
    for (let look = 1; look <= MOST_LOOKS; look++) {
      const pass = new TeamPass(this.place, api, this.signer, entry.work,
        { listing, isServerRestoring, isChecking, isLast: look === MOST_LOOKS, now: this.now() });
      const end = await pass.run();
      await this.take(entry, end);
      if (!end.isBehind || end.leaves !== null || this.isClosed) {
        return;
      }
    }
  }

  private async take(entry: Entry, end: TeamPassEnd): Promise<void> {
    if (this.isClosed) {
      return;
    }
    const { work } = entry;
    if (end.leaves !== null) {
      await this.store.sayFarewell(work.teamId, { reason: end.leaves, name: this.nameOf(entry), at: this.now() });
      wipe(work.saved.keys);
      await this.renew(entry);
    } else {
      entry.hasNewRows = entry.hasNewRows || end.haveRowsChanged;
      entry.hasNewKeys = entry.hasNewKeys || end.haveKeysChanged;
      work.content = end.content ?? work.content;
    }
    entry.connection = end.connection;
    this.show();
    await this.save(entry);
  }

  /** The commits go first, then the keys, and last what they open. What fails is tried again after the next pass. */
  private async save(entry: Entry): Promise<void> {
    const { content, saved, teamId } = entry.work;
    if (this.isClosed) {
      return;
    }
    if (entry.hasNewRows) {
      await this.store.writeRows(teamId, saved.rows);
      entry.hasNewRows = false;
    }
    if (entry.hasNewKeys) {
      await this.store.writeKeys(teamId, saved.keys);
      entry.hasNewKeys = false;
    }
    if (content === null) {
      return;
    }
    const text = timeless(content);
    if (text !== entry.savedText || content.view.savedAt - entry.savedAt > SAVE_AGAIN_MS) {
      await this.store.writeContent(teamId, saved.keys, JSON.stringify({ format: CONTENT_FORMAT, content }));
      entry.savedText = text;
      entry.savedAt = content.view.savedAt;
    }
  }

  /** What this device has of a team, or null when that cannot be told now. */
  private async entry(teamId: string, name: string): Promise<Entry | null> {
    const known = this.entries.get(teamId);
    if (known !== undefined) {
      return known;
    }
    try {
      const work = await this.load(teamId);
      const entry: Entry = {
        work, listing: null, connection: 'waiting', isChecking: false, checked: new Map<string, number>(),
        hasNewRows: false, hasNewKeys: false, savedText: work.content === null ? '' : timeless(work.content),
        savedAt: work.content?.view.savedAt ?? 0, askedIn: 0,
      };
      this.unreadable.delete(teamId);
      this.entries.set(teamId, entry);
      return entry;
    } catch (error) {
      if (!(error instanceof TeamStoreError)) {
        throw error;
      }
      this.unreadable.set(teamId, name.length > 0 ? name : this.unreadable.get(teamId) ?? '');
      return null;
    }
  }

  /** Reads a team again after its files were replaced. */
  private async renew(entry: Entry): Promise<void> {
    entry.work = await this.load(entry.work.teamId);
    entry.hasNewRows = false;
    entry.hasNewKeys = false;
    entry.savedText = '';
    entry.savedAt = 0;
  }

  private async load(teamId: string): Promise<TeamWork> {
    const saved = await this.store.read(teamId);
    const content = readContent(saved.content);
    saved.content = null;
    return { teamId, saved, content, records: new Map<string, TeamRecord>(), told: new Set<string>() };
  }

  private show(): void {
    if (!this.isClosed) {
      this.changed();
    }
  }

  private nameOf({ listing, work }: Entry): string {
    return listing?.name ?? work.content?.view.name ?? work.saved.farewell?.name ?? '';
  }

  private snapshot(entry: Entry): TeamSnapshot {
    const { content, saved, teamId } = entry.work;
    const pauses = new Map<string, TeamPause>();
    saved.keys.scopes.forEach(({ fault, faultAt }: TeamScopeKeys, scope: string): void => {
      if (fault.length > 0) {
        pauses.set(scope, { reason: fault, at: faultAt, isStillWrong: entry.checked.get(scope) === faultAt });
      }
    });
    return {
      teamId, name: this.nameOf(entry), connection: entry.connection, farewell: saved.farewell,
      approval: saved.keys.device !== null ? 'approved' : saved.hasLostKeys ? 'lost' : 'none',
      deviceId: saved.keys.device?.id ?? '',
      isRestoring: entry.listing?.isRestoring ?? isTeamAwaited(saved.rows, this.now()),
      isChecking: entry.isChecking, pauses,
      content: content === null ? null : upToDate(content.view, this.now()),
    };
  }
}
