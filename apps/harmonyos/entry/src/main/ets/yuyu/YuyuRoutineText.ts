// Yuyu Code's own routine copy on HarmonyOS: a Bot routine's Full access, and where routines pause.
// Upstream's RoutineStrings.ets is replaced verbatim on sync, so Yuyu-only keys live here.

export interface YuyuRoutineStrings {
  fullAccess: string;
  fullAccessDetail: string;
  fullAccessWarning: string;
  fullAccessConfirmMessage: string;
  fullAccessLimits: string;
  fullAccessQuestion: string;
  allowFullAccess: string;
  routineChangedReconfirm: string;
  waitingRun: string;
  promptConflict: string;
  promptRequired: string;
  promptNotSaved: string;
  discardPrompt: string;
  pauseAt: string;
  pauseAtDetail: string;
  extraReadFolders: string;
  outsideMessageNote: string;
  deletedBotCopy: string;
  agentsLoadFailed: string;
  agentsRetrying: string;
}

const EN: YuyuRoutineStrings = {
  fullAccess: 'Full access',
  fullAccessDetail:
    'Allow edits, commands and reads outside the project without asking where the Bot has Full access.',
  fullAccessWarning:
    'Scheduled runs and Run now can use Full access. Requests that require your approval still wait for you.',
  fullAccessConfirmMessage:
    'Once turned on, this Bot’s scheduled runs and Run now can edit files, run commands, and read outside the project without asking where the Bot has Full access. Requests that require your approval still wait for you.',
  fullAccessLimits:
    'Each project session uses the lower of this Routine’s permissions and the Bot’s grant for that target. The Bot’s own workspace is limited to editing and running commands.',
  fullAccessQuestion: 'Grant Full access?',
  allowFullAccess: 'Allow Full access',
  routineChangedReconfirm: 'This routine changed. Review it and confirm again.',
  waitingRun: 'Waiting for you · Timer still running',
  promptConflict: 'The prompt changed on the computer. Copy your edits before discarding them to see the latest prompt.',
  promptRequired: 'Enter a prompt before saving.',
  promptNotSaved: 'Couldn’t save the prompt. Try again.',
  discardPrompt: 'Discard prompt edits',
  pauseAt: 'Hold routines at',
  pauseAtDetail:
    'Once an agent has used this much of a plan limit, its routines go on hold until it resets. Change it in Settings on the computer.',
  extraReadFolders: 'Extra readable folders',
  outsideMessageNote: 'From an outside message',
  deletedBotCopy: 'The original Bot was deleted. The agent you select here will run this copy.',
  agentsLoadFailed: 'Couldn’t read agents',
  agentsRetrying: 'Retrying…',
};

const ZH: YuyuRoutineStrings = {
  fullAccess: '完全访问',
  fullAccessDetail:
    '在 Bot 获得完全访问授权的目标上，不再逐次询问即可编辑文件、运行命令和读取项目外的文件。',
  fullAccessWarning:
    '定时运行和「现在跑」均可使用完全访问。需要你本人确认的请求仍会等待你审批。',
  fullAccessConfirmMessage:
    '打开后，在 Bot 获得完全访问授权的目标上，这个 Bot 的定时运行和「现在跑」不再询问即可编辑文件、运行命令和读取项目外的文件。需要你本人确认的请求仍会等待你审批。',
  fullAccessLimits:
    '每个项目会话都按本任务的权限和 Bot 对该目标的授权中较低的一档运行。Bot 自己的工作目录最高只允许编辑并运行命令。',
  fullAccessQuestion: '授予完全访问权限？',
  allowFullAccess: '允许完全访问',
  routineChangedReconfirm: '任务已被修改，请重新确认',
  waitingRun: '正在等你确认，等待时间计入时限',
  promptConflict: '电脑上的提示词已更改。放弃本次修改后可查看最新内容。如需保留输入，请先复制。',
  promptRequired: '请先填写提示词再保存。',
  promptNotSaved: '提示词未能保存，请重试。',
  discardPrompt: '放弃本次修改',
  pauseAt: '定时任务用到多少就先停',
  pauseAtDetail:
    '智能体的套餐额度用到这个数，它的定时任务就先停着，恢复后接着跑。请在电脑的设置中更改。',
  extraReadFolders: '额外可读的文件夹',
  outsideMessageNote: '来自外面的消息',
  deletedBotCopy: '原来的 Bot 已删除，副本由这里选的智能体来跑',
  agentsLoadFailed: '没读到智能体',
  agentsRetrying: '正在重试…',
};

export function yuyuRoutineText(language: string): YuyuRoutineStrings {
  return language.toLowerCase().startsWith('zh') ? ZH : EN;
}

/** What a run skipped for a plan limit says, with the plan use that paused its routine then. */
export function routinePausedRunText(count: number, percent: number, language: string): string {
  const zh = language.toLowerCase().startsWith('zh');
  const use = `${Math.round(percent)}%`;
  if (count > 1) {
    return zh ? `已跳过 ${count} 次 · 套餐额度用了 ${use}` : `Skipped ${count} times · ${use} of the plan limit used`;
  }
  return zh ? `先停着 · 套餐额度用了 ${use}` : `On hold · ${use} of the plan limit used`;
}

/** Localized display name for a standalone routine's session permission mode preset. */
export function routinePermissionModeLabel(mode: string | undefined, language: string): string | undefined {
  const preset = (mode ?? '').trim();
  if (preset.length === 0) return undefined;
  const zh = language.toLowerCase().startsWith('zh');
  if (preset === 'ask') return zh ? '每次询问' : 'Ask each time';
  if (preset === 'accept-edits') return zh ? '接受编辑' : 'Accept edits';
  if (preset === 'auto') return zh ? '自动' : 'Auto';
  if (preset === 'full-access' || preset === 'full' || preset === 'bypassPermissions') {
    return zh ? '完全访问' : 'Full access';
  }
  return preset;
}
