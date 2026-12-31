// A phone's storage in memory: its files, and a key store that hands no key out.

import { randomBytes } from 'node:crypto';
import { currentCryptoPrimitives } from '../main/ets/index.ts';

export class MemoryFiles {
  /** Path to bytes. */
  all = new Map();
  /** Every change, as `write teams/...`. */
  log = [];
  /** What fails, when it says so for `read teams/...` and the like. */
  fails = () => false;
  /** What a step waits for. */
  waits = () => null;

  async step(action, path) {
    if (this.fails(`${action} ${path}`)) throw new Error('no storage');
    await this.waits(`${action} ${path}`);
    if (action !== 'read' && action !== 'list') this.log.push(`${action} ${path}`);
  }

  async read(path) {
    await this.step('read', path);
    return this.all.get(path)?.slice() ?? null;
  }

  async write(path, bytes) {
    await this.step('write', path);
    this.all.set(path, bytes.slice());
  }

  async move(from, to) {
    await this.step('move', from);
    const names = [...this.all.keys()].filter(path => path === from || path.startsWith(from + '/'));
    if (!names.length) throw new Error('missing source');
    for (const name of names) {
      this.all.set(to + name.slice(from.length), this.all.get(name));
      this.all.delete(name);
    }
  }

  async remove(path) {
    await this.step('remove', path);
    for (const name of [...this.all.keys()]) {
      if (name === path || name.startsWith(`${path}/`)) this.all.delete(name);
    }
  }

  async list(path) {
    await this.step('list', path);
    return [...new Set([...this.all.keys()].filter((name) => name.startsWith(`${path}/`))
      .map((name) => name.slice(path.length + 1).split('/')[0]))];
  }

  /** The files that end like this. */
  find(end) {
    return [...this.all.keys()].filter((path) => path.endsWith(end));
  }
}

export class MemorySafe {
  keys = new Map();
  /** Before the phone is unlocked for the first time, nothing opens and nothing is lost. */
  isLocked = false;

  async cipher(name) {
    if (this.isLocked) throw new Error('locked');
    const key = this.keys.get(name);
    return key === undefined ? null : currentCryptoPrimitives().aesGcm(key);
  }

  async seal(name, plain, bound) {
    if (!this.isLocked && !this.keys.has(name)) this.keys.set(name, new Uint8Array(randomBytes(32)));
    const nonce = new Uint8Array(randomBytes(12));
    const sealed = await (await this.cipher(name)).seal(nonce, plain, bound);
    return new Uint8Array([...nonce, ...sealed]);
  }

  async open(name, sealed, bound) {
    const cipher = await this.cipher(name);
    if (cipher === null) return null;
    try {
      return await cipher.open(sealed.slice(0, 12), sealed.slice(12), bound);
    } catch {
      return null;
    }
  }

  async forget(name) {
    if (this.isLocked) throw new Error('locked');
    this.keys.delete(name);
  }
}
