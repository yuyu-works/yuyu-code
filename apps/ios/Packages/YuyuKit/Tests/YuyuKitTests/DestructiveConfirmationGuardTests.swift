import Foundation
import Testing

/// Guards that destructive actions in iOS management views ask for explicit confirmation before
/// deleting files or data on the host computer.
@Suite("DestructiveConfirmationGuard")
struct DestructiveConfirmationGuardTests {
  private static let iosRoot = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()

  private func read(_ relativePath: String) throws -> String {
    try String(contentsOf: Self.iosRoot.appendingPathComponent(relativePath), encoding: .utf8)
  }

  private func slice(_ source: String, from startMarker: String, to endMarker: String? = nil) throws -> String {
    let start = try #require(source.range(of: startMarker), "Missing marker: \(startMarker)").lowerBound
    if let endMarker {
      let rest = source[start...]
      let end = try #require(rest.range(of: endMarker), "Missing end marker: \(endMarker)").lowerBound
      return String(source[start..<end])
    }
    return String(source[start...])
  }

  @Test func deletingRoleFromContextMenuAsksConfirmationFirst() throws {
    let source = try read("YuyuCode/Hosts/RolesPage.swift")
    let rolesPage = try slice(source, from: "struct RolesPage:", to: "struct RoleStarter:")
    #expect(rolesPage.contains("@State private var confirm: Confirmation?"))
    #expect(rolesPage.contains(".confirmation($confirm)"))

    let menu = try slice(rolesPage, from: ".contextMenu {", to: "} header:")
    #expect(menu.contains("askRemove(role)"))
    #expect(!menu.contains("remove(role)"))

    let askRemove = try slice(rolesPage, from: "private func askRemove(_ role: EditableRole)", to: "private func remove(_ role: EditableRole)")
    #expect(askRemove.contains("Confirmation("))
    #expect(askRemove.contains("Delete “\\(role.title)”?"))
    #expect(askRemove.contains("Its file is removed from \\(host.displayName). Sessions using it keep its name until you switch them."))
    #expect(askRemove.contains("remove(role)"))
  }

  @Test func idleBotsSheetConfirmsBeforeDeletingSelectedBots() throws {
    let source = try read("YuyuCode/Home/IdleBotsSheet.swift")
    let sheet = try slice(source, from: "struct IdleBotsSheet:")
    #expect(sheet.contains("@State private var confirm: Confirmation?"))
    #expect(sheet.contains(".confirmation($confirm)"))

    let buttonBlock = try slice(sheet, from: "Button(role: .destructive) {", to: "} label:")
    #expect(buttonBlock.contains("askDeleteSelected()"))
    #expect(!buttonBlock.contains("deleteSelected("))

    let askFn = try slice(sheet, from: "private func askDeleteSelected()", to: "private func deleteSelected(")
    #expect(askFn.contains("Confirmation("))
    #expect(askFn.contains("Delete 1 Bot?"))
    #expect(askFn.contains("Delete \\(count) Bots?"))
    #expect(askFn.contains("chats"))
    #expect(askFn.contains("memory"))
    #expect(askFn.contains("deleteSelected(targets)"))
  }
}
