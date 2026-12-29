// What an agent's page changes on its computer, in the shapes the host takes.

import type {
  HostSettings,
  HostSettingsAgentPatch,
  HostSettingsPatch,
  RichAgentStatus,
} from '../../../../../yuyu_kit/src/main/ets/model/HostAdminModels';
import type { LiveAgentStatus } from './LiveSessions';
import type { AutoCompactRow, AutoCompactSettings } from './SessionInfoModel';

/** The harnesses the host adds agents to (`MULTI_AGENT_HARNESSES`). */
export const ADDABLE_HARNESSES: string[] = [
  'claude-code', 'codex', 'deepseek', 'codebuddy', 'antigravity', 'zcode', 'kiro', 'trae',
];

export const PROMPT_CACHE_TTLS: string[] = ['5m', '1h'];

/**
 * The host's whole list of turned-off agents with one agent changed: the host replaces the list, so
 * every other agent on it must be sent back. Throws when the list could not be read.
 */
export function disabledAgentsWith(settings: HostSettings | undefined, agentId: string, enabled: boolean): string[] {
  const current = settings?.disabledAgents;
  if (current === undefined) throw new Error('The host did not send its turned-off agents');
  const next = current.filter((id: string): boolean => id !== agentId);
  if (!enabled) next.push(agentId);
  return next;
}

export function eligibleForDefault(agent: RichAgentStatus | undefined, settings: HostSettings | undefined): boolean {
  return agent !== undefined && settings?.general.defaultAgent !== undefined && settings.disabledAgents !== undefined &&
    !settings.disabledAgents.includes(agent.id) && eligibleForSession(agent);
}

export function eligibleForSession(agent: RichAgentStatus): boolean {
  return agent.registered !== false && agent.enabled && !agent.hidden &&
    agent.available && agent.installed && !agent.outdated && !agent.uninstalled &&
    (agent.state === 'ready' || agent.state === 'available' || agent.state === 'starting') &&
    !agent.credentialExpired &&
    agent.signIn !== 'expired' && agent.signIn !== 'required' && agent.subscription?.stoppedAt === undefined &&
    (!agent.officialDisabled || agent.hasUsableProvider === true);
}

/** A registration can be signed into a different workspace while a native dialog is up. */
export function sameHostAccount(before: RichAgentStatus | undefined, after: RichAgentStatus | undefined): boolean {
  return before !== undefined && after !== undefined && before.registered !== false && after.registered !== false &&
    before.id === after.id && before.name === after.name && before.configDir === after.configDir &&
    before.signIn === after.signIn && before.account?.id === after.account?.id &&
    before.account?.email === after.account?.email && before.account?.label === after.account?.label &&
    before.account?.signedIn === after.account?.signedIn;
}

const TOKEN_STEPS: number[] = [100000, 128000, 200000, 256000, 272000, 300000, 400000, 500000, 750000, 1000000];
const PERCENT_STEPS: number[] = [50, 60, 70, 75, 80, 85, 90, 95];
const RESERVE_STEPS: number[] = [8000, 16000, 32000, 64000, 100000];

export function compactInRange(settings: AutoCompactSettings, value: number): boolean {
  return Number.isInteger(value) && value >= settings.min && value <= settings.max;
}

/** The values offered beside Auto and a typed one. */
export function compactSteps(settings: AutoCompactSettings): number[] {
  const steps = settings.unit === 'percent' ? PERCENT_STEPS : settings.unit === 'reserve' ? RESERVE_STEPS : TOKEN_STEPS;
  return steps.filter((value: number): boolean => compactInRange(settings, value));
}

/** 272K, 1M, 1.5M, 85%. */
export function compactLabel(unit: string, value: number): string {
  if (unit === 'percent') return `${Math.round(value * 10) / 10}%`;
  if (value >= 1000000) return `${Math.round(value / 100000) / 10}M`;
  if (value >= 1000) return `${Math.round(value / 100) / 10}K`;
  return `${value}`;
}

/** What was typed, in the setting's unit; undefined when it is no value the harness takes. */
export function parseCompactInput(settings: AutoCompactSettings, text: string): number | undefined {
  const typed = text.trim().replace(/[,_\s]/g, '');
  let value: number;
  if (settings.unit === 'percent') {
    const match = /^(\d+)%?$/.exec(typed);
    if (match === null) return undefined;
    value = Number(match[1]);
  } else {
    const match = /^(\d+(?:\.\d+)?)([km])?$/i.exec(typed);
    if (match === null) return undefined;
    const suffix = (match[2] ?? '').toLowerCase();
    value = Math.round(Number(match[1]) * (suffix === 'k' ? 1000 : suffix === 'm' ? 1000000 : 1));
  }
  return compactInRange(settings, value) ? value : undefined;
}

/** The setting's rows: every model first (an empty `model`), then one per model where the harness has them. */
export function compactRows(settings: AutoCompactSettings): AutoCompactRow[] {
  const all: AutoCompactRow = { model: '', value: settings.all, other: settings.allOther };
  return [all].concat(settings.models ?? []);
}

export function addAgentsPatch(harnessId: string): HostSettingsPatch {
  const agents: Record<string, HostSettingsAgentPatch> = {};
  agents[harnessId] = { enabled: true };
  return { agents };
}

export function takeBackHarnessPatch(harnessId: string): HostSettingsPatch {
  const agents: Record<string, HostSettingsAgentPatch> = {};
  agents[harnessId] = { uninstalled: false };
  return { agents };
}

export function harnessKeyForAgent(agentId: string, status?: LiveAgentStatus, rich?: RichAgentStatus): string {
  const fromStatus = status?.harnessId;
  if (fromStatus !== undefined && fromStatus.length > 0) return fromStatus;
  const fromRich = rich?.harnessId;
  if (fromRich !== undefined && fromRich.length > 0) return fromRich;
  return agentId.split('~')[0];
}

export function findLiveAgentStatus(list: LiveAgentStatus[] | undefined, agentId: string): LiveAgentStatus | undefined {
  if (list === undefined) return undefined;
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === agentId) return list[i];
  }
  return undefined;
}

/** Whether a freshly checked agent status should be added as its harness's default agent. */
export function shouldRegisterInstalledAgent(status: LiveAgentStatus): boolean {
  if (status.registered !== false) return false;
  if (status.uninstalled) return false;
  if (status.disabled === true) return false;
  if (status.taskState !== undefined) return false;
  if (status.taskError !== undefined && status.taskError.length > 0) return false;
  if (status.state !== 'available' && status.state !== 'ready') return false;
  if (status.packageInstalled === false && status.packageIsSdk !== true) return false;
  return true;
}

/** Whether a harness taken back from uninstalled still needs `agents.install` to run. */
export function needsInstallAfterTakeBack(status: LiveAgentStatus): boolean {
  if (status.state === 'not-installed' || status.state === 'node-missing' || status.state === 'node-outdated') {
    return true;
  }
  if (status.packageInstalled === false && status.state === 'available') {
    return !(status.packageIsSdk === true && status.cliInstalled);
  }
  return false;
}
