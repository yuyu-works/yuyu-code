// Android settings, terminal and file strings whose wording is maintained alongside ios-strings.json.
const TEXT = [
  ['No proxy', '不使用代理'],
  ['Last used', '上次使用的'],
  ['Couldn’t read the terminal list', '没读到终端列表'],
  ['Open current file', '打开当前文件'],
  ['The connection dropped, so the download didn’t finish.', '连接断了，下载没有完成。'],
  ['This attachment can’t be opened right now', '这个附件现在打不开'],
  [
    'Folder name cannot contain < > : " / \\ | ? * on Windows.',
    'Windows 下文件夹名称不能包含 < > : " / \\ | ? *。',
  ],
  [
    'Folder name cannot end with a period or space on Windows.',
    'Windows 下文件夹名称不能以句点或空格结尾。',
  ],
  ['That folder name is reserved on Windows.', '该名称为 Windows 保留名称。'],
  [
    'Its relay is off, so your phone needs to be on the same Wi-Fi.',
    '它没开中继，手机要和它在同一个 Wi-Fi。',
  ],
  [
    'Its relay is off, so this device needs to be on the same Wi-Fi.',
    '它没开中继，这台设备要和它在同一个 Wi-Fi。',
  ],
  [
    'Its relay is off, so your phone needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.',
    '它没开中继，手机要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。',
  ],
  [
    'Its relay is off, so this device needs to be on the same Wi-Fi. If it already is, check that the computer’s firewall allows Yuyu Code.',
    '它没开中继，这台设备要和它在同一个 Wi-Fi。已经在同一个 Wi-Fi 的话，看看那台电脑的防火墙有没有放行鱼鱼 Code。',
  ],
]

/** Each key with its English and its Chinese. */
export const SETTINGS_EXTRA_TEXT = TEXT.map(([key, chinese]) => [key, key, chinese])
