import SwiftUI
import WebKit
import YuyuKit

/// A single page filling the screen, live and interactive.
struct ArtifactPage: UIViewRepresentable {
  let configuration: WKWebViewConfiguration
  let origin: String
  let url: URL
  let onBlocked: (URL) -> Void
  let onStopped: () -> Void
  /// How far the page moved down since the last call; up is negative.
  var onScroll: ((CGFloat) -> Void)?
  /// The open comments' pins, while the comments show.
  var pins: [CommentPinPlace] = []
  /// The mark the page's elements were served with.
  var mark: () -> String? = { nil }

  func makeCoordinator() -> ArtifactWebGuard { ArtifactWebGuard(origin: origin) }

  func makeUIView(context: Context) -> WKWebView {
    let view = ArtifactWeb.webView(configuration, guard: context.coordinator)
    // The app's ground until the page draws, so a dark viewer does not flash white while it loads.
    view.isOpaque = false
    view.backgroundColor = UIColor(Palette.app)
    let guardian = context.coordinator
    var last: CGFloat = 0
    guardian.scrolling = view.scrollView.observe(\.contentOffset, options: [.new]) { [weak guardian] scrollView, _ in
      let y = scrollView.contentOffset.y
      // Rubber-banding past either end is not a scroll.
      guard y >= 0, y <= scrollView.contentSize.height - scrollView.bounds.height else { return }
      let delta = y - last
      last = y
      MainActor.assumeIsolated { guardian?.onScroll?(delta) }
    }
    load(view, guardian)
    return view
  }

  static func dismantleUIView(_ view: WKWebView, coordinator: ArtifactWebGuard) {
    coordinator.retire(view)
  }

  func updateUIView(_ view: WKWebView, context: Context) {
    guard !context.coordinator.requests.invalidated else { return }
    context.coordinator.onBlocked = onBlocked
    context.coordinator.onStopped = onStopped
    context.coordinator.onScroll = onScroll
    context.coordinator.pinMark = mark
    if context.coordinator.home != url { load(view, context.coordinator) }
    let style: UIUserInterfaceStyle = context.environment.colorScheme == .dark ? .dark : .light
    if context.coordinator.pins != pins || context.coordinator.pinStyle != style {
      context.coordinator.pins = pins
      context.coordinator.pinStyle = style
      context.coordinator.showPins(view)
    }
  }

  private func load(_ view: WKWebView, _ guardian: ArtifactWebGuard) {
    guardian.home = url
    guardian.onBlocked = onBlocked
    guardian.onStopped = onStopped
    // Once loaded, the page's own ground runs under the glass bar instead of white, and the pins
    // come back on the page's new document.
    guardian.onLoaded = { [weak view, weak guardian] in
      guard let view else { return }
      view.isOpaque = true
      guardian?.showPins(view)
    }
    view.load(URLRequest(url: url))
  }
}
