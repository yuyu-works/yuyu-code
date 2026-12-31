// Android Bot UI strings whose wording is maintained alongside Yuyu.xcstrings.
const TEXT = [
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
]

/** Each key with its English and its Chinese. */
export const BOT_EXTRA_TEXT = TEXT.map(([key, chinese]) => [key, key, chinese])
