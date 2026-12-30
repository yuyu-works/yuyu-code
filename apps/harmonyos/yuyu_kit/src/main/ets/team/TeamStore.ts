// What this device keeps of a team, in a folder of its own with these files:
//
// - `record.json`: the commits, as the server has them. Nothing in there is secret.
// - `keys`: this device's private keys in the team, the keys of the team and its projects, and the last commits that
//   were checked. Sealed by the system's key store with a key that never leaves it, so a copy opens nowhere else.
// - `content`: what people read, such as names and texts. Sealed with a key that lies in `keys`.
// - `marks.json`: what became of this device's own requests to be let in, as long as the team is on this device.
//
// `farewell.json` takes the place of the first three when this device is no longer in the team. The folder of the
// server has a file `last.json` besides: which account was signed in there last, and which team was open.

import { bytesEqual, concatBytes, encodeHex, utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { isTeamUuid } from './TeamHttp';
import type { TeamChainRow, TeamJson } from './TeamHttp';
import { decodeTeamKeys, encodeTeamKeys, newTeamKeys } from './TeamKeys';
import type { TeamKeys, TeamRecovery } from './TeamKeys';

/** The app's own files. Paths are relative to one folder. Whatever goes wrong is thrown. */
export interface TeamFiles {
  /** Null when there is no such file. */
  read(path: string): Promise<Uint8Array | null>;
  /** Writes all of it or leaves what was there, and makes the folders it needs. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** Rename a file or directory on the same volume, without copying its contents. */
  move(from: string, to: string): Promise<void>;
  /** A file, or a folder with everything in it. There may be none. */
  remove(path: string): Promise<void>;
  /** The names in a folder, none when there is no such folder. */
  list(path: string): Promise<string[]>;
}

/** The system's key store. `name` is a key that it makes on first use and never hands out. */
export interface TeamSafe {
  seal(name: string, plain: Uint8Array, bound: Uint8Array): Promise<Uint8Array>;
  /** Null when it can never be opened: the key is gone, or it was sealed otherwise. Throws when it may be later. */
  open(name: string, sealed: Uint8Array, bound: Uint8Array): Promise<Uint8Array | null>;
  forget(name: string): Promise<void>;
}

export interface TeamRows {
  /** This device in the team once it was approved, else ''. It is still known when its keys are gone. */
  deviceId: string;
  /** The commits of the projects by ID, and those of the team itself as ''. */
  scopes: Map<string, TeamChainRow[]>;
  /** When the server did not know the account in the team for the last time while it was being restored, or 0. */
  missedAt: number;
  /** A missing project is no proof that a leave succeeded. Retain its keys until a grant returns. */
  heldProjects?: string[];
}

/** A request of this device whose keys are gone. */
export interface TeamDroppedRequest {
  requestId: string;
  deviceId: string;
  /** Somebody may still approve it, so it has to be taken back. */
  isOpen: boolean;
  /** Only a server-confirmed decline. The invitation ID is empty for a request without one. */
  declinedInviteId?: string;
  declinedBy?: string;
}

/**
 * - `timed-out`: nobody approved it in the time that there is to compare digits.
 * - `invite-gone`: the invitation that the account came by expired or was taken back.
 * - `mismatch`: the user said that the digits are not the same.
 * - `unproven`: nothing shows that the device which approved it has read the code or compared digits.
 * - `changed`: the team is not what the user was told before they joined.
 */
export type TeamRequestEndReason =
  'expired' | 'timed-out' | 'declined' | 'invite-gone' | 'mismatch' | 'unproven' | 'changed';

/** How this device's last request ended without letting it in. */
export interface TeamRequestEnd {
  reason: TeamRequestEndReason;
  /** The account that declined it, '' when nobody told. */
  by: string;
  /** Who can open the team by what the user was told, and by its record. Only when that `changed`. */
  before: TeamRecovery | null;
  now: TeamRecovery | null;
}

interface RequestRetry {
  id: string;
  at: number;
}

/** What outlives the keys of a request. */
export interface TeamMarks {
  /** Only the outstanding application is subject to this server deadline. */
  requestRetry?: RequestRetry;
  /** From now on this device is let in by digits that the user compares, and by no code. */
  needsDigits: boolean;
  /** Present only when this invitation's decline is the sole reason to require digits. */
  digitsForInvite?: string;
  end: TeamRequestEnd | null;
  /** The latest last. */
  dropped: TeamDroppedRequest[];
  /** Why this device refused something, as far as the server was not told yet. */
  alarms: string[];
}

/** The account was taken out of the team, for good or for a while, or only this device was. */
export type TeamFarewellReason = 'removed' | 'suspended' | 'revoked';

/** Why there is nothing left of a team on this device. */
export interface TeamFarewell {
  reason: TeamFarewellReason;
  name: string;
  at: number;
}

/** A departure awaiting a membership check or just local cleanup. Null project means the whole team. */
export interface TeamDeparture {
  projectId: string | null;
  confirmed: boolean;
}

export interface TeamSaved {
  rows: TeamRows;
  keys: TeamKeys;
  marks: TeamMarks;
  /** What was written as content, or null. */
  content: string | null;
  /** This device was approved, but its keys did not come along: another phone, or a restored one. */
  hasLostKeys: boolean;
  farewell: TeamFarewell | null;
}

/** Who used a server last on this device. */
export interface TeamLastUse {
  /** '' for nobody. */
  accountId: string;
  /** The team whose pages were open, or ''. */
  teamId: string;
}

/** A file is there and cannot be read now. Nothing may be written over it. */
export class TeamStoreError extends Error {
  readonly code: 'unreadable' | 'newer' | 'cleanup';

  constructor(code: 'unreadable' | 'newer' | 'cleanup') {
    super('Team storage failed');
    this.code = code;
  }
}

/** Only a malformed notice can be reconsidered. I/O errors and newer formats stay untouched. */
class DamagedNotice extends TeamStoreError {
  readonly file: string;
  readonly original: Uint8Array;

  constructor(file: string, original: Uint8Array) {
    super('unreadable');
    this.file = file;
    this.original = original;
  }
}

export interface TeamNoticeCheck {
  saved: TeamSaved;
  /** May only be called after the freshly checked view has been written. */
  finish: () => Promise<void>;
}

const FORMAT = 1;
const RECORD = 'record.json';
const KEYS = 'keys';
const CONTENT = 'content';
const MARKS = 'marks.json';
const FAREWELL = 'farewell.json';
const ISOLATED = '.pending-removal';
const LEAVING = 'leave.json';
const LAST_USE = 'last.json';
const NONCE_BYTES = 12;

/** How many of the requests that are over stay known. */
const MOST_DROPPED = 20;

export function emptyTeamMarks(): TeamMarks {
  return { needsDigits: false, end: null, dropped: [], alarms: [] };
}

function readRows(list: unknown): TeamChainRow[] {
  const rows: TeamChainRow[] = [];
  if (!Array.isArray(list)) {
    throw new Error('no rows');
  }
  for (const value of list as unknown[]) {
    const row = value as TeamJson;
    const { seq, hash, body, signature, receipt } = row;
    if (seq !== rows.length || typeof hash !== 'string' || typeof body !== 'string' || typeof signature !== 'string' ||
      typeof receipt !== 'string') {
      throw new Error('no row');
    }
    rows.push({ seq, hash, body, signature, receipt });
  }
  return rows;
}

function readRecord(text: string): TeamRows {
  const file = JSON.parse(text) as TeamJson;
  if (typeof file['format'] === 'number' && file['format'] > FORMAT) {
    throw new TeamStoreError('newer');
  }
  const scopes = new Map<string, TeamChainRow[]>();
  scopes.set('', readRows(file['team']));
  const projects = file['projects'] as TeamJson;
  for (const id of Object.keys(projects)) {
    if (isTeamUuid(id)) {
      scopes.set(id, readRows(projects[id]));
    }
  }
  const { deviceId, missedAt, heldProjects } = file;
  const rows: TeamRows = {
    deviceId: isTeamUuid(deviceId) ? deviceId : '', scopes, missedAt: typeof missedAt === 'number' ? missedAt : 0,
  };
  if (Array.isArray(heldProjects)) {
    rows.heldProjects = heldProjects.filter(isTeamUuid);
  }
  return rows;
}

function readMarks(text: string): TeamMarks {
  const file = JSON.parse(text) as TeamJson;
  if (typeof file['format'] === 'number' && file['format'] > FORMAT) {
    throw new TeamStoreError('newer');
  }
  const { needsDigits, digitsForInvite, end, dropped, alarms, requestRetry } = file as unknown as TeamMarks;
  if (typeof needsDigits !== 'boolean' || !Array.isArray(dropped) || !Array.isArray(alarms)) {
    throw new Error('no marks');
  }
  const marks: TeamMarks = { needsDigits, end, dropped, alarms };
  if (needsDigits && isTeamUuid(digitsForInvite)) marks.digitsForInvite = digitsForInvite;
  if (requestRetry && isTeamUuid(requestRetry.id) && Number.isFinite(requestRetry.at)) {
    marks.requestRetry = { id: requestRetry.id, at: requestRetry.at };
  }
  return marks;
}

/** What this device keeps of the teams of one account on one server. */
export class TeamStore {
  private readonly files: TeamFiles;
  private readonly safe: TeamSafe;
  private readonly folder: string;
  private readonly isolated = new Set<string>();
  /** What ties a sealed file to the server and the account it is for. */
  private readonly owner: string;

  /** `server` is the name this app keeps the server's things under. */
  constructor(files: TeamFiles, safe: TeamSafe, server: string, accountId: string) {
    if (!isTeamUuid(accountId)) {
      throw new TeamStoreError('unreadable');
    }
    this.files = files;
    this.safe = safe;
    this.folder = `${TeamStore.folderOf(server)}/${accountId}`;
    this.owner = `${server}\n${accountId}`;
  }

  private static folderOf(server: string): string {
    return `teams/${encodeHex(utf8Encode(server))}`;
  }

  /** The teams there is something of. */
  async teams(): Promise<string[]> {
    const ids = new Set<string>();
    for (const name of await this.files.list(this.folder)) {
      if (isTeamUuid(name)) {
        ids.add(name);
      } else if (name.endsWith(ISOLATED)) {
        const id = name.slice(0, -ISOLATED.length);
        if (isTeamUuid(id)) {
          this.isolated.add(id);
          ids.add(id);
        }
      }
    }
    return [...ids].sort();
  }

  /** Written before dispatch so that a lost receipt or an interrupted cleanup cannot reopen old data. */
  async recordDeparture(teamId: string, departure: TeamDeparture | null): Promise<void> {
    const path = this.path(teamId, LEAVING);
    if (departure === null) {
      await this.files.remove(path);
    } else {
      await this.files.write(path, utf8Encode(JSON.stringify(departure)));
    }
  }

  async departure(teamId: string): Promise<TeamDeparture | null> {
    const bytes = await this.load(teamId, LEAVING);
    if (bytes === null) {
      return null;
    }
    try {
      const file = JSON.parse(utf8Decode(bytes)) as TeamJson;
      const { projectId, confirmed } = file;
      if (typeof confirmed === 'boolean') {
        if (projectId === null) {
          return { projectId: null, confirmed };
        }
        if (isTeamUuid(projectId)) {
          return { projectId, confirmed };
        }
      }
    } catch {
      // A damaged marker gives no permission to read the team or erase it.
    }
    throw new DamagedNotice(LEAVING, bytes);
  }

  /** Read in isolation. Keep the notice in the way of ordinary opens, even across a crash. */
  async checkNotice(teamId: string): Promise<TeamNoticeCheck | null> {
    const damaged: DamagedNotice[] = [];
    const collect = (error: Error): null => {
      if (!(error instanceof DamagedNotice)) throw error;
      damaged.push(error);
      return null;
    };
    if (await this.departure(teamId).catch(collect) || await this.readFarewell(teamId).catch(collect) ||
      damaged.length === 0) return null;
    const saved = await this.readLive(teamId, await this.readMarks(teamId));
    return {
      saved,
      finish: async (): Promise<void> => {
        for (const notice of damaged) {
          const now = await this.load(teamId, notice.file);
          if (now === null || !bytesEqual(now, notice.original)) throw new TeamStoreError('unreadable');
          await this.setAside(teamId, notice.file);
        }
      },
    };
  }

  async read(teamId: string): Promise<TeamSaved> {
    await this.finishIsolation(teamId);
    const farewell = await this.readFarewell(teamId);
    const marks = await this.readMarks(teamId);
    if (farewell !== null) {
      // A locked key store must not abort opening the other teams or expose this one.
      try {
        await this.wipe(teamId);
      } catch {
        throw new TeamStoreError('cleanup');
      }
      return { rows: noRows(), keys: newTeamKeys(), marks, content: null, hasLostKeys: false, farewell };
    }
    return this.readLive(teamId, marks);
  }

  private async readLive(teamId: string, marks: TeamMarks): Promise<TeamSaved> {
    const rows = await this.readRows(teamId);
    const keys = await this.readKeys(teamId);
    const content = keys === null ? null : await this.readContent(teamId, keys);
    // The rows are written first, so they may name a device whose keys still lie with its request.
    const own = keys?.device ?? keys?.request?.device ?? null;
    const hasLostKeys = rows.deviceId.length > 0 && keys?.device == null && own?.id !== rows.deviceId;
    return { rows, keys: keys ?? newTeamKeys(), marks, content, hasLostKeys, farewell: null };
  }

  /** The commits go first: a head that is saved without its commit could not be told from a changed record. */
  async writeRows(teamId: string, rows: TeamRows): Promise<void> {
    const projects: Record<string, TeamChainRow[]> = {};
    rows.scopes.forEach((list: TeamChainRow[], id: string): void => {
      if (id.length > 0) {
        projects[id] = list;
      }
    });
    const { deviceId, missedAt, scopes, heldProjects } = rows;
    const text = JSON.stringify({ format: FORMAT, deviceId, missedAt, team: scopes.get('') ?? [], projects, heldProjects });
    await this.files.write(this.path(teamId, RECORD), utf8Encode(text));
  }

  /** These go before the keys as well: a request that is over must not begin again with the keys it had. */
  async writeMarks(teamId: string, marks: TeamMarks): Promise<void> {
    const { needsDigits, digitsForInvite, end, alarms } = marks;
    const dropped = marks.dropped.slice(-MOST_DROPPED);
    const text = JSON.stringify({ format: FORMAT, needsDigits, digitsForInvite, end, dropped, alarms,
      requestRetry: marks.requestRetry });
    await this.files.write(this.path(teamId, MARKS), utf8Encode(text));
  }

  async writeKeys(teamId: string, keys: TeamKeys): Promise<void> {
    const plain = encodeTeamKeys(keys);
    try {
      const sealed = await this.safe.seal(await this.keyName(teamId), plain, this.bound(teamId, KEYS));
      await this.files.write(this.path(teamId, KEYS), sealed);
    } finally {
      plain.fill(0);
    }
  }

  async writeContent(teamId: string, keys: TeamKeys, content: string): Promise<void> {
    const primitives = currentCryptoPrimitives();
    const nonce = primitives.randomBytes(NONCE_BYTES);
    const cipher = await primitives.aesGcm(keys.content.bytes());
    const sealed = await cipher.seal(nonce, utf8Encode(content), this.bound(teamId, CONTENT));
    await this.files.write(this.path(teamId, CONTENT), concatBytes([nonce, sealed]));
  }

  /** Destroys what this device has of a team, and keeps why, and what became of its requests. */
  async sayFarewell(teamId: string, farewell: TeamFarewell): Promise<void> {
    const text = JSON.stringify({ format: FORMAT, reason: farewell.reason, name: farewell.name, at: farewell.at });
    const path = this.path(teamId, FAREWELL);
    try {
      await this.files.write(path, utf8Encode(text));
    } catch (error) {
      // A full disk may still allow a rename. Keep the ID discoverable for key
      // deletion, but never let the old folder be opened as a live team again.
      if (!this.isolated.has(teamId)) {
        const folder = `${this.folder}/${teamId}`;
        await this.files.move(folder, folder + ISOLATED);
        this.isolated.add(teamId);
      }
      throw error as Error;
    }
    await this.wipe(teamId);
    await this.removeIsolation(teamId);
  }

  /** Only a confirmed removal creates this sibling. Leave it in place until
   * the key store is available, so another restart can finish offline. */
  private async finishIsolation(teamId: string): Promise<void> {
    if (!this.isolated.has(teamId)) return;
    try {
      await this.safe.forget(await this.keyName(teamId));
      await this.removeIsolation(teamId);
    } catch {
      throw new TeamStoreError('cleanup');
    }
  }

  private async removeIsolation(teamId: string): Promise<void> {
    if (!this.isolated.has(teamId)) return;
    await this.files.remove(`${this.folder}/${teamId}${ISOLATED}`);
    this.isolated.delete(teamId);
  }

  /** Goes on without a farewell. Whoever was in the team before is let in by digits. */
  async startAnew(teamId: string, marks: TeamMarks): Promise<void> {
    await this.writeMarks(teamId, { ...marks, needsDigits: true, digitsForInvite: undefined, end: null });
    await this.wipe(teamId);
    await this.files.remove(this.path(teamId, FAREWELL));
  }

  /** Destroys everything there is. */
  async forget(teamId: string): Promise<void> {
    await this.safe.forget(await this.keyName(teamId));
    await this.files.remove(`${this.folder}/${teamId}`);
    await this.removeIsolation(teamId);
  }

  static async readLastUse(files: TeamFiles, server: string): Promise<TeamLastUse> {
    let bytes: Uint8Array | null = null;
    try {
      bytes = await files.read(`${TeamStore.folderOf(server)}/${LAST_USE}`);
    } catch {
      throw new TeamStoreError('unreadable');
    }
    let file: TeamJson = {};
    try {
      file = bytes === null ? file : JSON.parse(utf8Decode(bytes)) as TeamJson;
    } catch {
      // The next sign-in says it again.
    }
    const { accountId, teamId } = file;
    return { accountId: isTeamUuid(accountId) ? accountId : '', teamId: isTeamUuid(teamId) ? teamId : '' };
  }

  static async writeLastUse(files: TeamFiles, server: string, last: TeamLastUse): Promise<void> {
    const text = JSON.stringify({ format: FORMAT, accountId: last.accountId, teamId: last.teamId });
    await files.write(`${TeamStore.folderOf(server)}/${LAST_USE}`, utf8Encode(text));
  }

  /** Destroys what there is of every team on a server, whoever was signed in to it. */
  static async forgetServer(files: TeamFiles, safe: TeamSafe, server: string): Promise<void> {
    const folder = TeamStore.folderOf(server);
    let incomplete = false;
    for (const accountId of await files.list(folder)) {
      if (isTeamUuid(accountId)) {
        const store = new TeamStore(files, safe, server, accountId);
        let teams: string[];
        try {
          teams = await store.teams();
        } catch {
          incomplete = true;
          continue;
        }
        for (const teamId of teams) {
          try {
            await store.forget(teamId);
          } catch {
            // Its directory is also the index of the key to retry once the store is available.
            incomplete = true;
          }
        }
      }
    }
    if (incomplete) throw new TeamStoreError('unreadable');
    await files.remove(folder);
  }

  /** The key goes first: without it the rest is of no use to anybody. */
  private async wipe(teamId: string): Promise<void> {
    await this.safe.forget(await this.keyName(teamId));
    for (const name of await this.files.list(`${this.folder}/${teamId}`)) {
      if (name !== FAREWELL && name !== MARKS) {
        await this.files.remove(this.path(teamId, name));
      }
    }
  }

  private async readFarewell(teamId: string): Promise<TeamFarewell | null> {
    const bytes = await this.load(teamId, FAREWELL);
    if (bytes === null) {
      return null;
    }
    // Only a complete, recognized notice authorizes finishing an interrupted wipe.
    let file: TeamJson;
    try {
      file = JSON.parse(utf8Decode(bytes)) as TeamJson;
    } catch {
      throw new DamagedNotice(FAREWELL, bytes);
    }
    if (!file || file.format !== FORMAT) {
      if (typeof file?.format === 'number' && file.format > FORMAT) throw new TeamStoreError('newer');
      throw new DamagedNotice(FAREWELL, bytes);
    }
    const { reason, name, at } = file;
    if ((reason !== 'removed' && reason !== 'suspended' && reason !== 'revoked') ||
      typeof name !== 'string' || typeof at !== 'number' || !Number.isFinite(at) || at < 0) {
      throw new DamagedNotice(FAREWELL, bytes);
    }
    return { reason, name, at };
  }

  private async readMarks(teamId: string): Promise<TeamMarks> {
    const bytes = await this.load(teamId, MARKS);
    try {
      return bytes === null ? emptyTeamMarks() : readMarks(utf8Decode(bytes));
    } catch (error) {
      if (error instanceof TeamStoreError) {
        throw error;
      }
      // Nobody knows any more whether there was a reason for it.
      return { ...emptyTeamMarks(), needsDigits: true };
    }
  }

  private async readRows(teamId: string): Promise<TeamRows> {
    const bytes = await this.load(teamId, RECORD);
    if (bytes === null) {
      return noRows();
    }
    try {
      return readRecord(utf8Decode(bytes));
    } catch (error) {
      if (error instanceof TeamStoreError) {
        throw error;
      }
      await this.setAside(teamId, RECORD);
      return noRows();
    }
  }

  private async readKeys(teamId: string): Promise<TeamKeys | null> {
    const sealed = await this.load(teamId, KEYS);
    if (sealed === null) {
      return null;
    }
    let plain: Uint8Array | null;
    try {
      plain = await this.safe.open(await this.keyName(teamId), sealed, this.bound(teamId, KEYS));
    } catch {
      throw new TeamStoreError('unreadable');
    }
    let keys: TeamKeys | null = null;
    let isNewer = false;
    try {
      keys = plain === null ? null : decodeTeamKeys(plain);
      isNewer = plain !== null && keys === null;
    } catch {
      // It is damaged, as when it does not open at all.
    }
    if (isNewer) {
      throw new TeamStoreError('newer');
    }
    if (keys === null) {
      await this.setAside(teamId, KEYS);
    }
    return keys;
  }

  private async readContent(teamId: string, keys: TeamKeys): Promise<string | null> {
    const sealed = await this.load(teamId, CONTENT);
    if (sealed === null || sealed.length <= NONCE_BYTES) {
      return null;
    }
    try {
      const cipher = await currentCryptoPrimitives().aesGcm(keys.content.bytes());
      const plain = await cipher.open(sealed.slice(0, NONCE_BYTES), sealed.slice(NONCE_BYTES),
        this.bound(teamId, CONTENT));
      return utf8Decode(plain);
    } catch {
      // The server still has all of it.
      return null;
    }
  }

  private async load(teamId: string, name: string): Promise<Uint8Array | null> {
    try {
      return await this.files.read(this.path(teamId, name));
    } catch {
      throw new TeamStoreError('unreadable');
    }
  }

  private async setAside(teamId: string, name: string): Promise<void> {
    await this.files.move(this.path(teamId, name), this.path(teamId, `${name}.damaged`));
  }

  private path(teamId: string, name: string): string {
    if (!isTeamUuid(teamId)) {
      throw new TeamStoreError('unreadable');
    }
    return `${this.folder}/${teamId}/${name}`;
  }

  private bound(teamId: string, name: string): Uint8Array {
    return utf8Encode(`yuyu-team/${name}/${FORMAT}\n${this.owner}\n${teamId}`);
  }

  private async keyName(teamId: string): Promise<string> {
    const hash = await currentCryptoPrimitives().sha256(utf8Encode(`${this.owner}\n${teamId}`));
    return `yuyu-team-${encodeHex(hash.slice(0, 16))}`;
  }
}

function noRows(): TeamRows {
  return { deviceId: '', scopes: new Map<string, TeamChainRow[]>(), missedAt: 0 };
}
