import type {
  AccountComputer, ArtifactSummary, BotSettingsTab, MarketplaceInstalledItem, OverviewTab, RoutineExample,
} from '../../../../../../yuyu_kit/src/main/ets/index';
import type { UsageFile } from '../../components/UsageExport';
import type { SearchHit } from '../../state/LiveSessions';
import type { PlanLimitDisplayMode, UsageLimitsCard } from '../../state/UsageLimitsModel';
import type { BotAboutPanel, BotAboutRow } from './YuyuBotAboutModel';
import type { ComputerAction, ComputersLink } from './YuyuComputersModel';
import type { YouTarget } from './YuyuYouModel';

export type ShellSetting = YouTarget | 'certVerify' | 'hostNotifications' | 'themeLibrary';

// Data for one entry on the existing stack. The same library, routines and computers pages
// can also stand at a tab root, where they have no entry on that stack.
export interface ParityRoute {
  kind: 'search' | 'usage' | 'you' | 'youDetail' | 'need' | 'library' | 'tasks' | 'artifacts' |
    'routines' | 'botAbout' | 'computers' | 'addComputer';
  hostId?: string;
  agentId?: string;
  botId?: string;
  setting?: ShellSetting;
  destination?: 'all' | 'byProject' | 'trash';
}

// One set of destinations for all the pages. The owner supplies the actions, including
// confirmations. Leaving a callback unset must never start a request or change a preference.
export class ShellNav {
  selectTab: (index: number) => void = () => {};
  openPage: (route: ParityRoute) => void = () => {};
  back: () => void = () => {};
  newSession: (hostId?: string) => void = () => {};
  openSession: (hostId: string, fullId: string, entryId?: string, pos?: number) => void = () => {};
  openProject: (hostId: string, path: string) => void = () => {};
  openArtifact: (artifact: ArtifactSummary, sheet?: string) => void = () => {};
  openTask: (hostId: string, taskId: string, actions?: boolean) => void = () => {};
  openMarket: (hostId: string, space: 'installed' | 'discover', item?: MarketplaceInstalledItem,
    answer?: boolean) => void = () => {};
  newRoutine: (hostId: string, example?: RoutineExample) => void = () => {};
  openRoutine: (hostId: string, routineId: string) => void = () => {};

  openBot: (hostId: string, botId: string) => void = () => {};
  openBotChat: (hostId: string, botId: string, chatId: string, hit: SearchHit) => void = () => {};
  newBotChat: (hostId: string, botId: string) => void = () => {};
  dispatchBot: (hostId: string, botId: string) => void = () => {};
  openBotPanel: (hostId: string, botId: string, panel: BotAboutPanel) => void = () => {};
  openBotSettings: (hostId: string, botId: string, tab: BotSettingsTab, row: BotAboutRow) => void = () => {};
  openPausedCalls: (hostId: string, botId: string) => void = () => {};
  setBotPaused: (hostId: string, botId: string, paused: boolean) => void = () => {};

  openOverviewDetail: (hostId: string, reviewKey: string) => void = () => {};
  openOverviewTools: (target: OverviewTab | 'sources' | 'runs') => void = () => {};
  openWaitingDevice: (teamId: string, requestId: string) => void = () => {};
  openTeamMembers: (teamId: string) => void = () => {};
  openTeam: (serverId: string, teamId: string) => void = () => {};
  openComputer: (hostId: string, action: ComputerAction | 'report', agentId?: string) => void = () => {};
  openComputersLink: (link: ComputersLink) => void = () => {};
  confirmRemoveComputer: (hostId: string) => void = () => {};
  reviewPairing: (key: string) => void = () => {};
  connectComputer: (computer: AccountComputer) => void = () => {};
  connectComputers: (computers: AccountComputer[], owner: string) => void = () => {};

  accountAction: (action: 'signIn' | 'retry' | 'signOut' | 'clearSignIn') => void = () => {};
  star: (hostId: string) => void = () => {};
  dismissStar: () => void = () => {};
  setUsageDisplay: (mode: PlanLimitDisplayMode) => void = () => {};
  openUsageCard: (card: UsageLimitsCard) => void = () => {};
  confirmUsageReset: (card: UsageLimitsCard) => void = () => {};
  openUsageRecords: (hostId: string, action: 'logs' | 'clear') => void = () => {};
  exportUsage: (file: UsageFile) => void = () => {};
}
