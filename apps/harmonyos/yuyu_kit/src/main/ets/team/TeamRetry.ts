// A team operation can be busy for much longer than the account service itself.
import { isTeamLeaveStep } from '../protocol/AccountClient';
import type { AccountRequest, AccountResponse } from '../protocol/AccountClient';
import { isTeamUuid, TeamRequestError, teamUpdateRequired } from './TeamHttp';
import type { TeamSender } from './TeamHttp';
import { retryLeaveAt } from './TeamLeave';

interface RetryBody {
  error?: string;
  retryAfter?: number;
}

export type TeamChainAction = 'rotate' | 'tasks' | 'revoke';

/** Local quota information for operations the URL alone cannot distinguish. Never part of the body. */
export interface TeamScopedRequest extends AccountRequest {
  rateTeamId?: string;
  rateLinkId?: string;
  chainAction?: TeamChainAction;
}

/** Pagination and device IDs do not give a new allowance. Never use a token or a body as a key. */
function operation(request: TeamScopedRequest, parts: string[], team: string): string {
  if (!team || !isTeamUuid(team)) {
    if (parts[3] === 'team-invites' && request.rateLinkId) return request.rateLinkId + '/' + parts[4];
    return request.path === '/api/v1/teams' ? request.method + '/teams' : '';
  }
  if (isTeamLeaveStep(request.path)) return team + '/leave';
  if (request.chainAction !== undefined) {
    // Only a plain key rotation has a separate allowance for each project.
    const scope = request.chainAction === 'rotate' && parts[5] === 'projects' ? parts[6] : '';
    return team + '/chain/' + request.chainAction + '/' + scope;
  }
  // A project fetches its own key pages. Shared lists still have one allowance for the team.
  if (request.method === 'GET' && parts[5] === 'projects' && isTeamUuid(parts[6]) &&
    parts[7] === 'devices' && parts[9] === 'envelopes' && parts[10] === 'from') {
    return team + '/keys/' + parts[6];
  }
  const route = parts.slice(request.rateTeamId ? 3 : 5)
    .map((part: string): string => isTeamUuid(part) ? ':id' : /^\d+$/.test(part) ? ':number' : part);
  return team + '/' + request.method + '/' + route.join('/');
}

/** One instance per server and account, across foreground changes and manual refreshes. */
export class TeamRetry {
  /** Memory only, for this sign-in. An empty scope means the list itself needs an update. */
  private updates = new Set<string>();
  private readonly until = new Map<string, number>();
  /** A full pending queue returns the same code as the hourly limit, but it has no server deadline. */
  private readonly pendingOnly = new Set<string>();
  private readonly now: () => number;
  private readonly uptime: () => number;

  constructor(now: () => number, uptime: () => number) {
    this.now = now;
    this.uptime = uptime;
  }

  private remaining(key: string): number {
    const end = this.until.get(key);
    if (end === undefined) return 0;
    const left = end - this.uptime();
    if (left <= 0) this.until.delete(key);
    return Math.max(0, left);
  }

  leaving(team: string): boolean {
    return this.remaining(team + '/leave') > 0;
  }

  withdrew(team: string): void {
    const key = team + '/POST/devices/requests';
    if (this.pendingOnly.delete(key)) this.until.delete(key);
  }

  needsUpdate(scope: string = ''): boolean {
    return this.updates.has('') || this.updates.has(scope);
  }

  /** Rate limits outlive a sign-in. Late version requirements belong to the previous one. */
  beginSession(): void {
    this.updates = new Set<string>();
  }

  async send(
    request: TeamScopedRequest, sender: TeamSender, changed: (scope: string) => void
  ): Promise<AccountResponse> {
    const parts = request.path.split('?')[0].split('/');
    const team = request.rateTeamId ?? (parts[3] === 'teams' ? parts[4] ?? '' : '');
    const key = operation(request, parts, team);
    if (key === '') return sender(request);
    // A link has no team ID until the preview succeeds. Keep only its digest.
    const scope = request.rateLinkId ?? team;
    if (this.needsUpdate(scope)) {
      throw new TeamRequestError('update-required', 'client_upgrade_required', {}, 426);
    }
    const remaining = this.remaining(key);
    if (remaining > 0) {
      throw new TeamRequestError('offline', 'rate_limited', { retryAfter: Math.ceil(remaining / 1000) }, 429);
    }
    const current = request.canSend;
    // The account may renew credentials or wait for a transport before sending.
    request.canSend = (): boolean => (current?.() ?? true) && this.remaining(key) === 0 && !this.needsUpdate(scope);
    const updates = this.updates;
    const answer = await sender(request);
    if (updates === this.updates && teamUpdateRequired(answer) && !this.needsUpdate(scope)) {
      this.updates.add(scope);
      changed(scope);
    }
    if (answer.status === 429) {
      let body: RetryBody = {};
      try {
        body = JSON.parse(answer.body) as RetryBody;
      } catch {
        // An intermediary may only send the HTTP header.
      }
      // A hard device quota is not a temporary limit.
      if (body?.error !== 'quota_exceeded') {
        const retry = answer.headers?.['retry-after'] ?? answer.headers?.['Retry-After'];
        const failure = new TeamRequestError('offline', 'rate_limited', { retryAfter: body?.retryAfter, retry }, 429);
        const now = this.now();
        const delay = retryLeaveAt(failure, now) - now;
        if (Number.isFinite(delay) && delay > 0) {
          const old = this.until.get(key) ?? 0;
          if (key.endsWith('/POST/devices/requests') && !retry && body?.error === 'rate_limited' &&
            body.retryAfter === undefined && (old <= this.uptime() || this.pendingOnly.has(key))) {
            this.pendingOnly.add(key);
          } else {
            this.pendingOnly.delete(key);
          }
          this.until.set(key, Math.max(old, this.uptime() + delay));
        }
      }
    }
    return answer;
  }
}
