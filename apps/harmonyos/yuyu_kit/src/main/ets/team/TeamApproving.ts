// Letting other devices into a team: this account's own, by a code or by digits, and for the owner and the admins those
// of other people, by digits. What gets signed is what the user has seen, so the record and the request are read again
// right before.

import { bytesEqual, decodeBase64, encodeBase64, encodeHex } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import { TeamCryptoError } from '../crypto/TeamCbor';
import { isProjectLead, isTeamManager } from '../crypto/TeamChain';
import type { TeamOperation } from '../crypto/TeamCommit';
import { teamDeviceId } from '../crypto/TeamHpke';
import {
  parseTeamEnrollment, parseTeamScanCode, teamSafetyCode, teamScanAnswer, verifyTeamEnrollment,
} from '../crypto/TeamIdentity';
import type { TeamEnrollment, TeamScanCode } from '../crypto/TeamIdentity';
import { draftTeamCommit } from '../crypto/TeamWriter';
import type { TeamCommitSigner, TeamDraft, TeamSealedKey } from '../crypto/TeamWriter';
import { latestHandled, teamHex, teamInviteOf, teamNeedsLead, teamSignerOf, teamWaitingDevices } from './TeamContent';
import type { TeamSavedContent, TeamWaitingDevice } from './TeamContent';
import { pauseTeamScope } from './TeamFault';
import { asTeamRequestError, MOST_TEAM_KEYS } from './TeamHttp';
import type { TeamApi, TeamChallengeRow, TeamInviteRow, TeamRequestError, TeamRequestState } from './TeamHttp';
import { teamIdBytes, teamIdText, teamScopeKeys } from './TeamKeys';
import type { TeamGivenCheck, TeamOwnDevice } from './TeamKeys';
import { TeamObstacle, teamObstacleOf } from './TeamObstacle';
import type { TeamObstacleReason } from './TeamObstacle';
import type { TeamRecord } from './TeamRecord';
import { checkTeamRequests } from './TeamRequests';
import type { TeamCheckedRequest } from './TeamRequests';
import { sealTeamKeys } from './TeamUpkeep';
import { forgetTeamCheck, TeamExpectedDigits } from './TeamWork';
import type { TeamWork } from './TeamWork';

/** The code of a new device, as it was read here. Printing it shows nothing of it. */
export class TeamScannedCode {
  private readonly read: () => TeamScanCode;

  constructor(code: TeamScanCode) {
    this.read = (): TeamScanCode => code;
  }

  code(): TeamScanCode {
    return this.read();
  }

  toString(): string {
    return '[code]';
  }

  toJSON(): string {
    return '[code]';
  }
}

/** Null when a text is no code of a new device, or a damaged one. */
export function readTeamScanCode(text: string): TeamScannedCode | null {
  try {
    return new TeamScannedCode(parseTeamScanCode(text));
  } catch (error) {
    if (error instanceof TeamCryptoError) {
      return null;
    }
    throw error;
  }
}

/** What shows that a request comes from the device that the user means: its code, or the digits that it shows. */
export type TeamProof = TeamScannedCode | string[];

/**
 * - `device`: one of the account's own, which its code lets in.
 * - `other`: somebody else's, which takes digits. There is no `device` when this account cannot let it in.
 * - `expired`: nobody can let it in by this code any more.
 * - `approved`: it is in the team already.
 * - `not-in`: this phone is not in that team itself.
 * - `differs`: the server has something else under the same request, and the team is paused for that.
 * - `unknown`: no code of a device, or none for a team that is here.
 */
export type TeamScanResult = 'device' | 'other' | 'expired' | 'approved' | 'not-in' | 'differs' | 'unknown';

/** What a code turned out to be. */
export interface TeamScan {
  result: TeamScanResult;
  teamId: string;
  device: TeamWaitingDevice | null;
  /** For letting the device in. */
  code: TeamScannedCode | null;
}

/** How far this device is with comparing digits with another one. */
export interface TeamCheck {
  /**
   * - `started`: the other device has not picked this one yet.
   * - `entering`: it shows its digits, and `digits` tells whether what the user types is the same.
   * - `over`: that took too long.
   */
  step: 'started' | 'entering' | 'over';
  /** Until when the other device can be let in by that, or 0 until the server has said so. */
  expiresAt: number;
  digits: TeamExpectedDigits | null;
}

export interface TeamApproverOptions {
  api: TeamApi;
  accountId: string;
  work: TeamWork;
  /** In milliseconds. */
  now: () => number;
  /** Writes down what is new, and says whether that worked. */
  keep: () => Promise<boolean>;
  /**
   * Reads the team's record and who waits now, with the record of a project if that is not ''. It fails with a
   * `TeamObstacle` when not all of that came or the team is paused.
   */
  look: (projectId: string) => Promise<TeamRecord>;
  wait: (milliseconds: number) => Promise<void>;
}

/** What lets a device in. */
interface Admission {
  team: TeamDraft;
  /** The keys that it may have besides the one that comes with the commit. */
  older: TeamSealedKey[];
  /** What lets its owner into the project that came with their invitation, or null. */
  project: TeamDraft | null;
}

const NONCE_BYTES = 16;
const KEY_BYTES = 32;
const MEMBER = 2;
const BUSY_MS = 1000;

function random(length: number): Uint8Array {
  return currentCryptoPrimitives().randomBytes(length);
}

/** Why the server lets no device in. */
function refusalOf(error: unknown): TeamObstacle {
  const failure = asTeamRequestError(error);
  return failure.trouble === 'refused' && failure.status === 403
    ? new TeamObstacle('not-allowed') : teamObstacleOf(failure);
}

/** The digits that the other device shows once it gave `revealed`. Null when it had promised another part of them. */
async function digitsOf(
  check: TeamGivenCheck, revealed: Uint8Array, { kem, sign }: TeamOwnDevice
): Promise<TeamExpectedDigits | null> {
  try {
    return new TeamExpectedDigits(await teamSafetyCode(parseTeamEnrollment(check.body), revealed, { sign, kem },
      check.nonce, check.nonce));
  } catch (error) {
    if (error instanceof TeamCryptoError) {
      return null;
    }
    throw error;
  }
}

/** Works out what the other devices have to show, which is not kept with the checks. */
export async function prepareTeamChecks(work: TeamWork): Promise<void> {
  const { checks, device } = work.saved.keys;
  for (const [requestId, check] of checks) {
    const digits = device === null || check.revealed === null || check.isOver
      ? null : await digitsOf(check, check.revealed, device);
    if (digits !== null) {
      work.expected.set(requestId, digits);
    }
  }
}

/** How far comparing digits is, by request. */
export function teamChecksOf(work: TeamWork): Map<string, TeamCheck> {
  const checks = new Map<string, TeamCheck>();
  work.saved.keys.checks.forEach(({ expiresAt, isOver }: TeamGivenCheck, requestId: string): void => {
    const digits = isOver ? null : work.expected.get(requestId) ?? null;
    checks.set(requestId, { step: isOver ? 'over' : digits !== null ? 'entering' : 'started', expiresAt, digits });
  });
  return checks;
}

/** Takes a request off the list that this device can do nothing more about. Others still can. */
export function putTeamRequestAside(work: TeamWork, requestId: string): void {
  const { content } = work;
  if (content !== null && !content.aside.includes(requestId)) {
    content.aside = [...content.aside, requestId];
    content.view = { ...content.view, waiting: withoutRequest(content, requestId) };
  }
  forgetTeamCheck(work, requestId);
}

function withoutRequest({ view }: TeamSavedContent, id: string): TeamWaitingDevice[] {
  return view.waiting.filter(({ requestId }: TeamWaitingDevice): boolean => requestId !== id);
}

/** Lets devices into one team, with the keys of this one. */
export class TeamApprover {
  private readonly api: TeamApi;
  private readonly accountId: string;
  private readonly work: TeamWork;
  private readonly now: () => number;
  private readonly keep: () => Promise<boolean>;
  private readonly look: (projectId: string) => Promise<TeamRecord>;
  private readonly wait: (milliseconds: number) => Promise<void>;

  constructor(options: TeamApproverOptions) {
    this.api = options.api;
    this.accountId = options.accountId;
    this.work = options.work;
    this.now = options.now;
    this.keep = options.keep;
    this.look = options.look;
    this.wait = options.wait;
  }

  /** What was read last. Each look puts another one in its place. */
  private get content(): TeamSavedContent {
    return this.work.content as TeamSavedContent;
  }

  private get own(): TeamOwnDevice {
    const { device } = this.work.saved.keys;
    if (device === null) {
      throw new TeamObstacle('not-allowed');
    }
    return device;
  }

  /** Finds the device that shows a code. Nobody is told of it, since the user has not seen yet which one it is. */
  async find(code: TeamScannedCode): Promise<TeamScan> {
    const { body, enrollment } = code.code();
    const { teamId } = this.work;
    const requestId = teamIdText(enrollment.request);
    const hex = encodeHex(enrollment.request);
    const scanOf = (result: TeamScanResult, device: TeamWaitingDevice | null = null): TeamScan =>
      ({ result, teamId, device, code: result === 'device' ? code : null });
    let record = await this.look('');
    if (this.work.saved.keys.device === null) {
      return scanOf('not-in');
    }
    if (teamIdText(enrollment.account) !== this.accountId) {
      const isIt = (device: TeamWaitingDevice): boolean => device.requestId === requestId;
      return scanOf('other', this.content.view.waiting.find(isIt) ?? null);
    }
    const state = await this.read(requestId);
    if (state?.status === 'approved') {
      // Somebody may have seen to it since the record was read.
      record = await this.look('');
    }
    if (record.approvals.has(hex)) {
      return scanOf('approved');
    }
    if (state?.status !== 'pending' || this.content.aside.includes(requestId)) {
      return scanOf('expired');
    }
    const rows = await checkTeamRequests([state.row], [], record.scope);
    if (rows.length === 0 || rows[0].body !== encodeBase64(body)) {
      this.mistrust();
      return scanOf('differs');
    }
    const [device] = teamWaitingDevices(record, this.accountId, rows, {
      names: this.content.view.names, invites: [], people: null,
    });
    return scanOf('device', device);
  }

  /** Gets ready to compare digits with a device. This one can do that once for each request. */
  async startCheck(seen: TeamWaitingDevice): Promise<void> {
    const record = await this.look('');
    const { body, requestId, signature } = this.requestOf(seen, record);
    const { checks } = this.work.saved.keys;
    if (!checks.has(requestId)) {
      const check: TeamGivenCheck = {
        body: decodeBase64(body) as Uint8Array, signature: decodeBase64(signature) as Uint8Array,
        nonce: random(NONCE_BYTES), expiresAt: 0, revealed: null, isOver: false,
      };
      checks.set(requestId, check);
      this.work.hasNewKeys = true;
      if (!await this.keep()) {
        if (checks.get(requestId) === check) {
          forgetTeamCheck(this.work, requestId);
        }
        throw new TeamObstacle('cannot-keep');
      }
    }
    await this.follow(seen);
  }

  /** Goes on with comparing digits. That is little to ask for, so it can be done every few seconds. */
  async follow(seen: TeamWaitingDevice): Promise<void> {
    if (!this.work.saved.keys.checks.has(seen.requestId) || !await this.compare(seen.requestId)) {
      throw await this.whyGone(seen);
    }
  }

  /**
   * Looks how far comparing digits is. The server is given this device's part of them until it has it, always the same
   * one, and the part of the other device only counts when it is the one that its request had promised. False when that
   * device does not wait any more.
   */
  private async compare(requestId: string): Promise<boolean> {
    const { own, work } = this;
    const { checks } = work.saved.keys;
    const check = checks.get(requestId);
    if (check === undefined) {
      throw new TeamObstacle('gone');
    }
    if (check.isOver) {
      throw new TeamObstacle('check-over');
    }
    if (check.expiresAt === 0) {
      await this.offer(requestId, check.nonce);
    }
    const state = await this.read(requestId);
    if (state === null) {
      return false;
    }
    const { challenges, revealed, row, status } = state;
    const digits = work.expected.get(requestId) ?? (revealed === null ? null : await digitsOf(check, revealed, own));
    if (checks.get(requestId) !== check) {
      // The user has put it aside meanwhile.
      throw new TeamObstacle('gone');
    }
    if (row.body !== encodeBase64(check.body)) {
      throw this.mistrust();
    }
    if (status !== 'pending') {
      return false;
    }
    const mine = challenges.find(({ deviceId }: TeamChallengeRow): boolean => deviceId === own.id);
    const isKept = mine !== undefined && bytesEqual(mine.nonce, check.nonce);
    if (!isKept && check.expiresAt === 0) {
      // The server never took it, so there is nothing to go on with.
      forgetTeamCheck(work, requestId);
      throw this.whyNoCheck(challenges, mine !== undefined, revealed !== null);
    }
    if ((mine !== undefined && !isKept) || (revealed !== null && digits === null)) {
      throw this.mistrust();
    }
    if (mine === undefined || mine.isExpired) {
      check.isOver = true;
      work.expected.delete(requestId);
      work.hasNewKeys = true;
      throw new TeamObstacle('check-over');
    }
    if (check.expiresAt === 0) {
      check.expiresAt = mine.expiresAt;
      work.hasNewKeys = true;
    }
    if (check.revealed === null && digits !== null) {
      check.revealed = revealed;
      work.expected.set(requestId, digits);
      work.hasNewKeys = true;
    }
    return true;
  }

  /**
   * Lets a device in. It is safe to do that again when nobody answered. While the team gets new keys it fails with
   * `updating`, and can be tried again every few seconds.
   */
  async approve(seen: TeamWaitingDevice, proof: TeamProof): Promise<void> {
    const met = new Set<TeamObstacleReason>();
    for (;;) {
      const obstacle = await this.letIn(seen, proof);
      if (obstacle === null) {
        return;
      }
      if (met.has(obstacle.reason)) {
        throw obstacle;
      }
      met.add(obstacle.reason);
    }
  }

  /** Turns a request down. Nobody gets anything by that, so it takes no look at the team before. */
  async decline(seen: TeamWaitingDevice): Promise<void> {
    const { accountId, invite, inviterId, kind, name, requestId } = seen;
    try {
      await this.api.decline(this.work.teamId, requestId);
    } catch (error) {
      if (['team_conflict', 'not_found'].includes(asTeamRequestError(error).code)) {
        // Somebody has seen to it, it ran out, or this account has no say in it any more.
        throw await this.whyGone(seen);
      }
      const obstacle = refusalOf(error);
      throw obstacle.reason === 'not-allowed' && invite === 'open' ? this.needsLead(inviterId) : obstacle;
    }
    const { content } = this.work;
    if (content !== null) {
      content.view = {
        ...content.view, waiting: withoutRequest(content, requestId),
        handled: latestHandled([
          { requestId, accountId, kind, name, isApproved: false, by: '', at: this.now() }, ...content.view.handled,
        ]),
      };
    }
    forgetTeamCheck(this.work, requestId);
  }

  /** Tries to let a device in. What was in the way and may not be the next time is returned, and the rest thrown. */
  private async letIn(seen: TeamWaitingDevice, proof: TeamProof): Promise<TeamObstacle | null> {
    const record = await this.look(seen.projectId);
    const seq = record.approvals.get(teamHex(seen.requestId));
    if (seq !== undefined && teamIdText(record.commits[seq].commit.signer) === this.own.id) {
      // It got there before, and only the answer was lost.
      return null;
    }
    const row = this.requestOf(seen, record);
    const isByCode = proof instanceof TeamScannedCode;
    const asked = isByCode ? await this.answerCode(proof.code(), row) : await this.checkDigits(proof, row);
    if (asked === null) {
      return new TeamObstacle('gone');
    }
    const invite = row.accountId === this.accountId ? null : teamInviteOf(row, this.content.lists.invites);
    const admission = await this.admissionOf(asked, isByCode, record, seen);
    await this.foresee(asked, admission, record, seen);
    try {
      if (invite !== null) {
        await this.api.confirm(this.work.teamId, invite.id, row.accountId, admission.team, admission.project);
      } else {
        await this.api.approve(this.work.teamId, row.requestId, admission.team, admission.older);
      }
    } catch (error) {
      return this.passing(asTeamRequestError(error), isByCode, invite);
    }
    this.settle(seen.requestId);
    await this.keep();
    try {
      await this.look('');
    } catch (error) {
      // It is in. The next pass reads the rest.
      if (!(error instanceof TeamObstacle)) {
        throw error;
      }
    }
    return null;
  }

  /**
   * The request that the user has looked at, as far as this account may still answer it and it still says the same.
   */
  private requestOf(seen: TeamWaitingDevice, record: TeamRecord): TeamCheckedRequest {
    if (this.work.saved.keys.device === null) {
      throw new TeamObstacle('not-allowed');
    }
    const { lists, view } = this.content;
    const now = view.waiting.find(({ requestId }: TeamWaitingDevice): boolean => requestId === seen.requestId);
    const row = lists.requests.find(({ requestId }: TeamCheckedRequest): boolean => requestId === seen.requestId);
    if (now === undefined || row === undefined) {
      const seq = record.approvals.get(teamHex(seen.requestId));
      if (seq !== undefined) {
        throw new TeamObstacle('approved-already', this.otherThanMe(teamSignerOf(record, seq)));
      }
      const mayAnswer = seen.accountId === this.accountId || isTeamManager(record.state, teamHex(this.accountId));
      throw new TeamObstacle(mayAnswer ? 'gone' : 'not-allowed');
    }
    if (now.accountId !== seen.accountId || now.kind !== seen.kind || now.fingerprint !== seen.fingerprint) {
      throw this.mistrust();
    }
    if (now.projectId !== seen.projectId || now.isReturning !== seen.isReturning) {
      throw new TeamObstacle('changed');
    }
    if (teamNeedsLead(view, now, this.accountId)) {
      throw this.needsLead(now.inviterId);
    }
    return row;
  }

  /** Why there is nothing to do any more about a request that has waited until now. */
  private async whyGone(seen: TeamWaitingDevice): Promise<TeamObstacle> {
    this.requestOf(seen, await this.look(''));
    return new TeamObstacle('gone');
  }

  private whyNoCheck(challenges: TeamChallengeRow[], isMine: boolean, isPicked: boolean): TeamObstacle {
    if (isMine) {
      return new TeamObstacle('answered-code');
    }
    if (!isPicked) {
      return new TeamObstacle('refused');
    }
    const other = challenges.find(({ isExpired }: TeamChallengeRow): boolean => !isExpired);
    return new TeamObstacle('checked-elsewhere', this.otherThanMe(other?.accountId ?? ''));
  }

  /** Leaves this device's part of the digits, or its answer to a code. False when the server takes none now. */
  private async offer(requestId: string, nonce: Uint8Array): Promise<boolean> {
    try {
      await this.api.offerCheck(this.work.teamId, requestId, this.own.id, nonce);
      return true;
    } catch (error) {
      if (asTeamRequestError(error).code !== 'team_conflict') {
        throw refusalOf(error);
      }
      // It may be there already, when only the answer was lost.
      return false;
    }
  }

  /** Null when the server has no such request, or none that is for this account. */
  private async read(requestId: string): Promise<TeamRequestState | null> {
    try {
      return await this.api.request(this.work.teamId, requestId);
    } catch (error) {
      const failure = asTeamRequestError(error);
      if (!failure.isDenial) {
        throw teamObstacleOf(failure);
      }
      return null;
    }
  }

  /** What the device asked for whose digits the user typed, or null when it does not wait any more. */
  private async checkDigits(groups: string[], { requestId }: TeamCheckedRequest): Promise<TeamEnrollment | null> {
    const { checks } = this.work.saved.keys;
    if (!checks.has(requestId)) {
      throw new TeamObstacle('check-over');
    }
    if (!await this.compare(requestId)) {
      return null;
    }
    const check = checks.get(requestId);
    if (check === undefined || this.work.expected.get(requestId)?.matchesAll(groups) !== true) {
      throw new TeamObstacle('mismatch');
    }
    return verifyTeamEnrollment({ body: check.body, signature: check.signature });
  }

  /** The same for a code. Its device can tell by the answer that this one has read it, so that goes first. */
  private async answerCode(
    { body, enrollment, secret }: TeamScanCode, row: TeamCheckedRequest
  ): Promise<TeamEnrollment | null> {
    if (row.accountId !== this.accountId || row.requestId !== teamIdText(enrollment.request)) {
      throw new TeamObstacle('refused');
    }
    if (row.body !== encodeBase64(body)) {
      throw this.mistrust();
    }
    const { id, kem, sign } = this.own;
    const answer = await teamScanAnswer(enrollment, secret, { sign, kem });
    if (!await this.offer(row.requestId, answer)) {
      const state = await this.read(row.requestId);
      if (state?.status !== 'pending') {
        return null;
      }
      // The same answer will do, also when its time is up.
      const mine = state.challenges.find(({ deviceId }: TeamChallengeRow): boolean => deviceId === id);
      if (mine === undefined || !bytesEqual(mine.nonce, answer)) {
        throw new TeamObstacle('check-started');
      }
    }
    return enrollment;
  }

  /** Signs what lets a device in, as things stand in the record. */
  private async admissionOf(
    asked: TeamEnrollment, isByCode: boolean, record: TeamRecord, { inviterId, projectId }: TeamWaitingDevice
  ): Promise<Admission> {
    const { own, work } = this;
    const { account, kem, kind, request, sign } = asked;
    const signer: TeamCommitSigner = { id: teamIdBytes(own.id), signSeed: own.signSeed.bytes() };
    const time = Math.floor(this.now() / 1000);
    const isMine = teamIdText(account) === this.accountId;
    const member = record.state.members.get(encodeHex(account));
    const device: TeamOperation = {
      code: 6, target: account, keys: { sign, kem }, kind, method: !isMine ? 4 : isByCode ? 1 : 2, request,
    };
    const nextKey = random(KEY_BYTES);
    const projectKey = random(KEY_BYTES);
    try {
      if (isMine) {
        const team = await draftTeamCommit(signer, record.state, { ops: [device], time });
        const { keys } = teamScopeKeys(work.saved.keys, '');
        const { epoch } = record.state;
        const older = await sealTeamKeys(record, keys, { id: await teamDeviceId(sign, kem), kem },
          member?.epoch ?? epoch, epoch, MOST_TEAM_KEYS);
        return { team, older, project: null };
      }
      const ops = member === undefined ? [{ code: 2, target: account }, device] : [device];
      const team = await draftTeamCommit(signer, record.state, { ops, nextKey, time });
      // Nobody can be let into a project that nobody has set up yet.
      const project = projectId.length > 0 ? work.records.get(projectId) : undefined;
      if (project === undefined) {
        return { team, older: [], project: null };
      }
      if (!isProjectLead(project.state, record.state, teamHex(this.accountId))) {
        throw this.needsLead(inviterId);
      }
      const grant: TeamOperation = { code: 22, target: account, role: MEMBER };
      return {
        team, older: [],
        project: await draftTeamCommit(signer, project.state, { ops: [grant], nextKey: projectKey, time }, team.next),
      };
    } catch (error) {
      if (!(error instanceof TeamCryptoError)) {
        throw error;
      }
      throw new TeamObstacle(error.code === 'commit_forbidden' ? 'not-allowed' : 'refused');
    } finally {
      nextKey.fill(0);
      projectKey.fill(0);
    }
  }

  /**
   * Takes down what is to be done for a device once it is in. That comes before the server is told, since it may only
   * come out later whether it is.
   */
  private async foresee(
    asked: TeamEnrollment, { older, project }: Admission, { state }: TeamRecord, seen: TeamWaitingDevice
  ): Promise<void> {
    const { content } = this;
    const deviceId = teamIdText(await teamDeviceId(asked.sign, asked.kem));
    if (state.members.has(encodeHex(asked.account))) {
      // Whoever is new has no right to older keys.
      const isAll = older.length > 0 && older[0].epoch === state.epoch && older.length < MOST_TEAM_KEYS;
      content.owed = content.owed.filter((other): boolean => other.deviceId !== deviceId)
        .concat({ deviceId, until: seen.expiresAt, done: isAll ? [''] : [] });
    }
    if (seen.accountId !== this.accountId) {
      content.toWrap = [...new Set([...content.toWrap, '', ...(project !== null ? [seen.projectId] : [])])];
    }
    if (!await this.keep()) {
      throw new TeamObstacle('cannot-keep');
    }
  }

  /** What the server had against an approval, as far as that may be different the next time. */
  private async passing(
    failure: TeamRequestError, isByCode: boolean, invite: TeamInviteRow | null
  ): Promise<TeamObstacle> {
    if (failure.isBusy) {
      await this.wait(BUSY_MS);
      return new TeamObstacle('too-often');
    }
    if (failure.code === 'chain_conflict') {
      return new TeamObstacle('overtaken');
    }
    if (failure.code === 'team_conflict') {
      return new TeamObstacle(isByCode ? 'gone' : 'check-over');
    }
    if (failure.code === 'not_found' && invite !== null) {
      // Whoever is not in a project is not told that it comes with an invitation.
      return this.needsLead(invite.inviterId);
    }
    throw refusalOf(failure);
  }

  /** Takes a device off the list that is in the team now. The record will say so. */
  private settle(id: string): void {
    const { content } = this;
    content.gone = content.gone.concat(
      content.view.waiting.filter(({ requestId }: TeamWaitingDevice): boolean => requestId === id));
    content.view = { ...content.view, waiting: withoutRequest(content, id) };
    forgetTeamCheck(this.work, id);
  }

  private needsLead(inviterId: string): TeamObstacle {
    return new TeamObstacle('needs-lead', this.otherThanMe(inviterId));
  }

  private otherThanMe(accountId: string): string {
    return accountId === this.accountId ? '' : accountId;
  }

  /** The server says something else than a device signed or than it said before, so nothing more of it is believed. */
  private mistrust(): TeamObstacle {
    pauseTeamScope(this.work, this.api, '', 'invalid_signature', this.now());
    return new TeamObstacle('differs');
  }
}
