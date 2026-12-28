import type { AccountViewState, HostSummary } from '../../../../../../yuyu_kit/src/main/ets/index';

export type WelcomeWay = 'account' | 'local';
export type WelcomeStageStep = 'welcome' | 'choose' | 'signIn' | 'deviceLimit' | 'computers' |
  'install' | 'notifications' | 'localNetwork' | 'scan';

export const WELCOME_PATH_KEY: string = 'yuyu.welcome.steps';

// Only routes, never a picture, account, pairing link, code or pending action.
// Notifications depend on the live connection. Recheck that offer from Computers on return.
const paths: WelcomeStageStep[][] = [
  ['welcome', 'choose'],
  ['welcome', 'choose', 'signIn'],
  ['welcome', 'choose', 'signIn', 'deviceLimit'],
  ['welcome', 'choose', 'computers'],
  ['welcome', 'choose', 'computers', 'install'],
  ['welcome', 'choose', 'computers', 'scan'],
  ['welcome', 'choose', 'computers', 'scan', 'install'],
  ['welcome', 'choose', 'localNetwork'],
  ['welcome', 'choose', 'localNetwork', 'scan'],
  ['welcome', 'choose', 'localNetwork', 'scan', 'install'],
];

export function restoreWelcomeSteps(value: string): WelcomeStageStep[] {
  const saved = paths.find((path: WelcomeStageStep[]): boolean => path.join(',') === value);
  return saved ? saved.slice() : ['welcome'];
}

export function savedWelcomeSteps(steps: WelcomeStageStep[]): string {
  const current = steps.indexOf('notifications');
  const saved = current < 0 ? steps : steps.slice(0, current);
  return paths.some((path: WelcomeStageStep[]): boolean =>
    path.length === saved.length && path.every((step: WelcomeStageStep, index: number): boolean => saved[index] === step))
    ? saved.join(',') : '';
}

export function welcomeWay(steps: WelcomeStageStep[]): WelcomeWay | '' {
  if (steps[2] === 'localNetwork') return 'local';
  if (steps[2] === 'signIn' || steps[2] === 'computers') return 'account';
  return '';
}

export function accountWelcomeSteps(steps: WelcomeStageStep[], account: AccountViewState): WelcomeStageStep[] {
  if (welcomeWay(steps) !== 'account') return steps;
  if (account.status === 'signedIn' && steps[2] === 'signIn') return ['welcome', 'choose', 'computers'];
  if (account.status === 'signedOut' && steps[2] === 'computers') return ['welcome', 'choose', 'signIn'];
  return steps;
}

export function welcomeOffersNotifications(hosts: HostSummary[]): boolean {
  return hosts.some((host: HostSummary): boolean => host.pushSupported === true &&
    host.connectionReason !== 'other_account' && host.connectionReason !== 'removed' &&
    host.connectionReason !== 'rejected');
}
