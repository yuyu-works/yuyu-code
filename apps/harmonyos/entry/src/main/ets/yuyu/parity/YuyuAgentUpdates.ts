import { isSessionAtWork } from '../../../../../../yuyu_kit/src/main/ets/index';
import type { HostSummary, RichAgentStatus, SessionSummary } from '../../../../../../yuyu_kit/src/main/ets/index';
import { tabComputers } from './YuyuComputersModel';

interface AgentUpdateSource {
  hosts: HostSummary[];
  sessions: SessionSummary[];
  subSessions: SessionSummary[];
  taskSessions: SessionSummary[];
  botSessions: SessionSummary[];
  hostOnline(id: string): boolean;
  hostPairingKey(id: string): string;
  hostConnectionGeneration(id: string): number;
  hostRichAgents(id: string): RichAgentStatus[];
  updateHostAgent(host: string, agent: string, current: () => boolean): Promise<void>;
  checkHostAgentUpdates(host: string): Promise<void>;
}

type UpdatePhase = 'available' | 'waiting' | 'updating' | 'failed' | 'updated';

export interface AgentUpdateTarget {
  host: string;
  computer: string;
  agent: string;
  name: string;
  from: string;
  to: string;
  owner: string;
  route: string;
  command?: string;
  phase: UpdatePhase;
  error?: string;
}

export interface AgentUpdateGroup {
  name: string;
  targets: AgentUpdateTarget[];
  pending: boolean;
  canUpdate: boolean;
  retry: boolean;
}

function key(row: AgentUpdateTarget): string {
  return JSON.stringify([row.host, row.agent]);
}

function sameOffer(a: AgentUpdateTarget, b: AgentUpdateTarget): boolean {
  return a.owner === b.owner && a.computer === b.computer && a.name === b.name &&
    a.from === b.from && a.to === b.to && a.route === b.route && a.command === b.command;
}

function canStart(row: AgentUpdateTarget): boolean {
  return row.phase === 'available' || row.phase === 'failed';
}

/** Shared by All and the sheet. A host can use its own agent ID for a shared offer. */
export class AgentUpdates {
  private source: AgentUpdateSource;
  private scope: () => string;
  private changed: () => void;
  private attempts: Map<string, AgentUpdateTarget> = new Map();
  private checking: Set<string> = new Set();
  private timer: number = -1;

  constructor(source: AgentUpdateSource, scope: () => string, changed: () => void) {
    this.source = source;
    this.scope = scope;
    this.changed = changed;
  }

  private hosts(): HostSummary[] {
    return tabComputers(this.source.hosts).filter(host => host.connectionReason !== 'removed' &&
      host.connectionReason !== 'rejected' && host.connection !== 'offline' && this.source.hostOnline(host.id));
  }

  private owner(id: string): string {
    return JSON.stringify([this.scope(), this.source.hostPairingKey(id), this.source.hostConnectionGeneration(id)]);
  }

  private offer(host: HostSummary, agent: RichAgentStatus): AgentUpdateTarget | undefined {
    if (agent.custom || !agent.installed || agent.uninstalled || agent.updateSkipped) return undefined;
    const last = this.attempts.get(JSON.stringify([host.id, agent.id]));
    if (!last && !agent.updateAvailable) return undefined;
    const owner = this.owner(host.id);
    const previous = last?.owner === owner ? last : undefined;
    const task = agent.task?.kind === 'update' ? agent.task : undefined;
    if (!agent.updateAvailable || !agent.latestVersion) {
      if (!previous) return undefined;
      if (task?.status === 'running') return { ...previous, phase: 'updating' };
      if (task?.status === 'failed') return { ...previous, phase: 'failed', error: task.message };
      if ([agent.programVersion, agent.cli?.version, agent.pkg?.version, agent.releaseVersion].includes(previous.to)) {
        return { ...previous, phase: 'updated' };
      }
      return undefined;
    }
    const row: AgentUpdateTarget = {
      host: host.id, computer: host.name, agent: agent.id, name: agent.harnessName || agent.name,
      from: agent.updateFromVersion ?? agent.cli?.version ?? agent.pkg?.version ?? agent.releaseVersion ?? '',
      to: agent.latestVersion, route: agent.updateRoute ?? 'package', owner, phase: 'available',
      command: agent.updateRoute === 'cli' ? agent.cli?.updateCommand : undefined,
    };
    if (agent.task?.status === 'running') row.phase = 'updating';
    else if (previous && sameOffer(previous, row)) {
      row.phase = previous.phase;
      row.error = previous.error;
    }
    if (task?.status === 'failed' && row.phase === 'available') {
      row.phase = 'failed';
      row.error = task.message;
    }
    return row;
  }

  groups(): AgentUpdateGroup[] {
    const groups = new Map<string, AgentUpdateGroup>();
    for (const host of this.hosts()) {
      for (const agent of this.source.hostRichAgents(host.id)) {
        const row = this.offer(host, agent);
        if (!row) continue;
        const retry = row.phase === 'failed';
        const id = JSON.stringify([row.name, row.to, retry]);
        let group = groups.get(id);
        if (!group) {
          group = { name: row.name, targets: [], pending: false, canUpdate: false, retry };
          groups.set(id, group);
        }
        group.targets.push(row);
        if (row.phase !== 'updated') group.pending = true;
        if (canStart(row) && agent.updateAvailable) group.canUpdate = true;
      }
    }
    return Array.from(groups.values());
  }

  async check(): Promise<void> {
    if (!this.scope()) return;
    await Promise.all(this.hosts().map(async (host: HostSummary): Promise<void> => {
      const owner = this.owner(host.id);
      if (this.checking.has(owner)) return;
      this.checking.add(owner);
      try {
        await this.source.checkHostAgentUpdates(host.id);
      } catch (error) {
        if (this.owner(host.id) === owner && this.hosts().some(item => item.id === host.id)) {
          throw new Error(host.name + ' · ' + (error as Error).message);
        }
      } finally {
        this.checking.delete(owner);
      }
    }));
  }

  private current(row: AgentUpdateTarget): RichAgentStatus | undefined {
    if (!this.scope()) return undefined;
    const host = this.hosts().find(item => item.id === row.host);
    if (!host) return undefined;
    const agent = this.source.hostRichAgents(host.id).find(item => item.id === row.agent);
    if (!agent?.updateAvailable || agent.task?.status === 'running') return undefined;
    const latest = this.offer(host, agent);
    if (canStart(row) && latest?.phase !== row.phase) return undefined;
    return latest && sameOffer(row, latest) ? agent : undefined;
  }

  eligible(group: AgentUpdateGroup): AgentUpdateTarget[] {
    return group.targets.filter(row => canStart(row) && group.retry === (row.phase === 'failed') && !!this.current(row));
  }

  start(groups: AgentUpdateGroup[]): void {
    for (const group of groups) {
      for (const row of this.eligible(group)) {
        const last = this.attempts.get(key(row));
        if (last && sameOffer(row, last) && !canStart(last)) continue;
        this.attempts.set(key(row), { ...row, phase: 'waiting', error: undefined });
      }
    }
    this.drain(true);
  }

  private busy(host: string, agent: RichAgentStatus): boolean {
    const harness = agent.harnessId ?? agent.id;
    const lists = [this.source.sessions, this.source.subSessions, this.source.taskSessions, this.source.botSessions];
    return lists.some(list => list.some(s => s.hostId === host && s.agentId?.split('~')[0] === harness && isSessionAtWork(s)));
  }

  // Keep requests on one computer serial while other computers can progress independently.
  private drain(changed: boolean): void {
    const active = new Set<string>();
    this.attempts.forEach((row: AgentUpdateTarget): void => {
      if (row.phase === 'updating' && row.owner === this.owner(row.host)) active.add(row.host);
    });
    let waiting = false;
    this.attempts.forEach((row: AgentUpdateTarget, id: string): void => {
      if (row.phase !== 'waiting') return;
      const agent = this.current(row);
      if (!agent) {
        this.attempts.delete(id);
        changed = true;
        return;
      }
      if (active.has(row.host) || this.busy(row.host, agent) ||
        this.source.hostRichAgents(row.host).some(item => item.task?.status === 'running')) {
        waiting = true;
        return;
      }
      active.add(row.host);
      row.phase = 'updating';
      changed = true;
      void this.send(row);
    });
    if (changed) this.changed();
    if (waiting && this.timer === -1) {
      this.timer = setTimeout((): void => {
        this.timer = -1;
        this.drain(false);
      }, 1000);
    }
  }

  private async send(row: AgentUpdateTarget): Promise<void> {
    const id = key(row);
    try {
      await this.source.updateHostAgent(row.host, row.agent, (): boolean => {
        const agent = this.current(row);
        return this.attempts.get(id) === row && !!agent && !this.busy(row.host, agent);
      });
      row.phase = 'available';
    } catch (error) {
      row.phase = 'failed';
      row.error = (error as Error).message;
    }
    this.drain(true);
  }
}
