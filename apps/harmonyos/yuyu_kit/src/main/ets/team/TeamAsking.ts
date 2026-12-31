// This device's own way into a team. It asks to be let in, shows a code or digits to compare, and takes its place once
// the record and the user say so. What the user says is taken down at once, also while a pass goes on. So whatever
// waited for an answer looks again whether the request is still there.

import { bytesEqual } from '../crypto/BaseEncoding';
import { currentCryptoPrimitives } from '../crypto/Primitives';
import type { TeamChainState, TeamDevice } from '../crypto/TeamChain';
import { isTeamManager } from '../crypto/TeamChain';
import { teamDeviceId, teamFingerprint } from '../crypto/TeamHpke';
import {
  encodeTeamScanCode, parseTeamEnrollment, signTeamEnrollment, teamEnrollMac, teamNonceCommit, teamSafetyCode,
  teamScanAnswer,
} from '../crypto/TeamIdentity';
import type { TeamApplicant } from '../crypto/TeamIdentity';
import { generateTeamDevice } from '../crypto/TeamSuite';
import type { TeamDeviceKeys } from '../crypto/TeamSuite';
import { generateComputerLiveUuid } from '../remote-desktop/ComputerLive';
import { retryLeaveAt } from './TeamLeave';
import { teamHex } from './TeamContent';
import { asTeamRequestError, TeamRequestError } from './TeamHttp';
import type { TeamApi, TeamChallengeRow, TeamRequestState } from './TeamHttp';
import { teamIdBytes, teamIdText, TeamSecret, wipeTeamRequest } from './TeamKeys';
import type { TeamFacts, TeamOwnCheck, TeamOwnRequest } from './TeamKeys';
import { asTeamObstacle, TeamObstacle, teamObstacleOf } from './TeamObstacle';
import type { TeamRecord } from './TeamRecord';
import type { TeamRequestEnd, TeamRequestEndReason } from './TeamStore';
import { judgeTeamApproval } from './TeamVerdict';
import { emptyTeamAskingNow, TeamDigits } from './TeamWork';
import type { TeamOffer, TeamWork } from './TeamWork';

/** A device that compares digits with this one, or is ready to. */
export interface TeamChecker {
  deviceId: string;
  accountId: string;
  isMine: boolean;
  kind: 'computer' | 'phone';
  /** Six groups of digits that stand for its keys. */
  fingerprint: string;
  /** Until when it can approve this one. */
  expiresAt: number;
}

/**
 * - `waiting`: nobody has seen to the request yet.
 * - `offered`: the `checkers` are ready to compare digits, and the user picks one.
 * - `revealing`: one was picked, and the server does not have this device's part of the digits yet.
 * - `comparing`: the `digits` show. Once the user said that they are the same, only the approval may still be missing.
 * - `reviewing`: it was approved, and the user looks at the `facts` before anything of the team is opened.
 * - `over`: nothing comes of it any more, for the reason in `end`.
 */
export type TeamAskingStep = 'waiting' | 'offered' | 'revealing' | 'comparing' | 'reviewing' | 'over';

/** How far this device is on its way into a team. */
export interface TeamAsking {
  step: TeamAskingStep;
  /** '' when there is no request any more. */
  requestId: string;
  /** Six groups of digits that stand for the keys of this device. */
  fingerprint: string;
  /** Until when somebody can approve it, or 0 until the server has said that it has the request. */
  expiresAt: number;
  /** Whether another phone of the account can read the code. */
  isScannable: boolean;
  /**
   * Whether one tap is enough for whoever sent the link, on the computer that they sent it from. Where neither of these
   * holds, digits have to be compared.
   */
  isByLink: boolean;
  /** A confirmed decline, as distinct from a timeout or lost keys. */
  followsDecline: boolean;
  /** What the invitation was that this one came by: for the web, from the app, or open to everybody. '' for none. */
  cameBy: '' | 'web' | 'app' | 'open';
  /** The account that sent it, and its name, or ''. */
  inviterId: string;
  inviterName: string;
  checkers: TeamChecker[];
  digits: TeamDigits | null;
  facts: TeamFacts | null;
  /** Whether the user has said yes to the digits, or to the facts. */
  isConfirmed: boolean;
  end: TeamRequestEnd | null;
}

export interface TeamAskerOptions {
  now: () => number;
  api: TeamApi;
  accountId: string;
  work: TeamWork;
  /** Writes down what is new, and says whether that worked. */
  keep: () => Promise<boolean>;
  /** Told what people are called. Somebody who is not in the team yet cannot read that anywhere else. */
  meet: (accountId: string, name: string) => void;
  /**
   * Whether the server is being restored from a backup. It may lack an approval then that comes back with the record.
   * Fails when nobody tells.
   */
  isRestoring: () => Promise<boolean>;
}

const PHONE = 2;
/** How many devices of an account can wait in a team at a time. */
const MOST_WAITING = 5;
const NONCE_BYTES = 16;
/** Only the user's own look at the digits, or at the code, tells that an approval is right. */
const NOT_RIGHT = 'invalid_signature';

function endOf(reason: TeamRequestEndReason, by: string = ''): TeamRequestEnd {
  return { reason, by, before: null, now: null };
}

function random(): Uint8Array {
  return currentCryptoPrimitives().randomBytes(NONCE_BYTES);
}

/** Whether `nonce` is what the device with these keys makes of the code of a request. */
async function isAnswerTo(request: TeamOwnRequest, nonce: Uint8Array, keys: TeamDeviceKeys): Promise<boolean> {
  if (request.scan === null) {
    return false;
  }
  return bytesEqual(await teamScanAnswer(parseTeamEnrollment(request.body), request.scan.bytes(), keys), nonce);
}

/** Works out what is shown of a request and is not kept with it. */
export async function prepareTeamAsking(work: TeamWork): Promise<void> {
  const { request } = work.saved.keys;
  if (request === null || request.declinedBy !== undefined) {
    return;
  }
  const { check, device } = request;
  const enrollment = parseTeamEnrollment(request.body);
  const fingerprint = await teamFingerprint(device.sign, device.kem);
  const checkFingerprint = check === null ? '' : await teamFingerprint(check.sign, check.kem);
  const digits = check === null ? null : new TeamDigits(await teamSafetyCode(
    enrollment, request.nonce.bytes(), { sign: check.sign, kem: check.kem }, check.nonce, check.nonce));
  if (work.saved.keys.request === request && request.declinedBy === undefined && request.check === check) {
    work.asking.isByLink = enrollment.mac !== undefined;
    work.asking.fingerprint = fingerprint;
    work.asking.checkFingerprint = checkFingerprint;
    work.asking.digits = digits;
  }
}

/** What another phone of the account reads to approve this one, or '' when no code does. It is for the screen only. */
export function teamScanCodeOf(work: TeamWork): string {
  const { keys, marks } = work.saved;
  const { request } = keys;
  return request === null || request.scan === null || request.expiresAt === 0 || marks.end !== null
    ? ''
    : encodeTeamScanCode(request.body, request.scan.bytes());
}

/** How this device's request stands, or null when there is nothing to say about one. */
export function teamAskingOf(work: TeamWork, accountId: string): TeamAsking | null {
  const { farewell, keys, marks } = work.saved;
  const { invite } = keys;
  const request = keys.request?.declinedBy === undefined ? keys.request : null;
  const { end } = marks;
  if (keys.device !== null || farewell !== null || (request === null && end === null)) {
    return null;
  }
  const { checkFingerprint, digits, fingerprint, isByLink, offers } = work.asking;
  const checkerOf = (check: TeamOwnCheck, itsFingerprint: string): TeamChecker => ({
    deviceId: check.deviceId, accountId: check.accountId, isMine: check.accountId === accountId,
    kind: check.kind === PHONE ? 'phone' : 'computer', fingerprint: itsFingerprint, expiresAt: check.expiresAt,
  });
  const check = request?.check ?? null;
  const facts = request?.facts ?? null;
  let step: TeamAskingStep = offers.length > 0 ? 'offered' : 'waiting';
  if (end !== null) {
    step = 'over';
  } else if (facts !== null) {
    step = 'reviewing';
  } else if (check !== null) {
    step = check.isRevealed && digits !== null ? 'comparing' : 'revealing';
  }
  const expiresAt = request?.expiresAt ?? 0;
  const isBoundToInvite = invite?.isOpen === true && invite.expiresAt > 0;
  return {
    step,
    requestId: request?.id ?? '',
    fingerprint,
    expiresAt: isBoundToInvite ? Math.min(expiresAt, invite.expiresAt) : expiresAt,
    isScannable: request !== null && request.scan !== null,
    isByLink,
    followsDecline: request?.previousDeclineBy !== undefined,
    cameBy: invite === null ? '' : invite.isOpen ? 'open' : invite.preview === null ? 'app' : 'web',
    inviterId: invite?.inviterId ?? '',
    inviterName: invite?.inviterName ?? '',
    checkers: check !== null
      ? [checkerOf(check, checkFingerprint)]
      : offers.map((offer: TeamOffer): TeamChecker => checkerOf(offer.check, offer.fingerprint)),
    digits: step === 'comparing' ? digits : null,
    facts,
    isConfirmed: facts !== null ? request?.isReviewed === true : check?.isConfirmed === true,
    end,
  };
}

/** Moves this device's request in one team forward. */
export class TeamAsker {
  private readonly now: () => number;
  private readonly api: TeamApi;
  private readonly accountId: string;
  private readonly work: TeamWork;
  private readonly keep: () => Promise<boolean>;
  private readonly meet: (accountId: string, name: string) => void;
  private readonly isRestoring: () => Promise<boolean>;

  constructor(options: TeamAskerOptions) {
    this.now = options.now;
    this.api = options.api;
    this.accountId = options.accountId;
    this.work = options.work;
    this.keep = options.keep;
    this.meet = options.meet;
    this.isRestoring = options.isRestoring;
  }

  private get request(): TeamOwnRequest | null {
    const { request } = this.work.saved.keys;
    return request?.declinedBy === undefined ? request : null;
  }

  /** Makes a request with keys of its own and keeps it, before anybody hears of it. */
  async begin(instance: Uint8Array, model: string): Promise<void> {
    const { saved, teamId } = this.work;
    const { keys, marks } = saved;
    const { invite } = keys;
    const made = await generateTeamDevice();
    const id = generateComputerLiveUuid();
    const nonce = random();
    const applicant: TeamApplicant = {
      instance, team: teamIdBytes(teamId), account: teamIdBytes(this.accountId), sign: made.sign, kem: made.kem,
      kind: PHONE,
    };
    const inviteId = invite === null || invite.id.length === 0 ? undefined : teamIdBytes(invite.id);
    const previousDeclineBy = marks.end?.reason === 'declined' ? marks.end.by : undefined;
    const refusedLink = invite !== null && invite.id.length > 0 && (marks.digitsForInvite === invite.id ||
      marks.dropped.some((item): boolean => item.declinedInviteId === invite.id));
    if (previousDeclineBy !== undefined || refusedLink) {
      marks.needsDigits = true;
      // Keep the invitation's project and record anchor, but do not offer one-tap approval again.
      if (invite !== null) {
        invite.secret?.bytes().fill(0);
        invite.secret = null;
      }
    }
    const secret = invite?.secret ?? null;
    const mac = inviteId === undefined || secret === null
      ? undefined : await teamEnrollMac(applicant, inviteId, secret.bytes());
    const { body, signature } = await signTeamEnrollment({
      ...applicant, commitment: await teamNonceCommit(nonce), request: teamIdBytes(id), invite: inviteId, mac,
    }, made.seed);
    marks.needsDigits = marks.needsDigits || saved.hasLostKeys;
    if (saved.hasLostKeys) marks.digitsForInvite = undefined;
    // Nothing that was read before joining proves which team this is, so digits do.
    const isScannable = !marks.needsDigits && (invite === null || invite.preview === null);
    const request: TeamOwnRequest = {
      id,
      device: {
        id: teamIdText(await teamDeviceId(made.sign, made.kem)), sign: made.sign, kem: made.kem,
        signSeed: new TeamSecret(made.seed), kemSecret: new TeamSecret(made.secret),
      },
      nonce: new TeamSecret(nonce), scan: isScannable ? new TeamSecret(random()) : null, body, signature, model,
      expiresAt: 0, check: null, facts: null, isReviewed: false, previousDeclineBy,
    };
    const { end } = marks;
    keys.request = request;
    marks.end = null;
    this.work.asking = emptyTeamAskingNow();
    this.note(true);
    await prepareTeamAsking(this.work);
    if (!await this.keep()) {
      if (this.request === request) {
        keys.request = null;
        marks.end = end;
        this.note(true);
      }
      wipeTeamRequest(request);
      throw new TeamObstacle('cannot-keep');
    }
  }

  /** Sends the request that is kept. One that came through before may be sent again. */
  async send(resending: boolean = false): Promise<void> {
    const { request } = this;
    if (request === null) {
      return;
    }
    const { model } = request;
    let checking = false;
    try {
      let expiresAt = await this.sendIt(request);
      if (expiresAt === null) {
        // A conflict can mean the original receipt was lost. The lookup is
        // independent of the POST and cannot establish a refusal by failing.
        checking = true;
        const state = await this.readApplication(request);
        if (state === null) throw new TeamRequestError('offline', 'network');
        expiresAt = state.row.expiresAt;
      }
      if (this.request === request) {
        request.expiresAt = expiresAt;
        this.note();
      }
    } catch (error) {
      const failure = asTeamRequestError(error);
      if (failure.status === 429 && (resending || checking)) {
        // The first POST may already have reached the server. Persist only its
        // wait alongside the existing application, including across restarts.
        // A slow response must not consume any of the server's requested wait.
        const received = this.now();
        const at = retryLeaveAt(failure, received);
        if (this.request === request && Number.isFinite(at) && at > received) {
          this.work.saved.marks.requestRetry = { id: request.id, at };
          this.work.hasNewMarks = true;
          await this.keep();
        }
        throw new TeamObstacle('too-often');
      }
      if (checking || !failure.isRefusal) {
        // The server may well have it.
        throw teamObstacleOf(failure);
      }
      if (this.request === request) {
        // An unaccepted retry, including a rate limit, has no new outcome to replace the decline.
        const by = request.previousDeclineBy;
        this.finish(by === undefined ? null : endOf('declined', by), false);
        const { instance, invite } = parseTeamEnrollment(request.body);
        if (failure.status === 400 && invite !== undefined) {
          // An invitation runs out long before the account's place in the team does.
          this.leaveLink();
          await this.begin(instance, model);
          await this.send();
          return;
        }
      }
      throw failure.code === 'rate_limited' ? await this.whyNotNow() : teamObstacleOf(failure);
    }
  }

  /** Until when the server keeps it, or null when the receipt needs a lookup. */
  private async sendIt(request: TeamOwnRequest): Promise<number | null> {
    const { teamId } = this.work;
    try {
      return await this.api.sendRequest(teamId, request.body, request.signature, request.model);
    } catch (error) {
      const { code, status } = asTeamRequestError(error);
      if (code === 'team_conflict') return null;
      if (status !== 400 || request.model.length === 0) {
        throw error;
      }
      // An older server takes no names.
      request.model = '';
      return this.sendIt(request);
    }
  }

  /** The server says the same about too many that wait and too many within an hour. */
  private async whyNotNow(): Promise<TeamObstacle> {
    try {
      const mine = (await this.api.requests(this.work.teamId)).filter(({ accountId }): boolean =>
        accountId === this.accountId);
      return new TeamObstacle(mine.length >= MOST_WAITING ? 'too-many-waiting' : 'too-often');
    } catch {
      return new TeamObstacle('too-often');
    }
  }

  /**
   * Takes the request back, so that nobody approves it any more. False when somebody has seen to it already, and only
   * the record tells how.
   */
  async withdraw(): Promise<boolean> {
    const { request } = this;
    if (request === null) {
      return true;
    }
    try {
      await this.api.withdraw(this.work.teamId, request.id);
    } catch (error) {
      const failure = asTeamRequestError(error);
      if (failure.code === 'team_conflict') {
        return false;
      }
      if (!failure.isDenial) {
        throw teamObstacleOf(failure);
      }
      // One that the server does not have is over as well, unless its approval may come back.
      if (await this.isRestoring().catch((other: Error): boolean => { throw asTeamObstacle(other); })) {
        throw new TeamObstacle('restoring');
      }
    }
    if (this.request === request) {
      this.finish(null, false);
    }
    return true;
  }

  /**
   * Takes down that the server shows the account the record of the team. `isMember` when its own list has the team, so
   * that nobody has to say yes to it any more.
   */
  enter(isMember: boolean): void {
    const { keys, marks } = this.work.saved;
    const { invite } = keys;
    if (invite !== null && (!invite.isTaken || (isMember && invite.isOpen))) {
      invite.isTaken = true;
      invite.isOpen = invite.isOpen && !isMember;
      this.note();
    }
    if (marks.end?.reason === 'invite-gone') {
      marks.end = null;
      this.note(true);
    }
  }

  /**
   * Gives up an invitation that has not brought the account into the team, now that the server shows it nothing of
   * that. False when there is none, so that it was in the team and is out of it.
   */
  loseInvite(): boolean {
    const { keys, marks } = this.work.saved;
    const { invite } = keys;
    if (invite === null || (invite.isTaken && !invite.isOpen)) {
      return false;
    }
    if (invite.isTaken) {
      const end = endOf('invite-gone');
      if (keys.request !== null) {
        this.finish(end, false);
      }
      marks.end = end;
    }
    this.dropInvite();
    this.note(true);
    return true;
  }

  /**
   * Finds out what became of the request. Only the record lets this device in, and what the server says of the request
   * tells no more than how it goes on. True when the server goes by something that is not in the record here yet.
   */
  async follow(record: TeamRecord, isLast: boolean): Promise<boolean> {
    const { request } = this;
    if (request === null) {
      return false;
    }
    const { invite } = this.work.saved.keys;
    const { facts, fault, says, signer } = await judgeTeamApproval(record, request, invite, this.accountId);
    if (this.request !== request) {
      return false;
    }
    const { marks } = this.work.saved;
    this.work.asking.awaitsWord = says === 'unconfirmed' || says === 'unreviewed';
    if (says !== 'unreviewed' && request.facts !== null) {
      request.facts = null;
      request.isReviewed = false;
      this.note();
    }
    if (says === 'nothing') {
      return this.readState(request, record, isLast);
    }
    if (marks.end !== null) {
      // It was approved in time after all.
      marks.end = null;
      this.note(true);
    }
    if (says === 'revoked') {
      this.finish(endOf('expired'), false);
    } else if (says === 'refused') {
      this.stop(endOf('unproven'), fault);
    } else if (says === 'changed') {
      const before = invite?.preview ?? null;
      this.stop({ reason: 'changed', by: '', before, now: facts?.recovery ?? null }, fault);
    } else if (says === 'good') {
      this.admit(request);
    } else if (says === 'scanned') {
      await this.readAnswer(request, signer as TeamDevice);
    } else if (says === 'unreviewed') {
      request.facts = facts;
      request.isReviewed = false;
      this.note();
    } else if (request.check?.isRevealed === false) {
      // Whoever approved it had the digits, so this device's part came through.
      request.check.isRevealed = true;
      this.note();
    }
    return false;
  }

  private waiting(request: TeamOwnRequest): boolean {
    const { requestRetry } = this.work.saved.marks;
    if (requestRetry?.id !== request.id) return false;
    if (requestRetry.at > this.now()) return true;
    this.work.saved.marks.requestRetry = undefined;
    this.work.hasNewMarks = true;
    return false;
  }

  /** A missing detail row cannot prove expiry, even once a restore has finished. */
  private async readApplication(request: TeamOwnRequest, retryMissing: boolean = false): Promise<TeamRequestState | null> {
    if (this.waiting(request)) return null;
    try {
      return await this.api.request(this.work.teamId, request.id);
    } catch (error) {
      const failure = asTeamRequestError(error);
      if (!failure.isDenial) throw failure;
      if (await this.isRestoring() || this.request !== request) return null;
      if (retryMissing && failure.status === 404 && request.expiresAt === 0) {
        // No receipt yet. Send the same request and device again, never a replacement.
        await this.sendAgain();
        return null;
      }
      throw new TeamRequestError('offline', 'network');
    }
  }

  /** Whether the device that approved this one gave the answer to its code. Until that can be read, nothing changes. */
  private async readAnswer(request: TeamOwnRequest, signer: TeamDevice): Promise<void> {
    const state = await this.readApplication(request);
    if (state === null || this.request !== request) return;
    if (state.status === 'expired' || state.status === 'withdrawn' || state.status === 'declined') {
      await this.close(state, request, true);
      return;
    }
    const id = teamIdText(signer.id);
    const answer = state.challenges.find(({ deviceId }: TeamChallengeRow): boolean => deviceId === id);
    const isRight = answer !== undefined && await isAnswerTo(request, answer.nonce, signer);
    if (this.request !== request) {
      return;
    }
    if (isRight) {
      this.admit(request);
    } else {
      this.stop(endOf('unproven'), NOT_RIGHT);
    }
  }

  private async readState(request: TeamOwnRequest, record: TeamRecord, isLast: boolean): Promise<boolean> {
    const state = await this.readApplication(request, true);
    return state !== null && this.request === request && await this.take(state, request, record, isLast);
  }

  /** Ends a request that nobody can approve any more, unless its approval may come back. */
  private async expire(request: TeamOwnRequest): Promise<void> {
    if (!await this.isRestoring() && this.request === request) {
      this.finish(endOf('expired'), false);
    }
  }

  private async sendAgain(): Promise<void> {
    try {
      await this.send(true);
    } catch (error) {
      if (this.request !== null) {
        throw new TeamRequestError('offline', 'network');
      }
      if (!(error instanceof TeamObstacle)) {
        throw error;
      }
    }
  }

  /** Goes by what the server says of a request that is not in the record. True when the record may have more by now. */
  private async take(
    state: TeamRequestState, request: TeamOwnRequest, record: TeamRecord, isLast: boolean
  ): Promise<boolean> {
    const { marks } = this.work.saved;
    if (state.status !== 'pending') {
      return this.close(state, request, isLast);
    }
    if (request.expiresAt === 0) {
      request.expiresAt = state.row.expiresAt;
      this.note();
    }
    for (const { accountId, personName } of state.challenges) {
      this.meet(accountId, personName);
    }
    // Whoever has read the code left the answer in the same place. That is nobody to compare digits with.
    const answers = await Promise.all(state.challenges.map(({ kem, nonce, sign }: TeamChallengeRow): Promise<boolean> =>
      isAnswerTo(request, nonce, { sign, kem })));
    const rows = state.challenges.filter((_: TeamChallengeRow, i: number): boolean => !answers[i]);
    const offers = request.check === null ? await this.offersOf(rows, record.state) : [];
    if (this.request !== request) {
      return false;
    }
    const { check } = request;
    if (check === null) {
      this.work.asking.offers = offers;
      // Each device compares a request once, so none of these can begin again.
      this.setTimedOut(rows.length > 0 && rows.every(({ isExpired }: TeamChallengeRow): boolean => isExpired));
      return this.hasStranger(rows, offers);
    }
    const row = rows.find(({ deviceId }: TeamChallengeRow): boolean => deviceId === check.deviceId);
    if (row !== undefined && !(bytesEqual(row.nonce, check.nonce) && bytesEqual(row.sign, check.sign) &&
      bytesEqual(row.kem, check.kem))) {
      this.stop(endOf('unproven'), NOT_RIGHT);
      return false;
    }
    this.setTimedOut(row === undefined || row.isExpired);
    if (check.isRevealed || marks.end !== null) {
      return false;
    }
    await this.revealTo(request, check, state.revealed);
    return false;
  }

  /** Gives the server this device's part of the digits once the choice of the other one is written down. */
  private async revealTo(request: TeamOwnRequest, check: TeamOwnCheck, revealed: Uint8Array | null): Promise<void> {
    if (revealed === null || !bytesEqual(revealed, request.nonce.bytes())) {
      if (!await this.keep() || this.request !== request || request.check !== check) {
        return;
      }
      await this.api.reveal(this.work.teamId, request.id, request.nonce.bytes());
    }
    if (this.request === request && request.check === check) {
      check.isRevealed = true;
      this.note();
    }
  }

  private setTimedOut(isOver: boolean): void {
    const { marks } = this.work.saved;
    if (isOver !== (marks.end !== null)) {
      marks.end = isOver ? endOf('timed-out') : null;
      this.note(true);
    }
  }

  /** Whether the server has an approval that is not in the record yet. */
  private async close(
    { declinedBy, declinedByName, status }: TeamRequestState, request: TeamOwnRequest, isLast: boolean
  ): Promise<boolean> {
    if (status === 'approved') {
      // The verified record may lag for the whole pass. Keep the device for the next one.
      return !isLast;
    }
    if (status === 'declined') {
      this.meet(declinedBy, declinedByName);
      recordDecline(this.work, request, declinedBy);
    } else if (status === 'withdrawn') {
      this.finish(null, false);
    } else if (status === 'expired') {
      await this.expire(request);
    }
    return false;
  }

  /** Whether somebody new wants to compare digits who may not by the record here. It is read again once for each. */
  private hasStranger(rows: TeamChallengeRow[], offers: TeamOffer[]): boolean {
    const { strangers } = this.work.asking;
    const known = strangers.size;
    for (const { deviceId, isExpired } of rows) {
      if (!isExpired && !offers.some(({ check }: TeamOffer): boolean => check.deviceId === deviceId)) {
        strangers.add(deviceId);
      }
    }
    return strangers.size > known;
  }

  /** The devices that want to compare digits, as far as the record says that they may let this one in. */
  private async offersOf(rows: TeamChallengeRow[], state: TeamChainState): Promise<TeamOffer[]> {
    const me = teamHex(this.accountId);
    const hasDevice = [...state.devices.values()].some(({ account, kind, revoked }: TeamDevice): boolean =>
      !revoked && kind <= PHONE && account === me);
    const offers: TeamOffer[] = [];
    for (const row of rows) {
      const device = state.devices.get(teamHex(row.deviceId));
      const isTheirs = device !== undefined && !device.revoked && device.kind <= PHONE &&
        device.account === teamHex(row.accountId) && bytesEqual(device.sign, row.sign) &&
        bytesEqual(device.kem, row.kem) && row.nonce.length === NONCE_BYTES && !row.isExpired;
      // Whoever has a device in the team lets the next one in with it, and nobody else does.
      const mayDecide = device?.account === me ||
        (isTeamManager(state, device?.account ?? '') && !hasDevice && me !== state.owner);
      if (isTheirs && mayDecide) {
        const check: TeamOwnCheck = {
          deviceId: row.deviceId, accountId: row.accountId, kind: device.kind, sign: device.sign, kem: device.kem,
          nonce: row.nonce, expiresAt: row.expiresAt, isRevealed: false, isConfirmed: false,
        };
        offers.push({ check, fingerprint: await teamFingerprint(device.sign, device.kem) });
      }
    }
    return offers;
  }

  /**
   * Asks for nothing but the request, which is little enough to do every few seconds. True when the whole team has to
   * be read to know more, and null when there is nothing to ask.
   */
  async poll(): Promise<boolean | null> {
    const { request } = this;
    const { asking, records, teamId } = this.work;
    if (request === null || asking.awaitsWord || this.waiting(request)) {
      return null;
    }
    const record = records.get('');
    if (record === undefined) {
      return true;
    }
    let state: TeamRequestState;
    try {
      state = await this.api.request(teamId, request.id);
    } catch (error) {
      const failure = asTeamRequestError(error);
      if (failure.isDenial) {
        return !await this.isRestoring();
      }
      throw failure;
    }
    if (this.request !== request) {
      return false;
    }
    if (state.status !== 'pending') {
      return state.status !== 'expired' || !await this.isRestoring();
    }
    return this.take(state, request, record, false);
  }

  /** Picks the device to compare digits with. There is never another one for the same request. */
  async pick(deviceId: string): Promise<void> {
    const { request } = this;
    if (request === null) {
      throw new TeamObstacle('gone');
    }
    this.checkPause();
    if (request.check === null) {
      const offer = this.work.asking.offers.find(({ check }: TeamOffer): boolean => check.deviceId === deviceId);
      if (offer === undefined) {
        throw new TeamObstacle('gone');
      }
      const check: TeamOwnCheck = { ...offer.check };
      request.check = check;
      this.note();
      await prepareTeamAsking(this.work);
      if (!await this.keep()) {
        if (this.request === request && request.check === check && !check.isRevealed) {
          request.check = null;
          this.note();
        }
        throw new TeamObstacle('cannot-keep');
      }
    }
    if (request.check?.deviceId !== deviceId) {
      throw new TeamObstacle('gone');
    }
  }

  /** Takes down whether the other device shows the same digits. That holds without the server. */
  async answer(isSame: boolean): Promise<void> {
    const { request } = this;
    const check = request?.check ?? null;
    if (request === null || check === null || !check.isRevealed) {
      throw new TeamObstacle('gone');
    }
    if (!isSame) {
      this.stop(endOf('mismatch'), NOT_RIGHT);
      await this.keep();
    } else if (!check.isConfirmed) {
      await this.confirm(request, (value: boolean): void => {
        check.isConfirmed = value;
      });
    }
  }

  /** Takes down whether this is the team that the user meant. Nothing of it was opened until now. */
  async review(isRight: boolean): Promise<void> {
    const { request } = this;
    if (request === null || request.facts === null) {
      throw new TeamObstacle('gone');
    }
    if (!isRight) {
      this.stop(null, '');
      await this.keep();
    } else if (!request.isReviewed) {
      await this.confirm(request, (value: boolean): void => {
        request.isReviewed = value;
      });
    }
  }

  /** Writes down that the user said yes, or leaves it as it was. */
  private async confirm(request: TeamOwnRequest, set: (value: boolean) => void): Promise<void> {
    this.checkPause();
    set(true);
    this.note();
    if (!await this.keep() && this.request === request) {
      set(false);
      this.note();
      throw new TeamObstacle('cannot-keep');
    }
  }

  /** Nothing goes on by a record that did not pass its check. */
  private checkPause(): void {
    if ((this.work.saved.keys.scopes.get('')?.fault ?? '').length > 0) {
      throw new TeamObstacle('paused');
    }
  }

  /** Takes back what was given up while nobody could be asked, and tells the server what was refused then. */
  async tidy(): Promise<void> {
    const { saved, teamId } = this.work;
    const { marks } = saved;
    for (const dropped of marks.dropped.filter(({ isOpen }): boolean => isOpen)) {
      if (await this.isSettled(this.api.withdraw(teamId, dropped.requestId))) {
        dropped.isOpen = false;
        this.note(true);
      }
    }
    for (const alarm of [...marks.alarms]) {
      if (await this.isSettled(this.api.alarm(teamId, '', alarm, null))) {
        marks.alarms.splice(marks.alarms.indexOf(alarm), 1);
        this.note(true);
      }
    }
  }

  /** Whether the server took something, or says that it never will. */
  private async isSettled(sent: Promise<void>): Promise<boolean> {
    try {
      await sent;
      return true;
    } catch (error) {
      const { code, trouble } = asTeamRequestError(error);
      return trouble === 'refused' && code !== 'restore_replay_mode';
    }
  }

  /** Makes the keys of the request this device's own. */
  private admit(request: TeamOwnRequest): void {
    const { keys, marks, rows } = this.work.saved;
    keys.device = request.device;
    keys.request = null;
    request.nonce.bytes().fill(0);
    request.scan?.bytes().fill(0);
    this.dropInvite();
    rows.deviceId = request.device.id;
    marks.end = null;
    this.work.asking = emptyTeamAskingNow();
    this.work.hasNewRows = true;
    this.note(true);
  }

  /** Gives the request up. From here on the user has to compare digits, whatever the invitation says. */
  private stop(end: TeamRequestEnd | null, alarm: string): void {
    const { keys, marks } = this.work.saved;
    marks.needsDigits = true;
    marks.digitsForInvite = undefined;
    if (alarm.length > 0) {
      marks.alarms.push(alarm);
    }
    this.leaveLink();
    if (keys.invite !== null) {
      keys.invite.anchor = null;
      // Whoever saw that it changed knows what it is now.
      keys.invite.preview = end?.reason === 'changed' ? null : keys.invite.preview;
    }
    this.finish(end, true);
  }

  /** Requests go without the invitation from here on. */
  private leaveLink(): void {
    const { invite } = this.work.saved.keys;
    if (invite !== null) {
      invite.secret?.bytes().fill(0);
      invite.secret = null;
      invite.id = '';
    }
  }

  private dropInvite(): void {
    this.leaveLink();
    this.work.saved.keys.invite = null;
  }

  /** Forgets the keys of the request, and keeps how it ended. */
  private finish(end: TeamRequestEnd | null, isOpen: boolean): void {
    const { keys, marks } = this.work.saved;
    const request = keys.request as TeamOwnRequest;
    marks.end = end;
    marks.requestRetry = undefined;
    marks.dropped.push({ requestId: request.id, deviceId: request.device.id, isOpen });
    keys.request = null;
    this.work.asking = emptyTeamAskingNow();
    this.note(true);
    wipeTeamRequest(request);
  }

  private note(isAboutMarks: boolean = false): void {
    this.work.hasNewKeys = true;
    this.work.hasNewMarks = this.work.hasNewMarks || isAboutMarks;
  }
}

/** No link token or proof goes in the public file of request outcomes. */
function retireLink(work: TeamWork): void {
  const { keys } = work.saved;
  const { invite } = keys;
  if (invite === null) return;
  invite.secret?.bytes().fill(0);
  invite.secret = null;
  const hash = invite.tokenHash;
  if (hash !== undefined && !keys.declinedLinks.some((old: Uint8Array): boolean => bytesEqual(old, hash))) {
    keys.declinedLinks.push(hash);
    if (keys.declinedLinks.length > 20) keys.declinedLinks.shift();
  }
}

/** Only an independently claimed invitation can lift a restriction caused solely by the previous one. */
export function acceptTeamInvite(work: TeamWork): void {
  const { keys, marks, hasLostKeys } = work.saved;
  const { invite } = keys;
  if (invite === null || !invite.isTaken || !invite.id || marks.digitsForInvite === invite.id ||
    marks.dropped.some((item): boolean => item.declinedInviteId === invite.id)) return;
  if (marks.digitsForInvite !== undefined && marks.digitsForInvite !== invite.id && !hasLostKeys) {
    marks.needsDigits = false;
    marks.digitsForInvite = undefined;
    work.hasNewMarks = true;
  }
  if (marks.end?.reason === 'invite-gone' || (marks.end?.reason === 'declined' &&
    marks.dropped.some((item): boolean => item.declinedInviteId !== undefined && item.declinedInviteId !== invite.id))) {
    marks.end = null;
    work.hasNewMarks = true;
  }
}

/** Keep the original request until its outcome is durable, but disable both ways of approving it immediately. */
function recordDecline(work: TeamWork, request: TeamOwnRequest, by: string): void {
  const { keys, marks } = work.saved;
  request.declinedBy = by;
  request.scan?.bytes().fill(0);
  request.scan = null;
  retireLink(work);
  const inviteId = keys.invite?.id ?? '';
  if (!marks.needsDigits && inviteId.length > 0 && !work.saved.hasLostKeys) marks.digitsForInvite = inviteId;
  marks.needsDigits = true;
  marks.end = endOf('declined', by);
  marks.dropped.push({
    requestId: request.id, deviceId: request.device.id, isOpen: false,
    declinedInviteId: inviteId, declinedBy: by,
  });
  work.asking = emptyTeamAskingNow();
  work.hasNewMarks = true;
  work.hasNewKeys = true;
}

/** Finishes an interrupted decline in either order, without reviving an old code or invitation proof. */
export function dropTeamRequest(work: TeamWork): void {
  const { keys, marks } = work.saved;
  const { request } = keys;
  if (request === null) {
    acceptTeamInvite(work);
    return;
  }
  const dropped = marks.dropped.find(({ requestId }): boolean => requestId === request.id);
  if (dropped === undefined) {
    if (request.declinedBy !== undefined) recordDecline(work, request, request.declinedBy);
    return;
  }
  if (dropped.declinedBy !== undefined && dropped.declinedInviteId === (keys.invite?.id ?? '')) {
    if (marks.end === null) {
      marks.end = endOf('declined', dropped.declinedBy);
      work.hasNewMarks = true;
    }
    retireLink(work);
  }
  wipeTeamRequest(request);
  keys.request = null;
  work.hasNewKeys = true;
}
