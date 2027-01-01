// Keep the named resources used by ProjectIconMark and HostIcon in both extensions.
const shared = `
  bolt book-open bookmark bot brain branch briefcase bug bulb camera chart-line check cloud code coffee
  compass computer cpu cube dashed database-cylinder file flame flask folder gamepad globe heart
  home laptop layers music notebook package padlock paint phone robotic rocket server server-stack
  settings shield sparkles star terminal wifi-off wrench
`
const widgets = `
  alert chat-question check-circle close face hand info lock new-session pause plus pr sessions timer usage
`
const share = 'image star-fill text up-down'

export const extensions = {
  SharedIcons: shared.trim().split(/\s+/),
  WidgetIcons: widgets.trim().split(/\s+/),
  ShareIcons: share.split(' '),
}

export function iconNames(names) {
  const { SharedIcons, ShareIcons, WidgetIcons } = extensions
  return {
    'YuyuCode/Theme': names,
    YuyuShare: names.filter((name) => SharedIcons.includes(name) || ShareIcons.includes(name)),
    YuyuWidgets: names.filter((name) => SharedIcons.includes(name) || WidgetIcons.includes(name)),
  }
}
