import SwiftUI
import YuyuKit

/// Read the HEIC files directly so past scenes do not stay in the named-image cache.
struct SharePicture: View {
  let scene: SharePage.Scene
  @Environment(\.colorScheme) private var scheme
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var current: UIImage?
  @State private var previous: UIImage?
  @State private var visible = true

  private var name: String {
    scene.rawValue + (scheme == .dark && scene != .private ? "-dark" : "")
  }

  var body: some View {
    ZStack {
      if let previous {
        Image(uiImage: previous).resizable()
      }
      if let current {
        Image(uiImage: current).resizable()
          .scaleEffect(visible ? 1 : 1.03)
          .opacity(visible ? 1 : 0)
      }
    }
    .clipped()
    .accessibilityHidden(true)
    .task(id: name) { await load(name) }
  }

  private func load(_ name: String) async {
    previous = nil
    let next = await Task.detached(priority: .userInitiated) { () -> UIImage? in
      guard let path = Bundle.main.path(forResource: name, ofType: "heic"),
        let image = UIImage(contentsOfFile: path)
      else { return nil }
      return image.preparingForDisplay() ?? image
    }.value
    guard !Task.isCancelled, let next else { return }
    previous = still ? nil : current
    current = next
    visible = previous == nil
    guard !visible else { return }
    withAnimation(.easeInOut(duration: 0.45)) {
      visible = true
    } completion: {
      if current === next { previous = nil }
    }
  }
}
