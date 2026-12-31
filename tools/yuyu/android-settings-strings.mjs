// Android settings UI strings whose wording is maintained alongside ios-strings.json.
const TEXT = [
  ['No proxy', '不使用代理'],
  ['Last used', '上次使用的'],
]

/** Each key with its English and its Chinese. */
export const SETTINGS_EXTRA_TEXT = TEXT.map(([key, chinese]) => [key, key, chinese])
