import Observation
import SwiftUI
import WebKit
import YuyuKit

/// Capture identity at the tap. The retry uses the same client, version, title and RPC scope.
struct ArtifactExportRequest {
  let host: HostModel
  let id: String
  let version: Int
  let title: String
  let kind: ArtifactKind
  let path: String
  var only: CanvasPage?
  private let otherHost: String?
  private let scope: PersonalAgentHelpers.DeliverableRPCScope

  init(
    host: HostModel, id: String, version: Int, title: String, kind: ArtifactKind,
    sourceHostId: String? = nil, sessionId: String? = nil, path: String = ArtifactPaths.entry
  ) {
    self.host = host
    self.id = id
    self.version = version
    self.title = title
    self.kind = kind
    self.path = path
    otherHost = PersonalAgentHelpers.normalizedDeliverableSourceHostId(sourceHostId, localHostId: host.id)
    scope = PersonalAgentHelpers.deliverableRPCScope(
      supportsPersonalAgent: host.supportsPersonalAgent, sourceHostId: sourceHostId,
      sessionId: sessionId, localHostId: host.id)
  }

  var reachable: Bool {
    guard host.state.isConnected, scope.sessionId == nil || host.supportsPersonalAgent else { return false }
    guard let otherHost else { return true }
    guard scope.hostId == otherHost, scope.sessionId != nil else { return false }
    return host.botTargets.first { $0.hostId == otherHost }?.online
      ?? host.app?.host(otherHost)?.state.isConnected ?? true
  }

  var canPrint: Bool { reachable && (otherHost == nil || kind.exportRoute(for: .pdf) == .localWebViewPdf) }

  func file(
    _ context: ArtifactShareContext, format: ArtifactExportFormat = .pdf, preview: Bool = false
  ) async throws -> ArtifactShareFile {
    try Task.checkCancellation()
    guard reachable, version > 0, let route = kind.exportRoute(for: format) else { throw ArtifactFiles.failure }
    let pdf: ArtifactPDFDocument
    switch route {
    case .hostExport:
      let file = try await host.client.exportTypedArtifact(
        id, version: version, kind: kind, format: format, title: title,
        hostId: scope.hostId, sessionId: scope.sessionId)
      return try await ArtifactShareFile.write(file.data, title: file.title, ext: file.fileExtension)
    case .hostPrintPdf:
      guard canPrint else { throw ArtifactFiles.failure }
      context.progress(.generating)
      pdf = try await host.client.checkedArtifactPDF(id, version: version, hostId: otherHost) {
        context.progress(.checking)
      }
    case .localWebViewPdf:
      pdf = try await ArtifactPDF(
        client: host.client, id: id, version: version, hostId: scope.hostId, sessionId: scope.sessionId
      ).document(in: context.window, path: path, only: only, progress: context.progress)
    }
    try Task.checkCancellation()
    guard reachable else { throw ArtifactFiles.failure }
    if preview {
      let caption =
        pdf.pageCount == 1
        ? String(localized: "PDF preview · 1 page", table: "Yuyu")
        : String(localized: "PDF preview · \(pdf.pageCount) pages", table: "Yuyu")
      let card = try await pdf.card(title: title, caption: caption)
      return try await ArtifactShareFile.write(card, title: title, ext: "png", thumbnail: card)
    }
    return try await ArtifactShareFile.write(pdf.data, title: title, ext: "pdf", thumbnail: pdf.thumbnail)
  }
}

@MainActor struct ArtifactShareContext {
  let window: UIWindow
  let progress: @MainActor (ArtifactExportPhase) -> Void
}

@Observable final class ArtifactSharing {
  private let job = ArtifactExportJob()
  private(set) var phase: ArtifactExportPhase?
  private(set) var failure: String?
  @ObservationIgnored fileprivate weak var anchor: UIViewController?
  @ObservationIgnored private var retry: (() -> Void)?
  @ObservationIgnored private var navigation: NSKeyValueObservation?
  private var activity: (sheet: UIActivityViewController, files: [ArtifactShareFile], timeout: Task<Void, Never>)?

  var busy: Bool { phase != nil || activity != nil }

  func updateSource(version: Int?, path: String?) {
    if job.updateSource(version: version, path: path) { invalidatePendingShare() }
  }

  // Same-document navigation can change the URL without starting a new provisional load.
  func observeNavigation(in page: WKWebView?) {
    navigation = page?.observe(\.url, options: [.old, .new]) { [weak self] _, change in
      guard change.oldValue != change.newValue else { return }
      MainActor.assumeIsolated { self?.invalidatePendingShare() }
    }
  }

  private func invalidatePendingShare() {
    // An attached activity may itself have covered the viewer. It owns the files until completion.
    guard busy || failure != nil, activity?.sheet.presentingViewController == nil else { return }
    cancel()
  }

  func export(_ request: ArtifactExportRequest, format: ArtifactExportFormat = .pdf, preview: Bool = false) {
    start(available: { request.reachable }) { context in
      [try await request.file(context, format: format, preview: preview)]
    }
  }

  func start(
    available: @escaping @MainActor () -> Bool,
    prepare: @escaping @MainActor (ArtifactShareContext) async throws -> [ArtifactShareFile]
  ) {
    guard !busy else { return }
    failure = nil
    phase = .preparing
    retry = { [weak self] in self?.start(available: available, prepare: prepare) }
    job.start { [weak self] in
      guard let self, let window = self.anchor?.viewIfLoaded?.window, available() else { throw ArtifactFiles.failure }
      await Task.yield()
      try Task.checkCancellation()
      let context = ArtifactShareContext(window: window) { [weak self] next in
        if !Task.isCancelled { self?.phase = next }
      }
      let files = try await prepare(context)
      try Task.checkCancellation()
      guard !files.isEmpty else { throw ArtifactFiles.failure }
      // Context menus can still be dismissing, especially when the file came from cache.
      let deadline = ContinuousClock.now + .seconds(3)
      repeat {
        await Task.yield()
        try Task.checkCancellation()
        guard self.anchor?.viewIfLoaded?.window === window, available() else { throw ArtifactFiles.failure }
        if self.presenter != nil { return files }
        try await Task.sleep(for: .milliseconds(50))
      } while ContinuousClock.now < deadline
      throw ArtifactFiles.failure
    } complete: { [weak self] result in
      guard let self else { return }
      phase = nil
      switch result {
      case .success(let files):
        guard available(), let presenter else { return fail() }
        present(files, from: presenter)
      case .failure(let error):
        if error is CancellationError {
          cancel()
        } else if (error as? HostRequestError)?.code == "export_failed" {
          fail()
        } else {
          failure = FailureWords.of(error)
        }
      }
    }
  }

  private var presenter: UIViewController? {
    guard var owner = anchor, let window = owner.viewIfLoaded?.window, window.isKeyWindow,
      window.windowScene?.activationState == .foregroundActive
    else { return nil }
    while let parent = owner.parent { owner = parent }
    guard owner.presentedViewController == nil, owner.transitionCoordinator == nil,
      !owner.isBeingDismissed, !owner.isBeingPresented, owner.viewIfLoaded?.window === window
    else { return nil }
    return owner
  }

  private func present(_ files: [ArtifactShareFile], from owner: UIViewController) {
    let items: [Any] = files.map { file -> Any in
      if file.thumbnail != nil { return ArtifactActivityItem(file) }
      return file.url
    }
    let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
    if let popover = sheet.popoverPresentationController {
      let bounds = owner.view.bounds
      popover.sourceView = owner.view
      popover.sourceRect = CGRect(x: bounds.midX, y: bounds.maxY - 44, width: 1, height: 1)
    }
    // UIKit can defer attaching the sheet while it loads activities. A rejected presentation
    // has no completion callback, so only time out a sheet that is still unattached.
    let timeout = Task { @MainActor [weak self, weak sheet, weak owner] in
      do { try await Task.sleep(for: .seconds(10)) } catch { return }
      guard !Task.isCancelled, let self, let sheet, self.activity?.sheet === sheet,
        sheet.presentingViewController == nil, owner?.presentedViewController !== sheet
      else { return }
      activity = nil
      fail()
    }
    sheet.completionWithItemsHandler = { @Sendable [weak self, weak sheet] _, completed, _, error in
      timeout.cancel()
      ArtifactShareFile.retainAfterHandoff(files)
      let failed = error != nil
      Task { @MainActor [weak self, weak sheet] in
        guard let self, let sheet, self.activity?.sheet === sheet else { return }
        activity = nil
        if failed {
          failure = String(localized: "The receiving app couldn’t accept the file.", table: "Yuyu")
        } else {
          retry = nil
          if completed { UINotificationFeedbackGenerator().notificationOccurred(.success) }
        }
      }
    }
    activity = (sheet, files, timeout)
    owner.present(sheet, animated: !UIAccessibility.isReduceMotionEnabled) { [weak self, weak sheet] in
      timeout.cancel()
      // A cancelled or expired request can still finish presenting after a retry.
      if let self, let sheet, self.activity?.sheet !== sheet { sheet.dismiss(animated: false) }
    }
  }

  private func fail() {
    failure = String(localized: "Couldn’t prepare file for sharing", table: "Yuyu")
  }

  func tryAgain() { retry?() }

  func cancel() {
    job.cancel()
    retry = nil
    phase = nil
    failure = nil
    if let activity {
      self.activity = nil
      activity.timeout.cancel()
      ArtifactShareFile.retainAfterHandoff(activity.files)
      activity.sheet.dismiss(animated: false)
    }
  }
}

private struct ArtifactShareAnchor: UIViewControllerRepresentable {
  let share: ArtifactSharing

  func makeUIViewController(context: Context) -> UIViewController {
    let anchor = UIViewController()
    anchor.view.isUserInteractionEnabled = false
    share.anchor = anchor
    return anchor
  }

  func updateUIViewController(_ controller: UIViewController, context: Context) {
    share.anchor = controller
  }
}

private extension ArtifactExportPhase {
  var label: String {
    switch self {
    case .preparing: String(localized: "Preparing files…", table: "Yuyu")
    case .generating: String(localized: "Generating PDF…", table: "Yuyu")
    case .page(let page, let total): String(localized: "Generating page \(page) of \(total)…", table: "Yuyu")
    case .checking: String(localized: "Checking PDF…", table: "Yuyu")
    }
  }
}

private struct ArtifactShareOverlay: ViewModifier {
  let share: ArtifactSharing
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func body(content: Content) -> some View {
    content
      .background(ArtifactShareAnchor(share: share))
      .overlay {
        if let phase = share.phase {
          VStack(spacing: 14) {
            if !reduceMotion { ProgressView().progressViewStyle(.circular).accessibilityHidden(true) }
            Text(verbatim: phase.label).font(.headline).monospacedDigit()
              .onChange(of: phase, initial: true) { _, value in
                UIAccessibility.post(notification: .announcement, argument: value.label)
              }
            Button("Cancel", role: .cancel) { share.cancel() }
              .buttonStyle(.bordered)
          }
          .padding(24)
          .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
          .accessibilityAddTraits(.isModal)
        }
      }
      .alert(
        "Something went wrong",
        isPresented: Binding(get: { share.failure != nil }, set: { _ in })
      ) {
        Button("Retry") { share.tryAgain() }
        Button("Cancel", role: .cancel) { share.cancel() }
      } message: {
        Text(verbatim: share.failure ?? "")
      }
      .onDisappear {
        // A full-screen activity can itself cover this view. Its completion owns the handed-off files.
        if share.phase != nil || share.failure != nil { share.cancel() }
      }
  }
}

extension View {
  func artifactSharing(_ share: ArtifactSharing) -> some View {
    modifier(ArtifactShareOverlay(share: share))
  }
}
