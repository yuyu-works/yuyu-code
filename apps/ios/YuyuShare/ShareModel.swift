import ImageIO
import YuyuKit
import Observation
import UIKit
import UniformTypeIdentifiers
import os

/// What came from the other app: links and text go into the draft's text, pictures and files are
/// copied in and attached when the app opens the session.
nonisolated enum SharedItem: Sendable {
  case link(URL, title: String?)
  case text(String)
  /// A copy in the extension's own temporary folder.
  case image(URL)
  case file(URL)

  var title: String {
    switch self {
    case .link(let url, let title): title ?? url.host() ?? url.absoluteString
    case .text(let text): text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text
    case .image: String(localized: "Picture")
    case .file(let url): url.lastPathComponent
    }
  }
}

@Observable
final class ShareModel {
  /// The computers a share can go to, and their recent sessions.
  let choices: ShareChoices
  /// The computers left out, offline when the app last heard.
  let offline: [ShareChoices.Host]
  /// Bots available as share targets (Personal Agent first), empty on older hosts.
  let bots: [ShareChoices.Bot]
  private(set) var items: [SharedItem] = []
  private(set) var loading = true
  /// Files left out because the hosts take none that large.
  private(set) var tooLarge: [String] = []
  private(set) var thumbnail: UIImage?
  var note = ""
  /// The Bot it goes to, the assistant unless another is picked; nil when it goes to a session.
  var selectedBot: ShareChoices.Bot?
  /// Whether the sessions under "More destinations" are unfolded.
  var showMoreDestinations = false
  /// A recent session it goes to; nil for a new session or Bot target.
  var session: ShareChoices.Session?
  /// Where a new session would start.
  var hostId: String? {
    didSet { if hostId != oldValue { pickDefaults() } }
  }
  var projectPath: String?
  var agentId: String?
  private(set) var saving = false
  private(set) var savingAction: PendingShare.Action?
  var failure: String?
  /// The copies of what was shared, until the store has its own.
  @ObservationIgnored private let folder = FileManager.default.temporaryDirectory.appending(
    path: "Shared-\(UUID().uuidString)")

  init(choices: ShareChoices) {
    self.choices = choices.online
    offline = choices.offlineHosts
    bots = self.choices.orderedBots
    // Without an assistant a new session stays the first choice, as it is without Bots.
    selectedBot = bots.first(where: \.isPersonal)
    // A new session on the computer of the latest session, else the first with a project.
    let latest = self.choices.sessions.first.flatMap { self.choices.host($0.hostId) }
    hostId =
      (latest?.projects.isEmpty == false ? latest : nil)?.id
      ?? self.choices.hosts.first { !$0.projects.isEmpty }?.id
    pickDefaults()
    if selectedBot == nil && hostId == nil {
      session = self.choices.sessions.first
      if session == nil { selectedBot = bots.first }
    }
  }

  var hasBots: Bool { !bots.isEmpty }
  var hasAssistant: Bool { bots.contains(where: \.isPersonal) }
  var selectedBotOffline: Bool { selectedBot?.offline == true }
  var host: ShareChoices.Host? { hostId.flatMap(choices.host) }
  /// A new session can start: some computer has a project.
  var canStartSession: Bool { choices.hosts.contains { !$0.projects.isEmpty } }

  func selectBot(_ bot: ShareChoices.Bot) {
    selectedBot = bot
    session = nil
  }

  func selectNewSession() {
    selectedBot = nil
    session = nil
  }

  func selectSession(_ chosen: ShareChoices.Session) {
    selectedBot = nil
    session = chosen
  }

  /// The project and agent a computer starts with: its latest project and the first agent.
  private func pickDefaults() {
    guard let host else { return }
    if !host.projects.contains(where: { $0.path == projectPath }) { projectPath = host.projects.first?.path }
    if !(host.agents ?? []).contains(where: { $0.id == agentId }) { agentId = host.agents?.first?.id }
  }

  var destination: PendingShare.Destination? {
    if let selectedBot {
      return .bot(hostId: selectedBot.hostId, botId: selectedBot.id, botName: selectedBot.name)
    }
    if let session { return .session(hostId: session.hostId, sessionId: session.id) }
    guard let hostId, let projectPath else { return nil }
    return .newSession(hostId: hostId, projectPath: projectPath, agentId: agentId)
  }

  var canSave: Bool { !loading && !saving && !items.isEmpty && destination != nil }

  func load(_ extensionItems: [NSExtensionItem]) async {
    for item in extensionItems {
      let providers = item.attachments ?? []
      // The words that come with a link are its title, unless they are shared next to it.
      let words = [item.attributedContentText, item.attributedTitle].compactMap { $0?.string }
        .first { !$0.allSatisfy(\.isWhitespace) }
      let title = providers.contains(where: ItemLoader.isText) ? nil : words
      for provider in providers {
        do {
          if let shared = try await ItemLoader.load(provider, title: title, into: folder) { add(shared) }
        } catch {
          Logger.share.error("Could not read a shared item: \(error.localizedDescription)")
        }
      }
    }
    if case .image(let url)? = items.first { thumbnail = await ItemLoader.thumbnail(url) }
    loading = false
  }

  private func add(_ item: SharedItem) {
    if case .file(let url) = item,
      let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > ByteStreams.maxUpload
    {
      tooLarge.append(url.lastPathComponent)
      return
    }
    guard items.count < AttachmentLimits.count else { return }
    items.append(item)
  }

  /// Removes the copies, once the share is saved or cancelled.
  func discard() {
    try? FileManager.default.removeItem(at: folder)
  }

  /// Leaves the share for the app, which either hands it off right away or puts it in the draft.
  func save(action: PendingShare.Action = .draft) async -> Bool {
    guard let destination, let store = PendingShareStore.appGroup else {
      failure = String(localized: "Kettu can't keep this here. Open Kettu and try again.")
      return false
    }
    saving = true
    savingAction = action
    defer {
      saving = false
      savingAction = nil
    }
    var texts: [String] = []
    var files: [PendingShare.File] = []
    var sources: [URL] = []
    for item in items {
      switch item {
      case .link(let url, _): texts.append(url.absoluteString)
      case .text(let text): texts.append(text)
      case .image(let url):
        files.append(PendingShare.File(name: url.lastPathComponent, kind: .image))
        sources.append(url)
      case .file(let url):
        files.append(PendingShare.File(name: url.lastPathComponent, kind: .file))
        sources.append(url)
      }
    }
    let queuedOffline = (selectedBotOffline && action == .sendNow) ? true : nil
    let share = PendingShare(
      destination: destination,
      text: PendingShare.draft(note: note, shared: texts),
      files: files,
      action: action,
      queuedOffline: queuedOffline,
      accountId: choices.accountId
    )
    do {
      try await Task.detached(priority: .userInitiated) { try store.add(share, copying: sources) }.value
      return true
    } catch {
      failure = error.localizedDescription
      return false
    }
  }
}

/// Reads an item provider off the main thread. File representations last only as long as their
/// handler runs, so each is copied out inside it.
nonisolated enum ItemLoader {
  static func load(_ provider: NSItemProvider, title: String?, into folder: URL) async throws -> SharedItem? {
    if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
      return .image(try await file(provider, type: .image, into: folder))
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
      let type = provider.registeredContentTypes.first { !$0.conforms(to: .url) } ?? .data
      return .file(try await file(provider, type: type, into: folder))
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
      return try await object(provider, URL.self).map { .link($0, title: title) }
    }
    if isText(provider) { return try await text(provider).map { .text($0) } }
    if let type = provider.registeredContentTypes.first(where: { $0.conforms(to: .data) }) {
      return .file(try await file(provider, type: type, into: folder))
    }
    return nil
  }

  static func isText(_ provider: NSItemProvider) -> Bool {
    provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
  }

  /// The share sheet archives a string that an app gives it, and `loadObject` cannot read the
  /// archive. It still reads text that comes as data.
  private static func text(_ provider: NSItemProvider) async throws -> String? {
    let given: String? = await withCheckedContinuation { continuation in
      provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
        continuation.resume(returning: item as? String ?? (item as? NSAttributedString)?.string)
      }
    }
    if let given { return given }
    return try await object(provider, String.self)
  }

  private static func file(_ provider: NSItemProvider, type: UTType, into folder: URL) async throws -> URL {
    try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadFileRepresentation(for: type, openInPlace: false) { url, _, error in
        guard let url else { return continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown)) }
        do {
          // A folder each, so two files of one name keep it.
          let place = folder.appending(path: UUID().uuidString)
          try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
          let copy = place.appending(path: url.lastPathComponent)
          try FileManager.default.copyItem(at: url, to: copy)
          continuation.resume(returning: copy)
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }

  private static func object<T: _ObjectiveCBridgeable & Sendable>(_ provider: NSItemProvider, _ type: T.Type)
    async throws -> T? where T._ObjectiveCType: NSItemProviderReading
  {
    try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadObject(ofClass: type) { object, error in
        if let error { continuation.resume(throwing: error) } else { continuation.resume(returning: object) }
      }
    }
  }

  /// A small picture for the preview, without decoding the whole photo.
  @concurrent static func thumbnail(_ url: URL) async -> UIImage? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 160,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
  }
}

extension Logger {
  static let share = Logger(subsystem: "com.anzhiyu.yuyucode.ios", category: "share")
}
