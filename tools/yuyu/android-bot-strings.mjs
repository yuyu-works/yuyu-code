// Android Bot UI strings whose wording is maintained alongside Yuyu.xcstrings.
const TEXT = [
  [
    'This chat or agent has changed. Check the conversation before sending.',
    '对话或智能体已变更，请核对后再发送。',
  ],
  [
    'This choice applies only to the failed message. Tap Retry to send it.',
    '只为这条没发出去的消息选择权限。选好后，点“重试”发送。',
  ],
  ['Your last message may not have arrived. Send it again?', '上一条可能没送到，要重新发送吗？'],
  ['Send again', '重新发送'],
  ['The computer is still processing your last message.', '电脑还在处理上一条消息，请稍等。'],
  ['Syncing group permissions', '同步中'],
  ['Couldn’t sync group permissions. Try again.', '群聊权限同步失败，请重试。'],
  [
    'This permission mode is unavailable in this chat. Choose another mode before sending.',
    '当前对话不能使用这个权限模式，请重新选择后再发送。',
  ],
  [
    'Couldn’t confirm project registration. The Bot can’t access %@ yet. Try adding the project again.',
    '未能确认项目已添加。Bot 暂时无法访问“%@”，请重试添加项目。',
  ],
  [
    'The grant for %@ (%@) was saved. Project registration and current folder access are unconfirmed.',
    '已保存“%1$@”的授权记录（%2$@）。暂时无法确认项目是否已添加、Bot 能否访问文件夹。',
  ],
  ['Access level unknown. Check on that computer.', '档位未知，请到那台电脑上看'],
  ['%lld of %lld chats listed', '已列出 %1$lld 个，共 %2$lld 个'],
  [
    'Runs at the higher of the chat level and the project’s grant.',
    '按对话权限和项目授权中较高的一个执行。',
  ],
  [
    'In a Git project, its changes go on a branch of their own, away from your checkout.',
    '在 Git 项目里，它的改动放在单独的分支上，不影响你的工作目录。',
  ],
  [
    'It only takes your private chats and work from the Bots you list as exceptions. Groups, comments and webhooks are paused.',
    '只接你的私聊和你列为例外的 Bot 交来的活，群、评论和 Webhook 都停着。',
  ],
  [
    'You, and people you set to “Act without asking” on the computer, are answered right away.',
    '你问的，和你在电脑上设成「直接做」的人问的，答完就直接发回去。',
  ],
]

/** Each key with its English and its Chinese. */
export const BOT_EXTRA_TEXT = TEXT.map(([key, chinese]) => [key, key, chinese])
