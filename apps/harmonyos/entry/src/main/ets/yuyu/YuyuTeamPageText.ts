// What the pages about a team say, beside its home: a title, what to know first, and groups of rows.

import { openTeamOf, teamInUse } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  OpenTeam, TeamContent, TeamContentNotice, TeamDeskState, TeamProject, TeamRepository, TeamResource, TeamSnapshot,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { formatInstanceTemplate, yuyuInstanceCopy } from './YuyuInstanceText';
import type {
  TeamDeviceRow, TeamLine, TeamPersonRow, TeamResourceRow, TeamServerLook, TeamWaitingRow,
} from './YuyuTeamViewText';
import {
  areTeamKeysFresh, areTeamResourcesWhole, isTeamStillComing, teamActiveRows, teamDeviceRows, teamFillingLines,
  teamLines, teamNoticeCard, teamPersonRows, teamProjectLines, teamProjectName, teamProjectPersonRows,
  teamProjectSubtitle, teamRepositoryName, teamResourceFacts, teamResourceLines, teamResourceRows, teamSentence,
  teamStanding, teamTitle, teamWaitingRows, yuyuTeamCopy,
} from './YuyuTeamViewText';

export type TeamPageKind = 'project' | 'members' | 'resources' | 'resource' | 'devices';

export interface TeamPageRow {
  id: string;
  icon: string;
  /** Somebody's ID when there is a face, with the icon as a small mark on it. */
  personId: string;
  person: string;
  title: string;
  detail: string;
  /** Digits that are part of the row. */
  digits: string;
  badge: string;
  isGoodBadge: boolean;
  /** What a tap does: opens a skill or prompt, or shows `code` and `note` below the row. */
  tap: '' | 'resource' | 'code' | 'waiting';
  code: string;
  note: string;
}

export interface TeamPageGroup {
  title: string;
  /** Not shown when it is 0. */
  count: number;
  /** Whether it waits for the user. */
  isWaiting: boolean;
  rows: TeamPageRow[];
  /** More is on its way. */
  isLoading: boolean;
  /** A line after the rows, or ''. */
  note: string;
  /** What to say when that is nothing. */
  emptyTitle: string;
  emptyBody: string;
}

/** Why a key is not there yet. */
export interface TeamKeyNote {
  title: string;
  body: string;
  /** Whether asking once more may bring it. */
  canTryAgain: boolean;
}

export interface TeamPageView {
  title: string;
  subtitle: string;
  /** Whether it is about a project that the user is no longer in. */
  isGone: boolean;
  /** The project whose pause comes first, '' for the pause of the team, and null without one. */
  pausedScope: string | null;
  keyNote: TeamKeyNote | null;
  lines: TeamLine[];
  groups: TeamPageGroup[];
  /** After the groups, with a heading or ''. */
  history: TeamLine[];
  historyTitle: string;
  foot: string;
}

/** Which page it is, and of what. */
export interface TeamPagePlace {
  kind: TeamPageKind;
  /** The project, or ''. */
  id: string;
}

/** The open team while its server is in use. Another server takes effect a moment before its teams do. */
export function teamInFront(state: TeamDeskState | null, activeServerId: string): OpenTeam | null {
  const open = openTeamOf(state);
  return open !== null && open.server.serverId === activeServerId ? open : null;
}

/** The team a page is about, if this phone may look into it. If not, the team's home says why. */
export function teamForPage(state: TeamDeskState | null, teamId: string): OpenTeam | null {
  const found = teamInUse(state, teamId);
  return found?.team.approval === 'approved' && found.team.content !== null ? found : null;
}

function row(id: string, icon: string, title: string, detail: string, more: Partial<TeamPageRow> = {}): TeamPageRow {
  return {
    id, icon, title, detail, personId: more.personId ?? '', person: more.person ?? '',
    digits: more.digits ?? '', badge: more.badge ?? '', isGoodBadge: more.isGoodBadge ?? false,
    tap: more.tap ?? '', code: more.code ?? '', note: more.note ?? '',
  };
}

function group(title: string, rows: TeamPageRow[], more: Partial<TeamPageGroup> = {}): TeamPageGroup {
  return {
    title, rows, count: more.count ?? rows.length, isWaiting: more.isWaiting ?? false,
    isLoading: more.isLoading ?? false, note: more.note ?? '', emptyTitle: more.emptyTitle ?? '',
    emptyBody: more.emptyBody ?? '',
  };
}

function personRow(personEntry: TeamPersonRow): TeamPageRow {
  return row(personEntry.accountId, '', personEntry.name, personEntry.detail, { personId: personEntry.accountId, person: personEntry.name, badge: personEntry.badge });
}

function resourceRow(resourceValue: TeamResourceRow): TeamPageRow {
  return row(resourceValue.key, resourceValue.kind === 'skill' ? 'sparkles' : 'quote', resourceValue.title, resourceValue.detail, { tap: 'resource' });
}

/** A device that waits. The face goes by the request, since a face without an ID is that of the user. */
function waitingRow(device: TeamWaitingRow): TeamPageRow {
  return row(device.requestId, device.kind, device.title, device.detail, { tap: 'waiting', personId: device.isMine ? '' : device.requestId, person: device.isMine ? '' : device.person });
}

/** Six groups of digits, three to a line. */
function codeOf(fingerprint: string): string {
  const digits = fingerprint.split(' ');
  return `${digits.slice(0, 3).join(' ')}\n${digits.slice(3).join(' ')}`;
}

function repositoryRow(repositoryEntry: TeamRepository, language: string): TeamPageRow {
  const { mainBranch } = yuyuTeamCopy(language);
  const detail = repositoryEntry.branch.length > 0 ? formatInstanceTemplate(mainBranch, 'branch', repositoryEntry.branch) : '';
  return row('repository', 'branch', teamRepositoryName(repositoryEntry.name, repositoryEntry.url), detail);
}

/** Says that what is shown was saved, and why nothing newer is there. */
function staleLines(team: TeamSnapshot, server: TeamServerLook, now: number, language: string): TeamLine[] {
  switch (teamStanding(team, server)) {
    case 'offline':
      return [{ icon: 'wifi-off', title: teamSentence(team, server, now, language), body: '' }];
    case 'signed-out':
      return [{ icon: 'user', title: yuyuInstanceCopy(language).serverStatusSignInExpired, body: '' }];
    default:
      return [];
  }
}

function keyNoteOf(lines: TeamLine[], canTryAgain: boolean): TeamKeyNote | null {
  const line = lines.find((line: TeamLine): boolean => line.icon === 'key');
  return line === undefined ? null : { title: line.title, body: line.body, canTryAgain };
}

/** The parts of a page that differ from one to the next. */
type Parts = Omit<TeamPageView, 'isGone' | 'pausedScope'>;

function projectParts(team: TeamSnapshot, project: TeamProject, me: string, now: number, language: string, hosted: boolean): Parts {
  const words = yuyuTeamCopy(language);
  const content = team.content as TeamContent;
  const { repository, keyState, isPartial, inUse } = project;
  const lines = teamProjectLines(team, project, me, now, language);
  const isComing = isTeamStillComing(team, project);
  // Only what was read whole can say that nothing is there.
  const isKnown = keyState === 'open' && !isPartial;
  const groups: TeamPageGroup[] = [];
  const people = teamProjectPersonRows(project, content, me, language, hosted).map(personRow);
  if (people.length > 0 || isComing) {
    groups.push(group(words.projectPeople, people, { isLoading: people.length === 0 }));
  }
  if (repository !== null || isKnown || isComing) {
    const rows = repository === null ? [] : [repositoryRow(repository, language)];
    groups.push(group(words.projectRepository, rows, {
      count: 0, isLoading: isComing && repository === null, emptyTitle: words.noRepository,
    }));
  }
  const active = teamActiveRows(project, content, language).map(resourceRow);
  const isUpToDate = team.connection === 'online' && !team.pauses.has('') && !team.pauses.has(project.id);
  const lacksSome = active.length < inUse;
  if (active.length > 0 || isKnown || isComing || (lacksSome && keyState === 'open' && isUpToDate)) {
    const isLoading = isComing && (lacksSome || active.length === 0);
    groups.push(group(words.projectResources, active, {
      count: Math.max(active.length, inUse), isLoading, note: lacksSome && !isLoading ? words.notHere : '',
      emptyTitle: words.noActive,
    }));
  }
  return {
    title: teamProjectName(project, language), subtitle: teamProjectSubtitle(team, project, me, language, hosted),
    keyNote: keyNoteOf(lines, keyState === 'waiting'),
    lines: lines.filter((line: TeamLine): boolean => line.icon !== 'key'), groups,
    history: isPartial && !team.pauses.has(project.id) ? teamFillingLines(team, language) : [], historyTitle: '',
    foot: words.projectNote,
  };
}

function memberParts(team: TeamSnapshot, me: string, now: number, language: string, hosted: boolean): Parts {
  const words = yuyuTeamCopy(language);
  const waiting = teamWaitingRows(team, me, now, language).map(waitingRow);
  const people = teamPersonRows(team.content as TeamContent, me, language, hosted).map(personRow);
  return {
    title: words.membersRow, subtitle: teamTitle(team, language), keyNote: null, lines: [],
    groups: [...(waiting.length > 0 ? [group(words.waitingDevices, waiting, { isWaiting: true })] : []),
      group(words.members, people)],
    history: [], historyTitle: '', foot: words.membersNote,
  };
}

function resourceParts(team: TeamSnapshot, language: string): Parts {
  const words = yuyuTeamCopy(language);
  const content = team.content as TeamContent;
  const rows = teamResourceRows(content, language).map(resourceRow);
  const isLoading = [null, ...content.projects]
    .some((project: TeamProject | null): boolean => isTeamStillComing(team, project));
  return {
    title: words.resourcesRow, subtitle: teamTitle(team, language),
    keyNote: keyNoteOf(teamResourceLines(team, language), content.keyState === 'waiting'), lines: [],
    groups: rows.length > 0 || isLoading || areTeamResourcesWhole(content) ?
      [group('', rows, { isLoading, emptyTitle: words.noResources })] : [],
    history: teamFillingLines(team, language), historyTitle: '', foot: '',
  };
}

function deviceRow(device: TeamDeviceRow): TeamPageRow {
  return row(device.id, device.kind, device.title, device.detail, { tap: 'code', code: codeOf(device.fingerprint), note: device.approver });
}

/** Whether every key is here, or what goes on with them. Nothing when that is not known. */
function keyRows(team: TeamSnapshot, me: string, now: number, language: string): TeamPageRow[] {
  if (areTeamKeysFresh(team)) {
    return [row('keys', 'key', yuyuTeamCopy(language).keysFresh, '')];
  }
  const line = [...teamResourceLines(team, language), ...teamLines(team, me, now, language)]
    .find((line: TeamLine): boolean => line.icon === 'key' || line.icon === 'refresh');
  return line === undefined ? [] : [row('keys', 'key', line.title, line.body)];
}

function deviceParts(team: TeamSnapshot, me: string, now: number, language: string, hosted: boolean): Parts {
  const words = yuyuTeamCopy(language);
  const content = team.content as TeamContent;
  const devices = teamDeviceRows(team, me, now, language, hosted);
  const own = devices.find((device: TeamDeviceRow): boolean => device.id === team.deviceId);
  const others = devices.filter((device: TeamDeviceRow): boolean => device.id !== team.deviceId);
  const here = own === undefined ? [] : [
    row(own.id, 'phone', own.title, own.detail, { badge: words.approvedDevice, isGoodBadge: true, tap: 'code' }),
    row('fingerprint', 'shield', words.fingerprint, '', {
      digits: own.fingerprint, tap: 'code', code: codeOf(own.fingerprint), note: own.approver,
    }),
  ];
  const notices = content.notices.filter((notice: TeamContentNotice): boolean => !notice.isNew);
  return {
    title: words.devicesRow, subtitle: teamTitle(team, language), keyNote: null, lines: [],
    groups: [
      group(words.thisPhone, [...here, ...keyRows(team, me, now, language)], { count: 0 }),
      group(words.otherDevices, others.map(deviceRow), {
        emptyTitle: words.noOthersTitle, emptyBody: words.noOthersBody,
      }),
    ],
    history: notices.map((notice: TeamContentNotice): TeamLine => {
      const { title, body } = teamNoticeCard(notice, content, language, hosted);
      return { icon: 'shield', title, body };
    }),
    historyTitle: notices.length > 0 ? words.pastNotices : '', foot: words.devicesNote,
  };
}

function partsOf(
  place: TeamPagePlace, open: OpenTeam, now: number, language: string, hosted: boolean,
): Parts | null {
  const me = open.server.accountId;
  switch (place.kind) {
    case 'project': {
      const project = (open.team.content as TeamContent).projects.find((one: TeamProject): boolean => one.id === place.id);
      return project === undefined ? null : projectParts(open.team, project, me, now, language, hosted);
    }
    case 'resources':
      return resourceParts(open.team, language);
    case 'devices':
      return deviceParts(open.team, me, now, language, hosted);
    default:
      return memberParts(open.team, me, now, language, hosted);
  }
}

/** What a page of `open` says, with no more than so many rows. What comes after them waits until they were seen. */
export function teamPageView(
  place: TeamPagePlace, open: OpenTeam, server: TeamServerLook, now: number, language: string, most: number,
): TeamPageView {
  const { team } = open;
  const parts = partsOf(place, open, now, language, server.isHosted);
  if (parts === null) {
    return {
      title: '', subtitle: teamTitle(team, language), isGone: true, pausedScope: null, keyNote: null, lines: [],
      groups: [], history: [], historyTitle: '', foot: '',
    };
  }
  const groups: TeamPageGroup[] = [];
  let left = most;
  for (const one of parts.groups) {
    if (left > 0) {
      groups.push({ ...one, rows: one.rows.slice(0, left) });
    }
    left -= one.rows.length;
  }
  return {
    ...parts, isGone: false, groups, lines: [...staleLines(team, server, now, language), ...parts.lines],
    pausedScope: team.pauses.has('') ? '' : team.pauses.has(place.id) ? place.id : null,
    history: left >= 0 ? parts.history : [], historyTitle: left >= 0 ? parts.historyTitle : '',
    foot: left >= 0 ? parts.foot : '',
  };
}

/** How many rows such a page would have. */
export function teamPageSize(place: TeamPagePlace, open: OpenTeam, now: number, language: string): number {
  return (partsOf(place, open, now, language, false)?.groups ?? [])
    .reduce((count: number, group: TeamPageGroup): number => count + group.rows.length, 0);
}

export interface TeamResourceView {
  title: string;
  subtitle: string;
  summary: string;
  body: string;
}

/** A skill or prompt to read. A newer version takes the place of one that is gone. Null when none is there. */
export function teamResourceView(content: TeamContent, key: string, language: string): TeamResourceView | null {
  const id = key.split('/')[1];
  const resource = content.resources.find((one: TeamResource): boolean => one.key === key) ??
    content.resources.find((one: TeamResource): boolean => one.id === id && one.isNewest);
  if (resource === undefined) {
    return null;
  }
  const { name, summary, body } = resource;
  return { title: name, subtitle: teamResourceFacts(resource, language), summary, body };
}

// Reading may follow a newer version. Only copy the exact version opened, while its scopes still allow it.
export function teamCopyBody(team: TeamSnapshot, key: string, from: string): string {
  const content = team.content;
  if (team.approval !== 'approved' || content === null || team.pauses.has('')) return '';
  const resource = content.resources.find((one: TeamResource): boolean => one.key === key);
  if (resource === undefined || resource.isWithdrawn || team.pauses.has(resource.projectId)) return '';
  if (from.length > 0 && (team.pauses.has(from) ||
    !content.projects.some((one: TeamProject): boolean => one.id === from && one.active.includes(key)))) return '';
  return resource.body;
}

const MOST_IN_PART = 2000;

/** A long text in parts that are quick to lay out, cut between lines where that is possible. */
export function teamTextParts(text: string): string[] {
  const parts: string[] = [];
  let from = 0;
  while (text.length - from > MOST_IN_PART) {
    const line = text.lastIndexOf('\n', from + MOST_IN_PART);
    if (line > from) {
      parts.push(text.slice(from, line));
      from = line + 1;
    } else {
      const last = text.charCodeAt(from + MOST_IN_PART - 1);
      const to = from + MOST_IN_PART - (last >= 0xd800 && last < 0xdc00 ? 1 : 0);
      parts.push(text.slice(from, to));
      from = to;
    }
  }
  parts.push(text.slice(from));
  return parts;
}
