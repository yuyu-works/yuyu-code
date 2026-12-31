import Foundation

// Marketplace › Published, as the host speaks it (`src/shared/market-publish.ts`): the host's
// Kettu account, what it published with each version's checks and installs, the drafts the host
// keeps of what was not published, and a folder checked before it is published.

/// The host's Kettu account while it is signed in with Kettu's services on.
public struct MarketAccount: Hashable, Sendable, Codable {
  public var name: String?
  public var email: String
  /// Older hosts omit the account service's publishing permission.
  public var publishing: Bool?
}

public struct MarketPublisher: Hashable, Sendable, Codable {
  public var handle: String
  /// An ISO date.
  public var since: String
}

/// One check the service ran on a version.
public struct VersionCheck: Hashable, Sendable, Codable {
  /// Such as `paths`, `skill`, `plugin`, `secrets`, `package` or `remote`.
  public var check: String
  public var target: String?
  /// `passed` or `skipped`.
  public var result: String
  public var note: String?
}

/// A version's state. `held` is stored but listed only after a review, `refused` was not
/// approved, and a state this app does not know is `unknown`, which counts as not live.
public enum VersionStatus: String, Hashable, Sendable, Codable {
  case live, withdrawn, held, refused, unknown

  public init(from decoder: any Decoder) throws {
    let raw = try? decoder.singleValueContainer().decode(String.self)
    self = raw.flatMap(VersionStatus.init(rawValue:)) ?? .unknown
  }
}

public struct MineVersion: Hashable, Sendable, Codable {
  /// Why a refused version was not approved, and when.
  public struct Refusal: Hashable, Sendable, Codable {
    public var reason: String
    public var at: String
  }

  public var version: String
  public var notes: String
  public var status: VersionStatus
  public var bytes: Int
  public var files: Int
  public var checks: [VersionCheck]
  /// The harness of the agent that published it, and its session's title.
  public var agent: String?
  public var session: String?
  /// Only a refused version carries one.
  public var refusal: Refusal?
  public var publishedAt: String

  public var live: Bool { status == .live }

  enum CodingKeys: String, CodingKey {
    case version, notes, status, bytes, files, checks, agent, session, refusal, publishedAt
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    version = try c.decode(String.self, forKey: .version)
    notes = try c.decode(String.self, forKey: .notes)
    status = try c.decodeIfPresent(VersionStatus.self, forKey: .status) ?? .unknown
    bytes = try c.decode(Int.self, forKey: .bytes)
    files = try c.decode(Int.self, forKey: .files)
    checks = try c.decode([VersionCheck].self, forKey: .checks)
    agent = try c.decodeIfPresent(String.self, forKey: .agent)
    session = try c.decodeIfPresent(String.self, forKey: .session)
    refusal = status == .refused ? (try? c.decodeIfPresent(Refusal.self, forKey: .refusal)) : nil
    publishedAt = try c.decode(String.self, forKey: .publishedAt)
  }
}

/// A listing of the host's account's own.
public struct MineListing: Hashable, Sendable, Codable, Identifiable {
  public struct Installs: Hashable, Sendable, Codable {
    public var total: Int
    public var week: Int
    /// The last 30 days, oldest first.
    public var days: [Int]
  }

  public struct TakenDown: Hashable, Sendable, Codable {
    public var reason: String
    public var at: String
  }

  public var id: String
  public var handle: String
  public var slug: String
  public var name: String
  public var kind: String
  public var harness: String?
  public var description: String
  public var about: String?
  public var visibility: ListingVisibility
  /// The version installs get.
  public var current: String?
  public var versions: [MineVersion]
  public var installs: Installs
  public var takenDown: TakenDown?
  public var createdAt: String
  public var updatedAt: String
  /// 是否由 Kettu 官方发布者发布；旧宿主省略时为 nil。
  public var official: Bool?
  /// 当前版本或最新待审版本的云端图标元数据；旧宿主省略时为 nil。
  public var icon: MarketIcon?
  /// 是否仍可安装（历史 Harness 插件为 false）；旧宿主省略时为 nil。
  public var installable: Bool?
  /// 能力场景分类。
  public var category: String?
  /// 标签列表。
  public var tags: [String]?
  /// 多语言信息。
  public var locales: MarketLocales?
  /// 插件运行档位。
  public var runtimeTier: String?
  /// Its name, line and about are reviewed, so they change only with a new version.
  public var textLocked: Bool?

  enum CodingKeys: String, CodingKey {
    case id, handle, slug, name, kind, harness, description, about, visibility, current, versions, installs, takenDown,
      createdAt, updatedAt, official, icon, installable, category, tags, locales, runtimeTier,
      textLocked
  }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    handle = try c.decode(String.self, forKey: .handle)
    slug = try c.decode(String.self, forKey: .slug)
    name = try c.decode(String.self, forKey: .name)
    kind = try c.decode(String.self, forKey: .kind)
    harness = try c.decodeIfPresent(String.self, forKey: .harness)
    description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
    about = try c.decodeIfPresent(String.self, forKey: .about)
    visibility = try c.decode(ListingVisibility.self, forKey: .visibility)
    current = try c.decodeIfPresent(String.self, forKey: .current)
    versions = try c.decodeIfPresent([MineVersion].self, forKey: .versions) ?? []
    installs = try c.decode(Installs.self, forKey: .installs)
    takenDown = try c.decodeIfPresent(TakenDown.self, forKey: .takenDown)
    createdAt = try c.decode(String.self, forKey: .createdAt)
    updatedAt = try c.decode(String.self, forKey: .updatedAt)
    official = try c.decodeIfPresent(Bool.self, forKey: .official)
    icon = MarketIconDecoder.decodeIcon(from: c, forKey: .icon)
    installable = try c.decodeIfPresent(Bool.self, forKey: .installable)
    category = try c.decodeIfPresent(String.self, forKey: .category)
    tags = try c.decodeIfPresent([String].self, forKey: .tags)
    locales = try? c.decodeIfPresent(MarketLocales.self, forKey: .locales)
    runtimeTier = MarketIconDecoder.decodeRuntimeTier(from: c, forKey: .runtimeTier)
    textLocked = try c.decodeIfPresent(Bool.self, forKey: .textLocked)
  }
}

/// The rules of a publisher name, the same as the host's.
public enum PublisherName {
  public enum Problem: Sendable { case invalid, digits }

  /// Why `name` cannot be a publisher name, or nil when it can.
  public static func problem(_ name: String) -> Problem? {
    guard (try? /[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?/.wholeMatch(in: name)) != nil else { return .invalid }
    // Digits and hyphens alone read as a phone or account number; the service refuses them too.
    return (try? /[0-9-]+/.wholeMatch(in: name)) != nil ? .digits : nil
  }
}

extension MineListing {
  /// Whether every published version was withdrawn and none waits, so the listing is not live.
  public var isWithdrawn: Bool {
    (current ?? "").isEmpty && versions.contains { $0.status == .withdrawn }
      && !versions.contains { $0.status == .live || $0.status == .held }
  }

  /// `change` without the text a locked listing does not take.
  public func allowed(_ change: ListingChange) -> ListingChange {
    textLocked == true ? ListingChange(visibility: change.visibility) : change
  }

  /// The versions that wait for review or were not approved, which the publisher still has to look
  /// at: a version not approved is left out once a later one is live or held.
  public var reviewVersions: [MineVersion] {
    versions.filter { version in
      switch version.status {
      case .held: true
      case .refused:
        !versions.contains {
          ($0.status == .live || $0.status == .held) && MarketVersion.compare($0.version, version.version) > 0
        }
      default: false
      }
    }
  }
}

/// What a publish answers: the listing, and the version held for review when it is not listed yet.
public struct PublishResult: Hashable, Sendable, Decodable {
  public var listing: MineListing
  public var held: String?

  private enum Keys: String, CodingKey { case held }

  public init(from decoder: any Decoder) throws {
    listing = try MineListing(from: decoder)
    // The publish went through whatever this field holds, so a bad one is not an error.
    held = try? decoder.container(keyedBy: Keys.self).decodeIfPresent(String.self, forKey: .held)
  }
}

public struct MarketMine: Hashable, Sendable, Codable {
  public struct Storage: Hashable, Sendable, Codable {
    public var bytes: Int
    public var limit: Int
  }

  public var publisher: MarketPublisher?
  public var listings: [MineListing]
  public var storage: Storage
}

/// What a draft would publish: the parts of its manifest the app shows.
public struct PublishManifest: Hashable, Sendable, Codable {
  public var slug: String
  public var name: String
  public var kind: String
  public var harness: String?
  public var description: String
  public var version: String
  public var notes: String?
  /// The harness of the agent that asked to publish, and its session's title.
  public var agent: String?
  public var session: String?
}

/// A version the user put off, or the service refused, kept on the host to publish later.
public struct PublishDraft: Hashable, Sendable, Codable, Identifiable {
  public var id: String
  /// The folder, or the MCP bundle, on the host.
  public var path: String
  public var manifest: PublishManifest
  /// The listing it is a new version of.
  public var listingId: String?
  public var sessionId: String?
  public var sessionTitle: String?
  public var agentId: String?
  public var createdAt: Double
  /// Why the service refused it; nil for one put off.
  public var error: String?
  public var problems: [MarketPublishEntry.Problem]

  /// Refused by the service: it needs a fix before it can go.
  public var refused: Bool { error != nil }
}

/// Where a listing was last published from on the host, and the session each version came from.
public struct PublishOrigin: Hashable, Sendable, Codable {
  public var path: String
  /// Session ids by version.
  public var sessions: [String: String]
}

/// What Marketplace › Published shows of a host.
public struct MarketPublished: Hashable, Sendable, Codable {
  /// Nil while the host is signed out or Kettu's services are off.
  public var account: MarketAccount?
  /// Nil while signed out, or when the service could not be read.
  public var mine: MarketMine?
  public var error: String?
  public var drafts: [PublishDraft]
  /// By listing id.
  public var origins: [String: PublishOrigin]
  /// 当前账号各插件条目已缓存的图标 data URL，按 listingId 索引；旧宿主省略时为 nil。
  public var icons: [String: String]?

  /// A listing's version the service refused, waiting for a fix.
  public func refused(_ listingId: String) -> PublishDraft? {
    drafts.first { $0.listingId == listingId && $0.refused }
  }
}

/// The files a version uploaded, or the server it points to.
public struct MarketVersionFiles: Hashable, Sendable, Decodable {
  public struct File: Hashable, Sendable, Codable {
    public var path: String
    public var size: Int
  }

  public var files: [File]
  /// For an MCP server, its `server.json`.
  public var server: JSONValue?
}

/// What changes in a listing's details; nil fields stay.
public struct ListingChange: Hashable, Sendable {
  public var name: String?
  public var description: String?
  public var about: String?
  public var visibility: ListingVisibility?

  public init(
    name: String? = nil, description: String? = nil, about: String? = nil, visibility: ListingVisibility? = nil
  ) {
    self.name = name
    self.description = description
    self.about = about
    self.visibility = visibility
  }

  public var isEmpty: Bool { name == nil && description == nil && about == nil && visibility == nil }

  var json: JSONValue {
    var change: JSONObject = [:]
    if let name { change["name"] = .string(name) }
    if let description { change["description"] = .string(description) }
    if let about { change["about"] = .string(about) }
    if let visibility { change["visibility"] = .string(visibility.rawValue) }
    return .object(change)
  }
}

/// A folder checked to publish: what to confirm, as a session's card asks it, and what keeps it
/// from going. `ask` is nil when the folder is nothing Kettu can publish.
public struct PublishPlan: Hashable, Sendable, Decodable {
  public var ask: MarketPublishEntry?
  public var problems: [MarketPublishEntry.Problem]

  private enum Keys: String, CodingKey { case ask, problems }

  public init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    problems = try c.decodeIfPresent([MarketPublishEntry.Problem].self, forKey: .problems) ?? []
    // The card's shape without the entry's own id, which the app gives it.
    if case .object(var fields)? = try c.decodeIfPresent(JSONValue.self, forKey: .ask) {
      fields["id"] = "folder"
      ask = try JSONValue.object(fields).decode()
    } else {
      ask = nil
    }
  }
}

extension PublishPlan {
  /// True when checking a standalone `.yaml`/`.yml` workflow file against an older host
  /// that only accepts folders and `.mcpb` bundles (plus `.json` themes).
  public func isOlderHostWorkflowFileRefusal(for path: String?) -> Bool {
    guard ask == nil, let path else { return false }
    let lower = path.lowercased()
    guard lower.hasSuffix(".yaml") || lower.hasSuffix(".yml") else { return false }
    return !problems.isEmpty
      && problems.allSatisfy { problem in
        problem.path == nil
          && (problem.message == "Publish a folder, or an MCP bundle (.mcpb) file."
            || problem.message == "请发布一个文件夹，或一个 MCP 包（.mcpb）文件。")
      }
  }
}

/// A single workflow `.yaml`/`.yml` file inside a host folder chosen for import.
public struct MarketFolderWorkflowFile: Equatable, Hashable, Identifiable, Sendable {
  public var path: String
  public var name: String
  public var id: String { path }

  public init(path: String, name: String) {
    self.path = path
    self.name = name
  }
}

/// What a host folder (or direct file path) holds for unified Marketplace import.
public enum MarketFolderImportTarget: Equatable, Hashable, Sendable {
  case skill
  case plugin
  case bundle(filePath: String)
  case workflow(files: [MarketFolderWorkflowFile])
  case empty

  /// Resolves a direct file path without listing a folder; nil when the path should be listed.
  public static func direct(for path: String) -> MarketFolderImportTarget? {
    let lower = path.lowercased()
    if lower.hasSuffix(".mcpb") {
      return .bundle(filePath: path)
    }
    if lower.hasSuffix(".yaml") || lower.hasSuffix(".yml") {
      let name = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? path
      return .workflow(files: [MarketFolderWorkflowFile(path: path, name: name)])
    }
    return nil
  }

  /// Classifies a host folder from its `paths.complete` entries, matching `SkillFolderSheet`.
  /// When multiple `.yaml`/`.yml` files exist, `workflow.yaml` wins; otherwise all are returned
  /// sorted so the user can choose.
  public static func detect(in path: String, listing: PathCompletion) -> MarketFolderImportTarget {
    let base = listing.folder.isEmpty ? path : listing.folder
    let names = Set(listing.entries.map(\.name))
    if names.contains("plugin.json") || names.contains(".kettu-plugin") {
      return .plugin
    }
    if names.contains("SKILL.md") {
      return .skill
    }
    if let mcpb = listing.entries.first(where: { $0.kind == "file" && $0.name.lowercased().hasSuffix(".mcpb") }) {
      return .bundle(filePath: HostFolderPath.join(base, mcpb.name))
    }
    let yamlEntries = listing.entries.filter { entry in
      guard entry.kind == "file" else { return false }
      let lower = entry.name.lowercased()
      return lower.hasSuffix(".yaml") || lower.hasSuffix(".yml")
    }
    if !yamlEntries.isEmpty {
      if let preferred = yamlEntries.first(where: { $0.name == "workflow.yaml" })
        ?? yamlEntries.first(where: { $0.name.lowercased() == "workflow.yaml" })
      {
        return .workflow(files: [
          MarketFolderWorkflowFile(path: HostFolderPath.join(base, preferred.name), name: preferred.name),
        ])
      }
      let sorted = yamlEntries
        .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        .map { MarketFolderWorkflowFile(path: HostFolderPath.join(base, $0.name), name: $0.name) }
      return .workflow(files: sorted)
    }
    return .empty
  }
}
