import SwiftUI
import UIKit
import YuyuKit

/// Manage sheet ("Shortcuts") and Add/Edit sheet ("Add a shortcut").
/// Only one edit can be outstanding at a time; the confirmed table stays still while saving.
struct RemoteDesktopShortcutEditor: View {
  private typealias Shortcut = RemoteDesktopShortcut
  let stream: RemoteDesktopStream
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @Bindable var editor: RemoteDesktopShortcutStore.Editor
  @State private var nameFocused = false
  @State private var keyGridWidth: CGFloat = 0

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
          nameFocused = false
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
          nameFocused = false
          editor.name = Shortcut.clipNameInput(editor.name, isComposing: false)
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
    .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] + 48 }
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
        .onChange(of: editor.tab) { _, _ in nameFocused = false }

        keyPicker

        nameRow
        keepAtHandRow

        if case .edit = editor.mode, !editor.deletedElsewhere {
          Button {
            guard stream.canManageShortcuts else { return }
            nameFocused = false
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
      HardwareShortcutCaptureView(
        active: editor.isComposing && !nameFocused && !store.isSaving,
        onKey: { usage, modifiers in
          guard editor.draft.recordHardwareKey(hidUsage: usage, modifiers: modifiers, isMac: mac) else { return false }
          if let code = editor.draft.code {
            editor.tab = RemoteDesktopShortcutDraft.tab(for: code)
          }
          afterDraftKeyChanged()
          return true
        },
        onRelease: { released in
          stream.releaseKeyboardKeys(cancelled: Set(released))
        }
      )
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
    .onTapGesture { nameFocused = false }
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
      nameFocused = false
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
              nameFocused = false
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
          nameFocused = false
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
          nameFocused = false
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
      ShortcutNameField(
        text: $editor.name,
        isFocused: $nameFocused,
        disabled: store.isSaving,
        dynamicTypeSize: dynamicTypeSize,
        accessibilityLabel: RemoteDesktopText.string("Name (shortcut)"),
        onUserEdit: { _ in
          editor.nameEdited = true
          editor.saveError = false
          editor.showDeletedNotice = false
        }
      )
      .frame(minWidth: 44, maxWidth: .infinity, minHeight: 44)
    }
    .contentShape(Rectangle())
    .onTapGesture {
      guard !store.isSaving else { return }
      nameFocused = true
    }
    .padding(.horizontal, 14)
    .frame(minHeight: 52)
    .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .padding(.top, 4)
  }

  private var keepAtHandRow: some View {
    Button {
      nameFocused = false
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
      editor.name = recognized
    }
  }
}

/// UIKit-backed shortcut name field that defers 24-character clipping while IME marked text is active.
private struct ShortcutNameField: UIViewRepresentable {
  @Binding var text: String
  @Binding var isFocused: Bool
  let disabled: Bool
  let dynamicTypeSize: DynamicTypeSize
  let accessibilityLabel: String
  let onUserEdit: (String) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

  func makeUIView(context: Context) -> UITextField {
    let field = UITextField(frame: .zero)
    field.delegate = context.coordinator
    field.addTarget(context.coordinator, action: #selector(Coordinator.editingChanged(_:)), for: .editingChanged)
    field.textColor = .white
    field.tintColor = UIColor(red: 0.498, green: 0.690, blue: 1, alpha: 1)
    field.keyboardAppearance = .dark
    field.returnKeyType = .done
    field.borderStyle = .none
    field.backgroundColor = .clear
    field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    field.setContentHuggingPriority(.defaultLow, for: .horizontal)
    field.font = Typography.system(16, .regular, like: .caption1, largest: 1.3, at: dynamicTypeSize)
    field.accessibilityLabel = accessibilityLabel
    field.isEnabled = !disabled
    field.text = text
    return field
  }

  func updateUIView(_ field: UITextField, context: Context) {
    context.coordinator.parent = self
    field.font = Typography.system(16, .regular, like: .caption1, largest: 1.3, at: dynamicTypeSize)
    field.accessibilityLabel = accessibilityLabel
    field.isEnabled = !disabled
    if field.markedTextRange == nil, field.text != text {
      context.coordinator.isProgrammatic = true
      field.text = text
      context.coordinator.isProgrammatic = false
    }
    if isFocused && !disabled {
      if field.window != nil && !field.isFirstResponder {
        DispatchQueue.main.async { [weak field] in
          guard let field, field.window != nil, field.isEnabled, !field.isFirstResponder else { return }
          _ = field.becomeFirstResponder()
        }
      }
    } else if field.isFirstResponder {
      field.resignFirstResponder()
    }
  }

  @MainActor final class Coordinator: NSObject, UITextFieldDelegate {
    var parent: ShortcutNameField
    var isProgrammatic = false

    init(parent: ShortcutNameField) {
      self.parent = parent
    }

    @objc func editingChanged(_ field: UITextField) {
      guard !isProgrammatic else { return }
      let raw = field.text ?? ""
      let isComposing = field.markedTextRange != nil
      let clipped = RemoteDesktopShortcut.clipNameInput(raw, isComposing: isComposing)
      if !isComposing, clipped != raw {
        let caret = field.selectedTextRange.map { field.offset(from: field.beginningOfDocument, to: $0.end) }
        isProgrammatic = true
        field.text = clipped
        isProgrammatic = false
        if let caret,
          let position = field.position(
            from: field.beginningOfDocument, offset: min(caret, clipped.utf16.count))
        {
          field.selectedTextRange = field.textRange(from: position, to: position)
        }
      }
      parent.text = clipped
      parent.onUserEdit(clipped)
    }

    func textFieldDidBeginEditing(_ textField: UITextField) {
      if !parent.isFocused {
        DispatchQueue.main.async { [weak self] in
          guard let self else { return }
          self.parent.isFocused = true
        }
      }
    }

    func textFieldDidEndEditing(_ textField: UITextField) {
      let raw = textField.text ?? ""
      let clipped = RemoteDesktopShortcut.clipNameInput(raw, isComposing: false)
      if clipped != raw {
        isProgrammatic = true
        textField.text = clipped
        isProgrammatic = false
      }
      let needsTextSync = parent.text != clipped
      let needsFocusSync = parent.isFocused
      if needsTextSync || needsFocusSync {
        DispatchQueue.main.async { [weak self] in
          guard let self else { return }
          if needsTextSync, self.parent.text != clipped {
            self.parent.text = clipped
            self.parent.onUserEdit(clipped)
          }
          if needsFocusSync, self.parent.isFocused {
            self.parent.isFocused = false
          }
        }
      }
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
      guard textField.markedTextRange == nil else { return true }
      textField.resignFirstResponder()
      return false
    }
  }
}

/// Captures external hardware keyboard presses on iPad/iPhone without bringing up the software keyboard.
private struct HardwareShortcutCaptureView: UIViewRepresentable {
  let active: Bool
  let onKey: (Int, [RemoteDesktopModifier]) -> Bool
  let onRelease: ([Int]) -> Void

  func makeUIView(context: Context) -> CaptureView {
    CaptureView(onKey: onKey, onRelease: onRelease)
  }

  func updateUIView(_ view: CaptureView, context: Context) {
    view.onKey = onKey
    view.onRelease = onRelease
    view.active = active
    view.syncResponder()
  }

  static func dismantleUIView(_ view: CaptureView, coordinator: ()) {
    view.teardown()
  }

  final class CaptureView: UIView {
    var active = false
    var onKey: (Int, [RemoteDesktopModifier]) -> Bool
    var onRelease: ([Int]) -> Void
    private var capture = RemoteDesktopShortcutKeyCapture()
    private var resignObserver: NSObjectProtocol?

    init(onKey: @escaping (Int, [RemoteDesktopModifier]) -> Bool, onRelease: @escaping ([Int]) -> Void) {
      self.onKey = onKey
      self.onRelease = onRelease
      super.init(frame: .zero)
      isUserInteractionEnabled = false
      resignObserver = NotificationCenter.default.addObserver(
        forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.releaseHeldKeys() }
      }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func teardown() {
      if let resignObserver {
        NotificationCenter.default.removeObserver(resignObserver)
        self.resignObserver = nil
      }
      releaseHeldKeys()
    }

    override var canBecomeFirstResponder: Bool { active }

    override func willMove(toWindow newWindow: UIWindow?) {
      super.willMove(toWindow: newWindow)
      if newWindow == nil { releaseHeldKeys() }
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      syncResponder()
    }

    @discardableResult
    override func resignFirstResponder() -> Bool {
      let resigned = super.resignFirstResponder()
      releaseHeldKeys()
      return resigned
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

    private func releaseHeldKeys() {
      let released = capture.loseFocus()
      if !released.isEmpty { onRelease(released) }
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
      var unhandled = Set<UIPress>()
      for press in presses {
        guard let key = press.key else {
          unhandled.insert(press)
          continue
        }
        let usage = Int(key.keyCode.rawValue)
        let flags = key.modifierFlags
        var modifiers: [RemoteDesktopModifier] = []
        if flags.contains(.control) { modifiers.append(.ctrl) }
        if flags.contains(.alternate) { modifiers.append(.alt) }
        if flags.contains(.shift) { modifiers.append(.shift) }
        if flags.contains(.command) { modifiers.append(.meta) }
        if !capture.begin(usage: usage, active: active, record: { onKey(usage, modifiers) }) {
          unhandled.insert(press)
        }
      }
      if !unhandled.isEmpty {
        super.pressesBegan(unhandled, with: event)
      }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
      var unhandled = Set<UIPress>()
      for press in presses {
        guard let key = press.key, capture.end(usage: Int(key.keyCode.rawValue)) else {
          unhandled.insert(press)
          continue
        }
      }
      if !unhandled.isEmpty {
        super.pressesEnded(unhandled, with: event)
      }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
      var unhandled = Set<UIPress>()
      for press in presses {
        guard let key = press.key, capture.end(usage: Int(key.keyCode.rawValue)) else {
          unhandled.insert(press)
          continue
        }
      }
      if !unhandled.isEmpty {
        super.pressesCancelled(unhandled, with: event)
      }
    }
  }
}
