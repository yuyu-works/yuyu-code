// Yuyu Code's identity on HarmonyOS: the ids and addresses that set this fork apart from Kettu,
// so both apps can live on one device and this one never reaches Kettu's services. Upstream's
// constants take their values from here, keeping each file a line or two away from upstream on
// sync, as src/shared/yuyu/brand.ts does for the desktop and YuyuBrand does for iOS and Android.

import type { McpToolRef, PermissionRequest, SessionActivity } from '../model/DomainModels';
import { approvalToolLabel, unlistedJoinedTool } from '../model/SessionMenuModel';
import type { ApprovalToolLabel } from '../model/SessionMenuModel';
import { YUYU_OWN_TOOLS } from './OwnTools';

export const YUYU_NAME: string = 'Yuyu Code';
export const YUYU_CHINESE_NAME: string = '鱼鱼 Code';
export const YUYU_BUNDLE_NAME: string = 'com.anzhiyu.yuyucode.harmonyos';
export const YUYU_URL_SCHEME: string = 'yuyu';

export const YUYU_HOST: string = 'code.anzhiyu.com';
export const YUYU_SITE: string = `https://${YUYU_HOST}`;
export const YUYU_APP_HOST: string = 'yuyu-code-app.anzhiyu.com';
export const YUYU_RELAY: string = 'https://yuyu-code-relay.anzhiyu.com';
// The free official relay uses the community slot on the wire.
export const PRO_RELAY: boolean = false;
/** Team Edition company servers and multi-instance switcher; stays off until team backend rollout. */
export const TEAM_INSTANCES: boolean = false;
/** Use the four-tab layout by default. Set to false at build time to restore the classic layout. */
export const IOS_PARITY_UI: boolean = true;
export const YUYU_PUSH: string = 'https://yuyu-code-push.anzhiyu.com';
export const YUYU_DOWNLOADS_HOST: string = 'yuyu-code-download.anzhiyu.com';
export const YUYU_PAIRING_URL: string = `${YUYU_SITE}/pair`;

export const YUYU_DOWNLOAD_REDIRECT_HOSTS: string[] = [
  'codestatic.anzhiyu.site',
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
];

export const YUYU_REPOSITORY: string = 'yuyu-works/yuyu-code';
export const YUYU_REPOSITORY_URL: string = `https://github.com/${YUYU_REPOSITORY}`;
export const YUYU_LICENSE_NOTICE_URL: string =
  `${YUYU_REPOSITORY_URL}/blob/main/apps/harmonyos/LICENSE-EXCEPTION`;
export const YUYU_CONTACT_EMAIL: string = 'yu@anzhiyu.com';

export const YUYU_CLI: string = 'yuyu';
export const YUYU_RELAY_COMMAND: string = 'yuyu-relay';
export const YUYU_BRANCH_PREFIX: string = 'yuyu';

export const YUYU_ACCOUNT_CLIENT_ID: string = 'yuyu-harmonyos';
export const YUYU_DAEMON_CLIENT_ID: string = 'yuyu-daemon';
export const YUYU_REDIRECT_URI: string = `${YUYU_BUNDLE_NAME}:/signin/callback`;

export const YUYU_MARKET_PUBLISHER: string = 'yuyu-works';

export const YUYU_SERVICE_DOMAINS: string[] = [
  YUYU_HOST,
  'yuyu-code-relay.anzhiyu.com',
  'yuyu-code-push.anzhiyu.com',
  YUYU_DOWNLOADS_HOST,
  YUYU_APP_HOST,
  'yuyu-code-connectors.anzhiyu.com',
];

export const YUYU_SHARED_DOMAIN: string = 'anzhiyu.com';

const FORBIDDEN_OWN_RELAY_DOMAINS: string[] = [
  ...YUYU_SERVICE_DOMAINS,
  'kettu.sh', 'kettu.page',
];

export type YuyuRelayName = 'yuyu' | 'kettu';

export function isYuyuRelayName(value: unknown): value is YuyuRelayName {
  return value === 'yuyu' || value === 'kettu';
}

export function yuyuShownName(chinese: boolean): string {
  return chinese ? YUYU_CHINESE_NAME : YUYU_NAME;
}

/** Chinese lives at the website root and English under /en, the opposite of upstream. */
export function yuyuSitePrefix(chinese: boolean): string {
  return chinese ? '' : '/en';
}

export function yuyuSiteUrl(path: string, chinese: boolean): string {
  return `${YUYU_SITE}${yuyuSitePrefix(chinese)}${path}`;
}

export function yuyuSitePage(path: string, chinese: boolean): string {
  return `${YUYU_HOST}${yuyuSitePrefix(chinese)}${path}`;
}

/**
 * For a main relay on YUYU_SHARED_DOMAIN, whether it vouches for `host`: hosts under its name
 * (`hk.yuyu-code-relay.anzhiyu.com`) and sibling relays named after it
 * (`yuyu-code-relay-hk.anzhiyu.com`). Returns null for a main relay elsewhere, so upstream's
 * parent-domain rule applies there. Both arguments are lowercased hostnames.
 */
export function yuyuSharedDomainVouches(host: string, main: string): boolean | null {
  const parts = main.split('.');
  const name = parts[0] ?? '';
  const parent = parts.slice(1).join('.').replace(/\.$/, '');
  if (parent !== YUYU_SHARED_DOMAIN) {
    return null;
  }
  if (host.endsWith(`.${main}`)) {
    return true;
  }
  const hostParts = host.split('.');
  const first = hostParts[0] ?? '';
  const others = hostParts.slice(1).join('.');
  return first.length > name.length + 1 && first.startsWith(`${name}-`) && others === parent;
}

/** Whether `hostname` belongs to Yuyu Code's or Kettu's hosted services (blocked as own relay). */
export function isForbiddenOwnRelayHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (clean.length === 0) {
    return false;
  }
  for (let i = 0; i < FORBIDDEN_OWN_RELAY_DOMAINS.length; i++) {
    const domain = FORBIDDEN_OWN_RELAY_DOMAINS[i];
    if (clean === domain || clean.endsWith(`.${domain}`)) {
      return true;
    }
  }
  return false;
}

const KETTU_SERVER: string = 'kettu';
const BUILTIN_CONTEXT_SERVER_RE: RegExp = /^kettu(?:-kettu(?:-\d+)?)?$/;
const CLAUDE_MCP_RE: RegExp = /^mcp__(\S+?)__(\S+)$/;
const COLON_KETTU_RE: RegExp = /^kettu[ \t]*[:：][ \t]*([a-z0-9_]+)$/;
const JOINED_KETTU_RE: RegExp = /^kettu([_./])([a-z0-9_]+)$/;
const DOTTED_CALL_RE: RegExp = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/;
const WRAPPED_KETTU_RE: RegExp = /^mcp__?(kettu_(?!_)[a-z0-9_]+)$/;
const APPROVAL_TOOL_RE: RegExp = /^(?:kettu[:：][ \t]*|mcp__kettu__)([a-z0-9_]+)$/;

export function approvalDisplayTool(permission: PermissionRequest): McpToolRef | undefined {
  return permission.mcpTool ?? permission.displayMcpTool;
}

function verifiedYuyuApprovalTool(permission: PermissionRequest): string | undefined {
  if (permission.toolKind === 'think') return undefined;
  const title = permission.title.replace(/^[ \t]+|[ \t]+$/g, '');
  const explicit = APPROVAL_TOOL_RE.exec(title);
  const message = permission.titleMessage;
  const ref = approvalDisplayTool(permission);
  const tool = ref?.tool ?? message?.params.tool ?? explicit?.[1];
  if (typeof tool !== 'string') return undefined;
  if (message !== undefined && (message.key !== 'codex.approval.mcpToolTitle' ||
    message.params.server !== KETTU_SERVER || message.params.tool !== tool)) return undefined;
  if (ref !== undefined && (ref.server !== KETTU_SERVER || ref.tool !== tool)) return undefined;
  if (explicit !== null) {
    if (explicit[1] !== tool) return undefined;
  } else if (title !== tool && title !== `mcp_kettu_${tool}`) {
    return undefined;
  }
  return tool;
}

/** True when `permission` matched a registered short built-in label under the legacy approval rules. */
export function hasRegisteredYuyuApprovalLabel(permission: PermissionRequest): boolean {
  if (permission.toolKind !== 'other' && permission.toolKind !== 'execute') return false;
  const tool = verifiedYuyuApprovalTool(permission);
  return tool !== undefined && approvalToolLabel(tool) !== undefined;
}

/** Only an unambiguous server/tool pair may replace an approval title. A flat name alone
 * can belong to another server, and the title of a thinking step is a task description. */
export function yuyuApprovalLabel(permission: PermissionRequest): ApprovalToolLabel | undefined {
  const tool = verifiedYuyuApprovalTool(permission);
  if (tool === undefined) return undefined;
  return approvalToolLabel(tool) ?? {
    en: builtinYuyuToolTitle(tool, false),
    zh: builtinYuyuToolTitle(tool, true),
  };
}

/** When the title disagrees, show the host's pair verbatim, replacing only the built-in server name. */
export function approvalToolTitle(permission: PermissionRequest, shown: string): string | undefined {
  const label = yuyuApprovalLabel(permission);
  if (label !== undefined) return shown.startsWith('zh') ? label.zh : label.en;
  const ref = approvalDisplayTool(permission);
  if (ref === undefined) return undefined;
  if (ref.server === KETTU_SERVER) return builtinYuyuToolTitle(ref.tool, shown.startsWith('zh'));
  return `${ref.server}: ${ref.tool}`;
}

/** Swarm also names external MCP calls from older hosts that sent only the title. */
export function externalApprovalTitle(permission: PermissionRequest): string | undefined {
  if (permission.toolKind !== 'other' || approvalDisplayTool(permission) !== undefined) return undefined;
  const title = permission.title;
  const match = CLAUDE_MCP_RE.exec(title);
  if (match === null || match[1] === KETTU_SERVER) return undefined;
  if (unlistedJoinedTool(title) !== undefined) return title;
  return `${match[1]}: ${match[2]}`;
}

/** A script heading may name a list of calls. Only listed dotted names get a label on an approval. */
export function yuyuApprovalScriptTitle(title: string, zh: boolean): string {
  if (!title.includes('kettu.') || /[\r\n\u2028\u2029]/.test(title)) return title;
  const names: string[] = [];
  let hasOwn = false;
  for (const part of title.split(',')) {
    const name = part.trim();
    const call = DOTTED_CALL_RE.exec(name);
    if (call === null) return title;
    if (call[1] === KETTU_SERVER && YUYU_OWN_TOOLS.has(call[2])) {
      names.push(builtinYuyuToolTitle(call[2], zh));
      hasOwn = true;
    } else {
      names.push(name);
    }
  }
  return hasOwn ? names.join(', ') : title;
}

/** The activity summary can also label dotted calls to newer tools. */
export function yuyuActivityTitle(activity: SessionActivity | undefined, zh: boolean): string {
  if (activity === undefined) return '';
  const detail = activity.detail?.trim() ?? '';
  if (detail.length > 0) return detail;
  const title = activity.title;
  if (activity.toolKind === 'think' || /[\r\n\u2028\u2029]/.test(title)) return title;
  const allowAmbiguous = allowsAmbiguousYuyuToolTitle(activity.toolKind);
  const formatExternal = activity.toolKind === 'other' || activity.toolKind === 'execute';
  const parts = title.split(',').map((part: string): string => part.trim());
  const script = allowAmbiguous && parts.some((part: string): boolean => part.startsWith('kettu.')) &&
    parts.every((part: string): boolean => DOTTED_CALL_RE.test(part));
  const names: string[] = [];
  let hasOwn = false;
  for (const part of parts) {
    if (unlistedJoinedTool(part) !== undefined) return title;
    const call = script ? part.replace('.', ': ') : part;
    const tool = APPROVAL_TOOL_RE.exec(call)?.[1] ??
      (allowAmbiguous && !script
        ? (JOINED_KETTU_RE.exec(call)?.[2] ?? (builtinYuyuToolName(call) !== call ? call : undefined))
        : undefined);
    if (tool !== undefined) {
      hasOwn = true;
      const label = approvalToolLabel(tool);
      names.push(label !== undefined ? (zh ? label.zh : label.en) : builtinYuyuToolTitle(tool, zh));
    } else if (script) {
      names.push(formatExternal ? call : part);
    } else {
      const external = CLAUDE_MCP_RE.exec(call);
      if (external === null || external[1] === KETTU_SERVER) return title;
      names.push(formatExternal ? `${external[1]}: ${external[2]}` : call);
    }
  }
  if (!hasOwn && !formatExternal) return title;
  return names.join(', ');
}

interface ParsedMcpCall {
  server: string;
  tool: string;
}

export function builtinYuyuToolName(name: string): string {
  if (name === 'read_kettu_guide') return 'read_guide';
  if (name === 'call_kettu_tool') return 'call_tool';
  return name;
}

export function builtinYuyuToolTitle(tool: string, chinese: boolean): string {
  return `${yuyuShownName(chinese)}${chinese ? '：' : ': '}${builtinYuyuToolName(tool)}`;
}

export function isBuiltinYuyuContextServer(server: string): boolean {
  return BUILTIN_CONTEXT_SERVER_RE.test(server);
}

const BUILTIN_SKILL_PREFIX: string = 'kettu-';

/**
 * Canonical wire ids of the host's built-in skills, kept in sync with `BUILTIN_SKILL_GROUP`
 * in `src/shared/yuyu-builtin.ts` and `tool-name-samples.json`.
 */
export const BUILTIN_SKILL_IDS: string[] = [
  'kettu-artifacts',
  'kettu-genui',
  'kettu-sessions',
  'kettu-workflows',
  'kettu-browser',
  'kettu-devices',
  'kettu-terminals',
  'kettu-computer-use',
  'kettu-marketplace',
  'kettu-settings',
  'kettu-routines',
  'kettu-mcp',
  'kettu-bots',
  'kettu-ssh',
  'kettu-plugins',
];

export function displayYuyuServerName(server: string, chinese: boolean): string {
  return server === KETTU_SERVER ? yuyuShownName(chinese) : server;
}

/**
 * Display-only name for skills already known to come from the host's built-in skill list
 * (e.g. `MarketplaceAddSheets`). Rewrites any `kettu-` prefix to `yuyu-` so future upstream
 * built-in skills are still branded automatically. For workflow references whose origin is
 * unknown, use `displayWorkflowSkillName` instead.
 */
export function displayBuiltinSkillName(name: string): string {
  return name.startsWith(BUILTIN_SKILL_PREFIX)
    ? `yuyu-${name.substring(BUILTIN_SKILL_PREFIX.length)}`
    : name;
}

function lookupBuiltinSkillDisplayName(name: string): string | undefined {
  const lower = name.toLowerCase();
  for (let i = 0; i < BUILTIN_SKILL_IDS.length; i++) {
    const id = BUILTIN_SKILL_IDS[i];
    const branded = displayBuiltinSkillName(id);
    if (lower === id || lower === branded) {
      return branded;
    }
  }
  return undefined;
}

/**
 * True when `name` matches one of the known built-in skills in `BUILTIN_SKILL_IDS`
 * (case-insensitive, accepting both `kettu-*` and `yuyu-*` spellings).
 */
export function isBuiltinSkill(name: string): boolean {
  return lookupBuiltinSkillDisplayName(name) !== undefined;
}

/**
 * Display-only skill name for workflow tool lists where the skill may come from a third party.
 * Rewrites only known built-in skills in `BUILTIN_SKILL_IDS` (case-insensitive, `kettu-*` or
 * `yuyu-*`) to their canonical `yuyu-*` name and leaves all other names verbatim.
 */
export function displayWorkflowSkillName(name: string): string {
  const branded = lookupBuiltinSkillDisplayName(name);
  return branded !== undefined ? branded : name;
}

/** True when a workflow MCP server entry names the built-in server (case-insensitive exact `kettu`). */
export function isBuiltinWorkflowServer(name: string): boolean {
  return name.toLowerCase() === KETTU_SERVER;
}

/** Display-only MCP server name for workflow lists (case-insensitive exact `kettu`). */
export function displayWorkflowServerName(name: string, chinese: boolean): string {
  return isBuiltinWorkflowServer(name) ? yuyuShownName(chinese) : name;
}

export function displayYuyuMcpToolName(server: string, tool: string): string {
  return server === KETTU_SERVER ? builtinYuyuToolName(tool) : tool;
}

function isNonCommandJsonObject(rawInput?: string): boolean {
  if (rawInput === undefined) return false;
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const obj = parsed as Record<string, unknown>;
    return !('command' in obj) && !('cmd' in obj);
  } catch {
    return false;
  }
}

/** Whether ambiguous built-in tool spellings (`kettu_x`, `kettu.x`, `kettu/x`, bare names) may be renamed for `toolKind`. */
export function allowsAmbiguousYuyuToolTitle(toolKind?: string, rawInput?: string): boolean {
  if (toolKind === undefined || toolKind.length === 0 || toolKind === 'other' || toolKind === 'switch_mode') {
    return true;
  }
  if (toolKind === 'execute') {
    return isNonCommandJsonObject(rawInput);
  }
  return false;
}

export function displayYuyuToolMediaName(
  toolName: string,
  chinese: boolean,
  toolKind?: string,
  rawInput?: string,
): string {
  const shown = displayYuyuToolTitle(toolName, chinese, toolKind, rawInput);
  return shown === toolName ? toolName : shown.replace(/[：:]\s*/g, '-');
}

function parseMcpCall(raw: string, allowAmbiguous: boolean = true): ParsedMcpCall | null {
  const name = raw.trim();
  if (name.length === 0) return null;
  const claude = CLAUDE_MCP_RE.exec(name);
  if (claude !== null) {
    return { server: claude[1], tool: claude[2] };
  }
  const colon = COLON_KETTU_RE.exec(name);
  if (colon !== null) {
    return { server: KETTU_SERVER, tool: colon[1] };
  }
  if (allowAmbiguous) {
    const joined = JOINED_KETTU_RE.exec(name);
    if (joined !== null) {
      return { server: KETTU_SERVER, tool: joined[2] };
    }
  }
  return null;
}

/** Display-only title for built-in Yuyu Code tools; other MCP tools stay unchanged. */
export function displayYuyuToolTitle(
  title: string,
  chinese: boolean,
  toolKind?: string,
  rawInput?: string,
): string {
  if (!title.includes(KETTU_SERVER)) return title;
  const allowAmbiguous = allowsAmbiguousYuyuToolTitle(toolKind, rawInput);
  return displayToolNames(title, chinese, allowAmbiguous, false);
}

/** The context list can name the built-in server separately, including for newer tools. */
export function builtinYuyuContextToolTitle(tool: string, chinese: boolean): string {
  const shown = displayToolNames(tool, chinese, true, true);
  return shown !== tool && shown.startsWith(yuyuShownName(chinese)) ? shown : builtinYuyuToolTitle(tool, chinese);
}

function displayToolNames(title: string, chinese: boolean, allowAmbiguous: boolean, builtinServer: boolean): string {
  const parts = title.split(',');
  const names: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const name = parts[i].trim();
    if (!builtinServer && unlistedJoinedTool(name) !== undefined) return title;
    const direct = parseMcpCall(name, allowAmbiguous);
    const wrapped = direct === null && allowAmbiguous ? WRAPPED_KETTU_RE.exec(name)?.[1] : undefined;
    const call = wrapped === undefined ? direct : parseMcpCall(wrapped);
    if (call !== null && call.server === KETTU_SERVER) {
      names.push(builtinYuyuToolTitle(call.tool, chinese));
    } else if (call !== null || (allowAmbiguous && builtinYuyuToolName(name) !== name)) {
      names.push(allowAmbiguous ? builtinYuyuToolName(name) : name);
    } else if (allowAmbiguous && parts.length > 1 && DOTTED_CALL_RE.test(name)) {
      names.push(name);
    } else {
      return title;
    }
  }
  return names.join(', ');
}

/** Display-only branding for notification body / waiting sentence text (Rule 2). */
export function yuyuPermissionBody(body: string, chinese?: boolean): string {
  if (body.startsWith('Wants to use ')) {
    return 'Wants to use ' + displayYuyuToolTitle(body.substring('Wants to use '.length), chinese ?? false);
  }
  if (body.startsWith('想使用 ')) {
    return '想使用 ' + displayYuyuToolTitle(body.substring('想使用 '.length), chinese ?? true);
  }
  return displayYuyuToolTitle(body, chinese ?? body.includes('：'), 'execute');
}
