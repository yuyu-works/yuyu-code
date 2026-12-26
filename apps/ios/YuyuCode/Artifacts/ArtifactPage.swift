import SwiftUI
import WebKit
import YuyuKit

extension WKWebView {
  /// Check the actual window at termination, before a canvas removes its stopped view.
  var visibleInArtifactViewer: Bool {
    guard let window, window.windowScene?.activationState == .foregroundActive else { return false }
    var rect = convert(bounds, to: window)
    var ancestor: UIView? = self
    while let view = ancestor {
      guard !view.isHidden, view.alpha > 0 else { return false }
      if view.clipsToBounds { rect = rect.intersection(view.convert(view.bounds, to: window)) }
      ancestor = view.superview
    }
    return !rect.intersection(window.bounds).isEmpty
  }
}

/// A single page filling the screen, live and interactive.
struct ArtifactPage: UIViewRepresentable {
  let configuration: WKWebViewConfiguration
  let origin: String
  let url: URL
  let onBlocked: (URL) -> Void
  let onMount: (WKWebView) -> Void
  let onStopped: (WKWebView) -> Void
  let onMainPage: (WKWebView, URL?) -> Void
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
    onMount(view)
    load(view, guardian)
    return view
  }

  static func dismantleUIView(_ view: WKWebView, coordinator: ArtifactWebGuard) {
    coordinator.retire(view)
  }

  func updateUIView(_ view: WKWebView, context: Context) {
    guard !context.coordinator.requests.invalidated else { return }
    context.coordinator.onBlocked = onBlocked
    context.coordinator.onMainPage = onMainPage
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
    guardian.onMainPage = onMainPage
    guardian.onStopped = { [weak view, onStopped] in
      if let view { onStopped(view) }
    }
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
