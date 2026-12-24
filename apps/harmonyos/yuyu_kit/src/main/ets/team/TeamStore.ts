// What this device keeps of a team, in a folder of its own with three files:
//
// - `record.json`: the commits, as the server has them. Nothing in there is secret.
// - `keys`: this device's private keys in the team, the keys of the team and its projects, and the last commits that
//   were checked. Sealed by the system's key store with a key that never leaves it, so a copy opens nowhere else.
// - `content`: what people read, such as names and texts. Sealed with a key that lies in `keys`.
//
// A fourth, `farewell.json`, takes their place when this device is no longer in the team. The folder of the server has
// a file `last.json` besides: which account was signed in there last, and which team was open.

import { concatBytes, decodeHex, encodeHex, utf8Decode, utf8Encode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { decodeTeamCbor, encodeTeamCbor, TeamCborValue, teamCryptoCheck } from '../crypto/TeamCbor';
import type { TeamVersionRef } from '../crypto/TeamLocal';
import { encodeTeamHead, parseTeamHead } from '../crypto/TeamSuite';
import type { TeamChainHead } from '../crypto/TeamSuite';
import { isTeamUuid } from './TeamHttp';
import type { TeamChainRow, TeamJson } from './TeamHttp';

/** The app's own files. Paths are relative to one folder. Whatever goes wrong is thrown. */
export interface TeamFiles {
  /** Null when there is no such file. */
  read(path: string): Promise<Uint8Array | null>;
  /** Writes all of it or leaves what was there, and makes the folders it needs. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** Replaces what is at `to`. */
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

/** Holds a key in a way that shows none of it when its owner is printed or turned into text. */
export class TeamSecret {
  private readonly read: () => Uint8Array;

  constructor(bytes: Uint8Array) {
    this.read = (): Uint8Array => bytes;
  }

  bytes(): Uint8Array {
    return this.read();
  }

  toString(): string {
    return '[secret]';
  }

  toJSON(): string {
    return '[secret]';
  }
}

/** This device in a team. Its keys are only used for that one. */
export interface TeamOwnDevice {
  id: string;
  sign: Uint8Array;
  kem: Uint8Array;
  signSeed: TeamSecret;
  kemSecret: TeamSecret;
}

export interface TeamScopeKeys {
  /** The last commit this device checked. */
  head: TeamChainHead | null;
  /** The keys of the scope, by epoch. */
  keys: Map<number, TeamSecret>;
  /** The newest version this device was shown of every skill and prompt. */
  seen: Map<string, TeamVersionRef>;
  /** Why this scope is paused, '' when it is not. */
  fault: string;
  faultAt: number;
}

export interface TeamKeys {
  content: TeamSecret;
  device: TeamOwnDevice | null;
  /** The projects by ID, and the team itself as ''. */
  scopes: Map<string, TeamScopeKeys>;
}

export interface TeamRows {
  /** This device in the team once it was approved, else ''. It is still known when its keys are gone. */
  deviceId: string;
  /** The commits of the projects by ID, and those of the team itself as ''. */
  scopes: Map<string, TeamChainRow[]>;
  /** When the server did not know the account in the team for the last time while it was being restored, or 0. */
  missedAt: number;
}

/** The account was taken out of the team, for good or for a while, or only this device was. */
export type TeamFarewellReason = 'removed' | 'suspended' | 'revoked';

/** Why there is nothing left of a team on this device. */
export interface TeamFarewell {
  reason: TeamFarewellReason;
  name: string;
  at: number;
}

export interface TeamSaved {
  rows: TeamRows;
  keys: TeamKeys;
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
  readonly code: 'unreadable' | 'newer';

  constructor(code: 'unreadable' | 'newer') {
    super('Team storage failed');
    this.code = code;
  }
}

const FORMAT = 1;
const RECORD = 'record.json';
const KEYS = 'keys';
const CONTENT = 'content';
const FAREWELL = 'farewell.json';
const LAST_USE = 'last.json';
const NONCE_BYTES = 12;
/** How long after a restore somebody may still bring back what the server lacks. */
const RESTORE_MS = 7 * 24 * 60 * 60 * 1000;

export function emptyTeamScopeKeys(): TeamScopeKeys {
  return {
    head: null, keys: new Map<number, TeamSecret>(), seen: new Map<string, TeamVersionRef>(), fault: '', faultAt: 0,
  };
}

/** The keys of one scope, which are there from now on. */
export function teamScopeKeys(keys: TeamKeys, scope: string): TeamScopeKeys {
  const known = keys.scopes.get(scope);
  if (known !== undefined) {
    return known;
  }
  const added = emptyTeamScopeKeys();
  keys.scopes.set(scope, added);
  return added;
}

function newKeys(): TeamKeys {
  return {
    content: new TeamSecret(currentCryptoPrimitives().randomBytes(32)),
    device: null,
    scopes: new Map<string, TeamScopeKeys>(),
  };
}

/** Whether a restored server that does not know the account in the team may do so again. */
export function isTeamAwaited({ missedAt }: TeamRows, now: number): boolean {
  return now - missedAt < RESTORE_MS;
}

export function teamIdBytes(id: string): Uint8Array {
  return decodeHex(id.split('-').join(''));
}

export function teamIdText(bytes: Uint8Array): string {
  const hex = encodeHex(bytes);
  return [hex.substring(0, 8), hex.substring(8, 12), hex.substring(12, 16), hex.substring(16, 20), hex.substring(20)]
    .join('-');
}

function writeKeys(keys: TeamKeys): Uint8Array {
  const device = keys.device;
  const scopes: TeamCborValue[] = [];
  keys.scopes.forEach((scope: TeamScopeKeys, id: string): void => {
    const epochs: TeamCborValue[] = [];
    scope.keys.forEach((key: TeamSecret, epoch: number): void => {
      epochs.push(TeamCborValue.array([TeamCborValue.uint(epoch), TeamCborValue.bytes(key.bytes())]));
    });
    const seen: TeamCborValue[] = [];
    scope.seen.forEach((at: TeamVersionRef, resource: string): void => {
      seen.push(TeamCborValue.fields([
        TeamCborValue.bytes(teamIdBytes(resource)), TeamCborValue.uint(at.version), encodeTeamHead(at.team),
        at.project !== undefined ? encodeTeamHead(at.project) : undefined,
      ]));
    });
    scopes.push(TeamCborValue.fields([
      id.length > 0 ? TeamCborValue.bytes(teamIdBytes(id)) : undefined,
      scope.head !== null ? encodeTeamHead(scope.head) : undefined,
      TeamCborValue.array(epochs),
      TeamCborValue.array(seen),
      TeamCborValue.text(scope.fault),
      TeamCborValue.uint(scope.faultAt),
    ]));
  });
  return encodeTeamCbor(TeamCborValue.fields([
    TeamCborValue.uint(FORMAT),
    TeamCborValue.bytes(keys.content.bytes()),
    device !== null
      ? TeamCborValue.fields([
        TeamCborValue.bytes(teamIdBytes(device.id)),
        TeamCborValue.bytes(device.sign),
        TeamCborValue.bytes(device.kem),
        TeamCborValue.bytes(device.signSeed.bytes()),
        TeamCborValue.bytes(device.kemSecret.bytes()),
      ])
      : undefined,
    TeamCborValue.array(scopes),
  ]), true);
}

function field(map: Map<number, TeamCborValue>, key: number): TeamCborValue {
  const value = map.get(key);
  teamCryptoCheck(value !== undefined);
  return value as TeamCborValue;
}

function readKeys(plain: Uint8Array): TeamKeys {
  const map = decodeTeamCbor(plain, true).asMap();
  if (field(map, 0).asUint() > FORMAT) {
    throw new TeamStoreError('newer');
  }
  const scopes = new Map<string, TeamScopeKeys>();
  for (const row of field(map, 3).asArray()) {
    const scope = row.asMap();
    const id = scope.get(0);
    const head = scope.get(1);
    const keys = new Map<number, TeamSecret>();
    for (const pair of field(scope, 2).asArray()) {
      const [epoch, key] = pair.asArray(2, 2);
      keys.set(epoch.asUint(1), new TeamSecret(key.asBytes(32)));
    }
    const seen = new Map<string, TeamVersionRef>();
    for (const line of field(scope, 3).asArray()) {
      const at = line.asMap();
      const project = at.get(3);
      seen.set(teamIdText(field(at, 0).asBytes(16)), {
        version: field(at, 1).asUint(1), team: parseTeamHead(at.get(2)),
        project: project === undefined ? undefined : parseTeamHead(project),
      });
    }
    scopes.set(id === undefined ? '' : teamIdText(id.asBytes(16)), {
      head: head === undefined ? null : parseTeamHead(head),
      keys,
      seen,
      fault: field(scope, 4).asText(),
      faultAt: field(scope, 5).asUint(),
    });
  }
  let device: TeamOwnDevice | null = null;
  const own = map.get(2)?.asMap();
  if (own !== undefined) {
    device = {
      id: teamIdText(field(own, 0).asBytes(16)),
      sign: field(own, 1).asBytes(32),
      kem: field(own, 2).asBytes(32),
      signSeed: new TeamSecret(field(own, 3).asBytes(32)),
      kemSecret: new TeamSecret(field(own, 4).asBytes(32)),
    };
  }
  return { content: new TeamSecret(field(map, 1).asBytes(32)), device, scopes };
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
  const { deviceId, missedAt } = file;
  return {
    deviceId: isTeamUuid(deviceId) ? deviceId : '', scopes, missedAt: typeof missedAt === 'number' ? missedAt : 0,
  };
}

/** What this device keeps of the teams of one account on one server. */
export class TeamStore {
  private readonly files: TeamFiles;
  private readonly safe: TeamSafe;
  private readonly folder: string;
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
    return (await this.files.list(this.folder)).filter((name: string): boolean => isTeamUuid(name)).sort();
  }

  async read(teamId: string): Promise<TeamSaved> {
    const farewell = await this.readFarewell(teamId);
    if (farewell !== null) {
      // The app may have been closed before everything else was gone.
      await this.wipe(teamId);
      return { rows: noRows(), keys: newKeys(), content: null, hasLostKeys: false, farewell };
    }
    const rows = await this.readRows(teamId);
    const keys = await this.readKeys(teamId);
    const content = keys === null ? null : await this.readContent(teamId, keys);
    const hasDevice = keys !== null && keys.device !== null;
    return {
      rows, keys: keys ?? newKeys(), content, hasLostKeys: !hasDevice && rows.deviceId.length > 0, farewell: null,
    };
  }

  /** The commits go first: a head that is saved without its commit could not be told from a changed record. */
  async writeRows(teamId: string, rows: TeamRows): Promise<void> {
    const projects: Record<string, TeamChainRow[]> = {};
    rows.scopes.forEach((list: TeamChainRow[], id: string): void => {
      if (id.length > 0) {
        projects[id] = list;
      }
    });
    const { deviceId, missedAt, scopes } = rows;
    const text = JSON.stringify({ format: FORMAT, deviceId, missedAt, team: scopes.get('') ?? [], projects });
    await this.files.write(this.path(teamId, RECORD), utf8Encode(text));
  }

  async writeKeys(teamId: string, keys: TeamKeys): Promise<void> {
    const plain = writeKeys(keys);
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

  /** Destroys what this device has of a team, and keeps only why. */
  async sayFarewell(teamId: string, farewell: TeamFarewell): Promise<void> {
    const text = JSON.stringify({ format: FORMAT, reason: farewell.reason, name: farewell.name, at: farewell.at });
    await this.files.write(this.path(teamId, FAREWELL), utf8Encode(text));
    await this.wipe(teamId);
  }

  /** Destroys everything, also why. */
  async forget(teamId: string): Promise<void> {
    await this.safe.forget(await this.keyName(teamId));
    await this.files.remove(`${this.folder}/${teamId}`);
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
    for (const accountId of await files.list(folder)) {
      if (isTeamUuid(accountId)) {
        const store = new TeamStore(files, safe, server, accountId);
        for (const teamId of await store.teams()) {
          await store.forget(teamId);
        }
      }
    }
    await files.remove(folder);
  }

  /** The key goes first: without it the rest is of no use to anybody. */
  private async wipe(teamId: string): Promise<void> {
    await this.safe.forget(await this.keyName(teamId));
    for (const name of await this.files.list(`${this.folder}/${teamId}`)) {
      if (name !== FAREWELL) {
        await this.files.remove(this.path(teamId, name));
      }
    }
  }

  private async readFarewell(teamId: string): Promise<TeamFarewell | null> {
    const bytes = await this.load(teamId, FAREWELL);
    if (bytes === null) {
      return null;
    }
    let file: TeamJson = {};
    try {
      file = JSON.parse(utf8Decode(bytes)) as TeamJson;
    } catch {
      // It was written because this device is out, and that still holds.
    }
    const { reason } = file;
    return {
      reason: reason === 'revoked' || reason === 'suspended' ? reason : 'removed',
      name: typeof file['name'] === 'string' ? file['name'] : '',
      at: typeof file['at'] === 'number' ? file['at'] : 0,
    };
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
    let plain: Uint8Array | null = null;
    try {
      plain = await this.safe.open(await this.keyName(teamId), sealed, this.bound(teamId, KEYS));
    } catch {
      throw new TeamStoreError('unreadable');
    }
    try {
      if (plain !== null) {
        return readKeys(plain);
      }
    } catch (error) {
      if (error instanceof TeamStoreError) {
        throw error;
      }
    }
    await this.setAside(teamId, KEYS);
    return null;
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
