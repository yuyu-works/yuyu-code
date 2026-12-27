// Bilingual copy for the source conversation, workflow timeline and project history.
export interface WorkflowReturnCopy {
  open: string;
  original: string;
  workflow: string;
  needsYou: string;
  confirm: string;
  stop: string;
  back: string;
  kept: string;
  offline: string;
  archived: string;
  restore: string;
  deleted: string;
  missing: string;
  carry: string;
  prompt: string;
  quick: string;
  stopMore: string;
  noOutput: string;
  stoppedAt: string;
  completed: string;
  viewResult: string;
  next: string;
  continueChat: string;
  record: string;
  restart: string;
  wait: string;
  handed: string;
  returned: string;
  ended: string;
  stopped: string;
  separate: string;
  history: string;
  moved: string;
  gotIt: string;
  stoppedStep: string;
  returnTo: string;
  destination: string;
}

const english: WorkflowReturnCopy = {
  open: 'Open',
  original: 'Original conversation',
  workflow: 'Workflow',
  needsYou: 'Needs you',
  confirm: 'Stop this workflow?',
  stop: 'Stop workflow',
  back: 'Keep running and return to chat',
  kept: '“{1}” will stop here. All work is kept. “{2}” is unaffected. You’ll return there.',
  offline: '{1} is offline. Showing the last connected view.',
  archived: 'Original conversation archived. Restore it to receive the result.',
  restore: 'Restore',
  deleted: 'Original conversation deleted',
  missing: 'No source recorded',
  carry: 'Start a new conversation with the outputs',
  prompt: 'Use the results of “{1}” to list what still needs checking.',
  quick: 'Started by mistake? Stop',
  stopMore: 'Stop…',
  noOutput: 'Stopped right away. No outputs yet.',
  stoppedAt: 'Stopped at step {1} “{2}”. All work is kept.',
  completed: 'Completed {1} steps.',
  viewResult: 'View result',
  next: 'What should I check next?',
  continueChat: 'Continue chatting',
  record: 'Open record',
  restart: 'Start again',
  wait: 'Nothing started automatically. Waiting for you.',
  handed: 'Handed to workflow',
  returned: 'Workflow returned',
  ended: 'Workflow ended early',
  stopped: 'Workflow stopped',
  separate: 'Starts separately. This conversation stays here.',
  history: 'Workflow history',
  moved: 'Past workflows moved here. Your conversations are still in place.',
  gotIt: 'Got it',
  stoppedStep: 'Stopped at step {1}',
  returnTo: 'Return to “{1}”',
  destination: 'Only sent to “{1}”, never to the original conversation',
};

const chinese: WorkflowReturnCopy = {
  open: '打开',
  original: '原会话',
  workflow: '工作流',
  needsYou: '等你处理',
  confirm: '停止这个工作流？',
  stop: '停止工作流',
  back: '不停，只回去聊',
  kept: '「{1}」会停在这里，做好的都留着。「{2}」不受影响，停完就回到那里。',
  offline: '{1} 离线，先看断开前的样子。连上以后照常走。',
  archived: '原会话已归档。取出来就能接着聊，结果也会交回去。',
  restore: '取出来',
  deleted: '原会话已经删了',
  missing: '没有来源记录',
  carry: '带着东西新开会话',
  prompt: '根据「{1}」的结果，先列出还要确认的事。',
  quick: '按错了，停下',
  stopMore: '停下…',
  noOutput: '刚开始就停了，没有留下东西',
  stoppedAt: '停在第 {1} 步「{2}」。做好的都留着，这个会话照常聊。',
  completed: '已完成 {1} 步。',
  viewResult: '查看结果',
  next: '接下来还要确认什么？',
  continueChat: '接着聊',
  record: '打开记录',
  restart: '重新开始',
  wait: '没有自动往下做，等你说',
  handed: '交给工作流',
  returned: '工作流交回了',
  ended: '工作流提前结束',
  stopped: '工作流停下了',
  separate: '另起一个，这个会话留在原处',
  history: '工作流记录',
  moved: '以前停掉和做完的工作流收在这里，原会话还在原处。',
  gotIt: '知道了',
  stoppedStep: '停在第 {1} 步',
  returnTo: '交回「{1}」',
  destination: '只发给「{1}」，不会发到原会话',
};

export function returnCopy(language: string): WorkflowReturnCopy {
  return language === 'zh-CN' ? chinese : english;
}
