import SwiftUI
import YuyuKit

/// Only the image carries the attribute. The narrow space that follows belongs to the text.
private struct RunningMark: TextAttribute {}

struct InlineRunningMarks {
  let live: Bool
  private(set) var present = false

  mutating func mark(_ mark: ThreadRefMark, spoken: String, points: CGFloat, dark: Bool) -> Text {
    let running = live && mark == .running
    let image = mark.image(points: points, dark: dark, placeholder: running).image
    guard let drawn = image.cgImage else { return Text(verbatim: "") }
    let picture = Image(decorative: drawn, scale: image.scale)
    var icon = Text(picture).baselineOffset(-points * 0.1).accessibilityLabel(Text(verbatim: spoken))
    if running {
      present = true
      icon = icon.customAttribute(RunningMark())
    }
    return Text("\(icon)\u{202F}")
  }

  @ViewBuilder func draw(_ text: Text) -> some View {
    if present {
      text.overlayPreferenceValue(Text.LayoutKey.self) { layouts in
        GeometryReader { proxy in
          ForEach(layouts.indices, id: \.self) { index in
            let item = layouts[index]
            let origin = proxy[item.origin]
            let frames = Self.frames(in: item.layout)
            ForEach(frames.indices, id: \.self) { i in
              let frame = frames[i]
              DotMatrix(size: frame.width)
                .position(x: origin.x + frame.midX, y: origin.y + frame.midY)
            }
          }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
      }
    } else {
      text
    }
  }

  private static func frames(in layout: Text.Layout) -> [CGRect] {
    var frames: [CGRect] = []
    for line in layout {
      for run in line where run[RunningMark.self] != nil {
        frames.append(run.typographicBounds.rect)
      }
    }
    return frames
  }
}
