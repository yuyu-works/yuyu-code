import Foundation
import Synchronization

/// A part of a text that goes from one clipboard to the other, over `rd/control`.
public struct RemoteDesktopClipboardPart: Hashable, Sendable {
  /// The longest text that is carried over, in UTF-16 units.
  public static let longestText = 1_000_000
  /// Of one part. Escaped in JSON, a unit takes up to six bytes of a message's 64 KiB.
  private static let longestPart = 10_000

  /// Which text it is a part of. The sender counts them up.
  public var id: Int
  public var part: Int
  public var parts: Int
  public var text: String
  /// The user pasted here: the computer is to paste the text as well.
  public var paste: Bool

  public init(id: Int, part: Int, parts: Int, text: String, paste: Bool = false) {
    self.id = id
    self.part = part
    self.parts = parts
    self.text = text
    self.paste = paste
  }

  public init?(json obj: JSONObject) {
    guard let id = obj["id"]?.intValue, id >= 0, let parts = obj["parts"]?.intValue, let part = obj["part"]?.intValue,
      part >= 0, part < parts, let text = obj["text"]?.stringValue, !text.isEmpty, text.utf16.count <= Self.longestPart
    else { return nil }
    self.init(id: id, part: part, parts: parts, text: text, paste: obj["paste"]?.boolValue == true)
  }

  public var json: JSONValue {
    var obj: JSONObject = [
      "type": "clipboard", "id": .int(id), "part": .int(part), "parts": .int(parts), "text": .string(text),
    ]
    if paste { obj["paste"] = .bool(true) }
    return .object(obj)
  }

  /// Cuts a text to parts, never inside a character's surrogate pair.
  public static func parts(of text: String, id: Int, paste: Bool) -> [Self] {
    let pieces = Self.pieces(of: text, limit: longestPart)
    return pieces.enumerated().map {
      Self(id: id, part: $0.offset, parts: pieces.count, text: $0.element, paste: paste)
    }
  }

  fileprivate static func pieces(of text: String, limit: Int) -> [String] {
    let units = Array(text.utf16)
    var pieces: [String] = []
    var at = 0
    while at < units.count {
      var end = min(at + limit, units.count)
      if end < units.count, UTF16.isLeadSurrogate(units[end - 1]) { end -= 1 }
      pieces.append(String(decoding: units[at..<end], as: UTF16.self))
      at = end
    }
    return pieces
  }
}

/// Shares the clipboard's text with the computer this device controls. The device's own is read only
/// when the user pastes, since the system may ask them about it each time.
public struct RemoteDesktopClipboardShare: Sendable {
  public enum Paste: Hashable, Sendable {
    /// The computer pastes what its own clipboard holds.
    case shortcut
    case type([String])
    case carry([RemoteDesktopClipboardPart])
    case tooLong
  }

  private var nextId = 0
  private(set) var screenLocked = false
  /// The `changeCount` of what the computer's clipboard has too.
  private var both: Int?
  private var comingId = -1
  private var coming: [String] = []

  public init() {}

  /// A lock interrupts both directions, even if another notice replaces it on screen.
  public mutating func notice(_ code: RemoteDesktopNoticeCode) {
    switch code {
    case .screenLocked:
      screenLocked = true
      both = nil
      comingId = -1
      coming = []
    case .screenUnlocked:
      screenLocked = false
    default: break
    }
  }

  /// The user pasted. `change` counts what is copied here, and is nil without a text.
  public mutating func paste(change: Int?, read: () -> String?) -> Paste {
    guard let change, change != both else { return .shortcut }
    return pasteCaptured(change: change, text: read())
  }

  // The user may have pasted the same text again before the previous read finished.
  fileprivate mutating func pasteCaptured(change: Int, text: String?) -> Paste {
    // Only remember a declined read while sharing is active.
    guard let text, !text.isEmpty else {
      if !screenLocked { both = change }
      return .shortcut
    }
    guard text.utf16.count <= RemoteDesktopClipboardPart.longestText else { return .tooLong }
    if screenLocked {
      // Each UTF-16 unit can take three bytes of a text input's 4 KiB.
      return .type(RemoteDesktopClipboardPart.pieces(of: text, limit: 1_300))
    }
    both = change
    defer { nextId += 1 }
    return .carry(RemoteDesktopClipboardPart.parts(of: text, id: nextId, paste: true))
  }

  /// A part came of what was copied there. Gives the text once it is complete. They come in order,
  /// and a new text ends one that is not complete.
  public mutating func receive(_ part: RemoteDesktopClipboardPart) -> String? {
    guard !screenLocked else { return nil }
    if part.part == 0 {
      comingId = part.id
      coming = []
    }
    guard part.id == comingId, part.part == coming.count else { return nil }
    coming.append(part.text)
    guard coming.count == part.parts else { return nil }
    let text = coming.joined()
    coming = []
    comingId = -1
    return text.utf16.count <= RemoteDesktopClipboardPart.longestText ? text : nil
  }

  /// This device's clipboard holds a text of the computer's now.
  public mutating func took(change: Int) {
    both = change
  }
}

extension RemoteDesktopClipboardShare {
  func alreadyShared(_ change: Int) -> Bool { both == change }
  mutating func forgetCopies() { both = nil }
  mutating func forgetUnsentText(_ change: Int) {
    if both == change { both = nil }
  }
}

/// Only the adapter knows about the phone's pasteboard. Image work can suspend, so both
/// adapters must check cancellation immediately before committing a change.
@MainActor public protocol RemoteDesktopPasteboard: AnyObject, Sendable {
  var changeCount: Int { get }
  var hasStrings: Bool { get }
  var hasImages: Bool { get }
  var isPrivate: Bool { get }
  var text: String? { get set }
  /// Capture the providers for this paste before another copy can replace them.
  func alternateText(change: Int) -> Task<String?, Never>?
  /// Obtain access during the gesture. Load the full image only when its turn arrives.
  func imageReader(change: Int) -> @MainActor () async -> Data?
  func writeImage(
    _ bytes: Data, type: String, expectedChange: Int, ifCurrent: @escaping @Sendable () -> Bool
  ) async -> Int?
}

/// One clipboard for the current desktop. Text travels over control, images over an optional
/// sibling stream. A new viewer, even of the same computer, starts without a shared copy.
@MainActor public final class RemoteDesktopViewerClipboard {
  public enum Notice: Equatable, Sendable {
    case progress(Int), stored, large, long
  }

  public var onNotice: ((Notice?) -> Void)?
  public var typeWhileLocked: ((String) -> Void)?
  public var pictureCovered: @MainActor () -> Bool = { false }

  typealias PrepareImage = @Sendable (Data) async throws -> (RDClipImage, Data)
  private let prepareImage: PrepareImage
  private let board: any RemoteDesktopPasteboard
  private weak var session: RemoteDesktopBinarySession?
  private var viewer: String?
  private var shares = false
  private var controls = false
  private var active = true
  private var images = false
  private var share = RemoteDesktopClipboardShare()
  private var pace = RDClipPace()
  private var reader: Task<Void, Never>?
  private var stream: MuxStream?
  private var transfer: Transfer?
  private var pastes: [PendingPaste] = []
  private var pasteGeneration = 0
  private var work: Task<Void, Never>?
  // Synchronous ImageIO work may outlive cancellation or even the viewer that started it.
  // Queue before loading bytes so waiters hold only providers, never a second photo.
  private static var lastPreparation: Task<Void, Never>?
  private var timer: Task<Void, Never>?
  private var shown: Int?
  // Cancel frames have no direction. Reserve odd IDs for viewer offers.
  private var nextImageID: UInt32

  @MainActor private final class PendingPaste {
    let change: Int
    let focus: Int
    let primary: RemoteDesktopModifier?
    var shortcut = false
    var delayedClick = false
    var clickFocus: Int?
    var text: String?
    var hasImage = false
    var isImage: Bool { hasImage && lookup == nil && text?.isEmpty != false }
    var readImage: (@MainActor () async -> Data?)?
    var lookup: Task<String?, Never>?
    var timeout: Task<Void, Never>?

    init(change: Int, focus: Int, primary: RemoteDesktopModifier?) {
      self.change = change
      self.focus = focus
      self.primary = primary
    }

    func stop() {
      lookup?.cancel()
      lookup = nil
      timeout?.cancel()
      timeout = nil
    }
  }

  @MainActor private final class Transfer {
    let id: Int
    let change: Int?
    let expectedChange: Int?
    var readImage: (@MainActor () async -> Data?)?
    var image: RDClipImage?
    var bytes = Data()
    var total = 0
    var offset = 0
    var announced = false
    var started = false
    nonisolated let sentLast = Mutex(false)
    nonisolated let waitForClick = Mutex(false)
    var storeOnly = false
    var focus = 0

    init(_ id: Int, change: Int? = nil, expectedChange: Int? = nil) {
      self.id = id
      self.change = change
      self.expectedChange = expectedChange
    }

    var percent: Int { total == 0 ? 0 : min(99, offset * 100 / total) }
  }

  public convenience init(board: any RemoteDesktopPasteboard) {
    self.init(board: board) { try await RDClipImage.prepare($0) }
  }

  init(board: any RemoteDesktopPasteboard, firstImageID: UInt32 = 1, prepareImage: @escaping PrepareImage) {
    self.board = board
    nextImageID = firstImageID | 1
    self.prepareImage = prepareImage
  }

  isolated deinit {
    discardPastes()
    disconnect()
  }

  var transferring: Bool { transfer != nil }
  var connected: Bool { stream != nil }
  var opening: Bool { reader != nil && stream == nil }
  // Only an explicit panel paste may type text into a locked computer.
  var handlesKeyboardPaste: Bool {
    images && enabled && !share.screenLocked && session?.acceptsKeyboardPaste == true
  }
  private var enabled: Bool {
    active && shares && controls && !pictureCovered() && viewer != nil && session?.clipboardViewer == viewer
  }

  private var canTransfer: Bool {
    guard enabled, !share.screenLocked, let stream else { return false }
    return session?.canShareImage(on: stream) == true
  }

  public func bind(_ next: RemoteDesktopBinarySession?) {
    discardPastes()
    disconnect()
    session = next
    viewer = nil
    share = RemoteDesktopClipboardShare()
    pace = RDClipPace()
    shares = false
    controls = false
    images = false
  }

  /// A tap waiting for a possible double click changes the image target, not the window.
  public func delayedClick() {
    guard let session, enabled else { return }
    let focus = session.clipboardFocus
    for paste in pastes where paste.focus == focus {
      paste.delayedClick = true
      paste.clickFocus = focus
    }
    guard let item = transfer, item.change != nil, item.focus == focus, !item.storeOnly else { return }
    // After an offer the paste bit is on the wire. Keep the tail behind the actual click.
    if item.announced { item.waitForClick.withLock { $0 = true } }
    item.storeOnly = true
  }

  /// Only the click settling this tap may carry its waiting text across a focus change.
  public func settlingClick() {
    guard !pastes.isEmpty, let focus = session?.clipboardFocus else { return }
    for paste in pastes where paste.clickFocus == focus && paste.focus == focus { paste.clickFocus = focus &+ 1 }
  }

  /// The picture moved out from under a pending tap. Retire the offered target before sending the tail.
  public func missedClick() {
    for paste in pastes { paste.clickFocus = nil }
    guard let item = transfer, let stream, item.focus == session?.clipboardFocus,
      item.waitForClick.withLock({ $0 }), !item.sentLast.withLock({ $0 }) else { return }
    session?.targetClipboard(Int(nextImageID), on: stream) { sent in
      if sent { item.waitForClick.withLock { $0 = false } }
    }
    nextImageID &+= 2
  }

  /// A call or Control Center releases input but lets the computer finish storing the image.
  public func lostFocus(discardingPastes: Bool = false) {
    if discardingPastes { cancel() }
    guard images, enabled else { return }
    if !discardingPastes { endPasteWindow() }
    for paste in pastes { paste.clickFocus = nil }
    session?.send(.inputReleaseAll)
  }

  /// Losing local control, including when entering the background, invalidates reads as well.
  public func setActive(_ value: Bool) {
    active = value
    if !active { cancel() }
  }

  public func receive(_ event: RemoteDesktopBinaryInbound, from session: RemoteDesktopBinarySession) {
    guard self.session === session else { return }
    switch event {
    case .phase(.live, _): connect()
    case .control(.sessionReady(let id, let mode, _, _, _, _, _, _, _, _, let clipboard, let capabilities)):
      if viewer != id { bind(session) }
      viewer = id
      shares = clipboard
      controls = mode == .control
      images = clipboard && capabilities.names.contains("clipboard.image")
      if !images {
        discardPastes()
        disconnect()
      }
      if !controls { loseControl() }
      connect()
    case .control(.modeChanged(let id, let mode, _)) where id == viewer:
      controls = mode == .control
      if !controls { loseControl() }
    case .control(.notice(let code, _, _, _)):
      share.notice(code)
      if share.screenLocked { cancel() }
    case .control(.clipboard(let part)):
      guard enabled, session.clipboardUnlocked, let text = share.receive(part) else { return }
      cancelTransfer()
      board.text = text
      share.took(change: board.changeCount)
    case .control(.clipboardImage(let status, let id)):
      guard canTransfer else { return }
      if status == .large && id == nil { onNotice?(.large); return }
      guard let item = transfer, item.announced, let change = item.change, item.id == id,
        status == .large || item.sentLast.withLock({ $0 })
      else { return }
      if status != .large { share.took(change: change) }
      clear()
      if status == .stored { onNotice?(.stored) }
      if status == .large { onNotice?(.large) }
    case .video(let packet): pace.picture(packet.wireByteCount)
    case .mediaVideo(let job):
      if let packet = job.packet { pace.picture(packet.wireByteCount) }
    case .control(.sessionClosed), .videoEnded, .asking, .closed, .error, .fallbackRpc: bind(nil)
    default: break
    }
  }

  public func paste(
    primary: RemoteDesktopModifier, settle: () -> Void, send: (RemoteDesktopInputEvent) -> Void
  ) {
    // A click waiting for its second tap belongs before permission prompts and target capture.
    settle()
    if !handlePaste(primary: primary) { send(.key(code: "KeyV", action: .press, modifiers: [primary])) }
  }

  /// True when the paste is handled here. Otherwise leave the computer its usual shortcut.
  @discardableResult public func paste() -> Bool { handlePaste(primary: nil) }

  private func handlePaste(primary: RemoteDesktopModifier?) -> Bool {
    guard enabled, let session else { return false }
    // While locked only a deliberate toolbar tap can read local text, never an image.
    guard share.screenLocked ? primary != nil : session.clipboardUnlocked else { return false }
    let generation = pasteGeneration
    let focus = session.clipboardFocus
    let change = board.changeCount
    let paste = PendingPaste(change: change, focus: focus, primary: primary)
    let deadline = ContinuousClock.now + .milliseconds(300)
    let hasText = board.hasStrings
    let canReadImage = images && !share.screenLocked && board.hasImages
    if share.alreadyShared(change) || !(hasText || canReadImage) || board.isPrivate {
      paste.shortcut = true
    } else {
      paste.text = hasText ? board.text : nil
      // A withheld string is different from an empty representation. Do not ask for access again.
      if !hasText || paste.text == "" {
        if images && !share.screenLocked { paste.lookup = board.alternateText(change: change) }
        paste.hasImage = canReadImage
        if canReadImage && (opening || canTransfer) { paste.readImage = board.imageReader(change: change) }
      }
    }
    // The permission prompt itself may have let the viewer or its target change.
    guard generation == pasteGeneration, enabled, self.session === session else {
      paste.stop()
      return true
    }
    if paste.lookup != nil || !pastes.isEmpty {
      queue(paste, until: deadline)
      return true
    }
    return perform(paste, session: session)
  }

  /// Resolve alternate representations in parallel. Only clipboard actions wait for earlier pastes.
  private func queue(_ paste: PendingPaste, until deadline: ContinuousClock.Instant) {
    pastes.append(paste)
    guard let lookup = paste.lookup else { return }
    paste.timeout = Task { [weak self, weak paste] in
      do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
      if let paste { self?.resolve(paste, text: nil) }
    }
    Task { [weak self, weak paste] in
      let text = await lookup.value
      if let paste { self?.resolve(paste, text: ContinuousClock.now < deadline ? text : nil) }
    }
  }

  private func resolve(_ paste: PendingPaste, text: String?) {
    guard paste.lookup != nil else { return }
    paste.stop()
    paste.text = text
    while let first = pastes.first, first.lookup == nil {
      pastes.removeFirst()
      guard enabled, !share.screenLocked, let session else { continue }
      _ = perform(first, session: session)
    }
  }

  private func perform(_ paste: PendingPaste, session: RemoteDesktopBinarySession) -> Bool {
    if paste.isImage {
      // Only images coalesce. A later copy invalidates the old provider even while text is pending.
      let change = paste.change
      guard let read = paste.readImage, transfer?.change != change, !share.alreadyShared(change),
        board.changeCount == change, !board.isPrivate, !pastes.contains(where: { $0.change != change && $0.isImage })
      else { return true }
      pasteImage(paste, read: read)
      return true
    }
    let focus = session.clipboardFocus
    guard paste.focus == focus || (paste.clickFocus == focus && paste.text?.isEmpty == false) else { return true }
    if paste.shortcut { return shortcut(paste, session: session) }
    cancelTransfer()
    switch share.pasteCaptured(change: paste.change, text: paste.text) {
    case .shortcut: return shortcut(paste, session: session)
    case .tooLong: onNotice?(.long)
    case .type(let pieces): for piece in pieces { typeWhileLocked?(piece) }
    case .carry(let parts):
      for part in parts {
        if images, let viewer {
          session.sendPaste(.clipboard(part), viewer: viewer, change: paste.change)
        } else {
          session.send(.clipboard(part))
        }
      }
    }
    return true
  }

  private func shortcut(_ paste: PendingPaste, session: RemoteDesktopBinarySession) -> Bool {
    guard images, !share.screenLocked, let viewer, let primary = paste.primary else { return false }
    session.sendPaste(
      .input(.key(code: "KeyV", action: .press, modifiers: [primary])), viewer: viewer, focus: paste.focus)
    return true
  }

  private func pasteImage(_ paste: PendingPaste, read: @escaping @MainActor () async -> Data?) {
    // A failed image lane cannot paste a new local image. A shortcut would paste unrelated remote data.
    guard opening || canTransfer else { return }
    cancelTransfer()
    let item = Transfer(Int(nextImageID), change: paste.change)
    nextImageID &+= 2
    item.readImage = read
    item.focus = paste.focus
    item.storeOnly = paste.delayedClick
    start(item)
    if stream != nil { prepare(item) }
  }

  /// A paste while the optional stream opens must not paste the computer's old contents.
  private func prepare(_ item: Transfer) {
    guard canTransfer, let session, let change = item.change, board.changeCount == change, let read = item.readImage
    else { return clear() }
    item.readImage = nil
    let previous = Self.lastPreparation
    let preparation = Task { [weak self, board, prepareImage] in
      await previous?.value
      guard !Task.isCancelled, self?.transfer === item else { return }
      guard self?.canTransfer == true, board.changeCount == change else {
        self?.clear()
        return
      }
      do {
        guard let bytes = await read(), !Task.isCancelled else { throw CancellationError() }
        let (image, data) = try await prepareImage(bytes)
        guard !Task.isCancelled, let self, self.transfer === item else { return }
        guard self.canTransfer, board.changeCount == change, let stream = self.stream else { return self.cancelTransfer() }
        item.total = data.count
        item.bytes = data
        item.image = image
        session.targetClipboard(item.id, on: stream) { [weak self] sent in
          Task { @MainActor in
            guard let self, self.transfer === item else { return }
            guard sent, self.canTransfer, let body = try? JSONEncoder().encode(image) else { return self.clear() }
            item.announced = true
            let paste = !item.storeOnly && item.focus == session.clipboardFocus
            self.send(.init(.offer, item.id, value: item.total, paste: paste, data: body))
          }
        }
      } catch {
        guard let self, self.transfer === item else { return }
        self.clear()
        if case RDClipImage.Failure.large = error { self.onNotice?(.large) }
      }
    }
    Self.lastPreparation = preparation
    work = preparation
  }

  private func connect() {
    guard images, let session, let viewer, session.clipboardViewer == viewer, reader == nil else { return }
    reader = Task { [weak self] in
      do {
        let stream = try await session.openClipboard(for: viewer)
        guard !Task.isCancelled, self?.session === session, self?.viewer == viewer else {
          return stream.cancel()
        }
        self?.stream = stream
        if let item = self?.transfer, item.change != nil { self?.prepare(item) }
        var decoder = RDClipDecoder()
        for await event in stream.events {
          guard !Task.isCancelled, let self, self.stream === stream else { return }
          guard case .data(let bytes) = event else { break }
          for frame in try decoder.push(bytes) { self.receive(frame) }
          stream.consume(bytes.count)
        }
      } catch {
        // This optional stream cannot affect sound, text, input or the picture.
      }
      if !Task.isCancelled { self?.disconnect() }
    }
  }

  private func disconnect() {
    reader?.cancel()
    reader = nil
    stream?.cancel()
    stream = nil
    clear()
  }

  private func send(_ frame: RDClipFrame) {
    guard let stream else { return }
    Task { [weak self] in
      do { try await stream.write(frame.encoded) } catch { if self?.stream === stream { self?.disconnect() } }
    }
  }

  private func receive(_ frame: RDClipFrame) {
    guard canTransfer else {
      cancel()
      if frame.kind == .offer { send(.init(.cancel, frame.id)) }
      return
    }
    if frame.kind == .offer {
      cancel()
      guard let image = try? JSONDecoder().decode(RDClipImage.self, from: frame.data), image.kind == "image" else {
        return
      }
      guard image.supported, (1...RDClipImage.maxBytes).contains(frame.value) else {
        return send(.init(.cancel, frame.id))
      }
      let item = Transfer(frame.id, expectedChange: board.changeCount)
      item.image = image
      item.total = frame.value
      item.announced = true
      item.bytes.reserveCapacity(frame.value)
      start(item)
      send(.init(.want, item.id))
      return
    }
    guard let item = transfer, item.id == frame.id else { return }
    switch frame.kind {
    case .offer: break
    case .cancel: clear()
    case .want:
      guard item.change != nil, item.announced, !item.started else { return }
      item.started = true
      transmit(item)
    case .content:
      guard let expectedChange = item.expectedChange, let image = item.image else { return }
      guard frame.value == item.offset, item.offset + frame.data.count <= item.total else { return cancelTransfer() }
      item.bytes.append(frame.data)
      item.offset += frame.data.count
      progress(item)
      guard item.offset == item.total, let stream, let session else { return }
      guard board.changeCount == expectedChange else { return cancelTransfer() }
      work = Task { [weak self, board] in
        guard await image.matches(item.bytes), !Task.isCancelled, self?.transfer === item,
          self?.canTransfer == true, board.changeCount == expectedChange,
          let change = await board.writeImage(
            item.bytes, type: image.type, expectedChange: expectedChange,
            ifCurrent: { session.canShareImage(on: stream) })
        else {
          if self?.transfer === item { self?.cancelTransfer() }
          return
        }
        guard let self, self.transfer === item, self.canTransfer else { return }
        self.share.took(change: change)
        self.clear()
      }
    }
  }

  private func transmit(_ item: Transfer) {
    guard let stream, let session else { return }
    // Only hand the mux a frame that fits the available credit. Otherwise cancellation
    // could leave the last frame waiting for credit and finish the paste after cancellation.
    work = Task { [weak self] in
      while let self, self.transfer === item, self.canTransfer, item.offset < item.total {
        do { try await Task.sleep(for: .milliseconds(2)) } catch { return }
        guard self.transfer === item, self.canTransfer else { return }
        let count = min(item.total - item.offset, 8064, stream.sendCredit - 16)
        guard count > 0, self.pace.allow(count + 16) else { continue }
        let end = item.offset + count
        let last = end == item.total
        let frame = RDClipFrame(.content, item.id, value: item.offset, data: item.bytes.subdata(in: item.offset..<end))
        do {
          let focus = item.focus
          let sent = try await stream.write(
            frame.encoded,
            ifReady: {
              guard session.canShareImage(on: stream) else { return false }
              guard last else { return true }
              let waiting = item.waitForClick.withLock { $0 }
              return session.clipboardInputSent(after: waiting ? focus : nil)
            }
          ) {
            if last { item.sentLast.withLock { $0 = true } }
          }
          if !sent { continue }
        } catch {
          // Cancelling a blocked writer leaves the stream available for CANCEL and the next image.
          if !Task.isCancelled, self.stream === stream { self.disconnect() }
          return
        }
        guard self.transfer === item else { return }
        item.offset = end
        self.progress(item)
        if end == item.total { item.bytes = Data() }
      }
    }
  }

  private func start(_ item: Transfer) {
    transfer = item
    timer = Task { [weak self] in
      do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
      guard let self, self.transfer === item else { return }
      self.shown = item.percent
      self.onNotice?(.progress(item.percent))
    }
  }

  private func progress(_ item: Transfer) {
    guard shown != nil, shown != item.percent else { return }
    shown = item.percent
    onNotice?(.progress(item.percent))
  }

  public func cancel() {
    discardPastes()
    cancelTransfer()
  }

  /// Whoever controls the computer next may copy something else there.
  private func loseControl() {
    cancel()
    share.forgetCopies()
  }

  private func endPasteWindow() {
    if let viewer, let change = session?.endPasteWindow(for: viewer) { share.forgetUnsentText(change) }
  }

  private func discardPastes() {
    endPasteWindow()
    pasteGeneration &+= 1
    for paste in pastes { paste.stop() }
    pastes.removeAll()
  }

  private func cancelTransfer() {
    let item = transfer
    clear()
    if let item, item.announced { send(.init(.cancel, item.id)) }
  }

  private func clear() {
    timer?.cancel()
    timer = nil
    work?.cancel()
    work = nil
    transfer?.bytes = Data()
    transfer = nil
    if shown != nil {
      shown = nil
      onNotice?(nil)
    }
  }
}
