// What a device keeps of a team in the one file that the system's key store seals: its own keys, those of the team and
// its projects, the last commits it checked, the invitation that its account came by, its own request for as long as
// somebody may still approve it, and how far it is with the devices that it compares digits with.

import { decodeHex, encodeHex } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { decodeTeamCbor, encodeTeamCbor, TeamCborValue, teamCryptoCheck } from '../crypto/TeamCbor';
import type { TeamVersionRef } from '../crypto/TeamLocal';
import { encodeTeamHead, parseTeamHead } from '../crypto/TeamSuite';
import type { TeamChainHead } from '../crypto/TeamSuite';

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

/** Who can open what is in a team, besides the devices of its members. */
export interface TeamRecovery {
  isByCompany: boolean;
  /** Of the company's recovery key, '' when there is none. */
  fingerprint: string;
}

/** What a team is by its checked record, for somebody who could not check it before they joined. */
export interface TeamFacts {
  ownerId: string;
  /** Whose device let this one in. */
  approverId: string;
  recovery: TeamRecovery;
  /** Whether the user was told the same before, when nothing of it could be checked. */
  wasPreviewed: boolean;
}

/** The one device that digits are compared with. The same request never gets another one. */
export interface TeamOwnCheck {
  deviceId: string;
  accountId: string;
  kind: number;
  sign: Uint8Array;
  kem: Uint8Array;
  /** Its part of the digits. */
  nonce: Uint8Array;
  /** Until when it can approve this one, in milliseconds. */
  expiresAt: number;
  /** Whether the server has this device's part. */
  isRevealed: boolean;
  /** Whether the user said that both show the same digits. */
  isConfirmed: boolean;
}

/** A request of this device to be let in. It is kept before it is sent, since its keys are nowhere else. */
export interface TeamOwnRequest {
  id: string;
  /** This device in the team once it is let in. */
  device: TeamOwnDevice;
  /** This device's part of the digits. Nobody gets it before the device to compare them with was picked. */
  nonce: TeamSecret;
  /** What only the code has that another phone of the account reads, or null when no code lets this device in. */
  scan: TeamSecret | null;
  /** Local to this request. Empty when the previous decline named nobody, absent for other requests. */
  previousDeclineBy?: string;
  /** A decline awaiting a durable mark. The original request stays here until then. */
  declinedBy?: string;
  body: Uint8Array;
  signature: Uint8Array;
  /** What kind of phone this is, '' when nobody is told. */
  model: string;
  /** In milliseconds, and 0 until the server has said that it has the request. */
  expiresAt: number;
  check: TeamOwnCheck | null;
  /** What the user has to look at before anything of the team is opened, or null. */
  facts: TeamFacts | null;
  /** Whether the user said that this is the team they meant. */
  isReviewed: boolean;
}

/**
 * The invitation that the account came by. It is here from before the server was asked to take it until this device is
 * let in.
 */
export interface TeamOwnInvite {
  /** The server's ID for it, or '' when requests go without it. */
  id: string;
  /** Identifies a second opening of this link without keeping its token. */
  tokenHash?: Uint8Array;
  /** What only the link has. It shows whoever made that this device has it. Null for a link on the web. */
  secret: TeamSecret | null;
  /** The commit that the link names, which the team's record has to have, or null. */
  anchor: TeamChainHead | null;
  /** Who can open the team by what the user was told before that could be checked, or null when it was checked. */
  preview: TeamRecovery | null;
  inviterId: string;
  inviterName: string;
  /** What the server called the team. */
  teamName: string;
  /** Whether somebody who runs the team still has to say yes to the account. Until then its list has no such team. */
  isOpen: boolean;
  /** Until when, in milliseconds, or 0 when the server did not say. */
  expiresAt: number;
  /** Whether it is known that the server took it. */
  isTaken: boolean;
}

/** What this device keeps of comparing digits with one that wants to be let in. It does so once for a request. */
export interface TeamGivenCheck {
  /** All that the other device signed. It is let in for this and for nothing that came later under the same name. */
  body: Uint8Array;
  signature: Uint8Array;
  /** This device's part of the digits. */
  nonce: Uint8Array;
  /** Until when it can approve the other one, in milliseconds, and 0 until the server has said that it has that. */
  expiresAt: number;
  /** The other device's part, as it came first, or null. */
  revealed: Uint8Array | null;
  /** Its time is up, and that stays so. */
  isOver: boolean;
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
  request: TeamOwnRequest | null;
  invite: TeamOwnInvite | null;
  /** Previously declined links may not be presented as a different invitation. Only sealed hashes are retained. */
  declinedLinks: Uint8Array[];
  /** By request. */
  checks: Map<string, TeamGivenCheck>;
}

const FORMAT = 1;

export function teamIdBytes(id: string): Uint8Array {
  return decodeHex(id.split('-').join(''));
}

export function teamIdText(bytes: Uint8Array): string {
  const hex = encodeHex(bytes);
  return [hex.substring(0, 8), hex.substring(8, 12), hex.substring(12, 16), hex.substring(16, 20), hex.substring(20)]
    .join('-');
}

export function newTeamKeys(): TeamKeys {
  return {
    content: new TeamSecret(currentCryptoPrimitives().randomBytes(32)),
    device: null,
    scopes: new Map<string, TeamScopeKeys>(),
    request: null,
    invite: null,
    declinedLinks: [],
    checks: new Map<string, TeamGivenCheck>(),
  };
}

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

function wipeDevice(device: TeamOwnDevice): void {
  device.signSeed.bytes().fill(0);
  device.kemSecret.bytes().fill(0);
}

/** Overwrites the secrets of a request that nothing will come of. */
export function wipeTeamRequest(request: TeamOwnRequest): void {
  wipeDevice(request.device);
  request.nonce.bytes().fill(0);
  request.scan?.bytes().fill(0);
}

export function wipeTeamKeys(keys: TeamKeys): void {
  keys.content.bytes().fill(0);
  if (keys.device !== null) {
    wipeDevice(keys.device);
  }
  if (keys.request !== null) {
    wipeTeamRequest(keys.request);
  }
  keys.invite?.secret?.bytes().fill(0);
  keys.scopes.forEach((scope: TeamScopeKeys): void => {
    scope.keys.forEach((key: TeamSecret): void => {
      key.bytes().fill(0);
    });
  });
}

function encodeFlag(value: boolean): TeamCborValue {
  return TeamCborValue.uint(value ? 1 : 0);
}

function encodeId(id: string): TeamCborValue {
  return TeamCborValue.bytes(teamIdBytes(id));
}

function encodeDevice(device: TeamOwnDevice): TeamCborValue {
  return TeamCborValue.fields([
    encodeId(device.id),
    TeamCborValue.bytes(device.sign),
    TeamCborValue.bytes(device.kem),
    TeamCborValue.bytes(device.signSeed.bytes()),
    TeamCborValue.bytes(device.kemSecret.bytes()),
  ]);
}

function encodeCheck(check: TeamOwnCheck): TeamCborValue {
  return TeamCborValue.fields([
    encodeId(check.deviceId), encodeId(check.accountId), TeamCborValue.uint(check.kind),
    TeamCborValue.bytes(check.sign), TeamCborValue.bytes(check.kem), TeamCborValue.bytes(check.nonce),
    TeamCborValue.uint(check.expiresAt), encodeFlag(check.isRevealed), encodeFlag(check.isConfirmed),
  ]);
}

function encodeFacts(facts: TeamFacts): TeamCborValue {
  return TeamCborValue.fields([
    encodeId(facts.ownerId), encodeId(facts.approverId), encodeFlag(facts.recovery.isByCompany),
    TeamCborValue.text(facts.recovery.fingerprint), encodeFlag(facts.wasPreviewed),
  ]);
}

function encodeRequest(request: TeamOwnRequest): TeamCborValue {
  return TeamCborValue.fields([
    encodeId(request.id),
    encodeDevice(request.device),
    TeamCborValue.bytes(request.nonce.bytes()),
    request.scan !== null ? TeamCborValue.bytes(request.scan.bytes()) : undefined,
    TeamCborValue.bytes(request.body),
    TeamCborValue.bytes(request.signature),
    TeamCborValue.text(request.model),
    TeamCborValue.uint(request.expiresAt),
    request.check !== null ? encodeCheck(request.check) : undefined,
    request.facts !== null ? encodeFacts(request.facts) : undefined,
    encodeFlag(request.isReviewed),
    request.previousDeclineBy === undefined ? undefined : TeamCborValue.text(request.previousDeclineBy),
    request.declinedBy === undefined ? undefined : TeamCborValue.text(request.declinedBy),
  ]);
}

function encodeInvite(invite: TeamOwnInvite): TeamCborValue {
  const { anchor, preview, secret } = invite;
  return TeamCborValue.fields([
    invite.id.length > 0 ? encodeId(invite.id) : undefined,
    secret !== null ? TeamCborValue.bytes(secret.bytes()) : undefined,
    anchor !== null ? encodeTeamHead(anchor) : undefined,
    preview !== null ? encodeFlag(preview.isByCompany) : undefined,
    preview !== null ? TeamCborValue.text(preview.fingerprint) : undefined,
    encodeId(invite.inviterId), TeamCborValue.text(invite.inviterName), TeamCborValue.text(invite.teamName),
    encodeFlag(invite.isOpen), TeamCborValue.uint(invite.expiresAt), encodeFlag(invite.isTaken),
    invite.tokenHash === undefined ? undefined : TeamCborValue.bytes(invite.tokenHash),
  ]);
}

function encodeGivenCheck(requestId: string, check: TeamGivenCheck): TeamCborValue {
  return TeamCborValue.fields([
    encodeId(requestId), TeamCborValue.bytes(check.body), TeamCborValue.bytes(check.signature),
    TeamCborValue.bytes(check.nonce), TeamCborValue.uint(check.expiresAt),
    check.revealed !== null ? TeamCborValue.bytes(check.revealed) : undefined, encodeFlag(check.isOver),
  ]);
}

function encodeScope(id: string, scope: TeamScopeKeys): TeamCborValue {
  const epochs: TeamCborValue[] = [];
  scope.keys.forEach((key: TeamSecret, epoch: number): void => {
    epochs.push(TeamCborValue.array([TeamCborValue.uint(epoch), TeamCborValue.bytes(key.bytes())]));
  });
  const seen: TeamCborValue[] = [];
  scope.seen.forEach((at: TeamVersionRef, resource: string): void => {
    seen.push(TeamCborValue.fields([
      encodeId(resource), TeamCborValue.uint(at.version), encodeTeamHead(at.team),
      at.project !== undefined ? encodeTeamHead(at.project) : undefined,
    ]));
  });
  return TeamCborValue.fields([
    id.length > 0 ? encodeId(id) : undefined,
    scope.head !== null ? encodeTeamHead(scope.head) : undefined,
    TeamCborValue.array(epochs),
    TeamCborValue.array(seen),
    TeamCborValue.text(scope.fault),
    TeamCborValue.uint(scope.faultAt),
  ]);
}

export function encodeTeamKeys(keys: TeamKeys): Uint8Array {
  const scopes: TeamCborValue[] = [];
  keys.scopes.forEach((scope: TeamScopeKeys, id: string): void => {
    scopes.push(encodeScope(id, scope));
  });
  const checks: TeamCborValue[] = [];
  keys.checks.forEach((check: TeamGivenCheck, requestId: string): void => {
    checks.push(encodeGivenCheck(requestId, check));
  });
  return encodeTeamCbor(TeamCborValue.fields([
    TeamCborValue.uint(FORMAT),
    TeamCborValue.bytes(keys.content.bytes()),
    keys.device !== null ? encodeDevice(keys.device) : undefined,
    TeamCborValue.array(scopes),
    keys.request !== null ? encodeRequest(keys.request) : undefined,
    TeamCborValue.array(checks),
    keys.invite !== null ? encodeInvite(keys.invite) : undefined,
    keys.declinedLinks.length === 0 ? undefined :
      TeamCborValue.array(keys.declinedLinks.map((hash: Uint8Array): TeamCborValue => TeamCborValue.bytes(hash))),
  ]), true);
}

type Fields = Map<number, TeamCborValue>;

function field(map: Fields, key: number): TeamCborValue {
  const value = map.get(key);
  teamCryptoCheck(value !== undefined);
  return value as TeamCborValue;
}

function readId(map: Fields, key: number): string {
  return teamIdText(field(map, key).asBytes(16));
}

function readFlag(map: Fields, key: number): boolean {
  return field(map, key).asUint(0, 1) === 1;
}

function readDevice(own: Fields): TeamOwnDevice {
  return {
    id: readId(own, 0),
    sign: field(own, 1).asBytes(32),
    kem: field(own, 2).asBytes(32),
    signSeed: new TeamSecret(field(own, 3).asBytes(32)),
    kemSecret: new TeamSecret(field(own, 4).asBytes(32)),
  };
}

function readCheck(check: Fields): TeamOwnCheck {
  return {
    deviceId: readId(check, 0), accountId: readId(check, 1), kind: field(check, 2).asUint(1, 2),
    sign: field(check, 3).asBytes(32), kem: field(check, 4).asBytes(32), nonce: field(check, 5).asBytes(16),
    expiresAt: field(check, 6).asUint(), isRevealed: readFlag(check, 7), isConfirmed: readFlag(check, 8),
  };
}

function readFacts(facts: Fields): TeamFacts {
  return {
    ownerId: readId(facts, 0), approverId: readId(facts, 1),
    recovery: { isByCompany: readFlag(facts, 2), fingerprint: field(facts, 3).asText() },
    wasPreviewed: readFlag(facts, 4),
  };
}

function readRequest(request: Fields): TeamOwnRequest {
  const scan = request.get(3);
  const check = request.get(8);
  const facts = request.get(9);
  return {
    id: readId(request, 0),
    device: readDevice(field(request, 1).asMap()),
    nonce: new TeamSecret(field(request, 2).asBytes(16)),
    scan: scan === undefined ? null : new TeamSecret(scan.asBytes(16)),
    body: field(request, 4).asBytes(),
    signature: field(request, 5).asBytes(64),
    model: field(request, 6).asText(),
    expiresAt: field(request, 7).asUint(),
    check: check === undefined ? null : readCheck(check.asMap()),
    facts: facts === undefined ? null : readFacts(facts.asMap()),
    isReviewed: readFlag(request, 10),
    previousDeclineBy: request.get(11)?.asText(),
    declinedBy: request.get(12)?.asText(),
  };
}

function readInvite(invite: Fields): TeamOwnInvite {
  const secret = invite.get(1);
  const anchor = invite.get(2);
  const own: TeamOwnInvite = {
    id: invite.has(0) ? readId(invite, 0) : '',
    secret: secret === undefined ? null : new TeamSecret(secret.asBytes(16)),
    anchor: anchor === undefined ? null : parseTeamHead(anchor),
    preview: invite.has(3) ? { isByCompany: readFlag(invite, 3), fingerprint: field(invite, 4).asText() } : null,
    inviterId: readId(invite, 5), inviterName: field(invite, 6).asText(), teamName: field(invite, 7).asText(),
    isOpen: readFlag(invite, 8), expiresAt: field(invite, 9).asUint(), isTaken: readFlag(invite, 10),
  };
  if (invite.has(11)) own.tokenHash = field(invite, 11).asBytes(32);
  return own;
}

function readGivenCheck(check: Fields): TeamGivenCheck {
  return {
    body: field(check, 1).asBytes(), signature: field(check, 2).asBytes(64), nonce: field(check, 3).asBytes(16),
    expiresAt: field(check, 4).asUint(), revealed: check.get(5)?.asBytes(16) ?? null, isOver: readFlag(check, 6),
  };
}

function readScope(scope: Fields): TeamScopeKeys {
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
    seen.set(readId(at, 0), {
      version: field(at, 1).asUint(1), team: parseTeamHead(at.get(2)),
      project: project === undefined ? undefined : parseTeamHead(project),
    });
  }
  return {
    head: head === undefined ? null : parseTeamHead(head),
    keys,
    seen,
    fault: field(scope, 4).asText(),
    faultAt: field(scope, 5).asUint(),
  };
}

/** Null when a newer app wrote them. */
export function decodeTeamKeys(plain: Uint8Array): TeamKeys | null {
  const map = decodeTeamCbor(plain, true).asMap();
  if (field(map, 0).asUint() > FORMAT) {
    return null;
  }
  const scopes = new Map<string, TeamScopeKeys>();
  for (const row of field(map, 3).asArray()) {
    const scope = row.asMap();
    scopes.set(scope.has(0) ? readId(scope, 0) : '', readScope(scope));
  }
  const checks = new Map<string, TeamGivenCheck>();
  for (const row of map.get(5)?.asArray() ?? []) {
    const check = row.asMap();
    checks.set(readId(check, 0), readGivenCheck(check));
  }
  const device = map.get(2);
  const request = map.get(4);
  const invite = map.get(6);
  return {
    content: new TeamSecret(field(map, 1).asBytes(32)),
    device: device === undefined ? null : readDevice(device.asMap()),
    scopes,
    request: request === undefined ? null : readRequest(request.asMap()),
    invite: invite === undefined ? null : readInvite(invite.asMap()),
    declinedLinks: (map.get(7)?.asArray() ?? []).map((hash: TeamCborValue): Uint8Array => hash.asBytes(32)),
    checks,
  };
}
