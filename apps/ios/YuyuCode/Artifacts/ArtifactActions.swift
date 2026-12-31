import CoreTransferable
import YuyuKit
import SwiftUI
import UniformTypeIdentifiers
import WebKit

/// The artifact's menu, as the desktop's: each item's icon first and the destructive one last,
/// alike for the viewer's More and a card's long press. Moving to Recently deleted asks nothing,
/// since a toast offers Undo and Recently deleted keeps it 30 days.
struct ArtifactMenuItems: View {
  let host: HostModel
  let artifact: ArtifactSummary
  let sharing: ArtifactSharing
  /// The version on screen, when the viewer shows one other than the latest.
  var version: Int?
  /// Its page on Kettu, when it is published there.
  var published: PublishedArtifact?
  var share: (() -> Void)? = nil
  var versions: (() -> Void)? = nil
  var comments: (() -> Void)? = nil
  let rename: () -> Void
  let openSession: (String) -> Void
  /// Card long-press entry into multi-select mode; nil inside viewer.
  var select: (() -> Void)? = nil
  /// After it moved to Recently deleted, as the viewer closes.
  var deleted: (() -> Void)?
  @Environment(AppModel.self) private var app
  @Environment(\.openURL) private var openURL

  var body: some View {
    Section {
      if let published, !published.takenDown {
        Button {
          Task { await openInSafari(published) }
        } label: {
          Label {
            Text("Open in Safari")
          } icon: {
            Image(icon: .external)
          }
        }
        Button {
          UIPasteboard.general.string = published.url
          UINotificationFeedbackGenerator().notificationOccurred(.success)
        } label: {
          Label {
            Text("Copy link")
          } icon: {
            Image(icon: .link)
          }
        }
      }
      if let share {
        Button(action: share) {
          Label {
            Text("Share…")
          } icon: {
            Image(icon: .share)
          }
        }
      }
      if let versions {
        Button(action: versions) {
          Label {
            Text("Version history")
          } icon: {
            Image(icon: .history)
          }
        }
      }
      if let comments {
        Button(action: comments) {
          Label {
            Text("Comments")
          } icon: {
            Image(icon: .comment)
          }
        }
      }
      if !ArtifactThumbnails.shared.isUnknown(hostId: host.id, artifact) { exports }
    }
    Section {
      if let select {
        Button(action: select) {
          Label {
            Text("Select")
          } icon: {
            Image(icon: .checkCircle)
          }
        }
      }
      Button(action: rename) {
        Label {
          Text("Rename…")
        } icon: {
          Image(icon: .edit)
        }
      }
      if host.summaries[artifact.sessionId] != nil {
        Button {
          openSession(artifact.sessionId)
        } label: {
          Label {
            Text("Open its session")
          } icon: {
            Image(icon: .chat)
          }
        }
      }
    }
    Section {
      Button(role: .destructive) {
        moveToTrash()
      } label: {
        Label {
          Text("Move to Recently deleted")
        } icon: {
          Image(icon: .trash)
        }
      }
      .destructiveMenuIcon()
    }
  }

  /// PDF for a page, canvas, or sheet, Word or Markdown for a document, PowerPoint for a deck,
  /// and Excel or CSV for a sheet.
  @ViewBuilder private var exports: some View {
    let version = version ?? artifact.version
    switch artifact.kind {
    case .document:
      exportLink(.word, version: version, text: Text("Export as Word…"))
      exportLink(.markdown, version: version, text: Text("Export as Markdown…"))
    case .slides:
      exportLink(.powerPoint, version: version, text: Text("Export as PowerPoint…"))
    case .sheet:
      exportLink(.excel, version: version, text: Text("Export as Excel…"))
      exportLink(.csv, version: version, text: Text("Export as CSV…"))
    case .web, .canvas:
      EmptyView()
    }
    if artifact.kind == .web || artifact.kind == .canvas || artifact.kind == .sheet {
      let request = ArtifactExportRequest(
        host: host, id: artifact.id, version: version, title: artifact.title, kind: artifact.kind)
      Button {
        sharing.export(request)
      } label: {
        Label("Export as PDF…", image: .pdf)
      }
      .disabled(!request.canPrint || sharing.busy)
      Button {
        sharing.export(request, preview: true)
      } label: {
        Label { Text("Share preview image", tableName: "Yuyu") } icon: { Image(icon: .image) }
      }
      .disabled(!request.canPrint || sharing.busy)
    }
  }

  private func exportLink(_ format: ArtifactExportFormat, version: Int, text: Text) -> some View {
    ShareLink(
      item: ArtifactConversion(
        client: host.client, id: artifact.id, version: version, kind: artifact.kind, format: format,
        title: artifact.title),
      preview: SharePreview(artifact.title)
    ) {
      Label {
        text
      } icon: {
        Image(icon: .share)
      }
    }
  }

  /// A private page opens through a one-time address the host asks for, so Safari needs no sign-in.
  private func openInSafari(_ page: PublishedArtifact) async {
    let url = (try? await host.client.openSharedLink(artifact.id)) ?? URL(string: page.url)
    if let url { openURL(url) }
  }

  private func moveToTrash() {
    let host = host
    let id = artifact.id
    Task {
      do {
        try await host.client.deleteArtifact(id)
        deleted?()
        app.toast = Toast(message: String(localized: "Moved \u{201C}\(artifact.title)\u{201D} to Recently deleted")) {
          Task { try? await host.client.undeleteArtifact(id) }
        }
      } catch {
        host.actionError = host.words(for: error)
      }
    }
  }
}

/// A canvas page as a PNG at its own size, drawn on the phone as the viewer shows it, when the
/// share sheet asks for it; the page reads through the computer as it does on screen.
struct ArtifactPNG: Transferable {
  let client: HostClient
  let sourceHostId: String?
  let sessionId: String?
  let id: String
  let version: Int
  let page: CanvasPage
  let title: String
  var strict = false

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .png) { export in
      let data = try await export.render()
      let file = try ArtifactFiles.write(data, title: export.title, ext: "png")
      return SentTransferredFile(file)
    }
  }

  @MainActor private func render() async throws -> Data {
    let handler = ArtifactSchemeHandler(
      client: client, artifactId: id, sourceHostId: sourceHostId, sessionId: sessionId, strict: strict)
    handler.runtime = sourceHostId == nil
    handler.reachable = { true }
    defer { handler.closeFrame() }
    // Read version metadata before configuring WebKit so strict artifacts start with `ownRuleList`.
    let content = try await handler.content(version)
    guard !content.isUnknown,
      let configuration = await ArtifactWeb.configuration(handler),
      let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first
    else { throw ArtifactFiles.failure }
    let guardian = ArtifactWebGuard(origin: handler.origin)
    let view = ArtifactWeb.webView(configuration, guard: guardian)
    view.frame = CGRect(x: 0, y: 0, width: page.width, height: page.height)
    view.isUserInteractionEnabled = false
    view.scrollView.contentInsetAdjustmentBehavior = .never
    // Behind the app's own views, so it draws unseen; a snapshot keeps a lowered alpha.
    window.insertSubview(view, at: 0)
    defer {
      guardian.retire(view)
      view.removeFromSuperview()
    }
    let url = handler.url(version: version, page: page)
    guardian.home = url
    let loaded = AsyncStream<Void> { continuation in
      guardian.onLoaded = { continuation.yield() }
      guardian.onStopped = { continuation.finish() }
    }
    view.load(URLRequest(url: url))
    await withTaskGroup(of: Void.self) { group in
      group.addTask { for await _ in loaded { return } }
      group.addTask { try? await Task.sleep(for: .seconds(8)) }
      await group.next()
      group.cancelAll()
    }
    // Time for what the page reads through the computer to be drawn.
    try? await Task.sleep(for: .seconds(1))
    let snapshot = WKSnapshotConfiguration()
    snapshot.rect = CGRect(x: 0, y: 0, width: page.width, height: page.height)
    snapshot.afterScreenUpdates = true
    guard let data = try await view.takeSnapshot(configuration: snapshot).pngData() else { throw ArtifactFiles.failure }
    return data
  }
}

/// A non-PDF format converted by the host.
struct ArtifactConversion: Transferable {
  let client: HostClient
  let id: String
  let version: Int
  let kind: ArtifactKind
  let format: ArtifactExportFormat
  let title: String

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .data) { export in
      guard export.kind.exportRoute(for: export.format) == .hostExport else { throw ArtifactFiles.failure }
      let exported = try await export.client.exportTypedArtifact(
        export.id, version: export.version, kind: export.kind, format: export.format, title: export.title)
      return SentTransferredFile(
        try ArtifactFiles.write(exported.data, title: exported.title, ext: exported.fileExtension))
    }
  }
}

nonisolated enum ArtifactFiles {
  static let failure = HostRequestError(
    code: "export_failed", message: String(localized: "The artifact couldn't be exported."))

  /// A file named after the artifact in a folder of its own, for the share sheet.
  static func write(_ data: Data, title: String, ext: String) throws -> URL {
    let name = title.replacingOccurrences(of: "/", with: "-").trimmingCharacters(in: .whitespaces)
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let file = folder.appending(path: (name.isEmpty ? "artifact" : name) + "." + ext)
    try data.write(to: file)
    return file
  }
}
