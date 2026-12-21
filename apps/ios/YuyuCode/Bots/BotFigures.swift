import SwiftUI
import UIKit
import YuyuKit

/// The Bot avatar figures as the desktop app draws them at rest, which `tools/yuyu/bot-figures.mjs`
/// compiles from its components into fills, strokes and felt on the desktop's grid. A color names
/// the part of the palette it takes, so one figure serves every palette; the plush set's felt is a
/// pair of images, a mask the body color shows through and the light and shade laid over it.
nonisolated enum BotFigures {
  /// What a figure shows the Bot doing, as the desktop names it.
  nonisolated enum State: String, Sendable {
    case idle, working, needs, paused, done, unread
  }

  /// One figure: the square of the grid its tile shows and its layers.
  nonisolated struct Figure: Sendable {
    let key: String
    let view: CGRect
    /// The opacity of the figure itself when paused, without what floats beside it.
    let fade: Double?
    let body: [[Op]]
    let beside: [[Op]]
  }

  /// Up to 30 points the desktop draws only the face, without outfits.
  static func isCompact(_ size: CGFloat) -> Bool { size <= 30 }

  /// The figure for a preset, falling back to the geometric monster when a set lacks one.
  static func figure(
    set: BotAvatarSet, preset: BotAvatarPreset, state: State, outfit: BotAvatarOutfit, size: CGFloat
  ) -> Figure? {
    guard let library else { return nil }
    let compact = isCompact(size) ? "s" : "l"
    let worn = set == .geo && !isCompact(size) ? outfit : BotAvatarOutfit.none
    let animal = preset.resolvedAnimal.rawValue
    let keys = [
      "\(set.rawValue)/\(animal)/\(state.rawValue)/\(worn.rawValue)/\(compact)",
      "geo/\(animal)/\(state.rawValue)/none/\(compact)",
      "geo/fox/idle/none/\(compact)",
    ]
    for key in keys {
      if let figure = library.figures[key] { return figure }
    }
    return nil
  }

  static let library: Library? = Library.load()

  nonisolated final class Library: Sendable {
    let paths: [Path]
    let palettes: [String: [String: UInt32]]
    let figures: [String: Figure]

    private init(file: File) {
      paths = file.paths.map(BotFigures.path(from:))
      palettes = file.palettes.mapValues { $0.mapValues(BotFigures.hex) }
      var figures: [String: Figure] = [:]
      for (key, entry) in file.figures where entry.v.count == 3 {
        let layer = { (index: Int) in index < file.layers.count ? file.layers[index] : [] }
        figures[key] = Figure(
          key: key,
          view: CGRect(x: entry.v[0], y: entry.v[1], width: entry.v[2], height: entry.v[2]),
          fade: entry.fade,
          body: entry.fig.map(layer),
          beside: entry.over.map(layer))
      }
      self.figures = figures
    }

    static func load() -> Library? {
      guard let url = Bundle.main.url(forResource: "BotFigures", withExtension: "json"),
        let data = try? Data(contentsOf: url),
        let file = try? JSONDecoder().decode(File.self, from: data),
        file.version == 1
      else { return nil }
      return Library(file: file)
    }
  }

  nonisolated struct File: Decodable {
    let version: Int
    let palettes: [String: [String: String]]
    let paths: [String]
    let layers: [[Op]]
    let figures: [String: Entry]

    nonisolated struct Entry: Decodable {
      let v: [Double]
      let fade: Double?
      let fig: [Int]
      let over: [Int]
    }
  }

  /// A color: fixed, or a part of the palette scaled by `weight` with `rest` added.
  nonisolated enum Tone: Decodable, Sendable {
    case fixed(UInt32)
    case role(String, weight: Double, rest: UInt32)

    init(from decoder: any Decoder) throws {
      if let hex = try? decoder.singleValueContainer().decode(String.self) {
        self = .fixed(BotFigures.hex(hex))
        return
      }
      var parts = try decoder.unkeyedContainer()
      let role = try parts.decode(String.self)
      let weight = try parts.decode(Double.self)
      let rest = try parts.decode(String.self)
      self = .role(role, weight: weight, rest: BotFigures.hex(rest))
    }
  }

  nonisolated struct Stop: Decodable, Sendable {
    let offset: Double
    let tone: Tone
    let opacity: Double

    init(from decoder: any Decoder) throws {
      var parts = try decoder.unkeyedContainer()
      offset = try parts.decode(Double.self)
      tone = try parts.decode(Tone.self)
      opacity = try parts.decode(Double.self)
    }
  }

  /// A vertical or slanted gradient over a shape's box, its ends as fractions of the box.
  nonisolated struct Shade: Decodable, Sendable {
    let box: [Double]
    let to: [Double]
    let stops: [Stop]
  }

  /// One drawing step: a fill (`f` or `g`), a stroke (`s`), or the felt (`img`), each inside the
  /// clips `c` lists.
  nonisolated struct Op: Decodable, Sendable {
    let d: Int?
    let f: Tone?
    let g: Shade?
    let s: Tone?
    let w: Double?
    let a: Double?
    let eo: Int?
    let cap: String?
    let join: String?
    let dash: [Double]?
    let c: [[Int]]?
    let img: String?
    let r: [Double]?
    let m: [Double]?
  }

  static func hex(_ text: String) -> UInt32 {
    UInt32(text.dropFirst(), radix: 16) ?? 0
  }

  /// Reads the absolute M, L, C and Z the exporter writes.
  static func path(from text: String) -> Path {
    var path = Path()
    var numbers: [CGFloat] = []
    var command: UInt8 = 0
    var value = 0.0
    var divisor = 1.0
    var fraction = false
    var negative = false
    var inNumber = false
    func start(negative sign: Bool) {
      inNumber = true
      value = 0
      divisor = 1
      fraction = false
      negative = sign
    }
    func end() {
      if inNumber { numbers.append(CGFloat(negative ? -value : value)) }
      inNumber = false
    }
    func flush() {
      switch command {
      case UInt8(ascii: "M") where numbers.count >= 2:
        path.move(to: CGPoint(x: numbers[0], y: numbers[1]))
      case UInt8(ascii: "L") where numbers.count >= 2:
        path.addLine(to: CGPoint(x: numbers[0], y: numbers[1]))
      case UInt8(ascii: "C") where numbers.count >= 6:
        path.addCurve(
          to: CGPoint(x: numbers[4], y: numbers[5]),
          control1: CGPoint(x: numbers[0], y: numbers[1]),
          control2: CGPoint(x: numbers[2], y: numbers[3]))
      case UInt8(ascii: "Z"):
        path.closeSubpath()
      default:
        break
      }
      numbers.removeAll(keepingCapacity: true)
    }
    for byte in text.utf8 {
      switch byte {
      case UInt8(ascii: "0")...UInt8(ascii: "9"):
        if !inNumber { start(negative: false) }
        let digit = Double(byte - UInt8(ascii: "0"))
        if fraction {
          divisor *= 10
          value += digit / divisor
        } else {
          value = value * 10 + digit
        }
      case UInt8(ascii: "."):
        if !inNumber { start(negative: false) }
        fraction = true
      case UInt8(ascii: "-"):
        end()
        start(negative: true)
      default:
        end()
        if byte != UInt8(ascii: " ") {
          flush()
          command = byte
        }
      }
    }
    end()
    flush()
    return path
  }
}

/// Draws a figure's layers. The palette's colors fill in the parts each color names; the theme's
/// tertiary text takes the part named `text`.
nonisolated struct BotFigurePainter {
  let library: BotFigures.Library
  let palette: BotAvatarPalette
  let preset: BotAvatarPreset
  let text: Color

  func draw(_ layers: [[BotFigures.Op]], in context: GraphicsContext) {
    for layer in layers {
      for op in layer { draw(op, in: context) }
    }
  }

  private func draw(_ op: BotFigures.Op, in context: GraphicsContext) {
    var context = context
    for clip in op.c ?? [] {
      guard let index = clip.first, index < library.paths.count else { continue }
      context.clip(to: library.paths[index], style: FillStyle(eoFill: clip.count > 1))
    }
    if let alpha = op.a { context.opacity *= alpha }
    if let kind = op.img {
      felt(kind, op, in: context)
      return
    }
    guard let index = op.d, index < library.paths.count else { return }
    let path = library.paths[index]
    if let tone = op.s {
      let style = StrokeStyle(
        lineWidth: op.w ?? 1,
        lineCap: op.cap == "round" ? .round : .butt,
        lineJoin: op.join == "round" ? .round : .miter,
        dash: (op.dash ?? []).map { CGFloat($0) })
      context.stroke(path, with: .color(color(tone, in: context)), style: style)
    } else if let shade = op.g, shade.box.count == 4, shade.to.count == 4 {
      let box = shade.box
      let point = { (x: Double, y: Double) in CGPoint(x: box[0] + x * box[2], y: box[1] + y * box[3]) }
      let gradient = Gradient(
        stops: shade.stops.map {
          .init(color: color($0.tone, in: context).opacity($0.opacity), location: $0.offset)
        })
      context.fill(
        path,
        with: .linearGradient(
          gradient, startPoint: point(shade.to[0], shade.to[1]), endPoint: point(shade.to[2], shade.to[3])),
        style: FillStyle(eoFill: op.eo != nil))
    } else if let tone = op.f {
      context.fill(path, with: .color(color(tone, in: context)), style: FillStyle(eoFill: op.eo != nil))
    }
  }

  /// The dye shows the body color through its mask; the shade lies over it as it is.
  private func felt(_ kind: String, _ op: BotFigures.Op, in context: GraphicsContext) {
    guard let r = op.r, r.count == 4,
      let image = UIImage(named: "bot-felt-\(preset.resolvedAnimal.rawValue)-\(kind)")
    else { return }
    var context = context
    if let m = op.m, m.count == 6 {
      context.concatenate(CGAffineTransform(a: m[0], b: m[1], c: m[2], d: m[3], tx: m[4], ty: m[5]))
    }
    let rect = CGRect(x: r[0], y: r[1], width: r[2], height: r[3])
    let picture = context.resolve(Image(uiImage: image))
    guard kind == "dye", let tint = op.f else {
      context.draw(picture, in: rect)
      return
    }
    let dyed = color(tint, in: context)
    context.drawLayer { layer in
      layer.clipToLayer { mask in mask.draw(picture, in: rect) }
      layer.fill(Path(rect), with: .color(dyed))
    }
  }

  private func color(_ tone: BotFigures.Tone, in context: GraphicsContext) -> Color {
    switch tone {
    case .fixed(let hex):
      return Self.rgb(hex)
    case .role("text", let weight, let rest) where weight == 1 && rest == 0:
      return text
    case .role(let role, let weight, let rest):
      let part: (Double, Double, Double)
      if role == "text" {
        // A resolved color's parts are linear; the mix is on the sRGB values the desktop mixes.
        let resolved = text.resolve(in: context.environment)
        let encoded = { (linear: Float) -> Double in
          let value = Double(linear)
          return (value <= 0.0031308 ? 12.92 * value : 1.055 * pow(value, 1 / 2.4) - 0.055) * 255
        }
        part = (encoded(resolved.red), encoded(resolved.green), encoded(resolved.blue))
      } else {
        let hex = library.palettes[palette.rawValue]?[role] ?? 0
        part = (Double(hex >> 16 & 0xFF), Double(hex >> 8 & 0xFF), Double(hex & 0xFF))
      }
      let mix = { (value: Double, shift: UInt32) in
        min(255, max(0, value * weight + Double(rest >> shift & 0xFF))) / 255
      }
      return Color(.sRGB, red: mix(part.0, 16), green: mix(part.1, 8), blue: mix(part.2, 0))
    }
  }

  private static func rgb(_ hex: UInt32) -> Color {
    Color(
      .sRGB, red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255,
      blue: Double(hex & 0xFF) / 255)
  }
}
