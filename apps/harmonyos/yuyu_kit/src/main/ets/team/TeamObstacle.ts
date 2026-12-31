// Why something that the user asked for did not happen.

import { AccountError } from '../protocol/AccountClient';
import { asTeamRequestError, TeamRequestError } from './TeamHttp';

/**
 * - `unreached`: nobody answered for the server.
 * - `update-required`: this team needs a newer version of the app.
 * - `sign-in`: the server wants a new sign-in first.
 * - `sign-in-again`: it does this only for a sign-in from a moment ago.
 * - `cannot-keep`: this device cannot write down what it would need later.
 * - `too-many-waiting`: as many devices of the account wait as may at a time.
 * - `too-many-devices`: the account has as many devices in the team as it may.
 * - `too-often`: the server takes no more from the account for a while.
 * - `restoring`: the company brings its server back from a backup.
 * - `updating`: the team gets new keys first. The same can be tried again every few seconds.
 * - `overtaken`: somebody else changed the team at the same time.
 * - `gone`: what it was for is not there any more.
 * - `paused`: something in the team did not pass its check, and nothing goes on before that is settled.
 * - `differs`: the server says something else of a device than it signed, or than was seen before. The team is paused
 *   for that.
 * - `not-allowed`: this account may not do that, or not any more.
 * - `needs-lead`: a project comes with the invitation that `by` sent, and only somebody who leads it can let them in.
 * - `changed`: something else comes with the request by now than the user has seen.
 * - `approved-already`: a device of `by` has let that one in.
 * - `checked-elsewhere`: that device compares digits with one of `by`.
 * - `check-started`: that device compares digits already, so its code lets it in no more.
 * - `answered-code`: this device has answered the code of that one, so it compares no digits with it.
 * - `check-over`: there is nothing more to compare here. Another device still can.
 * - `another-team`: the record that the server has for an invitation is not the one that the link names, or it does not
 *   pass its check.
 * - `mismatch`: these are not the digits that the other device has to show.
 * - `refused`: the server says no, and nothing better can be said about why.
 */
export type TeamObstacleReason =
  'update-required' |
  'unreached' | 'sign-in' | 'sign-in-again' | 'cannot-keep' | 'too-many-waiting' | 'too-many-devices' | 'too-often' |
  'restoring' | 'updating' | 'overtaken' | 'gone' | 'paused' | 'differs' | 'not-allowed' | 'needs-lead' | 'changed' |
  'approved-already' | 'checked-elsewhere' | 'check-started' | 'answered-code' | 'check-over' | 'another-team' |
  'mismatch' | 'refused' | 'leave-unsupported' | 'team-owner' | 'last-member' | 'last-lead';

export class TeamObstacle extends Error {
  readonly reason: TeamObstacleReason;
  /** The account that it is about, '' for the user's own or when nobody told. */
  readonly by: string;

  constructor(reason: TeamObstacleReason, by: string = '') {
    super('Not done');
    this.reason = reason;
    this.by = by;
  }
}

/** What the server's code means to somebody who waits for it. */
export function teamObstacleOf(error: TeamRequestError): TeamObstacle {
  if (error.trouble === 'update-required') return new TeamObstacle('update-required');
  switch (error.code) {
    case 'quota_exceeded':
      return new TeamObstacle('too-many-devices');
    case 'restore_replay_mode':
      return new TeamObstacle('restoring');
    case 'rekey_pending':
      return new TeamObstacle('updating');
    case 'chain_conflict':
      return new TeamObstacle('overtaken');
    case 'rate_limited':
      return new TeamObstacle('too-often');
  }
  if (error.trouble !== 'refused') {
    return new TeamObstacle(error.trouble === 'signed-out' ? 'sign-in' : 'unreached');
  }
  return new TeamObstacle(error.isDenial ? 'gone' : 'refused');
}

/** The same where a refusal is about what the account may do, and not about what it asks for. */
export function teamRefusalOf(error: unknown): TeamObstacle {
  const failure = asTeamRequestError(error);
  return failure.trouble === 'refused' && failure.status === 403
    ? new TeamObstacle('not-allowed') : teamObstacleOf(failure);
}

/** The same for whatever something ended with. What is not of the server went wrong on this device. */
export function asTeamObstacle(error: unknown): TeamObstacle {
  if (error instanceof TeamObstacle) {
    return error;
  }
  const isOfServer = error instanceof TeamRequestError || error instanceof AccountError;
  return isOfServer ? teamObstacleOf(asTeamRequestError(error)) : new TeamObstacle('cannot-keep');
}
