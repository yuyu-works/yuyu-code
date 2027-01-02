import SwiftUI
import UIKit
import YuyuKit

/// The Bot avatar figures as the desktop app draws them at rest, which `tools/yuyu/bot-figures.mjs`
/// compiles from its components into fills, strokes and felt on the desktop's grid. A color names
/// the part of the palette it takes, so one figure serves every palette; the plush set's felt is a
/// pair of images, a mask the body color shows through and the light and shade laid over it.
nonisolated enum BotFigures {
  /// What a figure shows the Bot doing, as the desktop names it.
  typealias State = BotFigureState

  /// Resolves the base figure state to look up when a temporary reaction `mood` overrides the face.
  static func figureState(for state: BotFigureState, mood: BotFigureMood?, set: BotAvatarSet) -> BotFigureState {
    switch mood {
    case nil: state
    case .surprised: .needs
    case .happy: set == .geo ? .done : .idle
    case .dizzy: .idle
    }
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

  /// Triggers `library` decoding off the main thread at launch; any synchronous caller on the
  /// main thread still blocks on `swift_once` until ready and never renders an empty frame.
  static func prewarm() {
    Task.detached(priority: .userInitiated) {
      _ = BotFigures.library
    }
  }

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

/// Eye and mood expression overrides applied while painting a preset Bot figure.
nonisolated struct BotFigureFaceExpression: Equatable, Sendable {
  var mood: BotFigureMood? = nil
  var gazeX: Double = 0
  var gazeY: Double = 0
  var eyeScaleY: Double = 1

  static let neutral = Self()
}

/// Static 512-grid face geometry for eye blink anchors, gaze travel, dizzy spirals, wavy mouths,
/// and plush happy arcs, matching desktop `monsters.json` and `rig.ts`.
nonisolated enum BotFigureFaceRig {
  struct Eye: Sendable {
    let x: Double
    let y: Double
    let radius: Double
  }

  struct Mouth: Sendable {
    let x: Double
    let y: Double
  }

  struct GeoFace: Sendable {
    let eyes: [Eye]
    let mouth: Mouth?
    /// Trailing ops in the idle body layer that draw the preset's resting mouth (and tooth on bat).
    let ownMouthOpCount: Int
  }

  struct PlushFace: Sendable {
    let cx: Double
    let cy: Double
    let gap: Double
  }

  static func geo(for preset: BotAvatarPreset) -> GeoFace {
    switch preset.resolvedAnimal {
    case .fox:
      GeoFace(
        eyes: [Eye(x: 295.5, y: 205, radius: 123)], mouth: Mouth(x: 208.05, y: 353.5), ownMouthOpCount: 1)
    case .penguin:
      GeoFace(
        eyes: [Eye(x: 197, y: 201.5, radius: 50.5), Eye(x: 302.5, y: 201.5, radius: 50.5)],
        mouth: Mouth(x: 245.15, y: 337.25), ownMouthOpCount: 1)
    case .turtle:
      GeoFace(
        eyes: [Eye(x: 200.5, y: 268, radius: 52.5), Eye(x: 316.5, y: 268, radius: 53)],
        mouth: Mouth(x: 257.15, y: 355.65), ownMouthOpCount: 1)
    case .bear:
      GeoFace(
        eyes: [Eye(x: 190.5, y: 217, radius: 60), Eye(x: 320.5, y: 217, radius: 60)],
        mouth: Mouth(x: 254.75, y: 345.8), ownMouthOpCount: 1)
    case .bat:
      GeoFace(
        eyes: [Eye(x: 179, y: 266, radius: 68), Eye(x: 335, y: 266, radius: 68)],
        mouth: Mouth(x: 256.5, y: 386.75), ownMouthOpCount: 2)
    case .lamb:
      GeoFace(
        eyes: [Eye(x: 178.5, y: 321, radius: 73), Eye(x: 336, y: 321, radius: 73)],
        mouth: nil, ownMouthOpCount: 0)
    case .owl:
      GeoFace(
        eyes: [Eye(x: 256, y: 254, radius: 96)],
        mouth: nil, ownMouthOpCount: 0)
    case .snail:
      GeoFace(
        eyes: [Eye(x: 180.5, y: 95, radius: 53.5), Eye(x: 346, y: 113.5, radius: 49.5)],
        mouth: Mouth(x: 249.65, y: 293.65), ownMouthOpCount: 1)
    case .elephant:
      GeoFace(
        eyes: [
          Eye(x: 120, y: 255, radius: 64.5), Eye(x: 257.5, y: 255, radius: 64),
          Eye(x: 393.5, y: 255, radius: 64),
        ],
        mouth: nil, ownMouthOpCount: 0)
    case .rabbit:
      GeoFace(
        eyes: [Eye(x: 182, y: 278, radius: 69.5), Eye(x: 335, y: 276.5, radius: 69)],
        mouth: Mouth(x: 260, y: 376.65), ownMouthOpCount: 1)
    case .lion:
      GeoFace(
        eyes: [Eye(x: 192.5, y: 230.5, radius: 56), Eye(x: 328, y: 230.5, radius: 55)],
        mouth: Mouth(x: 260.05, y: 326.9), ownMouthOpCount: 1)
    case .whale:
      GeoFace(
        eyes: [Eye(x: 185, y: 235.5, radius: 67), Eye(x: 331, y: 254, radius: 67.5)],
        mouth: Mouth(x: 241.35, y: 370.6), ownMouthOpCount: 1)
    case .other:
      GeoFace(
        eyes: [Eye(x: 295.5, y: 205, radius: 123)], mouth: Mouth(x: 208.05, y: 353.5), ownMouthOpCount: 1)
    }
  }

  static func plush(for preset: BotAvatarPreset) -> PlushFace {
    switch preset.resolvedAnimal {
    case .bat: PlushFace(cx: 256, cy: 240, gap: 70)
    case .lamb: PlushFace(cx: 256, cy: 258, gap: 74)
    case .owl: PlushFace(cx: 256, cy: 326, gap: 60)
    case .lion: PlushFace(cx: 256, cy: 262, gap: 70)
    case .penguin: PlushFace(cx: 256, cy: 266, gap: 70)
    case .bear: PlushFace(cx: 266, cy: 290, gap: 68)
    case .turtle: PlushFace(cx: 256, cy: 246, gap: 68)
    case .snail: PlushFace(cx: 256, cy: 334, gap: 64)
    case .rabbit: PlushFace(cx: 256, cy: 254, gap: 72)
    case .fox: PlushFace(cx: 268, cy: 266, gap: 72)
    case .elephant: PlushFace(cx: 256, cy: 266, gap: 62)
    case .whale, .other: PlushFace(cx: 256, cy: 266, gap: 72)
    }
  }
}

/// Draws a figure's layers. The palette's colors fill in the parts each color names; the theme's
/// tertiary text takes the part named `text`.
nonisolated struct BotFigurePainter {
  private static let inkColor = Self.rgb(0x18161D)
  private static let paperColor = Self.rgb(0xFFFCF4)
  private static let lightColor = Self.rgb(0xFFFFFF)
  /// Subtle lower-edge tint matching desktop plush eye white gradient (`7%` ink toward paper).
  private static let shellColor = Self.rgb(0xEFECE5)
  /// How much of a monster's own eyes the desktop draws, matching `EYE` in `geo.tsx`.
  private static let geoEyeScale = 0.76

  let library: BotFigures.Library
  let palette: BotAvatarPalette
  let preset: BotAvatarPreset
  let text: Color

  func draw(_ layers: [[BotFigures.Op]], in context: GraphicsContext) {
    for layer in layers {
      for op in layer { draw(op, in: context) }
    }
  }

  /// Draws the figure body layers with optional reaction mood (dizzy spirals, plush happy arcs),
  /// eye blink squash, and pupil gaze offsets.
  func drawBody(
    _ layers: [[BotFigures.Op]],
    set: BotAvatarSet,
    state: BotFigureState,
    expression: BotFigureFaceExpression,
    in context: GraphicsContext
  ) {
    if expression == .neutral {
      draw(layers, in: context)
      return
    }
    switch set {
    case .geo:
      drawGeoBody(layers, state: state, expression: expression, in: context)
    case .blob:
      drawBlobBody(layers, state: state, expression: expression, in: context)
    }
  }

  private func drawGeoBody(
    _ layers: [[BotFigures.Op]],
    state: BotFigureState,
    expression: BotFigureFaceExpression,
    in context: GraphicsContext
  ) {
    let rig = BotFigureFaceRig.geo(for: preset)
    let isDizzy = expression.mood == .dizzy
    let canAnimateEyes =
      !isDizzy && expression.mood == nil
      && (state == .idle || state == .working || state == .needs || state == .unread)
    let blinkScale = canAnimateEyes ? expression.eyeScaleY : 1.0
    let hasGaze = canAnimateEyes && (abs(expression.gazeX) > 0.001 || abs(expression.gazeY) > 0.001)
    var eyeIndex = 0

    for layer in layers {
      if isDizzy, isGeoBodyLayer(layer) {
        let trim = rig.mouth != nil ? min(rig.ownMouthOpCount, layer.count) : 0
        for op in layer.dropLast(trim) {
          draw(op, in: context)
        }
        if let mouth = rig.mouth {
          drawGeoDizzyMouth(mouth, in: context)
        }
        continue
      }

      if isGeoOpenEyeLayer(layer), eyeIndex < rig.eyes.count {
        let eye = rig.eyes[eyeIndex]
        eyeIndex += 1
        if isDizzy {
          // Keep the clipped eye white, then draw the spiral inside it.
          draw(layer[0], in: context)
          drawGeoDizzySpiral(eye, in: context)
        } else {
          var eyeContext = context
          if abs(blinkScale - 1.0) > 0.001 {
            eyeContext.translateBy(x: eye.x, y: eye.y)
            eyeContext.scaleBy(x: 1, y: blinkScale)
            eyeContext.translateBy(x: -eye.x, y: -eye.y)
          }
          let shift =
            hasGaze
            ? CGSize(
              width: expression.gazeX * eye.radius * 0.28,
              height: expression.gazeY * eye.radius * 0.28)
            : .zero
          for (opIndex, op) in layer.enumerated() {
            if hasGaze && (opIndex == 1 || opIndex == 2) {
              draw(op, postClipOffset: shift, in: eyeContext)
            } else {
              draw(op, in: eyeContext)
            }
          }
        }
        continue
      }

      for op in layer {
        draw(op, in: context)
      }
    }
  }

  private func drawBlobBody(
    _ layers: [[BotFigures.Op]],
    state: BotFigureState,
    expression: BotFigureFaceExpression,
    in context: GraphicsContext
  ) {
    let face = BotFigureFaceRig.plush(for: preset)
    for (index, layer) in layers.enumerated() {
      guard index == 2 else {
        for op in layer { draw(op, in: context) }
        continue
      }
      if expression.mood == .happy {
        drawPlushHappyEyes(face, in: context)
        continue
      }
      if expression.mood == .dizzy {
        drawPlushDizzyEyes(face, in: context)
        continue
      }
      let openEyes = expression.mood == nil && (state == .idle || state == .working || state == .needs)
      var eyeContext = context
      if openEyes && abs(expression.eyeScaleY - 1.0) > 0.001 {
        eyeContext.translateBy(x: face.cx, y: face.cy)
        eyeContext.scaleBy(x: 1, y: expression.eyeScaleY)
        eyeContext.translateBy(x: -face.cx, y: -face.cy)
      }
      let hasGaze = openEyes && (abs(expression.gazeX) > 0.001 || abs(expression.gazeY) > 0.001)
      guard hasGaze else {
        for op in layer { draw(op, in: eyeContext) }
        continue
      }
      if state == .needs && layer.count >= 8 {
        let travel = face.gap * 0.42 * 0.4
        let shift = CGSize(width: expression.gazeX * travel, height: expression.gazeY * travel)
        for (opIndex, op) in layer.enumerated() {
          draw(op, postClipOffset: opIndex >= 4 ? shift : .zero, in: eyeContext)
        }
      } else {
        let travel = face.gap * (state == .working ? 0.08 : 0.13)
        eyeContext.translateBy(x: expression.gazeX * travel, y: expression.gazeY * travel)
        for op in layer { draw(op, in: eyeContext) }
      }
    }
  }

  private func isGeoBodyLayer(_ layer: [BotFigures.Op]) -> Bool {
    guard let first = layer.first, case .role("body", let weight, let rest)? = first.f else { return false }
    return weight == 1 && rest == 0
  }

  private func isGeoOpenEyeLayer(_ layer: [BotFigures.Op]) -> Bool {
    guard layer.count >= 3, layer[0].c != nil,
      case .fixed(0xFFFCF4)? = layer[0].f,
      case .fixed(0x18161D)? = layer[1].f,
      case .fixed(0xFFFCF4)? = layer[2].f
    else { return false }
    return true
  }

  private func drawGeoDizzySpiral(_ eye: BotFigureFaceRig.Eye, in context: GraphicsContext) {
    var path = Path()
    for i in 0...28 {
      let angle = Double(i) * 0.6
      let radius = (eye.radius * Self.geoEyeScale * 0.72 * Double(i)) / 28.0
      let point = CGPoint(x: eye.x + cos(angle) * radius, y: eye.y + sin(angle) * radius)
      if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
    }
    let width = max(9.0, eye.radius * 0.13) * Self.geoEyeScale
    context.stroke(path, with: .color(Self.inkColor), style: StrokeStyle(lineWidth: width, lineCap: .round))
  }

  /// The same small wave on every monster with a mouth, matching `Mouth` in desktop `geo.tsx`.
  private func drawGeoDizzyMouth(_ mouth: BotFigureFaceRig.Mouth, in context: GraphicsContext) {
    let startX = mouth.x - 30
    let y = mouth.y
    var path = Path()
    path.move(to: CGPoint(x: startX, y: y))
    for i in 0..<4 {
      let x0 = startX + Double(i) * 15
      let sign: Double = i.isMultiple(of: 2) ? -1 : 1
      path.addQuadCurve(
        to: CGPoint(x: x0 + 15, y: y),
        control: CGPoint(x: x0 + 7.5, y: y + sign * 10))
    }
    context.stroke(path, with: .color(Self.inkColor), style: StrokeStyle(lineWidth: 12, lineCap: .round))
  }

  private func drawPlushHappyEyes(_ face: BotFigureFaceRig.PlushFace, in context: GraphicsContext) {
    let pillW = face.gap * 0.46
    let arcW = pillW * 1.9
    let strokeW = pillW * 0.62
    let style = StrokeStyle(lineWidth: strokeW, lineCap: .round)
    for x in [face.cx - face.gap / 2, face.cx + face.gap / 2] {
      var arc = Path()
      arc.move(to: CGPoint(x: x - arcW / 2, y: face.cy + arcW * 0.18))
      arc.addQuadCurve(
        to: CGPoint(x: x + arcW / 2, y: face.cy + arcW * 0.18),
        control: CGPoint(x: x, y: face.cy - arcW * 0.62))
      var shadow = context
      shadow.translateBy(x: 0, y: 5)
      shadow.stroke(arc, with: .color(Self.inkColor.opacity(0.16)), style: style)
      context.stroke(arc, with: .color(Self.paperColor), style: style)
    }
  }

  private func drawPlushDizzyEyes(_ face: BotFigureFaceRig.PlushFace, in context: GraphicsContext) {
    let radius = face.gap * 0.46 * 1.1
    let backRadius = radius * 1.08
    let gradient = Gradient(stops: [
      .init(color: Self.lightColor, location: 0),
      .init(color: Self.shellColor, location: 1),
    ])
    for x in [face.cx - face.gap / 2, face.cx + face.gap / 2] {
      let circleRect = CGRect(
        x: x - backRadius, y: face.cy - backRadius, width: backRadius * 2, height: backRadius * 2)
      context.fill(
        Path(ellipseIn: circleRect),
        with: .linearGradient(
          gradient,
          startPoint: CGPoint(x: x, y: circleRect.minY),
          endPoint: CGPoint(x: x, y: circleRect.maxY)))
      var spiral = Path()
      for i in 0...26 {
        let angle = Double(i) * 0.62
        let rr = (radius * Double(i)) / 26.0
        let point = CGPoint(x: x + cos(angle) * rr, y: face.cy + sin(angle) * rr)
        if i == 0 { spiral.move(to: point) } else { spiral.addLine(to: point) }
      }
      context.stroke(
        spiral,
        with: .color(Self.inkColor),
        style: StrokeStyle(lineWidth: radius * 0.2, lineCap: .round))
    }
  }

  private func draw(_ op: BotFigures.Op, postClipOffset: CGSize = .zero, in context: GraphicsContext) {
    var context = context
    for clip in op.c ?? [] {
      guard let index = clip.first, index < library.paths.count else { continue }
      context.clip(to: library.paths[index], style: FillStyle(eoFill: clip.count > 1))
    }
    if postClipOffset != .zero {
      context.translateBy(x: postClipOffset.width, y: postClipOffset.height)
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
