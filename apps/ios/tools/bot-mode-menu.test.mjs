// node --test tools/bot-mode-menu.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (file) => readFileSync(new URL('../YuyuCode/' + file, import.meta.url), 'utf8')

test('both composers read the live Bot when the open menu redraws and when verification finishes', () => {
  const first = read('Bots/BotChatView.swift')
  const session = read('Session/Composer.swift')
  const header = read('Bots/BotChatHeader.swift')
  assert.ok(first.includes('header.modeItems(sessionId: nil'))
  assert.ok(session.includes('context.modeItems(sessionId: model.id'))
  const menu = header.match(/^  func modeItems\([\s\S]*?^  }/m)
  assert.ok(menu)
  assert.equal(menu[0].includes('host.bot('), true)
  assert.equal(menu[0].includes('host.client.'), false)
})

test('the same first and existing menu closures track holds, owner changes and choices', () => {
  const menu = read('Bots/BotChatHeader.swift').match(/^  func modeItems\([\s\S]*?^  }/m)
  const ceiling = read('../Packages/YuyuKit/Sources/YuyuKit/BotTypes.swift').match(/^  public func chatCeiling\([\s\S]*?^  }/m)
  assert.ok(menu && ceiling)
  // Keep the open menu and its post-verification callback while updating the same computer.
  const input = `
import Foundation
enum BotGrantLevel { case read, full }
enum Value: Equatable { case string(String) }
struct ConfigOption {
  var id = "mode", choices = ["read-only", "agent-full-access"]
  func takes(_ value: Value) -> Bool { choices.map(Value.string).contains(value) }
}
struct BotChat {
  var sessionId: String?
  let isOutsideGroup = true, archived = false, channelKey = "tg"
  var channel: BotChat? { self }
}
struct Binding { var access: [String: String]? = ["owner": "act"]; let maxLevel = BotGrantLevel.full }
struct BotView {
  let id = "bot", createdAt = 1
  var group: BotChat
  var channels: [String: Binding]? = ["tg": Binding()]
  var grantHolds: [[String: Value]]?
  func chat(id: String) -> BotChat? { id == "g" ? group : nil }
  ${ceiling[0].replace('public func', 'func')}
}
final class Host {
  var live: BotView?
  func bot(_ id: String) -> BotView? { live }
  let isConnected = true, botsLoadedLive = true, version = "0.2.20"
  var state: Host { self }
  var admin: Host { self }
  var details: Host? { self }
  var info: Host { self }
}
enum BotPermissionMode {
  static func isAllowed(agentId: String, mode: String, ceiling: BotGrantLevel, hostVersion: String?) -> Bool {
    ceiling == .full || mode == "read-only"
  }
}
struct PopItem { let disabled: Bool; let verified: () -> Void }
enum ModeMenu {
  static func items(_ mode: ConfigOption, agentId: String, running: Bool, isDisabled: ((String) -> Bool)?,
    limits: (String, () -> Void)?, pick: @escaping (String) -> Void) -> [PopItem] {
    mode.choices.map { choice in PopItem(disabled: isDisabled?(choice) == true, verified: { pick(choice) }) }
  }
}
struct Header {
  let host: Host, bot: BotView
  let chatId = "g"
  let onOpenEntries = {}, onOpenProjects = {}
  ${menu[0]}
}
for sessionId: String? in [nil, "session"] {
  let host = Host()
  host.live = BotView(group: BotChat(sessionId: sessionId))
  let header = Header(host: host, bot: host.live!)
  var agent = "codex", mode = ConfigOption(), calls: [String] = []
  let rows = {
    header.modeItems(sessionId: sessionId, selection: { _ in (agent, mode) }) { _, _, value in calls.append(value) }
  }
  let finish = rows()[1].verified
  precondition(!rows()[1].disabled)
  host.live?.grantHolds = [["kind": .string("channel"), "channelKey": .string("tg")]]
  precondition(rows()[1].disabled && !rows()[0].disabled)
  finish()
  host.live?.grantHolds = nil
  precondition(!rows()[1].disabled)
  host.live?.channels?["tg"]?.access = ["owner": "ask"]
  precondition(rows()[1].disabled)
  finish()
  host.live?.channels?["tg"]?.access = ["owner": "act"]
  agent = "other"
  finish()
  agent = "codex"
  mode.choices.removeLast()
  finish()
  mode = ConfigOption()
  host.live?.group.sessionId = "another"
  finish()
  precondition(calls.isEmpty)
  host.live?.group.sessionId = sessionId
  rows()[1].verified()
  precondition(calls == ["agent-full-access"])
}
`
  const result = spawnSync('swift', ['-'], { input, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

test('the first-send mode prompt resolves in English and Simplified Chinese', () => {
  const source = read('Bots/BotChatView.swift')
  const call = source.match(/modeError:\s*String\(\s*localized:\s*"([^"]+)"(?:,\s*table:\s*"([^"]+)")?\s*\)/)
  assert.ok(call)
  const [, key, table = 'Localizable'] = call
  const { strings } = JSON.parse(read(`Resources/${table}.xcstrings`))
  const text = (language) => strings[key]?.localizations?.[language]?.stringUnit?.value ?? key
  assert.equal(text('en'), 'This permission mode is unavailable in this chat. Choose another mode before sending.')
  assert.equal(text('zh-Hans'), '当前对话不能使用这个权限模式，请重新选择后再发送。')
  assert.equal(table, 'Yuyu')
})
