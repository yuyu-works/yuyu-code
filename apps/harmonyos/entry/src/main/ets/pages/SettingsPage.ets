// "You" settings screen ported from Kettu for Android YouScreen: sign-in prompt, GitHub star card,
// Computers, This device, Connection and About & Support groups, plus the Appearance, Language and
// About sub pages. Rows that lead to features the HarmonyOS app does not have yet show a toast.

import { YuyuThemeAdjustment } from '../yuyu/parity/YuyuThemeAdjustment';
import { settingsGuard } from '../yuyu/parity/YuyuSettingsGuard';
import { YuyuNotificationAccess } from '../yuyu/parity/YuyuNotificationAccess';
import { YuyuHomeCountSettings } from '../yuyu/parity/YuyuHomeCountSettings';
import { VOLCENGINE_SELECTED } from '../state/VoiceVault';
import { VoiceSettings } from './VoiceSettings';
import { voiceText } from '../yuyu/YuyuVoiceText';
import { common } from '@kit.AbilityKit';
import { display, LengthMetrics, PathShape } from '@kit.ArkUI';
import { deviceInfo, pasteboard } from '@kit.BasicServicesKit';
import type {
  HostSummary,
  InstalledTheme,
  MarketplaceCategory,
  MarketplaceSpace,
} from '@yuyu/kit';
import {
  emptyHarmonyUpdateSnapshot,
  IOS_PARITY_UI,
  extractReleaseSummary,
  HARMONY_GITHUB_RELEASES_URL,
  KETTU_THEME_BUILTIN_ID,
  OFFICIAL_INSTANCE_ID,
  parseMarkdown,
  TEAM_INSTANCES,
  YUYU_HOST,
  YUYU_LICENSE_NOTICE_URL,
  YUYU_REPOSITORY,
  YUYU_REPOSITORY_URL,
  yuyuShownName,
  yuyuSiteUrl,
} from '@yuyu/kit';
import type { HarmonyUpdateSnapshot } from '@yuyu/kit';
import type { AppStore, LanguagePreference, ThemePreference } from '../state/AppStore';
import { APP_UPDATE_STATE_KEY, appUpdateStore } from '../state/AppUpdateStore';
import { resolveEffectiveDeviceName } from '../state/DeviceNameModel';
import { ACCOUNT_STATE_KEY, accountMessage, accountSession, confirmAccountSignOut, openAccountDevices,
  refreshAccount, signInAccount } from '../state/AccountState';
import {
  APPEARANCE_KEY_APP_ICON,
  APPEARANCE_KEY_READING_FONT,
  loadStoredStringPref,
  writeAppearancePref,
} from '../state/AppearancePrefs';
import { getAppVersionCode, getAppVersionName } from '../state/AppVersion';
import {
  accountDisplayName, accountHasDistinctName, AccountLimitSummary, AccountViewState,
  computeAccountLimits, initialAccountState,
} from '@yuyu/kit';
import { APP_ICON_CATALOG, AppIconOption, yuyuAppText } from '../yuyu/YuyuAppText';
import { AccountAvatar, AccountLimitBar, AccountPill } from '../components/AccountParts';
import { HostIcon } from '../components/HostIcon';
import { HostSwitch } from '../components/HostSwitch';
import { HostNotificationSources } from '../components/HostNotificationSources';
import { NotificationSoundRows } from '../components/NotificationSoundRows';
import { searchWords } from '../yuyu/parity/YuyuSearchText';
import { soundSectionNote, soundSectionTitle } from '../yuyu/YuyuSoundText';
import { AccountPage, companyAccountView } from './AccountPage';
import { HostNotificationsSettingsPage } from './HostNotificationsSettingsPage';
import { CrashReportCard } from '../components/CrashReportCard';
import { HostReportPage } from './HostReportPage';
import type { ReportRoute } from './HostReportPage';
import { ThemeLibraryPage } from './ThemeLibraryPage';
import { accountAvatarStore } from '../state/AccountAvatarStore';
import { botAvatarImageStore } from '../state/BotAvatarImageStore';
import {
  accountAvatarCacheRoot,
  artifactCacheRoot,
  botAvatarCacheRoot,
  deviceCache,
  folderSize,
  linkIconCacheRoot,
  removeFolder,
} from '../state/DeviceCacheStore';
import { formatBytes } from '../state/DeviceCache';
import { SettingsScroll } from '../state/SettingsScroll';
import { settingsBack, settingsForward } from '../state/SettingsTrail';
import { relayRegions, RELAY_REGION_STATE_KEY, RelayRegionSnapshot, emptyRelaySnapshot } from '../state/RelayRegionStore';
import { SECURITY_LOCK_STATE_KEY, SecurityLockSnapshot, emptySecuritySnapshot } from '../state/SecurityLockStore';
import {
  THEME_BROKEN_NAME_KEY,
  THEME_PINNED_MODE_KEY,
  THEME_REVISION_KEY,
  THEME_SELECTED_ID_KEY,
  THEME_SELECTED_NAME_KEY,
  themeStore,
} from '../state/ThemeStore';
import { ConnectionSettings } from './ConnectionSettings';
import { InstanceServerPage } from './InstanceServerPage';
import { InstanceCertVerifyPage, InstanceFlowEnd } from './InstanceServerVerifyPage';
import { yuyuSecurityText } from '../yuyu/YuyuSecurityText';
import { SecuritySettings } from './SecuritySettings';
import { openGuardedExternalLink } from '../state/ExternalLinkGuard';
import {
  emptyInstanceSnapshot,
  emptyInstanceVerifyTarget,
  INSTANCE_STATE_KEY,
  INSTANCE_VERIFY_TARGET_KEY,
  InstanceVerifyTarget,
  InstanceViewSnapshot,
  setInstanceVerifyTarget,
} from '../state/InstanceStore';
import { formatInstanceTemplate, yuyuInstanceCopy } from '../yuyu/YuyuInstanceText';
import { BOTTOM_INSET_KEY, SYSTEM_FONT_SCALE_KEY } from '../entryability/EntryAbility';
import type { ThemePalette, ThemePreviewColors } from '../theme/Palette';
import {
  kettuThemePreview,
  resolveInstalledThemePreview,
  resolvePalette,
  resolveProtectedPalette,
} from '../theme/Palette';
import { marketplaceStrings } from '../theme/MarketplaceStrings';
import {
  HELP_FAQ_ITEMS,
  HelpFaqItem,
  providersThemesStrings,
} from '../theme/ProvidersThemesStrings';
import { PageTitleBar } from '../components/PageTitleBar';
import { ThemeBrokenRecoveryBanner, ThemeSwatchPreview } from '../components/MarketplaceThemesView';
import type { YuyuStrings } from '../theme/Strings';
import { textSizeStepName } from '../theme/Strings';
import {
  YuyuType,
  MONO_FONT_FAMILY,
  normalizeReadingFontChoice,
  ReadingFontChoice,
  readingFontFamily,
  scaledFont,
  setActiveReadingFont,
  systemScaleStepIndex,
  TEXT_SCALE_STEPS,
} from '../theme/Typography';
import { YuyuButton } from '../components/YuyuControls';
import { YuyuIcon } from '../components/YuyuIcon';
import { MarkdownText } from '../components/MarkdownText';
import { TurnDots } from '../components/TurnDots';
import { showAppToast } from '../components/ToastOverlay';
import type { PlanLimitDisplayMode } from '../state/UsageLimitsModel';
import { ThirdPartyNotices } from '../yuyu/ThirdPartyNotices';
import { yuyuUiCopy } from '../yuyu/YuyuUiCopy';
import { DeviceNameDialog } from '../components/DeviceNameDialog';
import { Scrim } from '../components/Scrim';

export type YouSubPage =
  'none' | 'account' | 'server' | 'certVerify' | 'appearance' | 'language' | 'about' | 'storage' | 'help' | 'connection' | 'security' | 'input' | 'voice' | 'whatsNew'
  | 'notificationSounds' | 'licenses' | 'notifications' | 'hostNotifications' | 'themeLibrary' | 'appIcon' | 'report';

type AppIconGroup = 'classic' | 'origami';
const READING_FONT_CHOICES: ReadingFontChoice[] = ['system', 'serif', 'mono'];
const APP_ICON_GROUPS: AppIconGroup[] = ['classic', 'origami'];

interface ReleaseNoteEntry {
  version: string;
  date: string;
  itemsEn: string[];
  itemsZh: string[];
}

const HARMONY_RELEASES: ReleaseNoteEntry[] = [
  {
    version: '0.1.21',
    date: '2026-12',
    itemsEn: [
      'Rebuilt Overview into a three-view workbench (Needs review, Panorama, and Resolved) with badge counts focused on items waiting for your decision.',
      'Expanded theme customization with full color-token coverage, per-theme options saved offline, five notification sound categories, localized plugin settings, and Check for updates on installed item detail pages.',
    ],
    itemsZh: [
      '将「总览」升级为「待评审 / 全景 / 已处理」三视角工作台，角标仅统计等待你处理的阻塞项。',
      '升级主题系统：覆盖完整配色体系、支持每个主题独立选项与离线保存、补全五类场景提示音、支持插件设置多语言，并为所有已安装详情页新增「检查更新」。',
    ],
  },
  {
    version: '0.1.20',
    date: '2026-12',
    itemsEn: [
      'Fixed rendering of inline and display LaTeX formulas, escaped pipes in Markdown tables, and scrolling in tall diagrams.',
      'You can now choose a model offered by the computer before sending the first message in a new Codex session.',
      'Aligned the composer with messages in split view and rounded the New Session button. Reasoning effort and device names now use the available width, and Chinese labels for Routines are consistent across the app.',
    ],
    itemsZh: [
      '修复行内和独立成行的 LaTeX 公式显示问题，修正 Markdown 表格中的转义竖线，并支持滚动查看长图表。',
      '新建 Codex 会话时，可在发送首条消息前选择电脑提供的模型。',
      '双栏模式下输入框与消息对齐，「新建会话」按钮改用圆角。思考强度和设备名称在空间充足时会完整显示，「定时任务」译名已统一。',
    ],
  },
  {
    version: '0.1.19',
    date: '2026-12',
    itemsEn: [
      'Added pluggable memory provider switching, per-layer routing, uninstall protection, and Bot source indicators.',
    ],
    itemsZh: [
      '新增可切换记忆后端、分层路由、卸载保护及 Bot 来源标识。',
    ],
  },
  {
    version: '0.1.18',
    date: '2026-12',
    itemsEn: [
      'Added support for combining the official relay with multiple self-hosted relays, priority failover, updated pairing links, and isolated credential storage.',
      'Added custom model provider bindings in the model picker, respecting per-agent settings that hide official models.',
      'Added online HarmonyOS update checks, persisted device name edits, and watched connected device lists only while visible.',
    ],
    itemsZh: [
      '支持官方中继和多个自建中继组合、优先级故障转移、新版配对链接与多自建凭据隔离存储。',
      '模型选择器支持展示已绑定的自定义模型服务商，并遵守按智能体隐藏官方模型的设置。',
      '支持在线检查 HarmonyOS 新版本、修复设备名称保存，并改为仅在查看设备列表时监听设备状态。',
    ],
  },
  {
    version: '0.1.17',
    date: '2026-12',
    itemsEn: [
      'Redesigned the Swarm panel with unified member lanes over a shared message board.',
      'Added ArkTS (.ets) language detection and decorator syntax highlighting.',
      'Added Yuyu Code theme package support, replaced unsupported content placeholders, and unified tablet and foldable layouts into a single sidebar.',
    ],
    itemsZh: [
      '重做 Swarm 面板，提供成员泳道与共享消息板统一视图。',
      '新增 ArkTS（.ets）文件识别与装饰器语法高亮支持。',
      '支持加载鱼鱼 Code 主题包、消除未支持内容占位，并统一平板与折叠屏单侧边栏布局。',
    ],
  },
  {
    version: '0.1.16',
    date: '2026-12',
    itemsEn: [
      'Added unlimited device quota support in account plan display and device limit checks.',
      'Fixed inherited boolean defaults on session configuration options.',
    ],
    itemsZh: [
      '账号套餐展示与设备数上限检查支持不限设备配额。',
      '修复会话布尔配置项未正确继承默认值的问题。',
    ],
  },
  {
    version: '0.1.15',
    date: '2026-12',
    itemsEn: [
      'Upgraded Home, block-based New Session, visual decision comparisons, the 13-tile Session Workbench, Swarm, monospace file editor, Bot profile and settings, and the 6-range Usage dashboard.',
      'Fixed floating bottom navigation dock height and request-bar clearance, added system notification setup and workspace controls, and shipped dynamic Themes, Model Providers, Managed SSH, and Sync management.',
      'Added adaptive wide and foldable split layouts with a localized navigation rail, slide-over sidebar drawer, and floating Workbench card.',
    ],
    itemsZh: [
      '全面升级首页、分块式新建会话、可视化方案对比、13 磁贴工作台、Swarm、等宽文件编辑器、Bot 资料与单页设置以及 6 档单行用量仪表盘。',
      '修复悬浮底栏高度与请求栏遮挡，补齐系统通知引导与工作区管理，新增动态主题库、模型服务商、托管 SSH 与同步管理。',
      '新增折叠屏与平板自适应分栏布局，支持中文导航轨、侧滑会话抽屉与悬浮工作台卡片。',
    ],
  },
  {
    version: '0.1.14',
    date: '2026-12',
    itemsEn: [
      'Remote connections pick steadier relay paths, back off from failing regions for a while, and keep busy requests alive longer.',
    ],
    itemsZh: [
      '远程连接会选更稳定的中继线路，连续出错的区域会暂时避开，请求进行中保活时间更长。',
    ],
  },
  {
    version: '0.1.13',
    date: '2026-12',
    itemsEn: [
      'Added remote file downloads, computer file browser, port tunnels, and Sync settings.',
      'Upgraded Bots with streamlined navigation, webhook authentication modes, MCP tool grants, and Bot work approvals.',
      'Added per-server terminal switches in Marketplace, browser OAuth sign-in, smoother space switching, and hardened connection close handling.',
    ],
    itemsZh: [
      '新增远端文件下载、电脑文件浏览、端口隧道与同步设置。',
      '升级 Bot 体验，支持新版导航、Webhook 多种认证方式、MCP 工具授权与 Bot 工作审批。',
      '市场新增按服务终端开关、浏览器 OAuth 登录并优化空间切换动效，同时加固了断连处理。',
    ],
  },
  {
    version: '0.1.12',
    date: '2026-12',
    itemsEn: [
      'Open the sub-session list from a session and start a child on the same computer, project, and branch by sending its first message.',
      'Updated subagent icons and fixed a home screen crash when the last pending request disappears.',
      'Page backgrounds now extend behind the bottom navigation bar.',
    ],
    itemsZh: [
      '从会话中打开子会话列表，发送第一条消息即可在同一台电脑、同一项目和分支上创建子会话。',
      '更新子智能体图标，并修复最后一条待处理请求消失时首页崩溃的问题。',
      '页面背景现在延伸至底部导航栏下方。',
    ],
  },
  {
    version: '0.1.11',
    date: '2026-12',
    itemsEn: [
      'Added the You account card and dedicated Account detail view with profile info, plan badge, credit and relay usage, and account management.',
      'Fixed floating bar and capsule sizing across project, top bar, and detail views so overlays no longer block headers or push actions off-screen.',
      'Stabilized live computer load updates and overflow menus, separated computer selection from the settings button, and improved button text contrast across the app.',
    ],
    itemsZh: [
      '新增「你」账号卡片与独立账号详情页，完整呈现个人资料、套餐徽章、额度与中继用量及账号管理入口。',
      '修复项目页、顶部导航栏与详情页的悬浮栏和胶囊尺寸异常，避免遮挡标题或挤出操作按钮。',
      '优化电脑列表实时负载刷新与更多菜单交互，拆分电脑选择器中的选中行与设置按钮点击区，并统一提升全应用实心按钮文字对比度。',
    ],
  },
  {
    version: '0.1.10',
    date: '2026-12',
    itemsEn: [
      'Rebuilt Marketplace with Discover and Installed spaces, unified item pages, OAuth/bundle/plugin install flows, Your Page, and a 3-step Publish wizard.',
      'Added Overview Inbox to answer permissions, questions, and plans in place with batch actions, "It just said" context, and destructive approval styling.',
      'Aligned inter-session and Yuyu Code input cards to the right edge and added Show Bots toggle, Agent detail shortcuts, and account-free self-hosted relay discovery.',
      'Fixed cross-region bare-IP official relay metadata, relay region sheet scrolling, and large attachment UTF-8 decoding.',
    ],
    itemsZh: [
      '全面重设计市场：全新「发现」与「已安装」双空间、统一详情页、OAuth/Bundle/插件安装流、创作者主页与三步发布向导。',
      '新增总览收件箱，支持就地处理授权、提问与计划、批量审批、「它刚才说」上下文及破坏性授权样式。',
      '跨会话与鱼鱼 Code 输入卡片统一靠右对齐，新增显示 Bot 开关、用量页直达智能体详情与免账号自建中继发现。',
      '修复跨区官方裸 IP 中继元数据识别、中继区域弹层滚动与大附件 UTF-8 解码问题。',
    ],
  },
  {
    version: '0.1.9',
    date: '2026-12',
    itemsEn: [
      'Updated the Usage token composition chart with a unified five-color palette in light and dark modes.',
      'Tap to copy account email in Agent detail with inline checkmark feedback and toast.',
    ],
    itemsZh: [
      '用量页 Token 构成图升级为统一五色配色方案（浅色与深色模式同步适配）。',
      '智能体详情页支持点击账号邮箱一键复制，提供勾号反馈与轻提示。',
    ],
  },
  {
    version: '0.1.8',
    date: '2026-12',
    itemsEn: [
      'Added Bots hub with 12 animated geometric monster avatars, unlimited default limits, and Managed SSH cards.',
      'Added three-space Marketplace, computer management suite, Git and file write actions, VT100 Terminal, and interactive Artifacts.',
      'Added computer-grouped Home projects, drag reorder, and Project list / Expandable tree switching.',
      'Added offline KaTeX inline math, GitHub Alerts, inline SVG rendering, unified app version display, and sign-out fixes.',
    ],
    itemsZh: [
      '新增 Bot 中心，提供 12 款几何小怪动态头像、默认无限制限额与托管 SSH 卡片。',
      '新增三空间市场、电脑管理套件、Git 与文件写操作、VT100 终端与可交互产物视图。',
      '首页支持按电脑分组项目、自定义拖拽排序，以及项目列表与展开树双模式切换。',
      '支持离线 KaTeX 行内公式、GitHub 提示块与行内 SVG 渲染，并修复应用版本号展示与退出登录确认。',
    ],
  },
  {
    version: '0.1.7',
    date: '2026-12',
    itemsEn: [
      'Added inline next-message suggestions with quick accept pill and per-computer toggle.',
      'Added floating plan capsule, waiting-elsewhere back badge, and per-turn file change summaries.',
      'Added Edit from here, Put back, agent handover, and queued message sending.',
      'Added device-local input settings, Used / Left plan-limit display, and 3×3 animated activity dots.',
    ],
    itemsZh: [
      '空输入框支持下一条消息建议快捷采纳胶囊，并可在电脑详情中开关。',
      '新增顶部悬浮计划胶囊、返回键等待角标与每轮改动摘要卡片。',
      '支持从任意消息重编回退、放回原处、智能体接手与排队发送。',
      '新增本机输入设置、套餐额度已用/剩余切换，并全面升级为 3×3 九点阵动效。',
    ],
  },
  {
    version: '0.1.6',
    date: '2026-12',
    itemsEn: [
      'Yuyu Code Bots multi-chat hub, channel pairing, and workspace browser.',
      'Dual-relay route preference and same-account host discovery approval.',
    ],
    itemsZh: [
      '支持鱼鱼 Code Bot 多对话总览、外部消息渠道配对与工作区文件查看。',
      '支持官方/自建双中继偏好设置与同账号设备连接审批。',
    ],
  },
  {
    version: '0.1.5',
    date: '2026-11',
    itemsEn: [
      'Session side chat, worktree inspection and removal, and model request inspector.',
      'Usage dashboard with plan-limit rings and per-agent breakdowns.',
    ],
    itemsZh: [
      '新增会话侧聊、工作树检查与清理、模型请求详情查看。',
      '新增用量看板、套餐额度环与各智能体统计。',
    ],
  },
];

const YUYU_GITHUB_URL: string = YUYU_REPOSITORY_URL;
const YUYU_GITHUB_ISSUES_URL: string = `${YUYU_REPOSITORY_URL}/issues`;
const YUYU_GITHUB_RELEASES_URL: string = HARMONY_GITHUB_RELEASES_URL;

interface LicenseEntry {
  name: string;
  license: string;
  url?: string;
}

type StoragePart = 'sessions' | 'artifacts' | 'icons';

interface StorageSizes {
  sessions: number;
  artifacts: number;
  icons: number;
}

// Kettu for iOS Palette.series: a breakdown's parts, the same in both modes.
interface StorageColors {
  sessions: string;
  artifacts: string;
  icons: string;
}

const STORAGE_COLORS: StorageColors = {
  sessions: '#2F6BFF',
  artifacts: '#14B8A6',
  icons: '#F59E0B',
};

@Component
export struct SettingsPage {
  @StorageProp(VOLCENGINE_SELECTED) cloudVoice: boolean = false;
  @StorageLink(ACCOUNT_STATE_KEY) account: AccountViewState = initialAccountState();
  @StorageLink(INSTANCE_STATE_KEY) instanceState: InstanceViewSnapshot = emptyInstanceSnapshot();
  @StorageLink(SYSTEM_FONT_SCALE_KEY) @Watch('placeSlider') systemFontScale: number = 1;
  @StorageLink(RELAY_REGION_STATE_KEY) relaySnapshot: RelayRegionSnapshot = emptyRelaySnapshot();
  @StorageLink(SECURITY_LOCK_STATE_KEY) security: SecurityLockSnapshot = emptySecuritySnapshot();
  @StorageLink(APP_UPDATE_STATE_KEY) appUpdate: HarmonyUpdateSnapshot = emptyHarmonyUpdateSnapshot(getAppVersionName());
  @StorageLink(THEME_REVISION_KEY) themeRev: number = 0;
  @StorageLink(THEME_SELECTED_ID_KEY) selectedThemeId: string = KETTU_THEME_BUILTIN_ID;
  @StorageLink(THEME_SELECTED_NAME_KEY) selectedThemeName: string = '';
  @StorageLink(THEME_PINNED_MODE_KEY) themePinnedMode: string = '';
  @StorageLink(THEME_BROKEN_NAME_KEY) themeBrokenName: string = '';
  @StorageProp(BOTTOM_INSET_KEY) bottomInset: number = 0;
  @ObjectLink store: AppStore;
  @Prop palette: ThemePalette;
  @Prop isDark: boolean = false;
  @Prop strings: YuyuStrings;
  onBack: () => void = () => {};
  onSelectSubPage?: () => void;
  reportRoute: () => ReportRoute | undefined = () => undefined;
  onOpenHosts: () => void = () => {};
  onOpenHost: (hostId: string) => void = () => {};
  onAddComputer: () => void = () => {};
  onOpenHome: () => void = () => {};
  onOpenUpdates: () => void = () => {};
  onOpenBots?: () => void;
  onOpenWorkflows?: () => void;
  onOpenMarketplace?: (space: MarketplaceSpace, category: MarketplaceCategory) => void;
  @Link @Watch('onSubPageChanged') subPage: YouSubPage;
  // The pages under the one that shows; back walks up it.
  @Link trail: YouSubPage[];
  // The computer whose notifications page shows.
  @Link notifHostId: string;
  scroll: SettingsScroll<YouSubPage> = new SettingsScroll<YouSubPage>();
  @Prop splitRole: 'full' | 'sidebar' | 'detail' = 'full';
  @State editingDeviceName: boolean = false;
  @State showingLicenses: boolean = false;
  @State showingNotices: boolean = false;
  @State starred: boolean = false;
  @State storageSizes: StorageSizes = { sessions: -1, artifacts: -1, icons: -1 };
  @State storageClearing: string = '';
  // The text size slider thumb while it is dragged or waiting to be applied on release (iOS does
  // the same: the whole interface redraws at a new size, so it waits for the drag to end).
  @State sliderPos: number = 2;
  // Pull-to-refresh state of the Connection sub page's speed test.
  @State refreshingConnection: boolean = false;
  // Measured vp width of a color mode preview, for the System one's diagonal clip path.
  @State previewWidth: number = 0;
  @State installedThemes: InstalledTheme[] = [];
  @State readingFont: ReadingFontChoice = 'system';
  @State selectedAppIconId: string = 'classic-light';
  @State expandedFaqId: string = 'offline';
  @State diagCopied: boolean = false;
  @State reinstallingBrokenTheme: boolean = false;
  @StorageLink(INSTANCE_VERIFY_TARGET_KEY) verifyTarget: InstanceVerifyTarget = emptyInstanceVerifyTarget();

  private readonly scrollers: Map<YouSubPage, Scroller> = new Map();

  /** The slider stands at the size the app shows, also when the system's changes while the page is open. */
  placeSlider(): void {
    this.sliderPos = this.store.textSizeFollowsSystem ?
      systemScaleStepIndex(this.systemFontScale) : this.store.textSizeIndex;
  }

  aboutToAppear(): void {
    themeStore.initialize();
    this.installedThemes = themeStore.installed.slice();
    this.readingFont = normalizeReadingFontChoice(loadStoredStringPref(APPEARANCE_KEY_READING_FONT, 'system'));
    this.selectedAppIconId = loadStoredStringPref(APPEARANCE_KEY_APP_ICON, 'classic-light') || 'classic-light';
    void themeStore.refresh(this.store).then((): void => {
      this.installedThemes = themeStore.installed.slice();
    }).catch((): void => {});
    void refreshAccount(this.isZh() ? 'zh-CN' : 'en');
    this.measureStorage();
    this.placeSlider();
    if (this.effectiveSubPage() === 'about' && this.instanceState.policy.allowPublicUpdateCheck) {
      void appUpdateStore.checkForUpdates(false, true);
    }
  }

  onSubPageChanged(): void {
    if (this.effectiveSubPage() !== 'connection' && this.refreshingConnection) {
      this.refreshingConnection = false;
    }
    if (this.effectiveSubPage() === 'about' && this.instanceState.policy.allowPublicUpdateCheck) {
      void appUpdateStore.checkForUpdates(false, true);
    }
  }

  private isProtectedSubPage(): boolean {
    return this.subPage === 'account' || this.subPage === 'security' || this.subPage === 'voice' ||
      this.subPage === 'server' || this.subPage === 'certVerify';
  }

  private surfacePalette(): ThemePalette {
    return this.isProtectedSubPage() ? resolveProtectedPalette(this.isDark) : this.livePalette();
  }

  private livePalette(): ThemePalette {
    if (this.themeRev >= 0) {
      return resolvePalette(this.isDark);
    }
    return this.palette;
  }

  private selectedIconOption(): AppIconOption {
    for (let i = 0; i < APP_ICON_CATALOG.length; i++) {
      if (APP_ICON_CATALOG[i].id === this.selectedAppIconId) return APP_ICON_CATALOG[i];
    }
    return APP_ICON_CATALOG[0];
  }

  private selectReadingFont(choice: ReadingFontChoice): void {
    this.readingFont = choice;
    setActiveReadingFont(choice);
    writeAppearancePref(APPEARANCE_KEY_READING_FONT, choice);
  }

  private selectAppIcon(icon: AppIconOption): void {
    this.selectedAppIconId = icon.id;
    writeAppearancePref(APPEARANCE_KEY_APP_ICON, icon.id);
    this.toast(this.isZh() ? icon.nameZh : icon.nameEn);
  }

  private isZh(): boolean {
    return this.strings.youTitle === '你';
  }

  private effectiveSubPage(): YouSubPage {
    if (this.splitRole === 'sidebar') {
      return 'none';
    }
    if (this.splitRole === 'detail' && this.subPage === 'none') {
      return 'account';
    }
    return this.subPage;
  }

  private title(): string {
    const active = this.effectiveSubPage();
    if (active === 'account') {
      return this.strings.accountTitle;
    }
    if (active === 'server') {
      return yuyuInstanceCopy(this.strings.language).serverSwitcherTitle;
    }
    if (active === 'certVerify') {
      return yuyuInstanceCopy(this.strings.language).addServerPageTitle;
    }
    if (active === 'appearance') {
      return this.strings.settingsAppearance;
    }
    if (active === 'language') {
      return this.strings.settingsLanguage;
    }
    if (active === 'about') {
      return this.strings.aboutTitle;
    }
    if (active === 'storage') {
      return this.strings.youStorage;
    }
    if (active === 'help') {
      return this.strings.helpTitle;
    }
    if (active === 'connection') {
      return this.strings.youConnection;
    }
    if (active === 'security') {
      return this.strings.youSecurity;
    }
    if (active === 'voice') return voiceText(this.strings.language).title;
    if (active === 'input') {
      return this.strings.youInput;
    }
    if (active === 'whatsNew') {
      return this.strings.youWhatsNew;
    }
    if (IOS_PARITY_UI && active === 'notificationSounds') return searchWords(this.strings.language).alertSounds;
    if (IOS_PARITY_UI && active === 'licenses') return searchWords(this.strings.language).licenses;
    if (active === 'notifications') {
      return providersThemesStrings(this.strings.language).youNotificationsTitle;
    }
    if (active === 'themeLibrary') {
      return providersThemesStrings(this.strings.language).themeLibraryTitle;
    }
    if (active === 'appIcon') {
      return providersThemesStrings(this.strings.language).appIconTitle;
    }
    if (active === 'report') {
      return providersThemesStrings(this.strings.language).reportProblemRow;
    }
    return this.strings.youTitle;
  }

  private async handleStarTap(): Promise<void> {
    if (this.store.starBusy) return;
    const hostStarred = await this.store.starViaHost();
    if (hostStarred) {
      this.starred = true;
      showAppToast(this.strings.starThanks, 'star-filled');
      return;
    }
    this.starred = true;
    this.store.markStarOpened();
    this.openExternal(YUYU_GITHUB_URL);
  }

  private toast(message: string): void {
    try {
      this.getUIContext().getPromptAction().showToast({ message: message });
    } catch (e) {
      // A toast that cannot show is not worth surfacing.
    }
  }

  private comingSoon(): void {
    this.toast(this.isZh() ? '鸿蒙版暂未支持' : 'Not available on HarmonyOS yet');
  }

  private openExternal(url: string): void {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext | undefined;
    openGuardedExternalLink(ctx, url, this.strings.language);
  }

  private resolvedVerifyOrigin(): string {
    if (this.verifyTarget.origin.length > 0) {
      return this.verifyTarget.origin;
    }
    if (this.instanceState.policy.isPrivateInstance &&
      (this.instanceState.certAlert !== null || this.instanceState.policy.policyBlocked)) {
      return this.instanceState.certAlert?.origin ?? this.instanceState.activeInstance.origin;
    }
    return '';
  }

  private resolvedVerifyAutoProbe(): boolean {
    if (this.verifyTarget.origin.length > 0) {
      return this.verifyTarget.autoProbe;
    }
    return this.resolvedVerifyOrigin().length > 0;
  }

  private resolvedVerifyIsReverify(): boolean {
    if (this.verifyTarget.origin.length > 0) {
      return this.verifyTarget.isReverify;
    }
    return this.resolvedVerifyOrigin().length > 0;
  }

  // The factory model name, the fallback shown in the field and to paired computers.
  private defaultDeviceName(): string {
    return this.store.defaultDeviceName();
  }

  private async triggerManualUpdateCheck(): Promise<void> {
    const next = await appUpdateStore.checkForUpdates(true, true);
    if (next.status === 'upToDate') {
      this.toast(this.strings.aboutUpToDate);
    }
  }

  private availableReleaseVersion(): string {
    return this.appUpdate.release !== null ? this.appUpdate.release.version : '';
  }

  private availableReleaseDownloadUrl(): string {
    return this.appUpdate.release !== null ? this.appUpdate.release.downloadUrl : '';
  }

  private availableReleaseUrl(): string {
    if (this.appUpdate.release !== null && this.appUpdate.release.releaseUrl.length > 0) {
      return this.appUpdate.release.releaseUrl;
    }
    return YUYU_GITHUB_RELEASES_URL;
  }

  private availableReleaseHighlights(): string[] {
    if (this.appUpdate.release === null) {
      return [];
    }
    return extractReleaseSummary(this.appUpdate.release.notes, this.isZh(), 3);
  }

  private updateErrorMessage(): string {
    if (this.appUpdate.errorKind === 'rateLimited') {
      return this.strings.aboutUpdateFailedRateLimited;
    }
    if (this.appUpdate.errorKind === 'invalidResponse') {
      return this.strings.aboutUpdateFailedInvalid;
    }
    if (this.appUpdate.errorKind === 'http' && this.appUpdate.errorDetail.length > 0) {
      return this.strings.aboutUpdateFailedHttp.replace('%s', this.appUpdate.errorDetail);
    }
    return this.strings.aboutUpdateFailedNetwork;
  }

  private themeLabel(pref: ThemePreference): string {
    if (pref === 'light') {
      return this.strings.themeLight;
    }
    if (pref === 'dark') {
      return this.strings.themeDark;
    }
    return this.strings.themeSystem;
  }

  private languageLabel(pref: LanguagePreference): string {
    if (pref === 'zh-CN') {
      return '简体中文';
    }
    if (pref === 'en') {
      return 'English';
    }
    return this.strings.languageSystem;
  }

  private appearanceKey(): string {
    if (this.store.themePreference === 'light') {
      return 'light';
    }
    if (this.store.themePreference === 'dark') {
      return 'dark';
    }
    return 'system';
  }

  private abi(): string {
    const list = deviceInfo.abiList;
    if (list === undefined || list.length === 0) {
      return 'unknown';
    }
    return list.split(',')[0].trim();
  }

  private resolvedSelectedThemeName(): string {
    if (this.selectedThemeId === KETTU_THEME_BUILTIN_ID) {
      return providersThemesStrings(this.strings.language).themeBuiltinName;
    }
    return this.selectedThemeName.length > 0
      ? this.selectedThemeName
      : providersThemesStrings(this.strings.language).themeBuiltinName;
  }

  // Android AboutSettingsSubScreen buildDiagnosticsSummary: version & device facts, never secrets.
  private diagnosticsSummary(): string {
    const lines: string[] = [];
    lines.push(`Yuyu Code for HarmonyOS v${getAppVersionName()} (${getAppVersionCode()})`);
    lines.push(`Device: ${deviceInfo.manufacture} ${deviceInfo.productModel}`);
    lines.push(`OS: ${deviceInfo.osFullName} (API ${deviceInfo.sdkApiVersion})`);
    lines.push(`ABI: ${this.abi()}`);
    lines.push(`Language: ${this.store.languagePreference} | Appearance: ${this.appearanceKey()}`);
    lines.push(`Theme: ${this.resolvedSelectedThemeName()} (${this.selectedThemeId}) | Reading font: ${this.readingFont}`);
    lines.push(`Local mode: ${this.account.status !== 'signedIn'} | Relay enabled: ${this.relaySnapshot.relayOn}`);
    lines.push(`Signed in: ${this.account.status === 'signedIn'}`);
    lines.push(`Paired computers: ${this.store.hosts.length}`);
    return lines.join('\n');
  }

  private copyDiagnostics(): void {
    try {
      const board = pasteboard.getSystemPasteboard();
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, this.diagnosticsSummary());
      board.setData(data).then(() => {
        this.diagCopied = true;
        this.toast(this.strings.actionCopied);
        setTimeout(() => { this.diagCopied = false; }, 1600);
      }).catch(() => {});
    } catch (e) {
      // Clipboard unavailable; nothing to copy.
    }
  }

  /** Opens another page of You over the one that shows; beside the list, the list's own rows start over. */
  private openSub(next: YouSubPage): void {
    const beside = this.splitRole === 'sidebar';
    if (beside && this.onSelectSubPage !== undefined) {
      this.onSelectSubPage();
    }
    this.trail = settingsForward<YouSubPage>(beside ? [] : this.trail, beside ? 'none' : this.subPage);
    this.scroll.opened(next);
    this.subPage = next;
  }

  /** To the page this one was opened from; false when that is outside You. Index does the same for the system back. */
  private stepBack(): boolean {
    const place = settingsBack<YouSubPage>(this.trail, this.splitRole === 'detail',
      IOS_PARITY_UI ? 'none' : undefined);
    if (place === undefined) return false;
    this.trail = place.trail;
    this.subPage = place.page;
    return true;
  }

  private goBack(): void {
    if (this.splitRole === 'sidebar' || !this.stepBack()) this.onBack();
  }

  /** The arrow of a page that fills the detail side: beside the list it was opened from, it only closes that page. */
  private closeSub(): void {
    if (this.stepBack()) return;
    if (this.splitRole === 'detail' && this.trail.length > 0) {
      this.trail = [];
      this.subPage = 'none';
    } else {
      this.onBack();
    }
  }

  private showDetailBackButton(): boolean {
    return this.splitRole !== 'detail' ||
      settingsBack<YouSubPage>(this.trail, true, IOS_PARITY_UI ? 'none' : undefined) !== undefined;
  }

  private scrollerOf(page: YouSubPage): Scroller {
    const known = this.scrollers.get(page);
    if (known !== undefined) return known;
    const scroller = new Scroller();
    this.scrollers.set(page, scroller);
    return scroller;
  }

  build() {
    if (TEAM_INSTANCES && this.splitRole !== 'sidebar' && this.effectiveSubPage() === 'certVerify') {
      InstanceCertVerifyPage({
        store: this.store,
        isDark: this.isDark,
        strings: this.strings,
        initialOrigin: this.resolvedVerifyOrigin(),
        autoProbe: this.resolvedVerifyAutoProbe(),
        isReverify: this.resolvedVerifyIsReverify(),
        onBack: (): void => {
          this.closeSub();
        },
        onOpenUpdates: (): void => this.onOpenUpdates(),
        onFinished: (end: InstanceFlowEnd): void => {
          if (end === 'later') {
            this.closeSub();
          } else {
            this.trail = [];
            this.subPage = 'none';
            this.onOpenHome();
          }
        },
      });
    } else if (this.splitRole !== 'sidebar' && this.effectiveSubPage() === 'themeLibrary') {
      ThemeLibraryPage({
        store: this.store,
        palette: this.livePalette(),
        lang: this.strings.language,
        isDark: this.isDark,
        textScaleIndex: this.store.textSizeIndex,
        onBack: (): void => {
          this.installedThemes = themeStore.installed.slice();
          this.closeSub();
        },
        onThemeChanged: (): void => {
          this.installedThemes = themeStore.installed.slice();
        },
      });
    } else if (this.splitRole !== 'sidebar' && this.effectiveSubPage() === 'report') {
      HostReportPage({
        reportRoute: this.reportRoute,
        store: this.store,
        hostId: '',
        palette: this.livePalette(),
        isDark: this.isDark,
        strings: this.strings,
        onBack: (): void => this.closeSub(),
      });
    } else if (this.splitRole !== 'sidebar' && this.effectiveSubPage() === 'hostNotifications') {
      HostNotificationsSettingsPage({
        store: this.store,
        hostId: this.notifHostId,
        palette: this.livePalette(),
        isDark: this.isDark,
        strings: this.strings,
        onBack: (): void => this.closeSub(),
      });
    } else {
    Stack() {
      Column() {
        PageTitleBar({
          title: this.title(),
          backLabel: this.splitRole === 'sidebar'
            ? (this.isZh() ? '首页' : 'Home')
            : this.strings.back,
          palette: this.surfacePalette(),
          isDark: this.isDark,
          textStep: this.store.textSizeIndex,
          showBackButton: this.showDetailBackButton(),
          registerSystemBack: this.splitRole !== 'sidebar',
          onBack: () => this.goBack(),
        });
        if (this.effectiveSubPage() === 'account') {
          AccountPage({
            store: this.store,
            palette: resolveProtectedPalette(this.isDark),
            isDark: this.isDark,
            strings: this.strings,
            onDismiss: (): void => {
              if (this.subPage === 'account') {
                this.closeSub();
              }
            },
            onOpenVerifyCert: (origin: string, isReverify: boolean): void => {
              setInstanceVerifyTarget(origin, true, isReverify);
              this.openSub('certVerify');
            },
          });
        } else if (TEAM_INSTANCES && this.effectiveSubPage() === 'server') {
          InstanceServerPage({
            store: this.store,
            isDark: this.isDark,
            strings: this.strings,
            onOpenAddServer: (): void => {
              setInstanceVerifyTarget('', false, false);
              this.openSub('certVerify');
            },
            onOpenVerifyCert: (origin: string, isReverify: boolean): void => {
              setInstanceVerifyTarget(origin, true, isReverify);
              this.openSub('certVerify');
            },
            onSwitched: (): void => {
              this.trail = [];
              this.subPage = 'none';
              this.onOpenHome();
            },
          });
        } else if (this.effectiveSubPage() === 'connection') {
          // The connection page pulls to refresh, which runs a full speed test.
          Refresh({ refreshing: $$this.refreshingConnection }) {
            Scroll() {
              Column({ space: 20 }) {
                this.ConnectionContent();
              }
              .width('100%')
              .constraintSize({ maxWidth: 760 })
              .padding({ left: 16, right: 16, top: 14, bottom: 36 + this.bottomInset });
            }
            .layoutWeight(1)
            .width('100%')
            .align(Alignment.Top)
            .scrollBar(BarState.Off)
            .edgeEffect(EdgeEffect.Spring);
          }
          .layoutWeight(1)
          .width('100%')
          .onRefreshing(() => {
            void relayRegions.measureAll().finally((): void => {
              this.refreshingConnection = false;
            });
          });
        } else {
          // Each page scrolls on its own: one shared by them all would open the next where the last was left.
          ForEach([this.effectiveSubPage()], (page: YouSubPage) => {
            Scroll(this.scrollerOf(page)) {
              Column({ space: 20 }) {
                if (page === 'appearance') {
                  this.AppearanceContent();
                } else if (page === 'language') {
                  this.LanguageContent();
                } else if (page === 'about') {
                  this.AboutContent();
                } else if (page === 'storage') {
                  this.StorageContent();
                } else if (page === 'help') {
                  this.HelpContent();
                } else if (page === 'security') {
                  this.SecurityContent();
                } else if (page === 'voice') {
                  if (!this.security.locked) {
                    VoiceSettings({
                      isDark: this.isDark,
                      palette: this.surfacePalette(), language: this.strings.language, textSizeIndex: this.store.textSizeIndex,
                    });
                  }
                } else if (page === 'input') {
                  this.InputContent();
                } else if (page === 'whatsNew') {
                  this.WhatsNewContent();
                } else if (IOS_PARITY_UI && page === 'licenses') {
                  this.LicenseList();
                  this.TrademarkNote();
                } else if (IOS_PARITY_UI && page === 'notificationSounds') {
                  if (!this.security.locked) {
                    Column() {
                      this.SoundPreferences();
                    }
                    .width('100%');
                  }
                } else if (page === 'notifications') {
                  this.NotificationsContent();
                } else if (page === 'appIcon') {
                  this.AppIconCatalogContent();
                } else {
                  this.YouContent();
                }
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 14, bottom: 36 + this.bottomInset });
            }
            .layoutWeight(1)
            .width('100%')
            .align(Alignment.Top)
            .scrollBar(BarState.Off)
            .edgeEffect(EdgeEffect.Spring)
            .initialOffset({ xOffset: 0, yOffset: this.scroll.offsetOf(page) })
            .onDidScroll((): void => this.scroll.moved(page, this.scrollerOf(page).currentOffset().yOffset));
          }, (page: YouSubPage): string => page);
        }
      }
      .width('100%')
      .height('100%');

      if (this.editingDeviceName) {
        DeviceNameDialog({ store: this.store, palette: this.palette, strings: this.strings,
          onClose: (): void => { this.editingDeviceName = false; },
          onSaved: (): void => this.toast(this.strings.deviceNameUpdated) });
      }
      if (this.showingLicenses) {
        this.LicensesDialog();
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.surfacePalette().desk);
    }
  }

  @Builder
  private YouContent() {
    Column({ space: 12 }) {
      this.SignInCard();
      if (!this.instanceState.policy.isPrivateInstance && !this.store.starDismissed && !this.store.isStarred()) {
        this.StarCard();
      }
    }
    .width('100%');

    // Server switcher entry (behind TEAM_INSTANCES default-off feature flag until team rollout)
    if (TEAM_INSTANCES) {
      Column() {
        Column() {
          SettingsCardRow({
            icon: this.instanceState.certAlert !== null
              ? 'alert'
              : (this.instanceState.activeId === OFFICIAL_INSTANCE_ID ? 'globe' : 'shield-check'),
            title: yuyuInstanceCopy(this.strings.language).serverSectionTitle,
            value: this.instanceState.certAlert !== null
              ? yuyuInstanceCopy(this.strings.language).statusCertChanged
              : (this.instanceState.activeId === OFFICIAL_INSTANCE_ID
                ? yuyuInstanceCopy(this.strings.language).serverOfficialShort
                : this.instanceState.activeInstance.name),
            palette: this.livePalette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => {
              this.openSub('server');
            },
          });
        }
        .groupCard();
      }
      .width('100%');
    }

    // Computers
    Column() {
      SettingsGroupHeader({
        text: this.strings.youComputers,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
          this.ComputersRows();
      }
      .groupCard();
    }
    .width('100%');

    // Workspace tools: Bots & Workflows
    if (this.onOpenBots !== undefined || this.onOpenWorkflows !== undefined) {
      Column() {
        Column() {
          if (this.onOpenBots !== undefined) {
            SettingsCardRow({
              icon: 'bot',
              title: this.strings.tabBots,
              value: this.store.bots.length > 0 ? `${this.store.bots.length}` : '',
              palette: this.livePalette(),
              textSizeIndex: this.store.textSizeIndex,
              onTap: (): void => { if (this.onOpenBots !== undefined) this.onOpenBots(); },
            });
            if (this.onOpenWorkflows !== undefined) {
              this.RowDivider();
            }
          }
          if (this.onOpenWorkflows !== undefined) {
            SettingsCardRow({
              icon: 'flowchart',
              title: this.strings.youWorkflows,
              value: this.store.workflows.length > 0 ? `${this.store.workflows.length}` : '',
              palette: this.livePalette(),
              textSizeIndex: this.store.textSizeIndex,
              onTap: (): void => { if (this.onOpenWorkflows !== undefined) this.onOpenWorkflows(); },
            });
          }
        }
        .groupCard();
      }
      .width('100%');
    }

    // This device
    Column() {
      SettingsGroupHeader({
        text: this.strings.youThisDevice,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
          this.DeviceRows();
      }
      .groupCard();
    }
    .width('100%');

    // Connection
    Column() {
      SettingsGroupHeader({
        text: this.strings.youConnection,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
        SettingsCardRow({
          icon: 'relay',
          title: this.strings.youRelay,
          value: ConnectionSettings.summaryOf(this.account, this.relaySnapshot, this.store.hosts, this.strings),
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.openSub('connection');
          },
        });
      }
      .groupCard();
    }
    .width('100%');

    // About & Support
    Column() {
      SettingsGroupHeader({
        text: this.strings.youAboutSupport,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
        SettingsCardRow({
          icon: 'help',
          title: this.strings.youHelp,
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.openSub('help');
          },
        });
        this.RowDivider();
        SettingsCardRow({
          icon: 'bug',
          title: providersThemesStrings(this.strings.language).reportProblemRow,
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.openSub('report');
          },
        });
        this.RowDivider();
        SettingsCardRow({
          icon: 'sparkles',
          title: this.strings.youWhatsNew,
          value: getAppVersionName(),
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.openSub('whatsNew');
          },
        });
        this.RowDivider();
        SettingsCardRow({
          icon: 'info',
          title: this.strings.youAbout,
          value: getAppVersionName(),
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.openSub('about');
          },
        });
      }
      .groupCard();
    }
    .width('100%');

    if (this.account.status === 'signedIn') {
      Column() {
        Row() {
          Text(this.strings.accountSignOut)
            .fontSize(scaledFont(16, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.dangerStrong)
            .textAlign(TextAlign.Center)
            .width('100%');
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 14, bottom: 14 })
        .stateStyles({
          pressed: {
            .backgroundColor(this.palette.hover)
          },
          normal: {
            .backgroundColor(Color.Transparent)
          },
        })
        .onClick(() => {
          void confirmAccountSignOut(this.getUIContext(), this.isZh()).catch(() => {
            this.toast(this.isZh() ? '无法弹出退出确认框，请重试' : 'Could not open sign-out confirmation');
          });
        });
      }
      .groupCard();
    }
  }

  @Builder
  private ComputersRows() {
    ForEach(this.store.hosts, (host: HostSummary) => {
      Row({ space: 12 }) {
        Stack() {
          HostIcon({
            platform: host.platform,
            iconSize: 20,
            tint: host.connection === 'offline' ? this.livePalette().ink3 : this.livePalette().ink,
          });
        }
        .width(24);
        Text(host.name)
          .fontSize(scaledFont(16, this.store.textSizeIndex))
          .fontColor(this.livePalette().ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1);
        Text(host.connection === 'offline' ? this.strings.connectionOffline
          : host.connection === 'relay' ? this.strings.youRelay : providersThemesStrings(this.strings.language).localNetworkLabel)
          .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(host.connection === 'offline' ? this.livePalette().ink3 : this.livePalette().success)
          .padding({ left: 8, right: 8, top: 2.5, bottom: 2.5 })
          .backgroundColor(host.connection === 'offline' ? this.livePalette().subtle : this.livePalette().successTint)
          .borderRadius(999)
          .maxLines(1);
        YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.livePalette().faint });
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 13, bottom: 13 })
      .onClick(() => {
        this.onOpenHost(host.id);
      });
      this.RowDivider();
    }, (host: HostSummary) => host.id);

    if (this.store.hosts.length > 0) {
      SettingsCardRow({
        icon: 'computer',
        title: this.strings.allComputers,
        value: `${this.store.hosts.length}`,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => {
          this.onOpenHosts();
        },
      });
      this.RowDivider();
    }

    Row({ space: 12 }) {
      Stack() {
        YuyuIcon({ icon: 'plus', iconSize: 20, tint: this.palette.control });
      }
      .width(24);
      Text(this.strings.youAddComputer)
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .fontColor(this.palette.control)
        .layoutWeight(1);
      YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.faint });
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 })
    .onClick(() => {
      this.onAddComputer();
    });
  }

  @Builder
  private DeviceRows() {
    SettingsCardRow({
      icon: 'phone',
      title: this.strings.youName,
      expandValue: true,
      value: resolveEffectiveDeviceName(this.store.chosenDeviceName, this.defaultDeviceName()),
      palette: this.livePalette(),
      textSizeIndex: this.store.textSizeIndex,
      onTap: (): void => {
        this.editingDeviceName = true;
      },
    });
    this.RowDivider();
    SettingsCardRow({
      icon: 'bell',
      title: this.strings.youNotifications,
      value: this.store.hosts.length > 0 ? `${this.store.hosts.length}` : '',
      palette: this.livePalette(),
      textSizeIndex: this.store.textSizeIndex,
      onTap: (): void => {
        this.openSub('notifications');
      },
    });
    this.RowDivider();
    SettingsCardRow({
      icon: 'appearance',
      title: this.strings.settingsAppearance,
      value: this.themeLabel(this.store.themePreference),
      palette: this.livePalette(),
      textSizeIndex: this.store.textSizeIndex,
      onTap: (): void => {
        this.openSub('appearance');
      },
    });
    this.RowDivider();
    SettingsCardRow({
      icon: 'keyboard',
      title: this.strings.youInput,
      value: this.store.runningSendMode === 'steer' ? this.strings.inputModeSteer : this.strings.inputModeQueue,
      palette: this.livePalette(),
      textSizeIndex: this.store.textSizeIndex,
      onTap: (): void => {
        this.openSub('input');
      },
    });
    this.RowDivider();
    SettingsCardRow({
      icon: 'mic',
      title: voiceText(this.strings.language).title,
      value: this.cloudVoice ? voiceText(this.strings.language).cloud : voiceText(this.strings.language).system,
      onTap: (): void => this.openSub('voice'),
      palette: this.livePalette(),
      textSizeIndex: this.store.textSizeIndex,
    });
    this.RowDivider();
    this.AppIconRow();
    this.RowDivider();
    SettingsCardRow({
      icon: 'language',
      title: this.strings.settingsLanguage,
      value: this.languageLabel(this.store.languagePreference),
      palette: this.livePalette(),
      textSizeIndex: this.store.textSizeIndex,
      onTap: (): void => {
        this.openSub('language');
      },
    });
    this.RowDivider();
    SettingsCardRow({
      icon: 'lock',
      title: this.strings.youSecurity,
      value: this.security.readFailed ? yuyuSecurityText(this.strings.language).statusUnknown :
        this.security.enabled ? this.strings.youOn : this.strings.youOff,
      palette: this.livePalette(),
      textSizeIndex: this.store.textSizeIndex,
      onTap: (): void => {
        this.openSub('security');
      },
    });
    this.RowDivider();
    SettingsCardRow({
      icon: 'database',
      title: this.strings.youStorage,
      value: formatBytes(this.storageTotal()),
      palette: this.livePalette(),
      textSizeIndex: this.store.textSizeIndex,
      onTap: (): void => {
        void this.measureStorage();
        this.openSub('storage');
      },
    });
  }

  // ============================================================================
  // Storage sub page (Kettu for iOS StorageView): what this device keeps as one figure and a bar
  // by use, then a row per use with its size and Clear. -1 is "not measured yet".
  // ============================================================================

  private async measureStorage(): Promise<void> {
    const pictures = await deviceCache()?.pictures?.size() ?? 0;
    // Debounced writes still waiting would land after the scan; flush first so sizes are current.
    await deviceCache()?.flushAsync();
    this.storageSizes = {
      sessions: deviceCache()?.size() ?? 0,
      artifacts: folderSize(artifactCacheRoot()) + pictures,
      icons: folderSize(linkIconCacheRoot()) + folderSize(accountAvatarCacheRoot()) + folderSize(botAvatarCacheRoot()),
    };
  }

  private storageTotal(): number {
    let total = 0;
    if (this.storageSizes.sessions > 0) total += this.storageSizes.sessions;
    if (this.storageSizes.artifacts > 0) total += this.storageSizes.artifacts;
    if (this.storageSizes.icons > 0) total += this.storageSizes.icons;
    return total;
  }

  private storagePartSize(part: StoragePart): number {
    return part === 'sessions' ? this.storageSizes.sessions : part === 'artifacts' ? this.storageSizes.artifacts :
      this.storageSizes.icons;
  }

  private storageColor(part: StoragePart): string {
    return part === 'sessions' ? STORAGE_COLORS.sessions : part === 'artifacts' ? STORAGE_COLORS.artifacts :
      STORAGE_COLORS.icons;
  }

  private storagePercent(part: StoragePart): string {
    const total = this.storageTotal();
    const size = this.storagePartSize(part);
    return `${Math.max(2, size * 100 / Math.max(total, 1))}%`;
  }

  private async clearStoragePart(part: StoragePart): Promise<void> {
    if (this.storageClearing.length > 0 || this.storagePartSize(part) <= 0) return;
    this.storageClearing = part;
    try {
      if (part === 'sessions') {
        deviceCache()?.removeAll();
        // The app saves again as it reads from the computers, as on iOS.
        this.store.resaveCache();
        await deviceCache()?.flushAsync();
      } else if (part === 'artifacts') {
        removeFolder(artifactCacheRoot());
        await deviceCache()?.pictures?.clearAll();
      } else {
        removeFolder(linkIconCacheRoot());
        await Promise.all([accountAvatarStore.clearCache(), botAvatarImageStore.clearCache()]);
      }
    } catch {
      this.toast(this.strings.storageClearFailed);
    } finally {
      await this.measureStorage();
      this.storageClearing = '';
    }
  }

  @Builder
  private StorageContent() {
    // One figure and a bar by use, as iOS StorageView's first section.
    Column({ space: 10 }) {
      Row({ space: 6 }) {
        Text(formatBytes(this.storageTotal()))
          .fontSize(scaledFont(22, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .fontFamily(MONO_FONT_FAMILY);
        Text(this.strings.storageKeptOnDevice)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .padding({ top: 4 });
      }
      .width('100%')
      .alignItems(VerticalAlign.Bottom);

      Stack({ alignContent: Alignment.Start }) {
        Row()
          .width('100%')
          .height(10)
          .borderRadius(5)
          .backgroundColor(this.palette.ringTrack);
        Row({ space: 2 }) {
          if (this.storageSizes.sessions > 0) {
            this.StorageBarSegment('sessions');
          }
          if (this.storageSizes.artifacts > 0) {
            this.StorageBarSegment('artifacts');
          }
          if (this.storageSizes.icons > 0) {
            this.StorageBarSegment('icons');
          }
        }
        .width('100%')
        .clip(true);
      }
      .width('100%')
      .height(10);

      Row({ space: 14 }) {
        this.StorageLegend('sessions', this.strings.storageSessionCache);
        this.StorageLegend('artifacts', this.strings.storageArtifacts);
        this.StorageLegend('icons', this.strings.storageLinkIcons);
      }
      .width('100%');
    }
    .width('100%')
    .padding(14)
    .groupCard();

    // A row per use with its size and Clear.
    Column() {
      Column() {
        this.StorageRow('sessions', this.strings.storageSessionCache, this.strings.storageSessionCacheNote);
        this.RowDivider(34);
        this.StorageRow('artifacts', this.strings.storageArtifacts, this.strings.storageArtifactsNote);
        this.RowDivider(34);
        this.StorageRow('icons', this.strings.storageLinkIcons, this.strings.storageLinkIconsNote);
      }
      .groupCard();
      SettingsGroupFooter({
        text: this.strings.storageClearNote,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    .width('100%');
  }

  @Builder
  private StorageBarSegment(part: StoragePart) {
    Row()
      .width(this.storagePercent(part))
      .height(10)
      .constraintSize({ minWidth: 5 })
      .backgroundColor(this.storageColor(part));
  }

  @Builder
  private StorageLegend(part: StoragePart, title: string) {
    Row({ space: 5 }) {
      Row()
        .width(8)
        .height(8)
        .borderRadius(2.5)
        .backgroundColor(this.storageColor(part));
      Text(title)
        .fontSize(scaledFont(12.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink3)
        .maxLines(1);
    }
  }

  @Builder
  private StorageRow(part: StoragePart, title: string, note: string) {
    Row({ space: 12 }) {
      Row()
        .width(8)
        .height(8)
        .borderRadius(2.5)
        .backgroundColor(this.storageColor(part));
      Column({ space: 1 }) {
        Text(title)
          .fontSize(scaledFont(16, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        Text(note)
          .fontSize(scaledFont(12.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      if (this.storagePartSize(part) >= 0) {
        Text(formatBytes(this.storagePartSize(part)))
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .maxLines(1);
      }
      Text(this.storageClearing === part ? this.strings.storageClearing : this.strings.storageClear)
        .fontSize(scaledFont(13, this.store.textSizeIndex))
        .fontColor(this.storagePartSize(part) > 0 && this.storageClearing.length === 0 ? this.palette.ink : this.palette.disabled)
        .padding({ left: 12, right: 12, top: 6, bottom: 6 })
        .borderRadius(8)
        .backgroundColor(this.palette.subtle)
        .onClick(() => {
          void this.clearStoragePart(part);
        });
    }
    .width('100%')
    .padding({ left: 14, right: 10, top: 11, bottom: 11 });
  }

  // ============================================================================
  // Connection sub page (Kettu for iOS ConnectionView): the component carries
  // the relay toggle, node list, per-computer reach and privacy pair.
  // ============================================================================

  @Builder
  private ConnectionContent() {
    ConnectionSettings({
      store: this.store,
      palette: this.palette,
      strings: this.strings,
    });
  }

  @Builder
  private SecurityContent() {
    SecuritySettings({
      store: this.store,
      palette: resolveProtectedPalette(this.isDark),
      strings: this.strings,
    });
  }

  // ============================================================================
  // Help keeps local exit reports separate from the manual report form.
  // ============================================================================

  @Builder
  private HelpContent() {
    if (!this.security.locked) {
      CrashReportCard({ store: this.store, palette: this.livePalette(), language: this.strings.language });
    }

    // 5-item collapsible FAQ
    Column() {
      SettingsGroupHeader({
        text: providersThemesStrings(this.strings.language).helpFaqSection,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
        ForEach(HELP_FAQ_ITEMS, (faq: HelpFaqItem, idx: number) => {
          if (idx > 0) {
            this.RowDivider(14);
          }
          Column({ space: 6 }) {
            Row({ space: 10 }) {
              Text(this.isZh() ? faq.questionZh : faq.questionEn)
                .fontSize(scaledFont(15, this.store.textSizeIndex))
                .fontWeight(FontWeight.Medium)
                .fontColor(this.livePalette().ink)
                .layoutWeight(1);
              YuyuIcon({
                icon: this.expandedFaqId === faq.id ? 'chevron-up' : 'chevron-down',
                iconSize: 14,
                tint: this.livePalette().ink3,
              });
            }
            .width('100%')
            .onClick((): void => {
              this.expandedFaqId = this.expandedFaqId === faq.id ? '' : faq.id;
            });

            if (this.expandedFaqId === faq.id) {
              Text(this.isZh() ? faq.answerZh : faq.answerEn)
                .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                .lineHeight(scaledFont(20, this.store.textSizeIndex))
                .fontColor(this.livePalette().ink2)
                .width('100%');
            }
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 12, bottom: 12 });
        }, (faq: HelpFaqItem): string => faq.id);
      }
      .groupCard();
    }
    .width('100%');

    Column() {
      SettingsGroupHeader({
        text: providersThemesStrings(this.strings.language).helpDocsSection,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
        SettingsCardRow({
          icon: 'doc',
          title: this.strings.helpDocs,
          value: YUYU_HOST,
          tail: 'external',
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.openExternal(yuyuSiteUrl('/docs/', this.isZh()));
          },
        });
        this.RowDivider();
        SettingsCardRow({
          icon: 'sparkles',
          title: this.strings.youWhatsNew,
          value: getAppVersionName(),
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.openSub('whatsNew');
          },
        });
      }
      .groupCard();
    }
    .width('100%');

    Column() {
      SettingsGroupHeader({
        text: providersThemesStrings(this.strings.language).helpSupportSection,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
        SettingsCardRow({
          icon: 'bug',
          title: this.strings.youReport,
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.openSub('report');
          },
        });
        this.RowDivider();
        this.StarRow();
      }
      .groupCard();
      Text(this.strings.helpReportNote)
        .fontSize(scaledFont(12, this.store.textSizeIndex))
        .lineHeight(scaledFont(17, this.store.textSizeIndex))
        .fontColor(this.livePalette().faint)
        .padding({ left: 12, right: 12, top: 8 })
        .width('100%');
    }
    .width('100%');
  }

  // The star row of the iOS Help screen: a filled fox-orange star that stays
  // "Starred" once tapped. HarmonyOS cannot reach the desktop GitHub CLI, so
  // the tap opens the repository where a signed-in user can star it.
  @Builder
  private StarRow() {
    Row({ space: 12 }) {
      Stack() {
        YuyuIcon({ icon: 'star-filled', iconSize: 20, tint: this.palette.fox });
      }
      .width(24);
      Column({ space: 1 }) {
        Text(this.strings.youStarButton)
          .fontSize(scaledFont(16, this.store.textSizeIndex))
          .fontColor(this.palette.ink)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.store.starHostViaAccount().length > 0 && !this.store.isStarred()) {
          Text(this.strings.starViaAccount.replace('{account}', this.store.starHostViaAccount()))
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontColor(this.palette.ink3)
            .maxLines(1);
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      if (this.store.starBusy) {
        TurnDots({ color: this.palette.ink3, dotGridSize: 16, phase: 'fetch', reduceMotion: this.store.reduceMotion });
      } else if (this.starred || this.store.isStarred()) {
        Text(this.strings.helpStarred)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontColor(this.palette.ink2)
          .maxLines(1);
      } else {
        YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.faint });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 })
    .stateStyles({
      pressed: {
        .backgroundColor(this.palette.hover)
      },
      normal: {
        .backgroundColor(Color.Transparent)
      },
    })
    .onClick(() => {
      void this.handleStarTap();
    });
  }

  // ============================================================================
  // About sub page (Android AboutSettingsSubScreen): brand hero, software update,
  // website/GitHub/privacy/licenses links, diagnostics copy card.
  // ============================================================================

  @Builder
  private AboutContent() {
    // 1. Brand hero: app icon, name, version/build and OS line.
    Column() {
      Image($r('app.media.startIcon'))
        .width(88)
        .height(88)
        .borderRadius(22)
        .shadow({ radius: 18, color: '#26000000', offsetY: 7 });
      Text(this.strings.aboutAppLine)
        .fontSize(scaledFont(21, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.ink)
        .margin({ top: 14 });
      Text(`v${getAppVersionName()} (${getAppVersionCode()})`)
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontFamily(MONO_FONT_FAMILY)
        .fontColor(this.palette.ink3)
        .margin({ top: 3 });
      Text(`${deviceInfo.osFullName} · API ${deviceInfo.sdkApiVersion}`)
        .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
        .fontColor(this.palette.faint)
        .margin({ top: 2 });
    }
    .width('100%')
    .padding({ top: 10, bottom: 10 });

    // 1.5 Software update card: checks the HarmonyOS release manifest (disabled under private company server policies).
    Column() {
      SettingsGroupHeader({
        text: this.strings.aboutSoftwareUpdate,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
        if (!this.instanceState.policy.allowPublicUpdateCheck) {
          Row({ space: 12 }) {
            Stack() {
              YuyuIcon({ icon: 'shield', iconSize: 20, tint: this.livePalette().iconInk });
            }
            .width(24);
            Text(yuyuInstanceCopy(this.strings.language).disabledUpdatesText)
              .fontSize(scaledFont(15, this.store.textSizeIndex))
              .fontColor(this.livePalette().ink2)
              .layoutWeight(1);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 13, bottom: 13 });
        } else {
          this.SoftwareUpdateCard();
        }
      }
      .groupCard();
    }
    .width('100%');

    // 2. Website, GitHub, privacy and open source licenses (hide official web links on private company servers).
    Column() {
      Column() {
        if (this.instanceState.policy.allowOfficialWebsiteLinks) {
          SettingsCardRow({
            icon: 'globe',
            title: this.strings.aboutWebsite,
            subtitle: YUYU_HOST,
            tail: 'external',
            palette: this.livePalette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => {
              this.openExternal(yuyuSiteUrl('/', this.isZh()));
            },
          });
          this.RowDivider();
          SettingsCardRow({
            icon: 'github',
            title: 'GitHub',
            subtitle: YUYU_REPOSITORY,
            tail: 'external',
            palette: this.livePalette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => {
              this.openExternal(YUYU_GITHUB_URL);
            },
          });
          this.RowDivider();
          SettingsCardRow({
            icon: 'shield',
            title: this.strings.aboutPrivacy,
            tail: 'external',
            palette: this.livePalette(),
            textSizeIndex: this.store.textSizeIndex,
            onTap: (): void => {
              this.openExternal(yuyuSiteUrl('/privacy/', this.isZh()));
            },
          });
          this.RowDivider();
        }
        SettingsCardRow({
          icon: 'doc',
          title: this.strings.aboutLicenses,
          tail: 'chevron',
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.showingLicenses = true;
          },
        });
      }
      .groupCard();
      SettingsGroupFooter({
        text: `© 2026 ${yuyuShownName(this.isZh())}`,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    .width('100%');

    // 3. Diagnostics card with a copy-to-clipboard button.
    Column() {
      SettingsGroupHeader({
        text: this.strings.aboutDiagnostics,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
        Text(this.diagnosticsSummary())
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .lineHeight(scaledFont(18, this.store.textSizeIndex))
          .fontFamily(MONO_FONT_FAMILY)
          .fontColor(this.palette.ink2)
          .width('100%')
          .padding(10)
          .borderRadius(10)
          .backgroundColor(this.palette.codeBlock)
          .border({ width: 0.5, color: this.palette.line });
        YuyuButton({
          text: this.diagCopied ? providersThemesStrings(this.strings.language).copied : this.strings.aboutCopyDiagnostics,
          icon: this.diagCopied ? 'check' : 'copy',
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: () => {
            this.copyDiagnostics();
          },
        })
          .margin({ top: 12 });
      }
      .padding(14)
      .groupCard();
      SettingsGroupFooter({
        text: this.strings.aboutDiagnosticsNote,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    .width('100%');
  }

  @Builder
  private SoftwareUpdateCard() {
    if (this.appUpdate.status === 'checking') {
      Row({ space: 12 }) {
        Stack() {
          YuyuIcon({ icon: 'refresh', iconSize: 20, tint: this.livePalette().iconInk });
        }
        .width(24);
        Column({ space: 2 }) {
          Text(this.strings.aboutUpdateChecking)
            .fontSize(scaledFont(16, this.store.textSizeIndex))
            .fontColor(this.livePalette().ink)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(this.strings.aboutUpdateCheckingHint)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .lineHeight(scaledFont(17, this.store.textSizeIndex))
            .fontColor(this.livePalette().ink3)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1);
        TurnDots({
          phase: 'fetch',
          color: this.livePalette().ink3,
          dotGridSize: 16,
          reduceMotion: this.store.reduceMotion,
        });
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: 13, bottom: 13 });
    } else if (this.appUpdate.status === 'available' && this.appUpdate.release !== null) {
      Column() {
        Row({ space: 12 }) {
          Stack() {
            YuyuIcon({ icon: 'download', iconSize: 20, tint: this.livePalette().primaryInk });
          }
          .width(24);
          Column({ space: 2 }) {
            Text(this.strings.aboutUpdateAvailable.replace('%s', `v${this.availableReleaseVersion()}`))
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.livePalette().ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(this.strings.aboutUpdateAvailableHint.replace('%s', `v${getAppVersionName()}`))
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .lineHeight(scaledFont(17, this.store.textSizeIndex))
              .fontColor(this.livePalette().ink3)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
          Text(`v${this.availableReleaseVersion()}`)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.livePalette().primaryInk)
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .borderRadius(6)
            .backgroundColor(this.livePalette().primaryBg);
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 13, bottom: 10 })
        .onClick(() => {
          void this.triggerManualUpdateCheck();
        });

        if (this.availableReleaseHighlights().length > 0) {
          this.RowDivider(14);
          Column({ space: 5 }) {
            ForEach(this.availableReleaseHighlights(), (line: string, index: number) => {
              Row({ space: 8 }) {
                Text('•')
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .fontColor(this.livePalette().ink3);
                Text(line)
                  .fontSize(scaledFont(13.5, this.store.textSizeIndex))
                  .lineHeight(scaledFont(19, this.store.textSizeIndex))
                  .fontColor(this.livePalette().ink2)
                  .maxLines(2)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1);
              }
              .width('100%')
              .alignItems(VerticalAlign.Top);
            }, (line: string, index: number) => `${this.availableReleaseVersion()}:${index}:${line}`);
          }
          .width('100%')
          .padding({ left: 14, right: 14, top: 10, bottom: 8 });
        }

        Row({ space: 10 }) {
          if (this.availableReleaseDownloadUrl().length > 0) {
            Column() {
              YuyuButton({
                text: this.strings.aboutUpdateDownloadHap,
                icon: 'download',
                buttonStyle: 'primary',
                compact: true,
                palette: this.livePalette(),
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => {
                  this.openExternal(this.availableReleaseDownloadUrl());
                },
              });
            }
            .layoutWeight(1);
            Column() {
              YuyuButton({
                text: this.strings.aboutUpdateOpenRelease,
                icon: 'external',
                buttonStyle: 'subtle',
                compact: true,
                palette: this.livePalette(),
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => {
                  this.openExternal(this.availableReleaseUrl());
                },
              });
            }
            .layoutWeight(1);
          } else {
            Column() {
              YuyuButton({
                text: this.strings.aboutUpdateOpenRelease,
                icon: 'external',
                buttonStyle: 'primary',
                compact: true,
                palette: this.livePalette(),
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => {
                  this.openExternal(this.availableReleaseUrl());
                },
              });
            }
            .layoutWeight(1);
            Column() {
              YuyuButton({
                text: this.strings.aboutUpdateRecheck,
                icon: 'refresh',
                buttonStyle: 'subtle',
                compact: true,
                palette: this.livePalette(),
                textSizeIndex: this.store.textSizeIndex,
                onTap: (): void => {
                  void this.triggerManualUpdateCheck();
                },
              });
            }
            .layoutWeight(1);
          }
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 4, bottom: 14 });
      }
      .width('100%');
    } else if (this.appUpdate.status === 'upToDate') {
      SettingsCardRow({
        icon: 'refresh',
        title: this.strings.aboutUpToDate,
        subtitle: this.strings.aboutUpToDateHint.replace('%s', `v${getAppVersionName()}`),
        tail: 'chevron',
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => {
          void this.triggerManualUpdateCheck();
        },
      });
    } else if (this.appUpdate.status === 'error') {
      SettingsCardRow({
        icon: 'alert',
        iconTint: this.livePalette().dangerStrong,
        title: this.strings.aboutUpdateFailed,
        subtitle: this.updateErrorMessage(),
        tail: 'chevron',
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => {
          void this.triggerManualUpdateCheck();
        },
      });
    } else {
      SettingsCardRow({
        icon: 'refresh',
        title: this.strings.aboutUpdateCheck,
        subtitle: this.strings.aboutUpdateCheckHint,
        tail: 'chevron',
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
        onTap: (): void => {
          void this.triggerManualUpdateCheck();
        },
      });
    }
  }

  // ============================================================================
  // Dialogs
  // ============================================================================

  // Android licenses AlertDialog: library / license rows plus the trademark note.
  @Builder
  private LicenseList() {
    Column({ space: 9 }) {
      ForEach(this.licenseEntries(), (entry: LicenseEntry) => {
        Row() {
          Text(entry.name)
            .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(entry.url !== undefined ? this.palette.control : this.palette.ink)
            .layoutWeight(1)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(entry.license)
            .fontSize(scaledFont(12, this.store.textSizeIndex))
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink3);
        }
        .width('100%')
        .onClick(() => {
          if (entry.url !== undefined) {
            this.openExternal(entry.url);
          }
        });
      }, (entry: LicenseEntry) => entry.name);
      Text(yuyuUiCopy(this.strings.language).thirdPartyNotices)
        .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
        .fontWeight(FontWeight.Medium)
        .fontColor(this.palette.control)
        .width('100%')
        .onClick(() => {
          this.showingNotices = true;
        })
        .bindSheet($$this.showingNotices, this.NoticesSheet, {
          height: SheetSize.LARGE,
          dragBar: true,
          showClose: false,
          backgroundColor: this.palette.desk,
        });
    }
    .width('100%');
  }

  @Builder
  private TrademarkNote() {
    Text(this.strings.aboutTrademarkNote)
      .fontSize(scaledFont(YuyuType.tag.size, this.store.textSizeIndex))
      .fontColor(this.palette.faint)
      .width('100%')
      .margin({ top: 4 });
  }

  @Builder
  private LicensesDialog() {
    Stack() {
      Scrim({ tint: this.palette.scrim, onBack: () => {
          this.showingLicenses = false;
        } });
      Column({ space: 9 }) {
        Text(this.strings.aboutLicenses)
          .fontSize(scaledFont(18, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .width('100%')
          .margin({ bottom: 4 });
        Scroll() {
          this.LicenseList();
        }
        .width('100%')
        .constraintSize({ maxHeight: '50%' });
        this.TrademarkNote();
        Row() {
          Blank();
          Text(this.strings.actionDone)
            .fontSize(scaledFont(15, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.palette.control)
            .padding({ left: 16, right: 4, top: 10, bottom: 10 })
            .onClick(() => {
              this.showingLicenses = false;
            });
        }
        .width('100%')
        .margin({ top: 6 });
      }
      .width('86%')
      .constraintSize({ maxWidth: 340 })
      .padding({ left: 20, right: 20, top: 20, bottom: 12 })
      .borderRadius(24)
      .backgroundColor(this.palette.card)
      .shadow({ radius: 24, color: '#33000000', offsetY: 8 })
      .onClick(() => {
        // Swallow taps so they never reach the scrim dismiss layer.
      });
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private NoticesSheet() {
    ThirdPartyNotices({
      palette: this.palette,
      strings: this.strings,
      textSizeIndex: this.store.textSizeIndex,
      onClose: (): void => {
        this.showingNotices = false;
      },
    });
  }

  private licenseEntries(): LicenseEntry[] {
    return [
      // Our license, with the notice of what we modified and since when (AGPL section 5).
      { name: yuyuShownName(this.isZh()), license: 'AGPL-3.0', url: YUYU_LICENSE_NOTICE_URL },
      { name: 'OpenHarmony SDK', license: 'Apache-2.0' },
      { name: 'libdatachannel', license: 'MPL-2.0', url: 'https://github.com/paullouisageneau/libdatachannel/tree/v0.25.0' },
      { name: 'libjuice', license: 'MPL-2.0', url: 'https://github.com/paullouisageneau/libjuice/tree/9924b454794e00237192c799b7d07d9c7b00af2e' },
      { name: 'usrsctp', license: 'BSD-3-Clause', url: 'https://github.com/paullouisageneau/usrsctp/tree/6a768c4618ca2442cfda21064075f84ff94c1863' },
      { name: 'plog', license: 'MIT', url: 'https://github.com/SergiusTheBest/plog/tree/94899e0b926ac1b0f4750bfbd495167b4a6ae9ef' },
      { name: 'Mbed TLS', license: 'Apache-2.0', url: 'https://github.com/Mbed-TLS/mbedtls/tree/mbedtls-3.6.8' },
      { name: 'JetBrains Mono & Frost UI Serif', license: 'OFL-1.1' },
      { name: 'Hugeicons', license: 'MIT' },
    ];
  }

  private accountLimits(): AccountLimitSummary | null {
    return computeAccountLimits(this.account.reading?.plan, this.account.reading?.usage, this.isZh());
  }

  /** The card's second line already tells how the sign-in at the company server is going. */
  private saysCompanyAccountState(): boolean {
    return this.instanceState.policy.isPrivateInstance &&
      companyAccountView(this.instanceState, this.account, this.strings.language).tone !== 'normal';
  }

  /** Why the company sign-in on the card gives no access for now, or ''. */
  private companyAccessTroubleText(): string {
    return this.instanceState.policy.isPrivateInstance && (this.account.accessTrouble ?? '').length > 0
      ? companyAccountView(this.instanceState, this.account, this.strings.language).title : '';
  }

  private hasCompanyAccountProblem(): boolean {
    return this.saysCompanyAccountState() && this.account.status !== 'signingIn';
  }

  private signInCardText(): string {
    if (!this.instanceState.policy.isPrivateInstance) {
      return this.strings.youSignInBody;
    }
    const view = companyAccountView(this.instanceState, this.account, this.strings.language);
    return view.tone === 'normal' ? view.body : view.title;
  }

  @Builder
  private SignInCard() {
    if (this.account.status === 'signedIn' && this.account.reading !== null) {
      Column({ space: 14 }) {
        Row({ space: 12 }) {
          AccountAvatar({
            accountId: this.account.reading.account.id,
            name: this.instanceState.policy.isPrivateInstance
              ? ((this.account.reading.account.name ?? '').trim() || yuyuInstanceCopy(this.strings.language).accountCompanyFallbackName)
              : accountDisplayName(this.account.reading.account),
            url: this.instanceState.policy.isPrivateInstance ? '' : (this.account.reading.account.avatarUrl ?? ''),
            avatarSize: 56,
          });
          Column({ space: 2 }) {
            Row({ space: 8 }) {
              Text(
                this.instanceState.policy.isPrivateInstance
                  ? ((this.account.reading.account.name ?? '').trim() || yuyuInstanceCopy(this.strings.language).accountCompanyFallbackName)
                  : accountDisplayName(this.account.reading.account),
              )
                .fontSize(scaledFont(18, this.store.textSizeIndex))
                .fontWeight(FontWeight.Bold)
                .fontColor(this.palette.ink)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({
                  maxWidth: this.account.reading.plan && !this.instanceState.policy.isPrivateInstance ? '72%' : '100%',
                });
              if (!this.instanceState.policy.isPrivateInstance &&
                this.account.reading.plan !== null && this.account.reading.plan !== undefined) {
                AccountPill({
                  label: this.account.reading.plan.name,
                  palette: this.palette,
                  textSizeIndex: this.store.textSizeIndex,
                });
              }
            }
            .width('100%')
            .alignItems(VerticalAlign.Center);

            if (this.instanceState.policy.isPrivateInstance) {
              Text(
                formatInstanceTemplate(
                  yuyuInstanceCopy(this.strings.language).accountCompanyHeaderSubtitle,
                  'server',
                  this.instanceState.activeInstance.name,
                ),
              )
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
              if (this.account.reading.account.instanceAdmin === true) {
                AccountPill({
                  label: yuyuInstanceCopy(this.strings.language).accountCompanyAdminBadge,
                  palette: this.palette,
                  textSizeIndex: this.store.textSizeIndex,
                })
                  .margin({ top: 4 });
              }
            } else if (accountHasDistinctName(this.account.reading.account)) {
              Text(this.account.reading.account.email)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink3)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis });
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.faint });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (this.accountLimits() !== null) {
          Row({ space: 16 }) {
            Column() {
              AccountLimitBar({
                title: this.strings.accountDevicesLimit,
                value: this.accountLimits()!.devicesCount,
                fraction: this.accountLimits()!.devicesFraction,
                tone: this.accountLimits()!.devicesTone,
                large: false,
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
              });
            }
            .layoutWeight(1);

            Column() {
              AccountLimitBar({
                title: this.strings.accountCloudStorageLimit,
                value: this.accountLimits()!.storageText,
                fraction: this.accountLimits()!.storageFraction,
                tone: this.accountLimits()!.storageTone,
                large: false,
                palette: this.palette,
                textSizeIndex: this.store.textSizeIndex,
              });
            }
            .layoutWeight(1);
          }
          .width('100%')
          .alignItems(VerticalAlign.Top);
        }

        if (this.companyAccessTroubleText().length > 0) {
          Text(this.companyAccessTroubleText())
            .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
            .fontColor(this.palette.dangerStrong)
            .width('100%');
        }
        if (this.account.error.length > 0 && accountMessage(this.account, this.isZh()).length > 0) {
          Text(accountMessage(this.account, this.isZh()))
            .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
            .fontColor(this.palette.dangerStrong)
            .width('100%');
        }
        if (this.account.error === 'storage') {
          YuyuButton({
            text: this.isZh() ? '清除本机登录信息' : 'Clear saved sign-in',
            buttonStyle: 'subtle', palette: this.palette, textSizeIndex: this.store.textSizeIndex,
            onTap: () => { void accountSession.signOut(); },
          });
        }
      }
      .width('100%')
      .padding(14)
      .borderRadius(16)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .stateStyles({
        pressed: {
          .backgroundColor(this.palette.hover)
        },
        normal: {
          .backgroundColor(this.palette.card)
        },
      })
      .onClick(() => {
        this.openSub('account');
      });
    } else {
      Column({ space: 12 }) {
        Row({ space: 12 }) {
          Image($r('app.media.startIcon'))
            .width(52)
            .height(52)
            .borderRadius(13);
          Column({ space: 2 }) {
            Text(
              this.instanceState.policy.isPrivateInstance
                ? this.instanceState.activeInstance.name
                : this.strings.youSignInTitle,
            )
              .fontSize(scaledFont(18, this.store.textSizeIndex))
              .fontWeight(FontWeight.Bold)
              .fontColor(this.palette.ink)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(this.signInCardText())
              .fontSize(scaledFont(14, this.store.textSizeIndex))
              .lineHeight(scaledFont(19.5, this.store.textSizeIndex))
              .fontColor(this.hasCompanyAccountProblem() ? this.palette.danger : this.palette.ink3);
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start);

          YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.faint });
        }
        .width('100%')
        .alignItems(VerticalAlign.Center);

        if (!this.saysCompanyAccountState() && accountMessage(this.account, this.isZh()).length > 0) {
          Text(accountMessage(this.account, this.isZh()))
            .fontSize(scaledFont(YuyuType.facts.size, this.store.textSizeIndex))
            .fontColor(this.account.error.length > 0 ? this.palette.dangerStrong : this.palette.ink2)
            .width('100%');
        }
        if (this.account.status === 'signingIn') {
          YuyuButton({
            text: this.strings.actionCancel,
            buttonStyle: 'subtle', palette: this.palette, textSizeIndex: this.store.textSizeIndex,
            onTap: () => {
              accountSession.cancel();
            },
          });
        }
        if (this.account.error === 'storage') {
          YuyuButton({
            text: this.isZh() ? '清除本机登录信息' : 'Clear saved sign-in',
            buttonStyle: 'subtle', palette: this.palette, textSizeIndex: this.store.textSizeIndex,
            onTap: () => { void accountSession.signOut(); },
          });
        }
        if (!this.instanceState.policy.isPrivateInstance &&
          (this.account.error === 'device_limit' || this.account.error === 'revocation')) {
          YuyuButton({
            text: this.isZh() ? `在 ${YUYU_HOST} 管理设备` : `Manage devices on ${YUYU_HOST}`,
            buttonStyle: 'subtle', palette: this.palette, textSizeIndex: this.store.textSizeIndex,
            onTap: () => {
              void openAccountDevices(this.getUIContext().getHostContext(), this.isZh())
                .catch(() => this.toast(this.isZh() ? '无法打开账号网页' : 'Could not open the account page'));
            },
          });
        }
      }
      .width('100%')
      .padding(14)
      .borderRadius(16)
      .backgroundColor(this.palette.card)
      .border({ width: 0.5, color: this.palette.line })
      .stateStyles({
        pressed: {
          .backgroundColor(this.palette.hover)
        },
        normal: {
          .backgroundColor(this.palette.card)
        },
      })
      .onClick(() => {
        if (this.instanceState.policy.isPrivateInstance &&
          (this.instanceState.certAlert !== null || this.instanceState.policy.policyBlocked)) {
          setInstanceVerifyTarget(this.instanceState.activeInstance.origin, true, true);
          this.openSub('certVerify');
          return;
        }
        if (this.account.status !== 'signingIn') {
          void signInAccount(this.getUIContext().getHostContext(), this.isZh() ? 'zh-CN' : 'en', this.store.chosenDeviceName);
        }
      });
    }
  }

  // GitHub star card with a soft fox-orange radial glow, as YouGitHubStarCard.
  @Builder
  private StarCard() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        YuyuIcon({ icon: 'github', iconSize: 18, tint: this.palette.ink });
        Text(YUYU_REPOSITORY)
          .fontSize(scaledFont(YuyuType.buttonSmall.size, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.palette.ink)
          .layoutWeight(1);
        Stack() {
          YuyuIcon({ icon: 'close', iconSize: 13, tint: this.palette.ink3 })
            .accessibilityLevel('no-hide-descendants');
        }
        .width(28)
        .height(28)
        .borderRadius(14)
        .backgroundColor(this.palette.subtle)
        .responseRegion({ x: -10, y: -10, width: 48, height: 48 })
        .accessibilityRole(AccessibilityRoleType.BUTTON)
        .accessibilityText(this.strings.nsClose)
        .onClick(() => {
          this.store.dismissStarPrompt();
        });
      }
      .width('100%');

      Text() {
        Span(this.strings.youStarLead);
        Span(this.strings.youStarAccent).fontColor(this.palette.fox).fontWeight(FontWeight.Medium);
      }
      .width('100%')
      .fontSize(scaledFont(YuyuType.body.size, this.store.textSizeIndex))
      .lineHeight(scaledFont(YuyuType.body.lineHeight, this.store.textSizeIndex))
      .fontColor(this.palette.ink);

      if (this.store.starHostViaAccount().length > 0) {
        Text(this.strings.starViaAccount.replace('{account}', this.store.starHostViaAccount()))
          .fontSize(scaledFont(12, this.store.textSizeIndex))
          .fontColor(this.palette.ink3)
          .width('100%');
      }

      YuyuButton({
        text: this.store.starBusy ? this.strings.starStarring : this.strings.youStarButton,
        icon: 'star',
        palette: this.palette,
        textSizeIndex: this.store.textSizeIndex,
        enabledState: !this.store.starBusy,
        onTap: () => {
          void this.handleStarTap();
        },
      });
    }
    .width('100%')
    .padding(14)
    .borderRadius(16)
    .backgroundColor(this.palette.card)
    .radialGradient({
      center: ['70%', '85%'],
      radius: '75%',
      colors: [['#24FA5615', 0], ['#00FA5615', 1]],
    })
    .border({ width: 0.5, color: this.palette.line });
  }

  // ============================================================================
  // Appearance sub page (Kettu for iOS AppearanceView): color mode as three small phones, text
  // size with a live sample, then reduce motion, the app icon and the language.
  // ============================================================================

  private openThemesPicker(): void {
    if (this.store.hosts.length > 0 && this.onOpenMarketplace !== undefined) {
      this.onOpenMarketplace('installed', 'theme');
      return;
    }
    this.openSub('themeLibrary');
  }

  private activeThemePreview(dark: boolean): ThemePreviewColors {
    const useOptions = IOS_PARITY_UI && this.themeRev >= 0;
    const theme = themeStore.activeTheme();
    if (!theme) return kettuThemePreview(dark);
    return resolveInstalledThemePreview(theme, dark, useOptions ? themeStore.optionValuesFor(theme.id) : undefined);
  }

  private async reinstallBrokenActiveTheme(): Promise<void> {
    const notice = themeStore.brokenActiveTheme;
    if (notice === null || notice.marketplace === undefined || this.reinstallingBrokenTheme) return;
    this.reinstallingBrokenTheme = true;
    try {
      const res = await themeStore.installFromMarketplace(this.store, '', notice.marketplace.listingId, true, true);
      if (res.status === 'installed') {
        this.installedThemes = themeStore.installed.slice();
        this.toast(marketplaceStrings(this.strings.language).themeInstalledToast.replace('{name}', notice.name));
      } else if (res.error !== undefined) {
        this.toast(res.error);
      }
    } finally {
      this.reinstallingBrokenTheme = false;
    }
  }

  @Builder
  private AppearanceContent() {
    // 0. Protected broken-theme recovery banner (always built-in Kettu palette)
    if (this.themeBrokenName.length > 0 && themeStore.brokenActiveTheme !== null) {
      ThemeBrokenRecoveryBanner({
        notice: themeStore.brokenActiveTheme,
        isDark: this.isDark,
        lang: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
        reinstalling: this.reinstallingBrokenTheme,
        onUseKettu: (): void => {
          themeStore.resetToDefault();
          this.installedThemes = themeStore.installed.slice();
        },
        onReinstall: themeStore.brokenActiveTheme.marketplace !== undefined &&
          themeStore.pickConnectedHost(this.store) !== undefined
          ? (): void => { void this.reinstallBrokenActiveTheme(); }
          : undefined,
      });
    }

    // Keep the picker and the current theme's adjustments in the same card.
    Column() {
      SettingsGroupHeader({
        text: providersThemesStrings(this.strings.language).themesSectionTitle,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
        Row({ space: 12 }) {
          ThemeSwatchPreview({
            light: this.activeThemePreview(false),
            dark: this.activeThemePreview(true),
            pinnedMode: this.themePinnedMode,
            swatchWidth: 44,
            swatchHeight: 34,
            cornerRadius: 9,
            frameColor: this.livePalette().line,
            active: false,
          });

          Column({ space: 2 }) {
            Text(providersThemesStrings(this.strings.language).themesSectionTitle)
              .fontSize(scaledFont(YuyuType.body.size, this.store.textSizeIndex))
              .fontColor(this.livePalette().ink);
            if (this.themePinnedMode === 'light' || this.themePinnedMode === 'dark') {
              Text(this.themePinnedMode === 'light'
                ? marketplaceStrings(this.strings.language).themeLightOnly
                : marketplaceStrings(this.strings.language).themeDarkOnly)
                .fontSize(scaledFont(12, this.store.textSizeIndex))
                .fontColor(this.livePalette().ink3);
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);

          Text(this.resolvedSelectedThemeName())
            .fontSize(scaledFont(YuyuType.body.size, this.store.textSizeIndex))
            .fontColor(this.livePalette().ink3)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: '42%' });

          YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.livePalette().faint });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .alignItems(VerticalAlign.Center)
        .onClick((): void => this.openThemesPicker());
        if (IOS_PARITY_UI && !this.security.locked) {
          YuyuThemeAdjustment({
            language: this.strings.language, palette: this.livePalette(), textSizeIndex: this.store.textSizeIndex,
            isDark: this.isDark, guard: () => settingsGuard(this.store, ''),
          })
        }
      }
      .groupCard();
    }
    .width('100%');

    // 2. Color mode sketches (theme-aware; clearly labeled when single-mode theme pins the mode)
    Column() {
      Row() {
        Text(this.strings.youColorMode)
          .fontSize(scaledFont(YuyuType.section.size + 0.5, this.store.textSizeIndex))
          .fontColor(this.livePalette().ink3)
          .layoutWeight(1);
        if (this.themePinnedMode === 'light' || this.themePinnedMode === 'dark') {
          Text(this.themePinnedMode === 'light'
            ? marketplaceStrings(this.strings.language).themeLightOnly
            : marketplaceStrings(this.strings.language).themeDarkOnly)
            .fontSize(scaledFont(11.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontColor(this.livePalette().ink2)
            .padding({ left: 8, right: 8, top: 2, bottom: 2 })
            .borderRadius(9)
            .backgroundColor(this.livePalette().subtle);
        }
      }
      .width('100%')
      .padding({ left: 6, right: 6, bottom: 7 })
      .alignItems(VerticalAlign.Center);

      Column() {
        Row({ space: 10 }) {
          this.ModeThumb('system');
          this.ModeThumb('light');
          this.ModeThumb('dark');
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 14, bottom: 12 })
        .opacity(this.themePinnedMode.length > 0 ? 0.65 : 1);
      }
      .groupCard();

      if (this.themePinnedMode === 'light' || this.themePinnedMode === 'dark') {
        SettingsGroupFooter({
          text: this.themePinnedMode === 'light'
          ? marketplaceStrings(this.strings.language).themePinnedLightNote
          : marketplaceStrings(this.strings.language).themePinnedDarkNote,
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
        });
      }
    }
    .width('100%');

    // 3. Reading font preference
    Column() {
      SettingsGroupHeader({
        text: providersThemesStrings(this.strings.language).readingFontSection,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          ForEach(READING_FONT_CHOICES, (choice: ReadingFontChoice) => {
            Button(choice === 'system'
              ? providersThemesStrings(this.strings.language).readingFontSystem
              : choice === 'serif'
                ? providersThemesStrings(this.strings.language).readingFontSerif
                : providersThemesStrings(this.strings.language).readingFontMono)
              .layoutWeight(1)
              .height(36)
              .borderRadius(10)
              .fontSize(scaledFont(13.5, this.store.textSizeIndex))
              .fontFamily(readingFontFamily(choice))
              .fontColor(this.readingFont === choice ? this.livePalette().onFill : this.livePalette().ink)
              .backgroundColor(this.readingFont === choice ? this.livePalette().control : this.livePalette().subtle)
              .onClick((): void => this.selectReadingFont(choice));
          }, (choice: ReadingFontChoice): string => choice);
        }
        .width('100%');

        Text(this.strings.textSizeSampleReply)
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontFamily(readingFontFamily(this.readingFont))
          .fontColor(this.livePalette().ink2)
          .width('100%')
          .padding(10)
          .borderRadius(10)
          .backgroundColor(this.livePalette().subtle);
      }
      .padding(12)
      .groupCard();
      SettingsGroupFooter({
        text: providersThemesStrings(this.strings.language).readingFontFooter,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    .width('100%');

    Column() {
      this.TextSizeHeader();
      Column({ space: 12 }) {
        this.TextSizeSample();
        this.TextSizeSlider();
      }
      .padding(12)
      .groupCard();
      this.TextSizeFooter();
    }
    .width('100%');

    if (IOS_PARITY_UI === true) {
      YuyuHomeCountSettings({
        palette: this.livePalette(), language: this.strings.language, textSizeIndex: this.store.textSizeIndex,
        isDark: this.isDark, reduceMotion: this.store.reduceMotion,
      });
    }

    Column() {
      Column() {
        this.PlanLimitDisplayRow();
        this.RowDivider();
        this.ReduceMotionRow();
        this.RowDivider();
        this.AppIconRow();
        this.RowDivider();
        this.LanguageRow();
      }
      .groupCard();
    }
    .width('100%');
  }

  // Notifications hub (per-computer notification choices + visible Unmute inside each computer)
  @Builder
  private NotificationsContent() {
    if (IOS_PARITY_UI && !this.security.locked) {
      YuyuNotificationAccess({
        palette: this.livePalette(), language: this.strings.language, textSizeIndex: this.store.textSizeIndex,
        push: this.instanceState.policy.allowVendorPush, guard: () => settingsGuard(this.store),
      })
    }
    Column() {
      SettingsGroupHeader({
        text: providersThemesStrings(this.strings.language).youNotificationsComputersSection,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
        HostNotificationSources({
          store: this.store, palette: this.livePalette(), strings: this.strings,
          openDetails: (hostId: string): void => {
            this.notifHostId = hostId;
            this.openSub('hostNotifications');
          },
        });
      }
      .groupCard();

      this.SoundPreferences();
    }
    .width('100%');
  }

  @Builder
  private SoundPreferences() {
    SettingsGroupHeader({
      text: soundSectionTitle(this.strings.language),
      palette: this.livePalette(),
      textSizeIndex: this.store.textSizeIndex,
    });
    Column() {
      NotificationSoundRows({
        allowReset: IOS_PARITY_UI && !this.security.locked, guard: () => settingsGuard(this.store, ''),
        palette: this.livePalette(), language: this.strings.language, textSizeIndex: this.store.textSizeIndex,
      });
    }
    .groupCard();
    SettingsGroupFooter({
      text: soundSectionNote(this.strings.language),
      palette: this.livePalette(),
      textSizeIndex: this.store.textSizeIndex,
    });
  }

  // 15-icon App Icon Catalog (Classic 6 + Origami 9)
  @Builder
  private AppIconCatalogContent() {
    ForEach(APP_ICON_GROUPS, (groupKey: AppIconGroup) => {
      Column() {
        SettingsGroupHeader({
          text: groupKey === 'classic'
          ? providersThemesStrings(this.strings.language).appIconClassicSection
          : providersThemesStrings(this.strings.language).appIconOrigamiSection,
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
        });
        Column() {
          Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.Start }) {
            ForEach(APP_ICON_CATALOG.filter((opt: AppIconOption): boolean => opt.group === groupKey),
              (opt: AppIconOption) => {
                Column({ space: 6 }) {
                  Stack({ alignContent: Alignment.TopEnd }) {
                    Stack({ alignContent: Alignment.Center }) {
                      Column()
                        .width(56)
                        .height(56)
                        .borderRadius(14)
                        .backgroundColor(opt.bgHex)
                        .border({
                          width: this.selectedAppIconId === opt.id ? 2 : 0.75,
                          color: this.selectedAppIconId === opt.id ? this.livePalette().control : this.livePalette().line,
                        });
                      YuyuIcon({
                        icon: opt.group === 'origami' ? 'sparkles' : 'apps',
                        iconSize: 24,
                        tint: opt.markHex,
                      });
                      Column()
                        .width(8)
                        .height(8)
                        .borderRadius(4)
                        .backgroundColor(opt.accentHex)
                        .position({ x: 38, y: 10 });
                    }
                    .width(56)
                    .height(56);

                    if (this.selectedAppIconId === opt.id) {
                      Stack() {
                        YuyuIcon({ icon: 'check', iconSize: 10, tint: this.livePalette().onFill });
                      }
                      .width(18)
                      .height(18)
                      .borderRadius(9)
                      .backgroundColor(this.livePalette().control)
                      .margin({ top: -4, right: -4 });
                    }
                  }
                  .width(56)
                  .height(56);

                  Text(this.isZh() ? opt.nameZh : opt.nameEn)
                    .fontSize(scaledFont(12, this.store.textSizeIndex))
                    .fontWeight(this.selectedAppIconId === opt.id ? 600 : FontWeight.Normal)
                    .fontColor(this.livePalette().ink)
                    .maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis });
                }
                .width('33.3%')
                .alignItems(HorizontalAlign.Center)
                .padding({ top: 10, bottom: 10 })
                .onClick((): void => this.selectAppIcon(opt));
              }, (opt: AppIconOption): string => opt.id);
          }
          .width('100%');
        }
        .padding({ left: 8, right: 8, top: 6, bottom: 6 })
        .groupCard();
      }
      .width('100%');
    }, (groupKey: string): string => groupKey);

    SettingsGroupFooter({
      text: yuyuAppText(this.strings.language).appIconHarmonyNote,
      palette: this.livePalette(),
      textSizeIndex: this.store.textSizeIndex,
    });
  }

  @Builder
  private PlanLimitDisplayRow() {
    Row({ space: 12 }) {
      Stack() {
        YuyuIcon({ icon: 'usage', iconSize: 20, tint: this.palette.iconInk });
      }
      .width(24);
      Text(this.strings.youPlanLimitDisplay)
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      Row({ space: 2 }) {
        this.PlanLimitModeChip('used', this.strings.planLimitUsed);
        this.PlanLimitModeChip('left', this.strings.planLimitLeft);
      }
      .padding(2)
      .borderRadius(9)
      .backgroundColor(this.palette.subtle);
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 11, bottom: 11 });
  }

  @Builder
  private PlanLimitModeChip(mode: PlanLimitDisplayMode, label: string) {
    Text(label)
      .fontSize(scaledFont(12.5, this.store.textSizeIndex))
      .fontWeight(this.store.planLimitDisplayMode === mode ? FontWeight.Medium : FontWeight.Regular)
      .fontColor(this.store.planLimitDisplayMode === mode ? this.palette.ink : this.palette.ink3)
      .padding({ left: 10, right: 10, top: 5, bottom: 5 })
      .borderRadius(7)
      .backgroundColor(this.store.planLimitDisplayMode === mode ? this.palette.card : Color.Transparent)
      .onClick(() => {
        this.store.setPlanLimitDisplayMode(mode);
      });
  }

  // ============================================================================
  // Input preferences sub page (Kettu for iOS InputSettingsView)
  // ============================================================================

  @Builder
  private CacheNoticeRow(expiry: boolean) {
    Row({ space: 12 }) {
      Column({ space: 2 }) {
        Text(expiry ? (this.isZh() ? '到期提醒' : 'Expiration reminder') :
          (this.isZh() ? '命中率下降提醒' : 'Hit rate drop notice'))
          .fontSize(scaledFont(16, this.store.textSizeIndex)).fontColor(this.livePalette().ink);
        Text(expiry ?
          (this.isZh() ? '写消息时，提醒你缓存即将到期或已过期。' : 'While typing, see when the cache is about to expire or has expired.') :
          (this.isZh() ? '本轮使用的缓存比例明显下降时提醒你。' : 'Show a notice when a turn reads much less from the cache.'))
          .fontSize(scaledFont(12.5, this.store.textSizeIndex)).fontColor(this.livePalette().ink3);
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);
      HostSwitch({
        palette: this.livePalette(), language: this.strings.language,
        usable: expiry ? !this.store.savingCacheExpiry : !this.store.savingCacheDrop,
        on: expiry ? this.store.cacheExpiryNotice : this.store.cacheDropNotice,
        current: (): boolean => expiry ? this.store.cacheExpiryNotice : this.store.cacheDropNotice,
        change: (on: boolean): Promise<void> => this.store.setCacheNotice(expiry ? 'expiry' : 'drop', on),
      });
    }.width('100%').padding({ left: 14, right: 14, top: 13, bottom: 13 });
  }

  @Builder
  private InputContent() {
    Column() {
      Column() {
        Row({ space: 12 }) {
          Column({ space: 2 }) {
            Text(this.strings.inputReturnToSend)
              .fontSize(scaledFont(16, this.store.textSizeIndex))
              .fontColor(this.palette.ink);
            Text(this.strings.inputReturnToSendNote)
              .fontSize(scaledFont(12.5, this.store.textSizeIndex))
              .lineHeight(scaledFont(17, this.store.textSizeIndex))
              .fontColor(this.palette.ink3);
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1);
          Toggle({ type: ToggleType.Switch, isOn: this.store.returnToSend })
            .selectedColor(this.palette.switchOn)
            .onChange((on: boolean) => {
              this.store.setReturnToSend(on);
            });
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 13, bottom: 13 });
      }
      .groupCard();
    }
    .width('100%');

    Column() {
      SettingsGroupHeader({
        text: this.isZh() ? '提示词缓存' : 'Prompt cache',
        palette: this.livePalette(), textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
        this.CacheNoticeRow(true);
        this.RowDivider(14);
        this.CacheNoticeRow(false);
      }.groupCard();
      SettingsGroupFooter({
        text: this.isZh() ? '提醒仅在本机显示。你随时可以在会话信息里查看缓存状态。' :
          'Reminders appear only on this device. Cache details are always available in session info.',
        palette: this.livePalette(), textSizeIndex: this.store.textSizeIndex,
      });
    }.width('100%');

    Column() {
      SettingsGroupHeader({
        text: this.strings.inputWhileRunningHeader,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
      Column() {
        SettingsChoiceRow({
          title: this.strings.inputModeQueue,
          subtitle: this.strings.inputModeQueueSub,
          selected: this.store.runningSendMode === 'queue',
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => { this.store.setRunningSendMode('queue'); },
        });
        this.RowDivider(14);
        SettingsChoiceRow({
          title: this.strings.inputModeSteer,
          subtitle: this.strings.inputModeSteerSub,
          selected: this.store.runningSendMode === 'steer',
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => { this.store.setRunningSendMode('steer'); },
        });
      }
      .groupCard();
      SettingsGroupFooter({
        text: this.strings.inputDeviceLocalFooter,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    .width('100%');
  }

  // ============================================================================
  // What's New sub page (Kettu for iOS WhatsNewView)
  // ============================================================================

  @Builder
  private WhatsNewContent() {
    ForEach(HARMONY_RELEASES, (release: ReleaseNoteEntry) => {
      Column({ space: 10 }) {
        Row({ space: 8 }) {
          Text(`v${release.version}`)
            .fontSize(scaledFont(16.5, this.store.textSizeIndex))
            .fontWeight(FontWeight.Medium)
            .fontFamily(MONO_FONT_FAMILY)
            .fontColor(this.palette.ink);
          if (release.version === getAppVersionName()) {
            Text(this.strings.whatsNewThisVersion)
              .fontSize(scaledFont(11.5, this.store.textSizeIndex))
              .fontWeight(FontWeight.Medium)
              .fontColor(this.palette.ink2)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(6)
              .backgroundColor(this.palette.subtle);
          }
          Blank();
          Text(release.date)
            .fontSize(scaledFont(12.5, this.store.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
        .width('100%');

        Column({ space: 6 }) {
          ForEach(this.isZh() ? release.itemsZh : release.itemsEn, (bullet: string) => {
            Row({ space: 8 }) {
              Text('•')
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .fontColor(this.palette.ink3);
              Text(bullet)
                .fontSize(scaledFont(14, this.store.textSizeIndex))
                .lineHeight(scaledFont(20, this.store.textSizeIndex))
                .fontColor(this.palette.ink2)
                .layoutWeight(1);
            }
            .width('100%')
            .alignItems(VerticalAlign.Top);
          }, (bullet: string) => `${release.version}:${bullet}`);
        }
        .width('100%');
      }
      .width('100%')
      .padding(14)
      .groupCard();
    }, (release: ReleaseNoteEntry) => release.version);

    Column() {
      Column() {
        SettingsCardRow({
          icon: 'github',
          title: this.strings.whatsNewEveryRelease,
          value: 'GitHub',
          tail: 'external',
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.openExternal(YUYU_GITHUB_RELEASES_URL);
          },
        });
      }
      .groupCard();
    }
    .width('100%');
  }

  // The section title with what the size follows on the trailing side, or the way back to it.
  @Builder
  private TextSizeHeader() {
    Row() {
      Text(this.strings.settingsTextSize)
        .fontSize(scaledFont(YuyuType.section.size + 0.5, this.store.textSizeIndex))
        .fontColor(this.palette.ink3)
        .layoutWeight(1);
      if (this.store.textSizeFollowsSystem) {
        Text(this.strings.textSizeAsInSystem.replace('%s', textSizeStepName(this.strings.language, systemScaleStepIndex(this.systemFontScale))))
          .fontSize(scaledFont(YuyuType.section.size + 0.5, this.store.textSizeIndex))
          .fontColor(this.palette.ink3);
      } else {
        Text(this.strings.textSizeUseSystem)
          .fontSize(scaledFont(YuyuType.section.size + 0.5, this.store.textSizeIndex))
          .fontColor(this.palette.control)
          .onClick(() => {
            this.store.followSystemTextSize();
            this.placeSlider();
          });
      }
    }
    .width('100%')
    .padding({ left: 6, right: 6, bottom: 7 });
  }

  @Builder
  private TextSizeFooter() {
    Text(this.strings.textSizeFooter)
      .fontSize(scaledFont(12, this.store.textSizeIndex))
      .lineHeight(scaledFont(17, this.store.textSizeIndex))
      .fontColor(this.palette.faint)
      .padding({ left: 12, right: 12, top: 8 })
      .width('100%');
  }

  // A sent message and a reply at the size Kettu shows them now, as TextSizeSample on iOS.
  @Builder
  private TextSizeSample() {
    Column({ space: 9 }) {
      Row() {
        Blank();
        Column() {
          MarkdownText({
            blocks: parseMarkdown(this.strings.textSizeSampleUser),
            user: true,
            palette: this.palette,
            language: this.strings.language,
            textSizeIndex: this.store.textSizeIndex,
          });
        }
        .padding({ left: 12, right: 12, top: 7, bottom: 7 })
        .borderRadius(18)
        .backgroundColor(this.palette.card)
        .border({ width: 0.5, color: this.palette.line });
      }
      .width('100%');
      MarkdownText({
        blocks: parseMarkdown(this.strings.textSizeSampleReply),
        palette: this.palette,
        language: this.strings.language,
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(12)
    .borderRadius(12)
    .backgroundColor(this.palette.subtle);
  }

  @Builder
  private TextSizeSlider() {
    Row({ space: 12 }) {
      Text('A')
        .fontSize(13)
        .fontColor(this.palette.ink3);
      Slider({ value: this.sliderPos, min: 0, max: TEXT_SCALE_STEPS.length - 1, step: 1 })
        .layoutWeight(1)
        .selectedColor(this.palette.control)
        .onChange((val: number, mode: SliderChangeMode) => {
          this.sliderPos = Math.round(val);
          if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) {
            this.store.pinTextSize(Math.round(val));
          }
        });
      Text('A')
        .fontSize(20)
        .fontColor(this.palette.ink3);
    }
    .width('100%')
    .padding({ left: 4, right: 4 });
  }

  // HarmonyOS has no system reduce-motion switch an app can read, so this one is the app's own.
  @Builder
  private ReduceMotionRow() {
    Row({ space: 12 }) {
      Stack() {
        YuyuIcon({ icon: 'activity', iconSize: 20, tint: this.palette.iconInk });
      }
      .width(24);
      Text(this.strings.reduceMotion)
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1);
      Toggle({ type: ToggleType.Switch, isOn: this.store.reduceMotion })
        .selectedColor(this.palette.switchOn)
        .onChange((on: boolean) => {
          this.store.setReduceMotion(on);
        });
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 });
  }

  @Builder
  private AppIconRow() {
    Row({ space: 12 }) {
      Stack() {
        YuyuIcon({ icon: 'apps', iconSize: 20, tint: this.livePalette().iconInk });
      }
      .width(24);
      Text(this.strings.youAppIcon)
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .fontColor(this.livePalette().ink)
        .layoutWeight(1);
      Stack({ alignContent: Alignment.Center }) {
        Column()
          .width(22)
          .height(22)
          .borderRadius(6)
          .backgroundColor(this.selectedIconOption().bgHex)
          .border({ width: 0.5, color: this.livePalette().line });
        YuyuIcon({
          icon: this.selectedIconOption().group === 'origami' ? 'sparkles' : 'apps',
          iconSize: 12,
          tint: this.selectedIconOption().markHex,
        });
      }
      .width(22)
      .height(22);
      Text(this.isZh() ? this.selectedIconOption().nameZh : this.selectedIconOption().nameEn)
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontColor(this.livePalette().ink2);
      YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.livePalette().faint });
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 })
    .stateStyles({
      pressed: {
        .backgroundColor(this.livePalette().hover)
      },
      normal: {
        .backgroundColor(Color.Transparent)
      },
    })
    .onClick(() => {
      this.openSub('appIcon');
    });
  }

  @Builder
  private LanguageRow() {
    Row({ space: 12 }) {
      Stack() {
        YuyuIcon({ icon: 'language', iconSize: 20, tint: this.palette.iconInk });
      }
      .width(24);
      Text(this.strings.settingsLanguage)
        .fontSize(scaledFont(16, this.store.textSizeIndex))
        .fontColor(this.palette.ink)
        .layoutWeight(1);
      Text(this.languageLabel(this.store.languagePreference))
        .fontSize(scaledFont(14, this.store.textSizeIndex))
        .fontColor(this.palette.ink2)
        .maxLines(1);
      YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.faint });
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 })
    .stateStyles({
      pressed: {
        .backgroundColor(this.palette.hover)
      },
      normal: {
        .backgroundColor(Color.Transparent)
      },
    })
    .onClick(() => {
      this.openSub('language');
    });
  }

  // ============================================================================
  // Color mode previews (iOS AppearanceView.mode + PhonePreview): a small sketch of Home in each
  // mode, System split diagonally into light and dark, the chosen one ringed and checked.
  // ============================================================================

  @Builder
  private ModeThumb(kind: ThemePreference) {
    Column({ space: 9 }) {
      Column() {
        Column() {
          Column() {
            this.PhonePreviewContent(kind);
          }
          .width('100%')
          .aspectRatio(0.82)
          .borderRadius(13)
          .clip(true)
          .border({ width: 0.5, color: this.palette.lineStrong })
          .onAreaChange((_oldArea, newArea) => {
            if (typeof newArea.width === 'number' && kind === 'system') {
              this.previewWidth = newArea.width as number;
            }
          });
        }
        .padding(1.5)
        .borderRadius(15)
        .border({ width: 2, color: this.store.themePreference === kind ? this.palette.control : Color.Transparent });
      }
      .width('100%')
      .padding(5)
      .borderRadius(22)
      .backgroundColor(this.store.themePreference === kind ? this.palette.controlTint : Color.Transparent);

      Row({ space: 4 }) {
        if (this.store.themePreference === kind) {
          YuyuIcon({ icon: 'check', iconSize: 15, tint: this.palette.control });
        }
        Text(this.themeLabel(kind))
          .fontSize(scaledFont(14, this.store.textSizeIndex))
          .fontWeight(FontWeight.Medium)
          .fontColor(this.store.themePreference === kind ? this.palette.ink : this.palette.ink2);
      }
      .height(20);
    }
    .layoutWeight(1)
    .onClick(() => {
      this.store.setThemePreference(kind);
    });
  }

  @Builder
  private PhonePreviewContent(kind: ThemePreference) {
    if (kind === 'system') {
      Stack() {
        this.PhoneSketch(false);
        // System: the lower-right triangle of the diagonal from the top right corner is dark.
        Column() {
          this.PhoneSketch(true);
        }
        .width('100%')
        .height('100%')
        .clipShape(new PathShape({ commands: this.diagonalPath() }));
      }
      .width('100%')
      .height('100%');
    } else {
      this.PhoneSketch(kind === 'dark');
    }
  }

  // The triangle commands. PathShape coordinates land in px, so the measured vp box scales by
  // the display density (height follows the fixed aspect ratio of width/0.82).
  private diagonalPath(): string {
    let density = 1;
    try {
      density = Math.max(1, display.getDefaultDisplaySync().densityPixels);
    } catch {
      density = 1;
    }
    const w = Math.max(1, this.previewWidth) * density;
    const h = w / 0.82;
    return `M ${w} 0 L ${w} ${h} L 0 ${h} Z`;
  }

  @Builder
  private PhoneSketch(dark: boolean) {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        Row({ space: 4 }) {
          Column()
            .width(11)
            .height(11)
            .borderRadius(6)
            .backgroundColor(resolvePalette(dark).ink);
          Row()
            .width(34)
            .height(11)
            .borderRadius(6)
            .backgroundColor(resolvePalette(dark).subtle);
        }
        Row()
          .width('62%')
          .height(6)
          .borderRadius(3)
          .backgroundColor(resolvePalette(dark).ink)
          .margin({ top: 10 });
        ForEach([0, 1, 2], (index: number) => {
          Row({ space: 5 }) {
            Column()
              .width(10)
              .height(10)
              .borderRadius(5)
              .backgroundColor(index === 0 ? resolvePalette(dark).fox : resolvePalette(dark).subtle);
            Column({ space: 4 }) {
              Row()
                .width('100%')
                .height(4)
                .borderRadius(2)
                .backgroundColor(resolvePalette(dark).ink3);
              Row()
                .width('100%')
                .height(3)
                .borderRadius(2)
                .backgroundColor(resolvePalette(dark).subtle);
            }
            .width(index === 2 ? '52%' : '86%')
            .alignItems(HorizontalAlign.Start);
          }
          .width('100%')
          .margin({ top: 8 });
        }, (index: number) => `${index}${dark ? 'd' : 'l'}:${this.themeRev}`);
      }
      .width('100%')
      .height('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 10, right: 10, top: 11, bottom: 30 })
      .backgroundColor(resolvePalette(dark).app);

      Row({ space: 9 }) {
        Row()
          .layoutWeight(1)
          .height(15)
          .borderRadius(8)
          .backgroundColor(resolvePalette(dark).card)
          .border({ width: 0.5, color: resolvePalette(dark).line });
        Column()
          .width(15)
          .height(15)
          .borderRadius(8)
          .backgroundColor(resolvePalette(dark).control);
      }
      .width('100%')
      .padding({ left: 10, right: 10, bottom: 9 });
    }
    .width('100%')
    .height('100%')
    .clip(true);
  }

  @Builder
  private LanguageContent() {
    Column() {
      Column() {
        SettingsChoiceRow({
          title: this.strings.languageSystem,
          selected: this.store.languagePreference === 'system',
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.store.setLanguagePreference('system');
          },
        });
        this.RowDivider(14);
        SettingsChoiceRow({
          title: '简体中文',
          selected: this.store.languagePreference === 'zh-CN',
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.store.setLanguagePreference('zh-CN');
          },
        });
        this.RowDivider(14);
        SettingsChoiceRow({
          title: 'English',
          selected: this.store.languagePreference === 'en',
          palette: this.livePalette(),
          textSizeIndex: this.store.textSizeIndex,
          onTap: (): void => {
            this.store.setLanguagePreference('en');
          },
        });
      }
      .groupCard();
      SettingsGroupFooter({
        text: this.strings.languageFooter,
        palette: this.livePalette(),
        textSizeIndex: this.store.textSizeIndex,
      });
    }
    .width('100%');
  }

  @Styles
  groupCard() {
    .width('100%')
    .borderRadius(15)
    .backgroundColor(this.palette.card)
    .border({ width: 0.5, color: this.palette.line })
    .clip(true)
  }

  @Builder
  private RowDivider(indent: number = 48) {
    Divider()
      .color(this.palette.lineSubtle)
      .strokeWidth(0.5)
      .margin({ left: indent });
  }
}

// Section header over a rounded hairline card. A component, not a builder: a builder draws the text it was first
// called with and keeps it when the language changes.
@Component
struct SettingsGroupHeader {
  @Prop text: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    Text(this.text)
      .fontSize(scaledFont(YuyuType.section.size + 0.5, this.textSizeIndex))
      .fontColor(this.palette.ink3)
      .padding({ left: 6, right: 6, bottom: 7 })
      .width('100%');
  }
}

// Small note centered under the card.
@Component
struct SettingsGroupFooter {
  @Prop text: string = '';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;

  build() {
    Text(this.text)
      .fontSize(scaledFont(12, this.textSizeIndex))
      .lineHeight(scaledFont(17, this.textSizeIndex))
      .fontColor(this.palette.faint)
      .textAlign(TextAlign.Center)
      .padding({ left: 12, right: 12, top: 8 })
      .width('100%');
  }
}

// Reactive settings row component (replaces pass-by-value @Builder rows so @Observed / @StorageLink
// updates such as device name changes redraw immediately while the parent stays mounted).
@Component
struct SettingsCardRow {
  @Prop icon: string = '';
  @Prop iconTint: string = '';
  @Prop title: string = '';
  @Prop subtitle: string = '';
  @Prop value: string = '';
  @Prop expandValue: boolean = false;
  @Prop tail: 'chevron' | 'external' | 'none' = 'chevron';
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onTap: () => void = () => {};

  build() {
    Row({ space: 12 }) {
      Stack() {
        if (this.icon === 'mic') {
          SymbolGlyph($r('sys.symbol.mic')).fontSize(20).fontColor([this.palette.iconInk]);
        } else {
          YuyuIcon({
            icon: this.icon,
            iconSize: 20,
            tint: this.iconTint.length > 0 ? this.iconTint : this.palette.iconInk,
          });
        }
      }
      .width(24);
      Flex({
        wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween, alignItems: ItemAlign.Center,
        space: { main: LengthMetrics.vp(12), cross: LengthMetrics.vp(4) },
      }) {
        Column({ space: 2 }) {
          Text(this.title)
            .fontSize(scaledFont(16, this.textSizeIndex))
            .fontColor(this.palette.ink);
          if (this.subtitle.length > 0) {
            Text(this.subtitle)
              .fontSize(scaledFont(12.5, this.textSizeIndex))
              .lineHeight(scaledFont(17, this.textSizeIndex))
              .fontColor(this.palette.ink3)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis });
          }
        }
        .alignItems(HorizontalAlign.Start);
        if (this.value.length > 0) {
          Text(this.value)
            .fontSize(scaledFont(14, this.textSizeIndex))
            .fontColor(this.palette.ink2)
            .textAlign(TextAlign.End)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .constraintSize({ maxWidth: '100%' })
            .flexShrink(1)
            .flexGrow(this.expandValue ? 1 : 0);
        }
      }
      .layoutWeight(1);
      if (this.tail === 'chevron') {
        YuyuIcon({ icon: 'chevron-right', iconSize: 16, tint: this.palette.faint });
      } else if (this.tail === 'external') {
        YuyuIcon({ icon: 'external', iconSize: 14, tint: this.palette.faint });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 13, bottom: 13 })
    .stateStyles({
      pressed: {
        .backgroundColor(this.palette.hover)
      },
      normal: {
        .backgroundColor(Color.Transparent)
      },
    })
    .onClick(() => {
      this.onTap();
    });
  }
}

@Component
struct SettingsChoiceRow {
  @Prop title: string = '';
  @Prop subtitle: string = '';
  @Prop selected: boolean = false;
  @Prop palette: ThemePalette;
  @Prop textSizeIndex: number = 2;
  onTap: () => void = () => {};

  build() {
    Row({ space: 12 }) {
      Column({ space: 2 }) {
        Text(this.title)
          .fontSize(scaledFont(16, this.textSizeIndex))
          .fontColor(this.palette.ink);
        if (this.subtitle.length > 0) {
          Text(this.subtitle)
            .fontSize(scaledFont(12.5, this.textSizeIndex))
            .lineHeight(scaledFont(17, this.textSizeIndex))
            .fontColor(this.palette.ink3);
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1);
      if (this.selected) {
        YuyuIcon({ icon: 'check', iconSize: 18, tint: this.palette.control });
      }
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: this.subtitle.length > 0 ? 13 : 14, bottom: this.subtitle.length > 0 ? 13 : 14 })
    .onClick(() => {
      this.onTap();
    });
  }
}
