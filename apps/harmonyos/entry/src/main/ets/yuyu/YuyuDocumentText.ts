export interface DocumentWords {
  add: string;
  hint: string;
  cancel: string;
  select: string;
  reply: string;
  replyHint: string;
  sendReply: string;
  resolve: string;
  reopen: string;
  forward: string;
  sendOpen: (count: number) => string;
  retryMarks: (count: number) => string;
  sent: string;
  sentWithPendingReplies: string;
  retryMark: string;
  markFailed: string;
  checkReply: string;
  storage: string;
  missing: string;
  version: string;
  session: string;
  changed: string;
  owner: string;
  unsure: string;
  checkSession: string;
  refresh: string;
  empty: string;
  agent: string;
  you: string;
}

const EN: DocumentWords = {
  add: 'Add comment', hint: 'Write a comment…', cancel: 'Cancel', select: 'Select text to comment on a passage.',
  reply: 'Reply', replyHint: 'Reply…', sendReply: 'Send reply', resolve: 'Mark resolved', reopen: 'Reopen',
  forward: 'Send to session', sent: 'Sent to the session', retryMark: 'Retry marking sent',
  sentWithPendingReplies: 'Earlier comments sent to the session. New replies are still pending.',
  sendOpen: (count: number): string => count === 1 ? 'Send 1 open comment to the original session' :
    `Send ${count} open comments to the original session`,
  retryMarks: (count: number): string => `Retry marking ${count} as sent`,
  markFailed: 'Sent to the session. Could not mark as sent.',
  checkReply: 'Some comments could not be marked as sent. Check the original session before retrying.',
  storage: 'Could not save or read the send status. Check the original session.',
  missing: 'The original passage is missing. Open the latest document to check it.',
  version: 'The document version has changed. Open the latest version to comment.',
  session: 'The original session is no longer available.',
  changed: 'This comment has changed. Refresh comments to check it.',
  owner: 'The computer or account has changed. Reopen this document.',
  unsure: 'No reply from the computer. Refresh comments before trying again.',
  checkSession: 'No reply from the computer. Check the session before trying again.',
  refresh: 'Refresh comments', empty: 'No comments yet.', agent: 'Agent', you: 'You',
};

const ZH: DocumentWords = {
  add: '添加评论', hint: '写评论…', cancel: '取消', select: '长按选中文字，给这段话写评论。',
  reply: '回复', replyHint: '写回复…', sendReply: '发送回复', resolve: '标为已解决', reopen: '重新打开',
  forward: '发到会话', sent: '已发到会话', retryMark: '重新标记已发送',
  sentWithPendingReplies: '之前的评论已发到会话，还有新回复待发送。',
  sendOpen: (count: number): string => `把 ${count} 条未解决的评论发给原会话`,
  retryMarks: (count: number): string => `重新将 ${count} 条评论标为已发送`,
  markFailed: '已发到会话，但没能将评论标为已发送。',
  checkReply: '部分评论暂时无法标为已发送，请先到原会话核对。',
  storage: '无法保存或读取发送状态，请到原会话核对。',
  missing: '找不到这段原文了，请打开最新文档核对。',
  version: '文档版本已变，请打开最新版本再评论。',
  session: '找不到这份文档原来的会话了。',
  changed: '这条评论已有变化，请刷新评论后核对。',
  owner: '电脑或账号已变，请重新打开这份文档。',
  unsure: '没收到电脑回音，请先刷新评论核对，再决定是否重试。',
  checkSession: '没收到电脑回音，请先去会话核对，再决定是否重试。',
  refresh: '刷新评论', empty: '还没有评论。', agent: '智能体', you: '你',
};

export function documentWords(language: string): DocumentWords {
  return language === 'zh-CN' ? ZH : EN;
}
