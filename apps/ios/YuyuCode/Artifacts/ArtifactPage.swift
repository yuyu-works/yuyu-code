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

/// The page's web view as a controller's whole view, since only a controller can add the viewer's bars
/// to the safe area the page is laid out in.
final class ArtifactPageController: UIViewController {
  let page: WKWebView

  init(page: WKWebView) {
    self.page = page
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { nil }

  override func loadView() { view = page }
}

/// A single page filling the screen, live and interactive.
struct ArtifactPage: UIViewControllerRepresentable {
  let configuration: WKWebViewConfiguration
  let origin: String
  let url: URL
  let onBlocked: (URL) -> Void
  let onMount: (WKWebView) -> Void
  let onStopped: (WKWebView) -> Void
  let onMainPage: (WKWebView, URL?) -> Void
  /// How far the page moved down since the last call; up is negative.
  var onColor: ((UIColor) -> Void)?
  var onScroll: ((CGFloat) -> Void)?
  /// The open comments' pins, while the comments show.
  var pins: [CommentPinPlace] = []
  /// The mark the page's elements were served with.
  var mark: () -> String? = { nil }
  /// What the viewer's own bars take at the screen's edges. The page rests clear of it and scrolls
  /// under it.
  var bars = UIEdgeInsets.zero

  func makeCoordinator() -> ArtifactWebGuard { ArtifactWebGuard(origin: origin) }

  func makeUIViewController(context: Context) -> ArtifactPageController {
    let view = ArtifactWeb.webView(configuration, guard: context.coordinator)
    // The app's ground until the page draws, so a dark viewer does not flash white while it loads.
    view.isOpaque = false
    view.backgroundColor = UIColor(Palette.app)
    let guardian = context.coordinator
    if #available(iOS 26.0, *) { view.scrollView.topEdgeEffect.style = .soft }
    guardian.coloring = view.observe(\.underPageBackgroundColor) { [weak guardian] view, _ in
      MainActor.assumeIsolated {
        if let color = view.underPageBackgroundColor { guardian?.onColor?(color) }
      }
    }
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
    return ArtifactPageController(page: view)
  }

  static func dismantleUIViewController(_ controller: ArtifactPageController, coordinator: ArtifactWebGuard) {
    coordinator.retire(controller.page)
  }

  func updateUIViewController(_ controller: ArtifactPageController, context: Context) {
    guard !context.coordinator.requests.invalidated else { return }
    context.coordinator.onBlocked = onBlocked
    context.coordinator.onColor = onColor
    context.coordinator.onMainPage = onMainPage
    context.coordinator.onScroll = onScroll
    context.coordinator.pinMark = mark
    if controller.additionalSafeAreaInsets != bars { controller.additionalSafeAreaInsets = bars }
    let view = controller.page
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
