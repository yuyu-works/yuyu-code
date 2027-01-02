import YuyuKit
import SwiftUI
import UIKit
import WebKit

enum InboxCopy {
  /// The title of the request shown during the pause between cards.
  @MainActor
  static func blockingTitle(for item: NeedItem, asks: PendingAsks, view: TaskView?) -> String {
    if case .task(let task) = item.kind {
      return task.title
    }
    if let suggestion = item.suggestion(asks) {
      return suggestion.title ?? suggestion.task
    }
    guard let ask = item.ask(asks) else {
      return item.title
    }
    switch ask {
    case .permission(let tool):
      if tool.toolKind == .execute {
        let subject = AskedSubject(tool, folder: item.folder)
        return subject.line
      }
      return tool.askedLine(folder: item.folder)
    case .botWorkUnshownEdit(let e):
      return e.syntheticToolEntry.askedLine(folder: item.folder)
    case .decision(let entry):
      return entry.title.isEmpty ? String(localized: "Decision") : entry.title
    case .questions(let tool):
      return tool.permission?.questions?.first?.question ?? tool.question ?? tool.displayTitle
    case .plan(let tool):
      return InboxRequestFormatter.planTitle(markdown: tool.permission?.plan?.markdown)
        ?? String(localized: "Plan ready")
    case .mcpAsk(let tool):
      return tool.title.isEmpty ? item.title : tool.displayTitle
    case .publish(let e):
      switch e.action {
      case .unlist: return String(localized: "Unlist \(e.item.name)")
      case .delete: return String(localized: "Delete \(e.item.name)")
      case .publish, .other: return String(localized: "Publish \(e.item.name)")
      }
    case .fileAccess(let e):
      return e.shortSummary
    case .report(let e):
      return e.title
    case .genui(let e):
      return e.title
    case .botChange(let e):
      return e.bot.name
    case .botTargetAccess(let e):
      if e.unregisterProjectOnly { return BotTargetAccessCopy.placeLine(for: e) }
      if let handoff = e.handoff { return BotTargetAccessCopy.handoffBotLabel(handoff) }
      return e.requestedProjectName ?? e.hostName
    case .botSshAccess(let e):
      return e.alias.isEmpty ? e.endpoint : e.alias
    case .sshExec(let e):
      let subject = AskedSubject(command: e.command)
      return subject.line
    case .routineChange(let e):
      return e.routine.name
    default:
      return item.title
    }
  }
}

/// Shared image cache for `AgentInboxOptionPreview` session blobs.
private final class InboxPreviewImageCache: @unchecked Sendable {
  static let shared = InboxPreviewImageCache()
  private let cache: NSCache<NSString, UIImage> = {
    let c = NSCache<NSString, UIImage>()
    c.countLimit = 48
    c.totalCostLimit = 16 * 1024 * 1024
    return c
  }()

  func image(for key: String) -> UIImage? { cache.object(forKey: key as NSString) }
  func store(_ image: UIImage, for key: String) {
    let cost = image.cgImage.map { $0.bytesPerRow * $0.height }
      ?? Int(image.size.width * image.size.height * image.scale * image.scale * 4)
    cache.setObject(image, forKey: key as NSString, cost: max(1, cost))
  }
}

/// Renders one `AgentInboxOptionPreview` (session blob image, artifact thumbnail, or sandboxed HTML),
/// using `sessions.blob({ sessionId, hash })` identically to `DecisionPreviewView`.
struct InboxOptionPreviewView: View {
  let option: AgentInboxOption
  let sessionId: String
  let host: HostModel?
  // Max column width 640 pt - 40 pt outer padding = 600 pt; 2 cols (10 pt gap) = 295 pt - 16 pt card padding = 279 pt.
  var targetSize: CGSize = CGSize(width: 280, height: 86)

  @Environment(\.displayScale) private var displayScale
  @State private var image: UIImage?
  @State private var artifact: ArtifactSummary?
  @State private var loadedHTML: String?
  @State private var loading = false
  @State private var loadToken = 0

  private var pixelBounds: (width: Int, height: Int) {
    (
      max(1, Int((targetSize.width * displayScale).rounded(.up))),
      max(1, Int((targetSize.height * displayScale).rounded(.up)))
    )
  }

  private var blobHash: String? { option.preview?.preferredImageBlob }
  private var artifactId: String? {
    option.preview?.kind == .artifact ? option.preview?.artifactId : nil
  }
  private var htmlBlobHash: String? {
    option.preview?.kind == .html ? option.preview?.htmlBlob : nil
  }
  private var directHTML: String? {
    option.preview?.kind == .html ? option.preview?.html : nil
  }

  var body: some View {
    ZStack {
      Palette.subtle
      if let image {
        Image(uiImage: image)
          .resizable()
          .scaledToFit()
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if let artifact, let host {
        ArtifactThumbnail(host: host, artifact: artifact)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if let html = directHTML ?? loadedHTML {
        InboxHTMLSnippetView(html: html)
          .allowsHitTesting(false)
      } else if loading {
        ProgressView().controlSize(.small)
      } else {
        Text(verbatim: option.title)
          .font(Typography.scaled(16, .semibold, relativeTo: .headline))
          .foregroundStyle(Palette.primaryInk)
          .lineLimit(2)
          .multilineTextAlignment(.center)
          .padding(8)
      }
    }
    .clipped()
    .task(id: "\(host?.id ?? ""):\(sessionId):\(blobHash ?? ""):\(artifactId ?? ""):\(htmlBlobHash ?? ""):\(pixelBounds.width)x\(pixelBounds.height)") {
      await loadPreview()
    }
  }

  private func loadPreview() async {
    loadToken += 1
    let token = loadToken
    loading = false
    guard let host, host.state.isConnected else { return }
    if let blobHash {
      let fitSize = targetSize
      let scale = displayScale
      let bounds = pixelBounds
      let cacheKey = "\(host.id):\(sessionId):\(blobHash):\(bounds.width)x\(bounds.height)"
      if let cached = InboxPreviewImageCache.shared.image(for: cacheKey) {
        image = cached
        return
      }
      loading = true
      defer { if loadToken == token { loading = false } }
      if let loaded = try? await host.client.blob(sessionId, hash: blobHash) {
        guard !Task.isCancelled, loadToken == token else { return }
        let bytes = loaded.bytes
        let decoded = await Task.detached(priority: .userInitiated) {
          MediaLoading.downsampled(bytes, fitting: fitSize, scale: scale)
        }.value
        guard !Task.isCancelled, loadToken == token else { return }
        if let decoded {
          InboxPreviewImageCache.shared.store(decoded, for: cacheKey)
          image = decoded
        }
      }
      return
    }
    if let artifactId {
      loading = true
      defer { if loadToken == token { loading = false } }
      if let list = try? await host.client.artifacts(), !Task.isCancelled, loadToken == token {
        artifact = list.first { $0.id == artifactId }
      }
      return
    }
    if let htmlBlobHash, directHTML == nil {
      loading = true
      defer { if loadToken == token { loading = false } }
      if let loaded = try? await host.client.blob(sessionId, hash: htmlBlobHash),
        !Task.isCancelled, loadToken == token,
        let text = String(data: loaded.bytes, encoding: .utf8)
      {
        loadedHTML = text
      }
    }
  }
}

/// Non-interactive sandboxed HTML preview for `html` option previews.
private struct InboxHTMLSnippetView: UIViewRepresentable {
  let html: String

  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.defaultWebpagePreferences.allowsContentJavaScript = false
    let view = WKWebView(frame: .zero, configuration: config)
    view.isOpaque = false
    view.backgroundColor = .clear
    view.scrollView.isScrollEnabled = false
    view.isUserInteractionEnabled = false
    return view
  }

  func updateUIView(_ view: WKWebView, context: Context) {
    let wrapped = """
      <!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>html,body{margin:0;padding:6px;background:transparent;font-family:-apple-system,sans-serif;overflow:hidden;display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box;}</style>
      </head><body>\(html)</body></html>
      """
    view.loadHTMLString(wrapped, baseURL: nil)
  }
}
