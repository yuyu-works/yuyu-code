import Observation
import SwiftUI
import UIKit
import YuyuKit

/// The phone's keyboard at work on the computer: what it types goes there at once, and a row of the
/// computer's own keys sits on top of it.
struct RemoteDesktopKeyboard: View {
  let stream: RemoteDesktopStream
  @Binding var isUp: Bool
  /// Where the row of keys starts, for the picture to make room.
  @Binding var top: CGFloat?

  @State private var typing = RemoteDesktopTyping()

  static let rowHeight: CGFloat = 56
  private static let gap: CGFloat = 6
  private static let margin: CGFloat = 8

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Spacer(minLength: 0)
      if isUp {
        if !typing.composing.isEmpty { composing }
        row
          .onGeometryChange(for: CGFloat.self) {
            $0.frame(in: .global).minY
          } action: {
            top = $0
          }
          .onDisappear { top = nil }
      }
    }
    .frame(maxWidth: .infinity)
    .background(alignment: .bottom) {
      TypingField(stream: stream, typing: typing, isUp: $isUp)
        .frame(width: 1, height: 1)
        .opacity(0.02)
        .accessibilityHidden(true)
    }
  }

  /// A word still being put together, which the computer does not have yet.
  private var composing: some View {
    Text(verbatim: typing.composing)
      .font(.desktop(17, .medium))
      .foregroundStyle(.white)
      .lineLimit(1)
      .truncationMode(.head)
      .padding(.horizontal, 14)
      .padding(.vertical, 7)
      .background(Color(white: 0.17), in: Capsule())
      .overlay(Capsule().strokeBorder(.white.opacity(0.2), lineWidth: 0.75))
      .padding(.horizontal, 10)
  }

  private var row: some View {
    HStack(spacing: 0) {
      ScrollView(.horizontal) {
        HStack(spacing: Self.gap) {
          ForEach(modifiers, id: \.self) { modifier($0) }
          key("Esc", says: "Escape") { stream.sendKey(code: "Escape") }
          key("Tab", says: "Tab") { stream.sendKey(code: "Tab") }
          key("⏎", says: "Return") { typing.enter(stream) }
          held(cap("⌫"), says: "Backspace") { typing.backspace(stream, with: $0) }
          arrow(.arrowLeft, "ArrowLeft", says: "Left arrow")
          arrow(.arrowUp, "ArrowUp", says: "Up arrow")
          arrow(.arrowDown, "ArrowDown", says: "Down arrow")
          arrow(.arrowRight, "ArrowRight", says: "Right arrow")
        }
        .padding(.horizontal, Self.margin)
      }
      .scrollIndicators(.hidden)

      Rectangle()
        .fill(.white.opacity(0.14))
        .frame(width: 0.75, height: 28)
      Button {
        isUp = false
      } label: {
        Image(icon: .chevronDown)
          .font(.system(size: 22, weight: .medium))
          .foregroundStyle(.white)
          .frame(width: 54, height: Self.rowHeight)
          .contentShape(Rectangle())
      }
      .buttonStyle(RemoteDesktopPressStyle())
      .accessibilityLabel("Hide keyboard")
    }
    .frame(height: Self.rowHeight)
    .background(Color(white: 0.11), ignoresSafeAreaEdges: [.bottom, .horizontal])
  }

  // MARK: - Keys

  private func face(_ content: some View, fill: Color = .white.opacity(0.12), edge: Color = .white.opacity(0.14))
    -> some View
  {
    let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
    return
      content
      .foregroundStyle(.white)
      .padding(.horizontal, 4)
      .containerRelativeFrame(.horizontal) { room, _ in Self.keyWidth(in: room) }
      .frame(height: 44)
      .background(fill, in: shape)
      .overlay(shape.strokeBorder(edge, lineWidth: 0.75))
      .frame(height: Self.rowHeight)
      .contentShape(Rectangle())
  }

  /// The least a finger needs, or up to 54 where the row would seem to end at the edge of the
  /// screen: a key cut there shows that more follow.
  private static func keyWidth(in room: CGFloat) -> CGFloat {
    let least = RemoteDesktopLayout.touch
    guard margin * 2 + least * 12 + gap * 11 > room else { return least }
    return stride(from: least, through: 54, by: 0.5).first { width in
      (0.3...0.7).contains((room - margin).truncatingRemainder(dividingBy: width + gap) / width)
    } ?? least
  }

  private func cap(_ text: String, _ weight: UIFont.Weight = .medium) -> some View {
    Text(verbatim: text).font(.desktop(14, weight)).lineLimit(1).minimumScaleFactor(0.75)
  }

  private func key(_ text: String, says name: LocalizedStringKey, action: @escaping () -> Void) -> some View {
    Button(action: action) { face(cap(text)) }
      .buttonStyle(RemoteDesktopPressStyle())
      .accessibilityLabel(name)
  }

  private func held(
    _ cap: some View, says name: LocalizedStringKey, action: @escaping ([RemoteDesktopModifier]) -> Void
  ) -> some View {
    HeldKey(modifiers: { stream.stickyModifiers.activeModifiers }, action: action, face: face(cap))
      .accessibilityLabel(name)
  }

  private func arrow(_ icon: ImageResource, _ code: String, says name: LocalizedStringKey) -> some View {
    held(Image(icon: icon).font(.system(size: 18, weight: .medium)), says: name) {
      stream.sendKey(code: code, extraModifiers: $0)
    }
  }

  /// One tap holds a modifier for the next key or click, two lock it.
  private func modifier(_ modifier: RemoteDesktopModifier) -> some View {
    let state = stream.stickyModifiers.state(for: modifier)
    return Button {
      stream.stickyModifiers.tap(modifier, at: ProcessInfo.processInfo.systemUptime)
    } label: {
      face(
        cap(of: modifier),
        fill: state == .off ? .white.opacity(0.12) : Palette.switchOn.opacity(state == .locked ? 1 : 0.7),
        edge: .white.opacity(state == .off ? 0.14 : 0.5)
      )
      .overlay(alignment: .topTrailing) {
        if state == .locked {
          Circle().fill(.white).frame(width: 6, height: 6).padding(.top, 11).padding(.trailing, 5)
        }
      }
    }
    .buttonStyle(RemoteDesktopPressStyle())
    .accessibilityLabel(Text(verbatim: name(of: modifier)))
    .accessibilityValue(
      state == .locked ? Text("Locked") : state == .armed ? Text("Active") : Text("Off")
    )
    .accessibilityHint("Tap for next key or click. Double-tap to lock.")
  }

  private var modifiers: [RemoteDesktopModifier] {
    stream.hostIsMacOS ? [.meta, .alt, .ctrl, .shift] : [.ctrl, .alt, .shift, .meta]
  }

  /// The Mac's signs are drawn, since a font has some of them smaller than the others.
  @ViewBuilder
  private func cap(of modifier: RemoteDesktopModifier) -> some View {
    if stream.hostIsMacOS {
      let sign: ImageResource =
        switch modifier {
        case .meta: .keyCommand
        case .alt: .keyOption
        case .ctrl: .keyControl
        case .shift: .keyShift
        }
      Image(icon: sign).font(.system(size: 21))
    } else {
      let word =
        switch modifier {
        case .meta: "Win"
        case .alt: "Alt"
        case .ctrl: "Ctrl"
        case .shift: "Shift"
        }
      cap(word, .semibold)
    }
  }

  private func name(of modifier: RemoteDesktopModifier) -> String {
    let mac = stream.hostIsMacOS
    return switch modifier {
    case .meta: mac ? String(localized: "Command") : "Windows"
    case .alt: mac ? String(localized: "Option") : "Alt"
    case .ctrl: String(localized: "Control")
    case .shift: String(localized: "Shift")
    }
  }
}

/// A key that goes on while it is held, as a computer's own do, with the modifiers that waited when
/// the finger came down. SwiftUI's repeating button takes more than a second to start.
private struct HeldKey<Face: View>: View {
  let modifiers: () -> [RemoteDesktopModifier]
  let action: ([RemoteDesktopModifier]) -> Void
  let face: Face
  @State private var isDown = false
  /// It went on, so letting go adds nothing.
  @State private var wentOn = false

  var body: some View {
    Button {
      if !wentOn { action([]) }
    } label: {
      face
    }
    .buttonStyle(RemoteDesktopPressStyle { isDown = $0 })
    .task(id: isDown) {
      wentOn = false
      guard isDown else { return }
      let modifiers = modifiers()
      try? await Task.sleep(for: .seconds(0.4))
      while !Task.isCancelled {
        wentOn = true
        action(modifiers)
        try? await Task.sleep(for: .seconds(0.08))
      }
    }
  }
}

/// What the phone's keyboard is in the middle of.
@Observable
final class RemoteDesktopTyping {
  /// The letters of a word still being put together, as in Chinese.
  fileprivate(set) var composing = ""
  @ObservationIgnored fileprivate weak var field: TypingTextField?

  /// Takes a letter off the word being put together, or presses the key on the computer.
  func backspace(_ stream: RemoteDesktopStream, with modifiers: [RemoteDesktopModifier]) {
    if composing.isEmpty {
      stream.sendKey(code: "Backspace", extraModifiers: modifiers)
    } else {
      field?.deleteBackward()
    }
  }

  /// Ends the word being put together with its letters as they are, or presses the key on the computer.
  func enter(_ stream: RemoteDesktopStream) {
    if composing.isEmpty { stream.sendKey(code: "Enter") } else { field?.keepLetters() }
  }
}

/// Holds the keyboard up without being seen, since what is typed shows on the computer.
private struct TypingField: UIViewRepresentable {
  let stream: RemoteDesktopStream
  let typing: RemoteDesktopTyping
  @Binding var isUp: Bool

  func makeUIView(context: Context) -> TypingTextField {
    let field = TypingTextField(stream: stream, typing: typing)
    typing.field = field
    return field
  }

  func updateUIView(_ field: TypingTextField, context: Context) {
    field.onClose = { if isUp { isUp = false } }
    if isUp, !field.isFirstResponder {
      DispatchQueue.main.async { [weak field] in _ = field?.becomeFirstResponder() }
    } else if !isUp, field.isFirstResponder {
      field.resignFirstResponder()
    }
  }
}

fileprivate final class TypingTextField: UITextField, UITextFieldDelegate {
  private let stream: RemoteDesktopStream
  private let typing: RemoteDesktopTyping
  /// What the computer has of the text in the field.
  private var sent = ""
  private var isStartingOver = false
  var onClose: () -> Void = {}

  init(stream: RemoteDesktopStream, typing: RemoteDesktopTyping) {
    self.stream = stream
    self.typing = typing
    super.init(frame: .zero)
    delegate = self
    isAccessibilityElement = false
    accessibilityElementsHidden = true
    addTarget(self, action: #selector(changed), for: .editingChanged)
    textColor = .clear
    tintColor = .clear
    keyboardAppearance = .dark
    returnKeyType = .default
    // A computer takes what is typed as it is: a command or a name must not be corrected.
    autocorrectionType = .no
    autocapitalizationType = .none
    spellCheckingType = .no
    smartQuotesType = .no
    smartDashesType = .no
    smartInsertDeleteType = .no
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  /// It is larger than it is told to be and lies under the toolbar's keys, which take the finger.
  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool { false }

  /// With an empty field too, the keyboard's delete key goes on while it is held.
  override var hasText: Bool { true }

  override func deleteBackward() {
    if markedTextRange == nil, text?.isEmpty ?? true {
      stream.sendKey(code: "Backspace")
    } else {
      super.deleteBackward()
    }
  }

  func keepLetters() {
    unmarkText()
    changed()
  }

  /// Brings the computer's text to the field's: a keyboard may also take back what it typed, as
  /// dictation does once it has heard the rest.
  @objc private func changed() {
    guard !isStartingOver else { return }
    if let marked = markedTextRange {
      let letters = text(in: marked) ?? ""
      if stream.stickyModifiers.hasActiveModifiers, letters.count == 1, letters.first?.isASCII == true {
        // For a modifier that waits, a letter is a shortcut, not the start of a word.
        start(over: sent)
        stream.sendText(letters)
      } else {
        typing.composing = letters
      }
      return
    }
    typing.composing = ""
    let now = text ?? ""
    let kept = zip(now, sent).prefix { $0 == $1 }.count
    for _ in 0..<(sent.count - kept) { stream.sendKey(code: "Backspace") }
    let added = String(now.dropFirst(kept))
    if !added.isEmpty { stream.sendText(added) }
    sent = now
    if sent.count > 400 { start(over: "") }
  }

  private func start(over text: String) {
    isStartingOver = true
    defer { isStartingOver = false }
    sent = text
    typing.composing = ""
    unmarkText()
    self.text = text
  }

  func textFieldDidChangeSelection(_ textField: UITextField) {
    // The computer's caret is past all that was typed, so the field's stays there too.
    guard markedTextRange == nil, let end = textRange(from: endOfDocument, to: endOfDocument),
      selectedTextRange != end
    else { return }
    selectedTextRange = end
  }

  func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    // A word still being put together takes the key for itself.
    guard markedTextRange == nil else { return true }
    start(over: "")
    stream.sendKey(code: "Enter")
    return false
  }

  func textFieldDidEndEditing(_ textField: UITextField) {
    start(over: "")
    onClose()
  }

  // MARK: - External Keyboard

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    let rest = forward(presses, .down)
    if !rest.isEmpty { super.pressesBegan(rest, with: event) }
  }

  override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    let rest = forward(presses, .up)
    if !rest.isEmpty { super.pressesEnded(rest, with: event) }
  }

  override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    let rest = forward(presses, .up)
    if !rest.isEmpty { super.pressesCancelled(rest, with: event) }
  }

  /// Sends the keys that type nothing, and shortcuts. Returns the ones that are left to the field.
  private func forward(_ presses: Set<UIPress>, _ action: RemoteDesktopInputEvent.KeyAction) -> Set<UIPress> {
    guard markedTextRange == nil else { return presses }
    return presses.filter { press in
      guard let key = press.key else { return true }
      let held = key.modifierFlags
      let isShortcut = held.contains(.command) || held.contains(.control)
      guard let code = Self.code(of: key.keyCode) ?? (isShortcut ? Self.letterOrDigit(key.keyCode) : nil) else {
        return true
      }
      var modifiers: [RemoteDesktopModifier] = []
      if held.contains(.command) { modifiers.append(.meta) }
      if held.contains(.control) { modifiers.append(.ctrl) }
      if held.contains(.alternate) { modifiers.append(.alt) }
      if held.contains(.shift) { modifiers.append(.shift) }
      stream.sendKeyboardKey(code: code, action: action, modifiers: modifiers)
      return false
    }
  }

  private static func code(of key: UIKeyboardHIDUsage) -> String? {
    switch key {
    case .keyboardEscape: "Escape"
    case .keyboardTab: "Tab"
    case .keyboardUpArrow: "ArrowUp"
    case .keyboardDownArrow: "ArrowDown"
    case .keyboardLeftArrow: "ArrowLeft"
    case .keyboardRightArrow: "ArrowRight"
    case .keyboardDeleteForward: "Delete"
    case .keyboardHome: "Home"
    case .keyboardEnd: "End"
    case .keyboardPageUp: "PageUp"
    case .keyboardPageDown: "PageDown"
    default: nil
    }
  }

  private static func letterOrDigit(_ key: UIKeyboardHIDUsage) -> String? {
    let letters = UIKeyboardHIDUsage.keyboardA.rawValue...UIKeyboardHIDUsage.keyboardZ.rawValue
    let digits = UIKeyboardHIDUsage.keyboard1.rawValue...UIKeyboardHIDUsage.keyboard0.rawValue
    if letters.contains(key.rawValue) {
      return "Key" + String(UnicodeScalar(UInt8(65 + key.rawValue - letters.lowerBound)))
    }
    return digits.contains(key.rawValue) ? "Digit\((key.rawValue - digits.lowerBound + 1) % 10)" : nil
  }
}
