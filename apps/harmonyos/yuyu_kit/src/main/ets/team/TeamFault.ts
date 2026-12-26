// Pausing a team or one of its projects. That is for what a server gave and cannot be right, and for what it lacks of
// what this device has checked before. Nothing more is opened there until everything was checked again and passed.

import type { TeamApi } from './TeamHttp';
import { teamScopeKeys } from './TeamKeys';
import type { TeamWork } from './TeamWork';

/** The server no longer knows the team, or its record does not have this device. */
export const TEAM_MISSING = 'team_missing';
export const TEAM_DEVICE_MISSING = 'device_missing';
/** Something refers to commits that the server does not give. */
export const TEAM_BEHIND = 'sync_required';

/** Pauses for what is missing. The server is not told of them, since nothing that it gave failed a check. */
const UNTOLD = [TEAM_MISSING, TEAM_DEVICE_MISSING, TEAM_BEHIND];

/** Leaves a note with the server. It may be what is wrong, so nothing waits for it to take the note. */
export function reportTeamFault(work: TeamWork, api: TeamApi, scope: string, reason: string): void {
  const { head } = teamScopeKeys(work.saved.keys, scope);
  api.alarm(work.teamId, scope, reason, head).catch((): void => {
    // Whoever looks after the server finds out some other way.
  });
}

export function pauseTeamScope(work: TeamWork, api: TeamApi, scope: string, reason: string, now: number): void {
  const keys = teamScopeKeys(work.saved.keys, scope);
  if (keys.fault === reason) {
    return;
  }
  keys.fault = reason;
  keys.faultAt = now;
  work.hasNewKeys = true;
  if (!UNTOLD.includes(reason)) {
    reportTeamFault(work, api, scope, reason);
  }
}

/** Why a scope is paused, or ''. */
export function teamFaultOf(work: TeamWork, scope: string): string {
  return work.saved.keys.scopes.get(scope)?.fault ?? '';
}
