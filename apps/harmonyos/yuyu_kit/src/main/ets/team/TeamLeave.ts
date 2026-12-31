// Membership is decided by the current grants, not by a cached or still-to-be-updated signed record.
import type { TeamContent, TeamProject, TeamProjectBackfill, TeamResource, TeamWaitingDevice } from './TeamContent';
import { asTeamRequestError, isTeamUuid } from './TeamHttp';
import type { TeamApi, TeamListing, TeamProjectGrant, TeamProjectRow, TeamRequestError } from './TeamHttp';
import type { TeamSecret } from './TeamKeys';
import { TeamObstacle, teamObstacleOf } from './TeamObstacle';
import type { TeamWork } from './TeamWork';

export type LeaveWait = (cancel: (() => void) | null) => void;

export class LastLead extends TeamObstacle {
  readonly projects: string[];

  constructor(projects: string[]) {
    super('last-lead');
    this.projects = projects;
  }
}

function projectName(content: TeamContent, id: string, code: string = ''): string {
  const project = content.projects.find((item: TeamProject): boolean => item.id === id);
  return project?.name || project?.code || code;
}

export function leaveFailure(error: TeamRequestError, content: TeamContent): TeamObstacle {
  switch (error.code) {
    case 'leave_scope_changed':
      return new TeamObstacle('changed');
    case 'leave_scope_unavailable':
      return new TeamObstacle('refused');
    case 'team_owner':
      return new TeamObstacle('team-owner');
    case 'last_member':
      return new TeamObstacle('last-member');
    case 'last_lead': {
      const ids = error.answer.projectIds;
      const projects = Array.isArray(ids) ? ids.filter(isTeamUuid).map((id: string): string =>
        projectName(content, id)) : [];
      return new LastLead(projects.filter((name: string): boolean => name.length > 0));
    }
    default:
      return teamObstacleOf(error);
  }
}

export function retryLeaveAt(error: TeamRequestError, now: number): number {
  const { retry, retryAfter } = error.answer;
  if (typeof retry === 'string' && retry.trim()) {
    if (/^\d+$/.test(retry.trim())) {
      return now + Number(retry) * 1000;
    }
    const date = Date.parse(retry);
    if (Number.isFinite(date)) {
      return date;
    }
  }
  const seconds = typeof retryAfter === 'number' && retryAfter >= 0 ? retryAfter : 60;
  return now + seconds * 1000;
}

/** A single project still needs its own current grants before preview and confirmation. */
export async function checkProjectLeave(
  api: TeamApi, teamId: string, projectId: string, accountId: string, content: TeamContent
): Promise<void> {
  const teams = await api.teams();
  const team = teams.find((row: TeamListing): boolean => row.id === teamId);
  if (team?.isRestoring) {
    throw new TeamObstacle('restoring');
  }
  if (team === undefined) {
    throw new TeamObstacle('gone');
  }
  if (!['owner', 'admin', 'member'].includes(team.role)) {
    throw new TeamObstacle('changed');
  }
  const projects = (await api.projects(teamId)).filter((p: TeamProjectRow): boolean => p.id === projectId);
  if (projects.length !== 1) {
    throw new TeamObstacle('changed');
  }
  const members = await api.projectMembers(teamId, projectId);
  const me = members.find((grant: TeamProjectGrant): boolean => grant.accountId === accountId);
  if (me === undefined || new Set(members.map((m: TeamProjectGrant): string => m.accountId)).size !== members.length) {
    throw new TeamObstacle('changed');
  }
  if (members.length === 1) {
    throw new TeamObstacle('last-member');
  }
  if (me.role === 'lead' && !members.some((m: TeamProjectGrant): boolean =>
    m.accountId !== accountId && m.role === 'lead')) {
    throw new LastLead([projectName(content, projectId, projects[0].code)]);
  }
}

/** Only fresh evidence can settle a missing receipt. Null while a restore could explain the absence. */
export async function hasLeft(
  api: TeamApi, work: TeamWork, projectId: string | null, listings?: TeamListing[]
): Promise<boolean | null> {
  const { teamId } = work;
  const matches = (row: TeamListing): boolean => row.id === teamId;
  // A refresh and a leave confirmation take separate turns. Only the immediate receipt check needs a new list.
  const listed = (listings ?? await api.teams()).find(matches);
  if (listed?.isRestoring) {
    return null;
  }
  if (listed) {
    // This settles the leave. Only a checked team record can end the restore window.
    if (projectId === null) {
      return false;
    }
    const projects = await api.projects(teamId);
    return !projects.some((p: TeamProjectRow): boolean => p.id === projectId);
  }
  if (!await confirmsRemoval(api, work)) {
    return null;
  }
  if (projectId === null) {
    return work.restore.stillMissing() ? true : null;
  }
  throw new TeamObstacle('unreached');
}

/** The list omitted the team. Check its own record and the instance before changing a notice or settling a leave. */
export async function confirmsRemoval(api: TeamApi, work: TeamWork): Promise<boolean> {
  try {
    await api.chain(work.teamId, '', 0);
  } catch (error) {
    const failure = asTeamRequestError(error);
    if (failure.isTeamRestore) {
      work.restore.wait(work, true);
      return false;
    }
    if (!failure.isDenial) {
      throw new TeamObstacle('unreached');
    }
    work.restore.retryAt = 0;
    if (await api.isRestoring()) {
      work.restore.wait(work, false);
      return false;
    }
    return true;
  }
  throw new TeamObstacle('unreached');
}

export function withoutProject(view: TeamContent, id: string): TeamContent {
  return {
    savedAt: view.savedAt, name: view.name, isRecoverable: view.isRecoverable, people: view.people, names: view.names,
    devices: view.devices, handled: view.handled, notices: view.notices, keyState: view.keyState,
    isPartial: view.isPartial, updatingSince: view.updatingSince, isFilling: view.isFilling, rejected: view.rejected,
    projects: view.projects.filter((project: TeamProject): boolean => project.id !== id),
    resources: view.resources.filter((item: TeamResource): boolean => item.projectId !== id),
    waiting: view.waiting.filter((device: TeamWaitingDevice): boolean => device.projectId !== id),
  };
}

/** An explicit departure also retires a former lead's keys. An incomplete sync alone must never do this. */
export function clearLeftProject(work: TeamWork, id: string, confirmed: boolean): void {
  const { saved, content } = work;
  if (confirmed) {
    saved.keys.scopes.get(id)?.keys.forEach((key: TeamSecret): void => {
      key.bytes().fill(0);
    });
    saved.keys.scopes.delete(id);
    saved.rows.scopes.delete(id);
    saved.rows.heldProjects = saved.rows.heldProjects?.filter((scope: string): boolean => scope !== id);
    work.hasNewKeys = true;
  } else if (!saved.rows.heldProjects?.includes(id)) {
    saved.rows.heldProjects = (saved.rows.heldProjects ?? []).concat(id);
  }
  work.records.delete(id);
  work.leftUntil.delete(id);
  work.hasNewRows = true;
  if (content === null) {
    return;
  }
  content.view = withoutProject(content.view, id);
  const { lists, opened } = content;
  lists.projects = lists.projects.filter((project: TeamProjectRow): boolean => project.id !== id);
  lists.invites = lists.invites.filter((invite): boolean => invite.projectId !== id);
  lists.rekeys = lists.rekeys.filter((task): boolean => task.projectId !== id);
  lists.active = Object.fromEntries(Object.entries(lists.active).filter((item): boolean => item[0] !== id));
  lists.withdrawn = Object.fromEntries(Object.entries(lists.withdrawn).filter((item): boolean => item[0] !== id));
  content.opened = Object.fromEntries(Object.entries(opened).filter((item): boolean => !item[0].startsWith(`${id}/`)));
  content.gone = content.gone.filter((device: TeamWaitingDevice): boolean => device.projectId !== id);
  content.toWrap = content.toWrap.filter((scope: string): boolean => scope !== id);
  if (content.nextDelivery === id) content.nextDelivery = undefined;
  content.backfill = content.backfill?.filter((p: TeamProjectBackfill): boolean => p.projectId !== id);
  content.owed.forEach((owed): void => {
    owed.done = owed.done.filter((scope: string): boolean => scope !== id);
    owed.projects = owed.projects?.filter((p: TeamProjectBackfill): boolean => p.projectId !== id);
  });
}
