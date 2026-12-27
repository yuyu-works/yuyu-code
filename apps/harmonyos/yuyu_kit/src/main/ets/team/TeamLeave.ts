// Membership is decided by the current grants, not by a cached or still-to-be-updated signed record.
import type { TeamContent, TeamProject, TeamResource, TeamWaitingDevice } from './TeamContent';
import { asTeamRequestError, isTeamUuid, TEAM_REQUEST_BUDGET } from './TeamHttp';
import type { TeamApi, TeamListing, TeamProjectGrant, TeamProjectRow, TeamRequestError } from './TeamHttp';
import type { TeamSecret } from './TeamKeys';
import { TeamObstacle, teamObstacleOf } from './TeamObstacle';
import { markTeamMissed } from './TeamPass';
import { isTeamAwaited } from './TeamStore';
import type { TeamWork } from './TeamWork';

export interface LeaveCheck {
  empty: string[];
  names: string[];
}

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

async function checkTeamRole(api: TeamApi, teamId: string, projectId: string | null): Promise<void> {
  const teams = await api.teams();
  const team = teams.find((row: TeamListing): boolean => row.id === teamId);
  if (teams.some((row: TeamListing): boolean => row.isRestoring)) {
    throw new TeamObstacle('restoring');
  }
  if (team === undefined) {
    throw new TeamObstacle('gone');
  }
  if (projectId === null && team.role === 'owner') {
    throw new TeamObstacle('team-owner');
  }
  if (!['owner', 'admin', 'member'].includes(team.role)) {
    throw new TeamObstacle('changed');
  }
}

/** Check again in reverse order before a team leave, since an early project may have changed during the read. */
export async function checkLeave(
  api: TeamApi, teamId: string, projectId: string | null, accountId: string, content: TeamContent,
  confirmed: string[] | null, restBefore: (count: number) => Promise<boolean>
): Promise<LeaveCheck> {
  // Leaving one project needs only the team, list, grant and (on confirmation) POST.
  await restBefore(projectId === null ? 2 : confirmed === null ? 3 : 4);
  await checkTeamRole(api, teamId, projectId);
  let expected: string[] | null = null;
  const list = async (): Promise<TeamProjectRow[]> => {
    const listed = await api.projects(teamId);
    const projects = listed.filter((p: TeamProjectRow): boolean => projectId === null || p.id === projectId);
    const ids = new Set(projects.map((p: TeamProjectRow): string => p.id));
    if ((projectId !== null && projects.length !== 1) || ids.size !== projects.length ||
      (expected !== null && (expected.length !== ids.size || expected.some((id: string): boolean => !ids.has(id))))) {
      throw new TeamObstacle('changed');
    }
    if (projects.length + 2 > TEAM_REQUEST_BUDGET) {
      throw new TeamObstacle('too-often');
    }
    expected = Array.from(ids);
    return projects;
  };
  const read = async (reverse: boolean): Promise<LeaveCheck> => {
    const projects = await list();
    const empty: string[] = [];
    const names: string[] = [];
    const leads: string[] = [];
    if (reverse) {
      projects.reverse();
    }
    for (const project of projects) {
      // A preview and the forward read can fill a minute together. Never split the final read from the POST.
      if (!reverse && projectId === null && await restBefore(1)) {
        await checkTeamRole(api, teamId, projectId);
        await list();
      }
      const members = await api.projectMembers(teamId, project.id);
      const me = members.find((grant: TeamProjectGrant): boolean => grant.accountId === accountId);
      if (me === undefined || new Set(members.map((m: TeamProjectGrant): string => m.accountId)).size !== members.length) {
        throw new TeamObstacle('changed');
      }
      const name = projectName(content, project.id, project.code);
      if (members.length === 1) {
        if (projectId !== null) {
          throw new TeamObstacle('last-member');
        }
        if (!name) {
          throw new TeamObstacle('changed');
        }
        empty.push(project.id);
        names.push(name);
      } else if (me.role === 'lead' && !members.some((m: TeamProjectGrant): boolean =>
        m.accountId !== accountId && m.role === 'lead')) {
        leads.push(name);
      }
    }
    if (leads.length > 0) {
      throw new LastLead(leads);
    }
    if (confirmed !== null && (confirmed.length !== empty.length ||
      empty.some((id: string): boolean => !confirmed.includes(id)))) {
      throw new TeamObstacle('changed');
    }
    // Leave room for the second project list, every grant check and the POST. Recheck the team after a break.
    if (!reverse && confirmed !== null && projectId === null && await restBefore(projects.length + 2)) {
      await checkTeamRole(api, teamId, projectId);
    }
    return { empty, names };
  };
  const check = await read(false);
  return confirmed !== null && projectId === null ? read(true) : check;
}

/** Only fresh evidence can settle a missing receipt. Null while a restore could explain the absence. */
export async function hasLeft(
  api: TeamApi, work: TeamWork, projectId: string | null, now: number, listings?: TeamListing[]
): Promise<boolean | null> {
  const { teamId } = work;
  const restoring = (row: TeamListing): boolean => row.isRestoring;
  const teams = listings?.some(restoring) ? listings : await api.teams();
  const listed = teams.some((row: TeamListing): boolean => row.id === teamId);
  if (teams.some(restoring)) {
    if (!listed) {
      markTeamMissed(work, now);
    }
    return null;
  }
  if (listed) {
    markTeamMissed(work, 0);
    if (projectId === null) {
      return false;
    }
    const projects = await api.projects(teamId);
    return !projects.some((p: TeamProjectRow): boolean => p.id === projectId);
  }
  try {
    await api.chain(teamId, '', 0);
  } catch (error) {
    if (!asTeamRequestError(error).isDenial) {
      throw new TeamObstacle('unreached');
    }
    if (await api.isRestoring()) {
      markTeamMissed(work, now);
      return null;
    }
    if (projectId === null) {
      return isTeamAwaited(work.saved.rows, now) ? null : true;
    }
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
  content.owed.forEach((owed): void => {
    owed.done = owed.done.filter((scope: string): boolean => scope !== id);
  });
}
