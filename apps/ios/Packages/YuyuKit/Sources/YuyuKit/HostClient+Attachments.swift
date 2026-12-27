import Foundation

extension HostClient {
  /// A draft's attachment from bytes this device has: an image a model takes or a text file, kept
  /// on the host until it is sent or removed. `thumb` is an image's thumbnail as a data URL.
  public func addAttachment(bytes: Data, mimeType: String, name: String, thumb: String?) async throws -> Attachment {
    let clearing = pictures.clearing
    let record: Attachment = try await call(
      "attachments.add",
      [
        "source": ["bytes": .bytes(bytes), "mimeType": .string(mimeType), "name": .string(name)],
        "thumb": thumb.map(JSONValue.string) ?? .null,
      ])
    // The host keeps an image as it came, so opening it needs no download.
    if record.type == "image", ShareRequestGate.current?.isValid != false {
      pictures.keep(bytes, attachment: record.id, since: clearing)
    }
    return record
  }

  public func removeAttachment(_ id: String) async throws {
    pictures.removed(attachment: id)
    try await send("attachments.remove", ["id": .string(id)])
  }

  /// Which of these the host still holds, for a draft that names them; each is kept from now.
  public func heldAttachments(_ ids: [String]) async throws -> [String] {
    try await call("attachments.held", ["ids": .array(ids.map(JSONValue.string))])
  }

  /// The bytes of a draft attachment kept on the host, by its id.
  public func readAttachment(_ id: String) async throws -> (mimeType: String, bytes: Data) {
    let result = try await channel.request("attachments.read", ["id": .string(id)])
    guard let mimeType = result["mimeType"]?.stringValue, let bytes = result["bytes"]?.bytesValue else {
      throw HostRequestError(code: "internal", message: t("The host sent a malformed answer."))
    }
    return (mimeType, bytes)
  }

  /// The picture of an unsent attachment, asked of the host only when it is not on this device.
  public func picture(attachment id: String) async throws -> Data {
    let clearing = pictures.clearing
    if let kept = await pictures.bytes(attachment: id) { return kept }
    let read = try await readAttachment(id)
    if read.mimeType.hasPrefix("image/") { pictures.keep(read.bytes, attachment: id, since: clearing) }
    return read.bytes
  }

  /// The picture a thread keeps under `hash`, asked of the host only when it is not on this device.
  public func picture(blob hash: String, in sessionId: String) async throws -> Data {
    pictures.beginSessionUse(sessionId)
    defer { pictures.finishSessionUse(sessionId) }
    let clearing = pictures.clearing
    if let kept = await pictures.bytes(hash, in: sessionId) { return kept }
    let read = try await blob(sessionId, hash: hash)
    if read.mimeType.hasPrefix("image/") {
      pictures.keep(read.bytes, as: hash, in: sessionId, since: clearing)
    }
    return read.bytes
  }

  /// The host took `content`: the pictures in it are the session's from now on.
  func sent(_ content: [UserContent]?, to sessionId: String) {
    guard ShareRequestGate.current?.isValid != false else { return }
    let attachments = (content ?? []).compactMap { part in
      if case .ref(.attachment(let attachment)) = part, attachment.type == "image" { attachment.id } else { nil }
    }
    if !attachments.isEmpty { pictures.sent(attachments, to: sessionId) }
  }

  /// The bytes the thread keeps for a sent image or pasted text, by their hash.
  public func blob(_ sessionId: String, hash: String) async throws -> (mimeType: String, bytes: Data) {
    let result = try await channel.request("sessions.blob", ["sessionId": .string(sessionId), "hash": .string(hash)])
    guard let mimeType = result["mimeType"]?.stringValue, let bytes = result["bytes"]?.bytesValue else {
      throw HostRequestError(code: "internal", message: t("The host sent a malformed answer."))
    }
    return (mimeType, bytes)
  }
}
