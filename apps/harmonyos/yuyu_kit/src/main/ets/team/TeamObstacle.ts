// Why something that the user asked for did not happen.

import { AccountError } from '../protocol/AccountClient';
import { asTeamRequestError, TeamRequestError } from './TeamHttp';

/**
 * - `unreached`: nobody answered for the server.
 * - `sign-in`: the server wants a new sign-in first.
 * - `cannot-keep`: this device cannot write down what it would need later.
 * - `too-many-waiting`: as many devices of the account wait as may at a time.
 * - `too-many-devices`: the account has as many devices in the team as it may.
 * - `too-often`: the account asked too often within an hour.
 * - `restoring`: the company brings its server back from a backup.
 * - `gone`: what it was for is not there any more.
 * - `paused`: something in the team did not pass its check, and nothing goes on before that is settled.
 * - `refused`: the server says no, and nothing better can be said about why.
 */
export type TeamObstacleReason =
  'unreached' | 'sign-in' | 'cannot-keep' | 'too-many-waiting' | 'too-many-devices' | 'too-often' | 'restoring' |
  'gone' | 'paused' | 'refused';

export class TeamObstacle extends Error {
  readonly reason: TeamObstacleReason;

  constructor(reason: TeamObstacleReason) {
    super('Not done');
    this.reason = reason;
  }
}

/** What the server's code means to somebody who waits for it. */
export function teamObstacleOf(error: TeamRequestError): TeamObstacle {
  switch (error.code) {
    case 'quota_exceeded':
      return new TeamObstacle('too-many-devices');
    case 'restore_replay_mode':
      return new TeamObstacle('restoring');
  }
  if (error.trouble !== 'refused') {
    return new TeamObstacle(error.trouble === 'signed-out' ? 'sign-in' : 'unreached');
  }
  return new TeamObstacle(error.isDenial ? 'gone' : 'refused');
}

/** The same for whatever something ended with. What is not of the server went wrong on this device. */
export function asTeamObstacle(error: unknown): TeamObstacle {
  if (error instanceof TeamObstacle) {
    return error;
  }
  const isOfServer = error instanceof TeamRequestError || error instanceof AccountError;
  return isOfServer ? teamObstacleOf(asTeamRequestError(error)) : new TeamObstacle('cannot-keep');
}
