// @ts-check
// Checks an installer's block map: the size and the hash of each block of the installer, in order.
// The updater compares the maps of the installed version and the new one and downloads only the
// blocks that changed. With a map of another file it puts a wrong installer together, throws it
// away and downloads all of the right one after all, so a wrong map costs more than none.
//
// electron-builder writes the map, as gzipped JSON, and hashes the blocks with BLAKE2b to 18 bytes.
// Node.js has only the BLAKE2b of 64 bytes, whose first 18 are another hash, and what makes a
// release loads no package, so the hash is here as well, as RFC 7693 has it.

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'

const HASH_BYTES = 18
const CHUNK_BYTES = 128

// A 64-bit word is two numbers here, its low half first, since BigInt takes many times as long.
const IV = [
  [0xf3bcc908, 0x6a09e667],
  [0x84caa73b, 0xbb67ae85],
  [0xfe94f82b, 0x3c6ef372],
  [0x5f1d36f1, 0xa54ff53a],
  [0xade682d1, 0x510e527f],
  [0x2b3e6c1f, 0x9b05688c],
  [0xfb41bd6b, 0x1f83d9ab],
  [0x137e2179, 0x5be0cd19],
].flat()
/** The words of the message in the order each round takes them. */
const SIGMA = [
  '0123456789abcdef',
  'ea489fd61c02b753',
  'b8c052fdae367194',
  '7931dcbe265a40f8',
  '905724afe1bc683d',
  '2c6a0b834d75fe19',
  'c51fed4a0763928b',
  'db7ec13950f4862a',
  '6fe9b308c2d714a5',
  'a2847615fb9e3cd0',
  '0123456789abcdef',
  'ea489fd61c02b753',
].map((round) => Uint8Array.from(round, (digit) => 2 * parseInt(digit, 16)))

const state = new Uint32Array(32)
const message = new Uint32Array(32)

/** Adds a word to one of the state's. */
function add(/** @type {number} */ to, /** @type {number} */ low, /** @type {number} */ high) {
  const sum = state[to] + low
  state[to] = sum
  state[to + 1] += high + ((sum / 2 ** 32) | 0)
}

/** Mixes two words of the message, `x` and `y`, into four of the state. */
function mix(
  /** @type {number} */ a,
  /** @type {number} */ b,
  /** @type {number} */ c,
  /** @type {number} */ d,
  /** @type {number} */ x,
  /** @type {number} */ y,
) {
  add(a, state[b], state[b + 1])
  add(a, message[x], message[x + 1])
  let low = state[d] ^ state[a]
  let high = state[d + 1] ^ state[a + 1]
  state[d] = high
  state[d + 1] = low
  add(c, state[d], state[d + 1])
  low = state[b] ^ state[c]
  high = state[b + 1] ^ state[c + 1]
  state[b] = (low >>> 24) | (high << 8)
  state[b + 1] = (high >>> 24) | (low << 8)
  add(a, state[b], state[b + 1])
  add(a, message[y], message[y + 1])
  low = state[d] ^ state[a]
  high = state[d + 1] ^ state[a + 1]
  state[d] = (low >>> 16) | (high << 16)
  state[d + 1] = (high >>> 16) | (low << 16)
  add(c, state[d], state[d + 1])
  low = state[b] ^ state[c]
  high = state[b + 1] ^ state[c + 1]
  state[b] = (low << 1) | (high >>> 31)
  state[b + 1] = (high << 1) | (low >>> 31)
}

/** The hash of a block, in base64 as the map has it. @param {Buffer} block */
function blockHash(block) {
  const hash = Uint32Array.from(IV)
  hash[0] ^= 0x01010000 ^ HASH_BYTES
  const last = Buffer.alloc(CHUNK_BYTES)
  for (let start = 0; start < block.length; start += CHUNK_BYTES) {
    const end = Math.min(start + CHUNK_BYTES, block.length)
    const isLast = end === block.length
    if (isLast) block.copy(last, 0, start, end)
    const chunk = isLast ? last : block.subarray(start, end)
    for (let word = 0; word < 32; word++) message[word] = chunk.readUInt32LE(4 * word)
    state.set(hash)
    state.set(IV, 16)
    // The bytes so far, which no block has 2^32 of.
    state[24] ^= end
    if (isLast) {
      state[28] = ~state[28]
      state[29] = ~state[29]
    }
    for (const s of SIGMA) {
      mix(0, 8, 16, 24, s[0], s[1])
      mix(2, 10, 18, 26, s[2], s[3])
      mix(4, 12, 20, 28, s[4], s[5])
      mix(6, 14, 22, 30, s[6], s[7])
      mix(0, 10, 20, 30, s[8], s[9])
      mix(2, 12, 22, 24, s[10], s[11])
      mix(4, 14, 16, 26, s[12], s[13])
      mix(6, 8, 18, 28, s[14], s[15])
    }
    for (let half = 0; half < 16; half++) hash[half] ^= state[half] ^ state[half + 16]
  }
  const bytes = Buffer.alloc(4 * hash.length)
  hash.forEach((half, index) => bytes.writeUInt32LE(half, 4 * index))
  return bytes.toString('base64', 0, HASH_BYTES)
}

/**
 * The blocks a map lists. electron-builder calls every installer `file`, by which name the updater
 * finds its blocks in both maps.
 * @param {string} map
 * @returns {Promise<{ sizes: number[], checksums: string[] }>}
 */
async function readBlockMap(map) {
  const { version, files } = JSON.parse(`${await promisify(gunzip)(await readFile(map))}`)
  const [{ name, offset, sizes, checksums }] = files
  if (version !== '2' || files.length !== 1 || name !== 'file' || offset !== 0) {
    throw new Error('it is not a map of version 2 with one file')
  }
  if (sizes.length !== checksums.length) {
    throw new Error(`it has ${sizes.length} sizes and ${checksums.length} hashes`)
  }
  if (!sizes.every((/** @type {number} */ size) => Number.isSafeInteger(size) && size > 0)) {
    throw new Error('it has a block without a size')
  }
  return { sizes, checksums }
}

/**
 * Checks that a map is the one of a file: its blocks add up to the file, and each has its hash.
 * @param {string} file
 * @param {string} [map]
 */
export async function checkBlockMap(file, map = `${file}.blockmap`) {
  try {
    const { sizes, checksums } = await readBlockMap(map)
    const data = await readFile(file)
    const total = sizes.reduce((sum, size) => sum + size, 0)
    if (total !== data.length) {
      throw new Error(`its blocks have ${total} bytes and the file ${data.length}`)
    }
    let start = 0
    for (const [index, size] of sizes.entries()) {
      if (blockHash(data.subarray(start, start + size)) !== checksums[index]) {
        throw new Error(`the ${size} bytes from ${start} on have another hash`)
      }
      start += size
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : error
    throw new Error(
      `${path.basename(map)} is not the block map of ${path.basename(file)}: ${reason}`,
      { cause: error },
    )
  }
}
