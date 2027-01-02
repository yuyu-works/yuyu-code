import SwiftUI
import UIKit
import YuyuKit

/// Manage sheet ("Shortcuts") and Add/Edit sheet ("Add a shortcut").
/// Only one edit can be outstanding at a time; the confirmed table stays still while saving.
struct RemoteDesktopShortcutEditor: View {
  private typealias Shortcut = RemoteDesktopShortcut
  let stream: RemoteDesktopStream
  @Environment(\.dismiss) private var dismiss
  @Bindable var editor: RemoteDesktopShortcutStore.Editor
  @FocusState private var focus: Field?
  @State private var autoFilledName: String?
  @State private var keyGridWidth: CGFloat = 0

  private enum Field { case name }

  private var store: RemoteDesktopShortcutStore { stream.shortcuts }
  private var mac: Bool { stream.hostIsMacOS }
  private var groups: RemoteDesktopShortcutList.Groups { store.groups }
  private var full: Bool { groups.isFull }
  private var accent: Color { Color(red: 0.498, green: 0.690, blue: 1) }

  private var selectedKey: Shortcut.Key? {
    editor.draft.key(isMac: mac)
  }

  private var targetMissingBeforeNotice: Bool {
    guard let id = editor.editingId, !editor.deletedElsewhere else { return false }
    return !groups.all.contains(where: { $0.id == id })
  }

  private var isDuplicateKey: Bool {
    guard let key = selectedKey, !targetMissingBeforeNotice, !editor.showDeletedNotice else { return false }
    return RemoteDesktopShortcutList.isDuplicate(
      key, in: store.items, isMac: mac,
      excluding: editor.deletedElsewhere ? nil : editor.editingId,
      nameChanged: editor.nameEdited, atHand: editor.atHand)
  }

  private var canSaveDraft: Bool {
    guard stream.canManageShortcuts, store.isReady, !store.isSaving, let key = selectedKey else { return false }
    if targetMissingBeforeNotice || editor.showDeletedNotice { return key.isValid(isMac: mac) }
    if (editor.mode == .add || editor.deletedElsewhere) && full { return false }
    if isDuplicateKey { return false }
    return key.isValid(isMac: mac)
  }

  var body: some View {
    VStack(spacing: 0) {
      header
      if !editor.isComposing, store.isReady, store.failure == .save {
        Text("Couldn’t save. Try again.", tableName: "Yuyu")
          .font(.desktop(13.5, .medium))
          .foregroundStyle(Palette.dangerStrong)
          .padding(.horizontal, 16)
          .padding(.bottom, 6)
      }
      switch store.editorPage {
      case .composer:
        if store.isSaving || store.isReading {
          ProgressView().controlSize(.small).padding(.bottom, 6)
        } else if store.failure == .read || !store.isReady {
          retry
        }
        composer
      case .list:
        list
          .disabled(store.isSaving || !stream.canManageShortcuts)
          .allowsHitTesting(!store.isSaving)
          .opacity(store.isSaving ? 0.5 : 1)
          .overlay { if store.isSaving { ProgressView().controlSize(.small) } }
      case .loading:
        ProgressView().frame(maxHeight: .infinity)
      case .retry:
        retry
        Spacer()
      }
    }
    .padding(.top, 8)
    .tint(accent)
    .preferredColorScheme(.dark)
    .presentationBackground(Color(white: 0.11))
    .presentationCornerRadius(26)
    .presentationDragIndicator(editor.isComposing ? .hidden : .visible)
    .interactiveDismissDisabled(editor.isComposing)
    .presentationDetents([.fraction(0.92), .large])
    .presentationCompactAdaptation(.sheet)
  }

  private var retry: some View {
    Button {
      store.reload()
    } label: {
      Text("Couldn’t load. Try again.", tableName: "Yuyu")
        .font(.desktop(15, .medium))
        .foregroundStyle(accent)
        .frame(minHeight: 44)
        .padding(.horizontal, 16)
        .contentShape(Rectangle())
    }
  }

  // MARK: - Navigation Header

  private var header: some View {
    HStack(spacing: 8) {
      if editor.isComposing {
        Button {
          focus = nil
          store.cancelEditing()
        } label: {
          Text("Cancel")
            .foregroundStyle(accent)
            .frame(minWidth: 48, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
      } else {
        Button {
          dismiss()
        } label: {
          Text("Done")
            .foregroundStyle(accent)
            .frame(minWidth: 48, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
      }

      Group {
        if editor.mode == .add {
          Text("Add a shortcut", tableName: "Yuyu")
        } else {
          Text("Shortcuts")
        }
      }
      .font(.desktop(17, .semibold))
      .foregroundStyle(.white)
      .multilineTextAlignment(.center)
      .lineLimit(1)
      .minimumScaleFactor(0.8)
      .frame(maxWidth: .infinity)
      .accessibilityAddTraits(.isHeader)

      if editor.isComposing {
        Button {
          focus = nil
          _ = store.saveDraft(presetTitle: Shortcut.localizedTitle(for:))
        } label: {
          Text("Save (shortcut)", tableName: "Yuyu")
            .fontWeight(.semibold)
            .foregroundStyle(canSaveDraft ? accent : .white.opacity(0.35))
            .frame(minWidth: 48, minHeight: 44, alignment: .trailing)
            .contentShape(Rectangle())
        }
        .disabled(!canSaveDraft)
      } else {
        Button {
          autoFilledName = nil
          store.startAdding()
        } label: {
          Text("Add one (shortcut)", tableName: "Yuyu")
            .fontWeight(.semibold)
            .foregroundStyle(
              stream.canManageShortcuts && store.isReady && !store.isSaving && !full ? accent : .white.opacity(0.35))
            .frame(minWidth: 48, minHeight: 44, alignment: .trailing)
            .contentShape(Rectangle())
        }
        .disabled(!stream.canManageShortcuts || !store.isReady || store.isSaving || full)
      }
    }
    .font(.desktop(16))
    .padding(.horizontal, 16)
    .frame(minHeight: 52)
  }

  // MARK: - Manage List (Two Groups)

  private var list: some View {
    let hand = groups.hand
    let others = groups.others
    return List {
      if full {
        Section {
          Text("50 at most", tableName: "Yuyu")
            .font(.desktop(13, .medium))
            .foregroundStyle(.white.opacity(0.6))
            .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        }
      }

      if !hand.isEmpty {
        Section {
          ForEach(hand) { item in
            row(item, atHand: true)
              .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 8))
              .listRowBackground(Color.white.opacity(0.07))
              .deleteDisabled(true)
          }
          .onMove { source, destination in
            guard store.groups.hand == hand else { return }
            store.moveInHand(from: source, to: destination)
          }
        } header: {
          Text("At hand", tableName: "Yuyu")
            .font(.desktop(13, .medium))
            .foregroundStyle(.white.opacity(0.6))
            .textCase(nil)
        }
      }

      if !others.isEmpty {
        Section {
          ForEach(others) { item in
            row(item, atHand: false)
              .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 14))
              .listRowBackground(Color.white.opacity(0.07))
              .moveDisabled(true)
              .deleteDisabled(true)
          }
        } header: {
          Text("Others (shortcut group)", tableName: "Yuyu")
            .font(.desktop(13, .medium))
            .foregroundStyle(.white.opacity(0.6))
            .textCase(nil)
        }
      }
    }
    .environment(\.editMode, .constant(.active))
    .listStyle(.insetGrouped)
    .listSectionSpacing(14)
    .contentMargins(.top, 2, for: .scrollContent)
    .contentMargins(.horizontal, 16, for: .scrollContent)
    .scrollContentBackground(.hidden)
  }

  private func row(_ item: Shortcut, atHand: Bool) -> some View {
    let spoken = item.spokenTitle(mac: mac)
    let presentation = RemoteDesktopShortcutList.rowPresentation(
      title: item.title(mac: mac), symbol: item.symbol(mac: mac))
    return HStack(spacing: 4) {
      Button {
        if atHand { store.unpin(item.id) } else { store.pin(item.id) }
      } label: {
        Image(icon: atHand ? .minusCircle : .plusCircle)
          .font(Typography.icon(22))
          .foregroundStyle(.white.opacity(0.5))
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(
        atHand
          ? Text("Remove from At hand", tableName: "Yuyu")
          : Text("Keep at hand (action)", tableName: "Yuyu")
      )
      .accessibilityValue(Text(verbatim: spoken))

      Button {
        autoFilledName = nil
        store.startEditing(item, title: spoken)
      } label: {
        HStack(spacing: 8) {
          if let leadingTitle = presentation.leadingTitle {
            Text(verbatim: leadingTitle)
              .font(.desktop(16))
              .foregroundStyle(.white)
              .multilineTextAlignment(.leading)
              .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            if presentation.showsTrailingKeys {
              ShortcutKeyCapsView(key: item.key(isMac: mac), isMac: mac, fontSize: 14, iconSize: 15)
                .foregroundStyle(.white.opacity(0.55))
            }
          } else {
            ShortcutKeyCapsView(key: item.key(isMac: mac), isMac: mac, fontSize: 16, iconSize: 18)
              .foregroundStyle(.white)
            Spacer(minLength: 0)
          }
        }
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text(verbatim: presentation.accessibilityText))
      .accessibilityAddTraits(.isButton)
    }
    .frame(minHeight: 54)
  }

  // MARK: - Add / Edit Composer

  private var composer: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        preview

        if editor.showDeletedNotice {
          Text("This shortcut was deleted. Save again to add it as a new one.", tableName: "Yuyu")
            .font(.desktop(13, .medium))
            .foregroundStyle(Palette.dangerStrong)
            .padding(.horizontal, 4)
        } else if editor.saveError && store.isReady {
          Text("Couldn’t save. Try again.", tableName: "Yuyu")
            .font(.desktop(13, .medium))
            .foregroundStyle(Palette.dangerStrong)
            .padding(.horizontal, 4)
        } else if isDuplicateKey || editor.validationError == .duplicate {
          Text("You already have this one", tableName: "Yuyu")
            .font(.desktop(13, .medium))
            .foregroundStyle(Palette.dangerStrong)
            .padding(.horizontal, 4)
        } else if ((editor.mode == .add || editor.deletedElsewhere) && full) || editor.validationError == .full {
          Text("50 at most", tableName: "Yuyu")
            .font(.desktop(13, .medium))
            .foregroundStyle(Palette.dangerStrong)
            .padding(.horizontal, 4)
        }

        sectionLabel(Text("Hold (shortcut)", tableName: "Yuyu"))
        HStack(spacing: 8) {
          ForEach(RemoteDesktopShortcutDraft.pickerOrder, id: \.self) { modifierButton($0) }
        }

        sectionLabel(Text("Then press", tableName: "Yuyu"))
        RemoteDesktopChoices(
          selection: $editor.tab,
          choices: [
            .init(value: .lettersAndNumbers, name: Text("Letters and numbers", tableName: "Yuyu")),
            .init(value: .functionKeys, name: Text("Function keys", tableName: "Yuyu")),
            .init(value: .other, name: Text("Other")),
          ])
        .onChange(of: editor.tab) { _, _ in focus = nil }

        keyPicker

        nameRow
        keepAtHandRow

        if case .edit = editor.mode, !editor.deletedElsewhere {
          Button {
            guard stream.canManageShortcuts else { return }
            focus = nil
            _ = store.deleteEditing()
          } label: {
            Text("Delete (shortcut)", tableName: "Yuyu")
              .font(.desktop(16, .medium))
              .foregroundStyle(Palette.dangerStrong)
              .frame(maxWidth: .infinity, minHeight: 52)
              .background(
                Palette.dangerStrong.opacity(0.16), in: RoundedRectangle(cornerRadius: 14, style: .continuous)
              )
              .contentShape(Rectangle())
          }
          .buttonStyle(RemoteDesktopPressStyle())
          .disabled(!stream.canManageShortcuts || !store.isReady || store.isSaving)
          .padding(.top, 4)
        }
      }
      .disabled(store.isSaving)
      .opacity(store.isSaving ? 0.55 : 1)
      .padding(.horizontal, 16)
      .padding(.top, 4)
      .padding(.bottom, 24)
    }
    .scrollDismissesKeyboard(.interactively)
    .background {
      HardwareShortcutCaptureView(active: editor.isComposing && focus != .name && !store.isSaving) { usage, modifiers in
        guard editor.draft.recordHardwareKey(hidUsage: usage, modifiers: modifiers, isMac: mac) else { return false }
        if let code = editor.draft.code {
          editor.tab = RemoteDesktopShortcutDraft.tab(for: code)
        }
        afterDraftKeyChanged()
        return true
      }
      .frame(width: 0, height: 0)
      .accessibilityHidden(true)
    }
  }

  private func sectionLabel(_ text: Text) -> some View {
    text
      .font(.desktop(13, .medium))
      .foregroundStyle(.white.opacity(0.6))
      .padding(.horizontal, 4)
  }

  private var preview: some View {
    let modifiers = editor.draft.modifiers(isMac: mac)
    return ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) { previewCaps(modifiers: modifiers) }.fixedSize()
      BotChipFlow(spacing: 8) { previewCaps(modifiers: modifiers) }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 16)
    .frame(maxWidth: .infinity, minHeight: 104)
    .background(.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .onTapGesture { focus = nil }
  }

  @ViewBuilder private func previewCaps(modifiers: [RemoteDesktopModifier]) -> some View {
    ForEach(modifiers, id: \.self) { mod in
      previewCap {
        if mac {
          Image(icon: mod.macIcon).font(.system(size: 28, weight: .medium))
        } else {
          Text(verbatim: mod.shortcutSymbol(isMac: false)).font(.desktop(20, .medium))
        }
      }
    }
    if let code = editor.draft.code {
      let face = Shortcut.Key(code: code).visualMainFace(isMac: mac)
      previewCap {
        Text(verbatim: face)
          .font(.desktop(face.count <= 2 ? 24 : 18, .medium))
          .lineLimit(1)
          .minimumScaleFactor(0.75)
      }
    } else if modifiers.isEmpty {
      Text(verbatim: "—")
        .font(.desktop(22, .medium))
        .foregroundStyle(.white.opacity(0.35))
    }
  }

  private func previewCap(@ViewBuilder _ content: () -> some View) -> some View {
    let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
    return content()
      .foregroundStyle(.white)
      .padding(.horizontal, 12)
      .frame(minWidth: 56, minHeight: 56)
      .background(.white.opacity(0.14), in: shape)
      .overlay(shape.strokeBorder(.white.opacity(0.18), lineWidth: 0.75))
  }

  private func modifierButton(_ mod: RemoteDesktopModifier) -> some View {
    let on = editor.draft.hasModifier(mod)
    let title: String =
      switch mod {
      case .meta: mac ? "Command" : "Win"
      case .alt: mac ? "Option" : "Alt"
      case .ctrl: mac ? "Control" : "Ctrl"
      case .shift: "Shift"
      }
    return Button {
      focus = nil
      editor.draft.toggle(mod)
      afterDraftKeyChanged()
    } label: {
      VStack(spacing: 3) {
        if mac {
          Image(icon: mod.macIcon).font(.system(size: 20, weight: on ? .semibold : .medium))
        }
        Text(verbatim: title)
          .font(.desktop(mac ? 11.5 : 14, on ? .semibold : .medium))
          .lineLimit(1)
          .minimumScaleFactor(0.8)
      }
      .foregroundStyle(on ? Palette.onFill : .white.opacity(0.75))
      .frame(maxWidth: .infinity, minHeight: 56)
      .background(
        on ? Palette.control : .white.opacity(0.12),
        in: RoundedRectangle(cornerRadius: 12, style: .continuous)
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(RemoteDesktopPressStyle())
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  // MARK: - Key Picker (3 Tabs)

  @ViewBuilder private var keyPicker: some View {
    switch editor.tab {
    case .lettersAndNumbers:
      lettersAndNumbersGrid
    case .functionKeys:
      functionKeysGrid
    case .other:
      otherKeysGrid
    }
  }

  private static let qwertyRows: [[(code: String, face: String)]] = [
    ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"].map { ("Digit\($0)", $0) },
    ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"].map { ("Key\($0)", $0) },
    ["A", "S", "D", "F", "G", "H", "J", "K", "L"].map { ("Key\($0)", $0) },
    ["Z", "X", "C", "V", "B", "N", "M"].map { ("Key\($0)", $0) },
  ]

  private var lettersAndNumbersGrid: some View {
    let usable = min(keyGridWidth > 0 ? keyGridWidth : 343, 480)
    let keyWidth = max(24, floor((usable - 5 * 9) / 10))
    return VStack(spacing: 8) {
      ForEach(Array(Self.qwertyRows.enumerated()), id: \.offset) { _, row in
        HStack(spacing: 5) {
          ForEach(row, id: \.code) { key in
            let on = editor.draft.code == key.code
            Button {
              focus = nil
              editor.draft.select(key.code)
              afterDraftKeyChanged()
            } label: {
              Text(verbatim: key.face)
                .font(.desktop(19, on ? .semibold : .regular))
                .foregroundStyle(on ? Palette.onFill : .white)
                .frame(width: keyWidth, height: 44)
                .background(
                  on ? Palette.control : .white.opacity(0.12),
                  in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(RemoteDesktopPressStyle())
            .accessibilityAddTraits(on ? .isSelected : [])
          }
        }
      }
    }
    .frame(maxWidth: .infinity)
    .onGeometryChange(for: CGFloat.self) {
      $0.size.width
    } action: {
      keyGridWidth = $0
    }
  }

  private var functionKeysGrid: some View {
    let columns = Array(repeating: GridItem(.flexible(), spacing: 6), count: 6)
    return LazyVGrid(columns: columns, spacing: 8) {
      ForEach(1...24, id: \.self) { n in
        let code = "F\(n)"
        let on = editor.draft.code == code
        Button {
          focus = nil
          editor.draft.select(code)
          afterDraftKeyChanged()
        } label: {
          Text(verbatim: code)
            .font(.desktop(15, on ? .semibold : .medium))
            .foregroundStyle(on ? Palette.onFill : .white)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(
              on ? Palette.control : .white.opacity(0.12),
              in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(RemoteDesktopPressStyle())
        .accessibilityAddTraits(on ? .isSelected : [])
      }
    }
  }

  private static let otherKeys: [String] = [
    "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
    "Space", "Tab", "Escape", "Enter", "Backspace", "Delete",
    "Home", "End", "PageUp", "PageDown",
    "Backquote", "Minus", "Equal", "BracketLeft", "BracketRight",
    "Backslash", "Semicolon", "Quote", "Comma", "Period", "Slash",
  ]

  private var otherKeysGrid: some View {
    BotChipFlow(spacing: 6) {
      ForEach(Self.otherKeys, id: \.self) { code in
        let on = editor.draft.code == code
        Button {
          focus = nil
          editor.draft.select(code)
          afterDraftKeyChanged()
        } label: {
          otherKeyLabel(code)
            .font(.desktop(15, on ? .semibold : .medium))
            .foregroundStyle(on ? Palette.onFill : .white)
            .padding(.horizontal, 12)
            .frame(minWidth: 44, minHeight: 44)
            .background(
              on ? Palette.control : .white.opacity(0.12),
              in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(RemoteDesktopPressStyle())
        .accessibilityAddTraits(on ? .isSelected : [])
      }
    }
  }

  private func otherKeyLabel(_ code: String) -> Text {
    switch code {
    case "Space": Text("Space", tableName: "Yuyu")
    case "Tab": Text(verbatim: "Tab")
    case "Escape": Text(verbatim: "Esc")
    case "Enter": Text("Return")
    case "Backspace": Text("Backspace")
    case "Delete": Text(verbatim: mac ? "⌦" : "Del")
    default: Text(verbatim: Shortcut.Key(code: code).symbol(isMac: mac, space: ""))
    }
  }

  // MARK: - Name & Keep at Hand

  private var nameRow: some View {
    HStack(spacing: 14) {
      Text("Name (shortcut)", tableName: "Yuyu")
        .font(.desktop(15))
        .foregroundStyle(.white.opacity(0.6))
      TextField("", text: $editor.name)
        .font(.desktop(16))
        .foregroundStyle(.white)
        .frame(minWidth: 44, minHeight: 44)
        .accessibilityLabel(Text("Name (shortcut)", tableName: "Yuyu"))
        .focused($focus, equals: .name)
        .submitLabel(.done)
        .onChange(of: editor.name) { _, text in
          let clean = text.unicodeScalars.filter { $0.properties.generalCategory != .control }
          let limited = String(String.UnicodeScalarView(clean.prefix(Shortcut.nameLimit)))
          if limited != text {
            editor.name = limited
            return
          }
          if let auto = autoFilledName, text == auto {
            autoFilledName = nil
          } else {
            autoFilledName = nil
            editor.nameEdited = true
            editor.saveError = false
            editor.showDeletedNotice = false
          }
        }
    }
    .contentShape(Rectangle())
    .onTapGesture { focus = .name }
    .padding(.horizontal, 14)
    .frame(minHeight: 52)
    .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .padding(.top, 4)
  }

  private var keepAtHandRow: some View {
    Button {
      focus = nil
      editor.atHand.toggle()
      editor.saveError = false
      editor.showDeletedNotice = false
    } label: {
      HStack {
        Text("Keep at hand", tableName: "Yuyu")
          .font(.desktop(15))
          .foregroundStyle(.white)
        Spacer(minLength: 8)
        Toggle(isOn: .constant(editor.atHand)) { EmptyView() }
          .labelsHidden()
          .tint(Palette.switchOn)
          .allowsHitTesting(false)
      }
      .padding(.horizontal, 14)
      .frame(minHeight: 52)
      .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .contentShape(Rectangle())
    }
    .buttonStyle(RemoteDesktopPressStyle())
    .accessibilityRepresentation {
      Toggle(isOn: $editor.atHand) { Text("Keep at hand", tableName: "Yuyu") }
    }
  }

  private func afterDraftKeyChanged() {
    editor.validationError = nil
    editor.saveError = false
    editor.showDeletedNotice = false
    guard editor.mode == .add, !editor.nameEdited else { return }
    let recognized = selectedKey.flatMap { Shortcut.recognizedTitle(for: $0, mac: mac) } ?? ""
    if editor.name != recognized {
      autoFilledName = recognized
      editor.name = recognized
    }
  }
}

/// Captures external hardware keyboard presses on iPad/iPhone without bringing up the software keyboard.
private struct HardwareShortcutCaptureView: UIViewRepresentable {
  let active: Bool
  let onKey: (Int, [RemoteDesktopModifier]) -> Bool

  func makeUIView(context: Context) -> CaptureView {
    CaptureView(onKey: onKey)
  }

  func updateUIView(_ view: CaptureView, context: Context) {
    view.onKey = onKey
    view.active = active
    view.syncResponder()
  }

  final class CaptureView: UIView {
    var active = false
    var onKey: (Int, [RemoteDesktopModifier]) -> Bool

    init(onKey: @escaping (Int, [RemoteDesktopModifier]) -> Bool) {
      self.onKey = onKey
      super.init(frame: .zero)
      isUserInteractionEnabled = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var canBecomeFirstResponder: Bool { active }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      syncResponder()
    }

    func syncResponder() {
      if active, window != nil, !isFirstResponder {
        DispatchQueue.main.async { [weak self] in
          guard let self, self.active, self.window != nil, !self.isFirstResponder else { return }
          _ = self.becomeFirstResponder()
        }
      } else if !active, isFirstResponder {
        resignFirstResponder()
      }
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
      guard active else {
        super.pressesBegan(presses, with: event)
        return
      }
      var unhandled = Set<UIPress>()
      for press in presses {
        guard let key = press.key else {
          unhandled.insert(press)
          continue
        }
        let flags = key.modifierFlags
        var modifiers: [RemoteDesktopModifier] = []
        if flags.contains(.control) { modifiers.append(.ctrl) }
        if flags.contains(.alternate) { modifiers.append(.alt) }
        if flags.contains(.shift) { modifiers.append(.shift) }
        if flags.contains(.command) { modifiers.append(.meta) }
        if !onKey(Int(key.keyCode.rawValue), modifiers) {
          unhandled.insert(press)
        }
      }
      if !unhandled.isEmpty {
        super.pressesBegan(unhandled, with: event)
      }
    }
  }
}
