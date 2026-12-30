export interface NeedWords {
  waiting: string;
  reminders: string;
  inbox: string;
  pick: string;
  muted: string;
  mute: string;
  unmute: string;
  markRead: string;
  markUnread: string;
  remove: string;
  removed: string;
  earlier: string;
  reply: string;
  done: string;
  holding: string;
  openRoutine: string;
  clipped: string;
  reviewFirst: string;
  notDone: string;
  archived: string;
  restored: string;
  steps: string;
  sent: string;
  empty: string;
  explanation: string;
  failed: string;
  unread: string;
  stopped: string;
  elsewhere: string;
  skipped: string;
  writeFailed: string;
  taskChanged: string;
  archiveMoved: string;
  unsupported: string;
  gone: string;
}

const zh: NeedWords = {
  waiting: '等你', reminders: '提醒', inbox: '收件箱', pick: '选择一项查看详情',
  muted: '已静音', mute: '不再提醒', unmute: '恢复提醒', markRead: '标为已读', markUnread: '标为未读',
  remove: '从收件箱移除', removed: '已从收件箱移除', earlier: '同一来源的其他提醒', reply: '回复', done: '已处理', holding: '5 秒后发送这条答复。', openRoutine: '打开定时任务',
  clipped: '部分内容被截断，无法在这里批准。请在电脑上查看完整请求。',
  reviewFirst: '请先展开查看完整请求，再决定是否允许这一次。', notDone: '未完成',
  archived: '会话已归档', restored: '回复时会恢复此会话。', steps: '{n} 步', sent: '已发送',
  empty: '都处理完了', explanation: '需要你决定的事和智能体的提醒都会出现在这里。',
  failed: '没读到收件箱', unread: '未读',
  elsewhere: '已在别处处理。',
  stopped: '已停止。电脑已确认 {n}/{total} 项，请刷新后查看。',
  skipped: '部分请求已变化或电脑已断开，已跳过。', writeFailed: '未能确认操作结果，请刷新查看。',
  archiveMoved: '文件夹所属的项目已变化，未归档。请在新项目中重试。',
  taskChanged: '流程或连接已变化，请重新打开流程后再试。',
  unsupported: '这台电脑不支持全部标为已读，请更新电脑上的应用。', gone: '这一项已经不在了。',
};

const en: NeedWords = {
  waiting: 'Needs you', reminders: 'Notifications', inbox: 'Inbox', pick: 'Select an item to see details',
  muted: 'Muted', mute: 'Mute', unmute: 'Unmute', markRead: 'Mark as read', markUnread: 'Mark as unread',
  remove: 'Remove from Inbox', removed: 'Removed from Inbox', earlier: 'Other messages from this sender',
  reply: 'Reply', done: 'Done', holding: 'Sending this answer in 5 seconds.', openRoutine: 'Open routine', clipped: 'Some details were cut off. Review the full request on your computer before approving.',
  reviewFirst: 'Expand the full request before deciding whether to allow it once.', notDone: 'Not done',
  archived: 'Archived session', restored: 'Replying will restore this session.', steps: '{n} steps', sent: 'Sent',
  empty: 'All caught up', explanation: 'Decisions and notifications from your agents will appear here.',
  failed: 'Couldn’t read the inbox', unread: 'Unread',
  elsewhere: 'Already handled elsewhere.',
  stopped: 'Stopped. The computer confirmed {n} of {total} requests. Refresh to check.',
  skipped: 'Skipped requests that changed or went offline.', writeFailed: 'Could not confirm the result. Refresh to check.',
  archiveMoved: 'The folder moved to another project. Nothing was archived. Try again in the new project.',
  taskChanged: 'The task or connection changed. Reopen the task and try again.',
  unsupported: 'This computer does not support marking all as read. Update the computer app.', gone: 'This item is no longer available.',
};

export function needWords(language: string): NeedWords {
  return language === 'zh-CN' ? zh : en;
}
