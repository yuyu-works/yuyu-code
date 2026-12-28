import {
  type BrowserCurrentTarget,
  type ExternalBrowserTargetInfo,
  type SessionBrowserEngine,
} from '@shared/browser'

/** 将 `browser_targets` 的运行态数据格式化为完整易读的文本摘要。 */
export function formatBrowserTargetsText(data: {
  engine: SessionBrowserEngine
  defaultEngine: SessionBrowserEngine
  isolated: boolean
  currentTarget: BrowserCurrentTarget
  targets: readonly ExternalBrowserTargetInfo[]
}): string {
  const lines: string[] = [
    `Active engine: ${data.engine} (global default: ${data.defaultEngine})`,
    `Current target: ${data.currentTarget.name}` +
      (data.currentTarget.id ? ` [id: ${data.currentTarget.id}]` : '') +
      ` (${data.currentTarget.online ? 'online' : 'offline'})`,
  ]
  if (data.isolated) {
    lines.push(
      'Session policy: isolated Bot work session — locked to Yuyu Code built-in browser; external desktop browser targets are unavailable.',
    )
    return lines.join('\n')
  }
  if (data.targets.length === 0) {
    lines.push('Connected external browser targets: none.')
    return lines.join('\n')
  }
  lines.push(`Connected external browser targets (${data.targets.length}):`)
  for (const t of data.targets) {
    const flags = [
      t.current ? 'current' : null,
      t.isDefault ? 'default external' : null,
      t.mode === 'extension' ? 'extension · Native Messaging' : 'autoconnect · Chrome direct',
      t.extensionVersion ? `ext v${t.extensionVersion}` : null,
      t.online ? 'online' : 'offline',
      `${t.activeTabs} active ${t.activeTabs === 1 ? 'tab' : 'tabs'}`,
    ].filter((part): part is string => part !== null)
    lines.push(`- ${t.name} [id: ${t.id}] (${flags.join(', ')})`)
  }
  return lines.join('\n')
}
