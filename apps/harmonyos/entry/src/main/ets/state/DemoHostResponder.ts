// Debug-only in-memory fixture host responder for emulator walkthroughs and UI verification.
// Gated strictly behind `BuildProfile.DEBUG && want.parameters['kettu_demo'] === true` in EntryAbility.

export const DEMO_MAC_HOST_ID: string = 'demo-mac-studio';
export const DEMO_LINUX_HOST_ID: string = 'demo-hk-build';
export const DEMO_PROJECT_MAIN: string = '/Users/demo/DevProjects/yuyu-code';
export const DEMO_PROJECT_HARMONY: string = '/Users/demo/DevProjects/yuyu-harmonyos';
export const DEMO_PROJECT_RELAY: string = '/Users/demo/DevProjects/relay-edge';
export const DEMO_PROJECT_CLOUD: string = '/srv/yuyu/cloud-api';
export const DEMO_PROJECT_CI: string = '/srv/yuyu/ci-runners';
export const DEMO_HERO_SESSION_RAW_ID: string = 'sess-hifi-polish';
export const DEMO_HERO_SESSION_ID: string = `${DEMO_MAC_HOST_ID}/${DEMO_HERO_SESSION_RAW_ID}`;
export const DEMO_SWARM_DONE_SESSION_RAW_ID: string = 'sess-swarm-done';
export const DEMO_SWARM_DONE_SESSION_ID: string = `${DEMO_MAC_HOST_ID}/${DEMO_SWARM_DONE_SESSION_RAW_ID}`;
export const DEMO_SUBAGENT_PARENT_RAW_ID: string = 'sess-search-page';
export const DEMO_SUBAGENT_PARENT_ID: string = `${DEMO_MAC_HOST_ID}/${DEMO_SUBAGENT_PARENT_RAW_ID}`;
export const DEMO_SUBAGENT_GATEWAY_RAW_ID: string = 'sess-gateway-models';
export const DEMO_SUBAGENT_GATEWAY_ID: string = `${DEMO_MAC_HOST_ID}/${DEMO_SUBAGENT_GATEWAY_RAW_ID}`;
export const DEMO_SUBAGENT_MANY_RAW_ID: string = 'sess-many-subagents';
export const DEMO_SUBAGENT_MANY_ID: string = `${DEMO_MAC_HOST_ID}/${DEMO_SUBAGENT_MANY_RAW_ID}`;
export const DEMO_BOT_PRIMARY_ID: string = 'bot-fox-ops';

type JsonObj = Record<string, unknown>;

interface DemoRpcEnvelope {
  id: number;
  method: string;
  params: JsonObj;
}

const DEMO_SOURCE_FILE_BOTTOM_DOCK: string = [
  '// Floating Liquid Glass bottom navigation dock for phones & folded screens.',
  'import {',
  '  BOTTOM_INSET_KEY,',
  '  NAV_INDICATOR_INSET_KEY,',
  '  SYSTEM_BOTTOM_INSET_KEY,',
  "} from '../entryability/EntryAbility';",
  "import type { ThemePalette } from '../theme/Palette';",
  "import type { YuyuStrings } from '../theme/Strings';",
  '',
  'export const BOTTOM_DOCK_HEIGHT: number = 56;',
  'export const BOTTOM_DOCK_FAB_SIZE: number = 56;',
  'export const BOTTOM_DOCK_HORIZONTAL_MARGIN: number = 16;',
  '',
  'export function computeDockBottomOffset(',
  '  bottomInset: number,',
  '  systemBottomInset: number = 0,',
  '  navIndicatorInset: number = 0,',
  '): number {',
  '  const safeSys = Number.isFinite(systemBottomInset) && systemBottomInset > 0 ? systemBottomInset : 0;',
  '  const safeNav = Number.isFinite(navIndicatorInset) && navIndicatorInset > 0 ? navIndicatorInset : 0;',
  '  if (safeSys > 0) {',
  '    return Math.round(safeSys + 10);',
  '  }',
  '  if (safeNav > 0) {',
  '    return Math.max(16, Math.round(safeNav - 4));',
  '  }',
  '  return Math.max(16, Math.round(bottomInset > 0 ? bottomInset - 4 : 16));',
  '}',
  '',
  'export function computeHdsTabBarBottomMargin(',
  '  bottomInset: number,',
  '  systemBottomInset: number = 0,',
  '): number {',
  '  if (systemBottomInset > 0) return 8;',
  '  if (bottomInset > 0) return 4;',
  '  return 12;',
  '}',
].join('\n');

const DEMO_DECISION_HTML_A: string = [
  '<!doctype html><html><body style="margin:0;padding:18px;font-family:-apple-system,sans-serif;background:#F7F8FA;color:#111827;">',
  '<div style="font-size:12px;font-weight:700;color:#2A78D6;text-transform:uppercase;letter-spacing:0.06em;">Option A · Recommended</div>',
  '<div style="font-size:17px;font-weight:700;margin:6px 0 12px;">Floating Liquid Glass Dock (24 vp)</div>',
  '<div style="height:120px;border-radius:16px;background:linear-gradient(180deg,#FFFFFF,#EEF2F7);border:1px solid #E5E7EB;position:relative;overflow:hidden;">',
  '<div style="position:absolute;left:16px;right:72px;bottom:14px;height:40px;border-radius:20px;background:rgba(255,255,255,0.88);border:1px solid #D1D5DB;display:flex;align-items:center;justify-content:space-around;font-size:12px;font-weight:600;box-shadow:0 4px 12px rgba(0,0,0,0.08);">',
  '<span style="color:#111827;background:#FFFFFF;padding:5px 10px;border-radius:14px;">Sessions</span><span style="color:#6B7280;">Artifacts</span><span style="color:#6B7280;">Usage</span></div>',
  '<div style="position:absolute;right:16px;bottom:14px;width:40px;height:40px;border-radius:20px;background:#FFFFFF;border:1px solid #D1D5DB;display:flex;align-items:center;justify-content:center;font-weight:700;box-shadow:0 4px 12px rgba(0,0,0,0.08);">✎</div>',
  '</div><p style="font-size:12px;color:#4B5563;margin:10px 0 0;">Single-applied inset above gesture pill, matching iOS 24 pt & Android 26 dp.</p></body></html>',
].join('');

const DEMO_DECISION_HTML_B: string = [
  '<!doctype html><html><body style="margin:0;padding:18px;font-family:-apple-system,sans-serif;background:#F7F8FA;color:#111827;">',
  '<div style="font-size:12px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.06em;">Option B · Compact</div>',
  '<div style="font-size:17px;font-weight:700;margin:6px 0 12px;">Edge-Anchored Classic Bar (0 vp)</div>',
  '<div style="height:120px;border-radius:16px;background:linear-gradient(180deg,#FFFFFF,#EEF2F7);border:1px solid #E5E7EB;position:relative;overflow:hidden;">',
  '<div style="position:absolute;left:0;right:0;bottom:0;height:44px;background:#FFFFFF;border-top:1px solid #E5E7EB;display:flex;align-items:center;justify-content:space-around;font-size:12px;font-weight:600;">',
  '<span style="color:#2A78D6;">Sessions</span><span style="color:#6B7280;">Artifacts</span><span style="color:#6B7280;">Routines</span><span style="color:#6B7280;">Usage</span></div>',
  '</div><p style="font-size:12px;color:#4B5563;margin:10px 0 0;">Full-bleed classic bar without floating glass separation or detached compose CTA.</p></body></html>',
].join('');

const DEMO_ARTIFACT_HTML: string = [
  '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  '<style>body{font-family:-apple-system,sans-serif;margin:0;padding:20px;background:#F9FAFB;color:#111827}',
  '.card{background:#FFF;border:1px solid #E5E7EB;border-radius:14px;padding:16px;margin-bottom:12px}',
  '.kpi{display:flex;gap:12px}.kpi>div{flex:1;background:#F3F4F6;border-radius:10px;padding:12px}',
  '.v{font-size:22px;font-weight:700;color:#2A78D6}.l{font-size:12px;color:#6B7280}</style></head><body>',
  '<h2 style="margin:0 0 12px;">HarmonyOS Hi-Fi Verification Report</h2>',
  '<div class="card"><div class="kpi"><div><div class="v">465/465</div><div class="l">yuyu_kit Tests</div></div>',
  '<div><div class="v">413</div><div class="l">ArkTS Modules</div></div>',
  '<div><div class="v">0</div><div class="l">Runtime Crashes</div></div></div></div>',
  '<div class="card"><strong>Build Status</strong><p style="color:#4B5563;font-size:14px;">Signed-free debug HAP assembled cleanly via hvigorw on HarmonyOS NEXT API 23.</p></div>',
  '</body></html>',
].join('');

export interface DemoPairedHostSeed {
  id: string;
  hostKey: string;
  name: string;
  platform: string;
  version: string;
  route: 'direct' | 'relay';
  addresses: Array<{ host: string; port: number }>;
  relay: {
    id: string;
    urls: string[];
    own?: { url: string; pin?: string };
  };
}

export function createDemoPairedHosts(): DemoPairedHostSeed[] {
  const macHost: DemoPairedHostSeed = {
    id: DEMO_MAC_HOST_ID,
    hostKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    name: 'Demo Mac Studio',
    platform: 'darwin',
    version: '0.1.24',
    route: 'direct',
    addresses: [{ host: '192.168.1.42', port: 9876 }],
    relay: {
      id: 'demo-mac-relay',
      urls: ['https://yuyu-code-relay.anzhiyu.com'],
    },
  };
  const linuxHost: DemoPairedHostSeed = {
    id: DEMO_LINUX_HOST_ID,
    hostKey: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
    name: 'HK Build Server',
    platform: 'linux',
    version: '0.1.24',
    route: 'relay',
    addresses: [{ host: '10.20.0.14', port: 9876 }],
    relay: {
      id: 'demo-hk-relay',
      urls: ['https://yuyu-code-relay.anzhiyu.com'],
      own: { url: 'https://relay.example.com', pin: 'sha256/kettuDemoPin01' },
    },
  };
  return [macHost, linuxHost];
}

function parseEnvelope(rawJson: string): DemoRpcEnvelope | null {
  try {
    const parsed = JSON.parse(rawJson) as JsonObj;
    const id = typeof parsed['id'] === 'number' ? Math.round(parsed['id'] as number) : 0;
    const method = typeof parsed['method'] === 'string' ? (parsed['method'] as string) : '';
    const paramsVal = parsed['params'];
    const params: JsonObj =
      paramsVal !== null && typeof paramsVal === 'object' && !Array.isArray(paramsVal)
        ? (paramsVal as JsonObj)
        : {};
    if (id <= 0 || method.length === 0) return null;
    return { id, method, params };
  } catch {
    return null;
  }
}

function okResponse(id: number, result: unknown): string {
  return JSON.stringify({ type: 'response', id, result });
}

export class DemoHostResponder {
  private readonly hostId: string;
  private readonly isMac: boolean;
  private readonly baseNow: number;
  private decisionAnswer: JsonObj | null = null;
  private decisionStatus: string = 'waiting';
  private verifierApprovalState: 'pending' | 'approved' | 'rejected' = 'pending';
  private readmeApprovalState: 'pending' | 'approved' | 'rejected' = 'pending';
  private activeThemeId: string = 'kettu-default';
  private installedThemes: JsonObj[];
  private routinesState: JsonObj[];
  private readonly botsState: JsonObj;
  private syncEnabled: boolean = true;
  private syncLastAt: number;
  private memoryEnabled: boolean = true;
  private memoryDefaultBackend: string = 'builtin';
  private memoryLayerOverrides: Record<string, string | null> = {};
  private fileTexts: Record<string, string> = {};
  private sessionQueues: Map<string, JsonObj[]> = new Map();
  private sessionSeqs: Map<string, number> = new Map();
  private pendingEvents: string[] = [];
  private demoQueueCounter: number = 0;
  private disabledAgents: string[] = [];
  private providers: JsonObj[] = [];
  private agentProviders: Record<string, JsonObj> = {};

  constructor(hostId: string) {
    this.hostId = hostId;
    this.isMac = hostId === DEMO_MAC_HOST_ID;
    this.baseNow = Date.now();
    this.syncLastAt = this.baseNow - 120000;
    this.fileTexts['entry/src/main/ets/components/BottomNavDock.ets'] = DEMO_SOURCE_FILE_BOTTOM_DOCK;
    this.installedThemes = this.buildInitialThemes();
    this.routinesState = this.buildInitialRoutines();
    this.botsState = this.buildInitialBots();
    this.providers = this.buildInitialProviders();
    this.agentProviders = this.buildInitialAgentProviders();
  }

  handle(rawJson: string): string | null {
    const env = parseEnvelope(rawJson);
    if (env === null) return null;
    const result = this.dispatch(env.method, env.params);
    return okResponse(env.id, result);
  }

  drainPushEvents(): string[] {
    if (this.pendingEvents.length === 0) return [];
    const out = this.pendingEvents.slice();
    this.pendingEvents = [];
    return out;
  }

  private dispatch(method: string, params: JsonObj): unknown {
    switch (method) {
      case 'host.info':
        return this.hostInfo();
      case 'settings.get':
        return this.hostSettings();
      case 'settings.update': {
        const patch = params['patch'] as JsonObj | undefined;
        const disabled = patch?.['disabledAgents'];
        if (Array.isArray(disabled) && disabled.every((id: string): boolean => typeof id === 'string')) {
          this.disabledAgents = disabled;
        }
        return this.hostSettings();
      }
      case 'remote.overview':
        return this.remoteOverview();
      case 'remote.status':
        return this.remoteStatus();
      case 'remote.activity':
        return this.remoteActivity(params.id === 'demo-harmony-phone');
      case 'remote.pendingDiscovery':
        return null;
      case 'forwards.status':
        return this.forwardsStatus();
      case 'forwards.disconnectAll':
        return { enabled: true, activeTunnels: [] };
      case 'forwards.listPorts':
        return [
          { port: 3000, host: '127.0.0.1', process: 'next-server' },
          { port: 5173, host: '127.0.0.1', process: 'vite' },
          { port: 8080, host: '::1', process: 'node' },
        ];
      case 'forwards.discover':
        return {
          ports: [
            { port: 3000, host: '127.0.0.1', label: 'Next.js Dev Server' },
            { port: 5173, host: '127.0.0.1', label: 'Vite Preview' },
            { port: 8080, host: '127.0.0.1', label: 'Relay Gateway' },
          ],
        };
      case 'inbox.status':
        return this.inboxStatus();
      case 'host.load.get':
      case 'host.load.watch':
        return this.hostLoad();
      case 'host.load.unwatch':
        return { ok: true };
      case 'updates.runningWork':
        return { sessions: [], terminals: [] };
      case 'updates.status':
        return {
          state: 'upToDate',
          currentVersion: '0.1.24',
          checkedAt: this.baseNow - 180000,
          autoCheck: true,
        };
      case 'diagnostics.status':
        return { verbose: false, recording: false, logBytes: 412600 };
      case 'computer.status':
        return {
          enabled: this.isMac,
          permission: this.isMac ? 'granted' : 'unsupported',
          active: false,
          allowedApps: [
            { id: 'com.apple.Safari', name: 'Safari', allowed: true },
            { id: 'com.huawei.deveco', name: 'DevEco Studio', allowed: true },
          ],
        };
      case 'sharing.status':
        return {
          enabled: true,
          target: 'kettu',
          published: [
            { id: 'art-hifi-report', title: 'HarmonyOS Hi-Fi Verification Report', access: 'public', url: 'https://yuyu-code-pages.anzhiyu.com/s/hifi-report', visitors: 42 },
          ],
        };
      case 'plugins.list':
        return this.installedPlugins();
      case 'notifications.get':
        return {
          enabled: true,
          approval: true,
          question: true,
          finished: true,
          error: true,
          usage: { enabled: true, alert: true },
        };
      case 'sessions.idleRelease':
        return { enabled: true, minutes: 30, rules: [] };
      case 'agents.list':
        return this.agentsList();
      case 'agents.options':
        return this.agentsOptions();
      case 'agents.check':
        return this.agentsList();
      case 'agents.environment':
        return {
          platform: this.isMac ? 'darwin' : 'linux',
          arch: 'arm64',
          shell: '/bin/zsh',
          nodeVersion: '22.14.0',
          gitVersion: '2.47.1',
          homeDir: this.isMac ? '/Users/demo' : '/home/builder',
        };
      case 'agents.detectedPrograms':
        return { programs: ['git', 'node', 'npm', 'hvigorw', 'hdc', 'python3'] };
      case 'agents.lightAgents':
        return [{ id: 'claude-code', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }];
      case 'agents.claudeSettings':
        return { defaultWindow: 200000, compact: [], promptCacheTtl: '1h' };
      case 'agents.autoCompact':
        return {
          unit: 'window', min: 100000, max: 1000000, all: 200000, allOther: null,
          models: [{ model: 'claude-opus-5-6', name: 'Opus 5.6', value: 400000, other: null }], file: null,
        };
      case 'agents.refreshAccount':
        return { ok: true };
      case 'projects.list':
        return this.projectsList();
      case 'projects.noProject':
        return this.isMac ? { count: 1, sidebarPins: true } : { count: 0 };
      case 'projects.pin':
        return { ok: true };
      case 'sessions.list':
        return this.sessionsList();
      case 'sessions.archived':
        return [];
      case 'sessions.subagents':
        return this.subSessionsList();
      case 'sessions.requests':
        return this.sessionRequests(String(params['sessionId'] ?? ''));
      case 'sessions.open':
      case 'sessions.snapshot':
        return this.sessionSnapshot(String(params['sessionId'] ?? DEMO_HERO_SESSION_RAW_ID));
      case 'sessions.send':
      case 'sessions.config':
      case 'sessions.read':
      case 'sessions.pin':
      case 'sessions.archive':
      case 'sessions.unarchive':
        return { ok: true };
      case 'tasks.update':
        return { ok: true };
      case 'sessions.queue':
        return this.enqueueDemoMessage(params);
      case 'sessions.unqueue':
        return this.unqueueDemoMessage(params);
      case 'sessions.moveQueued':
        return this.moveDemoQueued(params);
      case 'permissions.respond':
        return this.respondPermission(params);
      case 'sessions.outline':
        return {
          entries: [
            { id: 'e-u1', title: 'Audit HarmonyOS bottom dock inset (#121) & Decision UI', kind: 'user', at: this.baseNow - 600000 },
            { id: 'e-a1', title: 'Resolved HdsTabs double-inset & built visual decision card', kind: 'agent', at: this.baseNow - 520000 },
            { id: 'e-dec1', title: 'Choose floating dock geometry for HarmonyOS phones', kind: 'decision', at: this.baseNow - 480000 },
          ],
        };
      case 'sessions.viewers':
        return { viewers: [{ id: 'demo-mac-ui', name: 'Demo Mac Studio', kind: 'desktop' }] };
      case 'sessions.modelRequestsOverview':
      case 'sessions.modelRequestsOverview': {
        const sid = String(params['sessionId'] ?? '');
        if (sid === 'sub-just-started') return { source: 'live', requests: 0 };
        if (sid === 'sub-plan-search') return { source: 'live', requests: 14, costUsd: 0.18, input: 42100, cacheRead: 27800, cacheWrite: 1700, output: 3820 };
        if (sid === 'sub-compare-api') return { source: 'live', requests: 6, costUsd: 0.04, input: 24600, cacheRead: 18000, cacheWrite: 800, output: 1940 };
        if (sid === 'sub-review-utils') return { source: 'live', requests: 19, costUsd: 0.31, input: 247000, cacheRead: 196000, cacheWrite: 6400, output: 8120 };
        return { source: 'live', requests: 14, costUsd: 0.42, input: 184200, cacheRead: 162100, cacheWrite: 18400, output: 11840 };
      }
      case 'sessions.modelRequests':
        return { source: 'live', turns: [] };
      case 'decisions.answer':
        return this.answerDecision(params);
      case 'decisions.undo':
        this.decisionAnswer = null;
        this.decisionStatus = 'waiting';
        return { undone: true };
      case 'bots.list':
        return this.botsState;
      case 'bots.newChat':
        return this.newBotChat(String(params['botId'] ?? ''));
      case 'bots.groups':
        return { pins: {} };
      case 'bots.pin':
        return { pins: {} };
      case 'bots.get':
        return this.botById(String(params['botId'] ?? DEMO_BOT_PRIMARY_ID));
      case 'bots.channelsList':
        return this.botChannelsList();
      case 'bots.listTargets':
        return this.botTargetsList();
      case 'bots.memoryProposals':
        return this.botMemoryProposals();
      case 'bots.spaceList':
        return this.botSpaceList();
      case 'bots.workspaceList':
        return this.botWorkspaceList();
      case 'bots.workspaceRead':
        return {
          path: String(params['path'] ?? 'checklist.md'),
          text: '# Release Gate Checklist\n- [x] yuyu_kit 465/465 passed\n- [x] hvigorw assembleHap succeeded\n- [x] Verify Huawei_Phone Light/Dark ZH/EN\n',
          size: 142,
        };
      case 'bots.routines':
        return { routines: this.routinesState.slice(0, 2) };
      case 'artifacts.list':
        return params['deleted'] === true ? [] : this.artifactsList();
      case 'artifacts.read':
        return this.readArtifact(String(params['id'] ?? 'art-hifi-report'));
      case 'artifacts.versions':
        return [
          { version: 3, note: 'Added real emulator screenshots & #121 inset verification', createdAt: this.baseNow - 900000 },
          { version: 2, note: 'Updated ArkTS 1.1 build metrics', createdAt: this.baseNow - 7200000 },
          { version: 1, note: 'Initial HarmonyOS Hi-Fi verification draft', createdAt: this.baseNow - 86400000 },
        ];
      case 'artifacts.comments':
        return [];
      case 'artifacts.consents':
        return [];
      case 'routines.list':
        return { problem: null, routines: this.routinesState };
      case 'routines.runs':
        return {
          runs: [
            { id: 'run-1', routineId: String(params['routineId'] ?? 'rt-daily-pr'), status: 'succeeded', startedAt: this.baseNow - 3600000, endedAt: this.baseNow - 3542000, output: 'Reviewed 6 PRs, zero blockers' },
            { id: 'run-2', routineId: String(params['routineId'] ?? 'rt-daily-pr'), status: 'succeeded', startedAt: this.baseNow - 90000000, endedAt: this.baseNow - 89910000, output: 'Reviewed 4 PRs, flagged 1 lint warning' },
          ],
          hasMore: false,
        };
      case 'routines.update':
        return this.updateRoutine(params);
      case 'workflows.list':
        return this.workflowsList();
      case 'workflows.suggestions':
        return [];
      case 'tasks.list':
        return this.tasksList();
      case 'usage.summary':
        return this.usageSummary(params);
      case 'usage.total':
        return this.usageTotal();
      case 'usage.status':
        return this.usageStatus();
      case 'usage.sync':
        return { ok: true };
      case 'files.list':
        return this.filesList();
      case 'files.read':
        return this.filesRead(String(params['path'] ?? 'entry/src/main/ets/components/BottomNavDock.ets'));
      case 'files.write': {
        const p = String(params['path'] ?? '');
        const txt = typeof params['text'] === 'string' ? (params['text'] as string) : '';
        if (p.length > 0) this.fileTexts[p] = txt;
        return { path: p, version: 'v2', size: txt.length };
      }
      case 'files.search':
        return {
          matches: [
            { path: 'entry/src/main/ets/components/BottomNavDock.ets', line: 14, text: 'export function computeDockBottomOffset(' },
            { path: 'entry/src/main/ets/pages/Index.ets', line: 3069, text: 'barBottomMargin: this.hdsTabBarBottomMargin(),' },
          ],
          truncated: false,
        };
      case 'git.status':
        return {
          isRepo: true,
          branch: 'feat/harmony-full-hifi-sync',
          head: { branch: 'feat/harmony-full-hifi-sync', oid: null, detached: false },
          changes: { staged: 3, unstaged: 2, untracked: 1, conflicted: 0, changed: 6 },
          ahead: 2,
          behind: 0,
          staged: 3,
          unstaged: 2,
          untracked: 1,
          clean: false,
          hasRemote: true,
          remoteUrl: 'https://github.com/yuyu-works/yuyu-code.git',
        };
      case 'git.changes':
        return [
          { path: 'entry/src/main/ets/components/BottomNavDock.ets', status: 'modified', insertions: 28, deletions: 6 },
          { path: 'entry/src/main/ets/components/TabTopBar.ets', status: 'modified', insertions: 14, deletions: 4 },
          { path: 'entry/src/main/ets/pages/Index.ets', status: 'modified', insertions: 42, deletions: 11 },
          { path: 'entry/src/main/ets/pages/SessionDetailPage.ets', status: 'modified', insertions: 19, deletions: 5 },
        ];
      case 'git.diff':
        return {
          path: String(params['path'] ?? 'entry/src/main/ets/components/BottomNavDock.ets'),
          oldText: 'barBottomMargin: this.bottomInset + 12,',
          newText: 'barBottomMargin: this.hdsTabBarBottomMargin(),',
          binary: false,
          tooLarge: false,
        };
      case 'git.branches':
        return {
          current: 'feat/harmony-full-hifi-sync',
          branches: ['main', 'feat/harmony-full-hifi-sync', 'fix/bottom-dock-inset', 'feat/theme-library'],
        };
      case 'git.currentPullRequest':
        return {
          url: 'https://github.com/yuyu-works/yuyu-code/pull/248',
          owner: 'yuyu-works',
          repo: 'yuyu-code',
          number: 248,
          title: 'feat: HarmonyOS NEXT Hi-Fi Sync & Real Emulator Polish',
          state: 'OPEN',
          head: 'feat/harmony-full-hifi-sync',
          base: 'main',
          checksState: 'SUCCESS',
          checksPassed: 6,
          checksFailed: 0,
          checksPending: 0,
          additions: 412,
          deletions: 88,
          changedFiles: 14,
          authorLogin: 'demo',
        };
      case 'git.tools':
        return { git: true, gh: true, ghAuthenticated: true };
      case 'terminals.list':
        return [
          { id: 'term-1', projectPath: DEMO_PROJECT_HARMONY, shell: '/bin/zsh', title: 'hvigorw assembleHap', busy: false, exitCode: 0, sessionId: DEMO_HERO_SESSION_RAW_ID },
          { id: 'term-2', projectPath: DEMO_PROJECT_MAIN, shell: '/bin/zsh', title: 'hdc hilog watcher', busy: true, sessionId: DEMO_HERO_SESSION_RAW_ID },
        ];
      case 'terminals.attach':
        return { cols: 80, rows: 24, replay: '$ hvigorw assembleHap --mode module\n> hvigor BUILD SUCCESSFUL in 56s\n$ hdc install -r entry-default-unsigned.hap\ninstall bundle successfully.\n$ ' };
      case 'browser.tabs':
        return [
          { id: 'tab-1', title: 'Yuyu Code Hi-Fi Preview · localhost:3000', url: 'http://localhost:3000/harmonyos', active: true },
          { id: 'tab-2', title: 'HarmonyOS ArkUI Docs', url: 'https://developer.huawei.com/consumer/cn/doc/', active: false },
        ];
      case 'devices.list':
        return [
          { id: 'emu-phone-1', name: 'Huawei Mate 90 Pro (Emulator)', platform: 'harmonyos', state: 'connected', kind: 'emulator', sessionId: DEMO_HERO_SESSION_RAW_ID },
          { id: 'emu-fold-1', name: 'Huawei Mate X8 (Foldable)', platform: 'harmonyos', state: 'available', kind: 'emulator' },
        ];
      case 'devices.watchList':
      case 'devices.unwatchList':
        return null;
      case 'devices.environment':
        return { adb: true, hdc: true, simctl: true };
      case 'devices.allowed':
        return { allowed: true };
      case 'providers.list':
        return this.providers;
      case 'providers.presets':
        return this.providerPresets();
      case 'providers.discover':
        return [
          {
            id: 'env-deepseek', agentId: 'opencode', sourceFile: '/Users/demo/.config/opencode/opencode.json',
            protocol: 'chat', baseUrl: 'https://api.deepseek.com/v1', hostLabel: 'api.deepseek.com/v1',
            keyFound: true, keyLast4: '71BD', matchedPresetId: 'deepseek', matchedPresetName: 'DeepSeek',
          },
        ];
      case 'providers.create':
        return this.createProvider(params);
      case 'providers.update':
        return this.updateProvider(String(params['providerId'] ?? ''), (params['patch'] as JsonObj | undefined) ?? {});
      case 'agentProviders.listAll':
        return this.agentProviders;
      case 'agentProviders.get':
        return this.agentProvidersOf(params);
      case 'agentProviders.setSelected':
        return this.changeAgentProviders(params, { bindings: params['selections'] ?? [] });
      case 'agentProviders.disconnect': {
        const bindings = this.agentProvidersOf(params)['bindings'] as JsonObj[];
        return this.changeAgentProviders(params, {
          bindings: bindings.filter((b: JsonObj): boolean => b['providerId'] !== params['providerId']),
        });
      }
      case 'agentProviders.setDefault':
        return this.changeAgentProviders(params, { defaultSelection: params['choice'] ?? null });
      case 'agentProviders.setOfficialDisabled':
        return this.changeAgentProviders(params, { officialDisabled: params['disabled'] === true });
      case 'sessions.setProvider':
        return {
          applied: params['sameProtocol'] === true ? 'next-turn' : 'in-place',
          provider: params['provider'] ?? null,
          pending: false,
        };
      case 'providers.test':
        return { outcome: 'ok', isLocal: false, latencyMs: 142, httpStatus: 200, models: [], message: null };
      case 'providers.refreshBalance':
        return { total: 42.8, limit: 100, currency: 'USD', fetchedAt: this.baseNow, error: null };
      case 'sshVault.get':
        return this.sshVaultSnapshot();
      case 'ssh.listLeases':
        return this.sshLeases();
      case 'ssh.listForwards':
        return [];
      case 'sshVault.queryAudit':
        return [];
      case 'sync.status':
        return this.cloudSyncState();
      case 'sync.now':
        this.syncLastAt = Date.now();
        return this.cloudSyncState();
      case 'sync.setEnabled':
        this.syncEnabled = params['enabled'] !== false;
        return this.cloudSyncState();
      case 'themes.get':
        return {
          installed: this.installedThemes,
          failed: [],
          failedPlugins: [],
        };
      case 'themes.installMarketplace':
        return this.installMarketplaceThemeDemo(params);
      case 'themes.add':
        return this.addCustomThemeDemo(params);
      case 'themes.replace':
        return { status: 'installed', id: this.installedThemes[0] ? String(this.installedThemes[0]['id']) : 'nordic-frost', ignored: [], show: null };
      case 'themes.remove':
        return this.removeThemeDemo(String(params['id'] ?? ''));
      case 'themes.asset':
        return null;
      case 'market.community':
        return this.marketCommunity();
      case 'market.communityListing':
        return this.marketCommunityListing(String(params['id'] ?? ''));
      case 'market.skills':
        return this.marketSkills();
      case 'market.catalog':
        return this.marketCatalog();
      case 'market.mcpChecks':
        return { 'mcp-kettu': { ok: true, toolCount: 18, checkedAt: this.baseNow }, 'mcp-github': { ok: true, toolCount: 24, checkedAt: this.baseNow } };
      case 'market.heldKeys':
        return {};
      case 'market.connections':
        return { 'mcp-kettu': { state: 'connected' }, 'mcp-github': { state: 'connected' } };
      case 'market.mcpToolChanges':
        return [];
      case 'market.discoverMcp':
        return { rows: [] };
      case 'market.communityInstalled':
        return { items: [] };
      case 'market.ownPlugins':
        return { plugins: [] };
      case 'market.checkSkillUpdates':
        return { updates: [] };
      case 'market.published':
        return { items: [] };
      case 'market.builtinSkills':
        return { skills: [], disabled: [] };
      case 'memory.overview':
        return this.memoryOverviewResult();
      case 'memory.list':
        return this.memoryEntriesForScope(params['scope']);
      case 'memory.query':
        return this.memoryQueryResult(params);
      case 'memory.get':
        return this.memoryGetResult(params);
      case 'memory.setEnabled':
        this.memoryEnabled = params['enabled'] === true;
        return { ok: true };
      case 'memory.setProviders':
        return this.setMemoryProvidersResult(params);
      case 'memory.backendStatus':
        return this.memoryBackendStatusResult(params);
      case 'star.status':
        return { starred: true, starCount: 12840 };
      default:
        return {};
    }
  }

  private hostInfo(): JsonObj {
    return {
      name: this.isMac ? 'Demo Mac Studio' : 'HK Build Server',
      system: this.isMac ? 'macOS 15.4' : 'Ubuntu 24.04 LTS',
      platform: this.isMac ? 'darwin' : 'linux',
      arch: 'arm64',
      version: '0.1.24',
      kind: this.isMac ? 'desktop' : 'daemon',
      deviceId: this.isMac ? 'mac-studio-01' : 'hk-build-02',
      cloudEnabled: true,
      computerUse: this.isMac,
      account: { email: 'demo@anzhiyu.com' },
      sharing: true,
      remoteDataControl: true,
      configSync: true,
    };
  }

  private hostSettings(): JsonObj {
    return {
      disabledAgents: this.disabledAgents,
      general: {
        promptSuggestions: true,
        lightModel: { agentId: 'claude-code', model: 'claude-haiku-4-5' },
      },
      remote: {
        enabled: true,
        name: this.isMac ? 'Demo Mac Studio' : 'HK Build Server',
        terminal: true,
        direct: { enabled: true, web: false, port: 9876, addresses: [] },
        relay: true,
        relayMode: 'priority',
        officialRelay: true,
        communityRelay: true,
        ownRelays: this.isMac ? [] : [{ id: 'demo-own', name: null, url: 'https://relay.example.com', pin: null, enabled: true }],
        relayOrder: this.isMac ? ['official', 'community'] : ['own:demo-own', 'official', 'community'],
        ownRelayEnabled: !this.isMac,
        ownRelay: this.isMac ? null : { url: 'https://relay.example.com', pin: null },
        discoverable: true,
        preventSleep: this.isMac ? 'ac' : 'off',
        allowUserForwards: true,
        allowLanForwards: false,
        inbox: { dir: null, requireConfirm: false },
      },
      harness: { defaultAgent: 'claude-code' },
      proxy: { enabled: false },
      terminal: { shell: '/bin/zsh' },
      git: { autoFetch: true },
    };
  }

  private relayRegionsList(): JsonObj[] {
    return [
      { id: 'main', name: 'Global Auto', names: { 'zh-CN': '全球智能路由', en: 'Global Auto' }, url: 'https://yuyu-code-relay.anzhiyu.com', state: 'connected', latencyMs: 18 },
      { id: 'ap-east', name: 'Hong Kong', names: { 'zh-CN': '中国香港', en: 'Hong Kong' }, url: 'https://hk.yuyu-code-relay.anzhiyu.com', state: 'connected', latencyMs: 14 },
      { id: 'ap-northeast', name: 'Tokyo', names: { 'zh-CN': '东京', en: 'Tokyo' }, url: 'https://tyo.yuyu-code-relay.anzhiyu.com', state: 'ready', latencyMs: 42 },
      { id: 'us-west', name: 'San Jose', names: { 'zh-CN': '圣何塞', en: 'San Jose' }, url: 'https://sjc.yuyu-code-relay.anzhiyu.com', state: 'ready', latencyMs: 128 },
    ];
  }

  private remoteStatus(): JsonObj {
    return {
      state: 'running',
      hostName: this.isMac ? 'Demo Mac Studio' : 'HK Build Server',
      systemName: this.isMac ? 'macOS 15.4' : 'Ubuntu 24.04',
      service: this.isMac ? false : { kind: 'daemon' },
      direct: {
        state: this.isMac ? 'listening' : 'ready',
        port: 9876,
        addresses: this.isMac ? ['192.168.1.42:9876'] : ['10.20.0.14:9876'],
      },
      relay: {
        state: 'connected',
        available: this.relayRegionsList(),
        own: this.isMac
          ? { state: 'off', url: '' }
          : { state: 'connected', url: 'https://relay.example.com', pinned: true, keyTail: '9F4A' },
      },
      online: ['demo-harmony-phone', 'mac-client-01'],
      devices: [
        { id: 'demo-harmony-phone', name: 'HUAWEI Mate 90 Pro', platform: 'harmonyos', kind: 'harmonyos', online: true, addedAt: this.baseNow - 864000000, lastSeenAt: this.baseNow },
        { id: 'ios-iphone-16', name: 'iPhone 16 Pro', platform: 'ios', kind: 'ios', online: false, addedAt: this.baseNow - 1728000000, lastSeenAt: this.baseNow - 5400000 },
        { id: 'android-pixel-8', name: 'Pixel 8 Pro', platform: 'android', kind: 'android', online: false, addedAt: this.baseNow - 2592000000, lastSeenAt: this.baseNow - 14400000 },
      ],
    };
  }

  private remoteOverview(): JsonObj {
    return {
      status: this.remoteStatus(),
      activeSessions: this.isMac ? 4 : 2,
      activeClients: 1,
    };
  }

  private remoteActivity(thisDevice: boolean): JsonObj[] {
    const now = this.baseNow;
    if (!thisDevice) {
      return [{ at: now - 5400000, kind: 'connected' }, { at: now - 1728000000, kind: 'paired' }];
    }
    return [
      { at: now - 60000, kind: 'connected' },
      { at: now - 3600000, kind: 'session-created', sessionId: DEMO_HERO_SESSION_RAW_ID, title: 'Polish the home screen' },
      { at: now - 7200000, kind: 'terminal-opened', projectPath: this.isMac ? DEMO_PROJECT_MAIN : DEMO_PROJECT_CLOUD },
      { at: now - 864000000, kind: 'paired' },
    ];
  }

  private forwardsStatus(): JsonObj {
    return {
      enabled: true,
      activeTunnels: [
        {
          id: 'tun-3000',
          deviceId: 'demo-harmony-phone',
          deviceName: 'HUAWEI Mate 90 Pro',
          host: '127.0.0.1',
          port: 3000,
          via: 'direct',
          relayLabel: null,
          openedAt: this.baseNow - 300000,
        },
      ],
    };
  }

  private inboxStatus(): JsonObj {
    const dir = this.isMac ? '/Users/demo/Downloads/Yuyu Inbox' : '/home/demo/Downloads/Yuyu Inbox';
    return {
      resolvedDir: dir,
      defaultDir: dir,
      isCustomDir: false,
      freeBytes: 128_500_000_000,
      requireConfirm: false,
      minFreeBytes: 536_870_912,
      activeTransfers: 0,
      recent: [
        {
          transferId: 'demo-drop-1',
          filename: 'design-notes.pdf',
          savedPath: `${dir}/design-notes.pdf`,
          sizeBytes: 2_450_000,
          deviceId: 'demo-harmony-phone',
          deviceName: 'HUAWEI Mate 90 Pro',
          receivedAt: this.baseNow - 120000,
          sha256Verified: true,
        },
      ],
    };
  }

  private hostLoad(): JsonObj {
    return {
      at: Date.now(),
      cpuPercent: this.isMac ? 28.4 : 41.2,
      memory: {
        usedBytes: this.isMac ? 41800000000 : 12400000000,
        totalBytes: this.isMac ? 68719476736 : 34359738368,
        usedPercent: this.isMac ? 60.8 : 36.1,
      },
      disk: {
        usedBytes: 420000000000,
        totalBytes: 1000000000000,
        usedPercent: 42.0,
      },
      network: { rxBytesPerSec: 184000, txBytesPerSec: 62000 },
      io: { readBytesPerSec: 4200000, writeBytesPerSec: 1100000 },
      uptimeSec: this.isMac ? 412800 : 1984200,
      loadAvg: this.isMac ? [2.14, 1.88, 1.65] : [1.42, 1.35, 1.28],
    };
  }

  private installedPlugins(): JsonObj[] {
    return [
      { id: 'kettu-figma', name: 'Figma Bridge', version: '1.4.2', enabled: true, description: 'Inspect design frames & tokens directly from sessions' },
      { id: 'kettu-github', name: 'GitHub Workflows', version: '2.1.0', enabled: true, description: 'Review PR checks, comments, and CI logs' },
    ];
  }

  private agentsList(): JsonObj[] {
    const now = this.baseNow;
    const agents: JsonObj[] = [
      {
        id: 'claude-code',
        harnessId: 'claude-code',
        name: 'Claude Code',
        color: 'teal',
        state: 'ready',
        registered: true,
        cliInstalled: true,
        forkSession: true,
        version: '2.1.8',
        capabilities: { rewind: true, reports: true, forkSession: true },
        account: { kind: 'account', label: 'Claude Max', email: 'demo@anzhiyu.com', tier: '5x' },
        limits: [
          { window: 'five_hour', label: '5-hour', usedPercent: 38, resetsAt: now + 8400000, state: 'ok', observedAt: now },
          { window: 'seven_day', label: 'Weekly', usedPercent: 62, resetsAt: now + 241200000, state: 'ok', observedAt: now },
        ],
        balances: [
          { label: 'Extra usage', amount: 14.5, currency: 'USD' },
        ],
      },
      {
        id: 'claude-code~work',
        harnessId: 'claude-code',
        name: 'Claude Code (Work)',
        color: 'violet',
        state: 'ready',
        registered: true,
        cliInstalled: true,
        forkSession: true,
        version: '2.1.8',
        capabilities: { rewind: true, reports: true, forkSession: true },
        account: { kind: 'account', label: 'Work Team', email: 'work@example.test', tier: 'Team' },
        limits: [
          { window: 'five_hour', label: '5-hour', usedPercent: 18, resetsAt: now + 9600000, state: 'ok', observedAt: now },
        ],
        balances: [],
      },
      {
        id: 'codex',
        harnessId: 'codex',
        name: 'Codex',
        state: 'ready',
        registered: true,
        cliInstalled: true,
        version: '0.14.2',
        capabilities: { rewind: true, reports: true },
        account: { kind: 'account', label: 'ChatGPT Pro', email: 'demo@anzhiyu.com', tier: 'Pro' },
        limits: [
          { window: 'five_hour', label: '5-hour', usedPercent: 24, resetsAt: now + 11200000, state: 'ok', observedAt: now },
          { window: 'seven_day', label: 'Weekly', usedPercent: 41, resetsAt: now + 388800000, state: 'ok', observedAt: now },
        ],
        balances: [],
      },
      {
        id: 'gemini',
        harnessId: 'gemini',
        name: 'Gemini CLI',
        state: 'ready',
        registered: true,
        cliInstalled: true,
        version: '0.9.6',
        capabilities: { rewind: false, reports: true },
        account: { kind: 'account', label: 'Google AI Ultra', email: 'demo@anzhiyu.com', tier: 'Ultra' },
        limits: [
          { window: 'daily', label: 'Daily', usedPercent: 19, resetsAt: now + 28800000, state: 'ok', observedAt: now },
        ],
        balances: [],
      },
      {
        id: 'opencode',
        harnessId: 'opencode',
        name: 'OpenCode',
        state: 'ready',
        registered: true,
        cliInstalled: true,
        version: '0.4.1',
        capabilities: { rewind: true },
        limits: [],
        balances: [],
      },
      {
        id: 'pi',
        harnessId: 'pi',
        name: 'Pi',
        state: 'ready',
        registered: true,
        cliInstalled: true,
        version: '0.8.0',
        capabilities: { rewind: true },
        limits: [],
        balances: [],
      },
    ];
    for (const agent of agents) {
      agent['disabled'] = this.disabledAgents.includes(agent['id'] as string);
    }
    return agents;
  }

  private agentsOptions(): JsonObj[] {
    const claudeConfig: JsonObj[] = [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        value: 'claude-opus-5-6',
        choices: [
          { value: 'claude-opus-5-6', name: 'Opus 5.6', description: 'Deepest reasoning & architecture' },
          { value: 'claude-sonnet-5-6', name: 'Sonnet 5.6', description: 'Fast everyday coding' },
          { value: 'claude-haiku-5-5', name: 'Haiku 5.5', description: 'Quick searches & edits' },
          { value: 'claude-opus-4-6', name: 'Claude Opus 4.6', description: 'Deepest reasoning & architecture' },
          { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', description: 'Fast everyday coding' },
          { value: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', description: 'Quick searches & edits' },
        ],
      },
      {
        id: 'thought_level',
        name: 'Reasoning effort',
        category: 'thought_level',
        type: 'select',
        value: 'high',
        choices: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'Xhigh' },
        ],
      },
      {
        id: 'mode',
        name: 'Mode',
        nameTemplate: { key: 'claude.option.mode' },
        category: 'mode',
        type: 'select',
        value: 'acceptEdits',
        choices: [
          {
            value: 'default', name: 'Ask before edits', nameTemplate: { key: 'claude.mode.default.name' },
            description: 'Asks before it changes a file or runs a command',
            descriptionTemplate: { key: 'claude.mode.default.description' },
          },
          {
            value: 'acceptEdits', name: 'Accept edits', nameTemplate: { key: 'claude.mode.acceptEdits.name' },
            description: 'Edits files freely; still asks before commands',
            descriptionTemplate: { key: 'claude.mode.acceptEdits.description' },
          },
          {
            value: 'plan', name: 'Plan only', nameTemplate: { key: 'claude.mode.plan.name' },
            description: 'Reads and plans. Changes nothing',
            descriptionTemplate: { key: 'claude.mode.plan.description' },
          },
        ],
      },
    ];
    return [
      { agentId: 'claude-code', config: claudeConfig },
      { agentId: 'claude-code~work', config: claudeConfig },
      {
        agentId: 'codex',
        config: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            value: 'gpt-5.5',
            choices: [
              { value: 'gpt-5.5', name: 'GPT-5.5', description: 'High-throughput engineering' },
              { value: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', description: 'High-throughput engineering' },
              { value: 'o4-mini', name: 'o4-mini', description: 'Rapid verification' },
            ],
          },
          {
            id: 'thought_level',
            name: 'Reasoning effort',
            category: 'thought_level',
            type: 'select',
            value: 'high',
            choices: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
            ],
          },
        ],
      },
      {
        agentId: 'gemini',
        config: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            value: 'gemini-3-pro',
            choices: [
              { value: 'gemini-3-pro', name: 'Gemini 3 Pro', description: 'Large-context codebase reasoning' },
            ],
          },
          {
            id: 'thought_level',
            name: 'Reasoning effort',
            category: 'thought_level',
            type: 'select',
            value: 'xhigh',
            choices: [
              { value: 'medium', name: 'Medium' },
              { value: 'high', name: 'High' },
              { value: 'xhigh', name: 'Xhigh' },
            ],
          },
        ],
      },
      {
        agentId: 'opencode',
        config: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            value: 'opencode/deepseek-v4.1-flash',
            choices: [
              { value: 'opencode/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
              { value: 'workbuddy/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
            ],
          },
        ],
      },
      {
        agentId: 'pi',
        config: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            value: 'openai/gpt-5.5',
            choices: [
              { value: 'openai/gpt-5.5', name: 'GPT-5.5' },
            ],
          },
        ],
      },
    ];
  }

  private projectsList(): JsonObj[] {
    const now = this.baseNow;
    if (this.isMac) {
      return [
        {
          name: 'yuyu-harmonyos',
          path: DEMO_PROJECT_HARMONY,
          folders: [DEMO_PROJECT_HARMONY],
          isRepository: true,
          lastOpenedAt: now - 45000,
          pinnedAt: now - 86400000,
          order: 0,
          icon: { kind: 'icon', value: 'smartphone', color: 'blue' },
        },
        {
          name: 'yuyu-code',
          path: DEMO_PROJECT_MAIN,
          folders: [DEMO_PROJECT_MAIN],
          isRepository: true,
          lastOpenedAt: now - 180000,
          pinnedAt: now - 172800000,
          order: 1,
          icon: { kind: 'icon', value: 'layers', color: 'orange' },
        },
        {
          name: 'relay-edge',
          path: DEMO_PROJECT_RELAY,
          folders: [DEMO_PROJECT_RELAY],
          isRepository: true,
          lastOpenedAt: now - 3200000,
          order: 2,
          icon: { kind: 'icon', value: 'globe', color: 'purple' },
        },
      ];
    }
    return [
      {
        name: 'cloud-api',
        path: DEMO_PROJECT_CLOUD,
        folders: [DEMO_PROJECT_CLOUD],
        isRepository: true,
        lastOpenedAt: now - 95000,
        pinnedAt: now - 86400000,
        order: 0,
        icon: { kind: 'icon', value: 'cloud', color: 'green' },
      },
      {
        name: 'ci-runners',
        path: DEMO_PROJECT_CI,
        folders: [DEMO_PROJECT_CI],
        isRepository: true,
        lastOpenedAt: now - 3900000,
        order: 1,
        icon: { kind: 'icon', value: 'terminal', color: 'slate' },
      },
    ];
  }

  private sessionsList(): JsonObj[] {
    const now = this.baseNow;
    if (this.isMac) {
      // Showcase sessions for sub-agents, plus existing Mac Studio sessions
      return this.subagentShowcaseParentSessions().concat(this.subagentShowcaseSubSessions()).concat([
        {
          id: DEMO_HERO_SESSION_RAW_ID,
          title: 'Refactor ACP stream parser',
          agentId: 'claude-code',
          model: 'claude-opus-4-6',
          projectPath: DEMO_PROJECT_HARMONY,
          branch: 'feat/acp-stream-parser',
          status: 'ready',
          permissionCount: 0,
          attention: 'none',
          pinnedAt: now - 3600000,
          createdAt: now - 660000,
          updatedAt: now - 45000,
          worktree: { path: DEMO_PROJECT_HARMONY, branch: 'feat/acp-stream-parser', base: 'dev', baseOid: 'c51aea3', state: 'active' },
          prs: [{ url: 'https://github.com/yuyu-works/yuyu-code/pull/248', owner: 'yuyu-works', repo: 'yuyu-code', number: 248, state: 'OPEN', failing: false }],
          swarm: this.swarmSnapshot(),
        },
        {
          id: 'sess-sub-parser',
          origin: 'subagent',
          parentId: DEMO_HERO_SESSION_RAW_ID,
          title: '@parser',
          agentId: 'claude-code',
          model: 'claude-sonnet-4-6',
          projectPath: DEMO_PROJECT_HARMONY,
          status: 'running',
          permissionCount: 0,
          turnStartedAt: now - 155000,
          createdAt: now - 630000,
          updatedAt: now - 15000,
          subagent: {
            parentSessionId: DEMO_HERO_SESSION_RAW_ID,
            role: 'worker',
            swarmMember: {
              coordinatorSessionId: DEMO_HERO_SESSION_RAW_ID,
              name: 'parser',
              role: 'worker',
              model: 'claude-sonnet-4-6',
              workspaceMode: 'share',
              killed: false,
              directPromptable: true,
            },
          },
        },
        {
          id: 'sess-sub-api',
          origin: 'subagent',
          parentId: DEMO_HERO_SESSION_RAW_ID,
          title: '@api',
          agentId: 'claude-code',
          model: 'claude-sonnet-4-6',
          projectPath: DEMO_PROJECT_HARMONY,
          status: 'ready',
          permissionCount: 0,
          createdAt: now - 620000,
          updatedAt: now - 360000,
          subagent: {
            parentSessionId: DEMO_HERO_SESSION_RAW_ID,
            role: 'worker',
            swarmMember: {
              coordinatorSessionId: DEMO_HERO_SESSION_RAW_ID,
              name: 'api',
              role: 'worker',
              model: 'claude-sonnet-4-6',
              workspaceMode: 'share',
              killed: false,
              directPromptable: true,
            },
          },
        },
        {
          id: 'sess-sub-verifier',
          origin: 'subagent',
          parentId: DEMO_HERO_SESSION_RAW_ID,
          title: '@verifier',
          agentId: 'codex',
          model: 'gpt-5.3-codex',
          projectPath: DEMO_PROJECT_HARMONY,
          status: this.verifierApprovalState === 'pending'
            ? 'awaiting_permission'
            : (this.verifierApprovalState === 'approved' ? 'running' : 'ready'),
          permissionCount: this.verifierApprovalState === 'pending' ? 1 : 0,
          attention: this.verifierApprovalState === 'pending' ? 'permission' : 'none',
          turnStartedAt: this.verifierApprovalState === 'rejected' ? undefined : now - 216000,
          createdAt: now - 610000,
          updatedAt: now - 216000,
          subagent: {
            parentSessionId: DEMO_HERO_SESSION_RAW_ID,
            role: 'verifier',
            swarmMember: {
              coordinatorSessionId: DEMO_HERO_SESSION_RAW_ID,
              name: 'verifier',
              role: 'verifier',
              model: 'gpt-5.3-codex',
              workspaceMode: 'inherit',
              killed: false,
              directPromptable: true,
            },
          },
        },
        {
          id: 'sess-sub-monitor',
          origin: 'subagent',
          parentId: DEMO_HERO_SESSION_RAW_ID,
          title: '@monitor',
          agentId: 'claude-code',
          model: 'claude-haiku-4-5',
          projectPath: DEMO_PROJECT_HARMONY,
          status: 'ready',
          permissionCount: 0,
          createdAt: now - 600000,
          updatedAt: now - 250000,
          subagent: {
            parentSessionId: DEMO_HERO_SESSION_RAW_ID,
            role: 'worker',
            swarmMember: {
              coordinatorSessionId: DEMO_HERO_SESSION_RAW_ID,
              name: 'monitor',
              role: 'worker',
              model: 'claude-haiku-4-5',
              workspaceMode: 'inherit',
              killed: false,
              directPromptable: true,
            },
          },
        },
        {
          id: DEMO_SWARM_DONE_SESSION_RAW_ID,
          title: 'Ship ACP stream v2 migration',
          agentId: 'claude-code',
          model: 'claude-opus-4-6',
          projectPath: DEMO_PROJECT_HARMONY,
          branch: 'feat/acp-stream-v2',
          status: 'ready',
          permissionCount: 0,
          attention: 'none',
          createdAt: now - 1800000,
          updatedAt: now - 220000,
          swarm: this.doneSwarmSnapshot(),
        },
        {
          id: 'sess-done-parser',
          origin: 'subagent',
          parentId: DEMO_SWARM_DONE_SESSION_RAW_ID,
          title: '@parser',
          agentId: 'claude-code',
          model: 'claude-sonnet-4-6',
          projectPath: DEMO_PROJECT_HARMONY,
          status: 'ready',
          permissionCount: 0,
          createdAt: now - 1750000,
          updatedAt: now - 670000,
        },
        {
          id: 'sess-done-api',
          origin: 'subagent',
          parentId: DEMO_SWARM_DONE_SESSION_RAW_ID,
          title: '@api',
          agentId: 'claude-code',
          model: 'claude-sonnet-4-6',
          projectPath: DEMO_PROJECT_HARMONY,
          status: 'ready',
          permissionCount: 0,
          createdAt: now - 1740000,
          updatedAt: now - 480000,
        },
        {
          id: 'sess-done-verifier',
          origin: 'subagent',
          parentId: DEMO_SWARM_DONE_SESSION_RAW_ID,
          title: '@verifier',
          agentId: 'codex',
          model: 'gpt-5.3-codex',
          projectPath: DEMO_PROJECT_HARMONY,
          status: 'ready',
          permissionCount: 0,
          createdAt: now - 1730000,
          updatedAt: now - 270000,
        },
        {
          id: 'sess-arkts-build',
          title: 'Verify Mate X8 foldable split layout & zero double-Home',
          agentId: 'codex',
          model: 'gpt-5.3-codex',
          projectPath: DEMO_PROJECT_HARMONY,
          branch: 'feat/harmony-full-hifi-sync',
          status: 'running',
          turnStartedAt: now - 22000,
          createdAt: now - 1800000,
          updatedAt: now - 12000,
        },
        {
          id: 'sess-usage-ranges',
          title: 'Fix Usage 6-range bar single-line layout & Plan Limits cards',
          agentId: 'claude-code',
          model: 'claude-sonnet-4-6',
          projectPath: DEMO_PROJECT_HARMONY,
          status: 'awaiting_permission',
          permissionCount: 1,
          attention: 'permission',
          createdAt: now - 7200000,
          updatedAt: now - 420000,
        },
        {
          id: 'sess-theme-engine',
          title: 'Dynamic Theme Library live palette switching',
          agentId: 'gemini',
          model: 'gemini-3-pro',
          projectPath: DEMO_PROJECT_HARMONY,
          status: 'awaiting_permission',
          permissionCount: 1,
          attention: 'permission',
          createdAt: now - 10800000,
          updatedAt: now - 960000,
        },
        {
          id: 'sess-kettu-proto',
          title: 'Cross-platform Noise_IK test vector parity check',
          agentId: 'claude-code',
          model: 'claude-opus-4-6',
          projectPath: DEMO_PROJECT_MAIN,
          branch: 'main',
          status: 'awaiting_permission',
          permissionCount: 1,
          attention: 'permission',
          createdAt: now - 5400000,
          updatedAt: now - 180000,
        },
        {
          id: 'sess-kettu-bot',
          title: 'Bot A·V Profile & 8-section single-page Settings',
          agentId: 'codex',
          model: 'gpt-5.3-codex',
          projectPath: DEMO_PROJECT_MAIN,
          status: 'awaiting_permission',
          permissionCount: 1,
          attention: 'permission',
          createdAt: now - 14400000,
          updatedAt: now - 1500000,
        },
        {
          id: 'sess-kettu-ssh',
          title: 'Managed SSH Vault lease revocation & audit export',
          agentId: 'claude-code',
          model: 'claude-sonnet-4-6',
          projectPath: DEMO_PROJECT_MAIN,
          status: 'awaiting_permission',
          permissionCount: 1,
          attention: 'permission',
          createdAt: now - 21600000,
          updatedAt: now - 2100000,
        },
        {
          id: 'sess-relay-pin',
          title: 'Cert-pinned official relay health probe in AP-East',
          agentId: 'gemini',
          model: 'gemini-3-pro',
          projectPath: DEMO_PROJECT_RELAY,
          branch: 'feat/ap-east-pin',
          status: 'awaiting_permission',
          permissionCount: 1,
          attention: 'permission',
          createdAt: now - 28800000,
          updatedAt: now - 3200000,
        },
        {
          id: 'sess-relay-d2',
          title: 'Remote Access D2 automatic region sanitization',
          agentId: 'opencode',
          projectPath: DEMO_PROJECT_RELAY,
          status: 'awaiting_permission',
          permissionCount: 1,
          attention: 'permission',
          createdAt: now - 36000000,
          updatedAt: now - 4800000,
        },
        {
          id: 'sess-scratch-notes',
          title: 'Release notes draft for v0.1.24 HarmonyOS NEXT',
          agentId: 'claude-code',
          scratch: true,
          projectPath: '',
          status: 'awaiting_permission',
          permissionCount: 1,
          attention: 'permission',
          createdAt: now - 43200000,
          updatedAt: now - 6400000,
        },
      ]);
    }

    // 5 sessions on HK Build Server (4 awaiting_permission + 1 unread ready -> total 13 + 1 bot = 14!)
    return [
      {
        id: 'sess-hk-deploy',
        title: 'Roll out E2EE Cloud Sync vault migration to HK cluster',
        agentId: 'claude-code',
        model: 'claude-opus-4-6',
        projectPath: DEMO_PROJECT_CLOUD,
        branch: 'release/v0.24',
        status: 'awaiting_permission',
        permissionCount: 1,
        attention: 'permission',
        createdAt: now - 4200000,
        updatedAt: now - 95000,
      },
      {
        id: 'sess-hk-quota',
        title: 'Tune rate limiter burst window for relay handshakes',
        agentId: 'codex',
        model: 'gpt-5.3-codex',
        projectPath: DEMO_PROJECT_CLOUD,
        status: 'awaiting_permission',
        permissionCount: 1,
        attention: 'permission',
        createdAt: now - 16000000,
        updatedAt: now - 2400000,
      },
      {
        id: 'sess-hk-ci-hap',
        title: 'Cache ohpm & hvigor layers on arm64 CI runners',
        agentId: 'gemini',
        model: 'gemini-3-pro',
        projectPath: DEMO_PROJECT_CI,
        branch: 'main',
        status: 'awaiting_permission',
        permissionCount: 1,
        attention: 'permission',
        createdAt: now - 26000000,
        updatedAt: now - 3900000,
      },
      {
        id: 'sess-hk-ci-sign',
        title: 'Verify unsigned HAP artifact checksums on release tag',
        agentId: 'claude-code',
        model: 'claude-sonnet-4-6',
        projectPath: DEMO_PROJECT_CI,
        status: 'awaiting_permission',
        permissionCount: 1,
        attention: 'permission',
        createdAt: now - 38000000,
        updatedAt: now - 7100000,
      },
      {
        id: 'sess-hk-bench',
        title: 'Nightly memory & throughput benchmark suite',
        agentId: 'codex',
        projectPath: DEMO_PROJECT_CI,
        status: 'awaiting_permission',
        permissionCount: 1,
        attention: 'permission',
        createdAt: now - 52000000,
        updatedAt: now - 9500000,
      },
    ];
  }

  private subSessionsList(): JsonObj[] {
    if (!this.isMac) return [];
    const now = this.baseNow;
    return this.subagentShowcaseSubSessions().concat([
      {
        id: 'sess-sub-parser',
        parentSessionId: DEMO_HERO_SESSION_RAW_ID,
        title: '@parser',
        agentId: 'claude-code',
        agentName: 'Claude Code',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        turnStartedAt: now - 155000,
        createdAt: now - 630000,
        updatedAt: now - 15000,
        subagent: {
          parentSessionId: DEMO_HERO_SESSION_RAW_ID,
          role: 'worker',
          swarmMember: {
            coordinatorSessionId: DEMO_HERO_SESSION_RAW_ID,
            name: 'parser',
            role: 'worker',
            model: 'claude-sonnet-4-6',
            workspaceMode: 'share',
            killed: false,
            directPromptable: true,
          },
        },
      },
      {
        id: 'sess-sub-api',
        parentSessionId: DEMO_HERO_SESSION_RAW_ID,
        title: '@api',
        agentId: 'claude-code',
        agentName: 'Claude Code',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'ready',
        createdAt: now - 620000,
        updatedAt: now - 360000,
        subagent: {
          parentSessionId: DEMO_HERO_SESSION_RAW_ID,
          role: 'worker',
          swarmMember: {
            coordinatorSessionId: DEMO_HERO_SESSION_RAW_ID,
            name: 'api',
            role: 'worker',
            model: 'claude-sonnet-4-6',
            workspaceMode: 'share',
            killed: false,
            directPromptable: true,
          },
        },
      },
      {
        id: 'sess-sub-verifier',
        parentSessionId: DEMO_HERO_SESSION_RAW_ID,
        title: '@verifier',
        agentId: 'codex',
        agentName: 'Codex',
        projectPath: DEMO_PROJECT_HARMONY,
        status: this.verifierApprovalState === 'pending'
          ? 'awaiting_permission'
          : (this.verifierApprovalState === 'approved' ? 'running' : 'ready'),
        permissionCount: this.verifierApprovalState === 'pending' ? 1 : 0,
        turnStartedAt: this.verifierApprovalState === 'rejected' ? undefined : now - 216000,
        createdAt: now - 610000,
        updatedAt: now - 216000,
        subagent: {
          parentSessionId: DEMO_HERO_SESSION_RAW_ID,
          role: 'verifier',
          swarmMember: {
            coordinatorSessionId: DEMO_HERO_SESSION_RAW_ID,
            name: 'verifier',
            role: 'verifier',
            model: 'gpt-5.3-codex',
            workspaceMode: 'inherit',
            killed: false,
            directPromptable: true,
          },
        },
      },
      {
        id: 'sess-sub-monitor',
        parentSessionId: DEMO_HERO_SESSION_RAW_ID,
        title: '@monitor',
        agentId: 'claude-code',
        agentName: 'Claude Code',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'ready',
        createdAt: now - 600000,
        updatedAt: now - 250000,
        subagent: {
          parentSessionId: DEMO_HERO_SESSION_RAW_ID,
          role: 'worker',
          swarmMember: {
            coordinatorSessionId: DEMO_HERO_SESSION_RAW_ID,
            name: 'monitor',
            role: 'worker',
            model: 'claude-haiku-4-5',
            workspaceMode: 'inherit',
            killed: false,
            directPromptable: true,
          },
        },
      },
    ]);
  }

  private subagentShowcaseParentSessions(): JsonObj[] {
    const now = this.baseNow;
    return [
      {
        id: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'Build search page',
        agentId: 'claude-code',
        model: 'claude-opus-5-6',
        projectPath: DEMO_PROJECT_HARMONY,
        branch: 'feat/search',
        status: 'running',
        permissionCount: 0,
        attention: 'none',
        pinnedAt: now - 1800000,
        pinScope: 'sidebar',
        turnStartedAt: now - 134000,
        createdAt: now - 900000,
        updatedAt: now - 5000,
      },
      {
        id: DEMO_SUBAGENT_GATEWAY_RAW_ID,
        title: 'Compare gateway routes',
        agentId: 'opencode',
        model: 'opencode/deepseek-v4.1-flash',
        provider: { providerId: 'prov-magpie', model: 'opencode/deepseek-v4.1-flash' },
        projectPath: DEMO_PROJECT_HARMONY,
        branch: 'feat/gateway-eval',
        status: 'running',
        permissionCount: 0,
        attention: 'none',
        turnStartedAt: now - 74000,
        createdAt: now - 780000,
        updatedAt: now - 8000,
      },
      {
        id: DEMO_SUBAGENT_MANY_RAW_ID,
        title: 'Audit 40 modules',
        agentId: 'claude-code~work',
        model: 'claude-sonnet-5-6',
        projectPath: DEMO_PROJECT_HARMONY,
        branch: 'chore/module-audit',
        status: 'running',
        permissionCount: 0,
        attention: 'none',
        turnStartedAt: now - 190000,
        createdAt: now - 1200000,
        updatedAt: now - 9000,
      },
      {
        id: 'sess-user-sub-parent',
        title: 'Polish onboarding copy',
        agentId: 'claude-code',
        model: 'claude-sonnet-5-6',
        projectPath: DEMO_PROJECT_HARMONY,
        branch: 'docs/onboarding-copy',
        status: 'ready',
        permissionCount: 0,
        attention: 'none',
        createdAt: now - 1500000,
        updatedAt: now - 25000,
      },
    ];
  }

  private subagentShowcaseSubSessions(): JsonObj[] {
    const now = this.baseNow;
    const readmePending = this.readmeApprovalState === 'pending';
    const readmeApproved = this.readmeApprovalState === 'approved';
    const list: JsonObj[] = [
      {
        id: 'sub-user-only-run',
        origin: 'user',
        parentId: 'sess-user-sub-parent',
        parentSessionId: 'sess-user-sub-parent',
        title: 'Check error wording',
        agentId: 'codex',
        agentName: 'Codex',
        model: 'gpt-5.5',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        permissionCount: 0,
        turnStartedAt: now - 62000,
        createdAt: now - 90000,
        updatedAt: now - 4000,
      },
      {
        id: 'sub-plan-search',
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'Plan search page',
        description: 'general-purpose',
        agentId: 'claude-code',
        agentName: 'Claude Code',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        permissionCount: 0,
        turnStartedAt: now - 130000,
        createdAt: now - 135000,
        updatedAt: now - 3000,
      },
      {
        id: 'sub-nested-tokens',
        origin: 'subagent',
        parentId: 'sub-plan-search',
        parentSessionId: 'sub-plan-search',
        title: 'Inspect token helpers',
        description: 'Explore',
        agentId: 'claude-code',
        agentName: 'Claude Code',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        permissionCount: 0,
        turnStartedAt: now - 42000,
        createdAt: now - 45000,
        updatedAt: now - 4000,
      },
      {
        id: 'sub-check-readme',
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'Check README examples',
        description: 'doc-writer',
        agentId: 'claude-code',
        agentName: 'Claude Code',
        projectPath: DEMO_PROJECT_HARMONY,
        status: readmePending ? 'awaiting_permission' : (readmeApproved ? 'running' : 'ready'),
        permissionCount: readmePending ? 1 : 0,
        attention: readmePending ? 'permission' : 'none',
        turnStartedAt: readmePending || readmeApproved ? now - 81000 : undefined,
        createdAt: now - 90000,
        updatedAt: now - 6000,
      },
      {
        id: 'sub-review-utils',
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'Review helper utilities',
        description: 'code-reviewer',
        agentId: 'claude-code~work',
        agentName: 'Claude Code (Work)',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        permissionCount: 0,
        turnStartedAt: now - 108000,
        createdAt: now - 110000,
        updatedAt: now - 4000,
      },
      {
        id: 'sub-just-started',
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'Sketch empty states',
        description: 'Explore',
        agentId: 'claude-code',
        agentName: 'Claude Code',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        permissionCount: 0,
        turnStartedAt: now - 4000,
        createdAt: now - 5000,
        updatedAt: now - 2000,
      },
      {
        id: 'sub-no-model',
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'Scan icon assets',
        description: 'Explore',
        agentId: 'opencode',
        agentName: 'OpenCode',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        permissionCount: 0,
        turnStartedAt: now - 40000,
        createdAt: now - 42000,
        updatedAt: now - 7000,
      },
      {
        id: 'sub-compare-api',
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'Compare legacy endpoints',
        description: 'Explore',
        agentId: 'claude-code',
        agentName: 'Claude Code',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'ready',
        permissionCount: 0,
        createdAt: now - 300000,
        updatedAt: now - 252000,
      },
      {
        id: 'sub-check-dates',
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'List date formatting sites',
        description: 'code-reviewer',
        agentId: 'claude-code~work',
        agentName: 'Claude Code (Work)',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'failed',
        attention: 'error',
        permissionCount: 0,
        createdAt: now - 360000,
        updatedAt: now - 296000,
        lastTurn: { reason: 'failed', endedAt: now - 296000 },
      },
      {
        id: 'sub-audit-layout',
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'Check export formatting',
        description: 'Explore',
        agentId: 'claude-code',
        agentName: 'Claude Code',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'ready',
        permissionCount: 0,
        createdAt: now - 420000,
        updatedAt: now - 290000,
        lastTurn: { reason: 'cancelled', endedAt: now - 290000 },
      },
      {
        id: 'sub-pi-check',
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'Verify keyboard shortcuts',
        description: 'Explore',
        agentId: 'claude-code',
        agentName: 'Claude Code',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'ready',
        permissionCount: 0,
        createdAt: now - 480000,
        updatedAt: now - 448000,
      },
      // Non-subagent sub-sessions beside them
      {
        id: 'sub-user-csv',
        origin: 'user',
        parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'Add CSV export',
        agentId: 'codex',
        agentName: 'Codex',
        model: 'gpt-5.5',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        permissionCount: 0,
        turnStartedAt: now - 185000,
        createdAt: now - 240000,
        updatedAt: now - 10000,
      },
      {
        id: 'sub-csv-worker',
        origin: 'subagent',
        parentId: 'sub-user-csv',
        parentSessionId: 'sub-user-csv',
        title: 'Parse column headers',
        description: 'Explore',
        agentId: 'codex',
        agentName: 'Codex',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        permissionCount: 0,
        turnStartedAt: now - 52000,
        createdAt: now - 55000,
        updatedAt: now - 8000,
      },
      {
        id: 'sub-agent-empty',
        origin: 'user',
        parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID,
        title: 'Compare two empty states',
        agentId: 'gemini',
        agentName: 'Gemini CLI',
        model: 'gemini-3-pro',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'ready',
        permissionCount: 0,
        createdAt: now - 310000,
        updatedAt: now - 238000,
      },
      // Two upstreams of one model under sess-gateway-models
      {
        id: 'sub-gw-opencode',
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_GATEWAY_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_GATEWAY_RAW_ID,
        title: 'Benchmark opencode route',
        description: 'Explore',
        agentId: 'opencode',
        agentName: 'OpenCode',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        permissionCount: 0,
        turnStartedAt: now - 64000,
        createdAt: now - 70000,
        updatedAt: now - 4000,
      },
      {
        id: 'sub-gw-workbuddy',
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_GATEWAY_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_GATEWAY_RAW_ID,
        title: 'Benchmark workbuddy route',
        description: 'Explore',
        agentId: 'opencode',
        agentName: 'OpenCode',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        permissionCount: 0,
        turnStartedAt: now - 49000,
        createdAt: now - 55000,
        updatedAt: now - 5000,
      },
    ];

    // 40 sub-agents under sess-many-subagents (4 running + 36 finished) for scroll & read-throttle checks
    for (let i = 1; i <= 40; i++) {
      const padded = i < 10 ? `0${i}` : `${i}`;
      const running = i <= 4;
      list.push({
        id: `sub-mod-${padded}`,
        origin: 'subagent',
        parentId: DEMO_SUBAGENT_MANY_RAW_ID,
        parentSessionId: DEMO_SUBAGENT_MANY_RAW_ID,
        title: `Audit module ${padded}`,
        description: 'Explore',
        agentId: i % 2 === 0 ? 'claude-code~work' : 'claude-code',
        agentName: i % 2 === 0 ? 'Claude Code (Work)' : 'Claude Code',
        projectPath: DEMO_PROJECT_HARMONY,
        status: running ? 'running' : 'ready',
        permissionCount: 0,
        turnStartedAt: running ? now - (20000 + i * 7000) : undefined,
        createdAt: now - (600000 - i * 8000),
        updatedAt: running ? now - 3000 : now - (400000 - i * 6000),
      });
    }
    return list;
  }

  private respondPermission(params: JsonObj): JsonObj {
    const rawId = String(params['sessionId'] ?? '');
    const reqId = String(params['requestId'] ?? '');
    const optId = String(params['optionId'] ?? '');
    if (rawId === 'sess-sub-verifier' || reqId === 'perm-verifier-suite') {
      this.verifierApprovalState = optId.startsWith('allow') ? 'approved' : 'rejected';
    }
    if (rawId === 'sub-check-readme' || reqId === 'perm-readme-build') {
      this.readmeApprovalState = optId.startsWith('allow') ? 'approved' : 'rejected';
    }
    return { ok: true };
  }

  private swarmSnapshot(): JsonObj {
    const now = this.baseNow;
    const min = 60000;
    const iso = (ms: number): string => new Date(ms).toISOString();
    return {
      swarmId: 'swarm-acp-parser',
      title: 'Refactor ACP stream parser',
      status: 'active',
      createdAt: iso(now - 11 * min),
      source: 'disk',
      channels: ['general', 'parser', 'verify'],
      members: [
        {
          name: 'coordinator',
          conversationId: DEMO_HERO_SESSION_RAW_ID,
          sessionId: DEMO_HERO_SESSION_RAW_ID,
          role: 'coordinator',
          state: 'waiting',
          model: 'claude-opus-4-6',
          workspaceMode: 'inherit',
          channels: ['general', 'parser', 'verify'],
          lastReadSeq: 6,
          lastPostSeq: 5,
          summary: 'Coordinating ACP stream parser refactor',
        },
        {
          name: 'parser',
          conversationId: 'sess-sub-parser',
          sessionId: 'sess-sub-parser',
          role: 'worker',
          state: 'working',
          model: 'claude-sonnet-4-6',
          workspaceMode: 'share',
          channels: ['general', 'parser'],
          lastReadSeq: 6,
          lastPostSeq: 2,
          summary: 'Tidying chunk types',
        },
        {
          name: 'api',
          conversationId: 'sess-sub-api',
          sessionId: 'sess-sub-api',
          role: 'worker',
          state: 'waiting',
          model: 'claude-sonnet-4-6',
          workspaceMode: 'share',
          channels: ['general', 'parser'],
          lastReadSeq: 6,
          lastPostSeq: 3,
          summary: 'Wired chunk parser into sendMessage',
        },
        {
          name: 'verifier',
          conversationId: 'sess-sub-verifier',
          sessionId: 'sess-sub-verifier',
          role: 'verifier',
          state: this.verifierApprovalState === 'rejected' ? 'waiting' : 'working',
          model: 'gpt-5.3-codex',
          workspaceMode: 'inherit',
          channels: ['general', 'verify'],
          lastReadSeq: 6,
          lastPostSeq: 6,
          summary: 'Run the integration suite',
        },
        {
          name: 'monitor',
          conversationId: 'sess-sub-monitor',
          sessionId: 'sess-sub-monitor',
          role: 'worker',
          state: 'waiting',
          model: 'claude-haiku-4-5',
          workspaceMode: 'inherit',
          channels: ['general'],
          lastReadSeq: 6,
          lastPostSeq: 4,
          summary: 'Watching for stalled turns',
        },
      ],
      posts: [
        {
          seq: 1,
          agent: 'coordinator',
          text: 'Brief the team\n\n@parser own chunk framing and backpressure; @api wire the new chunk types into sendMessage once framing lands.',
          time: iso(now - 10.5 * min),
          kind: 'brief',
          channel: 'general',
          mentions: ['parser', 'api'],
          refs: [],
        },
        {
          seq: 2,
          agent: 'parser',
          text: 'Chunk framing & backpressure\n\nLanded framed chunk decoder and bounded queue.\n- Added strict frame boundary checks\n- Handed off chunk types to @api (#1)',
          time: iso(now - 8.2 * min),
          kind: 'done',
          channel: 'parser',
          mentions: ['api'],
          refs: [1],
        },
        {
          seq: 3,
          agent: 'api',
          text: 'Wire parser into sendMessage\n\nReplaced line splitter with chunk decoder from #2.\n- Updated stream abort cleanup\n- @verifier ready for integration suite',
          time: iso(now - 6.0 * min),
          kind: 'done',
          channel: 'parser',
          mentions: ['verifier'],
          refs: [2],
        },
        {
          seq: 4,
          agent: 'monitor',
          text: 'Check stall & heartbeat metrics\n\nAll workers responding under 400ms; no stuck turns detected.',
          time: iso(now - 4.5 * min),
          kind: 'normal',
          channel: 'general',
          mentions: ['coordinator'],
          refs: [1],
        },
        {
          seq: 5,
          agent: 'verifier',
          text: 'Prepare integration suite run\n\n@you pnpm vitest --project acp-integration opens a local port on 4319. Approve to run against #3?',
          time: iso(now - 3.6 * min),
          kind: 'normal',
          channel: 'verify',
          mentions: ['you'],
          refs: [3],
        },
        {
          seq: 6,
          agent: 'coordinator',
          text: 'Follow up on chunk type exports\n\n@parser tidy exported chunk union types before merge (#2).',
          time: iso(now - 2.6 * min),
          kind: 'normal',
          channel: 'parser',
          mentions: ['parser'],
          refs: [2],
        },
      ],
    };
  }

  private doneSwarmSnapshot(): JsonObj {
    const now = this.baseNow;
    const min = 60000;
    const iso = (ms: number): string => new Date(ms).toISOString();
    return {
      swarmId: 'swarm-acp-done',
      title: 'Ship ACP stream v2 migration',
      status: 'done',
      createdAt: iso(now - 15 * min),
      source: 'disk',
      channels: ['general', 'parser', 'verify'],
      members: [
        {
          name: 'coordinator',
          conversationId: DEMO_SWARM_DONE_SESSION_RAW_ID,
          sessionId: DEMO_SWARM_DONE_SESSION_RAW_ID,
          role: 'coordinator',
          state: 'waiting',
          model: 'claude-opus-4-6',
          workspaceMode: 'inherit',
          channels: ['general'],
          lastReadSeq: 5,
          lastPostSeq: 5,
          summary: 'Migration verified and ready to ship',
        },
        {
          name: 'parser',
          conversationId: 'sess-done-parser',
          sessionId: 'sess-done-parser',
          role: 'worker',
          state: 'waiting',
          model: 'claude-sonnet-4-6',
          workspaceMode: 'share',
          channels: ['general', 'parser'],
          lastReadSeq: 5,
          lastPostSeq: 2,
          summary: 'Chunk framing complete',
        },
        {
          name: 'api',
          conversationId: 'sess-done-api',
          sessionId: 'sess-done-api',
          role: 'worker',
          state: 'waiting',
          model: 'claude-sonnet-4-6',
          workspaceMode: 'share',
          channels: ['general', 'parser'],
          lastReadSeq: 5,
          lastPostSeq: 3,
          summary: 'Client stream updated',
        },
        {
          name: 'verifier',
          conversationId: 'sess-done-verifier',
          sessionId: 'sess-done-verifier',
          role: 'verifier',
          state: 'waiting',
          model: 'gpt-5.3-codex',
          workspaceMode: 'inherit',
          channels: ['general', 'verify'],
          lastReadSeq: 5,
          lastPostSeq: 4,
          summary: 'Integration suite green',
        },
      ],
      posts: [
        {
          seq: 1,
          agent: 'coordinator',
          text: 'Brief the team\n\n@parser land framing; @api update client; @verifier validate full suite.',
          time: iso(now - 14.5 * min),
          kind: 'brief',
          channel: 'general',
          mentions: ['parser', 'api', 'verifier'],
          refs: [],
        },
        {
          seq: 2,
          agent: 'parser',
          text: 'Chunk framing complete\n\nLanded chunk framing and unit tests.\n- Zero allocation path for small frames\n- Ready for @api (#1)',
          time: iso(now - 11.2 * min),
          kind: 'done',
          channel: 'parser',
          mentions: ['api'],
          refs: [1],
        },
        {
          seq: 3,
          agent: 'api',
          text: 'Client stream updated\n\nSwitched client transport to framed chunks from #2.\n- Added reconnect resume cursor\n- @verifier ready for integration check',
          time: iso(now - 8.0 * min),
          kind: 'done',
          channel: 'parser',
          mentions: ['verifier'],
          refs: [2],
        },
        {
          seq: 4,
          agent: 'verifier',
          text: 'Integration suite green\n\nAll 42 acp-integration tests passed on port 4319. @coordinator ready to merge (#3).',
          time: iso(now - 4.5 * min),
          kind: 'done',
          channel: 'verify',
          mentions: ['coordinator'],
          refs: [3],
        },
        {
          seq: 5,
          agent: 'coordinator',
          text: 'Migration ready to ship\n\n@all All checks passed and diff verified (#4).',
          time: iso(now - 3.8 * min),
          kind: 'done',
          channel: 'general',
          mentions: ['all'],
          refs: [4],
        },
      ],
    };
  }

  private sessionRequests(rawSessionId: string): JsonObj {
    const now = this.baseNow;
    if (this.isMac && rawSessionId === 'sub-check-readme' && this.readmeApprovalState === 'pending') {
      return {
        entries: [
          {
            id: 'req-perm-readme',
            kind: 'tool',
            at: now - 81000,
            title: 'Bash',
            toolKind: 'execute',
            status: 'pending',
            rawInput: JSON.stringify({ command: 'pnpm build' }),
            permission: {
              requestId: 'perm-readme-build',
              risk: 'low',
              options: [
                { optionId: 'allow_once', id: 'allow_once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject_once', id: 'reject_once', name: 'Deny', kind: 'reject_once' },
              ],
            },
          },
        ],
        askedAt: { 'req-perm-readme': now - 81000 },
        suggestions: [],
      };
    }
    if (this.isMac && rawSessionId === 'sess-sub-verifier' && this.verifierApprovalState === 'pending') {
      return {
        entries: [
          {
            id: 'req-perm-verifier',
            kind: 'tool',
            at: now - 216000,
            title: 'Run the integration suite',
            toolKind: 'execute',
            status: 'pending',
            rawInput: 'pnpm vitest --project acp-integration opens a local port on 4319.',
            permission: {
              requestId: 'perm-verifier-suite',
              reason: 'pnpm vitest --project acp-integration opens a local port on 4319.',
              risk: 'low',
              options: [
                { id: 'allow_once', name: 'Approve', kind: 'allow_once' },
                { id: 'reject_once', name: 'Reject', kind: 'reject_once' },
              ],
            },
          },
        ],
        askedAt: { 'req-perm-verifier': now - 216000 },
        suggestions: [],
      };
    }
    if (this.isMac && rawSessionId === DEMO_HERO_SESSION_RAW_ID) {
      return { entries: [], askedAt: {}, suggestions: [] };
    }
    if (this.isMac && rawSessionId === 'sess-kettu-proto') {
      return {
        entries: [
          {
            id: 'req-perm-test',
            kind: 'tool',
            at: now - 180000,
            title: 'Bash',
            toolKind: 'execute',
            status: 'pending',
            rawInput: JSON.stringify({ command: 'npm test --prefix yuyu_kit' }),
            permission: {
              requestId: 'perm-test-1',
              risk: 'low',
              options: [
                { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' },
              ],
            },
          },
        ],
        askedAt: { 'req-perm-test': now - 180000 },
        suggestions: [],
      };
    }
    if (!this.isMac && rawSessionId === 'sess-hk-deploy') {
      return {
        entries: [
          {
            id: 'req-perm-ssh',
            kind: 'tool',
            at: now - 95000,
            title: 'Bash',
            toolKind: 'execute',
            status: 'pending',
            rawInput: JSON.stringify({ command: 'ssh prod-sg-01 "yuyu-sync migrate --dry-run"' }),
            permission: {
              requestId: 'perm-ssh-1',
              risk: 'medium',
              options: [
                { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' },
              ],
            },
          },
        ],
        askedAt: { 'req-perm-ssh': now - 95000 },
        suggestions: [],
      };
    }
    return { entries: [], askedAt: {}, suggestions: [] };
  }

  private sessionSnapshot(rawSessionId: string): JsonObj {
    if (this.isMac) {
      const showcase = this.subagentShowcaseSnapshot(rawSessionId);
      if (showcase !== null) return showcase;
    }
    const now = this.baseNow;
    const isHero = this.isMac && rawSessionId === DEMO_HERO_SESSION_RAW_ID;
    const isDoneSwarm = this.isMac && rawSessionId === DEMO_SWARM_DONE_SESSION_RAW_ID;
    const isCleanReply = this.isMac && rawSessionId === 'sess-usage-ranges';
    const summaryTitle = isHero
      ? 'Refactor ACP stream parser'
      : isDoneSwarm
        ? 'Ship ACP stream v2 migration'
        : (isCleanReply ? 'Fix Usage 6-range bar & Plan Limits cards' : `Roll out E2EE Cloud Sync vault migration`);

    const entries: JsonObj[] = isHero || isDoneSwarm
      ? [
        {
          id: 'e-u1',
          kind: 'user',
          at: now - 660000,
          content: [{
            type: 'text',
            text: isDoneSwarm
              ? 'Run a Swarm to ship the ACP stream v2 migration across parser, api, and integration tests.'
              : 'Split the ACP stream parser refactor across parser, api, and verifier and keep me posted when anything needs approval.',
          }],
        },
        {
          id: 'e-t1',
          kind: 'tool',
          at: now - 640000,
          title: 'Read',
          toolKind: 'read',
          status: 'completed',
          rawInput: JSON.stringify({ file_path: 'src/stream/chunk-parser.ts' }),
          locations: [{ path: 'src/stream/chunk-parser.ts' }],
          content: [{ type: 'text', text: 'Read 214 lines from src/stream/chunk-parser.ts' }],
        },
        {
          id: 'e-a1',
          kind: 'agent',
          at: now - 520000,
          durationMs: 12400,
          markdown: isDoneSwarm
            ? 'All three teammates finished their parts and the `acp-integration` suite passed (42/42 tests green). Everything is ready to merge.'
            : 'I spun up the Swarm and handed chunk framing to **parser**, transport wiring to **api**, and integration checks to **verifier**.\n\n**parser** and **api** finished the first pass; **parser** is tidying the exported union types while **verifier** is waiting to open the local test port.',
        },
        {
          id: 'e-te1',
          kind: 'turn_end',
          at: now - 519000,
          stopReason: 'end_turn',
          durationMs: 12400,
        },
      ]
      : [
      {
        id: 'e-u1',
        kind: 'user',
        at: now - 600000,
        content: [{ type: 'text', text: isCleanReply
          ? 'Verify the 6-range Usage bar fits single-line in ZH & EN and check the Plan Limits cards.'
          : 'Audit HarmonyOS bottom dock inset (#121), verify the 2-digit Overview badge, and give me a side-by-side visual decision for the dock geometry.' }],
      },
      {
        id: 'e-t1',
        kind: 'tool',
        at: now - 580000,
        title: 'Read',
        toolKind: 'read',
        status: 'completed',
        rawInput: JSON.stringify({ file_path: 'entry/src/main/ets/components/BottomNavDock.ets' }),
        locations: [{ path: 'entry/src/main/ets/components/BottomNavDock.ets' }],
        content: [{ type: 'text', text: 'Read 291 lines from BottomNavDock.ets' }],
      },
      {
        id: 'e-t2',
        kind: 'tool',
        at: now - 555000,
        title: 'Edit',
        toolKind: 'edit',
        status: 'completed',
        rawInput: JSON.stringify({ file_path: 'entry/src/main/ets/components/BottomNavDock.ets' }),
        locations: [{ path: 'entry/src/main/ets/components/BottomNavDock.ets' }],
        content: [
          {
            type: 'diff',
            path: 'entry/src/main/ets/components/BottomNavDock.ets',
            oldText: 'barBottomMargin: this.bottomInset + 12,',
            newText: 'barBottomMargin: computeHdsTabBarBottomMargin(this.bottomInset, this.systemBottomInset),',
          },
        ],
      },
      {
        id: 'e-a1',
        kind: 'agent',
        at: now - 520000,
        durationMs: 14200,
        markdown: [
          'Fixed the double-applied bottom safe-area inset in `BottomNavDock.ets` (`#121`) and aligned the Liquid Glass chrome across phones and foldables.',
          '',
          '| Surface | Bottom Inset | Status |',
          '| :--- | :--- | :--- |',
          '| Gesture pill (phone) | `20 vp` on HdsTabs | Verified |',
          '| Floating `RequestBar` | `dock + 10 vp` | Zero overlap |',
          '| Mate X8 / MatePad Pro | Docked 320 vp rail | Zero double-Home |',
          '',
          '```ts',
          'export function computeHdsTabBarBottomMargin(bottomInset: number, sysBottom: number): number {',
          '  if (sysBottom > 0) return Math.round(sysBottom + 10);',
          '  return Math.max(16, computeDockBottomOffset(bottomInset, sysBottom) - 4);',
          '}',
          '```',
        ].join('\n'),
      },
      {
        id: 'e-te1',
        kind: 'turn_end',
        at: now - 519000,
        stopReason: 'end_turn',
        durationMs: 14200,
      },
    ];
    if (!isCleanReply && !isHero && !isDoneSwarm) {
      entries.push({
        id: 'e-dec1',
        kind: 'decision',
        at: now - 480000,
        updatedAt: now - 480000,
        title: 'Bottom Navigation Dock Geometry',
        prompt: 'Compare the floating Liquid Glass capsule against a classic full-width edge bar before shipping.',
        compare: 'side',
        status: this.decisionStatus,
        answer: this.decisionAnswer ?? undefined,
        options: [
          {
            id: 'opt-glass',
            label: 'Liquid Glass Pill',
            summary: '20 vp floating capsule + detached New Session circle with backdrop blur',
            then: 'Keep single-applied HdsTabs margin & sync with iOS / Android hi-fi',
            role: 'Recommended',
            recommended: true,
            preview: { kind: 'html', html: DEMO_DECISION_HTML_A },
          },
          {
            id: 'opt-edge',
            label: 'Classic Edge Bar',
            summary: 'Full-width solid bar anchored to the screen bottom edge',
            then: 'Flatten dock container and remove detached compose circle',
            preview: { kind: 'html', html: DEMO_DECISION_HTML_B },
          },
        ],
      });
    }

    return {
      seq: this.sessionSeqs.get(rawSessionId) ?? 12,
      older: 0,
      plan: {
        entries: [
          { content: 'Land chunk framing & bounded queue', status: 'completed' },
          { content: 'Wire chunk parser into sendMessage', status: 'completed' },
          { content: 'Run acp-integration suite and merge', status: isDoneSwarm ? 'completed' : 'in_progress' },
        ],
      },
      session: {
        id: rawSessionId,
        title: summaryTitle,
        agentId: 'claude-code',
        agentName: 'Claude Code',
        model: 'claude-opus-4-6',
        projectPath: this.isMac ? DEMO_PROJECT_HARMONY : DEMO_PROJECT_CLOUD,
        projectName: this.isMac ? 'yuyu-harmonyos' : 'cloud-api',
        status: 'idle',
        createdAt: now - 3600000,
        updatedAt: now - 45000,
        suggestion: isDoneSwarm ? 'Open pull request for ACP stream v2' : 'Check parser chunk types and verifier results',
        config: this.agentsOptions()[0]['config'],
        usage: {
          used: 64200,
          size: 200000,
          cost: { amount: 0.42, currency: 'USD' },
          tokens: { input: 184200, output: 11840, cacheRead: 162100, cacheWrite: 18400 },
          cache: { lastRequestAt: now - 520000, ttl: 300000 },
        },
        outputSpeed: {
          last: { tokens: 428, ms: 5760, approx: false, firstTokenMs: 410 },
          recent: [{ rate: 68, approx: false }, { rate: 74, approx: false }, { rate: 76, approx: false }],
          turn: { tokens: 1240, ms: 16750, requests: 3, approx: 0 },
          session: { tokens: 11840, ms: 160000, requests: 14, approx: 0 },
        },
        worktree: { path: DEMO_PROJECT_HARMONY, branch: isDoneSwarm ? 'feat/acp-stream-v2' : 'feat/acp-stream-parser', base: 'dev', baseOid: 'c51aea3', state: 'active' },
        pullRequests: [{ url: 'https://github.com/yuyu-works/yuyu-code/pull/248', owner: 'yuyu-works', repo: 'yuyu-code', number: 248, state: 'OPEN', failing: false }],
        queue: this.sessionQueues.get(rawSessionId) ?? [],
        swarm: isHero ? this.swarmSnapshot() : (isDoneSwarm ? this.doneSwarmSnapshot() : undefined),
      },
      entries,
    };
  }

  private pushDemoQueuePatch(sessionId: string): void {
    const nextSeq = (this.sessionSeqs.get(sessionId) ?? 12) + 1;
    this.sessionSeqs.set(sessionId, nextSeq);
    const queue = this.sessionQueues.get(sessionId) ?? [];
    this.pendingEvents.push(JSON.stringify({
      type: 'event',
      event: {
        type: 'session.patches',
        batch: {
          sessionId,
          seq: nextSeq,
          patches: [
            {
              op: 'session.update',
              changes: {
                queue,
              },
            },
          ],
        },
      },
    }));
  }

  private enqueueDemoMessage(params: JsonObj): JsonObj {
    const sessionId = typeof params['sessionId'] === 'string' ? (params['sessionId'] as string) : '';
    if (sessionId.length === 0) return { ok: true };
    const existing = this.sessionQueues.get(sessionId) ?? [];
    const text = typeof params['text'] === 'string' ? (params['text'] as string) : '';
    const rawContent = params['content'];
    const content = Array.isArray(rawContent) ? rawContent : [{ type: 'text', text }];
    const itemId = `demo-q-${++this.demoQueueCounter}`;
    const next = existing.concat([{ id: itemId, content }]);
    this.sessionQueues.set(sessionId, next);
    this.pushDemoQueuePatch(sessionId);
    return { ok: true, id: itemId };
  }

  private unqueueDemoMessage(params: JsonObj): JsonObj {
    const sessionId = typeof params['sessionId'] === 'string' ? (params['sessionId'] as string) : '';
    const itemId = typeof params['itemId'] === 'string' ? (params['itemId'] as string) : '';
    if (sessionId.length === 0 || itemId.length === 0) return { ok: true };
    const existing = this.sessionQueues.get(sessionId);
    if (existing === undefined) return { ok: true };
    const next: JsonObj[] = [];
    for (let i = 0; i < existing.length; i++) {
      if (String(existing[i]['id'] ?? '') !== itemId) next.push(existing[i]);
    }
    if (next.length !== existing.length) {
      this.sessionQueues.set(sessionId, next);
      this.pushDemoQueuePatch(sessionId);
    }
    return { ok: true };
  }

  private moveDemoQueued(params: JsonObj): JsonObj {
    const sessionId = typeof params['sessionId'] === 'string' ? (params['sessionId'] as string) : '';
    const itemId = typeof params['itemId'] === 'string' ? (params['itemId'] as string) : '';
    const rawBefore = params['beforeItemId'];
    const beforeItemId = typeof rawBefore === 'string' ? rawBefore : null;
    if (sessionId.length === 0 || itemId.length === 0 || beforeItemId === itemId) {
      return { moved: false };
    }
    const queue = this.sessionQueues.get(sessionId);
    if (queue === undefined || queue.length < 2) {
      return { moved: false };
    }
    let fromIndex = -1;
    for (let i = 0; i < queue.length; i++) {
      if (String(queue[i]['id'] ?? '') === itemId) {
        fromIndex = i;
        break;
      }
    }
    if (fromIndex < 0) {
      return { moved: false };
    }
    if (beforeItemId === null) {
      if (fromIndex === queue.length - 1) return { moved: false };
    } else {
      let targetIndex = -1;
      for (let i = 0; i < queue.length; i++) {
        if (String(queue[i]['id'] ?? '') === beforeItemId) {
          targetIndex = i;
          break;
        }
      }
      if (targetIndex < 0 || fromIndex + 1 === targetIndex) return { moved: false };
    }
    const moved = queue[fromIndex];
    const remaining: JsonObj[] = [];
    for (let i = 0; i < queue.length; i++) {
      if (i !== fromIndex) remaining.push(queue[i]);
    }
    if (beforeItemId === null) {
      remaining.push(moved);
      this.sessionQueues.set(sessionId, remaining);
      this.pushDemoQueuePatch(sessionId);
      return { moved: true };
    }
    const reordered: JsonObj[] = [];
    for (let i = 0; i < remaining.length; i++) {
      if (String(remaining[i]['id'] ?? '') === beforeItemId) {
        reordered.push(moved);
      }
      reordered.push(remaining[i]);
    }
    this.sessionQueues.set(sessionId, reordered);
    this.pushDemoQueuePatch(sessionId);
    return { moved: true };
  }

  private joinEntries(head: JsonObj[], middle: JsonObj[], tail?: JsonObj[]): JsonObj[] {
    const out: JsonObj[] = [];
    for (let i = 0; i < head.length; i++) out.push(head[i]);
    for (let i = 0; i < middle.length; i++) out.push(middle[i]);
    if (tail !== undefined) {
      for (let i = 0; i < tail.length; i++) out.push(tail[i]);
    }
    return out;
  }

  private demoTools(prefix: string, count: number, startMs: number): JsonObj[] {
    const out: JsonObj[] = [];
    for (let i = 0; i < count; i++) {
      out.push({
        id: `${prefix}-t-${i + 1}`,
        kind: 'tool',
        at: startMs + i * 2500,
        title: i % 2 === 0 ? 'Read' : 'Grep',
        toolKind: i % 2 === 0 ? 'read' : 'search',
        status: 'completed',
        rawInput: JSON.stringify({ file_path: `src/pages/search-${i + 1}.ts` }),
      });
    }
    return out;
  }

  private subagentShowcaseSnapshot(rawSessionId: string): JsonObj | null {
    const now = this.baseNow;
    const opts = this.agentsOptions();
    const claudeCfg = opts[0]['config'];
    const codexCfg = opts[2]['config'];
    const geminiCfg = opts[3]['config'];
    const opencodeCfg = opts[4]['config'];

    if (rawSessionId === DEMO_SUBAGENT_PARENT_RAW_ID) {
      return {
        seq: 18,
        older: 0,
        session: {
          id: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'Build search page',
          agentId: 'claude-code',
          agentName: 'Claude Code',
          model: 'claude-opus-5-6',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          branch: 'feat/search',
          status: 'running',
          turnStartedAt: now - 134000,
          createdAt: now - 900000,
          updatedAt: now - 5000,
          config: claudeCfg,
          usage: { used: 36000, size: 200000 },
          background: [
            { id: 'bg-dev', command: 'pnpm dev', title: 'pnpm dev', status: 'running', startedAt: now - 720000 },
            { id: 'bg-lint', command: 'pnpm lint --fix src', title: 'pnpm lint --fix src', status: 'completed', summary: '(exit code 0)', startedAt: now - 240000, endedAt: now - 237000 },
            { id: 'bg-fetch', command: 'git fetch origin main', title: 'git fetch origin main', status: 'completed', summary: '(exit code 0)', startedAt: now - 310000, endedAt: now - 309000 },
          ],
        },
        entries: [
          {
            id: 'sp-u1',
            kind: 'user',
            at: now - 160000,
            content: [{ type: 'text', text: 'Build a search page that filters items by title and tags. Inspect the existing code before editing.' }],
          },
          {
            id: 'sp-a1',
            kind: 'agent',
            at: now - 140000,
            markdown: 'These tasks are independent, so I split them across sub-agents while I scaffold the search bar.',
          },
          { id: 'sp-sa-1', kind: 'subagent', at: now - 135000, sessionId: 'sub-plan-search', title: 'Plan search page' },
          { id: 'sp-sa-2', kind: 'subagent', at: now - 110000, sessionId: 'sub-review-utils', title: 'Review helper utilities' },
          { id: 'sp-sa-3', kind: 'subagent', at: now - 90000, sessionId: 'sub-check-readme', title: 'Check README examples' },
          { id: 'sp-sa-4', kind: 'subagent', at: now - 300000, sessionId: 'sub-compare-api', title: 'Compare legacy endpoints' },
          { id: 'sp-sa-5', kind: 'subagent', at: now - 360000, sessionId: 'sub-check-dates', title: 'List date formatting sites' },
          { id: 'sp-sa-6', kind: 'subagent', at: now - 420000, sessionId: 'sub-audit-layout', title: 'Check export formatting' },
          { id: 'sp-sa-7', kind: 'subagent', at: now - 5000, sessionId: 'sub-just-started', title: 'Sketch empty states' },
          { id: 'sp-sa-8', kind: 'subagent', at: now - 42000, sessionId: 'sub-no-model', title: 'Scan icon assets' },
          { id: 'sp-sa-9', kind: 'subagent', at: now - 480000, sessionId: 'sub-pi-check', title: 'Verify keyboard shortcuts' },
          { id: 'sp-sa-10', kind: 'subagent', at: now - 310000, sessionId: 'sub-agent-empty', title: 'Compare two empty states', startedSession: true },
        ],
      };
    }

    if (rawSessionId === DEMO_SUBAGENT_GATEWAY_RAW_ID) {
      return {
        seq: 6,
        older: 0,
        session: {
          id: DEMO_SUBAGENT_GATEWAY_RAW_ID,
          title: 'Compare gateway routes',
          agentId: 'opencode',
          agentName: 'OpenCode',
          model: 'opencode/deepseek-v4.1-flash',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          branch: 'feat/gateway-eval',
          status: 'running',
          turnStartedAt: now - 74000,
          createdAt: now - 780000,
          updatedAt: now - 8000,
          config: opencodeCfg,
          provider: { providerId: 'prov-magpie', model: 'opencode/deepseek-v4.1-flash' },
        },
        entries: [
          { id: 'gw-u1', kind: 'user', at: now - 80000, content: [{ type: 'text', text: 'Compare DeepSeek V4.1 Flash through both Magpie upstreams.' }] },
          { id: 'gw-sa-1', kind: 'subagent', at: now - 70000, sessionId: 'sub-gw-opencode', title: 'Benchmark opencode route' },
          { id: 'gw-sa-2', kind: 'subagent', at: now - 55000, sessionId: 'sub-gw-workbuddy', title: 'Benchmark workbuddy route' },
        ],
      };
    }

    if (rawSessionId === DEMO_SUBAGENT_MANY_RAW_ID) {
      return {
        seq: 4,
        older: 0,
        session: {
          id: DEMO_SUBAGENT_MANY_RAW_ID,
          title: 'Audit 40 modules',
          agentId: 'claude-code~work',
          agentName: 'Claude Code (Work)',
          model: 'claude-sonnet-5-6',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          branch: 'chore/module-audit',
          status: 'running',
          turnStartedAt: now - 190000,
          createdAt: now - 1200000,
          updatedAt: now - 9000,
          config: claudeCfg,
        },
        entries: [
          { id: 'many-u1', kind: 'user', at: now - 200000, content: [{ type: 'text', text: 'Audit all 40 feature modules for missing exports.' }] },
        ],
      };
    }

    if (rawSessionId === 'sub-plan-search') {
      const entries: JsonObj[] = this.joinEntries(
        [
          { id: 'ps-u1', kind: 'user', at: now - 135000, content: [{ type: 'text', text: 'Inspect src/pages and src/api and write a read-only implementation plan for the search page.' }] },
          { id: 'ps-a1', kind: 'agent', at: now - 125000, markdown: 'I will check the directory layout and existing list hooks first, then write a step-by-step plan.' },
        ],
        this.demoTools('ps', 14, now - 120000),
        [
          { id: 'ps-a2', kind: 'agent', at: now - 20000, markdown: 'The list page already exposes `useItems`, so search can filter directly in memory without adding a new endpoint. Checking test coverage for empty states next.' },
        ],
      );
      return {
        seq: 20,
        older: 0,
        session: {
          id: 'sub-plan-search',
          origin: 'subagent',
          parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'Plan search page',
          agentId: 'claude-code',
          agentName: 'Claude Code',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'running',
          turnStartedAt: now - 130000,
          createdAt: now - 135000,
          updatedAt: now - 3000,
          subagent: { parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID, description: 'general-purpose', canCancel: true, model: 'claude-opus-5-6', effort: 'xhigh' },
          usage: {
            used: 29500,
            size: 1000000,
            tokens: { input: 29500, output: 1204, cacheRead: 27800, cacheWrite: 1700 },
            cache: { lastRequestAt: now - 48000, ttl: 300000 },
          },
          speed: {
            last: { tokens: 1204, ms: 15400, approx: false, firstTokenMs: 380 },
            recent: [
              { rate: 48, approx: false }, { rate: 62, approx: false }, { rate: 41, approx: false },
              { rate: 69, approx: false }, { rate: 54, approx: false }, { rate: 76, approx: false },
              { rate: 44, approx: false }, { rate: 71, approx: false }, { rate: 58, approx: false },
              { rate: 84, approx: false }, { rate: 67, approx: false }, { rate: 78, approx: false },
            ],
            turn: { tokens: 2420, ms: 32100, requests: 4, approx: 0 },
            session: { tokens: 3820, ms: 51200, requests: 14, approx: 0 },
          },
        },
        entries,
      };
    }

    if (rawSessionId === 'sub-nested-tokens') {
      return {
        seq: 8,
        older: 0,
        session: {
          id: 'sub-nested-tokens',
          origin: 'subagent',
          parentId: 'sub-plan-search',
          title: 'Inspect token helpers',
          agentId: 'claude-code',
          agentName: 'Claude Code',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'running',
          turnStartedAt: now - 42000,
          createdAt: now - 45000,
          updatedAt: now - 4000,
          subagent: { parentSessionId: 'sub-plan-search', description: 'Explore', canCancel: true, model: 'claude-haiku-5-5', effort: 'low' },
          usage: { used: 8400, size: 200000 },
        },
        entries: this.joinEntries(
          [{ id: 'nt-u1', kind: 'user', at: now - 45000, content: [{ type: 'text', text: 'Check how search tokens normalize diacritics.' }] }],
          this.demoTools('nt', 4, now - 40000),
        ),
      };
    }

    if (rawSessionId === 'sub-check-readme') {
      const pending = this.readmeApprovalState === 'pending';
      const approved = this.readmeApprovalState === 'approved';
      const entries: JsonObj[] = this.joinEntries(
        [{ id: 'cr-u1', kind: 'user', at: now - 90000, content: [{ type: 'text', text: 'Verify all code snippets in README still build cleanly.' }] }],
        this.demoTools('cr', 6, now - 86000),
      );
      if (pending) {
        entries.push({
          id: 'req-perm-readme',
          kind: 'tool',
          at: now - 81000,
          title: 'Bash',
          toolKind: 'execute',
          status: 'pending',
          rawInput: JSON.stringify({ command: 'pnpm build' }),
          permission: {
            requestId: 'perm-readme-build',
            risk: 'low',
            options: [
              { optionId: 'allow_once', id: 'allow_once', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'reject_once', id: 'reject_once', name: 'Deny', kind: 'reject_once' },
            ],
          },
        });
      }
      return {
        seq: 12,
        older: 0,
        session: {
          id: 'sub-check-readme',
          origin: 'subagent',
          parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'Check README examples',
          agentId: 'claude-code',
          agentName: 'Claude Code',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: pending ? 'awaiting_permission' : (approved ? 'running' : 'ready'),
          turnStartedAt: pending || approved ? now - 81000 : undefined,
          createdAt: now - 90000,
          updatedAt: now - 6000,
          subagent: { parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID, description: 'doc-writer', canCancel: true, model: 'claude-haiku-5-5', effort: 'medium' },
          usage: { used: 18200, size: 200000 },
        },
        entries,
      };
    }

    if (rawSessionId === 'sub-review-utils') {
      return {
        seq: 14,
        older: 0,
        session: {
          id: 'sub-review-utils',
          origin: 'subagent',
          parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'Review helper utilities',
          agentId: 'claude-code~work',
          agentName: 'Claude Code (Work)',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'running',
          turnStartedAt: now - 108000,
          createdAt: now - 110000,
          updatedAt: now - 4000,
          subagent: { parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID, description: 'code-reviewer', canCancel: true, model: 'claude-sonnet-5-6', effort: 'low' },
          usage: { used: 247000, size: 272000 },
        },
        entries: this.joinEntries(
          [{ id: 'ru-u1', kind: 'user', at: now - 110000, content: [{ type: 'text', text: 'Review query-matching helper utilities for edge cases.' }] }],
          this.demoTools('ru', 9, now - 105000),
        ),
      };
    }

    if (rawSessionId === 'sub-just-started') {
      return {
        seq: 2,
        older: 0,
        session: {
          id: 'sub-just-started',
          origin: 'subagent',
          parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'Sketch empty states',
          agentId: 'claude-code',
          agentName: 'Claude Code',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'running',
          turnStartedAt: now - 4000,
          createdAt: now - 5000,
          updatedAt: now - 2000,
          subagent: { parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID, description: 'Explore', canCancel: true, model: 'claude-opus-5-6', effort: 'xhigh' },
        },
        entries: [
          { id: 'js-u1', kind: 'user', at: now - 5000, content: [{ type: 'text', text: 'Draft two empty-state layouts for zero search matches.' }] },
        ],
      };
    }

    if (rawSessionId === 'sub-no-model') {
      return {
        seq: 7,
        older: 0,
        session: {
          id: 'sub-no-model',
          origin: 'subagent',
          parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'Scan icon assets',
          agentId: 'opencode',
          agentName: 'OpenCode',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'running',
          turnStartedAt: now - 40000,
          createdAt: now - 42000,
          updatedAt: now - 7000,
          subagent: { parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID, description: 'Explore', canCancel: true },
          usage: { used: 12100, size: 200000 },
        },
        entries: this.joinEntries(
          [{ id: 'nm-u1', kind: 'user', at: now - 42000, content: [{ type: 'text', text: 'Find which search icons already exist in the icon registry.' }] }],
          this.demoTools('nm', 4, now - 38000),
        ),
      };
    }

    if (rawSessionId === 'sub-compare-api') {
      return {
        seq: 16,
        older: 0,
        session: {
          id: 'sub-compare-api',
          origin: 'subagent',
          parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'Compare legacy endpoints',
          agentId: 'claude-code',
          agentName: 'Claude Code',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'ready',
          createdAt: now - 300000,
          updatedAt: now - 252000,
          subagent: { parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID, description: 'Explore', canCancel: false, model: 'claude-haiku-5-5' },
          usage: { used: 24600, size: 200000 },
        },
        entries: this.joinEntries(
          [{ id: 'ca-u1', kind: 'user', at: now - 300000, content: [{ type: 'text', text: 'Check whether the existing list API already returns tag fields.' }] }],
          this.demoTools('ca', 11, now - 296000),
          [
            { id: 'ca-a1', kind: 'agent', at: now - 253000, markdown: 'The existing list endpoint already returns `tags`, so search needs no new API route. Dates are returned in local time without an offset.' },
            { id: 'ca-te1', kind: 'turn_end', at: now - 252000, stopReason: 'end_turn', durationMs: 48000 },
          ],
        ),
      };
    }

    if (rawSessionId === 'sub-check-dates') {
      return {
        seq: 11,
        older: 0,
        session: {
          id: 'sub-check-dates',
          origin: 'subagent',
          parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'List date formatting sites',
          agentId: 'claude-code~work',
          agentName: 'Claude Code (Work)',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'failed',
          createdAt: now - 360000,
          updatedAt: now - 296000,
          subagent: { parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID, description: 'code-reviewer', canCancel: false, model: 'claude-sonnet-5-6', effort: 'low' },
          usage: { used: 19400, size: 200000 },
        },
        entries: this.joinEntries(
          [{ id: 'cd-u1', kind: 'user', at: now - 360000, content: [{ type: 'text', text: 'Find all local date formatters that assume UTC.' }] }],
          this.demoTools('cd', 7, now - 355000),
          [
            { id: 'cd-a1', kind: 'agent', at: now - 297000, markdown: 'Search check hit a syntax error in `date-range.ts` before finishing the scan.' },
            { id: 'cd-te1', kind: 'turn_end', at: now - 296000, stopReason: 'failed', durationMs: 64000 },
          ],
        ),
      };
    }

    if (rawSessionId === 'sub-audit-layout') {
      return {
        seq: 9,
        older: 0,
        session: {
          id: 'sub-audit-layout',
          origin: 'subagent',
          parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'Check export formatting',
          agentId: 'claude-code',
          agentName: 'Claude Code',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'ready',
          createdAt: now - 420000,
          updatedAt: now - 290000,
          subagent: { parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID, description: 'Explore', canCancel: false, model: 'claude-sonnet-5-6', effort: 'high' },
          usage: { used: 15800, size: 200000 },
        },
        entries: this.joinEntries(
          [{ id: 'al-u1', kind: 'user', at: now - 420000, content: [{ type: 'text', text: 'Check CSV quoting rules across export helpers.' }] }],
          this.demoTools('al', 5, now - 412000),
          [
            { id: 'al-te1', kind: 'turn_end', at: now - 290000, stopReason: 'cancelled', durationMs: 130000 },
          ],
        ),
      };
    }

    if (rawSessionId === 'sub-pi-check') {
      return {
        seq: 6,
        older: 0,
        session: {
          id: 'sub-pi-check',
          origin: 'subagent',
          parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'Verify keyboard shortcuts',
          agentId: 'claude-code',
          agentName: 'Claude Code',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'ready',
          createdAt: now - 480000,
          updatedAt: now - 448000,
          subagent: { parentSessionId: DEMO_SUBAGENT_PARENT_RAW_ID, description: 'Explore', canCancel: false, model: 'claude-haiku-5-5 (medium)' },
          usage: { used: 9200, size: 200000 },
        },
        entries: this.joinEntries(
          [{ id: 'pi-u1', kind: 'user', at: now - 480000, content: [{ type: 'text', text: 'Check Cmd+K and Escape bindings in the search overlay.' }] }],
          this.demoTools('pi', 3, now - 476000),
          [
            { id: 'pi-a1', kind: 'agent', at: now - 449000, markdown: 'Verified Cmd+K focuses the input and Escape dismisses the search panel cleanly.' },
            { id: 'pi-te1', kind: 'turn_end', at: now - 448000, stopReason: 'end_turn', durationMs: 32000 },
          ],
        ),
      };
    }

    if (rawSessionId === 'sub-user-csv') {
      return {
        seq: 5,
        older: 0,
        session: {
          id: 'sub-user-csv',
          origin: 'user',
          parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'Add CSV export',
          agentId: 'codex',
          agentName: 'Codex',
          model: 'gpt-5.5',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'running',
          turnStartedAt: now - 185000,
          createdAt: now - 240000,
          updatedAt: now - 10000,
          config: codexCfg,
        },
        entries: [
          { id: 'uc-u1', kind: 'user', at: now - 240000, content: [{ type: 'text', text: 'Add a CSV export button beside the search filters.' }] },
          { id: 'uc-sa-1', kind: 'subagent', at: now - 55000, sessionId: 'sub-csv-worker', title: 'Parse column headers' },
        ],
      };
    }

    if (rawSessionId === 'sub-csv-worker') {
      return {
        seq: 4,
        older: 0,
        session: {
          id: 'sub-csv-worker',
          origin: 'subagent',
          parentId: 'sub-user-csv',
          title: 'Parse column headers',
          agentId: 'codex',
          agentName: 'Codex',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'running',
          turnStartedAt: now - 52000,
          createdAt: now - 55000,
          updatedAt: now - 8000,
          subagent: { parentSessionId: 'sub-user-csv', description: 'Explore', canCancel: true, model: 'gpt-5.5', effort: 'high' },
        },
        entries: this.joinEntries(
          [{ id: 'cw-u1', kind: 'user', at: now - 55000, content: [{ type: 'text', text: 'List the fields exported by the existing JSON serializer.' }] }],
          this.demoTools('cw', 3, now - 50000),
        ),
      };
    }

    if (rawSessionId === 'sub-agent-empty') {
      return {
        seq: 6,
        older: 0,
        session: {
          id: 'sub-agent-empty',
          origin: 'user',
          parentId: DEMO_SUBAGENT_PARENT_RAW_ID,
          title: 'Compare two empty states',
          agentId: 'gemini',
          agentName: 'Gemini CLI',
          model: 'gemini-3-pro',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'ready',
          createdAt: now - 310000,
          updatedAt: now - 238000,
          config: geminiCfg,
        },
        entries: [
          { id: 'ae-u1', kind: 'user', at: now - 310000, from: { sessionId: DEMO_SUBAGENT_PARENT_RAW_ID }, content: [{ type: 'text', text: 'Compare keeping the search box visible vs showing recent items on zero matches.' }] },
          { id: 'ae-a1', kind: 'agent', at: now - 239000, markdown: 'Keep the search input anchored on empty results and show the three most recently viewed items underneath.' },
          { id: 'ae-te1', kind: 'turn_end', at: now - 238000, stopReason: 'end_turn', durationMs: 72000 },
        ],
      };
    }

    if (rawSessionId === 'sub-gw-opencode' || rawSessionId === 'sub-gw-workbuddy') {
      const isOpencode = rawSessionId === 'sub-gw-opencode';
      return {
        seq: 7,
        older: 0,
        session: {
          id: rawSessionId,
          origin: 'subagent',
          parentId: DEMO_SUBAGENT_GATEWAY_RAW_ID,
          title: isOpencode ? 'Benchmark opencode route' : 'Benchmark workbuddy route',
          agentId: 'opencode',
          agentName: 'OpenCode',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: 'running',
          turnStartedAt: now - (isOpencode ? 64000 : 49000),
          createdAt: now - (isOpencode ? 70000 : 55000),
          updatedAt: now - 4000,
          subagent: {
            parentSessionId: DEMO_SUBAGENT_GATEWAY_RAW_ID,
            description: 'Explore',
            canCancel: true,
            model: isOpencode ? 'opencode/deepseek-v4.1-flash' : 'workbuddy/deepseek-v4.1-flash',
          },
          usage: { used: isOpencode ? 14200 : 11800, size: 128000 },
        },
        entries: this.joinEntries(
          [{ id: `${rawSessionId}-u1`, kind: 'user', at: now - 70000, content: [{ type: 'text', text: 'Measure streaming latency and JSON tool calling on this upstream.' }] }],
          this.demoTools(rawSessionId, isOpencode ? 6 : 5, now - 62000),
        ),
      };
    }

    if (rawSessionId.startsWith('sub-mod-')) {
      const idx = Number(rawSessionId.slice('sub-mod-'.length)) || 1;
      const running = idx <= 4;
      const isSecond = idx % 2 === 0;
      const modelId = idx % 3 === 0 ? 'claude-haiku-5-5' : (idx % 3 === 1 ? 'claude-opus-5-6' : 'claude-sonnet-5-6');
      const effort = idx % 4 === 0 ? undefined : (idx % 3 === 1 ? 'xhigh' : 'low');
      const entries: JsonObj[] = this.joinEntries(
        [{ id: `${rawSessionId}-u1`, kind: 'user', at: now - (600000 - idx * 8000), content: [{ type: 'text', text: `Audit module ${idx} exports.` }] }],
        this.demoTools(rawSessionId, 2 + (idx % 7), now - (590000 - idx * 8000)),
      );
      if (!running) {
        entries.push({ id: `${rawSessionId}-te1`, kind: 'turn_end', at: now - (400000 - idx * 6000), stopReason: 'end_turn', durationMs: 24000 + idx * 1000 });
      }
      return {
        seq: 6,
        older: 0,
        session: {
          id: rawSessionId,
          origin: 'subagent',
          parentId: DEMO_SUBAGENT_MANY_RAW_ID,
          title: `Audit module ${rawSessionId.slice('sub-mod-'.length)}`,
          agentId: isSecond ? 'claude-code~work' : 'claude-code',
          agentName: isSecond ? 'Claude Code (Work)' : 'Claude Code',
          projectPath: DEMO_PROJECT_HARMONY,
          projectName: 'yuyu-harmonyos',
          status: running ? 'running' : 'ready',
          turnStartedAt: running ? now - (20000 + idx * 7000) : undefined,
          createdAt: now - (600000 - idx * 8000),
          updatedAt: running ? now - 3000 : now - (400000 - idx * 6000),
          subagent: {
            parentSessionId: DEMO_SUBAGENT_MANY_RAW_ID,
            description: 'Explore',
            canCancel: running,
            model: modelId,
            effort,
          },
          usage: { used: 8000 + idx * 400, size: 200000 },
        },
        entries,
      };
    }

    return null;
  }

  private answerDecision(params: JsonObj): JsonObj {
    const kind = String(params['kind'] ?? 'pick');
    const optionId = typeof params['optionId'] === 'string' ? (params['optionId'] as string) : undefined;
    const note = typeof params['note'] === 'string' ? (params['note'] as string) : undefined;
    const now = Date.now();
    this.decisionStatus = 'answered';
    this.decisionAnswer = {
      kind,
      optionId,
      note,
      at: now,
      undoUntil: now + 30000,
      device: { id: 'demo-harmony-phone', name: 'HUAWEI Mate 90 Pro' },
    };
    return { answeredAt: now, undoUntil: now + 30000 };
  }

  private buildInitialBots(): JsonObj {
    const now = this.baseNow;
    if (this.isMac) {
      return {
        bots: [
          {
            id: DEMO_BOT_PRIMARY_ID,
            name: 'Yuyu Ops',
            handle: 'yuyu-ops',
            description: 'Coordinates PR checks, HAP builds, and visual QA across Apple & Huawei devices',
            avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
            agentId: 'claude-code',
            model: 'claude-opus-4-6',
            effort: 'high',
            status: 'working',
            paused: false,
            activeCount: 2,
            needsYouCount: 1,
            todayCount: 9,
            memoryCount: 14,
            unread: true,
            createdAt: now - 864000000,
            updatedAt: now - 30000,
            lastActivityAt: now - 30000,
            roleMarkdown: 'You monitor HarmonyOS & Android builds, verify UI snapshots, and report regressions concisely.',
            scope: { level: 'edit', web: true },
            limits: { maxConcurrent: 4, maxDaily: 40, timeLimitMinutes: 20, maxUnattendedRounds: 6 },
            mainSessionId: 'bot-sess-ops-main',
            defaultChatId: 'chat-ops-main',
            chats: [
              { id: 'chat-ops-main', title: 'Main coordination', kind: 'main', sessionId: 'bot-sess-ops-main', updatedAt: now - 30000, unread: true },
              { id: 'chat-ops-release', title: 'v0.1.24 Release Gate', kind: 'thread', sessionId: 'bot-sess-ops-rel', updatedAt: now - 3600000, unread: false },
            ],
            notify: { needsYou: true, finished: true, digest: 'daily' },
            authorizedHosts: [
              { hostId: DEMO_MAC_HOST_ID, name: 'Demo Mac Studio', projectMode: 'selected', projects: [{ path: DEMO_PROJECT_HARMONY, name: 'yuyu-harmonyos' }] },
            ],
            webhooks: [
              { id: 'wh-github-ci', name: 'GitHub Actions CI', enabled: true, authMode: 'hmac', lastDeliveryAt: now - 420000 },
            ],
          },
          {
            id: 'bot-design-critic',
            name: 'Pixel Auditor',
            handle: 'pixel-auditor',
            description: 'Audits typography, safe-area insets, and bilingual truncation across screenshots',
            avatar: { kind: 'preset', preset: 'owl', palette: 'indigo' },
            agentId: 'gemini',
            model: 'gemini-3-pro',
            status: 'idle',
            paused: false,
            activeCount: 0,
            needsYouCount: 0,
            todayCount: 5,
            memoryCount: 8,
            unread: true,
            createdAt: now - 604800000,
            updatedAt: now - 900000,
            lastActivityAt: now - 900000,
            roleMarkdown: 'Inspect rendered mobile screenshots for spacing, alignment, and contrast.',
            scope: { level: 'read', web: false },
            limits: { maxConcurrent: 2, maxDaily: 25, timeLimitMinutes: 15, maxUnattendedRounds: 4 },
            mainSessionId: 'bot-sess-pixel-main',
            defaultChatId: 'chat-pixel-main',
            chats: [{ id: 'chat-pixel-main', title: 'UI Audits', kind: 'main', sessionId: 'bot-sess-pixel-main', updatedAt: now - 900000, unread: true }],
          },
        ],
        requests: [
          {
            id: 'breq-1',
            botId: DEMO_BOT_PRIMARY_ID,
            title: 'Verify Mate X8 unfolded sidebar & empty detail state',
            status: 'running',
            source: 'chat',
            sessionId: DEMO_HERO_SESSION_RAW_ID,
            createdAt: now - 600000,
            updatedAt: now - 30000,
          },
          {
            id: 'breq-2',
            botId: DEMO_BOT_PRIMARY_ID,
            title: 'Confirm yuyu_kit 465/465 protocol vector tests',
            status: 'done',
            source: 'webhook',
            createdAt: now - 3600000,
            updatedAt: now - 3200000,
          },
        ],
      };
    }
    return {
      bots: [
        {
          id: 'bot-hk-sentinel',
          name: 'Relay Sentinel',
          handle: 'relay-sentinel',
          description: 'Watches AP-East relay latency, TLS pins, and SSH vault leases on HK Build Server',
          avatar: { kind: 'preset', preset: 'compass', palette: 'sage' },
          agentId: 'codex',
          model: 'gpt-5.3-codex',
          status: 'idle',
          paused: false,
          activeCount: 0,
          needsYouCount: 0,
          todayCount: 4,
          memoryCount: 6,
          unread: false,
          createdAt: now - 432000000,
          updatedAt: now - 1800000,
          lastActivityAt: now - 1800000,
          roleMarkdown: 'Watch relay latency and notify on anomalies.',
          scope: { level: 'read', web: false },
          limits: { maxConcurrent: 2, maxDaily: 30, timeLimitMinutes: 10, maxUnattendedRounds: 3 },
          mainSessionId: 'bot-sess-sentinel',
          defaultChatId: 'chat-sentinel',
          chats: [{ id: 'chat-sentinel', title: 'Health Watch', kind: 'main', sessionId: 'bot-sess-sentinel', updatedAt: now - 1800000, unread: false }],
        },
      ],
      requests: [],
    };
  }

  private newBotChat(botId: string): JsonObj {
    const bots = this.botsState['bots'] as JsonObj[];
    const bot = bots.find((row: JsonObj): boolean => row['id'] === botId);
    if (!bot) return {};
    const chats = bot['chats'] as JsonObj[];
    // As on the computer, the session starts with the first message. Reuse an empty chat.
    const empty = chats.find((chat: JsonObj): boolean =>
      chat['kind'] === 'user' && !chat['archived'] && !chat['sessionId']);
    if (empty) return { chatId: empty['id'], bot };
    const now = Date.now();
    const chatId = 'demo-chat-' + botId + '-' + chats.length;
    chats.push({ id: chatId, kind: 'user', sessionId: null, title: '', archived: false, createdAt: now, updatedAt: now });
    bot['updatedAt'] = now;
    return { chatId, bot };
  }

  private botById(botId: string): JsonObj {
    const list = this.botsState['bots'] as JsonObj[];
    for (let i = 0; i < list.length; i++) {
      if (String(list[i]['id']) === botId) return { bot: list[i] };
    }
    return { bot: list[0] };
  }

  private botChannelsList(): JsonObj {
    return {
      channels: [
        { key: 'plugin:telegram', name: 'Telegram', state: 'connected', identity: '@yuyu_ops_bot' },
        { key: 'plugin:slack', name: 'Slack', state: 'connected', identity: '#harmony-release' },
      ],
    };
  }

  private botTargetsList(): JsonObj {
    return {
      targets: [
        { hostId: DEMO_MAC_HOST_ID, name: 'Demo Mac Studio', platform: 'darwin', online: true, projects: [{ path: DEMO_PROJECT_HARMONY, name: 'yuyu-harmonyos' }] },
        { hostId: DEMO_LINUX_HOST_ID, name: 'HK Build Server', platform: 'linux', online: true, projects: [{ path: DEMO_PROJECT_CLOUD, name: 'cloud-api' }] },
      ],
    };
  }

  private botMemoryProposals(): JsonObj {
    return {
      proposals: [
        {
          id: 'mp-1',
          title: 'Always verify HdsTabs single-applied bottom inset',
          description: 'Avoid double-applying bottomInset when HdsTabs.barFloatingStyle is active',
          body: 'HdsTabs internally avoids TYPE_NAVIGATION_INDICATOR; keep barBottomMargin at 4 vp on gesture phones.',
          createdAt: this.baseNow - 1200000,
        },
      ],
    };
  }

  private botSpaceList(): JsonObj {
    return {
      entries: [
        { name: 'release-checklist.md', path: 'release-checklist.md', kind: 'file', size: 1840, updatedAt: this.baseNow - 600000 },
        { name: 'emulator-shots', path: 'emulator-shots', kind: 'folder', size: 0, updatedAt: this.baseNow - 300000 },
      ],
    };
  }

  private botWorkspaceList(): JsonObj {
    return {
      entries: [
        { name: 'checklist.md', path: 'checklist.md', kind: 'file', size: 142, updatedAt: this.baseNow - 300000 },
        { name: 'hifi-notes.md', path: 'hifi-notes.md', kind: 'file', size: 924, updatedAt: this.baseNow - 900000 },
      ],
    };
  }

  private artifactsList(): JsonObj[] {
    const now = this.baseNow;
    if (!this.isMac) {
      return [
        {
          id: 'art-relay-bench',
          title: 'AP-East Relay Latency Benchmark',
          type: 'page',
          project: 'cloud-api',
          version: 2,
          sessionId: 'sess-hk-bench',
          pages: 1,
          size: 4820,
          updatedAt: now - 3600000,
        },
      ];
    }
    return [
      {
        id: 'art-hifi-report',
        title: 'HarmonyOS Hi-Fi Verification Report',
        type: 'page',
        project: 'yuyu-harmonyos',
        version: 3,
        sessionId: DEMO_HERO_SESSION_RAW_ID,
        pages: 1,
        size: 6120,
        updatedAt: now - 900000,
      },
      {
        id: 'art-arch-spec',
        title: 'Adaptive Split-View Architecture Spec',
        type: 'document',
        project: 'yuyu-harmonyos',
        version: 2,
        sessionId: 'sess-arkts-build',
        pages: 1,
        size: 3910,
        updatedAt: now - 7200000,
      },
      {
        id: 'art-release-deck',
        title: 'Yuyu Code Cross-Platform Deck',
        type: 'slides',
        project: 'yuyu-code',
        version: 1,
        sessionId: 'sess-kettu-proto',
        pages: 12,
        size: 12400,
        updatedAt: now - 43200000,
      },
      {
        id: 'art-theme-tokens',
        title: 'Dynamic Theme Palette Canvas',
        type: 'page',
        project: 'yuyu-harmonyos',
        version: 4,
        sessionId: 'sess-theme-engine',
        canvas: true,
        pages: 4,
        size: 8280,
        updatedAt: now - 18000000,
      },
    ];
  }

  private readArtifact(id: string): JsonObj {
    return {
      id,
      title: 'HarmonyOS Hi-Fi Verification Report',
      version: 3,
      html: DEMO_ARTIFACT_HTML,
      files: [{ path: 'index.html', type: 'text/html', size: DEMO_ARTIFACT_HTML.length }],
    };
  }

  private buildInitialRoutines(): JsonObj[] {
    const now = this.baseNow;
    if (!this.isMac) {
      return [
        {
          id: 'rt-hk-cve',
          name: 'Dependency & CVE Security Scan',
          prompt: 'Audit npm and cargo dependencies on HK cluster and summarize critical CVEs.',
          agentId: 'codex',
          projectPath: DEMO_PROJECT_CLOUD,
          enabled: true,
          trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '03:00' } },
          scope: { level: 'read', web: false },
          lastRun: { id: 'run-hk-1', routineId: 'rt-hk-cve', status: 'succeeded', trigger: 'schedule', startedAt: now - 28800000, endedAt: now - 28740000, summary: 'Zero critical CVEs found across 42 packages' },
          nextRunAt: now + 57600000,
          createdAt: now - 604800000,
          updatedAt: now - 28800000,
        },
      ];
    }
    return [
      {
        id: 'rt-daily-pr',
        name: 'Morning PR & CI Digest',
        prompt: 'Summarize open pull requests, failing checks, and review blockers across yuyu-code.',
        agentId: 'claude-code',
        projectPath: DEMO_PROJECT_MAIN,
        enabled: true,
        trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '09:30' } },
        scope: { level: 'read', web: true },
        lastRun: { id: 'run-pr-1', routineId: 'rt-daily-pr', status: 'succeeded', trigger: 'schedule', startedAt: now - 3600000, endedAt: now - 3542000, summary: 'Reviewed 6 PRs, zero blockers' },
        nextRunAt: now + 82800000,
        createdAt: now - 1209600000,
        updatedAt: now - 3600000,
      },
      {
        id: 'rt-nightly-hap',
        name: 'Nightly HarmonyOS HAP Build & Test',
        prompt: 'Run npm test --prefix yuyu_kit and hvigorw assembleHap, report any ArkTS warnings.',
        agentId: 'codex',
        projectPath: DEMO_PROJECT_HARMONY,
        enabled: true,
        trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '02:00' } },
        scope: { level: 'commands', web: false },
        lastRun: { id: 'run-hap-1', routineId: 'rt-nightly-hap', status: 'succeeded', trigger: 'schedule', startedAt: now - 43200000, endedAt: now - 43120000, summary: '465/465 passed · entry-default-unsigned.hap built in 25s' },
        nextRunAt: now + 43200000,
        createdAt: now - 864000000,
        updatedAt: now - 43200000,
      },
      {
        id: 'rt-weekly-usage',
        name: 'Weekly Token & Cost Review',
        prompt: 'Compare weekly spend by model and suggest prompt caching improvements.',
        agentId: 'gemini',
        projectPath: DEMO_PROJECT_MAIN,
        enabled: false,
        trigger: { kind: 'schedule', schedule: { kind: 'weekly', days: [5], time: '18:00' } },
        scope: { level: 'read', web: false },
        lastRun: { id: 'run-use-1', routineId: 'rt-weekly-usage', status: 'succeeded', trigger: 'schedule', startedAt: now - 345600000, endedAt: now - 345520000, summary: 'Prompt cache hit rate improved to 88%' },
        nextRunAt: now + 259200000,
        createdAt: now - 1728000000,
        updatedAt: now - 345600000,
      },
    ];
  }

  private updateRoutine(params: JsonObj): JsonObj {
    const id = String(params['id'] ?? params['routineId'] ?? '');
    const changes = (params['changes'] as JsonObj | undefined) ?? params;
    for (let i = 0; i < this.routinesState.length; i++) {
      if (String(this.routinesState[i]['id']) === id) {
        if (typeof changes['enabled'] === 'boolean') {
          this.routinesState[i]['enabled'] = changes['enabled'];
        }
        return this.routinesState[i];
      }
    }
    return this.routinesState[0] ?? {};
  }

  private workflowsList(): JsonObj[] {
    if (!this.isMac) return [];
    return [
      {
        id: 'wf-hifi-gate',
        name: 'HarmonyOS Hi-Fi Release Gate',
        description: 'Run yuyu_kit tests, assemble HAP, capture phone & foldable screens, and audit layout',
        enabled: true,
        steps: [
          { id: 's1', title: 'Run protocol test suite', agentId: 'codex' },
          { id: 's2', title: 'Build HarmonyOS HAP', agentId: 'claude-code' },
          { id: 's3', title: 'Visual polish audit', agentId: 'gemini' },
        ],
      },
      {
        id: 'wf-security-audit',
        name: 'Noise & E2EE Security Review',
        description: 'Verify Noise_IK vectors, certificate pins, and Asset Store key handling',
        enabled: true,
        steps: [
          { id: 's1', title: 'Check test vectors', agentId: 'claude-code' },
          { id: 's2', title: 'Audit storage boundaries', agentId: 'codex' },
        ],
      },
    ];
  }

  private tasksList(): JsonObj[] {
    if (!this.isMac) return [];
    const now = this.baseNow;
    return [
      {
        id: 'task-hifi-ship',
        title: 'Ship HarmonyOS NEXT Hi-Fi Sync',
        workflowId: 'wf-hifi-gate',
        workflowName: 'HarmonyOS Hi-Fi Release Gate',
        projectPath: DEMO_PROJECT_HARMONY,
        status: 'running',
        stepIndex: 2,
        stepCount: 3,
        createdAt: now - 7200000,
        updatedAt: now - 120000,
      },
    ];
  }

  private usageSummary(params: JsonObj): JsonObj {
    const rawStarts = Array.isArray(params['dayStarts']) ? (params['dayStarts'] as unknown[]) : [];
    const dayCount = rawStarts.length > 0 ? rawStarts.length : 30;
    const days: JsonObj[] = [];
    const agents = this.isMac ? ['claude-code', 'codex', 'gemini'] : ['claude-code', 'codex'];
    const mult = this.isMac ? 1.0 : 0.45;

    for (let d = 0; d < dayCount; d++) {
      const wave = 0.55 + 0.45 * Math.abs(Math.sin((d + 3) * 0.65));
      for (let a = 0; a < agents.length; a++) {
        const weight = a === 0 ? 1.0 : a === 1 ? 0.58 : 0.34;
        const input = Math.round(42000 * wave * weight * mult);
        const output = Math.round(9800 * wave * weight * mult);
        const cacheRead = Math.round(135000 * wave * weight * mult);
        const cacheWrite = Math.round(16000 * wave * weight * mult);
        const reasoning = a === 1 ? Math.round(4200 * wave * mult) : Math.round(1800 * wave * weight * mult);
        const cost = Number(((input * 0.000003 + output * 0.000015 + cacheRead * 0.0000003) * 1.1).toFixed(4));
        days.push({
          day: d,
          agentId: agents[a],
          input,
          output,
          reasoning,
          cacheRead,
          cacheWrite,
          requests: Math.max(2, Math.round(18 * wave * weight)),
          turns: Math.max(1, Math.round(6 * wave * weight)),
          cost,
          unpricedTokens: 0,
          cacheSaved: Number((cacheRead * 0.0000027).toFixed(4)),
        });
      }
    }

    const clock: JsonObj[] = [];
    for (let h = 8; h <= 23; h++) {
      const peak = h >= 10 && h <= 21 ? 1.0 : 0.4;
      clock.push({
        hour: h,
        agentId: 'claude-code',
        input: Math.round(18000 * peak * mult),
        output: Math.round(4200 * peak * mult),
        reasoning: Math.round(900 * peak * mult),
        cacheRead: Math.round(64000 * peak * mult),
        cacheWrite: Math.round(6200 * peak * mult),
        requests: Math.round(9 * peak),
        turns: Math.round(3 * peak),
        cost: Number((0.18 * peak * mult).toFixed(3)),
        unpricedTokens: 0,
        cacheSaved: Number((0.14 * peak * mult).toFixed(3)),
      });
    }

    const models: JsonObj[] = [
      { model: 'claude-opus-4-6', agentId: 'claude-code', input: Math.round(640000 * mult), output: Math.round(142000 * mult), reasoning: Math.round(38000 * mult), cacheRead: Math.round(2180000 * mult), cacheWrite: Math.round(240000 * mult), requests: 214, turns: 74, cost: Number((14.82 * mult).toFixed(2)), unpricedTokens: 0, cacheSaved: Number((6.45 * mult).toFixed(2)) },
      { model: 'claude-sonnet-4-6', agentId: 'claude-code', input: Math.round(420000 * mult), output: Math.round(96000 * mult), reasoning: Math.round(12000 * mult), cacheRead: Math.round(1420000 * mult), cacheWrite: Math.round(150000 * mult), requests: 168, turns: 61, cost: Number((6.24 * mult).toFixed(2)), unpricedTokens: 0, cacheSaved: Number((3.82 * mult).toFixed(2)) },
      { model: 'gpt-5.3-codex', agentId: 'codex', input: Math.round(510000 * mult), output: Math.round(118000 * mult), reasoning: Math.round(64000 * mult), cacheRead: Math.round(1120000 * mult), cacheWrite: Math.round(80000 * mult), requests: 142, turns: 52, cost: Number((5.96 * mult).toFixed(2)), unpricedTokens: 0, cacheSaved: Number((2.41 * mult).toFixed(2)) },
      { model: 'gemini-3-pro', agentId: 'gemini', input: Math.round(290000 * mult), output: Math.round(62000 * mult), reasoning: Math.round(18000 * mult), cacheRead: Math.round(680000 * mult), cacheWrite: Math.round(45000 * mult), requests: 78, turns: 29, cost: Number((2.18 * mult).toFixed(2)), unpricedTokens: 0, cacheSaved: Number((1.12 * mult).toFixed(2)) },
    ];

    const projects: JsonObj[] = this.isMac
      ? [
          { project: DEMO_PROJECT_HARMONY, scratch: false, agentId: 'claude-code', input: 680000, output: 158000, reasoning: 32000, cacheRead: 2240000, cacheWrite: 245000, requests: 234, turns: 82, cost: 13.45, unpricedTokens: 0, cacheSaved: 6.12 },
          { project: DEMO_PROJECT_MAIN, scratch: false, agentId: 'codex', input: 520000, output: 112000, reasoning: 44000, cacheRead: 1380000, cacheWrite: 120000, requests: 164, turns: 58, cost: 7.86, unpricedTokens: 0, cacheSaved: 3.45 },
          { project: DEMO_PROJECT_RELAY, scratch: false, agentId: 'gemini', input: 240000, output: 54000, reasoning: 16000, cacheRead: 590000, cacheWrite: 42000, requests: 72, turns: 26, cost: 2.14, unpricedTokens: 0, cacheSaved: 1.08 },
        ]
      : [
          { project: DEMO_PROJECT_CLOUD, scratch: false, agentId: 'claude-code', input: 310000, output: 68000, reasoning: 14000, cacheRead: 980000, cacheWrite: 92000, requests: 98, turns: 34, cost: 5.42, unpricedTokens: 0, cacheSaved: 2.38 },
        ];

    return {
      days,
      clock,
      models,
      projects,
      sources: { 'claude-code': 'logs', codex: 'logs', gemini: 'logs' },
      first: this.baseNow - 90 * 86400000,
      agents,
      pricesAsOf: '2026-12-01',
    };
  }

  private usageTotal(): JsonObj {
    if (this.isMac) {
      return {
        total: 1482600,
        byAgent: { 'claude-code': 842400, codex: 418200, gemini: 222000 },
        requests: 94,
        turns: 31,
        cost: 4.86,
        unpricedTokens: 0,
        cacheSaved: 2.94,
      };
    }
    return {
      total: 426400,
      byAgent: { 'claude-code': 284000, codex: 142400 },
      requests: 32,
      turns: 11,
      cost: 1.42,
      unpricedTokens: 0,
      cacheSaved: 0.88,
    };
  }

  private usageStatus(): JsonObj {
    return {
      fromComputer: true,
      unavailable: false,
      recordSince: this.baseNow - 90 * 86400000,
      scanning: null,
      logs: [
        { agentId: 'claude-code', locations: ['~/.claude/projects'], found: true, rows: 1420, first: this.baseNow - 90 * 86400000, last: this.baseNow - 60000, syncedAt: this.baseNow - 60000, error: null },
        { agentId: 'codex', locations: ['~/.codex/sessions'], found: true, rows: 680, first: this.baseNow - 60 * 86400000, last: this.baseNow - 120000, syncedAt: this.baseNow - 60000, error: null },
      ],
    };
  }

  private filesList(): JsonObj {
    return {
      paths: [
        'entry/src/main/ets/components/BottomNavDock.ets',
        'entry/src/main/ets/components/TabTopBar.ets',
        'entry/src/main/ets/components/AdaptiveShellLayout.ets',
        'entry/src/main/ets/pages/Index.ets',
        'entry/src/main/ets/pages/HomeSessionsTab.ets',
        'entry/src/main/ets/pages/SessionDetailPage.ets',
        'entry/src/main/ets/pages/UsageTabView.ets',
        'entry/src/main/ets/theme/Palette.ets',
        'build-profile.json5',
        'AGENTS.md',
      ],
      truncated: false,
    };
  }

  private filesRead(path: string): JsonObj {
    const text = this.fileTexts[path] ?? DEMO_SOURCE_FILE_BOTTOM_DOCK;
    return {
      kind: 'text',
      path,
      size: text.length,
      text,
      version: 'v1',
      editable: true,
    };
  }

  private buildInitialProviders(): JsonObj[] {
    const model = (id: string, name: string, contextWindow: number, input: number, output: number): JsonObj => ({
      id, name, enabled: true, contextWindow, source: 'preset', reasoning: true,
      price: input > 0 ? { input, output, currency: 'USD' } : null,
    });
    const key = (last4: string): JsonObj => ({ set: true, last4 });
    const balance = (total: number, age: number): JsonObj =>
      ({ total, currency: 'USD', fetchedAt: this.baseNow - age, error: null });
    return [
      {
        id: 'prov-anthropic', name: 'Anthropic Direct', icon: 'anthropic', kind: 'preset', presetId: 'anthropic',
        key: key('94A2'), endpoints: { anthropic: 'https://api.anthropic.com' }, balance: balance(42.8, 300000),
        models: [
          model('claude-opus-4-6', 'Claude Opus 4.6', 200000, 15, 75),
          model('claude-sonnet-4-6', 'Claude Sonnet 4.6', 200000, 3, 15),
        ],
      },
      {
        id: 'prov-openai', name: 'OpenAI', icon: 'openai', kind: 'preset', presetId: 'openai',
        key: key('3C1F'),
        endpoints: { chat: 'https://api.openai.com/v1', responses: 'https://api.openai.com/v1' },
        balance: balance(28.4, 600000),
        models: [model('gpt-5.3-codex', 'GPT-5.3 Codex', 256000, 2.5, 10)],
      },
      {
        id: 'prov-openrouter', name: 'OpenRouter Gateway', icon: 'openrouter', kind: 'preset', presetId: 'openrouter',
        key: key('7E8B'), endpoints: { chat: 'https://openrouter.ai/api/v1' }, balance: balance(18.9, 900000),
        models: [
          model('google/gemini-3-pro', 'Gemini 3 Pro', 1000000, 1.25, 5),
          model('deepseek/deepseek-r2', 'DeepSeek R2', 128000, 0.55, 2.19),
        ],
      },
      {
        id: 'prov-ollama', name: 'Local Ollama (M4 Max)', icon: 'ollama', kind: 'preset', presetId: 'ollama',
        isLocal: true, key: { set: false, last4: null }, endpoints: { chat: 'http://127.0.0.1:11434/v1' },
        models: [model('qwen3-coder:32b', 'Qwen3 Coder 32B', 128000, 0, 0)],
      },
      {
        id: 'prov-magpie', name: 'Magpie', icon: 'custom', kind: 'custom',
        key: key('5A9C'), endpoints: { chat: 'https://gateway.magpie.test/v1' }, balance: balance(61.0, 240000),
        models: [
          model('opencode/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 128000, 0.2, 0.8),
          model('workbuddy/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 128000, 0.2, 0.8),
        ],
      },
    ];
  }

  private providerPresets(): JsonObj {
    const preset = (id: string, name: string, category: string, endpoints: JsonObj, models: JsonObj[]): JsonObj =>
      ({ id, name, icon: id, category, authKind: 'bearer', endpoints, models });
    return {
      sequence: 1, updatedAt: '2026-12-01', pricesAsOf: '2026-12-01', source: 'bundled',
      presets: [
        preset('anthropic', 'Anthropic', 'official', { anthropic: 'https://api.anthropic.com' }, [
          { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', contextWindow: 200000, price: { input: 15, output: 75, currency: 'USD' }, recommended: true },
          { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', contextWindow: 200000, price: { input: 3, output: 15, currency: 'USD' }, recommended: true },
        ]),
        preset('deepseek', 'DeepSeek', 'official',
          { anthropic: 'https://api.deepseek.com/anthropic', chat: 'https://api.deepseek.com/v1' }, [
            { id: 'deepseek-r2', name: 'DeepSeek R2', contextWindow: 128000, price: { input: 0.55, output: 2.19, currency: 'USD' }, recommended: true },
          ]),
        preset('openrouter', 'OpenRouter', 'aggregator', { chat: 'https://openrouter.ai/api/v1' }, [
          { id: 'google/gemini-3-pro', name: 'Gemini 3 Pro', contextWindow: 1000000, price: { input: 1.25, output: 5, currency: 'USD' }, recommended: true },
        ]),
        preset('ollama', 'Ollama', 'local', { chat: 'http://127.0.0.1:11434/v1' }, []),
      ],
    };
  }

  private createProvider(input: JsonObj): JsonObj {
    const apiKey = String(input['apiKey'] ?? '');
    const created: JsonObj = {
      ...input, id: `prov-${this.providers.length + 1}`, kind: input['presetId'] === undefined ? 'custom' : 'preset',
      key: { set: apiKey.length > 0, last4: apiKey.length > 8 ? apiKey.slice(-4) : null },
    };
    delete created['apiKey'];
    this.providers = this.providers.concat([created]);
    return created;
  }

  private updateProvider(id: string, patch: JsonObj): JsonObj | null {
    this.providers = this.providers.map((p: JsonObj): JsonObj => (p['id'] === id ? { ...p, ...patch } : p));
    return this.providers.find((p: JsonObj): boolean => p['id'] === id) ?? null;
  }

  private buildInitialAgentProviders(): Record<string, JsonObj> {
    return {
      'claude-code': {
        bindings: [
          { providerId: 'prov-anthropic', mainModel: 'claude-sonnet-4-6' },
          { providerId: 'prov-openrouter', mainModel: 'google/gemini-3-pro' },
        ],
        defaultSelection: { kind: 'official' },
        officialDisabled: false,
      },
      codex: {
        bindings: [{ providerId: 'prov-openai', mainModel: 'gpt-5.3-codex' }],
        defaultSelection: { kind: 'official' },
        officialDisabled: false,
      },
      opencode: {
        bindings: [
          { providerId: 'prov-magpie', mainModel: 'opencode/deepseek-v4.1-flash' },
          { providerId: 'prov-openrouter', mainModel: 'deepseek/deepseek-r2' },
          { providerId: 'prov-ollama', mainModel: 'qwen3-coder:32b' },
        ],
        officialDisabled: false,
      },
    };
  }

  private agentProvidersOf(params: JsonObj): JsonObj {
    return this.agentProviders[String(params['agentId'] ?? '')] ?? { bindings: [] };
  }

  private changeAgentProviders(params: JsonObj, change: JsonObj): JsonObj {
    const next: JsonObj = { ...this.agentProvidersOf(params), ...change };
    this.agentProviders[String(params['agentId'] ?? '')] = next;
    return next;
  }

  private sshVaultSnapshot(): JsonObj {
    const now = this.baseNow;
    return {
      enabled: true,
      servers: [
        {
          id: 'ssh-prod-sg',
          alias: 'prod-sg-01',
          host: '10.88.12.4',
          port: 22,
          username: 'deploy',
          tier: 'production',
          credentialId: 'cred-ed25519',
          groups: ['Production'],
          signIn: 'credential',
          source: 'manual',
          note: 'Primary Singapore relay edge node',
          hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:k8vQ2xM9pR4tW7nL1cB6yH3jD5fS8gA0eZ', verifiedAt: now - 864000000 },
          updatedAt: now - 1800000,
        },
        {
          id: 'ssh-stage-hk',
          alias: 'staging-hk-02',
          host: '10.20.0.14',
          port: 2222,
          username: 'builder',
          tier: 'standard',
          credentialId: 'cred-ed25519',
          groups: ['Staging'],
          signIn: 'credential',
          source: 'manual',
          note: 'HarmonyOS & Android build runner',
          hostKey: { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:mN4pL9rK2wQ7xV3bC6zF1hJ8tY5dG0sA2e', verifiedAt: now - 432000000 },
          updatedAt: now - 3600000,
        },
        {
          id: 'ssh-gpu-04',
          alias: 'gpu-eval-04',
          host: '192.168.8.40',
          port: 22,
          username: 'mlops',
          tier: 'standard',
          credentialId: 'cred-1p',
          groups: ['Lab'],
          signIn: 'credential',
          source: 'manual',
          note: 'Local inference & benchmark server',
          updatedAt: now - 86400000,
        },
      ],
      credentials: [
        { id: 'cred-ed25519', label: 'Yuyu Infra Ed25519', authType: 'key', hasSecret: true, createdAt: now - 2592000000, updatedAt: now - 2592000000 },
        { id: 'cred-1p', label: '1Password SSH Agent', authType: 'agent', agentProvider: '1password', hasSecret: true, createdAt: now - 864000000, updatedAt: now - 864000000 },
      ],
      plainTextSecrets: false,
    };
  }

  private sshLeases(): JsonObj[] {
    const now = this.baseNow;
    return [
      {
        id: 'lease-sg-1',
        sessionId: DEMO_HERO_SESSION_RAW_ID,
        agentName: 'Claude Code',
        serverIds: ['ssh-prod-sg'],
        serverAliases: ['prod-sg-01'],
        tier: 'production',
        level: 'exec',
        createdAt: now - 300000,
        expiresAt: now + 1500000,
        approvedByDevice: 'HUAWEI Mate 90 Pro',
      },
    ];
  }

  private cloudSyncState(): JsonObj {
    return {
      enabled: this.syncEnabled,
      status: this.syncEnabled ? 'idle' : 'disabled',
      plan: 'pro',
      cloudOff: false,
      keyInitialized: true,
      keyFingerprint: 'KTTU-7F4A-91C2-E80B-3D61',
      lastKeyVerifiedAt: this.syncLastAt,
      lastSyncAt: this.syncLastAt,
      vaultGeneration: 14,
      objectCount: 68,
      syncedDomainCount: 13,
      usedBytes: 5033164,
      quotaBytes: 52428800,
      coreDomains: {
        settings: true,
        themes: true,
        skills: true,
        mcp: true,
        workflows: true,
        'commands-roles': true,
        plugins: true,
        memory: true,
        secrets: true,
        'hosts-network': true,
        'tasks-board': true,
        'client-prefs': true,
      },
      optionalDomains: { botPersonas: true, routines: true, sshBookmarks: false, modelProviders: false },
      backendId: 'kettu-cloud',
      availableBackends: [
        { id: 'kettu-cloud', name: 'Yuyu Cloud', kind: 'official' },
        { id: 'own-storage', name: 'Own S3 / WebDAV', kind: 'plugin' },
      ],
      relayPushEnabled: true,
      autoTrustPairedKeyHandoff: true,
      requireExecutableGate: true,
      pendingApprovals: [],
      conflicts: [],
      snapshots: [],
      maxSnapshots: 10,
      handoff: null,
      onlinePeers: [
        { hostId: 'mac-studio-01', name: 'Demo Mac Studio', platform: 'darwin' },
        { hostId: 'hk-build-02', name: 'HK Build Server', platform: 'linux' },
      ],
      managePlanUrl: 'https://example.com/account/',
      error: null,
    };
  }

  private buildInitialThemes(): JsonObj[] {
    return [
      {
        id: 'nordic-frost',
        source: {
          kind: 'marketplace',
          listingId: 'mkt-theme-nordic',
          version: '1.2.0',
          publisher: 'yuyu-works',
          name: 'Nordic Frost',
        },
        dir: '/demo/themes/nordic-frost',
        assets: [],
        manifest: {
          format: 2,
          name: 'Nordic Frost',
          author: 'yuyu-works',
          description: 'Cool slate frost with arctic sapphire accents',
          version: '1.2.0',
          light: {
            'bg-app': '#EDF4FA',
            'bg-desk': '#E3EEF7',
            'bg-surface': '#FFFFFF',
            'bg-subtle': '#DAE6F2',
            'control-on': '#1B66D6',
            'attention': '#E06224',
            'text-primary': '#0E1C2E',
            'text-secondary': '#3B526B',
            'text-muted': '#677E96',
            'border-default': '#C5D6E8',
          },
          dark: {
            'bg-app': '#0B131F',
            'bg-desk': '#0F1929',
            'bg-surface': '#132033',
            'bg-subtle': '#1C2E45',
            'control-on': '#52A5FF',
            'attention': '#F57A3D',
            'text-primary': '#EBF3FC',
            'text-secondary': '#A7BED6',
            'text-muted': '#708AA6',
            'border-default': '#243954',
          },
          tokens: {
            'radius-base': 14,
            'radius-scale': 1.05,
          },
        },
      },
      {
        id: 'midnight-obsidian',
        source: {
          kind: 'user',
        },
        dir: '/demo/themes/midnight-obsidian',
        assets: [],
        manifest: {
          format: 2,
          name: 'Midnight Obsidian',
          author: 'FoxLab',
          description: 'Dark-only low-glare obsidian workspace for late sessions',
          version: '1.0.2',
          dark: {
            'bg-app': '#0D0E12',
            'bg-desk': '#12141A',
            'bg-surface': '#181B24',
            'bg-subtle': '#222633',
            'control-on': '#6EA8FE',
            'attention': '#F59E0B',
            'text-primary': '#F1F4FA',
            'text-secondary': '#A8B1C4',
            'text-muted': '#747E93',
            'border-default': '#2B3040',
          },
          tokens: {
            'radius-base': 12,
          },
        },
      },
    ];
  }

  private installMarketplaceThemeDemo(params: JsonObj): JsonObj {
    const listingId = String(params['listingId'] ?? '');
    if (listingId === 'mkt-theme-matcha') {
      const existing = this.installedThemes.findIndex((t: JsonObj): boolean => t['id'] === 'matcha-paper');
      const next: JsonObj = {
        id: 'matcha-paper',
        source: {
          kind: 'marketplace',
          listingId: 'mkt-theme-matcha',
          version: '1.1.0',
          publisher: 'yuyu-works',
          name: 'Matcha Paper',
        },
        dir: '/demo/themes/matcha-paper',
        assets: [],
        manifest: {
          format: 2,
          name: 'Matcha Paper',
          author: 'yuyu-works',
          description: 'Organic matcha tint and calm paper contrast',
          version: '1.1.0',
          light: {
            'bg-app': '#F1F6EE',
            'bg-desk': '#E6EFE2',
            'bg-surface': '#FCFDFB',
            'bg-subtle': '#DCE7D7',
            'control-on': '#2B7A57',
            'attention': '#D96B27',
            'text-primary': '#16241B',
            'text-secondary': '#40594A',
            'text-muted': '#6C8475',
            'border-default': '#CAD9C8',
          },
          dark: {
            'bg-app': '#0F1712',
            'bg-desk': '#131D17',
            'bg-surface': '#17241C',
            'bg-subtle': '#213328',
            'control-on': '#4CC48F',
            'attention': '#F0843E',
            'text-primary': '#ECF5EE',
            'text-secondary': '#ADC4B5',
            'text-muted': '#779382',
            'border-default': '#2A4033',
          },
        },
      };
      if (existing >= 0) this.installedThemes[existing] = next;
      else this.installedThemes.push(next);
      return { status: 'installed', id: 'matcha-paper', ignored: [], show: null };
    }
    return { status: 'installed', id: 'nordic-frost', ignored: [], show: null };
  }

  private addCustomThemeDemo(params: JsonObj): JsonObj {
    const file = String(params['file'] ?? 'custom.json');
    const text = typeof params['text'] === 'string' ? (params['text'] as string) : '';
    let name = file.replace(/\.(json|zip)$/i, '') || 'Custom Theme';
    let manifest: JsonObj = {
      format: 2,
      name,
      light: { 'bg-app': '#F7F8FA', 'control-on': '#2A78D6' },
      dark: { 'bg-app': '#121318', 'control-on': '#58A6FF' },
    };
    if (text.length > 0) {
      try {
        const parsed = JSON.parse(text) as JsonObj;
        if (typeof parsed['name'] === 'string' && (parsed['name'] as string).trim().length > 0) {
          name = (parsed['name'] as string).trim();
        }
        manifest = parsed;
      } catch {
        return { status: 'failed', error: { kind: 'invalid-json', message: 'Invalid JSON' } };
      }
    }
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom-theme';
    const next: JsonObj = {
      id,
      source: { kind: 'user' },
      dir: `/demo/themes/${id}`,
      assets: [],
      manifest,
    };
    const idx = this.installedThemes.findIndex((t: JsonObj): boolean => t['id'] === id);
    if (idx >= 0) this.installedThemes[idx] = next;
    else this.installedThemes.push(next);
    return { status: 'installed', id, ignored: [], show: null };
  }

  private removeThemeDemo(id: string): JsonObj {
    const before = this.installedThemes.length;
    this.installedThemes = this.installedThemes.filter((t: JsonObj): boolean => String(t['id']) !== id);
    return { removed: this.installedThemes.length < before };
  }

  private marketCommunity(): JsonObj {
    return {
      items: [
        { id: 'mkt-1', kind: 'skill', name: 'ArkTS Strict Reviewer', author: 'Yuyu Code', summary: 'Checks ArkTS 1.1 strict mode, safe-area insets, and Liquid Glass parity', installs: 2840, verified: true, tags: ['harmonyos', 'arkts'] },
        { id: 'mkt-2', kind: 'mcp', name: 'GitHub PR Inspector', author: 'Yuyu Code', summary: 'Inspect pull requests, diff hunks, and GitHub Actions logs inline', installs: 9420, verified: true, tags: ['git', 'ci'] },
        { id: 'mkt-3', kind: 'workflow', name: 'Mobile Visual Polish Pipeline', author: 'DesignOps', summary: 'Capture multi-screen emulator walkthroughs and audit layout regressions', installs: 1960, verified: true, tags: ['qa', 'mobile'] },
        {
          id: 'mkt-theme-nordic',
          kind: 'theme',
          name: 'Nordic Frost',
          author: 'yuyu-works',
          summary: 'Cool slate frost with arctic sapphire accents and gentle surface radii',
          installs: 4820,
          verified: true,
          version: '1.2.0',
          tags: ['cool', 'blue', 'minimal'],
          theme: {
            modes: ['light', 'dark'],
            preview: {
              light: {
                'bg-app': '#EDF4FA',
                'bg-desk': '#E3EEF7',
                'bg-surface': '#FFFFFF',
                'text-primary': '#0E1C2E',
                'text-muted': '#677E96',
                'control-on': '#1B66D6',
                'border-default': '#C5D6E8',
              },
              dark: {
                'bg-app': '#0B131F',
                'bg-desk': '#0F1929',
                'bg-surface': '#132033',
                'text-primary': '#EBF3FC',
                'text-muted': '#708AA6',
                'control-on': '#52A5FF',
                'border-default': '#243954',
              },
            },
            image: false,
            parts: ['colors', 'shape'],
            contrast: { light: 0, dark: 0 },
            css: false,
          },
        },
        {
          id: 'mkt-theme-matcha',
          kind: 'theme',
          name: 'Matcha Paper',
          author: 'yuyu-works',
          summary: 'Organic matcha tint with botanical forest contrast and calm code colors',
          installs: 3410,
          verified: true,
          version: '1.1.0',
          tags: ['green', 'paper', 'calm'],
          theme: {
            modes: ['light', 'dark'],
            preview: {
              light: {
                'bg-app': '#F1F6EE',
                'bg-desk': '#E6EFE2',
                'bg-surface': '#FCFDFB',
                'text-primary': '#16241B',
                'text-muted': '#6C8475',
                'control-on': '#2B7A57',
                'border-default': '#CAD9C8',
              },
              dark: {
                'bg-app': '#0F1712',
                'bg-desk': '#131D17',
                'bg-surface': '#17241C',
                'text-primary': '#ECF5EE',
                'text-muted': '#779382',
                'control-on': '#4CC48F',
                'border-default': '#2A4033',
              },
            },
            image: false,
            parts: ['colors', 'code'],
            contrast: { light: 0, dark: 1 },
            css: true,
          },
        },
      ],
      total: 5,
    };
  }

  private marketCommunityListing(id: string): JsonObj {
    const items = (this.marketCommunity()['items'] as JsonObj[]) ?? [];
    const found = items.find((it: JsonObj): boolean => String(it['id']) === id);
    if (found === undefined) return {};
    return {
      listing: found,
      theme: found['theme'] ?? null,
      themeImage: null,
      readme: `# ${String(found['name'] ?? '')}\n\n${String(found['summary'] ?? '')}`,
    };
  }

  private marketSkills(): JsonObj {
    return {
      skills: [
        { id: 'skill-arkts', name: 'ArkTS Strict Reviewer', description: 'Enforce ArkTS 1.1 types & HarmonyOS UI conventions', enabled: true, source: 'community' },
        { id: 'skill-hifi', name: 'Liquid Glass Hi-Fi Guide', description: 'Align spacing, backdrop blur, and bilingual copy', enabled: true, source: 'builtin' },
      ],
    };
  }

  private marketCatalog(): JsonObj {
    return {
      items: [
        { id: 'cat-mcp-kettu', kind: 'mcp', name: 'Yuyu Workspace MCP', description: 'Artifacts, browser, devices, and terminals bridge', installed: true },
        { id: 'cat-mcp-postgres', kind: 'mcp', name: 'PostgreSQL Read-Only', description: 'Inspect schemas and run read-only EXPLAIN queries', installed: false },
      ],
    };
  }

  private memoryOverviewResult(): JsonObj {
    const builtinCaps: JsonObj = {
      semanticSearch: false,
      write: true,
      update: true,
      delete: true,
      sessionContext: true,
    };
    const resolveLayer = (layer: string): JsonObj => {
      const ov = this.memoryLayerOverrides[layer];
      const backendId = typeof ov === 'string' && ov.length > 0 ? ov : this.memoryDefaultBackend;
      return {
        backendId,
        overridden: typeof ov === 'string' && ov.length > 0,
        state: 'ready',
        capabilities: builtinCaps,
      };
    };
    const providers: JsonObj = { defaultBackend: this.memoryDefaultBackend };
    if (Object.keys(this.memoryLayerOverrides).length > 0) {
      providers['layerOverrides'] = this.memoryLayerOverrides;
    }
    return {
      enabled: this.memoryEnabled,
      global: this.memoryEntriesForScope({ layer: 'global' }),
      projects: [
        { path: DEMO_PROJECT_HARMONY, name: 'yuyu-harmonyos', count: 2 },
        { path: DEMO_PROJECT_MAIN, name: 'yuyu-code', count: 1 },
      ],
      importable: 0,
      providers,
      availableBackends: [],
      layers: {
        global: resolveLayer('global'),
        project: resolveLayer('project'),
        bot: resolveLayer('bot'),
      },
    };
  }

  private setMemoryProvidersResult(params: JsonObj): JsonObj {
    const nextDefault = typeof params['defaultBackend'] === 'string' && (params['defaultBackend'] as string).length > 0
      ? params['defaultBackend'] as string
      : 'builtin';
    this.memoryDefaultBackend = nextDefault;
    const nextOverrides: Record<string, string | null> = {};
    const rawOv = params['layerOverrides'];
    if (rawOv !== null && typeof rawOv === 'object' && !Array.isArray(rawOv)) {
      const rec = rawOv as JsonObj;
      const layerKeys: string[] = ['global', 'project', 'bot'];
      for (let i = 0; i < layerKeys.length; i++) {
        const lk = layerKeys[i];
        const v = rec[lk];
        if (typeof v === 'string' && v.length > 0) {
          nextOverrides[lk] = v;
        }
      }
    }
    this.memoryLayerOverrides = nextOverrides;
    const result: JsonObj = { defaultBackend: this.memoryDefaultBackend };
    if (Object.keys(this.memoryLayerOverrides).length > 0) {
      result['layerOverrides'] = this.memoryLayerOverrides;
    }
    return result;
  }

  private memoryBackendStatusResult(params: JsonObj): JsonObj {
    const backendId = typeof params['backendId'] === 'string' ? params['backendId'] as string : 'builtin';
    return {
      backendId,
      state: 'ready',
      healthy: true,
      counts: { global: 1, project: 2, bot: 1 },
    };
  }

  private memoryQueryResult(params: JsonObj): JsonObj {
    const list = this.memoryEntriesForScope(params['scope']);
    const query = typeof params['query'] === 'string' ? (params['query'] as string).trim().toLowerCase() : '';
    const filtered: JsonObj[] = [];
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (query.length === 0) {
        filtered.push(e);
        continue;
      }
      const title = String(e['title'] ?? '').toLowerCase();
      const desc = String(e['description'] ?? '').toLowerCase();
      const body = String(e['body'] ?? '').toLowerCase();
      if (title.includes(query) || desc.includes(query) || body.includes(query)) {
        filtered.push(e);
      }
    }
    const offset = typeof params['offset'] === 'number' && params['offset'] > 0 ? Math.floor(params['offset'] as number) : 0;
    const limit = typeof params['limit'] === 'number' && params['limit'] >= 1 ? Math.floor(params['limit'] as number) : 30;
    const items = filtered.slice(offset, offset + limit);
    return {
      items,
      hasMore: offset + items.length < filtered.length,
      total: filtered.length,
      mode: 'keyword',
    };
  }

  private memoryGetResult(params: JsonObj): JsonObj | null {
    const id = typeof params['id'] === 'string' ? params['id'] as string : '';
    const list = this.memoryEntriesForScope(params['scope']);
    for (let i = 0; i < list.length; i++) {
      if (String(list[i]['id'] ?? '') === id) return list[i];
    }
    return null;
  }

  private memoryEntriesForScope(scope: unknown): JsonObj[] {
    const rec = scope !== null && typeof scope === 'object' && !Array.isArray(scope) ? scope as JsonObj : null;
    const layer = rec !== null && typeof rec['layer'] === 'string' ? rec['layer'] as string : 'global';
    const all = this.memoryEntries();
    const out: JsonObj[] = [];
    for (let i = 0; i < all.length; i++) {
      if (String(all[i]['scope'] ?? '') === layer) out.push(all[i]);
    }
    return out;
  }

  private memoryEntries(): JsonObj[] {
    return [
      { id: 'mem-1', scope: 'project', title: 'One-way Model Provider Architecture', description: 'Providers only manage endpoints/keys/models; agents choose providers', body: 'Providers only manage endpoints, keys, and models; agents choose which providers to bind.', createdAt: this.baseNow - 86400000, updatedAt: this.baseNow - 86400000 },
      { id: 'mem-2', scope: 'project', title: 'HdsTabs Single-Applied Bottom Inset (#121)', description: 'Pass 4 vp barBottomMargin on gesture phones to prevent double-inset floating', body: 'Pass 4 vp barBottomMargin on gesture phones to prevent double-inset floating.', createdAt: this.baseNow - 3600000, updatedAt: this.baseNow - 3600000 },
      { id: 'mem-3', scope: 'global', title: 'Conventional Commits in English', description: 'Keep commit messages and code comments in English', body: 'Keep commit messages and code comments in English.', createdAt: this.baseNow - 172800000, updatedAt: this.baseNow - 172800000 },
      { id: 'mem-4', scope: 'bot', title: 'Daily Release Checklist', description: 'Summarize CI status before escalating failures', body: 'Always summarize failing CI jobs before escalating.', createdAt: this.baseNow - 7200000, updatedAt: this.baseNow - 7200000 },
    ];
  }
}

// Neutral, personal-data-free fixture for verifying three-place pinning across online, legacy, and offline computers.
export const PIN_DEMO_MAC_ID: string = 'pin-mac';
export const PIN_DEMO_WORKSTATION_ID: string = 'pin-workstation';
export const PIN_DEMO_BUILD_ID: string = 'pin-build';
export const PIN_DEMO_RELEASE_SESSION_ID: string = `${PIN_DEMO_MAC_ID}/sess-release-notes`;
export const PIN_DEMO_LEGACY_SESSION_ID: string = `${PIN_DEMO_WORKSTATION_ID}/sess-tls-renew`;

export function createGlobalPinDemoHosts(): DemoPairedHostSeed[] {
  return [
    {
      id: PIN_DEMO_MAC_ID,
      hostKey: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
      name: 'Mac Studio',
      platform: 'darwin',
      version: '0.2.0',
      route: 'direct',
      addresses: [{ host: '192.168.1.50', port: 9876 }],
      relay: { id: 'pin-mac-relay', urls: ['https://relay.example.test'] },
    },
    {
      id: PIN_DEMO_WORKSTATION_ID,
      hostKey: 'DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD',
      name: 'Workstation',
      platform: 'linux',
      version: '0.1.24',
      route: 'relay',
      addresses: [{ host: '10.10.0.12', port: 9876 }],
      relay: { id: 'pin-ws-relay', urls: ['https://relay.example.test'] },
    },
    {
      id: PIN_DEMO_BUILD_ID,
      hostKey: 'EEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEEE',
      name: 'Build-01',
      platform: 'linux',
      version: '0.2.0',
      route: 'relay',
      addresses: [{ host: '10.10.0.21', port: 9876 }],
      relay: { id: 'pin-build-relay', urls: ['https://relay.example.test'] },
    },
  ];
}

export class GlobalPinDemoResponder {
  private readonly hostId: string;
  private readonly isMac: boolean;
  private readonly supportsSidebarPins: boolean;
  private readonly baseNow: number;
  private projects: JsonObj[];
  private noProject: JsonObj;
  private sessions: JsonObj[];
  private tasks: JsonObj[];
  private bots: JsonObj[];
  private botPins: Record<string, JsonObj>;

  constructor(hostId: string) {
    this.hostId = hostId;
    this.isMac = hostId === PIN_DEMO_MAC_ID;
    this.supportsSidebarPins = this.isMac;
    this.baseNow = Date.now();
    this.projects = this.seedProjects();
    this.noProject = this.isMac
      ? { count: 1, sidebarPins: true }
      : { count: 0 };
    this.sessions = this.seedSessions();
    this.tasks = this.seedTasks();
    this.bots = this.seedBots();
    this.botPins = this.isMac
      ? {
        'bot-release': { pinnedAt: this.baseNow - 300000, pinScope: 'sidebar' },
        'bot-digest': { pinnedAt: this.baseNow - 240000 },
      }
      : {};
  }

  handle(rawJson: string): string | null {
    const env = parseEnvelope(rawJson);
    if (env === null) return null;
    const result = this.dispatch(env.method, env.params);
    return okResponse(env.id, result);
  }

  private dispatch(method: string, params: JsonObj): unknown {
    switch (method) {
      case 'host.info':
        return {
          name: this.isMac ? 'Mac Studio' : 'Workstation',
          system: this.isMac ? 'macOS 15.4' : 'Ubuntu 24.04 LTS',
          platform: this.isMac ? 'darwin' : 'linux',
          arch: 'arm64',
          version: this.supportsSidebarPins ? '0.2.0' : '0.1.24',
          kind: this.isMac ? 'desktop' : 'daemon',
          deviceId: this.hostId,
        };
      case 'agents.list':
        return [
          { id: 'claude-code', name: 'Claude Code', state: 'ready', registered: true, cliInstalled: true, forkSession: true },
          { id: 'codex', name: 'Codex', state: 'ready', registered: true, cliInstalled: true },
          { id: 'gemini', name: 'Gemini CLI', state: 'ready', registered: true, cliInstalled: true },
        ];
      case 'projects.list':
        return this.projects;
      case 'projects.noProject':
        return this.noProject;
      case 'projects.pin':
        return this.handleProjectPin(params);
      case 'sessions.list':
        return this.sessions.filter((s: JsonObj): boolean => s['archivedAt'] === undefined);
      case 'sessions.archived':
        return this.sessions.filter((s: JsonObj): boolean => s['archivedAt'] !== undefined);
      case 'sessions.subagents':
        return [];
      case 'sessions.requests':
        return [];
      case 'sessions.pin':
        return this.handleSessionPin(params);
      case 'sessions.archive':
        return this.handleSessionArchive(params, true);
      case 'sessions.unarchive':
        return this.handleSessionArchive(params, false);
      case 'sessions.open':
      case 'sessions.snapshot':
        return this.sessionSnapshot(String(params['sessionId'] ?? 'sess-release-notes'));
      case 'tasks.list':
        return this.tasks.filter((t: JsonObj): boolean => t['archivedAt'] === undefined);
      case 'tasks.update':
        return this.handleTaskUpdate(params);
      case 'bots.list':
        return { bots: this.bots };
      case 'bots.groups':
        return { pins: this.botPins };
      case 'bots.pin':
        return this.handleBotPin(params);
      case 'bots.channelsList':
        return { channels: [] };
      case 'bots.listTargets':
        return { targets: [] };
      case 'artifacts.list':
        return [];
      case 'routines.list':
        return { problem: null, routines: [] };
      case 'workflows.list':
        return [];
      case 'workflows.suggestions':
        return [];
      case 'sessions.send':
      case 'sessions.read':
      case 'sessions.config':
        return { ok: true };
      default:
        return {};
    }
  }

  private handleProjectPin(params: JsonObj): JsonObj {
    const path = typeof params['path'] === 'string' ? params['path'] as string : null;
    const pinned = params['pinned'] === true;
    const scope = typeof params['scope'] === 'string' ? params['scope'] as string : undefined;
    const now = Date.now();
    if (path === null) {
      if (pinned) {
        this.noProject['pinnedAt'] = now;
        if (scope === 'sidebar') this.noProject['pinScope'] = 'sidebar';
        else delete this.noProject['pinScope'];
      } else {
        delete this.noProject['pinnedAt'];
        delete this.noProject['pinScope'];
      }
      return { ok: true };
    }
    for (let i = 0; i < this.projects.length; i++) {
      if (this.projects[i]['path'] === path) {
        if (pinned) {
          this.projects[i]['pinnedAt'] = now;
          if (scope === 'sidebar') this.projects[i]['pinScope'] = 'sidebar';
          else delete this.projects[i]['pinScope'];
        } else {
          delete this.projects[i]['pinnedAt'];
          delete this.projects[i]['pinScope'];
        }
      }
    }
    return { ok: true };
  }

  private handleSessionPin(params: JsonObj): JsonObj {
    const sessionId = String(params['sessionId'] ?? '');
    const pinned = params['pinned'] === true;
    const scope = typeof params['scope'] === 'string' ? params['scope'] as string : undefined;
    const now = Date.now();
    for (let i = 0; i < this.sessions.length; i++) {
      if (this.sessions[i]['id'] === sessionId) {
        if (pinned) {
          this.sessions[i]['pinnedAt'] = now;
          if (scope === 'project' || scope === 'global' || scope === 'sidebar') {
            this.sessions[i]['pinScope'] = scope;
          } else {
            delete this.sessions[i]['pinScope'];
          }
        } else {
          delete this.sessions[i]['pinnedAt'];
          delete this.sessions[i]['pinScope'];
        }
      }
    }
    return { ok: true };
  }

  private handleSessionArchive(params: JsonObj, archive: boolean): JsonObj {
    const sessionId = String(params['sessionId'] ?? '');
    for (let i = 0; i < this.sessions.length; i++) {
      if (this.sessions[i]['id'] === sessionId) {
        if (archive) {
          this.sessions[i]['archivedAt'] = Date.now();
          delete this.sessions[i]['pinnedAt'];
          delete this.sessions[i]['pinScope'];
        } else {
          delete this.sessions[i]['archivedAt'];
        }
      }
    }
    return { ok: true };
  }

  private handleTaskUpdate(params: JsonObj): JsonObj {
    const taskId = String(params['taskId'] ?? '');
    for (let i = 0; i < this.tasks.length; i++) {
      if (this.tasks[i]['id'] === taskId) {
        if (params['archived'] === true) {
          this.tasks[i]['archivedAt'] = Date.now();
          delete this.tasks[i]['pinnedAt'];
          delete this.tasks[i]['pinScope'];
        } else if (params['archived'] === false) {
          delete this.tasks[i]['archivedAt'];
        }
        if (params['pinned'] === true) {
          this.tasks[i]['pinnedAt'] = Date.now();
          const scope = typeof params['pinScope'] === 'string' ? params['pinScope'] as string : undefined;
          if (scope === 'project' || scope === 'global' || scope === 'sidebar') {
            this.tasks[i]['pinScope'] = scope;
          } else {
            delete this.tasks[i]['pinScope'];
          }
        } else if (params['pinned'] === false) {
          delete this.tasks[i]['pinnedAt'];
          delete this.tasks[i]['pinScope'];
        }
      }
    }
    return { ok: true };
  }

  private handleBotPin(params: JsonObj): JsonObj {
    const botId = String(params['botId'] ?? '');
    const pinned = params['pinned'] === true;
    const scope = typeof params['scope'] === 'string' ? params['scope'] as string : undefined;
    if (!pinned) {
      delete this.botPins[botId];
    } else if (scope === 'sidebar') {
      this.botPins[botId] = { pinnedAt: Date.now(), pinScope: 'sidebar' };
    } else {
      this.botPins[botId] = { pinnedAt: Date.now() };
    }
    return { pins: this.botPins };
  }

  private sessionSnapshot(sessionId: string): JsonObj {
    const found = this.sessions.find((s: JsonObj): boolean => s['id'] === sessionId) ?? this.sessions[0];
    const now = this.baseNow;
    return {
      seq: 2,
      older: 0,
      session: {
        id: String(found?.['id'] ?? sessionId),
        title: String(found?.['title'] ?? 'Write v2.3 release notes'),
        agentId: String(found?.['agentId'] ?? 'claude-code'),
        agentName: 'Claude Code',
        model: 'claude-opus-4-6',
        projectPath: String(found?.['projectPath'] ?? '/srv/demo/landing-page'),
        projectName: 'landing-page',
        branch: typeof found?.['branch'] === 'string' ? found['branch'] : 'release/v2.3',
        status: 'idle',
        createdAt: now - 3600000,
        updatedAt: now - 120000,
      },
      entries: [
        {
          id: 'e-u1',
          kind: 'user',
          at: now - 480000,
          content: [{ type: 'text', text: 'Summarize the highlights of v2.3 for the release notes.' }],
        },
        {
          id: 'e-a1',
          kind: 'agent',
          at: now - 420000,
          durationMs: 3200,
          markdown: 'Here are the three highlights ready for the top of the changelog:\n\n- Pricing page updated to three tiers\n- Search API latency reduced by 4x\n- Fixed occasional stall when uploading large files',
        },
      ],
    };
  }

  private seedProjects(): JsonObj[] {
    const now = this.baseNow;
    if (this.isMac) {
      return [
        {
          name: 'api-server',
          path: '/srv/demo/api-server',
          folders: ['/srv/demo/api-server'],
          isRepository: true,
          lastOpenedAt: now - 120000,
          pinnedAt: now - 280000,
          pinScope: 'sidebar',
          order: 0,
          icon: { kind: 'icon', value: 'server', color: 'blue' },
        },
        {
          name: 'design-notes',
          path: '/srv/demo/design-notes',
          folders: ['/srv/demo/design-notes'],
          isRepository: false,
          lastOpenedAt: now - 540000,
          pinnedAt: now - 200000,
          order: 1,
          icon: { kind: 'icon', value: 'layers', color: 'purple' },
        },
        {
          name: 'landing-page',
          path: '/srv/demo/landing-page',
          folders: ['/srv/demo/landing-page'],
          isRepository: true,
          lastOpenedAt: now - 180000,
          order: 2,
          icon: { kind: 'icon', value: 'globe', color: 'orange' },
        },
      ];
    }
    return [
      {
        name: 'infra',
        path: '/srv/demo/infra',
        folders: ['/srv/demo/infra'],
        isRepository: true,
        lastOpenedAt: now - 600000,
        pinnedAt: now - 160000,
        order: 0,
        icon: { kind: 'icon', value: 'cloud', color: 'green' },
      },
      {
        name: 'web-docs',
        path: '/srv/demo/web-docs',
        folders: ['/srv/demo/web-docs'],
        isRepository: true,
        lastOpenedAt: now - 2400000,
        order: 1,
        icon: { kind: 'icon', value: 'terminal', color: 'slate' },
      },
    ];
  }

  private seedSessions(): JsonObj[] {
    const now = this.baseNow;
    if (this.isMac) {
      return [
        {
          id: 'sess-release-notes',
          title: 'Write v2.3 release notes',
          agentId: 'claude-code',
          model: 'claude-opus-4-6',
          projectPath: '/srv/demo/landing-page',
          branch: 'release/v2.3',
          status: 'ready',
          attention: 'unread',
          pinnedAt: now - 240000,
          pinScope: 'sidebar',
          createdAt: now - 3600000,
          updatedAt: now - 120000,
        },
        {
          id: 'sess-search-api',
          title: 'Speed up search endpoint',
          agentId: 'claude-code',
          model: 'claude-sonnet-4-6',
          projectPath: '/srv/demo/api-server',
          branch: 'perf/search-index',
          status: 'ready',
          attention: 'none',
          pinnedAt: now - 220000,
          pinScope: 'project',
          createdAt: now - 86400000,
          updatedAt: now - 1800000,
        },
        {
          id: 'sess-api-timeout',
          title: 'Trace upstream timeout spikes',
          agentId: 'codex',
          model: 'gpt-5.3-codex',
          projectPath: '/srv/demo/api-server',
          branch: 'fix/upstream-timeout',
          status: 'running',
          turnStartedAt: now - 45000,
          createdAt: now - 5400000,
          updatedAt: now - 45000,
        },
        {
          id: 'sess-pricing-tiers',
          title: 'Update pricing to three tiers',
          agentId: 'codex',
          model: 'gpt-5.3-codex',
          projectPath: '/srv/demo/landing-page',
          branch: 'feat/pricing-v3',
          status: 'ready',
          pinnedAt: now - 180000,
          pinScope: 'project',
          createdAt: now - 10800000,
          updatedAt: now - 7200000,
        },
        {
          id: 'sess-passkey-login',
          title: 'Add passkey sign-in flow',
          agentId: 'gemini',
          model: 'gemini-3-pro',
          projectPath: '/srv/demo/landing-page',
          branch: 'feat/passkey',
          status: 'running',
          turnStartedAt: now - 90000,
          createdAt: now - 14400000,
          updatedAt: now - 90000,
        },
        {
          id: 'sess-weekly-todo',
          title: 'Organize weekly checklist',
          agentId: 'claude-code',
          scratch: true,
          projectPath: '',
          status: 'ready',
          createdAt: now - 10800000,
          updatedAt: now - 10800000,
        },
      ];
    }
    return [
      {
        id: 'sess-tls-renew',
        title: 'Automate TLS certificate renewal',
        agentId: 'claude-code',
        model: 'claude-sonnet-4-6',
        projectPath: '/srv/demo/infra',
        branch: 'ops/acme-auto',
        status: 'ready',
        pinnedAt: now - 150000,
        createdAt: now - 18000000,
        updatedAt: now - 14400000,
      },
      {
        id: 'sess-docs-nav',
        title: 'Simplify sidebar navigation guide',
        agentId: 'codex',
        model: 'gpt-5.3-codex',
        projectPath: '/srv/demo/web-docs',
        branch: 'docs/sidebar',
        status: 'ready',
        createdAt: now - 25200000,
        updatedAt: now - 3600000,
      },
    ];
  }

  private seedTasks(): JsonObj[] {
    if (!this.isMac) return [];
    const now = this.baseNow;
    return [
      {
        id: 'task-db-driver',
        title: 'Upgrade database driver',
        workflowId: 'wf-driver-upgrade',
        workflowName: 'Driver Upgrade',
        projectPath: '/srv/demo/api-server',
        status: 'running',
        running: true,
        needsYou: false,
        error: false,
        unread: false,
        pinnedAt: now - 190000,
        pinScope: 'sidebar',
        steps: [
          { id: 'st-1', name: 'Audit', state: 'done', rounds: 1 },
          { id: 'st-2', name: 'Migrate', state: 'running', rounds: 1 },
          { id: 'st-3', name: 'Verify', state: 'waiting', rounds: 0 },
        ],
        createdAt: now - 7200000,
        updatedAt: now - 7200000,
      },
    ];
  }

  private seedBots(): JsonObj[] {
    const now = this.baseNow;
    if (this.isMac) {
      return [
        {
          id: 'bot-release',
          name: 'Release Bot',
          handle: 'release-bot',
          description: 'Prepares changelogs and validates release builds',
          avatar: { kind: 'preset', preset: 'fox', palette: 'fox' },
          agentId: 'claude-code',
          status: 'working',
          paused: false,
          activeCount: 1,
          needsYouCount: 0,
          todayCount: 4,
          unread: true,
          createdAt: now - 864000000,
          updatedAt: now - 180000,
          lastActivityAt: now - 180000,
        },
        {
          id: 'bot-digest',
          name: 'Weekly Digest',
          handle: 'weekly-digest',
          description: 'Drafts weekly engineering summaries',
          avatar: { kind: 'preset', preset: 'owl', palette: 'indigo' },
          agentId: 'gemini',
          status: 'idle',
          paused: false,
          activeCount: 0,
          needsYouCount: 0,
          todayCount: 2,
          unread: true,
          createdAt: now - 604800000,
          updatedAt: now - 900000,
          lastActivityAt: now - 900000,
        },
        {
          id: 'bot-audit',
          name: 'Nightly Audit',
          handle: 'nightly-audit',
          description: 'Checks CI and dependency drift every night',
          avatar: { kind: 'preset', preset: 'rabbit', palette: 'sage' },
          agentId: 'codex',
          status: 'idle',
          paused: false,
          activeCount: 0,
          needsYouCount: 0,
          todayCount: 3,
          unread: false,
          createdAt: now - 432000000,
          updatedAt: now - 3600000,
          lastActivityAt: now - 3600000,
        },
      ];
    }
    return [
      {
        id: 'bot-ci',
        name: 'CI Watcher',
        handle: 'ci-watcher',
        description: 'Monitors build queues and flaky tests',
        avatar: { kind: 'preset', preset: 'bear', palette: 'amber' },
        agentId: 'codex',
        status: 'idle',
        paused: false,
        activeCount: 0,
        needsYouCount: 0,
        todayCount: 1,
        unread: false,
        createdAt: now - 518400000,
        updatedAt: now - 5400000,
        lastActivityAt: now - 5400000,
      },
    ];
  }
}
