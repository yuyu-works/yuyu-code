import type {
  ArchivedBotFilter, ArtifactSummary, BotSettingsTab, MarketplaceInstalledItem, RecordedSpan, RoutineExample,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type { SearchHit } from '../../state/LiveSessions';
import type { UsageLimitsCard } from '../../state/UsageLimitsModel';
import type { BotAboutPanel, BotAboutRow } from './YuyuBotAboutModel';
import type { ComputerDestination, ComputersDestination } from './YuyuComputersModel';
import type { HomeTab } from './YuyuHomeModel';
import type { YouDestination } from './YuyuYouModel';

export interface DockTab {
  index: number;
  icon: string;
  label: string;
}

export type ShellSetting = YouDestination | 'certVerify' | 'hostNotifications' | 'themeLibrary' | 'notificationSounds' | 'licenses';

// Data for one entry on the existing stack. The same library, routines and computers pages
// can also stand at a tab root, where they have no entry on that stack.
export interface ParityRoute {
  kind: 'search' | 'usage' | 'you' | 'youDetail' | 'overview' | 'need' | 'library' | 'tasks' | 'artifacts' |
    'routines' | 'botChats' | 'botAbout' | 'botRoutines' | 'computers' | 'addComputer';
  hostId?: string;
  targetId?: string;
  entryId?: string;
  visit?: number;
  agentId?: string;
  usageAgentId?: string;
  openQuota?: boolean;
  providerCardId?: string;
  botId?: string;
  chatTab?: HomeTab;
  workHostId?: string;
  workPath?: string;
  setting?: ShellSetting;
  destination?: 'all' | 'byProject' | 'trash';
  project?: string;
}

// One set of destinations for all the pages. The owner supplies the actions, including
// confirmations. Leaving a callback unset must never start a request or change a preference.
export class ShellNav {
  selectTab: (index: number) => void = () => {};
  openPage: (route: ParityRoute) => void = () => {};
  back: () => void = () => {};
  newSession: (hostId?: string, projectPath?: string | null) => void = () => {};
  openSession: (hostId: string, fullId: string, entryId?: string) => void = () => {};
  openRoutineSession: (hostId: string, fullId: string) => void = () => {};
  openProject: (hostId: string, path: string) => void = () => {};
  openArchived: (hostId: string, path: string, bot?: ArchivedBotFilter) => void = () => {};
  openArtifact: (artifact: ArtifactSummary, sheet?: string) => void = () => {};
  openTask: (hostId: string, taskId: string, actions?: boolean) => void = () => {};
  openMarket: (hostId: string, space: 'installed' | 'discover', item?: MarketplaceInstalledItem,
    answer?: boolean) => void = () => {};
  newRoutine: (hostId: string, example?: RoutineExample) => void = () => {};
  openRoutine: (hostId: string, routineId: string) => void = () => {};

  openBot: (hostId: string, botId: string) => void = () => {};
  newBotChat: (hostId: string, botId: string) => void = () => {};
  openBotChat: (hostId: string, botId: string, chatId: string, hit?: SearchHit | string) => void = () => {};
  dispatchBot: (hostId: string, botId: string) => void = () => {};
  openBotPanel: (hostId: string, botId: string, panel: BotAboutPanel) => void = () => {};
  openBotTasks: (hostId: string, botId: string, requestId?: string) => void = () => {};
  openBotSettings: (hostId: string, botId: string, tab: BotSettingsTab, row: BotAboutRow) => void = () => {};
  openPausedCalls: (hostId: string, botId: string) => void = () => {};

  openLink: (url: string, hostId: string) => void = () => {};
  openTaskDocument: (host: string, task: string, artifact: string, version: number, title: string, round: string) => void = () => {};
  openArtifactLink: (url: string, host: string) => void = () => {};
  openWaitingDevice: (teamId: string, requestId: string) => void = () => {};
  openTeamMembers: (teamId: string) => void = () => {};
  openTeam: (serverId: string, teamId: string) => boolean = () => false;
  openComputer: (hostId: string, action: ComputerDestination | 'report', agentId?: string, span?: RecordedSpan) => void = () => {};
  openComputersLink: (link: ComputersDestination) => void = () => {};

  openUsageCard: (card: UsageLimitsCard) => void = () => {};
}
