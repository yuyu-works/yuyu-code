import Foundation
import Testing

@testable import YuyuKit

@Suite struct WorkbookFormulaTests {
  /// What each cell of a sheet shows, by address.
  private func shown(_ cells: String) throws -> [String: String] {
    let book = try Workbook.parse(Data(#"{"sheets":[{"name":"S","cells":\#(cells)}]}"#.utf8))
    return Dictionary(
      uniqueKeysWithValues: book.resolveCells(in: book.sheets[0]).map {
        (Workbook.cellName(CellAt(row: $0.row, col: $0.col)), $0.displayText)
      })
  }

  /// What `formula` shows beside 10, 4, "note", TRUE and a blank in A1 to A5.
  private func shown(formula: String) throws -> String? {
    let quoted = String(decoding: try JSONEncoder().encode(formula), as: UTF8.self)
    return try shown(#"{"A1":10,"A2":4,"A3":"note","A4":true,"C1":\#(quoted)}"#)["C1"]
  }

  @Test func worksOutSubtotalsAndTheTotalThatRestsOnThem() throws {
    let cells = try shown(
      """
      {"B2":3,"C2":19.9,"D2":{"f":"=B2*C2","s":{"format":"$#,##0.00"}},
       "B3":2,"C3":1200,"D3":{"f":"B3*C3","s":{"format":"$#,##0.00"}},
       "D4":{"f":"=SUM(D2:D3)","s":{"format":"$#,##0.00"}},"D5":"=D4/2"}
      """)
    #expect(cells["D2"] == "$59.70")
    #expect(cells["D3"] == "$2,400.00")
    #expect(cells["D4"] == "$2,459.70")
    #expect(cells["D5"] == "1229.85")
  }

  @Test func followsPrecedenceSignsAndParentheses() throws {
    for (formula, result) in [
      ("=1+2*3", "7"), ("=(1+2)*3", "9"), ("=10-4-3", "3"), ("=100/10/5", "2"), ("=-A1+ +A2", "-6"), ("=2*-3", "-6"),
      ("= $A$1 / a2 ", "2.5"), ("=0.1+0.2", "0.3"), ("=1.5E3", "1500"), ("=A4+1", "2"), ("=A5+1", "1"), ("=A5", "0"),
      ("=A3", "note"),
    ] {
      #expect(try shown(formula: formula) == result, "\(formula)")
    }
  }

  @Test func functionsCountOnlyNumbers() throws {
    for (formula, result) in [
      ("=SUM(A1:A5)", "14"), ("=sum(A1, A2*2, 1)", "19"), ("=AVERAGE(A1:A5)", "7"), ("=MIN(A5:A1)", "4"),
      ("=MAX(A1:A5,20)", "20"), ("=COUNT(A1:A5)", "2"), ("=MIN(B1:B9)", "0"), ("=SUM(B1:B9)", "0"),
      ("=SUM(A1:A1048576)", "14"), ("=(MAX(A1:A2)-MIN(A1:A2))/2", "3"),
    ] {
      #expect(try shown(formula: formula) == result, "\(formula)")
    }
  }

  @Test func showsADashForWhatItCannotWorkOut() throws {
    for formula in [
      "=A1/0", "=A1/B1", "=AVERAGE(B1:B9)", "=A3+1", "=VLOOKUP(A1,A1:B2,2)", "=IF(A1>1,1,2)", "=Other!A1", "=TAX*2",
      "=2^3", "=A1&A2", "=A1:A2", "=A1:A2+1", "=SUM(", "=SUM()", "=(1+2", "=1+", "=1 2", "=", "=小计", "=C1", "=C1+1",
      "=SUM(C1:C3)", "=1E999",
    ] {
      #expect(try shown(formula: formula) == "—", "\(formula)")
    }
  }

  @Test func aCircleStopsOnlyWhatRestsOnIt() throws {
    let cells = try shown(#"{"A1":"=B1+1","B1":"=C1","C1":"=A1*2","D1":"=SUM(A1:C1)","E1":"=F1*2","F1":3}"#)
    #expect(["A1", "B1", "C1", "D1"].allSatisfy { cells[$0] == "—" })
    #expect(cells["E1"] == "6")
  }

  @Test func keepsTheResultsAWorkbookCameWith() throws {
    let cells = try shown(
      ##"{"A1":{"v":7,"f":"=1+1"},"A2":"=A1*2","A3":{"v":"#DIV/0!","f":"=1/0"},"A4":"=SUM(A1:A3)","A5":{"v":"","f":"=X"}}"##
    )
    #expect(cells["A1"] == "7")
    #expect(cells["A2"] == "14")
    #expect(cells["A3"] == "#DIV/0!")
    #expect(cells["A4"] == "—")
    #expect(cells["A5"] == "")
  }

  @Test func neitherDeepNorHugeWorkbooksHoldItUp() throws {
    // Each row rests on the one above, read from the last, which would overflow a recursive reader.
    let rows = 20_000
    var sheet = WorkbookSheet(name: "S", cells: ["A\(rows)": .scalar(.number(1))])
    for row in 1..<rows { sheet.cells["A\(row)"] = .scalar(.string("=A\(row + 1)+1")) }
    let chain = Workbook(sheets: [sheet]).workedOut().sheets[0]
    #expect(chain.cells["A1"] == .object(value: .number(Double(rows)), formula: "=A2+1", style: nil))

    for formula in [String(repeating: "(", count: 8000), String(repeating: "-", count: 8000) + "1"] {
      _ = try shown(formula: "=" + formula)
    }

    // Every formula reads every row: the reads run out, and the rest show a dash.
    var wide = WorkbookSheet(name: "S")
    for row in 1...rows {
      wide.cells["A\(row)"] = .scalar(.number(1))
      wide.cells["B\(row)"] = .scalar(.string("=SUM(A1:A\(rows))"))
    }
    let shown = Workbook(sheets: [wide]).workedOut().sheets[0].cells
    #expect(shown["B1"] == .object(value: .number(Double(rows)), formula: "=SUM(A1:A\(rows))", style: nil))
    #expect(shown["B\(rows)"] == .object(value: .string("—"), formula: "=SUM(A1:A\(rows))", style: nil))
  }
}
