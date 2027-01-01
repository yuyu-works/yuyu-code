import Foundation

// Kettu's plugins as the agent host speaks them (`src/shared/plugins.ts`): packages in the Agent
// Plugins format, installed once on the host, whose items every agent can use. A shape keeps what
// a later host adds out of the way by reading only the fields it knows, and a list a host leaves
// out reads as empty.

/// Where a plugin comes from.
public enum PluginSource: Hashable, Sendable, Codable {
  /// A folder on the host with a plugin.json, added in development; never added from a phone.
  case local(path: String)
  /// A repository or one folder in it, on github.com.
  case github(url: String)
  /// A listing of the Kettu Marketplace, at its current version.
  case kettu(id: String)

  private enum Keys: String, CodingKey { case kind, path, url, id }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .kind) {
    case "github": self = .github(url: try c.decode(String.self, forKey: .url))
    case "kettu": self = .kettu(id: try c.decode(String.self, forKey: .id))
    default: self = .local(path: try c.decodeIfPresent(String.self, forKey: .path) ?? "")
    }
  }

  public func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    switch self {
    case .local(let path):
      try c.encode("local", forKey: .kind)
      try c.encode(path, forKey: .path)
    case .github(let url):
      try c.encode("github", forKey: .kind)
      try c.encode(url, forKey: .url)
    case .kettu(let id):
      try c.encode("kettu", forKey: .kind)
      try c.encode(id, forKey: .id)
    }
  }
}

/// One item of a `sh.kettu/` subfolder: a command, role, theme, template or Workflow.
public struct PluginItem: Hashable, Sendable, Codable {
  public var name: String
  public var title: String?
  public var description: String
  public var path: String

  public init(name: String, title: String? = nil, description: String = "", path: String = "") {
    self.name = name
    self.title = title
    self.description = description
    self.path = path
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    name = try c.decode(String.self, forKey: .name)
    title = try c.decodeIfPresent(String.self, forKey: .title)
    description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
    path = try c.decodeIfPresent(String.self, forKey: .path) ?? ""
  }
}

public struct PluginSkill: Hashable, Sendable, Codable {
  public var name: String
  public var description: String
  public var path: String

  public init(name: String, description: String = "", path: String = "") {
    self.name = name
    self.description = description
    self.path = path
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    name = try c.decode(String.self, forKey: .name)
    description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
    path = try c.decodeIfPresent(String.self, forKey: .path) ?? ""
  }
}

/// An MCP server of the package's `mcp.json`.
public struct PluginServer: Hashable, Sendable, Codable {
  public var name: String
  /// `stdio`, `streamable-http` or `sse`.
  public var type: String
  /// The command line or URL it runs, as the package writes it.
  public var runs: String

  public init(name: String, type: String, runs: String) {
    self.name = name
    self.type = type
    self.runs = runs
  }

  public var isRemote: Bool { type != "stdio" }

  /// A remote server's host name, which is where it connects; the whole line for a command.
  public var place: String {
    guard isRemote, let host = URL(string: runs)?.host else { return runs }
    return host
  }
}

/// A setting a plugin declares, drawn on its page and listed with the host's settings.
public struct PluginSetting: Hashable, Sendable, Codable, Identifiable {
  public struct Option: Hashable, Sendable, Codable {
    public var value: String
    public var title: String
    public var titles: [String: String]?

    private enum CodingKeys: String, CodingKey { case value, title, titles }

    public init(value: String, title: String, titles: [String: String]? = nil) {
      self.value = value
      self.title = title
      self.titles = titles
    }

    public init(from decoder: any Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      value = try c.decode(String.self, forKey: .value)
      let decoded = try PluginText.decodeLocalizedField(from: c, textKey: .title, mapKey: .titles)
      title = decoded.text ?? value
      titles = decoded.texts
    }

    public func encode(to encoder: any Encoder) throws {
      var c = encoder.container(keyedBy: CodingKeys.self)
      try c.encode(value, forKey: .value)
      try c.encode(title, forKey: .title)
      try c.encodeIfPresent(titles, forKey: .titles)
    }

    public func shownTitle(locale: String) -> String {
      PluginText.pick(titles ?? [:], own: title, locale: locale)
    }
  }

  public var key: String
  /// `boolean`, `string`, `select`, `secret` 或 `url`。
  public var type: String
  public var title: String
  public var titles: [String: String]?
  public var description: String?
  public var descriptions: [String: String]?
  public var `default`: JSONValue?
  public var options: [Option]?
  public var required: Bool?

  private enum CodingKeys: String, CodingKey {
    case key, type, title, titles, description, descriptions, `default`, options, required
  }

  public init(
    key: String,
    type: String,
    title: String,
    titles: [String: String]? = nil,
    description: String? = nil,
    descriptions: [String: String]? = nil,
    `default`: JSONValue? = nil,
    options: [Option]? = nil,
    required: Bool? = nil
  ) {
    self.key = key
    self.type = type
    self.title = title
    self.titles = titles
    self.description = description
    self.descriptions = descriptions
    self.`default` = `default`
    self.options = options
    self.required = required
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    key = try c.decode(String.self, forKey: .key)
    type = try c.decode(String.self, forKey: .type)
    let decodedTitle = try PluginText.decodeLocalizedField(from: c, textKey: .title, mapKey: .titles)
    title = decodedTitle.text ?? key
    titles = decodedTitle.texts
    let decodedDescription = try PluginText.decodeLocalizedField(
      from: c, textKey: .description, mapKey: .descriptions)
    description = decodedDescription.text
    descriptions = decodedDescription.texts
    `default` = try c.decodeIfPresent(JSONValue.self, forKey: .default)
    options = try c.decodeIfPresent([Option].self, forKey: .options)
    required = try c.decodeIfPresent(Bool.self, forKey: .required)
  }

  public func encode(to encoder: any Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(key, forKey: .key)
    try c.encode(type, forKey: .type)
    try c.encode(title, forKey: .title)
    try c.encodeIfPresent(titles, forKey: .titles)
    try c.encodeIfPresent(description, forKey: .description)
    try c.encodeIfPresent(descriptions, forKey: .descriptions)
    try c.encodeIfPresent(`default`, forKey: .default)
    try c.encodeIfPresent(options, forKey: .options)
    try c.encodeIfPresent(required, forKey: .required)
  }

  public var id: String { key }
  public var isSecret: Bool { type == "secret" }
  /// What it holds before the user sets it, when the plugin names one.
  public var defaultValue: PluginSettingValue? { PluginSettingValue(json: `default`) }

  public func shownTitle(locale: String) -> String {
    PluginText.pick(titles ?? [:], own: title, locale: locale)
  }

  public func shownDescription(locale: String) -> String? {
    let picked = PluginText.pick(descriptions ?? [:], own: description ?? "", locale: locale)
    return picked.isEmpty ? nil : picked
  }
}

/// What a plugin's setting holds, as the host reports and takes it.
public enum PluginSettingValue: Hashable, Sendable {
  case bool(Bool)
  case text(String)

  public var json: JSONValue {
    switch self {
    case .bool(let value): .bool(value)
    case .text(let value): .string(value)
    }
  }

  init?(json: JSONValue?) {
    switch json {
    case .bool(let value)?: self = .bool(value)
    case .string(let value)?: self = .text(value)
    default: return nil
    }
  }
}

/// A tool the plugin's script gives agents.
public struct PluginTool: Hashable, Sendable, Codable {
  public var name: String
  public var description: String
}

/// 插件声明的视图（用于侧边面板或插件主页状态区）。
public struct PluginViewDecl: Hashable, Sendable, Codable, Identifiable {
  public var id: String
  /// `list`, `detail`, `form` 或 `actions`。
  public var kind: String
  public var title: [String: String]
  public var description: [String: String]?
  public var pane: Bool?
  public var page: Bool?

  public init(
    id: String, kind: String, title: [String: String], description: [String: String]? = nil, pane: Bool? = nil,
    page: Bool? = nil
  ) {
    self.id = id
    self.kind = kind
    self.title = title
    self.description = description
    self.pane = pane
    self.page = page
  }

  public func shownTitle(locale: String) -> String { PluginText.pick(title, own: id, locale: locale) }

  public func shownDescription(locale: String) -> String? {
    guard let description else { return nil }
    let text = PluginText.pick(description, own: "", locale: locale)
    return text.isEmpty ? nil : text
  }
}

/// 插件向搜索命令面板注册的动作声明。
public struct PluginActionDecl: Hashable, Sendable, Codable, Identifiable {
  public var id: String
  public var title: [String: String]
  public var description: [String: String]?
  public var icon: String?

  public init(id: String, title: [String: String], description: [String: String]? = nil, icon: String? = nil) {
    self.id = id
    self.title = title
    self.description = description
    self.icon = icon
  }

  public func shownTitle(locale: String) -> String { PluginText.pick(title, own: id, locale: locale) }

  public func shownDescription(locale: String) -> String? {
    guard let description else { return nil }
    let text = PluginText.pick(description, own: "", locale: locale)
    return text.isEmpty ? nil : text
  }
}

/// 插件声明的通知渠道（如飞书提醒、ntfy）。
public struct PluginChannelDecl: Hashable, Sendable, Codable, Identifiable {
  public var id: String
  public var title: [String: String]
  public var description: [String: String]?

  public init(id: String, title: [String: String], description: [String: String]? = nil) {
    self.id = id
    self.title = title
    self.description = description
  }

  public func shownTitle(locale: String) -> String { PluginText.pick(title, own: id, locale: locale) }

  public func shownDescription(locale: String) -> String? {
    guard let description else { return nil }
    let text = PluginText.pick(description, own: "", locale: locale)
    return text.isEmpty ? nil : text
  }
}

/// 插件通知渠道支持的 5 类系统提醒。
public enum PluginNoticeKind: String, Hashable, Sendable, Codable, CaseIterable, Identifiable {
  case permission
  case turnEnded
  case error
  case routines
  case planLimits

  public var id: String { rawValue }
}

/// 插件双向 Bot 渠道的能力标记。
public struct PluginBotChannelCapabilities: Hashable, Sendable, Codable {
  public var direct: Bool?
  public var group: Bool?
  public var pairing: Bool?
  public var replyModes: [String]?
  public var scopes: Bool?
  public var sharedApp: Bool?

  public init(
    direct: Bool? = nil, group: Bool? = nil, pairing: Bool? = nil, replyModes: [String]? = nil, scopes: Bool? = nil,
    sharedApp: Bool? = nil
  ) {
    self.direct = direct
    self.group = group
    self.pairing = pairing
    self.replyModes = replyModes
    self.scopes = scopes
    self.sharedApp = sharedApp
  }
}

/// 插件声明的双向 Bot 渠道（如 Telegram / 飞书 / GitHub 渠道）。
public struct PluginBotChannelDecl: Hashable, Sendable, Codable, Identifiable {
  public var id: String
  public var title: [String: String]
  public var description: [String: String]?
  /// 头部胶囊与卡片短标（例如 TG / FS / GH）。
  public var shortLabel: String?
  public var capabilities: PluginBotChannelCapabilities?
  /// 在该平台上向 Bot 提问的示例模板（如 `@{{handle}} ...`）。
  public var howToAsk: String?

  public init(
    id: String, title: [String: String], description: [String: String]? = nil, shortLabel: String? = nil,
    capabilities: PluginBotChannelCapabilities? = nil, howToAsk: String? = nil
  ) {
    self.id = id
    self.title = title
    self.description = description
    self.shortLabel = shortLabel
    self.capabilities = capabilities
    self.howToAsk = howToAsk
  }

  public func shownTitle(locale: String) -> String { PluginText.pick(title, own: id, locale: locale) }

  public func shownDescription(locale: String) -> String? {
    guard let description else { return nil }
    let text = PluginText.pick(description, own: "", locale: locale)
    return text.isEmpty ? nil : text
  }
}

/// 插件安装时因与已有 Skill 同名而被跳过的项。
public struct PluginSkippedSkill: Hashable, Sendable, Codable, Identifiable {
  public var name: String
  public var from: String

  public var id: String { name }

  public init(name: String, from: String) {
    self.name = name
    self.from = from
  }
}

/// A source of items for the composer's `@` menu.
public struct PluginMentionDecl: Hashable, Sendable, Codable, Identifiable {
  public var id: String
  /// By language tag, such as `en` and `zh-CN`.
  public var title: [String: String]
  public var icon: String?

  public func shownTitle(locale: String) -> String { PluginText.pick(title, own: id, locale: locale) }
}

/// A kind of link in replies a plugin draws as a reference.
public struct PluginLinkDecl: Hashable, Sendable, Codable, Identifiable {
  public var id: String
  /// Patterns of the form `https://host/path`.
  public var patterns: [String]
  public var icon: String?
}

/// A plugin's texts by language tag, in the language shown, else English, else the package's own.
public enum PluginText {
  /// Decodes a localized field that may arrive either as `field: String` with an optional sibling
  /// `fields: [String: String]`, or directly as `field: [String: String]`.
  static func decodeLocalizedField<K: CodingKey>(
    from container: KeyedDecodingContainer<K>,
    textKey: K,
    mapKey: K
  ) throws -> (text: String?, texts: [String: String]?) {
    var texts = try container.decodeIfPresent([String: String].self, forKey: mapKey)
    if let direct = try? container.decodeIfPresent(String.self, forKey: textKey) {
      return (direct, texts)
    }
    if let localized = try? container.decodeIfPresent([String: String].self, forKey: textKey) {
      var merged = localized
      if let extra = texts {
        for (k, v) in extra { merged[k] = v }
      }
      texts = merged.isEmpty ? nil : merged
      let fallback =
        merged["en"] ?? merged["en-US"]
        ?? merged.sorted(by: { $0.key < $1.key }).first(where: {
          !$0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        })?.value
      return (fallback, texts)
    }
    let fallback =
      texts?["en"] ?? texts?["en-US"]
      ?? texts?.sorted(by: { $0.key < $1.key }).first(where: {
        !$0.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      })?.value
    return (fallback, texts)
  }

  private struct LocaleTag: Sendable {
    let normalized: String
    let language: String
    let script: String?
    let region: String?
  }

  private static func isAsciiLetters(_ value: String) -> Bool {
    !value.isEmpty && value.unicodeScalars.allSatisfy { (97...122).contains($0.value) }
  }

  private static func isAsciiDigits(_ value: String) -> Bool {
    !value.isEmpty && value.unicodeScalars.allSatisfy { (48...57).contains($0.value) }
  }

  private static func parseTag(_ raw: String) -> LocaleTag? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "_", with: "-")
    guard !trimmed.isEmpty else { return nil }
    let segments = trimmed.split(separator: "-").map { $0.lowercased() }.filter { !$0.isEmpty }
    guard let language = segments.first, isAsciiLetters(language) else { return nil }
    var script: String?
    var region: String?
    for seg in segments.dropFirst() {
      if script == nil && seg.count == 4 && isAsciiLetters(seg) {
        script = seg
      } else if region == nil && ((seg.count == 2 && isAsciiLetters(seg)) || (seg.count == 3 && isAsciiDigits(seg))) {
        region = seg
      }
    }
    if script == nil {
      if language == "zh" {
        script = (region == "tw" || region == "hk" || region == "mo") ? "hant" : "hans"
      } else if language == "en" {
        script = "latn"
      }
    }
    return LocaleTag(normalized: segments.joined(separator: "-"), language: language, script: script, region: region)
  }

  private static func closest<T>(
    _ candidates: [(rawKey: String, tag: LocaleTag, value: T)],
    wanted: LocaleTag
  ) -> (rawKey: String, tag: LocaleTag, value: T)? {
    var best: (candidate: (rawKey: String, tag: LocaleTag, value: T), rank: Int)?
    for candidate in candidates where candidate.tag.language == wanted.language {
      let scriptPenalty = candidate.tag.script == wanted.script ? 0 : 4
      let regionPenalty = candidate.tag.region == nil ? 0 : (candidate.tag.region == "us" ? 1 : 2)
      let rank = scriptPenalty + regionPenalty
      if let current = best {
        if rank < current.rank
          || (rank == current.rank
            && (candidate.tag.normalized < current.candidate.tag.normalized
              || (candidate.tag.normalized == current.candidate.tag.normalized
                && candidate.rawKey < current.candidate.rawKey)))
        {
          best = (candidate, rank)
        }
      } else {
        best = (candidate, rank)
      }
    }
    return best?.candidate
  }

  /// Picks an entry from a language-keyed map in the desktop `pickLocalized` fallback order:
  /// exact tag (case/underscore-insensitive) -> same language (same script first) -> English -> nil.
  public static func pickLocale<T>(
    _ entries: [String: T],
    locale: String,
    usable: (T) -> Bool = { _ in true }
  ) -> T? {
    guard !entries.isEmpty, let wanted = parseTag(locale) else { return nil }
    let trimmed = locale.trimmingCharacters(in: .whitespacesAndNewlines)
    var candidates: [(rawKey: String, tag: LocaleTag, value: T)] = []
    candidates.reserveCapacity(entries.count)
    for (rawKey, value) in entries where usable(value) {
      if let tag = parseTag(rawKey) {
        candidates.append((rawKey: rawKey, tag: tag, value: value))
      }
    }
    guard !candidates.isEmpty else { return nil }

    var exact: (rawKey: String, tag: LocaleTag, value: T)?
    for candidate in candidates where candidate.tag.normalized == wanted.normalized {
      if candidate.rawKey == trimmed { return candidate.value }
      if let current = exact {
        if candidate.rawKey < current.rawKey { exact = candidate }
      } else {
        exact = candidate
      }
    }
    if let exact { return exact.value }

    if let sameLanguage = closest(candidates, wanted: wanted) {
      return sameLanguage.value
    }

    if wanted.language != "en",
      let english = closest(
        candidates,
        wanted: LocaleTag(normalized: "en", language: "en", script: "latn", region: nil))
    {
      return english.value
    }
    return nil
  }

  public static func pick(_ texts: [String: String], own: String, locale: String) -> String {
    func nonEmpty(_ text: String?) -> String? {
      guard let text else { return nil }
      return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text
    }

    if let matched = pickLocale(texts, locale: locale, usable: { nonEmpty($0) != nil }) {
      return matched
    }
    if let ownValue = nonEmpty(own) { return ownValue }
    if let any = texts.sorted(by: { $0.key < $1.key }).first(where: { nonEmpty($0.value) != nil }) {
      return any.value
    }
    return own
  }
}

/// What a package holds and would run, read without installing or running any of it.
public struct PluginContents: Hashable, Sendable, Codable {
  public var name: String
  public var title: String
  public var description: String
  public var version: String?
  public var author: String?
  public var homepage: String?
  public var repository: String?
  public var license: String?
  public var titles: [String: String]
  public var descriptions: [String: String]
  /// The Kettu versions the package says it supports, as a semver range.
  public var kettu: String?
  /// The icon as a data URL.
  public var icon: String?
  public var skills: [PluginSkill]
  public var servers: [PluginServer]
  public var commands: [PluginItem]
  public var roles: [PluginItem]
  public var workflows: [PluginItem]
  public var themes: [PluginItem]
  public var templates: [PluginItem]
  /// The script's file and the plugin API version it asks for; nil without a script.
  public var script: Script?
  /// What the script asks for, as declared.
  public var permissions: [String]
  /// 唤醒插件脚本的事件列表；旧宿主省略时为空。
  public var events: [String]
  public var settings: [PluginSetting]
  public var tools: [PluginTool]
  public var views: [PluginViewDecl]
  /// 搜索面板动作声明；旧宿主省略时为空。
  public var actions: [PluginActionDecl]
  public var mentions: [PluginMentionDecl]
  public var links: [PluginLinkDecl]
  /// 通知渠道声明；旧宿主省略时为空。
  public var channels: [PluginChannelDecl]
  /// 双向 Bot 渠道声明；旧宿主省略时为空。
  public var botChannels: [PluginBotChannelDecl]
  /// Pluggable memory storage backend declaration; nil when undeclared or on older hosts.
  public var memoryBackend: PluginMemoryBackendDecl?
  /// 能力场景分类；旧宿主省略时为 nil。
  public var category: String?
  /// 目录检索关键词标签列表（对应 JSON 键 `tags`，与资产摘要计算属性 `tags: [PluginTag]` 区分）。
  public var marketTags: [String]?
  /// 多语言信息；旧宿主省略时为 nil。
  public var locales: MarketLocales?
  /// 插件运行档位（content / sandbox / native）；旧宿主省略时为 nil。
  public var runtimeTier: String?
  /// Portable hooks in the package, which never run in Kettu.
  public var hooks: Bool
  /// What was reported and left out.
  public var warnings: [String]

  public struct Script: Hashable, Sendable, Codable {
    public var entry: String
    public var api: Int
  }

  private enum CodingKeys: String, CodingKey {
    case name, title, description, version, author, homepage, repository, license, titles, descriptions, kettu, icon
    case skills, servers, commands, roles, workflows, themes, templates, script, permissions, events, settings, tools
    case views, actions, mentions, links, channels, botChannels, memoryBackend, category
    case marketTags = "tags"
    case locales, runtimeTier, hooks, warnings
  }

  public init(
    name: String, title: String, description: String = "", version: String? = nil, author: String? = nil,
    homepage: String? = nil, repository: String? = nil, license: String? = nil, titles: [String: String] = [:],
    descriptions: [String: String] = [:], kettu: String? = nil, icon: String? = nil, skills: [PluginSkill] = [],
    servers: [PluginServer] = [], commands: [PluginItem] = [], roles: [PluginItem] = [],
    workflows: [PluginItem] = [], themes: [PluginItem] = [], templates: [PluginItem] = [], script: Script? = nil,
    permissions: [String] = [], events: [String] = [], settings: [PluginSetting] = [], tools: [PluginTool] = [],
    views: [PluginViewDecl] = [], actions: [PluginActionDecl] = [], mentions: [PluginMentionDecl] = [],
    links: [PluginLinkDecl] = [], channels: [PluginChannelDecl] = [], botChannels: [PluginBotChannelDecl] = [],
    memoryBackend: PluginMemoryBackendDecl? = nil,
    category: String? = nil, marketTags: [String]? = nil, locales: MarketLocales? = nil, runtimeTier: String? = nil,
    hooks: Bool = false, warnings: [String] = []
  ) {
    self.name = name
    self.title = title
    self.description = description
    self.version = version
    self.author = author
    self.homepage = homepage
    self.repository = repository
    self.license = license
    self.titles = titles
    self.descriptions = descriptions
    self.kettu = kettu
    self.icon = icon
    self.skills = skills
    self.servers = servers
    self.commands = commands
    self.roles = roles
    self.workflows = workflows
    self.themes = themes
    self.templates = templates
    self.script = script
    self.permissions = permissions
    self.events = events
    self.settings = settings
    self.tools = tools
    self.views = views
    self.actions = actions
    self.mentions = mentions
    self.links = links
    self.channels = channels
    self.botChannels = botChannels
    self.memoryBackend = memoryBackend
    self.category = category
    self.marketTags = marketTags
    self.locales = locales
    self.runtimeTier = runtimeTier
    self.hooks = hooks
    self.warnings = warnings
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    name = try c.decode(String.self, forKey: .name)
    title = try c.decodeIfPresent(String.self, forKey: .title) ?? name
    description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
    version = try c.decodeIfPresent(String.self, forKey: .version)
    author = try c.decodeIfPresent(String.self, forKey: .author)
    homepage = try c.decodeIfPresent(String.self, forKey: .homepage)
    repository = try c.decodeIfPresent(String.self, forKey: .repository)
    license = try c.decodeIfPresent(String.self, forKey: .license)
    titles = try c.decodeIfPresent([String: String].self, forKey: .titles) ?? [:]
    descriptions = try c.decodeIfPresent([String: String].self, forKey: .descriptions) ?? [:]
    kettu = try c.decodeIfPresent(String.self, forKey: .kettu)
    icon = try c.decodeIfPresent(String.self, forKey: .icon)
    skills = try c.decodeIfPresent([PluginSkill].self, forKey: .skills) ?? []
    servers = try c.decodeIfPresent([PluginServer].self, forKey: .servers) ?? []
    commands = try c.decodeIfPresent([PluginItem].self, forKey: .commands) ?? []
    roles = try c.decodeIfPresent([PluginItem].self, forKey: .roles) ?? []
    workflows = try c.decodeIfPresent([PluginItem].self, forKey: .workflows) ?? []
    themes = try c.decodeIfPresent([PluginItem].self, forKey: .themes) ?? []
    templates = try c.decodeIfPresent([PluginItem].self, forKey: .templates) ?? []
    script = try c.decodeIfPresent(Script.self, forKey: .script)
    permissions = try c.decodeIfPresent([String].self, forKey: .permissions) ?? []
    events = try c.decodeIfPresent([String].self, forKey: .events) ?? []
    settings = try c.decodeIfPresent([PluginSetting].self, forKey: .settings) ?? []
    tools = try c.decodeIfPresent([PluginTool].self, forKey: .tools) ?? []
    views = try c.decodeIfPresent([PluginViewDecl].self, forKey: .views) ?? []
    actions = try c.decodeIfPresent([PluginActionDecl].self, forKey: .actions) ?? []
    mentions = try c.decodeIfPresent([PluginMentionDecl].self, forKey: .mentions) ?? []
    links = try c.decodeIfPresent([PluginLinkDecl].self, forKey: .links) ?? []
    channels = try c.decodeIfPresent([PluginChannelDecl].self, forKey: .channels) ?? []
    botChannels = try c.decodeIfPresent([PluginBotChannelDecl].self, forKey: .botChannels) ?? []
    memoryBackend = try c.decodeIfPresent(PluginMemoryBackendDecl.self, forKey: .memoryBackend)
    category = try c.decodeIfPresent(String.self, forKey: .category)
    marketTags = try c.decodeIfPresent([String].self, forKey: .marketTags)
    locales = try? c.decodeIfPresent(MarketLocales.self, forKey: .locales)
    runtimeTier = MarketIconDecoder.decodeRuntimeTier(from: c, forKey: .runtimeTier)
    hooks = try c.decodeIfPresent(Bool.self, forKey: .hooks) ?? false
    warnings = try c.decodeIfPresent([String].self, forKey: .warnings) ?? []
  }

  public func shownTitle(locale: String) -> String { PluginText.pick(titles, own: title, locale: locale) }
  public func shownDescription(locale: String) -> String {
    PluginText.pick(descriptions, own: description, locale: locale)
  }

  /// How many items the package holds.
  public var itemCount: Int {
    skills.count + servers.count + commands.count + roles.count + workflows.count + themes.count + templates.count
  }

  /// The tags of what the package holds, in the order its page lists them.
  public var tags: [PluginTag] {
    var tags: [PluginTag] = []
    func add(_ kind: PluginTag.Kind, _ count: Int, name: String? = nil) {
      if count > 0 { tags.append(PluginTag(kind: kind, count: count, name: name)) }
    }
    add(.skill, skills.count)
    add(.server, servers.count, name: servers.count == 1 ? servers[0].name : nil)
    add(.command, commands.count)
    add(.role, roles.count)
    add(.workflow, workflows.count)
    add(.theme, themes.count)
    add(.template, templates.count)
    if script != nil { tags.append(PluginTag(kind: .script, count: 1, name: nil)) }
    return tags
  }
}

/// A small tag under a plugin's line: how many it holds of a kind, or that it runs a script.
public struct PluginTag: Hashable, Sendable, Identifiable {
  public enum Kind: String, Sendable, CaseIterable {
    case skill, server, command, role, workflow, theme, template, script
  }

  public var kind: Kind
  public var count: Int
  /// The one MCP server's name.
  public var name: String?

  public var id: Kind { kind }

  /// The tags of what a listing's publisher check says its version holds, before anything is
  /// downloaded: groups named `skills`, `servers`, `commands`, `roles`, `workflows`, `themes` and
  /// `templates`, and `script` when it runs one.
  public static func of(adds: [MarketPublishEntry.Adds]?) -> [PluginTag] {
    let groups: [(String, Kind)] = [
      ("skills", .skill), ("servers", .server), ("commands", .command), ("roles", .role),
      ("workflows", .workflow), ("themes", .theme), ("templates", .template),
    ]
    var tags: [PluginTag] = []
    for (label, kind) in groups {
      let items = (adds ?? []).filter { $0.label == label }.flatMap(\.items)
      if !items.isEmpty {
        tags.append(
          PluginTag(kind: kind, count: items.count, name: kind == .server && items.count == 1 ? items[0] : nil))
      }
    }
    if (adds ?? []).contains(where: { $0.label == "script" }) {
      tags.append(PluginTag(kind: .script, count: 1, name: nil))
    }
    return tags
  }
}

/// A newer version that waits for the user, since it adds a script or asks for more.
public struct PluginHeldUpdate: Hashable, Sendable, Codable {
  public var version: String?
  public var revision: String
  public var script: Bool
  /// What it asks for that the installed version does not have.
  public var permissions: [String]
  /// Every permission it declares; absent from older hosts.
  public var declared: [String]?
  public var foundAt: Double

  /// Updates requiring a package token or a full contents review stay on the desktop.
  public var updateToken: String?
  public var contents: JSONValue?
  public var native: Bool?
  public var servers: [JSONValue]?
  public var allows: [JSONValue]?

  public var requiresDesktopUpdate: Bool {
    if updateToken != nil || contents != nil || native == true || servers?.isEmpty == false || allows?.isEmpty == false
    {
      return true
    }
    // Hosts without package tokens still check the access details for newer permissions.
    let legacy: Set<String> = [
      "sessions.content", "requests.answer", "sessions.start", "bots.bridge", "network.custom", "kettu.connector",
    ]
    return permissions.contains { !legacy.contains($0) && PluginPermission($0).risk == .high }
  }

  /// What the installed version asks for too, which the update keeps.
  public var unchanged: [String] { (declared ?? []).filter { !permissions.contains($0) } }
}

/// A newer version recorded while automatic extension updates are turned off on the host.
public struct PluginAvailableUpdate: Hashable, Sendable, Codable {
  public var version: String?
  public var revision: String
  public var sends: [String]?
  public var foundAt: Double?

  private enum CodingKeys: String, CodingKey {
    case version, revision, sends, foundAt
  }

  public init(version: String? = nil, revision: String, sends: [String]? = nil, foundAt: Double? = nil) {
    self.version = version
    self.revision = revision
    self.sends = sends
    self.foundAt = foundAt
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    version = try c.decodeIfPresent(String.self, forKey: .version)
    let rev = try c.decode(String.self, forKey: .revision)
    guard !rev.isEmpty else {
      throw DecodingError.dataCorruptedError(
        forKey: .revision, in: c, debugDescription: "availableUpdate revision must not be empty")
    }
    revision = rev
    sends = try c.decodeIfPresent([String].self, forKey: .sends)
    foundAt = try c.decodeIfPresent(Double.self, forKey: .foundAt)
  }
}

/// A plugin installed on the host.
public struct InstalledYuyuPlugin: Hashable, Sendable, Codable, Identifiable {
  public struct Kept: Hashable, Sendable, Codable {
    public var skills: [String]
    public var servers: [String]
    public var workflows: [String]
  }

  public struct Previous: Hashable, Sendable, Codable {
    public var version: String?
    public var revision: String?
  }

  public var id: String
  public var source: PluginSource
  /// Added from a folder: only on that host.
  public var development: Bool
  public var enabled: Bool
  public var installedAt: Double
  public var updatedAt: Double
  public var revision: String?
  /// For a listing: `@<publisher>/<slug>`.
  public var origin: String?
  public var contents: PluginContents
  public var kept: Kept
  public var previous: Previous?
  public var held: PluginHeldUpdate?
  /// Newer safe update recorded when automatic updates are turned off on the host; absent on older hosts.
  public var availableUpdate: PluginAvailableUpdate?
  public var updateError: String?
  /// 因与已有 Skill 同名而被跳过的技能列表；旧宿主省略时为 nil。
  public var skipped: [PluginSkippedSkill]?
  /// What each declared setting but a secret holds now; absent from older hosts.
  public var values: [String: JSONValue]?
  /// The secrets that are set, by key, never their values; absent from older hosts.
  public var secretsSet: [String]?
  /// 每个通知渠道勾选的通知类型，按 channelId 索引；旧宿主省略时为 nil。
  public var channelKinds: [String: [String]]?
  /// `active` while its script is loaded, `idle` until something wakes it, `disabled` after
  /// crashing too often; nil without a script or while the plugin is off.
  public var scriptState: String?
  /// 脚本自报的一行纯文字状态（不超过 120 字符）；旧宿主省略时为 nil。
  public var status: String?
  /// 插件工具交给哪些 Agent；旧宿主省略时默认交给全部 Agent。
  public var toolAgents: MarketAgents?
  /// 顶层摘要分类（可由宿主直接下发，否则回退 `contents.category`）。
  public var category: String?
  /// 顶层运行档位（可由宿主直接下发，否则回退 `contents.runtimeTier`）。
  public var runtimeTier: String?
  /// 顶层摘要 Bot 渠道列表（若宿主放在摘要层而非 `contents` 内时同样可读）。
  public var botChannels: [PluginBotChannelDecl]?
  /// Memory layers currently routed to this plugin's `memoryBackend` (for uninstall impact notices).
  public var activeMemoryLayers: [MemoryLayer]?

  private enum CodingKeys: String, CodingKey {
    case id, source, development, enabled, installedAt, updatedAt, revision, origin, contents, kept, previous, held,
      availableUpdate, updateError, skipped, values, secretsSet, channelKinds, scriptState, status, toolAgents,
      category, runtimeTier, botChannels, activeMemoryLayers
  }

  /// Compare the reviewed package and its installed baseline, ignoring live status updates.
  public func matchesReviewedUpdate(_ current: InstalledYuyuPlugin?) -> Bool {
    guard let current, let held else { return false }
    return current.id == id && current.source == source && current.origin == origin
      && current.development == development && current.enabled == enabled
      && current.installedAt == installedAt && current.updatedAt == updatedAt
      && current.revision == revision && current.contents == contents && current.held == held
  }

  /// Kettu 判定的插件运行状态，与桌面端 `pluginState` 规则完全一致。
  public enum State: String, Hashable, Sendable {
    case ready
    case needsSetup
    case off
    case error
  }

  public func setting(_ key: String) -> PluginSettingValue? { PluginSettingValue(json: values?[key]) }
  public func secretIsSet(_ key: String) -> Bool { secretsSet?.contains(key) ?? false }

  /// 插件声明的双向 Bot 渠道（优先读取 `contents.botChannels`，兼容顶层 `botChannels`）。
  public var declaredBotChannels: [PluginBotChannelDecl] {
    contents.botChannels.isEmpty ? (botChannels ?? []) : contents.botChannels
  }

  /// 插件所属能力分类（优先顶层，回退 `contents.category`）。
  public var resolvedCategory: String? { category ?? contents.category }

  /// 插件运行档位（优先顶层，回退 `contents.runtimeTier`）。
  public var resolvedRuntimeTier: String? { runtimeTier ?? contents.runtimeTier }

  /// 尚未填写的必填设置项（密钥未设置，或文本/URL 去除空白后为空）。
  public var missingRequiredSettings: [PluginSetting] {
    contents.settings.filter { setting in
      guard setting.required == true else { return false }
      if setting.type == "secret" { return !secretIsSet(setting.key) }
      guard setting.type == "string" || setting.type == "url" else { return false }
      let value: String
      if case .text(let current)? = self.setting(setting.key) {
        value = current
      } else if case .text(let fallback)? = setting.defaultValue {
        value = fallback
      } else {
        value = ""
      }
      return value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
  }

  /// 由 Kettu 判定的规范运行状态：已关 / 脚本崩溃停用 / 需要设置 / 可用。
  public var state: State {
    if !enabled { return .off }
    if scriptState == "disabled" || scriptState == "crashed" || scriptState == "error" { return .error }
    return missingRequiredSettings.isEmpty ? .ready : .needsSetup
  }
}

extension InstalledYuyuPlugin {
  /// Decodes optional `availableUpdate` leniently so older hosts or malformed values never drop a plugin row.
  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    source = try c.decode(PluginSource.self, forKey: .source)
    development = try c.decode(Bool.self, forKey: .development)
    enabled = try c.decode(Bool.self, forKey: .enabled)
    installedAt = try c.decode(Double.self, forKey: .installedAt)
    updatedAt = try c.decode(Double.self, forKey: .updatedAt)
    revision = try c.decodeIfPresent(String.self, forKey: .revision)
    origin = try c.decodeIfPresent(String.self, forKey: .origin)
    contents = try c.decode(PluginContents.self, forKey: .contents)
    kept = try c.decode(Kept.self, forKey: .kept)
    previous = try c.decodeIfPresent(Previous.self, forKey: .previous)
    held = try c.decodeIfPresent(PluginHeldUpdate.self, forKey: .held)
    availableUpdate = (try? c.decodeIfPresent(PluginAvailableUpdate.self, forKey: .availableUpdate)) ?? nil
    updateError = try c.decodeIfPresent(String.self, forKey: .updateError)
    skipped = try c.decodeIfPresent([PluginSkippedSkill].self, forKey: .skipped)
    values = try c.decodeIfPresent([String: JSONValue].self, forKey: .values)
    secretsSet = try c.decodeIfPresent([String].self, forKey: .secretsSet)
    channelKinds = try c.decodeIfPresent([String: [String]].self, forKey: .channelKinds)
    scriptState = try c.decodeIfPresent(String.self, forKey: .scriptState)
    status = try c.decodeIfPresent(String.self, forKey: .status)
    toolAgents = try c.decodeIfPresent(MarketAgents.self, forKey: .toolAgents)
    category = try c.decodeIfPresent(String.self, forKey: .category)
    runtimeTier = try c.decodeIfPresent(String.self, forKey: .runtimeTier)
    botChannels = try c.decodeIfPresent([PluginBotChannelDecl].self, forKey: .botChannels)
    activeMemoryLayers = try c.decodeIfPresent([MemoryLayer].self, forKey: .activeMemoryLayers)
  }
}

/// Result of checking or applying a single Marketplace update.
public enum MarketUpdateOutcome: Hashable, Sendable {
  /// A newer version was installed.
  case updated
  /// An update is waiting for confirmation (such as new permissions or desktop review).
  case needsConfirmation
  /// Checking or installing the update failed.
  case failed
  /// No newer version was installed.
  case noUpdate

  /// Classifies a plugin update check by comparing the plugin before and after the check.
  public static func forPluginUpdate(
    before: InstalledYuyuPlugin,
    after: InstalledYuyuPlugin?
  ) -> MarketUpdateOutcome {
    if after?.updateError != nil {
      return .failed
    }
    if after?.held != nil {
      return .needsConfirmation
    }
    if let after, after.revision != before.revision || after.contents.version != before.contents.version {
      return .updated
    }
    return .noUpdate
  }

  /// Classifies a community skill update by comparing the installed version before and after saving.
  public static func forSkillUpdate(
    beforeVersion: String?,
    afterVersion: String?
  ) -> MarketUpdateOutcome {
    afterVersion != beforeVersion ? .updated : .noUpdate
  }

  /// Classifies a community workflow update by inspecting the returned entry.
  public static func forWorkflowUpdate(
    beforeVersion: String,
    after: WorkflowEntry
  ) -> MarketUpdateOutcome {
    if after.approval == .pending || after.approval == .changed || after.pending != nil {
      return .needsConfirmation
    }
    let afterVersion: String? =
      if case .community(_, let version, _, _)? = after.origin { version } else { nil }
    let ready =
      after.workflow != nil && after.problems.isEmpty
      && (after.approval == .official || after.approval == .approved)
    if let afterVersion, afterVersion != beforeVersion, ready {
      return .updated
    }
    return .noUpdate
  }

  /// Classifies a Marketplace theme update response status.
  public static func forThemeUpdate(status: String) -> MarketUpdateOutcome {
    switch status {
    case "installed": .updated
    case "conflict": .needsConfirmation
    default: .failed
    }
  }

  /// Counts how many update outcomes actually installed a newer version.
  public static func updatedCount(_ outcomes: [MarketUpdateOutcome]) -> Int {
    outcomes.count { $0 == .updated }
  }

  /// Summarizes a batch of outcomes into non-zero counts for the final toast,
  /// or `nil` when every item was already up to date.
  public static func batchSummary(_ outcomes: [MarketUpdateOutcome]) -> MarketUpdateBatchSummary? {
    var updated = 0
    var needsConfirmation = 0
    var failed = 0
    for outcome in outcomes {
      switch outcome {
      case .updated: updated += 1
      case .needsConfirmation: needsConfirmation += 1
      case .failed: failed += 1
      case .noUpdate: break
      }
    }
    guard updated > 0 || needsConfirmation > 0 || failed > 0 else { return nil }
    return MarketUpdateBatchSummary(
      updated: updated, needsConfirmation: needsConfirmation, failed: failed)
  }
}

/// Summary counts for a batch Marketplace update run.
public struct MarketUpdateBatchSummary: Hashable, Sendable {
  public var updated: Int
  public var needsConfirmation: Int
  public var failed: Int

  public init(updated: Int, needsConfirmation: Int, failed: Int) {
    self.updated = updated
    self.needsConfirmation = needsConfirmation
    self.failed = failed
  }

  /// Whether the toast uses the normal (non-error) style.
  public var ok: Bool { failed == 0 }
}

/// Pure selection rules for installed Marketplace items eligible for batch update or attention.
public enum MarketPendingUpdates {
  /// One planned item in a batch update run.
  public enum BatchItem: Hashable, Sendable {
    case plugin(String)
    case skill(String)
    case workflow(String)
    case theme(String)
  }

  /// IDs of installed items eligible for batch update on one host.
  public struct Selection: Hashable, Sendable {
    public var pluginIds: [String]
    public var skillIds: [String]
    public var workflowIds: [String]
    public var themeIds: [String]

    public var isEmpty: Bool {
      pluginIds.isEmpty && skillIds.isEmpty && workflowIds.isEmpty && themeIds.isEmpty
    }

    public var orderedItems: [BatchItem] {
      pluginIds.map(BatchItem.plugin) + skillIds.map(BatchItem.skill)
        + workflowIds.map(BatchItem.workflow) + themeIds.map(BatchItem.theme)
    }

    public init(
      pluginIds: [String] = [],
      skillIds: [String] = [],
      workflowIds: [String] = [],
      themeIds: [String] = []
    ) {
      self.pluginIds = pluginIds
      self.skillIds = skillIds
      self.workflowIds = workflowIds
      self.themeIds = themeIds
    }
  }

  /// Selects installed items eligible for batch update, excluding MCP servers, held plugins,
  /// and workflows that already have a staged `pending` version awaiting approval.
  public static func selection(
    plugins: [InstalledYuyuPlugin],
    skills: [MarketSkill],
    skillUpdates: [String: SkillUpdateInfo] = [:],
    workflows: [WorkflowEntry],
    themes: [InstalledTheme] = [],
    standings: [String: CommunityStanding],
    includeThemes: Bool = true
  ) -> Selection {
    var pluginIds: [String] = []
    for plugin in plugins {
      guard plugin.held == nil, case .kettu(let listingId) = plugin.source,
        standings[listingId]?.update(from: plugin.contents.version) != nil
      else { continue }
      pluginIds.append(plugin.id)
    }

    var skillIds: [String] = []
    for skill in skills {
      let communityUpdate = CommunityIds.listing(of: skill.id).flatMap { standings[$0]?.update(from: skill.version) }
      if communityUpdate != nil || skillUpdates[skill.id]?.hasUpdate == true {
        skillIds.append(skill.id)
      }
    }

    var workflowIds: [String] = []
    for entry in workflows {
      guard entry.pending == nil,
        case .community(let listingId, let version, _, _)? = entry.origin,
        standings[listingId]?.update(from: version) != nil
      else { continue }
      workflowIds.append(entry.id)
    }

    var themeIds: [String] = []
    if includeThemes {
      for theme in themes {
        if let market = theme.marketplace,
          standings[market.listingId]?.update(from: market.version) != nil
        {
          themeIds.append(theme.id)
        }
      }
    }

    return Selection(
      pluginIds: pluginIds,
      skillIds: skillIds,
      workflowIds: workflowIds,
      themeIds: themeIds)
  }

  /// Display names of installed items eligible for batch update (MCP servers are updated on their own page).
  public static func names(
    plugins: [InstalledYuyuPlugin],
    pluginName: (InstalledYuyuPlugin) -> String = { $0.contents.title },
    skills: [MarketSkill],
    skillName: (MarketSkill) -> String = { $0.name },
    skillUpdates: [String: SkillUpdateInfo] = [:],
    servers: [MarketServer] = [],
    workflows: [WorkflowEntry],
    workflowName: (WorkflowEntry) -> String = { $0.name },
    themes: [InstalledTheme] = [],
    standings: [String: CommunityStanding],
    includeThemes: Bool = true,
    planned: Selection? = nil
  ) -> [String] {
    _ = servers
    let selected =
      planned
      ?? selection(
        plugins: plugins,
        skills: skills,
        skillUpdates: skillUpdates,
        workflows: workflows,
        themes: themes,
        standings: standings,
        includeThemes: includeThemes)
    let pluginsById = Dictionary(plugins.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let skillsById = Dictionary(skills.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let workflowsById = Dictionary(workflows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    let themesById = Dictionary(themes.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var out: [String] = []
    for id in selected.pluginIds { if let item = pluginsById[id] { out.append(pluginName(item)) } }
    for id in selected.skillIds { if let item = skillsById[id] { out.append(skillName(item)) } }
    for id in selected.workflowIds { if let item = workflowsById[id] { out.append(workflowName(item)) } }
    for id in selected.themeIds { if let item = themesById[id] { out.append(item.theme.name) } }
    return out
  }

  /// Whether a workflow waits for the user in "Needs you" (initial approval, local edit, or staged update).
  public static func workflowNeedsAttention(_ entry: WorkflowEntry) -> Bool {
    entry.block?.waits == true || entry.pending != nil
  }

  /// Decision before running one community item inside a batch update.
  public enum BatchItemDecision: Hashable, Sendable {
    /// Standings are readable and still offer a newer version over `installedVersion`.
    case run
    /// Standings are readable and confirm no update is needed anymore (skip without counting).
    case skip
    /// Standings are unavailable (e.g. disconnected or account cleared); count as failed.
    case fail
  }

  /// Evaluates whether a batch-update community item should run, skip, or fail given the latest
  /// `standings` snapshot. Missing standings, a missing listing entry, or an `.unknown` standing
  /// fail instead of silently skipping.
  public static func batchDecision(
    standings: [String: CommunityStanding]?,
    listingId: String,
    installedVersion: String?
  ) -> BatchItemDecision {
    guard let standings, let standing = standings[listingId] else { return .fail }
    if case .unknown = standing { return .fail }
    return standing.update(from: installedVersion) != nil ? .run : .skip
  }

  public struct HostPlan: Sendable {
    public let hostId: String
    public let selection: Selection
    public var includeThemes: Bool { !selection.themeIds.isEmpty }
  }

  /// The badge and the batch use the same host-local IDs. Only themes are shared.
  public static func planHosts(
    _ selections: [(hostId: String, selection: Selection)]
  ) -> [HostPlan] {
    var hosts = Set<String>()
    var themes = Set<String>()
    var plan: [HostPlan] = []
    for (hostId, selection) in selections where hosts.insert(hostId).inserted {
      var seen = Set<BatchItem>()
      var work = Selection()
      for item in selection.orderedItems where seen.insert(item).inserted {
        switch item {
        case .plugin(let id): work.pluginIds.append(id)
        case .skill(let id): work.skillIds.append(id)
        case .workflow(let id): work.workflowIds.append(id)
        case .theme(let id):
          if themes.insert(id).inserted { work.themeIds.append(id) }
        }
      }
      if !work.isEmpty { plan.append(HostPlan(hostId: hostId, selection: work)) }
    }
    return plan
  }
}

/// An inspected package waiting for the user's answer; nothing of it is installed or has run.
public struct PluginPlan: Hashable, Sendable, Codable {
  /// Names the held package for install or discard.
  public var token: String
  public var source: PluginSource
  public var contents: PluginContents
  /// The installed plugin this would replace, when the source is installed already.
  public var replaces: String?
  /// Why it cannot be installed as it is; Install stays off.
  public var blocked: String?
  /// 因同名被跳过的技能；旧宿主省略时为 nil。
  public var skipped: [PluginSkippedSkill]?
}

/// How much a permission lets a script do; the high ones show in red.
public enum PluginRisk: Int, Hashable, Sendable, Comparable {
  case normal, caution, high

  public static func < (a: PluginRisk, b: PluginRisk) -> Bool { a.rawValue < b.rawValue }
}

/// One thing a script may ask for, read from the manifest's word for it.
public struct PluginPermission: Hashable, Sendable, Identifiable {
  public enum Kind: String, Sendable {
    case sessionsSummary = "sessions.summary"
    case tools
    case promptAttach = "prompt.attach"
    case requestsCheck = "requests.check"
    case sessionsContent = "sessions.content"
    case requestsAnswer = "requests.answer"
    case sessionsStart = "sessions.start"
    case botsBridge = "bots.bridge"
    case networkCustom = "network.custom"
    case kettuConnector = "kettu.connector"
    case network
    /// A word this version does not know, which a later host may add.
    case other
  }

  public var raw: String
  public var kind: Kind
  /// For a network permission, the domain without a leading `*.`.
  public var domain: String?
  /// For a network permission, every subdomain of the domain.
  public var subdomains: Bool

  public var id: String { raw }

  /// Matches desktop `NETWORK_DOMAIN` (`src/shared/plugin-permissions.ts`): a host name, or `*.` + host name.
  private static func isValidNetworkDomain(_ candidate: String) -> Bool {
    candidate.range(
      of: #"^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"#,
      options: .regularExpression
    ) != nil
  }

  /// Complete risk table copied from desktop `PERMISSION_TABLE` (`src/shared/plugin-permissions.ts`)
  /// and `PLATFORM_PERMISSION_RISK` (`src/shared/plugin-platform.ts`). Any permission outside this
  /// table (other than a valid `network:<domain>`) defaults to `.high`.
  private static let knownRisks: [String: PluginRisk] = [
    // Sessions
    "sessions.summary": .normal,
    "sessions.content": .high,
    "sessions.start": .high,
    "sessions.control": .high,
    // Around a message and an approval
    "prompt.attach": .caution,
    "prompt.rewrite": .high,
    "requests.check": .caution,
    "requests.answer": .high,
    "requests.decide": .high,
    // The computer
    "files.read": .high,
    "files.write": .high,
    "files.anywhere": .high,
    "process.run": .high,
    "native": .high,
    "terminal": .high,
    "git.read": .caution,
    "git.write": .high,
    "system.notify": .normal,
    "system.open": .normal,
    "system.clipboard": .caution,
    "system.shortcuts": .caution,
    "background": .caution,
    // The network (`network:<domain>` is handled separately as `.normal`)
    "network:*": .high,
    "network.custom": .high,
    "network.listen": .high,
    // Models and agents
    "models.ask": .caution,
    "providers.read": .normal,
    "providers.register": .high,
    "agents.register": .high,
    "tools": .normal,
    "extensions.register": .high,
    "plugins.call": .caution,
    // What Yuyu Code holds
    "workspace.read": .normal,
    "projects.paths": .caution,
    "projects.add": .caution,
    "artifacts": .caution,
    "memory": .high,
    "automation": .high,
    "bots.bridge": .high,
    "bots.manage": .high,
    "settings.write": .high,
    "usage.read": .normal,
    // What an agent drives
    "browser.control": .high,
    "devices.control": .high,
    "computer.control": .high,
    "ssh": .high,
    // Other computers
    "remote.hosts": .normal,
    "remote.stream": .high,
    "remote.forward": .high,
    "kettu.connector": .high,
    "desktop.control": .high,
    // Platform v2 permissions (`PLATFORM_PERMISSION_RISK`)
    "yuyu.pages": .normal,
    "yuyu.files.pick": .caution,
    "yuyu.library": .caution,
    "yuyu.profiles.use": .high,
    "yuyu.jobs.submit": .high,
    "yuyu.media.export": .caution,
    "yuyu.sessions.attach": .high,
  ]

  public init(_ raw: String) {
    self.raw = raw
    if raw.hasPrefix("network:") {
      let rest = String(raw.dropFirst("network:".count))
      if Self.isValidNetworkDomain(rest) {
        subdomains = rest.hasPrefix("*.")
        domain = subdomains ? String(rest.dropFirst(2)) : rest
        kind = .network
      } else {
        kind = .other
        domain = nil
        subdomains = false
      }
    } else {
      kind = Kind(rawValue: raw) ?? .other
      domain = nil
      subdomains = false
    }
  }

  public var risk: PluginRisk {
    if kind == .network { return .normal }
    return Self.knownRisks[raw] ?? .high
  }

  /// The permissions as the consent lists them, the ones that ask for most last.
  public static func listed(_ raws: [String]) -> [PluginPermission] {
    raws.map(PluginPermission.init).enumerated().sorted {
      $0.element.risk == $1.element.risk ? $0.offset < $1.offset : $0.element.risk < $1.element.risk
    }.map(\.element)
  }
}
