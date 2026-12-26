import SwiftUI
import UIKit
import YuyuKit

/// The share sheet's page, which the extension's Info.plist names as its principal class.
final class ShareViewController: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    let locale = ShownLanguage.syncFromAppGroup()
    let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
    let hosting = UIHostingController(
      rootView: ShareView(items: items) { [weak self] saved in
        self?.close(saved)
      }
      .environment(\.locale, locale)
      .progressViewStyle(.dots))
    addChild(hosting)
    hosting.view.frame = view.bounds
    hosting.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(hosting.view)
    hosting.didMove(toParent: self)
  }

  private func close(_ saved: Bool) {
    if saved {
      extensionContext?.completeRequest(returningItems: nil)
    } else {
      extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
    }
  }
}
