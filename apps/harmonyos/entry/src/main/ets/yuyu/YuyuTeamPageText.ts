// What the pages about a team say, beside its home: a title, what to know first, and groups of rows.

import { openTeamOf } from '../../../../../yuyu_kit/src/main/ets/index';
import type {
  OpenTeam, TeamContent, TeamContentNotice, TeamDeskState, TeamProject, TeamRepository, TeamResource, TeamSnapshot,
} from '../../../../../yuyu_kit/src/main/ets/index';
import { formatInstanceTemplate, yuyuInstanceCopy } from './YuyuInstanceText';
import type {
  TeamDeviceRow, TeamLine, TeamPersonRow, TeamResourceRow, TeamServerLook, TeamWaitingRow,
} from './YuyuTeamViewText';
import {
  areTeamKeysFresh, areTeamResourcesWhole, teamActiveRows, teamDeviceRows, teamLines, teamNoticeCard, teamPersonRows,
  teamProjectLines, teamProjectName, teamProjectPersonRows, teamProjectSubtitle, teamRepositoryName, teamResourceLines,
  teamResourceRows, teamSentence, teamStanding, teamWaitingRows, yuyuTeamCopy,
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
  tap: '' | 'resource' | 'code';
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
  /** What to say without rows. */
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
  /** After the groups. */
  history: TeamLine[];
  foot: string;
}

/** Which page it is, and of what. */
export interface TeamPagePlace {
  kind: TeamPageKind;
  /** The project, or ''. */
  id: string;
}

/** The open team, if a page is about it and this phone may look into it. If not, the team's home says why. */
export function teamForPage(state: TeamDeskState | null, teamId: string): OpenTeam | null {
  const open = openTeamOf(state);
  if (open === null) {
    return null;
  }
  const { team } = open;
  const isReadable = team.farewell === null && team.approval === 'approved' && team.content !== null;
  return isReadable && team.teamId === teamId ? open : null;
}

function row(id: string, icon: string, title: string, detail: string, more: Partial<TeamPageRow> = {}): TeamPageRow {
  return {
    id, icon, title, detail, personId: '', person: '', digits: '', badge: '', isGoodBadge: false, tap: '', code: '',
    note: '', ...more,
  };
}

function group(title: string, rows: TeamPageRow[], more: Partial<TeamPageGroup> = {}): TeamPageGroup {
  return { title, count: rows.length, isWaiting: false, rows, emptyTitle: '', emptyBody: '', ...more };
}

function personRow({ accountId, name, detail, badge }: TeamPersonRow): TeamPageRow {
  return row(accountId, '', name, detail, { personId: accountId, person: name, badge });
}

function resourceRow({ key, kind, title, detail }: TeamResourceRow): TeamPageRow {
  return row(key, kind === 'skill' ? 'sparkles' : 'quote', title, detail, { tap: 'resource' });
}

/** A device that waits. The face goes by the request, since a face without an ID is that of the user. */
function waitingRow({ requestId, kind, isMine, person, title, detail }: TeamWaitingRow): TeamPageRow {
  return row(requestId, kind, title, detail, isMine ? {} : { personId: requestId, person });
}

/** Six groups of digits, three to a line. */
function codeOf(fingerprint: string): string {
  const digits = fingerprint.split(' ');
  return `${digits.slice(0, 3).join(' ')}\n${digits.slice(3).join(' ')}`;
}

function repositoryRow({ name, url, branch }: TeamRepository, language: string): TeamPageRow {
  const { mainBranch } = yuyuTeamCopy(language);
  const detail = branch.length > 0 ? formatInstanceTemplate(mainBranch, 'branch', branch) : '';
  return row('repository', 'branch', teamRepositoryName(name, url), detail);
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
  const line = lines.find(({ icon }: TeamLine): boolean => icon === 'key');
  return line === undefined ? null : { title: line.title, body: line.body, canTryAgain };
}

/** The parts of a page that differ from one to the next. */
type Parts = Omit<TeamPageView, 'isGone' | 'pausedScope'>;

function projectParts(team: TeamSnapshot, project: TeamProject, me: string, now: number, language: string): Parts {
  const words = yuyuTeamCopy(language);
  const content = team.content as TeamContent;
  const { repository, keyState, isPartial } = project;
  const lines = teamProjectLines(team, project, me, now, language);
  const groups = [group(words.projectPeople, teamProjectPersonRows(project, content, me, language).map(personRow))];
  const active = teamActiveRows(project, content, language).map(resourceRow);
  // Only what was read whole can say that nothing is there.
  const isKnown = keyState === 'open' && !isPartial;
  if (repository !== null || isKnown) {
    const rows = repository === null ? [] : [repositoryRow(repository, language)];
    groups.push(group(words.projectRepository, rows, { count: 0, emptyTitle: words.noRepository }));
  }
  if (active.length > 0 || isKnown) {
    groups.push(group(words.projectResources, active, { emptyTitle: words.noActive }));
  }
  return {
    title: teamProjectName(project), subtitle: teamProjectSubtitle(team, project, me, language),
    keyNote: keyNoteOf(lines, keyState === 'waiting'),
    lines: lines.filter(({ icon }: TeamLine): boolean => icon !== 'key'), groups, history: [], foot: words.projectNote,
  };
}

function memberParts(team: TeamSnapshot, me: string, now: number, language: string): Parts {
  const words = yuyuTeamCopy(language);
  const waiting = teamWaitingRows(team, me, now, language).map(waitingRow);
  const people = teamPersonRows(team.content as TeamContent, language).map(personRow);
  return {
    title: words.membersRow, subtitle: team.name, keyNote: null, lines: [],
    groups: [...(waiting.length > 0 ? [group(words.waitingDevices, waiting, { isWaiting: true })] : []),
      group(words.members, people)],
    history: [], foot: words.membersNote,
  };
}

function resourceParts(team: TeamSnapshot, language: string): Parts {
  const words = yuyuTeamCopy(language);
  const content = team.content as TeamContent;
  const rows = teamResourceRows(content, language).map(resourceRow);
  return {
    title: words.resourcesRow, subtitle: team.name,
    keyNote: keyNoteOf(teamResourceLines(team, language), content.keyState === 'waiting'), lines: [],
    groups: rows.length > 0 || areTeamResourcesWhole(content) ?
      [group('', rows, { emptyTitle: words.noResources })] : [],
    history: content.isFilling ? [{ icon: 'clock', title: words.fillingTitle, body: words.fillingBody }] : [], foot: '',
  };
}

function deviceRow({ id, kind, title, detail, fingerprint, approver }: TeamDeviceRow): TeamPageRow {
  return row(id, kind, title, detail, { tap: 'code', code: codeOf(fingerprint), note: approver });
}

/** Whether every key is here, or what goes on with them. Nothing when that is not known. */
function keyRows(team: TeamSnapshot, me: string, now: number, language: string): TeamPageRow[] {
  if (areTeamKeysFresh(team)) {
    return [row('keys', 'key', yuyuTeamCopy(language).keysFresh, '')];
  }
  const line = [...teamResourceLines(team, language), ...teamLines(team, me, now, language)]
    .find(({ icon }: TeamLine): boolean => icon === 'key' || icon === 'refresh');
  return line === undefined ? [] : [row('keys', 'key', line.title, line.body)];
}

function deviceParts(team: TeamSnapshot, me: string, now: number, language: string): Parts {
  const words = yuyuTeamCopy(language);
  const content = team.content as TeamContent;
  const devices = teamDeviceRows(team, me, now, language);
  const own = devices.find(({ id }: TeamDeviceRow): boolean => id === team.deviceId);
  const others = devices.filter(({ id }: TeamDeviceRow): boolean => id !== team.deviceId);
  const here = own === undefined ? [] : [
    row(own.id, 'phone', own.title, own.detail, { badge: words.approvedDevice, isGoodBadge: true }),
    row('fingerprint', 'shield', words.fingerprint, '', {
      digits: own.fingerprint, tap: 'code', code: codeOf(own.fingerprint), note: own.approver,
    }),
  ];
  return {
    title: words.devicesRow, subtitle: team.name, keyNote: null, lines: [],
    groups: [
      group(words.thisPhone, [...here, ...keyRows(team, me, now, language)], { count: 0 }),
      group(words.otherDevices, others.map(deviceRow), {
        emptyTitle: words.noOthersTitle, emptyBody: words.noOthersBody,
      }),
    ],
    history: content.notices.filter(({ isNew }: TeamContentNotice): boolean => !isNew)
      .map((notice: TeamContentNotice): TeamLine => {
        const { title, body } = teamNoticeCard(notice, content, language);
        return { icon: 'shield', title, body };
      }),
    foot: words.devicesNote,
  };
}

function partsOf(
  { kind, id }: TeamPagePlace, { team, server }: OpenTeam, now: number, language: string,
): Parts | null {
  const me = server.accountId;
  switch (kind) {
    case 'project': {
      const project = (team.content as TeamContent).projects.find((one: TeamProject): boolean => one.id === id);
      return project === undefined ? null : projectParts(team, project, me, now, language);
    }
    case 'resources':
      return resourceParts(team, language);
    case 'devices':
      return deviceParts(team, me, now, language);
    default:
      return memberParts(team, me, now, language);
  }
}

/** What a page of `open` says, with no more than so many rows. What comes after them waits until they were seen. */
export function teamPageView(
  place: TeamPagePlace, open: OpenTeam, server: TeamServerLook, now: number, language: string, most: number,
): TeamPageView {
  const { team } = open;
  const parts = partsOf(place, open, now, language);
  if (parts === null) {
    return {
      title: '', subtitle: team.name, isGone: true, pausedScope: null, keyNote: null, lines: [], groups: [],
      history: [], foot: '',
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
    history: left >= 0 ? parts.history : [], foot: left >= 0 ? parts.foot : '',
  };
}

/** How many rows such a page would have. */
export function teamPageSize(place: TeamPagePlace, open: OpenTeam, now: number, language: string): number {
  return (partsOf(place, open, now, language)?.groups ?? [])
    .reduce((count: number, { rows }: TeamPageGroup): number => count + rows.length, 0);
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
  const { skill, prompt } = yuyuTeamCopy(language);
  const { kind, name, version, summary, body } = resource;
  return { title: name, subtitle: `${kind === 'skill' ? skill : prompt} · v${version}`, summary, body };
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
