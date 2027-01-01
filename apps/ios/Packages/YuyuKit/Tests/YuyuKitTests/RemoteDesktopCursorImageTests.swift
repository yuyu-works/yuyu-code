import Foundation
import Testing
import zlib

@testable import YuyuKit

/// The samples Android's RemoteDesktopCursorImageTest and HarmonyOS's rd-cursor-image.test check too.
enum CursorSample {
  static let id = "1234567890abcdef"
  static let end = chunk("IEND")
  static let png = encoded([header(8, 8), pixels(8, 8), end])

  static func chunk(_ tag: String, _ body: [UInt8] = [], broken: Bool = false) -> [UInt8] {
    let content = Array(tag.utf8) + body
    let sum = UInt32(crc32(0, content, uInt(content.count)))
    return bytes(body.count) + content + bytes(Int(broken ? sum ^ 1 : sum))
  }

  static func header(_ width: Int, _ height: Int, broken: Bool = false) -> [UInt8] {
    chunk("IHDR", bytes(width) + bytes(height) + [8, 6, 0, 0, 0], broken: broken)
  }

  static func pixels(_ width: Int, _ height: Int, broken: Bool = false) -> [UInt8] {
    let raw = [UInt8](repeating: 0, count: height * (1 + width * 4))
    var size = compressBound(uLong(raw.count))
    var packed = [UInt8](repeating: 0, count: Int(size))
    _ = compress(&packed, &size, raw, uLong(raw.count))
    return chunk("IDAT", Array(packed.prefix(Int(size))), broken: broken)
  }

  static func encoded(_ chunks: [[UInt8]]) -> String {
    Data([137, 80, 78, 71, 13, 10, 26, 10] + chunks.joined()).base64EncodedString()
  }

  static func plain(_ width: Int, _ height: Int) -> JSONValue {
    .string(encoded([header(width, height), pixels(width, height), end]))
  }

  static func message(_ changes: JSONObject = [:]) -> JSONValue {
    let fields: JSONObject = [
      "type": "cursor.image", "id": .string(id), "width": 4, "height": 4, "hotX": 1, "hotY": 2, "png": .string(png),
    ]
    return .object(fields.merging(changes: changes))
  }

  static func image(_ changes: JSONObject = [:]) throws -> RemoteDesktopCursorImage {
    guard case .cursorImage(let image)? = RemoteDesktopHostToViewerControl(json: message(changes)) else {
      throw CancellationError()
    }
    return image
  }

  static func state(_ changes: JSONObject = [:]) throws -> RemoteDesktopCursorState {
    let fields: JSONObject = [
      "type": "cursor.state", "x": 0.2, "y": 0.6, "visible": true, "shape": "ibeam", "image": .string(id),
    ]
    let json = JSONValue.object(fields.merging(changes: changes))
    guard case .cursorState(let state)? = RemoteDesktopHostToViewerControl(json: json) else {
      throw CancellationError()
    }
    return state
  }

  private static func bytes(_ value: Int) -> [UInt8] {
    [24, 16, 8, 0].map { UInt8(truncatingIfNeeded: value >> $0) }
  }
}

@MainActor @Suite struct RemoteDesktopCursorImageTests {
  private let offered = RemoteDesktopCapabilities(names: ["cursor.image"])

  private func opened() -> RemoteDesktopCursorImages {
    let images = RemoteDesktopCursorImages()
    images.ready("viewer", capabilities: offered)
    return images
  }

  @Test(arguments: [
    (4, 4, 1, 2, 4, CGSize(width: 4, height: 4), CGPoint(x: 1, y: 2)),
    (4, 4, 1, 2, 8, CGSize(width: 4, height: 4), CGPoint(x: 1, y: 2)),
    (128, 64, 100, 16, 128, CGSize(width: 96, height: 48), CGPoint(x: 75, y: 12)),
    (128, 128, 127, 0, 256, CGSize(width: 96, height: 96), CGPoint(x: 95.25, y: 0)),
  ])
  func picturesKeepThePointsOfTheComputer(
    width: Int, height: Int, x: Int, y: Int, pixels: Int, size: CGSize, hotspot: CGPoint
  ) async throws {
    let images = opened()
    let image = try CursorSample.image([
      "width": .int(width), "height": .int(height), "hotX": .int(x), "hotY": .int(y),
      "png": CursorSample.plain(pixels, pixels * height / width),
    ])
    await images.add(image)?.value
    let picture = try #require(images.picture(for: try CursorSample.state()))
    #expect(picture.bitmap.width == pixels)
    #expect(picture.size == size)
    #expect(picture.hotspot == hotspot)
  }

  @Test func rejectedPicturesLeaveTheNextControlIntact() throws {
    typealias S = CursorSample
    func png(_ chunks: [[UInt8]]) -> JSONObject { ["png": .string(S.encoded(chunks))] }
    let (header, pixels, end) = (S.header(8, 8), S.pixels(8, 8), S.end)
    let limit = RemoteDesktopCursorImage.limit
    let cases: [(String, JSONObject)] = [
      ("oversized message", ["extra": .string(String(repeating: "x", count: limit))]),
      ("oversized png", ["png": .string(String(repeating: "A", count: limit + 4))]),
      ("width 0", ["width": 0, "hotX": 0]),
      ("width 129", ["width": 129, "png": S.plain(129, 4)]),
      ("height 0", ["height": 0, "hotY": 0]),
      ("height 129", ["height": 129, "png": S.plain(4, 129)]),
      ("fractional width", ["width": 4.1]),
      ("string width", ["width": "4"]),
      ("one side of another scale", ["width": 8]),
      ("three times the size", ["png": S.plain(12, 12)]),
      ("half the size", ["width": 16, "height": 16]),
      ("animated", png([header, S.chunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0]), pixels, end])),
      ("header checksum", png([S.header(8, 8, broken: true), pixels, end])),
      ("pixel checksum", png([header, S.pixels(8, 8, broken: true), end])),
      ("end checksum", png([header, pixels, S.chunk("IEND", broken: true)])),
      ("uppercase id", ["id": "1234567890abcdeF"]),
      ("short id", ["id": "a"]),
      ("long id", ["id": "1234567890abcdef0"]),
      ("other letters in the id", ["id": "1234567890abcdeg"]),
      ("numeric id", ["id": 1_234_567_890_123_456]),
      ("hotspot past the right", ["hotX": 4]),
      ("hotspot left of it", ["hotX": -1]),
      ("hotspot past the bottom", ["hotY": 4]),
      ("hotspot above it", ["hotY": -1]),
      ("fractional hotspot", ["hotX": 1.5]),
      ("a byte after the end", png([header, pixels, end, [0]])),
      ("a chunk after the end", png([header, pixels, end, S.chunk("tEXt", [97, 0, 98])])),
      ("an end with a body", png([header, pixels, S.chunk("IEND", [0])])),
      ("no end", png([header, pixels])),
      ("no pixels", png([header, end])),
      ("empty pixels", png([header, S.chunk("IDAT"), end])),
      ("two headers", png([header, header, pixels, end])),
      ("cut short", ["png": .string(String(S.png.dropLast(8)))]),
      ("length of base64", ["png": "AAA"]),
      ("other base64", ["png": "AA-_"]),
    ]
    let following: JSONValue = ["type": "cursor.state", "x": 0.4, "y": 0.6, "image": .string(S.id)]
    let expected = [S.message(), following].map { RemoteDesktopHostToViewerControl(json: $0) }
    #expect(!expected.contains(nil))
    for (label, changes) in cases {
      var decoder = RemoteDesktopControlDecoder()
      let wire = try [S.message(changes), S.message(), following].map(RemoteDesktopBinaryCodec.encodeControlMessage)
      let controls = try decoder.push(Data(wire.joined())).compactMap { RemoteDesktopHostToViewerControl(json: $0) }
      #expect(controls == expected, "\(label)")
    }
  }

  @Test func onlyAWellFormedIdentifierNamesAPicture() throws {
    #expect(try CursorSample.state().image == CursorSample.id)
    for bad: JSONValue in [
      "1234567890abcdeF", "1234567890abcde", "1234567890abcdef0", "1234567890abcdeg", 1_234_567_890_123_456, nil,
    ] {
      let state = try CursorSample.state(["image": bad])
      #expect(state.image == nil && state.shape == .ibeam)
    }
  }

  @Test func aPictureMayComeBeforeAfterOrNever() async throws {
    let images = opened()
    let named = try CursorSample.state()
    // The view draws again because of the picture alone, without another move of the pointer.
    await confirmation { arrived in
      withObservationTracking {
        #expect(images.picture(for: named) == nil)
      } onChange: {
        arrived()
      }
      await images.add(try! CursorSample.image())?.value
    }
    let late = try #require(images.picture(for: named))
    #expect(images.add(try CursorSample.image()) == nil)
    let moved = try CursorSample.state(["x": 0.9])
    #expect(images.picture(for: moved)?.bitmap === late.bitmap)
    #expect(images.picture(for: try CursorSample.state(["image": "ffffffffffffffff"])) == nil)
    #expect(images.picture(for: try CursorSample.state(["image": nil])) == nil)
  }

  @Test func theSixtyFifthPictureReplacesTheFirst() async throws {
    let images = opened()
    func id(_ index: Int) -> JSONValue { .string(String(format: "%016x", index)) }
    func shows(_ index: Int) throws -> Bool {
      images.picture(for: try CursorSample.state(["image": id(index)])) != nil
    }
    for index in 0..<64 { await images.add(try CursorSample.image(["id": id(index)]))?.value }
    #expect(try shows(0) && shows(63))
    await images.add(try CursorSample.image(["id": id(64)]))?.value
    #expect(try !shows(0) && shows(1) && shows(64))
  }

  @Test func anotherViewerStartsWithoutPictures() async throws {
    let images = opened()
    let named = try CursorSample.state()
    let image = try CursorSample.image()
    await images.add(image)?.value
    // The computer sends each picture once, so another word from the same one keeps them.
    images.ready("viewer", capabilities: offered)
    #expect(images.picture(for: named) != nil)
    images.ready("next", capabilities: offered)
    #expect(images.picture(for: named) == nil)
    let unfinished = images.add(image)
    images.reset()
    await unfinished?.value
    #expect(images.picture(for: named) == nil)
    images.ready("old", capabilities: .init())
    #expect(images.add(image) == nil && images.picture(for: named) == nil)
  }

  @Test func viewOnlyKeepsThePictureUntilDisplayChangeOrReconnect() async throws {
    let images = opened()
    let named = try CursorSample.state()
    await images.add(try CursorSample.image())?.value
    var sync = RemoteDesktopTrackpadCursorSync()
    _ = sync.applyDirectPosition(x: 0.4, y: 0.4, at: 1)
    _ = sync.receiveHostCursor(named, at: 1.01, rttMs: 50, canControl: true)
    #expect(sync.cursor.x == 0.4 && images.picture(for: sync.cursor) != nil)
    sync.releaseLocalControl()
    #expect(!sync.hasLocalControl && images.picture(for: sync.cursor) != nil)
    sync.resetForDisplayChange()
    #expect(images.picture(for: sync.cursor) == nil)
    _ = sync.receiveHostCursor(named, at: 3, rttMs: 50, canControl: false)
    #expect(images.picture(for: sync.cursor) != nil)
    images.reset()
    images.ready("next", capabilities: offered)
    #expect(images.picture(for: sync.cursor) == nil)
  }

  /// Windows with no mouse plugged in reports its pointer hidden for good.
  @Test(arguments: [false, true], [false, true])
  func aHiddenPointerKeepsThePresetWhereAFingerOrMouseSteers(included: Bool, mouse: Bool) async throws {
    let images = opened()
    await images.add(try CursorSample.image())?.value
    var screen = RemoteDesktopPointerTests.Screen()
    if mouse { _ = screen.send(.hover) }
    for visible in [true, false] {
      let host = try CursorSample.state(["visible": .bool(visible), "shape": "arrow"])
      let drawn = screen.pointer.overlay(for: host, included: included, in: screen.context, touchSteering: !mouse)
      #expect((drawn != nil) == !(included && visible))
      #expect(visible || drawn?.shape == .arrow)
      #expect((images.picture(for: host) != nil) == visible)
    }
    screen.context.canControl = false
    let hidden = try CursorSample.state(["visible": false])
    #expect(screen.pointer.overlay(for: hidden, included: included, in: screen.context) == nil)
  }

  @Test(arguments: [false, true])
  func onlyAComputerThatOffersPicturesIsHeard(offers: Bool) async throws {
    let host = try RDMediaDesktop(advertised: false)
    defer { host.close() }
    try await host.ready(pictures: offers)
    #expect(host.control?.meta?["cursorImages"] == true)
    try await host.say(CursorSample.message())
    try await host.say(["type": "cursor.state", "x": 0.2, "y": 0.6, "image": .string(CursorSample.id)])
    try await host.barrier()
    let pictures = host.controls.filter { if case .cursorImage = $0 { true } else { false } }
    let states = host.controls.filter { if case .cursorState = $0 { true } else { false } }
    #expect(pictures.count == (offers ? 1 : 0))
    #expect(states.count == 1)
  }
}
