// Keys this device owes to devices it approved, and project keys for members replacing their last device.
// For new members it also seals published objects again with the newest key.

import { bytesEqual, encodeHex } from '../crypto/BaseEncoding';
import { TeamCryptoError } from '../crypto/TeamCbor';
import { isActiveTeamMember, isProjectLead, isTeamManager, teamRecipientIds } from '../crypto/TeamChain';
import type { TeamDevice, TeamPublication } from '../crypto/TeamChain';
import { sealTeamEnvelope, teamDeviceId, teamKeyCheck } from '../crypto/TeamHpke';
import { evaluateTeamEffective, requiredTeamVersions } from '../crypto/TeamLocal';
import { teamObjectDigest } from '../crypto/TeamObject';
import type { TeamSignedRecord } from '../crypto/TeamSuite';
import type { TeamSealedKey } from '../crypto/TeamWriter';
import { emptyTeamLists, teamHex, teamIdOf } from './TeamContent';
import type {
  TeamDeliveryConflict, TeamLists, TeamMissingKeys, TeamOwedKeys, TeamProject, TeamProjectBackfill, TeamSavedContent,
} from './TeamContent';
import { teamFaultOf } from './TeamFault';
import { asTeamRequestError, MOST_TEAM_KEYS, MOST_TEAM_WRAPS, TeamRequestError } from './TeamHttp';
import type { TeamApi, TeamDeviceRow, TeamPersonRow, TeamRekeyRow } from './TeamHttp';
import { teamIdText, teamScopeKeys } from './TeamKeys';
import type { TeamOwnDevice, TeamSecret } from './TeamKeys';
import { fetchTeamObject, wrapTeamObject } from './TeamObjects';
import type { TeamObjectScope } from './TeamObjects';
import { TeamObstacle } from './TeamObstacle';
import type { TeamPassEnd } from './TeamPass';
import type { TeamRecord } from './TeamRecord';
import type { TeamWork } from './TeamWork';

export interface TeamDeliveryIntent {
  current: () => boolean;
  /** Wait only for a local request window, never for a refusal from the server. */
  ready: (scope: string) => Promise<void>;
}

export interface TeamUpkeepOptions {
  api: TeamApi;
  accountId: string;
  work: TeamWork;
  /** In milliseconds. */
  now: number;
  /** How the pass right before this ended. */
  end: TeamPassEnd;
  keep: () => Promise<boolean>;
  /** When delivering before the resources, use the lists just read, not yesterday's view. */
  lists?: TeamLists;
}

/**
 * Seals the keys of a scope from the epoch `from` to `to` for a device, as far as they are here and `most` of them. The
 * newest goes first, since a device can begin with that one.
 */
export async function sealTeamKeys(
  record: TeamRecord, keys: Map<number, TeamSecret>, device: Pick<TeamDevice, 'id' | 'kem'>, from: number, to: number,
  most: number = Infinity, work?: TeamWork
): Promise<TeamSealedKey[]> {
  const sealed: TeamSealedKey[] = [];
  for (let epoch = to; epoch >= from && sealed.length < most; epoch--) {
    const key = keys.get(epoch);
    const check = record.keyChecks.get(epoch);
    if (key !== undefined && check !== undefined) {
      // A verified local mismatch is specific to one epoch. A network or provider failure proves nothing.
      if (work !== undefined && (key.bytes().length !== 32 ||
        !bytesEqual(await teamKeyCheck(record.scope, epoch, key.bytes()), check))) {
        keys.delete(epoch);
        key.bytes().fill(0);
        work.hasNewKeys = true;
        continue;
      }
      const envelope = await sealTeamEnvelope({ ...record.scope, epoch, recipient: device.id, check }, device.kem,
        key.bytes());
      sealed.push({ device: device.id, epoch, envelope });
    }
  }
  return sealed;
}

/** The epoch of a scope before a commit of the team let a device in. Every later key was made for it as well. */
function epochBefore(record: TeamRecord, added: number): number {
  // Project references to the team can only move forward.
  let first = 0;
  let end = record.commits.length;
  while (first < end) {
    const i = Math.floor((first + end) / 2);
    const commit = record.commits[i].commit;
    if ((commit.teamHead ?? commit).seq < added) {
      first = i + 1;
    } else {
      end = i;
    }
  }
  return first === 0 ? 0 : record.states[first - 1].epoch;
}

/** A grant rotates the key. Only a later device addition can introduce a gap for that grant. */
async function discover(
  progress: TeamProjectBackfill, team: TeamRecord, project: TeamRecord, sender: TeamDevice
): Promise<void> {
  while (progress.nextCommit < team.commits.length) {
    const entry = team.commits[progress.nextCommit];
    for (const op of entry.commit.ops) {
      // This phone tracks its own approvals separately. An account adding its own device has its keys.
      if (op.code !== 6 || op.kind === undefined || op.kind > 2 || op.target === undefined ||
        op.keys === undefined || bytesEqual(entry.commit.signer, sender.id) ||
        (entry.account !== undefined && bytesEqual(entry.account, op.target))) {
        continue;
      }
      const account = encodeHex(op.target);
      const grant = project.state.members.get(account);
      if (account === sender.account || grant === undefined || grant.since >= entry.commit.seq) {
        continue;
      }
      const last = epochBefore(project, entry.commit.seq);
      if (grant.epoch <= last) {
        const device = encodeHex(await teamDeviceId(op.keys.sign, op.keys.kem));
        progress.pending.push({ device, first: grant.epoch, last });
      }
    }
    progress.nextCommit++;
  }
}

/** Keep holes for keys that have not reached this phone, as well as epochs beyond the batch limit. */
function removeFromBatch(progress: TeamProjectBackfill, sealed: TeamSealedKey[]): void {
  const epochs = new Map<string, number[]>();
  for (const key of sealed) {
    const id = encodeHex(key.device);
    const sent = epochs.get(id) ?? [];
    sent.push(key.epoch);
    epochs.set(id, sent);
  }
  const left: TeamMissingKeys[] = [];
  for (const part of progress.pending) {
    const device = part.device;
    let newest = part.last;
    for (const epoch of epochs.get(device) ?? []) {
      if (epoch > newest || epoch < part.first) {
        continue;
      }
      if (epoch < newest) {
        left.push({ device, first: epoch + 1, last: newest });
      }
      newest = epoch - 1;
    }
    if (newest >= part.first) {
      left.push({ device, first: part.first, last: newest });
    }
  }
  progress.pending = left;
}

// A full slot can become available later. Retry it separately, at most twice after the first conflict.
const MAX_CONFLICTS = 3;
const RETRY_MS = 60_000;
// The team head, pending changes and the post. A project also needs its own head.
const TEAM_SUBMIT = 3;
const PROJECT_SUBMIT = TEAM_SUBMIT + 1;
const PROJECT_TURN = PROJECT_SUBMIT + 2;

/** Only a confirmed departure reopens slots that background work has stopped attempting. */
export function shelvedDeliveries(content: TeamSavedContent, scope: string | null): TeamProjectBackfill[] {
  const all = [...(content.backfill ?? [])];
  for (const owed of content.owed) all.push(...(owed.projects ?? []));
  return all.filter((p: TeamProjectBackfill): boolean => (scope === null || p.projectId === scope) &&
    (p.conflicts?.some((item: TeamDeliveryConflict): boolean => item.attempts >= MAX_CONFLICTS) ?? false));
}

function hasRetry(progress: TeamProjectBackfill, now: number): boolean {
  return progress.conflicts?.some((item: TeamDeliveryConflict): boolean =>
    item.attempts < MAX_CONFLICTS && item.retryAt <= now) ?? false;
}

/** Whether the server will not take the same thing later either. */
function isForGood({ status, trouble }: TeamRequestError): boolean {
  return trouble === 'refused' && status !== 409;
}

export class TeamUpkeep {
  private readonly api: TeamApi;
  private readonly me: string;
  private readonly work: TeamWork;
  private readonly now: number;
  private readonly end: TeamPassEnd;
  private readonly keep: () => Promise<boolean>;
  private readonly lists: TeamLists;
  private stopped = false;
  private people: TeamPersonRow[] | null = null;
  private devices: TeamDeviceRow[] | null = null;

  constructor(options: TeamUpkeepOptions) {
    this.api = options.api;
    this.me = teamHex(options.accountId);
    this.work = options.work;
    this.now = options.now;
    this.end = options.end;
    this.keep = options.keep;
    this.lists = options.lists ?? this.work.content?.lists ?? emptyTeamLists();
  }

  /** Does what there is to do, for a device that is in the team. */
  async run(): Promise<void> {
    const team = this.work.records.get('');
    if (team === undefined || this.work.content === null || !this.isReady('')) {
      return;
    }
    const owed: TeamOwedKeys[] = [];
    for (const one of this.content.owed) {
      const device = team.state.devices.get(teamHex(one.deviceId));
      // Its approval may get into the record a little later.
      if (device === undefined ? one.until > this.now : this.lacksKeys(device, one, team)) {
        owed.push(one);
      }
    }
    this.content.owed = owed;
    for (const scope of this.content.toWrap) {
      if (await this.isDone((): Promise<boolean> => this.wrapIn(scope, team))) {
        this.content.toWrap = this.content.toWrap.filter((other: string): boolean => other !== scope);
      }
    }
  }

  /** Leave room for the project record, one key page, both heads, rekeys and the upload. */
  get canContinue(): boolean {
    return !this.stopped && this.api.hasRoom(PROJECT_TURN);
  }

  needsProject(scope: string, team: TeamRecord): boolean {
    for (const item of this.content.owed) {
      if (item.done.includes(scope)) continue;
      const own = item.projects?.find((p: TeamProjectBackfill): boolean => p.projectId === scope);
      if (own === undefined || own.pending.length > 0 || hasRetry(own, this.now)) return true;
    }
    const progress = this.content.backfill?.find((p: TeamProjectBackfill): boolean => p.projectId === scope);
    return progress === undefined || progress.nextCommit < team.commits.length || progress.pending.length > 0 ||
      hasRetry(progress, this.now);
  }

  /** A single gate for keys owed by this phone and for those it can supply for another phone. */
  async deliver(scope: string, team: TeamRecord): Promise<void> {
    if (!this.end.writable.has(scope) || !this.isReady(scope) || !this.isReady('')) return;
    for (const owed of this.content.owed) {
      const device = team.state.devices.get(teamHex(owed.deviceId));
      if (device === undefined || device.revoked || owed.done.includes(scope) ||
        encodeHex(team.commits[device.added].commit.signer) !== teamHex(this.own.id)) continue;
      if (await this.isDone((): Promise<boolean> => this.handOver(scope, device, team, owed))) {
        owed.done.push(scope);
      }
    }
    if (scope.length > 0 && !this.stopped) await this.isDone((): Promise<boolean> => this.backfill(scope, team));
  }

  /** The user can change it while something here waits, which puts another one in its place. */
  private get content(): TeamSavedContent {
    return this.work.content as TeamSavedContent;
  }

  private get own(): TeamOwnDevice {
    return this.work.saved.keys.device as TeamOwnDevice;
  }

  /** Whether the last pass has read all of a scope's record, and nothing in there is paused. */
  private isReady(scope: string): boolean {
    return this.end.records.has(scope) && teamFaultOf(this.work, scope).length === 0;
  }

  private async isDone(run: () => Promise<boolean>): Promise<boolean> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof TeamRequestError || error instanceof TeamCryptoError) {
        return false;
      }
      throw error;
    }
  }

  /** Prune only after all projects have been read. The deliveries ran before the resource reads. */
  private lacksKeys(device: TeamDevice, owed: TeamOwedKeys, team: TeamRecord): boolean {
    if (device.revoked || encodeHex(team.commits[device.added].commit.signer) !== teamHex(this.own.id)) {
      return false;
    }
    const scopes = ['', ...this.content.view.projects.map(({ id }: TeamProject): string => id)];
    return !this.end.isTeamRead || scopes.some((scope: string): boolean => !owed.done.includes(scope));
  }

  private async handOver(
    scope: string, device: TeamDevice, team: TeamRecord, owed: TeamOwedKeys
  ): Promise<boolean> {
    if (!this.isReady(scope)) {
      return false;
    }
    const record = this.work.records.get(scope);
    const since = record?.state.members.get(device.account)?.epoch;
    if (record === undefined || since === undefined || !isActiveTeamMember(record.state, team.state, device.account)) {
      return true;
    }
    const { keys } = teamScopeKeys(this.work.saved.keys, scope);
    if (!keys.has(record.state.epoch)) {
      return false;
    }
    const last = epochBefore(record, device.added);
    if (!this.allowed(device)) return false;
    // A second grant cannot inherit the previous grant's unfinished deliveries.
    const first = Math.max(since, record.state.members.get(this.me)?.epoch ?? Infinity);
    if (first > last) return true;
    const projects = owed.projects ?? [];
    let progress = projects.find((p: TeamProjectBackfill): boolean => p.projectId === scope);
    if (progress === undefined) {
      progress = { projectId: scope, nextCommit: 0, pending: [{ device: encodeHex(device.id), first, last }] };
      projects.push(progress);
      owed.projects = projects;
    }
    if ((progress.refusedUntil ?? 0) > this.now) return false;
    progress.refusedUntil = undefined;
    const batch: TeamSealedKey[] = [];
    for (const part of progress.pending) {
      const from = Math.max(first, part.first);
      const to = Math.min(last, part.last);
      batch.push(...await sealTeamKeys(record, keys, device, from, to, MOST_TEAM_KEYS - batch.length, this.work));
      if (batch.length === MOST_TEAM_KEYS) break;
    }
    if (batch.length > 0) await this.give(scope, batch, progress, true);
    await this.retryConflicts(progress, record, team);
    return progress.pending.length === 0 && (progress.conflicts?.length ?? 0) === 0;
  }

  /** Unsigned lists can narrow eligibility before a signed removal reaches us. Never take keys from them. */
  private allowed(device: TeamDevice, beforeLeaving: boolean = false): boolean {
    const id = teamIdText(device.id);
    const lists = this.lists;
    const row = (this.devices ?? lists.devices).find((d: TeamDeviceRow): boolean => d.deviceId === id);
    if (row?.isRevoked) return false;
    const accountId = teamIdOf(device.account);
    const person = (this.people ?? lists.people).find((p: TeamPersonRow): boolean => p.accountId === accountId);
    if (person?.isDisabled || person?.status === 'suspended') return false;
    const active = row !== undefined && row.kind === device.kind && person?.status === 'active' &&
      person.isActive && row.accountId === person.accountId;
    // An incomplete list can defer a background upload, but cannot settle it before departure.
    if (beforeLeaving && !active) throw new TeamObstacle('changed');
    return active;
  }

  private async matches(scope: string, record: TeamRecord): Promise<boolean> {
    const last = record.rows[record.rows.length - 1];
    const page = await this.api.chain(this.work.teamId, scope, record.rows.length);
    return !page.hasMore && page.commits.length === 0 && page.headSeq === last.seq && page.headHash === last.hash;
  }

  /** At most one batch per project per pass. A failure leaves every unconfirmed epoch pending. */
  private async backfill(scope: string, team: TeamRecord): Promise<boolean> {
    const project = this.work.records.get(scope);
    const sender = team.state.devices.get(teamHex(this.own.id));
    if (!this.isReady(scope) || project === undefined || project.state.recovering ||
      sender === undefined || sender.account !== this.me || sender.kind > 2 || sender.revoked ||
      !isActiveTeamMember(project.state, team.state, this.me)) {
      return false;
    }
    const saved = this.content.backfill ?? [];
    let progress = saved.find((p: TeamProjectBackfill): boolean => p.projectId === scope);
    if (progress === undefined) {
      progress = { projectId: scope, nextCommit: 0, pending: [] };
      saved.push(progress);
      this.content.backfill = saved;
    }
    if ((progress.refusedUntil ?? 0) > this.now) return false;
    progress.refusedUntil = undefined;
    await discover(progress, team, project, sender);
    const blocks = (row: TeamRekeyRow): boolean => row.projectId === '' || row.projectId === scope;
    if ((progress.pending.length === 0 && !hasRetry(progress, this.now)) ||
      this.lists.rekeys.some(blocks) || !this.allowed(sender)) {
      return false;
    }
    const keys = teamScopeKeys(this.work.saved.keys, scope).keys;
    const ownFirst = project.state.members.get(this.me)?.epoch ?? Infinity;
    const pending: TeamMissingKeys[] = [];
    const batch: TeamSealedKey[] = [];
    for (const part of progress.pending) {
      const device = team.state.devices.get(part.device);
      if (device === undefined || device.revoked || device.kind > 2 || device.account === this.me ||
        !isActiveTeamMember(project.state, team.state, device.account)) {
        continue;
      }
      const grant = project.state.members.get(device.account);
      if (grant === undefined || grant.since >= device.added) {
        continue;
      }
      const first = Math.max(part.first, grant.epoch, ownFirst);
      if (first > part.last) {
        continue;
      }
      pending.push({ device: part.device, first, last: part.last });
      if (batch.length < MOST_TEAM_KEYS && this.allowed(device)) {
        const sealed = await sealTeamKeys(project, keys, device, first, part.last, MOST_TEAM_KEYS - batch.length, this.work);
        batch.push(...sealed);
      }
    }
    progress.pending = pending;
    if (batch.length > 0) {
      await this.give(scope, batch, progress);
    }
    await this.retryConflicts(progress, project, team);
    return true;
  }

  /** A full slot cannot keep returning a whole batch. Recheck its current grant before a separate retry. */
  async retryConflicts(
    progress: TeamProjectBackfill, record: TeamRecord, team: TeamRecord, intent?: TeamDeliveryIntent
  ): Promise<void> {
    const scope = progress.projectId;
    const keys = teamScopeKeys(this.work.saved.keys, scope).keys;
    for (const item of progress.conflicts ?? []) {
      const shelved = item.attempts >= MAX_CONFLICTS;
      if (intent === undefined ? shelved || item.retryAt > this.now || this.stopped : !shelved) continue;
      const device = team.state.devices.get(item.device);
      if (device === undefined || device.revoked || device.kind > 2 ||
        !isActiveTeamMember(record.state, team.state, device.account) ||
        item.epoch < (record.state.members.get(device.account)?.epoch ?? Infinity) ||
        item.epoch < (record.state.members.get(this.me)?.epoch ?? Infinity) ||
        item.epoch > epochBefore(record, device.added)) continue;
      if (!this.allowed(device, intent !== undefined)) continue;
      // Continue this loop across windows. The final gate rereads the lists and heads after each wait.
      if (intent !== undefined) await intent.ready(scope);
      const batch = await sealTeamKeys(record, keys, device, item.epoch, item.epoch, 1, this.work);
      if (batch.length > 0) await this.give(scope, batch, progress, false, true, intent?.current);
    }
  }

  /** Keep both head checks, pending removals and the upload together, also when retrying part of a batch. */
  private async maySend(scope: string, keys: TeamSealedKey[], split: boolean): Promise<boolean> {
    const team = this.work.records.get('');
    const project = this.work.records.get(scope);
    if (team === undefined || project === undefined || !this.end.isTeamRead || this.end.isBehind ||
      !this.end.writable.has(scope) || project.state.recovering) return false;
    if (split) {
      // A concurrent suspension can precede its signed entry.
      this.people = await this.api.members(this.work.teamId);
      this.devices = await this.api.devices(this.work.teamId);
    }
    const sender = team.state.devices.get(teamHex(this.own.id));
    if (sender === undefined || sender.revoked || sender.account !== this.me || !this.allowed(sender) ||
      !isActiveTeamMember(project.state, team.state, this.me)) return false;
    for (const key of keys) {
      const device = team.state.devices.get(encodeHex(key.device));
      if (device === undefined || device.revoked || !this.allowed(device) ||
        !isActiveTeamMember(project.state, team.state, device.account)) return false;
    }
    const blocks = (row: TeamRekeyRow): boolean => row.projectId === '' || row.projectId === scope;
    if (this.lists.rekeys.some(blocks) || !await this.matches('', team) ||
      (scope.length > 0 && !await this.matches(scope, project)) ||
      (await this.api.rekeys(this.work.teamId)).some(blocks)) return false;
    return this.isReady('') && this.isReady(scope);
  }

  /** A server conflict rejects the entire submission. Isolate its slot without crediting it as a receipt. */
  private async give(
    scope: string, keys: TeamSealedKey[], progress: TeamProjectBackfill, ownApproval: boolean = false,
    split: boolean = false, current?: () => boolean
  ): Promise<void> {
    // Even repeated splits of a team batch must leave one project its full turn.
    const reserve = scope === '' && current === undefined && this.lists.projects.length > 0 ? PROJECT_TURN : 0;
    const cost = (scope === '' ? TEAM_SUBMIT : PROJECT_SUBMIT) + (split ? 2 : 0);
    if (!this.api.hasRoom(cost + reserve)) throw new TeamRequestError('later', 'enough');
    if (this.stopped || !await this.maySend(scope, keys, split)) {
      if (current !== undefined) throw new TeamObstacle('paused');
      throw new TeamRequestError('later', 'changed');
    }
    if (current !== undefined && !current()) throw new TeamObstacle('changed');
    const first = keys[0];
    const id = encodeHex(first.device);
    const same = (item: TeamDeliveryConflict): boolean => item.device === id && item.epoch === first.epoch;
    const previous = progress.conflicts?.find(same);
    try {
      await this.api.handOver(this.work.teamId, scope, this.own.id, keys, current);
      if (previous !== undefined) {
        progress.conflicts = progress.conflicts?.filter((item: TeamDeliveryConflict): boolean => !same(item));
      }
    } catch (error) {
      const failure = asTeamRequestError(error);
      if (failure.status === 409 && failure.code === 'team_conflict') {
        // Another sender filled this slot. Permit this departure without claiming a receipt or moving the cap.
        if (current !== undefined) return;
        if (keys.length > 1) {
          const half = Math.ceil(keys.length / 2);
          await this.give(scope, keys.slice(0, half), progress, ownApproval, true);
          await this.give(scope, keys.slice(half), progress, ownApproval, true);
          return;
        }
        if (previous === undefined) {
          const conflicts = progress.conflicts ?? [];
          conflicts.push({ device: id, epoch: first.epoch, attempts: 1, retryAt: this.now + RETRY_MS });
          progress.conflicts = conflicts;
        } else {
          previous.attempts++;
          previous.retryAt = this.now + RETRY_MS;
        }
      } else {
        // Recheck a denied batch on a later pass. An isolated slot keeps its own timer and conflict count.
        if (failure.isDenial || (ownApproval && isForGood(failure))) {
          if (previous === undefined) progress.refusedUntil = this.now + RETRY_MS;
          else previous.retryAt = this.now + RETRY_MS;
        }
        throw failure;
      }
    }
    // Write the receipt or isolated conflict before a second half or another project can start.
    removeFromBatch(progress, keys);
    if (!await this.keep()) {
      this.stopped = true;
      throw new TeamRequestError('later', 'save');
    }
  }

  private async wrapIn(scope: string, team: TeamRecord): Promise<boolean> {
    if (!this.isReady(scope)) {
      return false;
    }
    const record = this.work.records.get(scope);
    const isAllowed = scope.length === 0
      ? isTeamManager(team.state, this.me) : record !== undefined && isProjectLead(record.state, team.state, this.me);
    if (record === undefined || !isAllowed) {
      return true;
    }
    const { keys } = teamScopeKeys(this.work.saved.keys, scope);
    const { epoch, recipients } = record.state;
    const effective = scope.length === 0 ? null : evaluateTeamEffective(record.commits, team.commits);
    // Whoever was taken out of the team may still have the newest key of the project.
    const allowed = new Set(teamRecipientIds(record.state, team.state).map(encodeHex));
    if (!keys.has(epoch) || effective?.pauseWrites === true ||
      recipients.some((id: Uint8Array): boolean => !allowed.has(encodeHex(id)))) {
      return false;
    }
    const all = this.publishedIn(record, effective?.versions);
    const wraps = (await Promise.all(all.map((one: TeamPublication): Promise<TeamSignedRecord | null> =>
      this.wrap(scope, { record, team, keys }, one)))).filter((one): one is TeamSignedRecord => one !== null);
    for (let i = 0; i < wraps.length; i += MOST_TEAM_WRAPS) {
      try {
        await this.api.wrap(this.work.teamId, scope, wraps.slice(i, i + MOST_TEAM_WRAPS));
      } catch (error) {
        if (!isForGood(asTeamRequestError(error))) {
          throw error;
        }
      }
    }
    return true;
  }

  /** What the record names, in the versions that count. In a team that is the newest one. */
  private publishedIn(
    record: TeamRecord, inForce: Map<string, number[]> = new Map<string, number[]>()
  ): TeamPublication[] {
    const all: TeamPublication[] = [];
    record.published.forEach((versions: Map<number, TeamPublication>, key: string): void => {
      const latest = Math.max(...versions.keys());
      for (const version of requiredTeamVersions(inForce.get(key) ?? [], latest)) {
        all.push(versions.get(version) as TeamPublication);
      }
    });
    return all;
  }

  /** Null when there is nothing to do about it. */
  private async wrap(
    scope: string, objects: TeamObjectScope, publication: TeamPublication
  ): Promise<TeamSignedRecord | null> {
    const { digest, id, type, version } = publication;
    try {
      const row = await fetchTeamObject(this.api, this.work.teamId, scope, type, id, version);
      return bytesEqual(await teamObjectDigest(row.header, row.ciphertext), digest)
        ? await wrapTeamObject(objects, publication, row, this.own) : null;
    } catch (error) {
      if (error instanceof TeamRequestError && isForGood(error)) {
        return null;
      }
      throw error;
    }
  }
}
