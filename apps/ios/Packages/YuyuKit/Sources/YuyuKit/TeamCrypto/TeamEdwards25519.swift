import Foundation

/// Minimal Edwards25519 public-point validator for suite 1.
///
/// CryptoKit's `Curve25519.Signing` does not expose point decompression or prime-order subgroup
/// validation. This validator operates strictly on public 32-byte point encodings (`A` and `R`):
/// it checks canonical `y < p`, rejects the 5 small-order `y` coordinates and non-canonical
/// negative zero, decompresses `(x, y)` per RFC 8032 section 5.1.3, and verifies `[L]P == O`
/// using Hisil-Wong-Carter-Dawson (2008) complete unified extended twisted Edwards formulas.
enum TeamEdwards25519 {
  /// Field prime `p = 2^255 - 19` in little-endian bytes.
  static let fieldPrime: [UInt8] = [
    0xed, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f,
  ]

  /// Subgroup prime order `L = 2^252 + 27742317777372353535851937790883648493` in little-endian bytes.
  static let groupOrder: [UInt8] = [
    0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58,
    0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde, 0x14,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10,
  ]

  /// The 5 canonical small-order `y` coordinates (excluding all 8 torsion points).
  static let smallOrderY: [[UInt8]] = [
    [UInt8](repeating: 0, count: 32),
    [1] + [UInt8](repeating: 0, count: 31),
    [
      0xec, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f,
    ],
    [
      0xc7, 0x17, 0x6a, 0x70, 0x3d, 0x4d, 0xd8, 0x4f,
      0xba, 0x3c, 0x0b, 0x76, 0x0d, 0x10, 0x67, 0x0f,
      0x2a, 0x20, 0x53, 0xfa, 0x2c, 0x39, 0xcc, 0xc6,
      0x4e, 0xc7, 0xfd, 0x77, 0x92, 0xac, 0x03, 0x7a,
    ],
    [
      0x26, 0xe8, 0x95, 0x8f, 0xc2, 0xb2, 0x27, 0xb0,
      0x45, 0xc3, 0xf4, 0x89, 0xf2, 0xef, 0x98, 0xf0,
      0xd5, 0xdf, 0xac, 0x05, 0xd3, 0xc6, 0x33, 0x39,
      0xb1, 0x38, 0x02, 0x88, 0x6d, 0x53, 0xfc, 0x05,
    ],
  ]

  /// Returns whether 32-byte little-endian `value` is strictly less than `limit`.
  static func isBelow(_ value: [UInt8], limit: [UInt8]) -> Bool {
    guard value.count == 32, limit.count == 32 else { return false }
    for i in stride(from: 31, through: 0, by: -1) {
      if value[i] != limit[i] {
        return value[i] < limit[i]
      }
    }
    return false
  }

  /// Returns true iff `bytes` is a canonical encoding of a non-identity point in the prime-order
  /// subgroup of Edwards25519 (`[L]P == O`).
  static func isValidPrimeOrderPoint(_ bytes: [UInt8]) -> Bool {
    guard bytes.count == 32 else { return false }
    let signBit = (bytes[31] >> 7) & 1
    var yBytes = bytes
    yBytes[31] &= 0x7f
    guard isBelow(yBytes, limit: fieldPrime) else { return false }
    for bad in smallOrderY where yBytes == bad {
      return false
    }
    guard let point = decompress(yBytes: yBytes, signBit: signBit) else { return false }
    guard !point.isIdentity else { return false }
    return scalarMultOrder(point).isIdentity
  }

  // MARK: - GF(2^255 - 19) in 5 x 51-bit limbs

  private struct U128 {
    var hi: UInt64
    var lo: UInt64

    @inline(__always)
    static func mul(_ a: UInt64, _ b: UInt64) -> U128 {
      let product = a.multipliedFullWidth(by: b)
      return U128(hi: product.high, lo: product.low)
    }

    @inline(__always)
    mutating func add(_ other: U128) {
      let (newLo, carry) = lo.addingReportingOverflow(other.lo)
      lo = newLo
      hi &+= other.hi &+ (carry ? 1 : 0)
    }

    @inline(__always)
    mutating func add(_ value: UInt64) {
      let (newLo, carry) = lo.addingReportingOverflow(value)
      lo = newLo
      if carry { hi &+= 1 }
    }

    @inline(__always)
    func shiftedRight51() -> UInt64 {
      (lo >> 51) | (hi << 13)
    }
  }

  private struct Fe25519 {
    static let mask51: UInt64 = (1 << 51) - 1
    static let zero = Fe25519(0, 0, 0, 0, 0)
    static let one = Fe25519(1, 0, 0, 0, 0)
    /// `d = -121665 / 121666 mod p`.
    static let d = Fe25519(
      0x3_4dca_1359_78a3, 0x1_a828_3b15_6ebd, 0x5_e7a2_6001_c029,
      0x7_39c6_63a0_3cbb, 0x5_2036_cee2_b6ff)
    /// `2d mod p`.
    static let d2 = Fe25519(
      0x6_9b94_26b2_f159, 0x3_5050_762a_dd7a, 0x3_cf44_c003_8052,
      0x6_738c_c740_7977, 0x2_406d_9dc5_6dff)
    /// `sqrt(-1) = 2^((p - 1) / 4) mod p`.
    static let sqrtM1 = Fe25519(
      0x6_1b27_4a0e_a0b0, 0x0_d5a5_fc8f_189d, 0x7_ef5e_9cbd_0c60,
      0x7_8595_a680_4c9e, 0x2_b832_4804_fc1d)

    var l0: UInt64
    var l1: UInt64
    var l2: UInt64
    var l3: UInt64
    var l4: UInt64

    init(_ l0: UInt64, _ l1: UInt64, _ l2: UInt64, _ l3: UInt64, _ l4: UInt64) {
      self.l0 = l0
      self.l1 = l1
      self.l2 = l2
      self.l3 = l3
      self.l4 = l4
    }

    static func loadLE64(_ bytes: [UInt8], offset: Int) -> UInt64 {
      var v: UInt64 = 0
      for i in 0..<8 {
        v |= UInt64(bytes[offset + i]) << (i * 8)
      }
      return v
    }

    /// Loads 32 little-endian bytes with bit 255 cleared into 5 x 51-bit limbs.
    static func fromBytes(_ bytes: [UInt8]) -> Fe25519 {
      Fe25519(
        loadLE64(bytes, offset: 0) & mask51,
        (loadLE64(bytes, offset: 6) >> 3) & mask51,
        (loadLE64(bytes, offset: 12) >> 6) & mask51,
        (loadLE64(bytes, offset: 19) >> 1) & mask51,
        (loadLE64(bytes, offset: 24) >> 12) & mask51
      )
    }

    static func reduce51(
      _ r0: UInt64, _ r1: UInt64, _ r2: UInt64, _ r3: UInt64, _ r4: UInt64
    ) -> Fe25519 {
      var a0 = r0
      var a1 = r1
      var a2 = r2
      var a3 = r3
      var a4 = r4
      var c = a0 >> 51
      a0 &= mask51
      a1 += c
      c = a1 >> 51
      a1 &= mask51
      a2 += c
      c = a2 >> 51
      a2 &= mask51
      a3 += c
      c = a3 >> 51
      a3 &= mask51
      a4 += c
      c = a4 >> 51
      a4 &= mask51
      a0 += c * 19
      c = a0 >> 51
      a0 &= mask51
      a1 += c
      c = a1 >> 51
      a1 &= mask51
      a2 += c
      c = a2 >> 51
      a2 &= mask51
      a3 += c
      c = a3 >> 51
      a3 &= mask51
      a4 += c
      c = a4 >> 51
      a4 &= mask51
      a0 += c * 19
      return Fe25519(a0, a1, a2, a3, a4)
    }

    func add(_ rhs: Fe25519) -> Fe25519 {
      Fe25519.reduce51(l0 + rhs.l0, l1 + rhs.l1, l2 + rhs.l2, l3 + rhs.l3, l4 + rhs.l4)
    }

    func sub(_ rhs: Fe25519) -> Fe25519 {
      // Add 2p so every limb subtraction is strictly positive.
      let twoP0: UInt64 = 0xf_ffff_ffff_ffda
      let twoPN: UInt64 = 0xf_ffff_ffff_fffe
      return Fe25519.reduce51(
        (l0 + twoP0) - rhs.l0,
        (l1 + twoPN) - rhs.l1,
        (l2 + twoPN) - rhs.l2,
        (l3 + twoPN) - rhs.l3,
        (l4 + twoPN) - rhs.l4
      )
    }

    func negate() -> Fe25519 {
      Fe25519.zero.sub(self)
    }

    func mul(_ rhs: Fe25519) -> Fe25519 {
      let b1_19 = rhs.l1 * 19
      let b2_19 = rhs.l2 * 19
      let b3_19 = rhs.l3 * 19
      let b4_19 = rhs.l4 * 19

      var h0 = U128.mul(l0, rhs.l0)
      h0.add(U128.mul(l1, b4_19))
      h0.add(U128.mul(l2, b3_19))
      h0.add(U128.mul(l3, b2_19))
      h0.add(U128.mul(l4, b1_19))

      var h1 = U128.mul(l0, rhs.l1)
      h1.add(U128.mul(l1, rhs.l0))
      h1.add(U128.mul(l2, b4_19))
      h1.add(U128.mul(l3, b3_19))
      h1.add(U128.mul(l4, b2_19))

      var h2 = U128.mul(l0, rhs.l2)
      h2.add(U128.mul(l1, rhs.l1))
      h2.add(U128.mul(l2, rhs.l0))
      h2.add(U128.mul(l3, b4_19))
      h2.add(U128.mul(l4, b3_19))

      var h3 = U128.mul(l0, rhs.l3)
      h3.add(U128.mul(l1, rhs.l2))
      h3.add(U128.mul(l2, rhs.l1))
      h3.add(U128.mul(l3, rhs.l0))
      h3.add(U128.mul(l4, b4_19))

      var h4 = U128.mul(l0, rhs.l4)
      h4.add(U128.mul(l1, rhs.l3))
      h4.add(U128.mul(l2, rhs.l2))
      h4.add(U128.mul(l3, rhs.l1))
      h4.add(U128.mul(l4, rhs.l0))

      var r0 = h0.lo & Fe25519.mask51
      h1.add(h0.shiftedRight51())
      let r1 = h1.lo & Fe25519.mask51
      h2.add(h1.shiftedRight51())
      let r2 = h2.lo & Fe25519.mask51
      h3.add(h2.shiftedRight51())
      let r3 = h3.lo & Fe25519.mask51
      h4.add(h3.shiftedRight51())
      let r4 = h4.lo & Fe25519.mask51
      let c4 = h4.shiftedRight51()
      r0 += c4 * 19

      return Fe25519.reduce51(r0, r1, r2, r3, r4)
    }

    func square() -> Fe25519 { mul(self) }

    func pow2k(_ k: Int) -> Fe25519 {
      var r = self
      for _ in 0..<k { r = r.square() }
      return r
    }

    /// Computes `self^((p - 5) / 8) = self^(2^252 - 3) mod p`.
    func powPMinus5Div8() -> Fe25519 {
      let t0 = square()
      let t1 = t0.square().square().mul(self)
      let t2 = t1.mul(t0)
      let t3 = t2.square().mul(t1) // 2^5 - 1
      let t4 = t3.pow2k(5).mul(t3) // 2^10 - 1
      let t5 = t4.pow2k(10).mul(t4) // 2^20 - 1
      let t6 = t5.pow2k(20).mul(t5) // 2^40 - 1
      let t7 = t6.pow2k(10).mul(t4) // 2^50 - 1
      let t8 = t7.pow2k(50).mul(t7) // 2^100 - 1
      let t9 = t8.pow2k(100).mul(t8) // 2^200 - 1
      let t10 = t9.pow2k(50).mul(t7) // 2^250 - 1
      return t10.pow2k(2).mul(self) // 2^252 - 3
    }

    /// Reduces strictly into `[0, p - 1]`.
    func canonical() -> Fe25519 {
      var r = Fe25519.reduce51(l0, l1, l2, l3, l4)
      var q = (r.l0 + 19) >> 51
      q = (r.l1 + q) >> 51
      q = (r.l2 + q) >> 51
      q = (r.l3 + q) >> 51
      q = (r.l4 + q) >> 51
      r.l0 += 19 * q
      var c = r.l0 >> 51
      r.l0 &= Fe25519.mask51
      r.l1 += c
      c = r.l1 >> 51
      r.l1 &= Fe25519.mask51
      r.l2 += c
      c = r.l2 >> 51
      r.l2 &= Fe25519.mask51
      r.l3 += c
      c = r.l3 >> 51
      r.l3 &= Fe25519.mask51
      r.l4 += c
      r.l4 &= Fe25519.mask51
      return r
    }

    var isZero: Bool {
      let c = canonical()
      return (c.l0 | c.l1 | c.l2 | c.l3 | c.l4) == 0
    }

    func equals(_ rhs: Fe25519) -> Bool {
      sub(rhs).isZero
    }

    var parityBit: UInt8 {
      UInt8(canonical().l0 & 1)
    }
  }

  // MARK: - Extended twisted Edwards coordinates (X : Y : Z : T)

  private struct ExtendedPoint {
    static let identity = ExtendedPoint(x: .zero, y: .one, z: .one, t: .zero)

    let x: Fe25519
    let y: Fe25519
    let z: Fe25519
    let t: Fe25519

    var isIdentity: Bool {
      x.isZero && y.equals(z) && !z.isZero
    }

    /// Complete unified addition for `a = -1` (Hisil-Wong-Carter-Dawson 2008).
    func add(_ rhs: ExtendedPoint) -> ExtendedPoint {
      let a = y.sub(x).mul(rhs.y.sub(rhs.x))
      let b = y.add(x).mul(rhs.y.add(rhs.x))
      let c = t.mul(Fe25519.d2).mul(rhs.t)
      let zz = z.mul(rhs.z)
      let d = zz.add(zz)
      let e = b.sub(a)
      let f = d.sub(c)
      let g = d.add(c)
      let h = b.add(a)
      return ExtendedPoint(x: e.mul(f), y: g.mul(h), z: f.mul(g), t: e.mul(h))
    }
  }

  private static func decompress(yBytes: [UInt8], signBit: UInt8) -> ExtendedPoint? {
    let y = Fe25519.fromBytes(yBytes)
    let y2 = y.square()
    let u = y2.sub(.one)
    let v = Fe25519.d.mul(y2).add(.one)
    let v3 = v.square().mul(v)
    let v7 = v3.square().mul(v)
    var x = u.mul(v3).mul(u.mul(v7).powPMinus5Div8())
    let vx2 = v.mul(x.square())
    if vx2.equals(u) {
      // Exact square root found.
    } else if vx2.equals(u.negate()) {
      x = x.mul(.sqrtM1)
    } else {
      return nil
    }
    if x.isZero && signBit == 1 {
      return nil
    }
    if x.parityBit != signBit {
      x = x.negate()
    }
    return ExtendedPoint(x: x, y: y, z: .one, t: x.mul(y))
  }

  private static func scalarMultOrder(_ point: ExtendedPoint) -> ExtendedPoint {
    var acc = ExtendedPoint.identity
    var base = point
    // L is a public 253-bit constant; bit 252 is its highest set bit.
    for bitIndex in 0..<253 {
      let byte = groupOrder[bitIndex >> 3]
      if ((byte >> (bitIndex & 7)) & 1) == 1 {
        acc = acc.add(base)
      }
      if bitIndex < 252 {
        base = base.add(base)
      }
    }
    return acc
  }
}
