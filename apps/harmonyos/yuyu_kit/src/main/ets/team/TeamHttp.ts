// What the app asks a server about teams, and what it takes for the server's answer.

import { decodeBase64, encodeBase64, encodeHex, utf8Encode } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { TeamChainHead, TeamSignedRecord } from '../crypto/TeamSuite';
import type { TeamDraft, TeamSealedKey } from '../crypto/TeamWriter';
import type { TeamChainAction, TeamScopedRequest } from './TeamRetry';
import { AccountError, isTeamLeaveStep, parseServiceDate, readServiceFailure } from '../protocol/AccountClient';
import type { AccountRequest, AccountResponse } from '../protocol/AccountClient';
import { teamIdText } from './TeamKeys';

/**
 * - `offline`: nobody answered, something else did, or the server cannot for now. It says nothing about the team.
 * - `signed-out`: the server wants a new sign-in.
 * - `update-required`: keep verified content until a newer client can reopen it.
 * - `refused`: the server itself said no, for the reason in `code`.
 * - `later`: it was asked enough for now, so this has to wait.
 */
export type TeamRequestTrouble = 'offline' | 'signed-out' | 'update-required' | 'refused' | 'later';

/** A record as JSON has it. */
export type TeamJson = Record<string, unknown>;

export class TeamRequestError extends Error {
  readonly trouble: TeamRequestTrouble;
  /** The server's own code, or one of this app's. Never text of an answer. */
  readonly code: string;
  /** What else came with a refusal. */
  readonly answer: TeamJson;
  /** The status the server gave, or 0 when it gave none. */
  readonly status: number;

  constructor(trouble: TeamRequestTrouble, code: string, answer: TeamJson = {}, status: number = 0) {
    super('Team request failed');
    this.trouble = trouble;
    this.code = code;
    this.answer = answer;
    this.status = status;
  }

  /** Whether the server itself did not take what was sent. That somebody sends too much is a reason of its own. */
  get isRefusal(): boolean {
    return this.trouble === 'refused' || this.status === 429;
  }

  /** Whether the server was only busy, so that the same may work a second later. */
  get isBusy(): boolean {
    const { retryAfter } = this.answer;
    return this.code === 'rate_limited' && typeof retryAfter === 'number' && retryAfter <= 1;
  }

  /** Whether the server says that something is not there, or not for this account. */
  get isDenial(): boolean {
    return this.trouble === 'refused' && (this.status === 403 || this.status === 404);
  }

  get isTeamRestore(): boolean {
    return this.trouble === 'refused' && this.status === 409 && this.code === 'restore_replay_mode';
  }
}

export type TeamSender = (request: AccountRequest) => Promise<AccountResponse>;

/** A team as the account's own list has it. */
export interface TeamListing {
  id: string;
  name: string;
  role: string;
  /** The company brings the server back from a backup, and it takes no changes meanwhile. */
  isRestoring: boolean;
}

export interface TeamPersonRow {
  accountId: string;
  /** '' when the server knows none. It never tells who someone is, only whom to call. */
  name: string;
  role: string;
  status: string;
  isDisabled: boolean;
  isActive: boolean;
}

export interface TeamProjectGrant {
  accountId: string;
  role: 'lead' | 'member';
}

export interface TeamProjectRow {
  id: string;
  code: string;
}

export interface TeamLeaveProject extends TeamProjectRow {
  role: 'lead' | 'member';
  memberCount: number;
  willEmpty: boolean;
}

export interface TeamLeaveScope {
  projects: TeamLeaveProject[];
  scopeToken: string;
}

export interface TeamDeviceRow {
  deviceId: string;
  accountId: string;
  kind: number;
  isRevoked: boolean;
  /** Only for the caller's own devices, and for all of them as a manager. */
  name: string;
  model: string;
}

/** A commit the way the server sends it and this device keeps it, in base64. */
export interface TeamChainRow {
  seq: number;
  hash: string;
  body: string;
  signature: string;
  receipt: string;
}

export interface TeamChainPage {
  headSeq: number;
  headHash: string;
  commits: TeamChainRow[];
  hasMore: boolean;
}

export interface TeamEnvelopeRow {
  epoch: number;
  /** The device that sealed it. */
  senderId: string;
  sealed: Uint8Array;
}

export interface TeamEnvelopePage {
  envelopes: TeamEnvelopeRow[];
  /** Null after the last page. */
  nextEpoch: number | null;
}

export interface TeamWrapRow {
  record: Uint8Array;
  signature: Uint8Array;
}

export interface TeamObjectRow {
  version: number;
  header: Uint8Array;
  ciphertext: Uint8Array;
  signature: Uint8Array;
  wraps: TeamWrapRow[];
}

export interface TeamResourceRow {
  id: string;
  version: number;
}

/** A device that waits for an approval. */
export interface TeamRequestRow {
  requestId: string;
  accountId: string;
  deviceId: string;
  kind: number;
  /** What the device signed, in base64 as it came. */
  body: string;
  signature: string;
  /** Of whoever asks. Someone an open invitation let in is not among the members yet. */
  personName: string;
  deviceName: string;
  deviceModel: string;
  /** The invitation that brought them, or ''. */
  inviteId: string;
  expiresAt: number;
}

/** An invitation that nobody has seen to. Only whoever runs the team is told of them. */
export interface TeamInviteRow {
  id: string;
  inviterId: string;
  inviterName: string;
  /** Whom it is for, '' for whoever has the link. */
  accountId: string;
  /** The project that comes with it, '' for none or one that this account is not in. */
  projectId: string;
  /** Who has used the link, or ''. */
  claimedBy: string;
  expiresAt: number;
}

/** What the server says an invitation is for, to whoever has the link. */
export interface TeamLinkRow {
  /** The server's own ID. */
  instanceId: string;
  teamId: string;
  name: string;
  inviterId: string;
  inviterName: string;
  /** Of the project that comes with it, or ''. */
  projectCode: string;
  /** It is for whoever has the link, and somebody who runs the team lets them in after that. */
  isOpen: boolean;
  expiresAt: number;
}

/** An invitation that was used. */
export interface TeamLinkUse {
  teamId: string;
  inviteId: string;
}

/** A device that wants to compare digits, or the answer of one that has read a code: the server keeps both as one. */
export interface TeamChallengeRow {
  accountId: string;
  personName: string;
  deviceId: string;
  sign: Uint8Array;
  kem: Uint8Array;
  nonce: Uint8Array;
  expiresAt: number;
  isExpired: boolean;
}

/** What became of a request. */
export interface TeamRequestState {
  row: TeamRequestRow;
  /** `pending`, or how it ended. */
  status: string;
  /** The part of the digits that the new device gave, or null. */
  revealed: Uint8Array | null;
  challenges: TeamChallengeRow[];
  /** Who declined it, '' when nobody did or the server does not tell. */
  declinedBy: string;
  declinedByName: string;
}

/** The last commit that a project's record has by what the server says. */
export interface TeamAnchorRow {
  projectId: string;
  seq: number;
  /** In base64. */
  hash: string;
}

/** A change of keys that is still to be made. */
export interface TeamRekeyRow {
  id: string;
  /** '' for the team's own. */
  projectId: string;
  reason: string;
  /** Who is out, or ''. */
  accountId: string;
  /** Which device is, or ''. */
  deviceId: string;
  /** The projects that the commit names which takes them out of the team. */
  anchors: TeamAnchorRow[];
  createdAt: number;
}

/** How much a server takes at once. */
export const MOST_TEAM_KEYS = 500;
export const MOST_TEAM_WRAPS = 100;

/** A chain or a long text can take megabytes. */
const MAX_ANSWER_BYTES = 8 * 1024 * 1024;
const MAX_UNANSWERED = 2;
/** After how long a server that was only busy is asked again. */
const BUSY_MS = 1000;
const LINKS = '/api/v1/team-invites';
/** Leave some of a sign-in's 120 requests per minute for other work. */
export const TEAM_REQUEST_BUDGET = 100;
const HASH_BYTES = 32;
/** Servers name their errors like this. What stands in front of one answers in prose, HTML or not at all. */
const SERVER_CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const SIGN_IN_OVER: string[] = ['expired', 'invalid_token', 'invalid_grant', 'account_disabled', 'instance_mismatch'];

/** Whether a server writes an ID like this. Only such an ID gets into a path or a file name. */
export function isTeamUuid(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

export function asTeamRequestError(error: unknown): TeamRequestError {
  if (error instanceof TeamRequestError) {
    return error;
  }
  if (error instanceof AccountError) {
    return new TeamRequestError(SIGN_IN_OVER.includes(error.code) ? 'signed-out' : 'offline', error.code);
  }
  return new TeamRequestError('offline', 'network');
}

/** Asks once more when the server was only busy. */
export async function askTwiceIfBusy<T>(
  wait: (delayMs: number) => Promise<void>, ask: () => Promise<T>
): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (!asTeamRequestError(error).isBusy) {
      throw error;
    }
  }
  await wait(BUSY_MS);
  return ask();
}

/** Not what the server answers with, so somebody else did. */
function notTheServer(): TeamRequestError {
  return new TeamRequestError('offline', 'network');
}

/** A proxy can issue a 426 of its own. Only the team's explicit response stops requests. */
export function teamUpdateRequired(response: AccountResponse): boolean {
  return response.status === 426 && readServiceFailure(response)?.error === 'client_upgrade_required';
}

function readRefusal(response: AccountResponse): TeamRequestError {
  if (teamUpdateRequired(response)) {
    return new TeamRequestError('update-required', 'client_upgrade_required', {}, 426);
  }
  const failure = readServiceFailure(response);
  const code = failure !== null && failure.error !== undefined ? failure.error : '';
  if (!SERVER_CODE_RE.test(code)) {
    // A proxy may send only Retry-After. Keep the same status and timing as the retry gate.
    if (response.status === 429) {
      const retry = response.headers?.['retry-after'] ?? response.headers?.['Retry-After'];
      return new TeamRequestError('offline', 'rate_limited', { retry }, 429);
    }
    return notTheServer();
  }
  if (response.status === 401 || code === 'reauth_required') {
    return new TeamRequestError('signed-out', code, {}, response.status);
  }
  const answer = JSON.parse(response.body) as TeamJson;
  if (response.status === 429) {
    const retry = response.headers?.['retry-after'] ?? response.headers?.['Retry-After'];
    if (retry) answer.retry = retry;
  }
  const isPassing = response.status === 429 || response.status >= 500;
  return new TeamRequestError(isPassing ? 'offline' : 'refused', code, answer, response.status);
}

// Keep the status even when an older server or a proxy sends HTML. Never retain a reflected request body.
function leaveRefusal(response: AccountResponse): TeamRequestError {
  const failure = readRefusal(response);
  if (failure.trouble === 'update-required') return failure;
  const status = response.status;
  if (status === 401) {
    return new TeamRequestError('signed-out', 'invalid_token', {}, status);
  }
  if (status === 429) {
    const retry = response.headers?.['retry-after'] ?? response.headers?.['Retry-After'];
    const seconds = failure.answer.retryAfter;
    return new TeamRequestError('offline', 'rate_limited', {
      retryAfter: typeof seconds === 'number' ? seconds : 60, retry,
    }, status);
  }
  const ids = failure.answer.projectIds;
  const projectIds = Array.isArray(ids) ? ids.filter(isTeamUuid) : [];
  return new TeamRequestError(status >= 400 && status < 500 ? 'refused' : 'offline',
    failure.code, { projectIds }, status);
}

function readJson(body: string): TeamJson {
  try {
    const value: unknown = JSON.parse(body);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return value as TeamJson;
    }
  } catch {
    // Falls through: a page put in front of the server is no answer of its own.
  }
  throw notTheServer();
}

/** The server writes an empty list as `null` at times. One without the field is another answer. */
function readList<T>(answer: TeamJson, name: string, read: (row: TeamJson) => T): T[] {
  const list = answer[name];
  if (list === null) {
    return [];
  }
  if (!Array.isArray(list)) {
    throw notTheServer();
  }
  // A row left out would look like something that is gone, so one that cannot be read takes the list with it.
  return list.map((row: unknown): T => {
    if (typeof row !== 'object' || row === null) {
      throw notTheServer();
    }
    return read(row as TeamJson);
  });
}

function id(row: TeamJson, name: string): string {
  const value = row[name];
  if (!isTeamUuid(value)) {
    throw notTheServer();
  }
  return value;
}

function text(row: TeamJson, name: string): string {
  const value = row[name];
  if (typeof value !== 'string') {
    throw notTheServer();
  }
  return value;
}

/** What may be missing, as '' then. */
function optionalText(row: TeamJson, name: string): string {
  const value = row[name];
  return typeof value === 'string' ? value : '';
}

/** An ID that may be missing, as '' then. */
function optionalId(row: TeamJson, name: string): string {
  return row[name] === undefined || row[name] === null ? '' : id(row, name);
}

function count(row: TeamJson, name: string): number {
  const value = row[name];
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw notTheServer();
  }
  return value as number;
}

function binary(row: TeamJson, name: string): Uint8Array {
  // What is no base64 fails its check later like any other wrong bytes.
  return decodeBase64(text(row, name)) ?? new Uint8Array(0);
}

function time(row: TeamJson, name: string): number {
  return parseServiceDate(optionalText(row, name)) ?? 0;
}

/** Control characters and direction marks could make a text read as something else. Half a character is none. */
function visible(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    const isHidden = code < 0x20 || (code >= 0x7f && code <= 0x9f) || (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x2028 && code <= 0x202e) || (code >= 0x2060 && code <= 0x206f) || code === 0xfeff ||
      (code >= 0xd800 && code <= 0xdfff);
    out += isHidden ? ' ' : char;
  }
  return out;
}

/** A name as one line that reads as what it is. */
export function cleanTeamName(value: string): string {
  return visible(value).replace(/\s+/g, ' ').trim();
}

/** The same for a text that may have several lines. */
export function cleanTeamText(value: string): string {
  return value.split(/\r\n|\r|\n/).map(visible).join('\n').trim();
}

export function readTeamObject(answer: TeamJson): TeamObjectRow {
  const wraps = answer['wraps'] === undefined ? [] : readList(answer, 'wraps', (row: TeamJson): TeamWrapRow => ({
    record: binary(row, 'record'), signature: binary(row, 'signature'),
  }));
  return {
    version: count(answer, 'version'),
    header: binary(answer, 'header'),
    ciphertext: binary(answer, 'ciphertext'),
    signature: binary(answer, 'signature'),
    wraps,
  };
}

function readChainPage(answer: TeamJson): TeamChainPage {
  const head = answer['head'];
  if (typeof head !== 'object' || head === null) {
    throw notTheServer();
  }
  return {
    headSeq: count(head as TeamJson, 'seq'),
    headHash: text(head as TeamJson, 'hash'),
    commits: readList(answer, 'commits', (row: TeamJson): TeamChainRow => ({
      seq: count(row, 'seq'), hash: text(row, 'hash'), body: text(row, 'body'),
      signature: text(row, 'signature'), receipt: text(row, 'receipt'),
    })),
    hasMore: answer['hasMore'] === true,
  };
}

function readRequestRow(row: TeamJson): TeamRequestRow {
  return {
    requestId: id(row, 'requestId'), accountId: id(row, 'accountId'), deviceId: id(row, 'deviceId'),
    kind: count(row, 'kind'), body: text(row, 'body'), signature: text(row, 'signature'),
    personName: cleanTeamName(optionalText(row, 'displayName')),
    deviceName: cleanTeamName(optionalText(row, 'deviceName')),
    deviceModel: cleanTeamName(optionalText(row, 'deviceModel')), inviteId: optionalId(row, 'inviteId'),
    expiresAt: time(row, 'expiresAt'),
  };
}

function readRequestState(answer: TeamJson): TeamRequestState {
  const revealed = answer['revealedNonce'];
  const declinedBy = answer['declinedBy'];
  const status = text(answer, 'status');
  if (!['pending', 'approved', 'declined', 'withdrawn', 'expired'].includes(status)) {
    throw notTheServer();
  }
  return {
    row: readRequestRow(answer), status,
    revealed: typeof revealed === 'string' ? decodeBase64(revealed) : null,
    challenges: readList(answer, 'challenges', (row: TeamJson): TeamChallengeRow => ({
      accountId: id(row, 'approverAccountId'), personName: cleanTeamName(optionalText(row, 'approverDisplayName')),
      deviceId: id(row, 'approverDeviceId'), sign: binary(row, 'signPk'), kem: binary(row, 'kemPk'),
      nonce: binary(row, 'nonce'), expiresAt: time(row, 'expiresAt'), isExpired: row['expired'] === true,
    })),
    declinedBy: isTeamUuid(declinedBy) ? declinedBy : '',
    declinedByName: cleanTeamName(optionalText(answer, 'declinedByDisplayName')),
  };
}

function readAnchors(answer: TeamJson, name: string): TeamAnchorRow[] {
  return answer[name] === undefined ? [] : readList(answer, name, (row: TeamJson): TeamAnchorRow => {
    if (binary(row, 'hash').length !== HASH_BYTES) {
      throw notTheServer();
    }
    return { projectId: id(row, 'projectId'), seq: count(row, 'seq'), hash: text(row, 'hash') };
  });
}

function signedJson({ body, signature }: TeamSignedRecord): TeamJson {
  return { body: encodeBase64(body), signature: encodeBase64(signature) };
}

/** The new keys that come with a commit, which itself says for when they are. */
function newKeysJson({ envelopes }: TeamDraft): TeamJson[] {
  return envelopes.map(({ device, envelope }: TeamSealedKey): TeamJson =>
    ({ deviceId: teamIdText(device), envelope: encodeBase64(envelope) }));
}

function keysJson(keys: TeamSealedKey[]): TeamJson[] {
  return keys.map(({ device, epoch, envelope }: TeamSealedKey): TeamJson =>
    ({ epoch, deviceId: teamIdText(device), envelope: encodeBase64(envelope) }));
}

function teamPath(teamId: string, projectId: string = ''): string {
  if (!isTeamUuid(teamId) || (projectId.length > 0 && !isTeamUuid(projectId))) {
    throw new TeamRequestError('refused', 'validation');
  }
  return projectId.length > 0 ? `/api/v1/teams/${teamId}/projects/${projectId}` : `/api/v1/teams/${teamId}`;
}

function requestPath(teamId: string, requestId: string): string {
  if (!isTeamUuid(requestId)) {
    throw new TeamRequestError('refused', 'validation');
  }
  return `${teamPath(teamId)}/devices/requests/${requestId}`;
}

/** The team is unknown until preview. Distinguish links without keeping a token. */
async function linkRateId(token: string): Promise<string> {
  return encodeHex(await currentCryptoPrimitives().sha256(utf8Encode(token)));
}

/** One account's questions to one server. Every method throws a `TeamRequestError` when it got no answer to them. */
export class TeamApi {
  private readonly sender: TeamSender;
  private readonly givesUp: boolean;
  private readonly quiet: boolean;
  private readonly rest: (() => Promise<void>) | null;
  /** How many requests in a row nobody answered. */
  private unanswered: number = 0;
  /** How many went out, since the last rest if there was one. */
  private asked: number = 0;
  private resting: Promise<void> | null = null;

  /**
   * `givesUp` is for one pass, which asks dozens of things: after two of them without an answer it asks no more, and
   * after a hundred it leaves the others for later. With `rest` it waits for that then, and goes on. `quiet` marks a
   * pass that nobody waits for.
   */
  constructor(
    sender: TeamSender, givesUp: boolean = false, quiet: boolean = false, rest: (() => Promise<void>) | null = null
  ) {
    this.sender = sender;
    this.givesUp = givesUp;
    this.quiet = quiet;
    this.rest = rest;
  }

  /** Whether whatever else there is to ask is left for the next pass. */
  get hasAskedEnough(): boolean {
    return this.rest === null && this.isTooMuch;
  }

  /** Whether this pass can finish a group of requests without waiting for another window. */
  hasRoom(count: number): boolean {
    return !this.givesUp || this.asked + count <= TEAM_REQUEST_BUDGET;
  }

  /** Take the usual break before a group of requests so its last checks stay together. */
  async restBefore(count: number, rest: () => Promise<void>, recent: number = 0): Promise<boolean> {
    // The two counts overlap. Honor both the per-pass cap and the recent requests across passes.
    if (!this.givesUp || Math.max(this.asked, recent) + count <= TEAM_REQUEST_BUDGET) {
      return false;
    }
    await this.takeRest(rest);
    return true;
  }

  async teams(): Promise<TeamListing[]> {
    return readList(await this.get('/api/v1/teams'), 'teams', (row: TeamJson): TeamListing => ({
      id: id(row, 'id'), name: cleanTeamName(text(row, 'name')), role: text(row, 'role'),
      isRestoring: row['restoreReplayMode'] === true,
    }));
  }

  /**
   * Whether the server is being restored from a backup. It turns down every change then before it looks at it, and
   * otherwise a new team that nothing is said about, so that this never makes one.
   */
  async isRestoring(): Promise<boolean> {
    try {
      await this.ask({ method: 'POST', path: '/api/v1/teams', body: '{}' });
    } catch (error) {
      const failure = asTeamRequestError(error);
      if (failure.trouble !== 'refused') {
        throw failure;
      }
      if (failure.code === 'restore_replay_mode') {
        return true;
      }
      if (failure.status === 400) {
        return false;
      }
    }
    throw notTheServer();
  }

  async members(teamId: string): Promise<TeamPersonRow[]> {
    return readList(await this.get(`${teamPath(teamId)}/members`), 'members', (row: TeamJson): TeamPersonRow => ({
      accountId: id(row, 'accountId'), name: cleanTeamName(optionalText(row, 'displayName')), role: text(row, 'role'),
      status: text(row, 'status'), isDisabled: row['accountStatus'] === 'disabled',
      isActive: row['accountStatus'] === 'active',
    }));
  }

  async projects(teamId: string): Promise<TeamProjectRow[]> {
    return readList(await this.get(`${teamPath(teamId)}/projects`), 'projects', (row: TeamJson): TeamProjectRow => ({
      id: id(row, 'id'), code: cleanTeamName(optionalText(row, 'code')),
    }));
  }

  /** Active grants can end before the signed record changes. */
  async projectMembers(teamId: string, projectId: string): Promise<TeamProjectGrant[]> {
    const answer = await this.get(`${teamPath(teamId, projectId)}/members`);
    return readList(answer, 'members', (row: TeamJson): TeamProjectGrant => {
      const role = text(row, 'role');
      if (role !== 'lead' && role !== 'member') {
        throw notTheServer();
      }
      return { accountId: id(row, 'accountId'), role };
    });
  }

  async previewTeamLeave(teamId: string, current: () => boolean): Promise<TeamLeaveScope> {
    const answer = await this.ask({
      method: 'POST', path: teamPath(teamId) + '/leave/preview', body: '{}', canSend: current,
    });
    const scopeToken = text(answer, 'scopeToken');
    if (scopeToken.trim().length === 0 || !Array.isArray(answer.projects)) {
      throw notTheServer();
    }
    const seen = new Set<string>();
    const projects = readList(answer, 'projects', (row: TeamJson): TeamLeaveProject => {
      const projectId = id(row, 'id');
      const code = cleanTeamName(text(row, 'code'));
      const role = text(row, 'role');
      const memberCount = count(row, 'memberCount');
      const willEmpty = memberCount === 1;
      if (seen.has(projectId) || !code || (role !== 'lead' && role !== 'member') ||
        memberCount < 1 || row.willEmpty !== willEmpty) {
        throw notTheServer();
      }
      seen.add(projectId);
      return { id: projectId, code, role, memberCount, willEmpty };
    });
    return { projects, scopeToken };
  }

  async confirmTeamLeave(teamId: string, accountId: string, scopeToken: string, current: () => boolean): Promise<void> {
    if (!scopeToken) {
      throw new TeamRequestError('refused', 'leave_scope_changed');
    }
    const answer = await this.ask({
      method: 'POST', path: teamPath(teamId) + '/leave/confirm', body: JSON.stringify({ scopeToken }), canSend: current,
    });
    if (id(answer, 'accountId') !== accountId || answer.status !== 'removed') {
      throw notTheServer();
    }
  }

  async leaveProject(teamId: string, projectId: string, accountId: string): Promise<void> {
    if (!isTeamUuid(projectId)) {
      throw new TeamRequestError('refused', 'validation');
    }
    const answer = await this.post(teamPath(teamId, projectId) + '/leave', {});
    if (id(answer, 'accountId') !== accountId) {
      throw notTheServer();
    }
  }

  async devices(teamId: string): Promise<TeamDeviceRow[]> {
    return readList(await this.get(`${teamPath(teamId)}/devices`), 'devices', (row: TeamJson): TeamDeviceRow => ({
      deviceId: id(row, 'deviceId'), name: cleanTeamName(optionalText(row, 'deviceName')),
      model: cleanTeamName(optionalText(row, 'deviceModel')),
      accountId: optionalText(row, 'accountId'), kind: typeof row['kind'] === 'number' ? row['kind'] as number : 0,
      isRevoked: row['revokedSeq'] !== null || row['revokedAt'] !== null,
    }));
  }

  async requests(teamId: string): Promise<TeamRequestRow[]> {
    return readList(await this.get(`${teamPath(teamId)}/devices/requests`), 'requests', readRequestRow);
  }

  /** One request, also after it ended. Whoever made it may ask, and whoever runs the team. */
  async request(teamId: string, requestId: string): Promise<TeamRequestState> {
    return readRequestState(await this.get(requestPath(teamId, requestId)));
  }

  /** Asks for a device to be let in, and says until when that holds. `model` tells people what kind of phone it is. */
  async sendRequest(teamId: string, body: Uint8Array, signature: Uint8Array, model: string): Promise<number> {
    const sent: TeamJson = { body: encodeBase64(body), signature: encodeBase64(signature) };
    if (model.length > 0) {
      sent['deviceModel'] = model;
    }
    return time(await this.post(`${teamPath(teamId)}/devices/requests`, sent), 'expiresAt');
  }

  /** Takes a request of this account back. */
  async withdraw(teamId: string, requestId: string): Promise<void> {
    await this.ask({ method: 'DELETE', path: requestPath(teamId, requestId) });
  }

  /** Gives a new device's part of the digits, which cannot be changed after that. */
  async reveal(teamId: string, requestId: string, nonce: Uint8Array): Promise<void> {
    await this.post(`${requestPath(teamId, requestId)}/reveal`, { nonce: encodeBase64(nonce) });
  }

  /**
   * Leaves this device's part of the digits with a request, or its answer to the code. The same one may be sent again.
   * Says until when it can approve the new device by that.
   */
  async offerCheck(teamId: string, requestId: string, deviceId: string, nonce: Uint8Array): Promise<number> {
    const sent: TeamJson = { approverDeviceId: deviceId, nonce: encodeBase64(nonce) };
    return time(await this.post(`${requestPath(teamId, requestId)}/sas`, sent), 'expiresAt');
  }

  /** Puts the commit on the record that lets a new device in. `older` are keys it may have besides the one in there. */
  async approve(teamId: string, requestId: string, draft: TeamDraft, older: TeamSealedKey[]): Promise<void> {
    const sent: TeamJson = { teamCommit: signedJson(draft.record) };
    if (draft.envelopes.length > 0) {
      sent['teamEnvelopes'] = newKeysJson(draft);
    }
    if (older.length > 0) {
      sent['backfillEnvelopes'] = keysJson(older);
    }
    await this.post(`${requestPath(teamId, requestId)}/approve`, sent);
  }

  /** The same for somebody whom an open invitation brought. `project` is the commit that lets them into its project. */
  async confirm(
    teamId: string, inviteId: string, accountId: string, draft: TeamDraft, project: TeamDraft | null
  ): Promise<void> {
    if (!isTeamUuid(inviteId)) {
      throw new TeamRequestError('refused', 'validation');
    }
    const sent: TeamJson = { accountId, teamCommit: signedJson(draft.record), teamEnvelopes: newKeysJson(draft) };
    if (project !== null) {
      sent['projectCommit'] = signedJson(project.record);
      sent['projectEnvelopes'] = newKeysJson(project);
    }
    await this.post(`${teamPath(teamId)}/invites/${inviteId}/confirm`, sent);
  }

  /** Turns a request down. */
  async decline(teamId: string, requestId: string): Promise<void> {
    await this.post(`${requestPath(teamId, requestId)}/decline`, {});
  }

  /** The invitations that nobody has seen to. */
  async invites(teamId: string): Promise<TeamInviteRow[]> {
    return readList(await this.get(`${teamPath(teamId)}/invites`), 'invites', (row: TeamJson): TeamInviteRow => ({
      id: id(row, 'id'), inviterId: id(row, 'inviterId'),
      inviterName: cleanTeamName(optionalText(row, 'inviterDisplayName')), accountId: optionalId(row, 'accountId'),
      projectId: optionalId(row, 'projectId'), claimedBy: optionalId(row, 'claimedBy'),
      expiresAt: time(row, 'expiresAt'),
    }));
  }

  /** What an invitation is for. `token` is what a link has for the server that made it, and only that one gets it. */
  async previewLink(token: string): Promise<TeamLinkRow> {
    const request: TeamScopedRequest = {
      method: 'POST', path: `${LINKS}/preview`, body: JSON.stringify({ token }), rateLinkId: await linkRateId(token),
    };
    const answer = await this.ask(request);
    return {
      instanceId: id(answer, 'instanceId'), teamId: id(answer, 'teamId'), name: cleanTeamName(text(answer, 'name')),
      inviterId: id(answer, 'inviterId'), inviterName: cleanTeamName(optionalText(answer, 'inviterDisplayName')),
      projectCode: cleanTeamName(optionalText(answer, 'projectCode')),
      isOpen: answer['requiresConfirmation'] !== false, expiresAt: time(answer, 'expiresAt'),
    };
  }

  /** The commits of the team that an invitation is for, from `seq` on. */
  async linkChain(token: string, seq: number, teamId: string): Promise<TeamChainPage> {
    const request: TeamScopedRequest = {
      method: 'POST', path: `${LINKS}/chain`, body: JSON.stringify({ token, fromSeq: seq }), rateTeamId: teamId,
    };
    return readChainPage(await this.ask(request));
  }

  /** Uses an invitation, which works once. */
  async useLink(token: string, teamId?: string): Promise<TeamLinkUse> {
    const request: TeamScopedRequest = {
      method: 'POST', path: `${LINKS}/claim`, body: JSON.stringify({ token }), rateTeamId: teamId,
    };
    const answer = await this.ask(request);
    return { teamId: id(answer, 'teamId'), inviteId: id(answer, 'inviteId') };
  }

  /** Turns an invitation down, so that nobody can use it any more. */
  async refuseLink(token: string): Promise<void> {
    const request: TeamScopedRequest = {
      method: 'POST', path: `${LINKS}/decline`, body: JSON.stringify({ token }), rateLinkId: await linkRateId(token),
    };
    await this.ask(request);
  }

  /** Hands keys that a device of this account has over to others that may have them. */
  async handOver(
    teamId: string, projectId: string, senderId: string, keys: TeamSealedKey[], canSend?: () => boolean
  ): Promise<void> {
    const sent: TeamJson = { senderDeviceId: senderId, envelopes: keysJson(keys) };
    const answer = await this.ask({
      method: 'POST', path: `${teamPath(teamId, projectId)}/envelopes`, body: JSON.stringify(sent), canSend,
    });
    // A replay after a lost receipt can store zero. A missing or impossible count proves nothing.
    if (count(answer, 'stored') > keys.length) {
      throw notTheServer();
    }
  }

  /** Adds what opens published objects with the newest key. */
  async wrap(teamId: string, projectId: string, wraps: TeamSignedRecord[]): Promise<void> {
    const sent = wraps.map(({ body, signature }: TeamSignedRecord): TeamJson =>
      ({ record: encodeBase64(body), signature: encodeBase64(signature) }));
    await this.post(`${teamPath(teamId, projectId)}/objects/wraps`, { wraps: sent });
  }

  async rekeys(teamId: string): Promise<TeamRekeyRow[]> {
    return readList(await this.get(`${teamPath(teamId)}/rekey`), 'tasks', (row: TeamJson): TeamRekeyRow => ({
      id: id(row, 'id'), projectId: optionalId(row, 'projectId'), reason: text(row, 'reason'),
      accountId: optionalId(row, 'targetAccountId'), deviceId: optionalId(row, 'targetDeviceId'),
      anchors: readAnchors(row, 'projectAnchors'), createdAt: time(row, 'createdAt'),
    }));
  }

  /** Puts a commit on a record that takes something away, or only makes another key. */
  async append(teamId: string, projectId: string, draft: TeamDraft, chainAction: TeamChainAction): Promise<void> {
    const request: TeamScopedRequest = {
      method: 'POST', path: `${teamPath(teamId, projectId)}/chain`, chainAction,
      body: JSON.stringify({ commit: signedJson(draft.record), envelopes: newKeysJson(draft) }),
    };
    await this.ask(request);
  }

  /** The projects that a commit has to name which takes devices of this account out of the team. */
  async anchors(teamId: string, deviceIds: string[]): Promise<TeamAnchorRow[]> {
    const answer = await this.post(`${teamPath(teamId)}/chain/anchors`, { deviceIds });
    if (answer['anchors'] === undefined) {
      throw notTheServer();
    }
    return readAnchors(answer, 'anchors');
  }

  /** Has the server let a device of this account do nothing more, also when it is the last one. */
  async shutOut(teamId: string, deviceId: string): Promise<void> {
    const path = `${teamPath(teamId)}/devices/${deviceId}`;
    await this.ask({ method: 'DELETE', path, headers: { 'Yuyu-Confirm': 'last_device' } });
  }

  /** The commits from `seq` on, as many as fit a page. */
  async chain(teamId: string, projectId: string, seq: number): Promise<TeamChainPage> {
    return readChainPage(await this.get(`${teamPath(teamId, projectId)}/chain/from/${seq}`));
  }

  /** The keys that were sealed for a device, from `epoch` on. */
  async envelopes(teamId: string, projectId: string, deviceId: string, epoch: number): Promise<TeamEnvelopePage> {
    if (!isTeamUuid(deviceId)) {
      throw new TeamRequestError('refused', 'validation');
    }
    const path = `${teamPath(teamId, projectId)}/devices/${deviceId}/envelopes/from/${epoch}`;
    const answer = await this.get(path);
    const next = answer['nextEpoch'];
    return {
      envelopes: readList(answer, 'envelopes', (row: TeamJson): TeamEnvelopeRow => ({
        epoch: count(row, 'epoch'), senderId: optionalText(row, 'senderDeviceId'), sealed: binary(row, 'envelope'),
      })),
      nextEpoch: next === undefined || next === null ? null : count(answer, 'nextEpoch'),
    };
  }

  /** What a project is called and about, in one version or the latest. */
  async projectInfo(teamId: string, projectId: string, version: number = 0): Promise<TeamObjectRow> {
    return this.object(teamPath(teamId, projectId), version);
  }

  async repositories(teamId: string, projectId: string): Promise<string[]> {
    const answer = await this.get(`${teamPath(teamId, projectId)}/repositories`);
    return readList(answer, 'repositories', (row: TeamJson): string => id(row, 'id'));
  }

  async repository(teamId: string, projectId: string, repositoryId: string, version: number): Promise<TeamObjectRow> {
    return this.object(`${teamPath(teamId, projectId)}/repositories/${repositoryId}`, version);
  }

  async resources(teamId: string, projectId: string): Promise<TeamResourceRow[]> {
    const answer = await this.get(`${teamPath(teamId, projectId)}/resources`);
    return readList(answer, 'resources', (row: TeamJson): TeamResourceRow => ({
      id: id(row, 'id'), version: count(row, 'version'),
    }));
  }

  async resource(teamId: string, projectId: string, resourceId: string, version: number): Promise<TeamObjectRow> {
    return this.object(`${teamPath(teamId, projectId)}/resources/${resourceId}`, version);
  }

  /** Which skills and prompts a project uses. */
  async activations(teamId: string, projectId: string, version: number): Promise<TeamObjectRow> {
    return this.object(`${teamPath(teamId, projectId)}/activations`, version);
  }

  /** Which skills and prompts were taken back. */
  async withdrawals(teamId: string, projectId: string, version: number): Promise<TeamObjectRow> {
    return this.object(`${teamPath(teamId, projectId)}/withdrawals`, version);
  }

  /** Leaves a note for whoever runs the team that this device refused something. `head` is the last it had checked. */
  async alarm(teamId: string, projectId: string, reasonCode: string, head: TeamChainHead | null): Promise<void> {
    const note: TeamJson = { reasonCode };
    if (projectId.length > 0) {
      note['projectId'] = projectId;
    }
    if (head !== null) {
      note['seq'] = head.seq;
      note['hash'] = encodeBase64(head.hash);
    }
    await this.send({ method: 'POST', path: `${teamPath(teamId)}/security-alarms`, body: JSON.stringify(note) });
  }

  private async object(path: string, version: number): Promise<TeamObjectRow> {
    return readTeamObject(await this.get(version > 0 ? `${path}/versions/${version}` : path));
  }

  private async get(path: string): Promise<TeamJson> {
    return this.ask({ method: 'GET', path });
  }

  private async post(path: string, sent: TeamJson): Promise<TeamJson> {
    return this.ask({ method: 'POST', path, body: JSON.stringify(sent) });
  }

  private get isTooMuch(): boolean {
    return this.givesUp && this.asked >= TEAM_REQUEST_BUDGET && this.unanswered < MAX_UNANSWERED;
  }

  protected async ask(request: AccountRequest): Promise<TeamJson> {
    while (this.isTooMuch) {
      await this.takeRest();
    }
    this.asked++;
    return this.send(request);
  }

  /** Waits once for everybody who still wants to ask something. */
  private takeRest(rest: (() => Promise<void>) | null = this.rest): Promise<void> {
    if (rest === null) {
      throw new TeamRequestError('later', 'enough');
    }
    this.resting = this.resting ?? rest().then((): void => {
      this.asked = 0;
    }, (error: Error): void => {
      throw asTeamRequestError(error);
    }).finally((): void => {
      this.resting = null;
    });
    return this.resting;
  }

  private async send(request: AccountRequest): Promise<TeamJson> {
    if (this.givesUp && this.unanswered >= MAX_UNANSWERED) {
      throw notTheServer();
    }
    request.quiet = this.quiet;
    request.maxAnswerBytes = MAX_ANSWER_BYTES;
    let response: AccountResponse;
    try {
      response = await this.sender(request);
    } catch (error) {
      // A locally delayed operation sent nothing. It cannot use the budget or trip the offline cutoff.
      if (error instanceof TeamRequestError && (error.status === 429 || error.trouble === 'update-required')) {
        this.asked = Math.max(0, this.asked - 1);
        throw error;
      }
      this.unanswered++;
      throw asTeamRequestError(error);
    }
    this.unanswered = 0;
    if (isTeamLeaveStep(request.path) && response.status !== 200) {
      throw leaveRefusal(response);
    }
    if (response.status < 200 || response.status >= 300) {
      throw readRefusal(response);
    }
    return readJson(response.body);
  }
}
