// The script engine: QuickJS compiled to WebAssembly. The module is compiled once per process and
// instantiated once per plugin, so each plugin has a linear memory of its own.

import variant from '@jitl/quickjs-wasmfile-release-sync'
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core'

const WASM_PAGE_BYTES = 64 * 1024
// The compiled module imports linear memory with a declared minimum of 256 pages (16 MiB).
const WASM_MIN_PAGES = 256
const WASM_MAX_PAGES = 32_768
export const ENGINE_MIN_MEMORY_BYTES = WASM_MIN_PAGES * WASM_PAGE_BYTES
export const ENGINE_MAX_MEMORY_BYTES = WASM_MAX_PAGES * WASM_PAGE_BYTES

// Node's types name no WebAssembly global.
declare const WebAssembly: {
  compile(bytes: Uint8Array<ArrayBuffer>): Promise<object>
  Memory: new (descriptor: { initial: number; maximum?: number }) => {
    readonly buffer: ArrayBuffer
    grow(delta: number): number
  }
}

export interface Engine {
  /**
   * A fresh instance of the engine, sharing nothing with any other. When `memoryBytes` is given,
   * the instance's linear memory cannot grow past that ceiling (at least the module's 16 MiB base).
   */
  instantiate(memoryBytes?: number): Promise<QuickJSWASMModule>
}

function linearMemoryPages(memoryBytes: number): number {
  if (!Number.isFinite(memoryBytes) || memoryBytes <= 0) return WASM_MIN_PAGES
  const pages = Math.ceil(memoryBytes / WASM_PAGE_BYTES)
  return Math.min(WASM_MAX_PAGES, Math.max(WASM_MIN_PAGES, pages))
}

/** Compiles the engine from the bytes of its WebAssembly file. */
export async function loadEngine(wasm: Uint8Array<ArrayBuffer>): Promise<Engine> {
  const wasmModule = await WebAssembly.compile(wasm)
  const base = newVariant(variant, { wasmModule })
  return {
    instantiate(memoryBytes?: number) {
      if (memoryBytes === undefined) return newQuickJSWASMModuleFromVariant(base)
      const maximum = linearMemoryPages(memoryBytes)
      const bounded = newVariant(variant, {
        wasmModule,
        wasmMemory: new WebAssembly.Memory({ initial: WASM_MIN_PAGES, maximum }),
      })
      return newQuickJSWASMModuleFromVariant(bounded)
    },
  }
}
