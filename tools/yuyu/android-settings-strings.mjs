// Android settings, terminal and file strings whose wording is maintained alongside ios-strings.json.
const TEXT = [
  ['No proxy', '不使用代理'],
  ['Last used', '上次使用的'],
  ['Couldn’t read the terminal list', '没读到终端列表'],
  ['Open current file', '打开当前文件'],
]

/** Each key with its English and its Chinese. */
export const SETTINGS_EXTRA_TEXT = TEXT.map(([key, chinese]) => [key, key, chinese])
