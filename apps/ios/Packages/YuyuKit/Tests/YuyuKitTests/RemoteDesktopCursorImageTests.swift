import Foundation
import Testing

@testable import YuyuKit

@Suite struct RemoteDesktopCursorImageTests {
  private let png = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAADUlEQVR4nGNgGAUgAAABCAABgukLHQAAAABJRU5ErkJggg=="
  private let id = "1234567890abcdef"
  private func picture(_ changes: JSONObject = [:]) -> JSONValue {
    let fields: JSONObject = [
      "type": "cursor.image", "id": .string(id), "width": 4, "height": 4, "hotX": 1, "hotY": 2, "png": .string(png),
    ]
    return .object(fields.merging(changes: changes))
  }

  @Test func rejectedPicturesLeaveTheNextControlIntact() throws {
    let animated = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAACGFjVEwAAAACAAAAAPONk3AAAAANSURBVHicY2AYBSAAAAEIAAGC6QsdAAAAAElFTkSuQmCC"
    let missing = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAAElFTkSuQmCC"
    for bad: JSONObject in [
      ["width": 129], ["height": 0], ["width": 8], ["width": 4.1], ["hotX": 4], ["hotY": -1],
      ["id": "1234567890abcdeF"], ["id": "a"], ["png": .string(animated)], ["png": .string(missing)],
      ["png": .string(png.replacingOccurrences(of: "gukL", with: "aukL"))],
      ["png": .string(String(png.dropLast(16)))], ["extra": .string(String(repeating: "x", count: 48 * 1024))],
    ] {
      var decoder = RemoteDesktopControlDecoder()
      let bytes = try RemoteDesktopBinaryCodec.encodeControlMessage(picture(bad))
        + RemoteDesktopBinaryCodec.encodeControlMessage(picture())
      let controls = try decoder.push(bytes).compactMap { RemoteDesktopHostToViewerControl(json: $0) }
      #expect(controls.count == 1)
      #expect(controls.first == RemoteDesktopHostToViewerControl(json: picture()))
    }
  }

  @MainActor @Test func picturesFollowTheCurrentViewerAndState() async throws {
    let images = RemoteDesktopCursorImages()
    let state: JSONValue = [
      "type": "cursor.state", "x": 0.2, "y": 0.6, "visible": true, "shape": "ibeam", "image": .string(id),
    ]
    guard case .cursorState(let host)? = RemoteDesktopHostToViewerControl(json: state),
      case .cursorImage(let two)? = RemoteDesktopHostToViewerControl(json: picture()),
      case .cursorImage(let one)? = RemoteDesktopHostToViewerControl(json: picture(["width": 8, "height": 8]))
    else { Issue.record("Expected cursor controls"); return }
    images.ready("old", capabilities: .init())
    #expect(images.add(one) == nil)
    #expect(images.picture(for: host) == nil)
    let capabilities = RemoteDesktopCapabilities(names: ["cursor.image"])
    images.ready("first", capabilities: capabilities)
    var sync = RemoteDesktopTrackpadCursorSync()
    sync.applyDirectPosition(x: 0.4, y: 0.4, at: 1)
    _ = sync.receiveHostCursor(host, at: 1.01, rttMs: 50, canControl: true)
    #expect(sync.cursor.shape == .ibeam && images.picture(for: sync.cursor) == nil)
    let delayed = images.add(two)
    #expect(images.add(two) == nil)
    await delayed?.value
    let decoded = try #require(images.picture(for: sync.cursor))
    #expect(decoded.size == CGSize(width: 4, height: 4))
    #expect(decoded.hotspot == CGPoint(x: 1, y: 2))
    #expect(decoded.bitmap.width == 8)
    #expect(images.picture(for: host)?.bitmap === decoded.bitmap)
    var other = host
    other.image = "ffffffffffffffff"
    #expect(images.picture(for: other) == nil && other.shape == .ibeam)
    other = host
    other.visible = false
    #expect(images.picture(for: other) == nil)
    for index in 0..<64 {
      let other = picture(["id": .string(String(format: "%016x", index))])
      guard case .cursorImage(let next)? = RemoteDesktopHostToViewerControl(json: other) else {
        Issue.record("Missing picture"); return
      }
      if index == 63 { #expect(images.picture(for: host) != nil) }
      await images.add(next)?.value
    }
    #expect(images.picture(for: host) == nil)
    images.ready("second", capabilities: capabilities)
    await images.add(one)?.value
    _ = sync.receiveHostCursor(host, at: 3, rttMs: 50, canControl: false)
    #expect(images.picture(for: sync.cursor)?.size.width == 8)
    images.ready("third", capabilities: capabilities)
    #expect(images.picture(for: host) == nil)
    let wide = picture([
      "width": 128, "height": 64, "hotX": 100, "hotY": 16,
      "png": "iVBORw0KGgoAAAANSUhEUgAAAIAAAABACAYAAADS1n9/AAAAN0lEQVR4nO3BMQEAAADCoPVPbQhfoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACA1wCAQAABxsP2LwAAAABJRU5ErkJggg==",
    ])
    guard case .cursorImage(let large)? = RemoteDesktopHostToViewerControl(json: wide) else {
      Issue.record("Missing wide picture"); return
    }
    await images.add(large)?.value
    #expect(images.picture(for: host)?.size == CGSize(width: 96, height: 48))
    #expect(images.picture(for: host)?.hotspot == CGPoint(x: 75, y: 12))
    images.ready("fourth", capabilities: capabilities)
    let obsolete = images.add(two)
    images.reset()
    await obsolete?.value
    #expect(images.picture(for: host) == nil)
  }
}
