// What a phone may change of a computer's remote access, and what a paired device did there. The page
// shows the settings a phone may not change as status, since the computer refuses them.

import type { DeviceActivityEntry } from '../../../../../yuyu_kit/src/main/ets/index';

/** The computer's `HOST_SETTING_KEYS.remote`; a test holds this list to what the computer accepts. */
const PHONE_REMOTE_SETTINGS: ReadonlyArray<string> = [
  'name', 'relayRegions', 'allowUserForwards', 'allowLanForwards', 'inbox',
];

function isZh(language: string): boolean {
  return language.toLowerCase().startsWith('zh');
}

export function phoneMayChangeRemote(key: string): boolean {
  return PHONE_REMOTE_SETTINGS.includes(key);
}

export function remoteOnComputerNote(language: string): string {
  return isZh(language)
    ? '远程访问开关、权限、直连和中继，以及移除其他设备，都要在这台电脑上操作。'
    : 'Change remote access, permissions, direct connections and relays, or remove other devices, on the computer itself.';
}

export function directPortLabel(language: string): string {
  return isZh(language) ? 'TCP 端口' : 'TCP port';
}

/** The computer's idle sleep policy; an unknown one as the computer names it. */
export function preventSleepText(mode: string, language: string): string {
  switch (mode) {
    case 'off': return isZh(language) ? '已关闭' : 'Off';
    case 'ac': return isZh(language) ? '接通电源时' : 'On power';
    case 'always': return isZh(language) ? '始终' : 'Always';
    default: return mode;
  }
}

/** One thing a paired device did; `project` names the folder of its terminals. */
export function deviceActivityText(entry: DeviceActivityEntry, project: string, language: string): string {
  const zh = isZh(language);
  const title = entry.title ?? (zh ? '新建会话' : 'New session');
  switch (entry.kind) {
    case 'paired': return zh ? '已配对' : 'Paired';
    case 'connected': return zh ? '已连接' : 'Connected';
    case 'renamed': return zh ? `改名为 ${entry.to ?? ''}` : `Renamed to ${entry.to ?? ''}`;
    case 'removed': return zh ? '已移除' : 'Removed';
    case 'session-created': return zh ? `新建了 ${title}` : `Started ${title}`;
    case 'session-archived': return zh ? `归档了 ${title}` : `Archived ${title}`;
    case 'session-deleted': return zh ? `删除了 ${title}` : `Deleted ${title}`;
    case 'terminal-opened': return zh ? `在 ${project} 打开了终端` : `Opened a terminal in ${project}`;
    case 'terminal-closed': return zh ? `在 ${project} 关闭了终端` : `Closed a terminal in ${project}`;
    default: return entry.kind;
  }
}

export function deviceActivityNote(language: string): string {
  return isZh(language)
    ? '保留 30 天：连接、终端，以及按标题记录的会话，不记录说了什么或运行了什么。'
    : 'Kept for 30 days: connections, terminals, and sessions by their titles, never what was said or run.';
}
