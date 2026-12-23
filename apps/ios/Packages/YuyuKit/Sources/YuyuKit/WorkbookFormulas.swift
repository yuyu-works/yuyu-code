import Foundation

// A workbook an agent writes often carries formulas without their results. The app works out the
// simple ones, so a total reads as a number: + - * /, parentheses, cells of the same sheet, and
// SUM, AVERAGE, MIN, MAX and COUNT. Any other formula, a circular one, a division by zero and
// whatever rests on one of these reads as a dash.

extension Workbook {
  /// What a formula that cannot be worked out here shows.
  public static let unworkedResult = "—"

  /// This workbook with a result in each formula cell that came without one.
  public func workedOut() -> Workbook {
    var book = self
    for index in book.sheets.indices { book.sheets[index].workOutFormulas() }
    return book
  }
}

extension WorkbookSheet {
  fileprivate mutating func workOutFormulas() {
    var formulas = SheetFormulas()
    var waiting: [(address: String, at: CellAt)] = []
    for (address, input) in cells {
      guard let at = Workbook.parseCell(address) else { continue }
      switch input {
      case .scalar(.string(let text)) where text.hasPrefix("="):
        formulas.add(text, at: at)
        waiting.append((address, at))
      case .object(let value, let formula?, _) where value ?? .empty == .empty:
        formulas.add(formula, at: at)
        waiting.append((address, at))
      case .scalar(let value): formulas.add(value, at: at)
      case .object(let value, _, _): formulas.add(value ?? .empty, at: at)
      }
    }
    guard !waiting.isEmpty else { return }
    let results = formulas.results()
    for (address, at) in waiting {
      let result = results[at].flatMap(\.self) ?? .string(Workbook.unworkedResult)
      switch cells[address] {
      case .scalar(.string(let text)): cells[address] = .object(value: result, formula: text, style: nil)
      case .object(_, let formula, let style): cells[address] = .object(value: result, formula: formula, style: style)
      default: break
      }
    }
  }
}

/// One sheet's values and formulas while the results are worked out. Nothing here recurses, and the
/// cells it reads are counted, so that no workbook can overflow the stack or hold the app up.
private struct SheetFormulas {
  /// How many cells the formulas of a sheet may read in all; those left after that show a dash.
  private static let mostReads = 2_000_000

  private var values: [CellAt: CellValue] = [:]
  /// The formulas to work out; nil for one that cannot be read.
  private var formulas: [CellAt: FormulaProgram?] = [:]
  /// The results so far; nil for a formula that has none.
  private var worked: [CellAt: CellValue?] = [:]
  private var valueCells: [CellAt] = []
  private var formulaCells: [CellAt] = []
  private var reads = 0

  mutating func add(_ value: CellValue, at: CellAt) { values[at] = value }
  mutating func add(_ formula: String, at: CellAt) { formulas[at] = FormulaProgram(formula) }

  mutating func results() -> [CellAt: CellValue?] {
    func ordered(_ cells: some Sequence<CellAt>) -> [CellAt] {
      cells.sorted { $0.row != $1.row ? $0.row < $1.row : $0.col < $1.col }
    }
    valueCells = ordered(values.keys)
    formulaCells = ordered(formulas.keys)

    for start in formulaCells where worked[start] == nil {
      var stack = [start]
      // The formulas being worked out, each resting on the next: one met again rests on itself.
      var open: Set<CellAt> = []
      while let at = stack.last {
        guard reads < Self.mostReads else { return worked }
        guard worked[at] == nil, let program = formulas[at] ?? nil else {
          if worked[at] == nil { worked[at] = .some(nil) }
          stack.removeLast()
          continue
        }
        if open.insert(at).inserted {
          let rests = unworked(program).filter { !open.contains($0) }
          if !rests.isEmpty {
            stack += rests
            continue
          }
        }
        worked[at] = .some(result(program))
        open.remove(at)
        stack.removeLast()
      }
    }
    return worked
  }

  /// The formulas `program` reads that have no result yet.
  private mutating func unworked(_ program: FormulaProgram) -> [CellAt] {
    var found: [CellAt] = []
    for step in program.steps {
      switch step {
      case .cell(let at):
        reads += 1
        if formulas[at] != nil, worked[at] == nil { found.append(at) }
      case .range(let range):
        for at in cells(formulaCells, in: range) where formulas[at] != nil && worked[at] == nil { found.append(at) }
      default: break
      }
    }
    return found
  }

  /// Those of `listed` in `range`, by going through whichever of the two is smaller.
  private mutating func cells(_ listed: [CellAt], in range: CellRange) -> [CellAt] {
    let area = (range.r2 - range.r1 + 1) * (range.c2 - range.c1 + 1)
    reads += min(area, listed.count)
    guard area < listed.count else { return listed.filter { range.contains(row: $0.row, col: $0.col) } }
    return (range.r1...range.r2).flatMap { row in (range.c1...range.c2).map { CellAt(row: row, col: $0) } }
  }

  /// A cell's value, or nil when it is a formula without a result, or an error's name.
  private func value(at: CellAt) -> CellValue? {
    let value = formulas[at] != nil ? (worked[at] ?? nil) : (values[at] ?? .empty)
    if case .string(let text) = value, text.wholeMatch(of: /#(DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|NULL!)/) != nil {
      return nil
    }
    return value
  }

  private mutating func result(_ program: FormulaProgram) -> CellValue? {
    enum Operand {
      case value(CellValue)
      case range(CellRange)
    }
    var stack: [Operand] = []
    func popNumber() -> Double? {
      guard case .value(let value)? = stack.popLast() else { return nil }
      return Self.number(value)
    }
    for step in program.steps {
      switch step {
      case .number(let number): stack.append(.value(.number(number)))
      case .cell(let at):
        reads += 1
        guard let value = value(at: at) else { return nil }
        stack.append(.value(value))
      case .range(let range): stack.append(.range(range))
      case .sign(let negative):
        guard let number = popNumber() else { return nil }
        stack.append(.value(.number(negative ? -number : number)))
      case .operation(let operation):
        guard let right = popNumber(), let left = popNumber() else { return nil }
        let number: Double
        switch operation {
        case .add: number = left + right
        case .subtract: number = left - right
        case .multiply: number = left * right
        case .divide:
          guard right != 0 else { return nil }
          number = left / right
        }
        stack.append(.value(.number(number)))
      case .function(let function, let count):
        // As in Excel, only the numbers among the cells count: not text, not TRUE, not a blank.
        var numbers: [Double] = []
        for operand in stack.suffix(count) {
          switch operand {
          case .value(.number(let number)): numbers.append(number)
          case .value: break
          case .range(let range):
            for at in cells(valueCells, in: range) where formulas[at] == nil {
              guard let value = value(at: at) else { return nil }
              if case .number(let number) = value { numbers.append(number) }
            }
            for at in cells(formulaCells, in: range) where formulas[at] != nil {
              guard let value = value(at: at) else { return nil }
              if case .number(let number) = value { numbers.append(number) }
            }
          }
        }
        stack.removeLast(count)
        guard let number = function.result(numbers) else { return nil }
        stack.append(.value(.number(number)))
      }
    }
    guard stack.count == 1, case .value(let value) = stack[0] else { return nil }
    switch value {
    case .empty: return .number(0)
    case .number(let number):
      // 15 digits, as Excel keeps: 0.1 + 0.2 is 0.3.
      guard number.isFinite, let rounded = Double(String(format: "%.15g", number)) else { return nil }
      return .number(rounded == 0 ? 0 : rounded)
    default: return value
    }
  }

  /// What `value` counts as beside an operator; nil for text that is not a number.
  private static func number(_ value: CellValue) -> Double? {
    switch value {
    case .number(let number): return number
    case .bool(let on): return on ? 1 : 0
    case .empty: return 0
    case .string(let text):
      let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty { return 0 }
      guard text.allSatisfy({ $0.isASCII && ($0.isNumber || "+-.eE".contains($0)) }) else { return nil }
      return Double(text)
    }
  }
}

/// A formula as steps for a stack, each operator after what it takes.
private struct FormulaProgram {
  enum Operation { case add, subtract, multiply, divide }

  enum Function: String {
    case sum = "SUM"
    case average = "AVERAGE"
    case min = "MIN"
    case max = "MAX"
    case count = "COUNT"

    func result(_ numbers: [Double]) -> Double? {
      switch self {
      case .sum: numbers.reduce(0, +)
      case .average: numbers.isEmpty ? nil : numbers.reduce(0, +) / Double(numbers.count)
      case .min: numbers.min() ?? 0
      case .max: numbers.max() ?? 0
      case .count: Double(numbers.count)
      }
    }
  }

  enum Step {
    case number(Double)
    case cell(CellAt)
    case range(CellRange)
    case sign(negative: Bool)
    case operation(Operation)
    case function(Function, count: Int)
  }

  private(set) var steps: [Step] = []

  /// Nil for a formula with anything the app does not work out.
  init?(_ formula: String) {
    var reader = Reader(text: Array(Workbook.normalFormula(formula).utf8.dropFirst()))
    guard reader.text.count <= Reader.longest, reader.sum(), reader.next == nil else { return nil }
    steps = reader.steps
  }

  private struct Reader {
    static let longest = 8192
    static let deepest = 64

    let text: [UInt8]
    var at = 0
    var depth = 0
    var steps: [Step] = []

    init(text: [UInt8]) { self.text = text }

    /// The next character that is not a space.
    var next: Character? {
      mutating get {
        while at < text.count, [0x20, 0x09, 0x0A, 0x0D].contains(text[at]) { at += 1 }
        return at < text.count ? Character(UnicodeScalar(text[at])) : nil
      }
    }

    mutating func take(_ character: Character) -> Bool {
      guard next == character else { return false }
      at += 1
      return true
    }

    mutating func word(_ belongs: (Character) -> Bool) -> String {
      let start = at
      while at < text.count, belongs(Character(UnicodeScalar(text[at]))) { at += 1 }
      return String(decoding: text[start..<at], as: UTF8.self)
    }

    mutating func sum() -> Bool {
      guard product() else { return false }
      while true {
        let operation: Operation
        if take("+") { operation = .add } else if take("-") { operation = .subtract } else { return true }
        guard product() else { return false }
        steps.append(.operation(operation))
      }
    }

    mutating func product() -> Bool {
      guard signed() else { return false }
      while true {
        let operation: Operation
        if take("*") { operation = .multiply } else if take("/") { operation = .divide } else { return true }
        guard signed() else { return false }
        steps.append(.operation(operation))
      }
    }

    mutating func signed() -> Bool {
      var signs = 0
      var negative = false
      while true {
        if take("-") { negative.toggle() } else if !take("+") { break }
        signs += 1
      }
      guard operand() else { return false }
      if signs > 0 { steps.append(.sign(negative: negative)) }
      return true
    }

    mutating func operand() -> Bool {
      guard let first = next else { return false }
      if first == "(" {
        at += 1
        return inside { $0.sum() } && take(")")
      }
      if first.isASCII, first.isNumber || first == "." { return number() }
      let name = word { $0.isASCII && ($0.isLetter || $0.isNumber || "$._".contains($0)) }
      if name.isEmpty { return false }
      if take("(") {
        guard let function = Function(rawValue: name.uppercased()) else { return false }
        return inside { $0.arguments(of: function) }
      }
      guard let from = Workbook.parseCell(name) else { return false }
      guard take(":") else {
        steps.append(.cell(from))
        return true
      }
      _ = next
      guard let to = Workbook.parseCell(word { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "$") }) else {
        return false
      }
      steps.append(
        .range(
          CellRange(
            r1: min(from.row, to.row), c1: min(from.col, to.col), r2: max(from.row, to.row), c2: max(from.col, to.col)))
      )
      return true
    }

    mutating func arguments(of function: Function) -> Bool {
      var count = 0
      repeat {
        guard sum() else { return false }
        count += 1
      } while take(",")
      steps.append(.function(function, count: count))
      return take(")")
    }

    mutating func number() -> Bool {
      var digits = word { $0.isNumber || $0 == "." }
      if at < text.count, text[at] == UInt8(ascii: "e") || text[at] == UInt8(ascii: "E") {
        at += 1
        digits += "e"
        if at < text.count, text[at] == UInt8(ascii: "+") || text[at] == UInt8(ascii: "-") {
          digits += text[at] == UInt8(ascii: "-") ? "-" : "+"
          at += 1
        }
        digits += word { $0.isNumber }
      }
      guard let value = Double(digits), value.isFinite else { return false }
      steps.append(.number(value))
      return true
    }

    /// Reads what is nested one deeper, up to a limit, since this is the one part that recurses.
    private mutating func inside(_ read: (inout Reader) -> Bool) -> Bool {
      guard depth < Self.deepest else { return false }
      depth += 1
      defer { depth -= 1 }
      return read(&self)
    }
  }
}
