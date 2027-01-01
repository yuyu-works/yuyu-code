import Foundation
import ImageIO
import Observation
import zlib

public struct RemoteDesktopCursorImage: Hashable, Sendable {
  static let limit = 48 * 1024
  let id: String
  private let bytes: Data
  private let size: CGSize
  private let hotspot: CGPoint

  static func identifier(_ value: JSONValue?) -> String? {
    guard let id = value?.stringValue, id.utf8.count == 16,
      id.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
    else { return nil }
    return id
  }

  init?(_ obj: JSONObject) {
    let encoder = JSONEncoder()
    encoder.outputFormatting = .withoutEscapingSlashes
    guard let id = Self.identifier(obj["id"]),
      let w = obj["width"]?.intValue, (1...128).contains(w),
      let h = obj["height"]?.intValue, (1...128).contains(h),
      let x = obj["hotX"]?.intValue, (0..<w).contains(x),
      let y = obj["hotY"]?.intValue, (0..<h).contains(y),
      let png = obj["png"]?.stringValue, png.utf8.count <= Self.limit, png.utf8.count % 4 == 0,
      png.wholeMatch(of: /[a-zA-Z0-9+\/]+={0,2}/) != nil,
      let length = try? encoder.encode(obj).count, length <= Self.limit,
      let data = Data(base64Encoded: png), data.count >= 33,
      data.starts(with: [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
    else { return nil }
    let width = Int(RemoteDesktopBinaryCodec.readUInt32BE(data, at: 16))
    let height = Int(RemoteDesktopBinaryCodec.readUInt32BE(data, at: 20))
    guard (width == w && height == h) || (width == 2 * w && height == 2 * h),
      Self.validChunks(data)
    else { return nil }
    self.id = id
    bytes = data
    let scale = min(1, 96 / CGFloat(max(w, h)))
    size = CGSize(width: CGFloat(w) * scale, height: CGFloat(h) * scale)
    hotspot = CGPoint(x: CGFloat(x) * scale, y: CGFloat(y) * scale)
  }

  private static func validChunks(_ data: Data) -> Bool {
    data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
      guard let start = raw.bindMemory(to: UInt8.self).baseAddress else { return false }
      var offset = 8
      var hasData = false
      while offset + 12 <= data.count {
        let length = Int(RemoteDesktopBinaryCodec.readUInt32BE(data, at: offset))
        let end = offset + 8 + length
        guard end + 4 <= data.count,
          crc32(0, start + offset + 4, uInt(length + 4)) == RemoteDesktopBinaryCodec.readUInt32BE(data, at: end)
        else { return false }
        switch String(decoding: data[(offset + 4)..<(offset + 8)], as: UTF8.self) {
        case "IHDR" where offset != 8, "acTL": return false
        case "IDAT" where length > 0: hasData = true
        case "IEND": return hasData && length == 0 && end + 4 == data.count
        default: break
        }
        offset = end + 4
      }
      return false
    }
  }

  public struct Picture: Sendable {
    public let bitmap: CGImage
    public let size: CGSize
    public let hotspot: CGPoint
  }

  @concurrent fileprivate func decode() async -> Picture? {
    guard !Task.isCancelled, let source = CGImageSourceCreateWithData(bytes as CFData, nil),
      let bitmap = CGImageSourceCreateImageAtIndex(
        source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary),
      CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete
    else { return nil }
    return Picture(bitmap: bitmap, size: size, hotspot: hotspot)
  }
}

@MainActor @Observable public final class RemoteDesktopCursorImages {
  public private(set) var enabled = false
  private var viewer: String?
  private var pictures: [String: RemoteDesktopCursorImage.Picture] = [:]
  @ObservationIgnored private var order: [String] = []
  @ObservationIgnored private var jobs: [String: Task<Void, Never>] = [:]

  public init() {}

  public func ready(_ id: String, capabilities: RemoteDesktopCapabilities) {
    let supported = capabilities.names.contains("cursor.image")
    if viewer != id || enabled != supported { reset() }
    viewer = id
    enabled = supported
  }

  public func reset() {
    for task in jobs.values { task.cancel() }
    jobs.removeAll()
    order.removeAll()
    pictures.removeAll()
    viewer = nil
    enabled = false
  }

  @discardableResult
  public func add(_ image: RemoteDesktopCursorImage) -> Task<Void, Never>? {
    let id = image.id
    guard enabled, jobs[id] == nil else { return nil }
    if order.count == 64 {
      let oldest = order.removeFirst()
      jobs.removeValue(forKey: oldest)?.cancel()
      pictures[oldest] = nil
    }
    order.append(id)
    let task = Task { [weak self] in
      let picture = await image.decode()
      guard !Task.isCancelled else { return }
      self?.pictures[id] = picture
    }
    jobs[id] = task
    return task
  }

  public func picture(for cursor: RemoteDesktopCursorState) -> RemoteDesktopCursorImage.Picture? {
    guard enabled, cursor.visible, let id = cursor.image else { return nil }
    return pictures[id]
  }
}
