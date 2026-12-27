export interface RoleText {
  roles: string;
  mine: string;
  plugins: string;
  empty: string;
  add: string;
  copy: string;
  copyTitle: string;
  edit: string;
  title: string;
  description: string;
  instructions: string;
  suggests: string;
  agent: string;
  model: string;
  effort: string;
  skills: string;
  tooLong: string;
  save: string;
  cancel: string;
  discard: string;
  discardQuestion: string;
  remove: string;
  removeQuestion: string;
  changed: string;
  missing: string;
  overwrite: string;
  latest: string;
  loadError: string;
  saveError: string;
  deleteError: string;
  saveUnknown: string;
  deleteUnknown: string;
  filenameTaken: string;
  anotherName: string;
  unsupported: string;
  loading: string;
  saving: string;
  choose: string;
  clear: string;
  retry: string;
}

const en: RoleText = {
  roles: 'Roles', mine: 'My roles', plugins: 'From plugins', empty: 'No roles on this computer yet.',
  add: 'New role', edit: 'Edit role', copy: 'Edit a copy', copyTitle: '{title} (Copy)',
  title: 'Title', description: 'Short description', instructions: 'Instructions',
  suggests: 'Suggestions for new sessions', agent: 'Agent or harness ID', model: 'Model', effort: 'Effort',
  skills: 'Skills', tooLong: 'Instructions must fit in 32 KB of UTF-8 text.',
  save: 'Save', cancel: 'Cancel', discard: 'Discard', discardQuestion: 'Discard your unsaved changes?',
  remove: 'Delete', removeQuestion: 'Delete “{title}” from this computer?',
  changed: 'This role changed on the computer. Viewing the latest version will discard your edits.',
  missing: 'The original role is gone. Save your changes as a new role?',
  overwrite: 'Overwrite', latest: 'View latest',
  loadError: 'Could not load roles.', saveError: 'Could not save. Your edits are still here. Check the computer before retrying.',
  deleteError: 'Could not delete this role.',
  saveUnknown: 'Could not confirm whether the role was saved. Your edits are still here. Tap Save again to check the copy on the computer before saving.',
  deleteUnknown: 'Could not confirm deletion. Check the computer before retrying.',
  filenameTaken: 'Another role now uses this filename. Save with a different filename?',
  anotherName: 'Use another filename',
  unsupported: 'Update this computer to manage roles.', loading: 'Loading roles…', saving: 'Saving…',
  choose: 'Choose role', clear: 'No role', retry: 'Reload roles',
};

const zh: RoleText = {
  roles: '角色', mine: '我的角色', plugins: '来自插件', empty: '这台电脑上还没有角色。',
  add: '新建角色', edit: '编辑角色', copy: '复制一份来改', copyTitle: '{title}（副本）',
  title: '标题', description: '简介', instructions: '角色说明',
  suggests: '新会话建议', agent: '智能体或运行框架编号', model: '模型', effort: '思考强度',
  skills: '技能', tooLong: '角色说明按 UTF-8 计算，不能超过 32 KB。',
  save: '保存', cancel: '取消', discard: '放弃修改', discardQuestion: '放弃还没保存的修改？',
  remove: '删除', removeQuestion: '从这台电脑上删除「{title}」？',
  changed: '这台电脑上的角色已更改。查看新版会放弃这里的修改。',
  missing: '原来的角色已不存在。要把修改保存为新角色吗？',
  overwrite: '盖掉', latest: '看新的',
  loadError: '未能读取角色。', saveError: '没存成，修改还在这里。请先核对电脑上的内容，再重试。',
  deleteError: '未能删除这个角色。',
  saveUnknown: '没能确认存没存成，修改还在这里。再点一次「保存」，会先和电脑上的核对。',
  deleteUnknown: '没能确认是否已删除，请先核对电脑上的内容再重试。',
  filenameTaken: '这个文件名已被其他角色占用。要换一个文件名保存吗？',
  anotherName: '换一个文件名',
  unsupported: '请更新电脑端以管理角色。', loading: '正在读取角色…', saving: '正在保存…',
  choose: '选择角色', clear: '不用角色', retry: '重新读取角色',
};

export function roleText(language: string): RoleText {
  return language === 'zh-CN' ? zh : en;
}
