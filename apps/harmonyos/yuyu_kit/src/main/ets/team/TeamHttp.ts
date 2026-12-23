// What the app asks a server about teams, and what it takes for the server's answer.

import { decodeBase64, encodeBase64 } from '../crypto/BaseEncoding';
import type { TeamChainHead } from '../crypto/TeamSuite';
import { AccountError, parseServiceDate, readServiceFailure } from '../protocol/AccountClient';
import type { AccountRequest, AccountResponse } from '../protocol/AccountClient';

/**
 * - `offline`: nobody answered, something else did, or the server cannot for now. It says nothing about the team.
 * - `signed-out`: the server wants a new sign-in.
 * - `refused`: the server itself said no, for the reason in `code`.
 */
export type TeamRequestTrouble = 'offline' | 'signed-out' | 'refused';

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

  /** Whether the server says that something is not there, or not for this account. */
  get isDenial(): boolean {
    return this.trouble === 'refused' && (this.status === 403 || this.status === 404);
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
}

export interface TeamProjectRow {
  id: string;
  code: string;
}

export interface TeamDeviceRow {
  deviceId: string;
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
  expiresAt: number;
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

/** A change of keys that is still to be made. */
export interface TeamRekeyRow {
  id: string;
  /** '' for the team's own. */
  projectId: string;
  reason: string;
  createdAt: number;
}

/** A chain or a long text can take megabytes. */
const MAX_ANSWER_BYTES = 8 * 1024 * 1024;
const MAX_UNANSWERED = 2;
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

/** Not what the server answers with, so somebody else did. */
function notTheServer(): TeamRequestError {
  return new TeamRequestError('offline', 'network');
}

function readRefusal(response: AccountResponse): TeamRequestError {
  const failure = readServiceFailure(response);
  const code = failure !== null && failure.error !== undefined ? failure.error : '';
  if (!SERVER_CODE_RE.test(code)) {
    return notTheServer();
  }
  if (response.status === 401 || code === 'reauth_required') {
    return new TeamRequestError('signed-out', code, {}, response.status);
  }
  const answer = JSON.parse(response.body) as TeamJson;
  const isPassing = response.status === 429 || response.status >= 500;
  return new TeamRequestError(isPassing ? 'offline' : 'refused', code, answer, response.status);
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

/** Control characters and direction marks could make a text read as something else. */
function visible(value: string): string {
  let out = '';
  for (const char of value) {
    const code = char.codePointAt(0) as number;
    const isHidden = code < 0x20 || (code >= 0x7f && code <= 0x9f) || (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x2028 && code <= 0x202e) || (code >= 0x2060 && code <= 0x206f) || code === 0xfeff;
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
    deviceModel: cleanTeamName(optionalText(row, 'deviceModel')), expiresAt: time(row, 'expiresAt'),
  };
}

function readRequestState(answer: TeamJson): TeamRequestState {
  const revealed = answer['revealedNonce'];
  const declinedBy = answer['declinedBy'];
  return {
    row: readRequestRow(answer), status: text(answer, 'status'),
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

/** One account's questions to one server. Every method throws a `TeamRequestError` when it got no answer to them. */
export class TeamApi {
  private readonly sender: TeamSender;
  private readonly givesUp: boolean;
  private readonly quiet: boolean;
  /** How many requests in a row nobody answered. */
  private unanswered: number = 0;

  /**
   * `givesUp` is for one pass over a team, which asks dozens of things: after two of them without an answer it asks
   * no more. `quiet` marks a pass that nobody waits for.
   */
  constructor(sender: TeamSender, givesUp: boolean = false, quiet: boolean = false) {
    this.sender = sender;
    this.givesUp = givesUp;
    this.quiet = quiet;
  }

  async teams(): Promise<TeamListing[]> {
    return readList(await this.get('/api/v1/teams'), 'teams', (row: TeamJson): TeamListing => ({
      id: id(row, 'id'), name: cleanTeamName(text(row, 'name')), role: text(row, 'role'),
      isRestoring: row['restoreReplayMode'] === true,
    }));
  }

  async members(teamId: string): Promise<TeamPersonRow[]> {
    return readList(await this.get(`${teamPath(teamId)}/members`), 'members', (row: TeamJson): TeamPersonRow => ({
      accountId: id(row, 'accountId'), name: cleanTeamName(optionalText(row, 'displayName')), role: text(row, 'role'),
      status: text(row, 'status'), isDisabled: row['accountStatus'] === 'disabled',
    }));
  }

  async projects(teamId: string): Promise<TeamProjectRow[]> {
    return readList(await this.get(`${teamPath(teamId)}/projects`), 'projects', (row: TeamJson): TeamProjectRow => ({
      id: id(row, 'id'), code: cleanTeamName(optionalText(row, 'code')),
    }));
  }

  async devices(teamId: string): Promise<TeamDeviceRow[]> {
    return readList(await this.get(`${teamPath(teamId)}/devices`), 'devices', (row: TeamJson): TeamDeviceRow => ({
      deviceId: id(row, 'deviceId'), name: cleanTeamName(optionalText(row, 'deviceName')),
      model: cleanTeamName(optionalText(row, 'deviceModel')),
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

  async rekeys(teamId: string): Promise<TeamRekeyRow[]> {
    return readList(await this.get(`${teamPath(teamId)}/rekey`), 'tasks', (row: TeamJson): TeamRekeyRow => ({
      id: id(row, 'id'), projectId: optionalText(row, 'projectId'), reason: text(row, 'reason'),
      createdAt: time(row, 'createdAt'),
    }));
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
    await this.post(`${teamPath(teamId)}/security-alarms`, note);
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

  protected async ask(request: AccountRequest): Promise<TeamJson> {
    if (this.givesUp && this.unanswered >= MAX_UNANSWERED) {
      throw notTheServer();
    }
    request.quiet = this.quiet;
    request.maxAnswerBytes = MAX_ANSWER_BYTES;
    let response: AccountResponse;
    try {
      response = await this.sender(request);
    } catch (error) {
      this.unanswered++;
      throw asTeamRequestError(error);
    }
    this.unanswered = 0;
    if (response.status < 200 || response.status >= 300) {
      throw readRefusal(response);
    }
    return readJson(response.body);
  }
}
