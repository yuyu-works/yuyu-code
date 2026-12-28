import ImageIO
import Observation
import UIKit
import UniformTypeIdentifiers
import YuyuKit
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
  /// Files and images left out because they exceed the upload size cap.
  var tooLarge: [String] { intake.tooLargeNames }
  /// Files and images skipped because the per-message attachment cap was reached.
  var skippedForLimit: Int { intake.skippedForLimitCount }
  private var intake = ShareIntakeTracker()
  private(set) var thumbnail: UIImage?
  var note = ""
  /// Where it goes.
  enum Target: Hashable {
    case bot(ShareChoices.Bot)
    case project(hostId: String, path: String)
    case session(ShareChoices.Session)
  }

  /// A project a new session can start in, with the computer it is on.
  struct Place: Identifiable {
    let host: ShareChoices.Host
    let project: Project
    var id: String { "\(host.id)\n\(project.path)" }
    var target: Target { .project(hostId: host.id, path: project.path) }
  }

  var target: Target?
  /// Explicit picks only. The app resolves an automatic choice when it opens the draft.
  var agents: [String: String] = [:]
  private(set) var saving = false
  private(set) var savingAction: PendingShare.Action?
  var failure: String?
  /// The copies of what was shared, until the store has its own.
  @ObservationIgnored private let folder = FileManager.default.temporaryDirectory.appending(
    path: "Shared-\(UUID().uuidString)")

  private var access: ShareSheetAccess
  private(set) var accessExpired = false

  func enterBackground() {
    access.enterBackground()
    accessExpired = !access.isValid
  }

  func enterForeground() {
    access.enterForeground()
    accessExpired = !access.isValid
  }

  func renewAccess(_ grant: ShareSheetAccess) {
    access = grant
    accessExpired = !grant.isValid
  }

  init(choices: ShareChoices, access: ShareSheetAccess) {
    self.access = access
    self.choices = choices.online
    offline = choices.offlineHosts
    bots = self.choices.orderedBots
    places = self.choices.hosts
      .flatMap { host in host.projects.map { Place(host: host, project: $0) } }
      .sorted { $0.project.lastOpenedAt > $1.project.lastOpenedAt }
    faces = AppGroup.container.flatMap { AppGroupFile.faces(in: $0).read() } ?? BotFaces()
    target =
      bots.first(where: \.isPersonal).map(Target.bot) ?? bots.first.map(Target.bot) ?? places.first?.target
      ?? self.choices.sessions.first.map(Target.session)
  }

  /// Every project on the computers, the latest opened first.
  let places: [Place]
  let faces: BotFaces
  var selectedBot: ShareChoices.Bot? {
    if case .bot(let bot) = target { bot } else { nil }
  }
  var hasBots: Bool { !bots.isEmpty }
  var hasAssistant: Bool { bots.contains(where: \.isPersonal) }
  var selectedBotOffline: Bool { selectedBot?.offline == true }

  func agentId(on host: ShareChoices.Host) -> String? {
    agents[host.id] ?? ShareChoices.Agent.defaultID(in: host.agents)
  }

  var destination: PendingShare.Destination? {
    switch target {
    case .bot(let bot): .bot(hostId: bot.hostId, botId: bot.id, botName: bot.name)
    case .session(let session): .session(hostId: session.hostId, sessionId: session.id)
    case .project(let hostId, let path):
      .newSession(hostId: hostId, projectPath: path, agentId: agents[hostId])
    case nil: nil
    }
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
        guard let kind = ItemLoader.classify(provider) else { continue }
        switch kind {
        case .image, .file:
          guard intake.reserveSlotOrSkipOverLimit() else { continue }
          do {
            switch try await ItemLoader.loadAttachment(provider, kind: kind, into: folder) {
            case .staged(let shared):
              intake.recordAttached()
              items.append(shared)
            case .tooLarge(let name):
              intake.recordTooLarge(name: name)
            }
          } catch {
            Logger.share.error("Could not read a shared item: \(error.localizedDescription)")
          }
        case .link, .text:
          do {
            if let shared = try await ItemLoader.loadTextOrLink(provider, kind: kind, title: title) {
              items.append(shared)
            }
          } catch {
            Logger.share.error("Could not read a shared item: \(error.localizedDescription)")
          }
        }
      }
    }
    if case .image(let url)? = items.first { thumbnail = await ItemLoader.thumbnail(url) }
    loading = false
  }

  /// Removes the copies, once the share is saved or cancelled.
  func discard() {
    try? FileManager.default.removeItem(at: folder)
  }

  /// Leaves the share for the app, which either hands it off right away or puts it in the draft.
  func save(action: PendingShare.Action = .draft) async -> Bool {
    let access = self.access
    guard access.isValid, !accessExpired else {
      accessExpired = true
      return false
    }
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
    var pending = PendingShare(
      destination: destination,
      text: PendingShare.draft(note: note, shared: texts),
      files: files,
      action: action,
      queuedOffline: queuedOffline,
      deliveryStatus: action == .sendNow ? .queued : nil,
      accountId: choices.accountId
    )
    if case .newSession(let host, _, let picked?) = destination {
      pending.agentAccountID = choices.host(host)?.agents?.first { $0.id == picked }?.accountID
    }
    let share = pending
    do {
      try await Task.detached(priority: .userInitiated) { [access] in
        try store.add(share, copying: sources, access: access)
      }.value
      return true
    } catch let error as CocoaError where error.code == .userCancelled {
      if self.access === access { accessExpired = !access.isValid }
      return false
    } catch {
      failure = error.localizedDescription
      return false
    }
  }
}

/// Reads an item provider off the main thread. File representations last only as long as their
/// handler runs, so each is pre-checked for size before copying out inside it.
nonisolated enum ItemLoader {
  enum ProviderKind: Sendable {
    case image
    case file(UTType)
    case link
    case text
  }

  enum AttachmentOutcome: Sendable {
    case staged(SharedItem)
    case tooLarge(name: String)
  }

  static func classify(_ provider: NSItemProvider) -> ProviderKind? {
    if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
      return .image
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
      let type = provider.registeredContentTypes.first { !$0.conforms(to: .url) } ?? .data
      return .file(type)
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
      return .link
    }
    if isText(provider) { return .text }
    if let type = provider.registeredContentTypes.first(where: { $0.conforms(to: .data) }) {
      return .file(type)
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

  static func loadAttachment(
    _ provider: NSItemProvider,
    kind: ProviderKind,
    into folder: URL
  ) async throws -> AttachmentOutcome {
    let type: UTType
    let isImage: Bool
    switch kind {
    case .image:
      type = .image
      isImage = true
    case .file(let utType):
      type = utType
      isImage = false
    case .link, .text:
      preconditionFailure("loadAttachment only handles image and file kinds")
    }
    switch try await stagedFile(provider, type: type, into: folder) {
    case .staged(let url):
      return .staged(isImage ? .image(url) : .file(url))
    case .tooLarge(let name):
      return .tooLarge(name: name)
    }
  }

  static func loadTextOrLink(
    _ provider: NSItemProvider,
    kind: ProviderKind,
    title: String?
  ) async throws -> SharedItem? {
    switch kind {
    case .link:
      return try await object(provider, URL.self).map { .link($0, title: title) }
    case .text:
      return try await text(provider).map { .text($0) }
    case .image, .file:
      return nil
    }
  }

  private static func stagedFile(
    _ provider: NSItemProvider,
    type: UTType,
    into folder: URL
  ) async throws -> ShareIntakeStageResult {
    try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadFileRepresentation(for: type, openInPlace: false) { url, _, error in
        guard let url else { return continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown)) }
        do {
          continuation.resume(returning: try ShareIntake.stageFile(from: url, into: folder))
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
