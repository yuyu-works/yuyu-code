// Membership is decided by the current grants, not by a cached or still-to-be-updated signed record.
import type { TeamContent, TeamProject, TeamResource, TeamWaitingDevice } from './TeamContent';
import { asTeamRequestError, isTeamUuid } from './TeamHttp';
import type { TeamApi, TeamListing, TeamProjectGrant, TeamProjectRow, TeamRequestError } from './TeamHttp';
import type { TeamSecret } from './TeamKeys';
import { TeamObstacle, teamObstacleOf } from './TeamObstacle';
import type { TeamWork } from './TeamWork';

export interface LeaveCheck {
  empty: string[];
  names: string[];
}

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

/** Check again in reverse order before a team leave, since an early project may have changed during the read. */
export async function checkLeave(
  api: TeamApi, teamId: string, projectId: string | null, accountId: string, content: TeamContent,
  confirmed: string[] | null
): Promise<LeaveCheck> {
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

  const read = async (reverse: boolean): Promise<LeaveCheck> => {
    const listed = await api.projects(teamId);
    const projects = listed.filter((p: TeamProjectRow): boolean => projectId === null || p.id === projectId);
    if ((projectId !== null && projects.length !== 1) ||
      new Set(projects.map((p: TeamProjectRow): string => p.id)).size !== projects.length) {
      throw new TeamObstacle('changed');
    }
    const empty: string[] = [];
    const names: string[] = [];
    const leads: string[] = [];
    if (reverse) {
      projects.reverse();
    }
    for (const project of projects) {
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
    return { empty, names };
  };
  const check = await read(false);
  return confirmed !== null && projectId === null ? read(true) : check;
}

/** Only fresh evidence can settle a missing receipt. A frozen team can also answer 404. */
export async function hasLeft(api: TeamApi, teamId: string, projectId: string | null): Promise<boolean> {
  const teams = await api.teams();
  if (teams.some((row: TeamListing): boolean => row.isRestoring)) {
    throw new TeamObstacle('restoring');
  }
  if (teams.some((row: TeamListing): boolean => row.id === teamId)) {
    if (projectId === null) {
      return false;
    }
    const projects = await api.projects(teamId);
    return !projects.some((p: TeamProjectRow): boolean => p.id === projectId);
  }
  if (projectId === null) {
    try {
      await api.chain(teamId, '', 0);
    } catch (error) {
      if (asTeamRequestError(error).isDenial && !await api.isRestoring()) {
        return true;
      }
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
