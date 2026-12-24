// The pictures this device sent to a computer or fetched from it, kept on disk so that each comes over
// the network at most once, after a restart too. Ported from Kettu for iOS PictureCache.swift. File
// access goes through PictureFiles, so that the Node tests drive the same logic on their own disk.

import type { SessionSummary } from '../../../../../yuyu_kit/src/main/ets/index';
import { currentCryptoPrimitives, utf8Decode, utf8Encode } from '../../../../../yuyu_kit/src/main/ets/index';
import type { LiveSessionRequest, LiveSessionUpdate } from './LiveSessions';

export interface PictureFile {
  name: string;
  size: number;
  /** When it was last looked at, which the limit goes by. */
  seenAt: number;
}

/** The disk, never read or written on the UI thread. */
export interface PictureFiles {
  /** Undefined when there is no such file; one that is there but can't be read throws. */
  read(path: string): Promise<Uint8Array | undefined>;
  /** Writes the whole file or none of it, along with the folders it needs. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** Deletes a file, or a folder and all it holds. */
  remove(path: string): Promise<void>;
  /** What a folder holds, nothing when there is no such folder. */
  list(folder: string): Promise<PictureFile[]>;
  touch(path: string, seenAt: number): Promise<void>;
  encodeBase64(bytes: Uint8Array): Promise<string>;
  decodeBase64(text: string): Promise<Uint8Array>;
}

interface Picture {
  mimeType: string;
  /** The attachments holding it that were not sent yet. */
  unsent: string[];
  /** The sessions it was sent or opened in. */
  sessions: string[];
}

interface PictureIndex {
  /** Who uses each picture, by the name of its file. */
  pictures: Record<string, Picture>;
  /** Each attachment's picture. It outlives the sending, since a message taken back to edit brings its attachments along. */
  attachments: Record<string, string>;
}

/** The bytes the pictures of all computers may take together. */
export const PICTURE_CACHE_BYTES: number = 200 * 1000 * 1000;

const INDEX_NAME = 'index.json';
const PICTURE_NAME = /^[0-9a-f]{64}$/;

interface SessionDeletions {
  permanent: Set<string>;
  temporary: Set<string>;
  uses: Map<string, number>;
}

const deletionRegistries: Map<string, SessionDeletions> = new Map();

function deletionsFor(folder: string): SessionDeletions {
  let deletions = deletionRegistries.get(folder);
  if (deletions === undefined) {
    deletions = { permanent: new Set<string>(), temporary: new Set<string>(), uses: new Map<string, number>() };
    deletionRegistries.set(folder, deletions);
  }
  return deletions;
}

// One queue for every computer's folder, so that the shared limit is counted by one at a time and a
// picture is found as soon as the call that keeps it has returned.
let queue: Promise<void> = Promise.resolve();

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const done = queue.then(work);
  queue = done.then((): void => {}, (): void => {});
  return done;
}

async function nameOf(bytes: Uint8Array): Promise<string> {
  const digest = await currentCryptoPrimitives().sha256(bytes);
  let name = '';
  for (let i = 0; i < digest.length; i++) name += digest[i].toString(16).padStart(2, '0');
  return name;
}

function added(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids : ids.concat(id);
}

/** The ids of the pictures in a message on its way to the host. */
function attachedPictures(content: unknown): string[] {
  const ids: string[] = [];
  if (!Array.isArray(content)) return ids;
  for (const part of content) {
    const attachment = (part as { ref?: { attachment?: { id?: unknown; type?: unknown } } })?.ref?.attachment;
    if (attachment?.type === 'image' && typeof attachment.id === 'string') ids.push(attachment.id);
  }
  return ids;
}

/** One computer's pictures. A file is named by the SHA-256 of its bytes, the computer's own name for it. */
export class PictureCache {
  private readonly folder: string;
  private readonly store: PictureStore;
  private readonly deletions: SessionDeletions;
  /** How many times everything was deleted. */
  private clearings: number = 0;

  get retainedDeletedSessionCount(): number {
    return this.deletions.permanent.size + Array.from(this.deletions.temporary).filter((id: string): boolean =>
      !this.deletions.permanent.has(id)).length;
  }

  constructor(folder: string, store: PictureStore) {
    this.folder = folder;
    this.store = store;
    this.deletions = deletionsFor(folder);
  }

  private get files(): PictureFiles {
    return this.store.files;
  }

  // MARK: Reading

  /** The picture the computer names `hash`, as a data URL. The session uses it from now on. */
  picture(hash: string, sessionId: string): Promise<string | undefined> {
    return this.reading(async (): Promise<string | undefined> => {
      const index = await this.index();
      const url = await this.read(hash, index);
      if (url !== undefined && !this.isDeleted(sessionId) && index.pictures[hash]?.sessions.includes(sessionId) !== true) {
        await this.update((it: PictureIndex): void => {
          if (this.isDeleted(sessionId)) return;
          const picture = this.using(it, hash);
          picture.sessions = added(picture.sessions, sessionId);
        });
      }
      return url;
    });
  }

  /** The picture of an attachment this device added, as a data URL. */
  attached(attachmentId: string): Promise<string | undefined> {
    return this.reading(async (): Promise<string | undefined> => {
      const index = await this.index();
      const hash = index.attachments[attachmentId];
      return hash === undefined ? undefined : await this.read(hash, index);
    });
  }

  // MARK: Keeping

  /** Runs a call to the computer, and keeps and lets go of pictures by what it did there. */
  async following(request: LiveSessionRequest, upload: Uint8Array | undefined,
    call: () => Promise<LiveSessionUpdate>): Promise<LiveSessionUpdate> {
    // A picture on its way when everything is deleted is not kept.
    const clearing = this.clearings;
    const params = request.params ?? {};
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : undefined;
    const usingSession = sessionId !== undefined;
    if (usingSession) this.beginSessionUse(sessionId);
    try {
      const update = await call();
      switch (request.method) {
        case 'attachments.add':
          // The computer keeps an image as it came, so opening it needs no download.
          if (upload !== undefined && update.attachment?.type === 'image') {
            this.keepAttached(upload, update.attachment.mimeType ?? 'image/png', update.attachment.id, clearing);
          }
          break;
        case 'attachments.remove':
          this.removed(String(params.id));
          break;
        case 'sessions.blob':
          if (update.sessionBlob?.mimeType.startsWith('image/')) {
            this.keepFetched(update.sessionBlob.dataUrl, update.sessionBlob.mimeType, update.sessionBlob.hash,
              sessionId ?? '', clearing);
          }
          break;
        case 'sessions.create':
          this.sent(attachedPictures(params.prompt), update.summary?.id);
          break;
        case 'sessions.prompt':
        case 'sessions.queue':
        case 'sessions.switchAgent':
          this.sent(attachedPictures(params.content), sessionId);
          break;
        case 'bots.sendMain':
        case 'bots.sendChat':
          this.sent(attachedPictures(params.content), update.botSendMain?.sessionId);
          break;
        case 'sessions.fork':
          this.copied(sessionId, update.summary?.id);
          break;
        case 'bots.copyAsMySession':
          // With a host id the copy is on another computer, whose pictures are kept apart from this one's.
          if (update.botCopiedSession?.hostId === null) this.copied(sessionId, update.botCopiedSession.session.id);
          break;
        case 'sessions.delete':
          this.forget([sessionId]);
          break;
        default:
          break;
      }
      return update;
    } finally {
      if (usingSession && sessionId !== undefined) this.finishSessionUse(sessionId);
    }
  }

  private keepAttached(bytes: Uint8Array, mimeType: string, attachmentId: string, clearing: number): void {
    this.changing(async (): Promise<void> => {
      const hash = await this.write(bytes, undefined, clearing);
      if (hash === undefined) return;
      await this.update((index: PictureIndex): void => {
        const picture = this.using(index, hash, mimeType);
        picture.unsent = added(picture.unsent, attachmentId);
        index.attachments[attachmentId] = hash;
      });
    });
  }

  private keepFetched(dataUrl: string, mimeType: string, hash: string, sessionId: string, clearing: number): void {
    this.changing(async (): Promise<void> => {
      const bytes = await this.files.decodeBase64(dataUrl.substring(dataUrl.indexOf(',') + 1));
      if (await this.write(bytes, hash, clearing, sessionId) === undefined) return;
      if (this.isDeleted(sessionId)) return;
      await this.update((index: PictureIndex): void => {
        if (this.isDeleted(sessionId)) return;
        const picture = this.using(index, hash, mimeType);
        picture.sessions = added(picture.sessions, sessionId);
      });
    });
  }

  // MARK: Who uses them

  /** The computer took a message holding these attachments: their pictures are the session's from now on. */
  private sent(attachmentIds: string[], sessionId: string | undefined): void {
    if (attachmentIds.length === 0 || sessionId === undefined || this.isDeleted(sessionId)) return;
    this.changing((): Promise<void> => this.update((index: PictureIndex): void => {
      for (const id of attachmentIds) {
        const hash = index.attachments[id];
        if (hash === undefined) continue;
        const picture = this.using(index, hash);
        picture.unsent = picture.unsent.filter((it: string): boolean => it !== id);
        picture.sessions = added(picture.sessions, sessionId);
      }
    }));
  }

  /** Another session began with what this one holds, its pictures included. */
  private copied(sessionId: string, to: string | undefined): void {
    if (to === undefined || this.isDeleted(sessionId) || this.isDeleted(to)) return;
    this.changing((): Promise<void> => this.update((index: PictureIndex): void => {
      for (const picture of Object.values(index.pictures)) {
        if (picture.sessions.includes(sessionId)) picture.sessions = added(picture.sessions, to);
      }
    }));
  }

  /** An attachment was taken out of its draft. */
  private removed(attachmentId: string): void {
    this.changing((): Promise<void> => this.update((index: PictureIndex): void => {
      const hash = index.attachments[attachmentId];
      if (hash === undefined) return;
      delete index.attachments[attachmentId];
      const picture = this.using(index, hash);
      picture.unsent = picture.unsent.filter((it: string): boolean => it !== attachmentId);
    }));
  }

  /** Drops these sessions' picture references. Confirmed deletions stay blocked for this process. */
  forget(sessionIds: string[], permanently: boolean = true): void {
    if (sessionIds.length === 0) return;
    for (const sessionId of sessionIds) {
      if (permanently) this.deletions.permanent.add(sessionId);
      else if ((this.deletions.uses.get(sessionId) ?? 0) > 0) this.deletions.temporary.add(sessionId);
    }
    this.changing((): Promise<void> => this.update((index: PictureIndex): void => {
      for (const picture of Object.values(index.pictures)) {
        picture.sessions = picture.sessions.filter((it: string): boolean => !sessionIds.includes(it));
      }
    }));
  }

  private beginSessionUse(sessionId: string): void {
    this.deletions.uses.set(sessionId, (this.deletions.uses.get(sessionId) ?? 0) + 1);
  }

  private finishSessionUse(sessionId: string): void {
    const remaining = (this.deletions.uses.get(sessionId) ?? 1) - 1;
    if (remaining <= 0) this.deletions.uses.delete(sessionId);
    else this.deletions.uses.set(sessionId, remaining);
    this.changing((): Promise<void> => this.pruneDeletedSessions());
  }

  /**
   * Drops picture references for known sessions omitted by a complete list without treating absence as confirmed deletion.
   * The computer's list holds no task's or Routine's sessions, so that one of these is missing says nothing.
   */
  forgetMissing(known: SessionSummary[], listed: string[]): void {
    const present = new Set<string>(listed);
    const missing: string[] = [];
    for (const session of known) {
      const id = session.id.substring(session.id.indexOf('/') + 1);
      if (session.origin !== 'task' && session.origin !== 'routine' && session.origin !== 'unknown' &&
        !present.has(id)) missing.push(id);
    }
    this.forget(missing, false);
  }

  /** Deletes every picture of this computer. */
  clearAll(): Promise<void> {
    this.clearings++;
    this.deletions.temporary.clear();
    return inTurn((): Promise<void> => this.files.remove(this.folder)).catch((): void => {});
  }

  // MARK: On the queue

  /** Without the disk a picture is fetched as if it were not here. */
  private reading(work: () => Promise<string | undefined>): Promise<string | undefined> {
    return inTurn(work).catch((): undefined => undefined);
  }

  private changing(work: () => Promise<void>): void {
    void inTurn(work).catch((): void => {});
  }

  private path(name: string): string {
    return this.folder + '/' + name;
  }

  private using(index: PictureIndex, hash: string, mimeType: string = 'image/png'): Picture {
    const existing = index.pictures[hash];
    if (existing !== undefined) return existing;
    const picture: Picture = { mimeType, unsent: [], sessions: [] };
    index.pictures[hash] = picture;
    return picture;
  }

  private async read(hash: string, index: PictureIndex): Promise<string | undefined> {
    if (!PICTURE_NAME.test(hash)) return undefined;
    const bytes = await this.files.read(this.path(hash));
    if (bytes === undefined) return undefined;
    if (await nameOf(bytes) !== hash) {
      await this.files.remove(this.path(hash));
      return undefined;
    }
    await this.files.touch(this.path(hash), this.store.now());
    const mimeType = index.pictures[hash]?.mimeType ?? 'image/png';
    return `data:${mimeType};base64,${await this.files.encodeBase64(bytes)}`;
  }

  /** The picture's name once its file is there, or undefined when it is not kept. */
  private async write(bytes: Uint8Array, expected: string | undefined, clearing: number,
    sessionId?: string): Promise<string | undefined> {
    if (bytes.length > this.store.limitBytes || clearing !== this.clearings ||
      (sessionId !== undefined && this.isDeleted(sessionId))) return undefined;
    const hash = await nameOf(bytes);
    if (expected !== undefined && expected !== hash) return undefined;
    const existed = sessionId !== undefined && (await this.files.list(this.folder)).some((file: PictureFile): boolean =>
      file.name === hash);
    await this.files.write(this.path(hash), bytes);
    await this.files.touch(this.path(hash), this.store.now());
    await this.store.evict();
    if (sessionId !== undefined && this.isDeleted(sessionId)) {
      const currentIndex = await this.index();
      const picture = currentIndex.pictures[hash];
      const hasNoUsers = (picture === undefined && !existed) ||
        (picture !== undefined && picture.unsent.length === 0 && picture.sessions.length === 0);
      if (hasNoUsers) {
        await this.files.remove(this.path(hash));
      }
      return undefined;
    }
    return hash;
  }

  /** Empty before the first picture and when it is damaged. One that can't be read now throws, as that says nothing about what it holds. */
  private async index(): Promise<PictureIndex> {
    const bytes = await this.files.read(this.path(INDEX_NAME));
    if (bytes !== undefined) {
      try {
        const index = JSON.parse(utf8Decode(bytes)) as PictureIndex;
        const whole = Object.values(index.attachments).every((it: string): boolean => typeof it === 'string') &&
          Object.values(index.pictures).every((it: Picture): boolean =>
            typeof it.mimeType === 'string' && Array.isArray(it.unsent) && Array.isArray(it.sessions));
        if (whole) return index;
      } catch {
        // Damaged: the next change writes a new one.
      }
    }
    return { pictures: {}, attachments: {} };
  }

  /** Changes the index, and deletes the pictures nothing uses any more. */
  private async update(change: (index: PictureIndex) => void): Promise<void> {
    const index = await this.index();
    const before = JSON.stringify(index);
    change(index);
    // Those the limit or the system took leave the index too.
    const files = new Set<string>((await this.files.list(this.folder)).map((it: PictureFile): string => it.name));
    for (const hash of Object.keys(index.pictures)) {
      const picture = index.pictures[hash];
      const unused = picture.unsent.length === 0 && picture.sessions.length === 0;
      if (unused && files.has(hash) && PICTURE_NAME.test(hash)) await this.files.remove(this.path(hash));
      if (unused || !files.has(hash)) delete index.pictures[hash];
    }
    for (const id of Object.keys(index.attachments)) {
      if (index.pictures[index.attachments[id]] === undefined) delete index.attachments[id];
    }
    const after = JSON.stringify(index);
    if (after !== before) await this.files.write(this.path(INDEX_NAME), utf8Encode(after));
  }

  private isDeleted(sessionId: string): boolean {
    return this.deletions.permanent.has(sessionId) || this.deletions.temporary.has(sessionId);
  }

  /** A temporary marker lasts only until the host operation that could bring the session back ends. */
  private async pruneDeletedSessions(): Promise<void> {
    for (const sessionId of this.deletions.temporary) {
      if ((this.deletions.uses.get(sessionId) ?? 0) === 0) this.deletions.temporary.delete(sessionId);
    }
  }
}

/** The pictures of one server's computers, each computer's in a folder of its own under `root`. */
export class PictureStore {
  readonly files: PictureFiles;
  readonly limitBytes: number;
  readonly now: () => number;
  private readonly root: string;
  /** The roots of all servers, whose pictures share the limit. */
  private readonly sharingLimit: () => Promise<string[]>;
  private readonly caches: Map<string, PictureCache> = new Map();

  constructor(root: string, files: PictureFiles, limitBytes: number = PICTURE_CACHE_BYTES,
    sharingLimit: () => Promise<string[]> = async (): Promise<string[]> => [root], now: () => number = Date.now) {
    this.root = root;
    this.files = files;
    this.limitBytes = limitBytes;
    this.sharingLimit = sharingLimit;
    this.now = now;
  }

  /** One for each computer as long as the app runs, so that clearing reaches whoever holds it. */
  of(hostId: string): PictureCache {
    let cache = this.caches.get(hostId);
    if (cache === undefined) {
      // The id comes from the computer, so it never forms a path as it is.
      let name = '';
      for (const byte of utf8Encode(hostId)) name += byte.toString(16).padStart(2, '0');
      cache = new PictureCache(this.root + '/' + name, this);
      this.caches.set(hostId, cache);
    }
    return cache;
  }

  /** The picture of an attachment a draft holds, whichever computer it is on: no two give out the same id. */
  async attached(attachmentId: string): Promise<string | undefined> {
    for (const cache of this.caches.values()) {
      const url = await cache.attached(attachmentId);
      if (url !== undefined) return url;
    }
    return undefined;
  }

  /** Deletes every computer's pictures, and is done once they are gone. */
  async clearAll(): Promise<void> {
    for (const cache of this.caches.values()) void cache.clearAll();
    await inTurn((): Promise<void> => this.files.remove(this.root));
  }

  /** The bytes the pictures take on disk. */
  size(): Promise<number> {
    return inTurn(async (): Promise<number> => {
      let total = 0;
      for (const file of await this.pictures([this.root])) total += file.size;
      return total;
    }).catch((): number => 0);
  }

  /** Deletes the pictures looked at longest ago, whichever computer's, until the rest fit the limit. */
  async evict(): Promise<void> {
    const pictures = (await this.pictures(await this.sharingLimit()))
      .filter((it: PictureFile): boolean => PICTURE_NAME.test(it.name.substring(it.name.lastIndexOf('/') + 1)))
      .sort((a: PictureFile, b: PictureFile): number => a.seenAt - b.seenAt);
    let total = 0;
    for (const file of pictures) total += file.size;
    for (const file of pictures) {
      if (total <= this.limitBytes) return;
      await this.files.remove(file.name);
      total -= file.size;
    }
  }

  /** The files in every computer's folder under these roots, by their whole paths. */
  private async pictures(roots: string[]): Promise<PictureFile[]> {
    const found: PictureFile[] = [];
    for (const root of roots) {
      for (const host of await this.files.list(root)) {
        const folder = root + '/' + host.name;
        for (const file of await this.files.list(folder)) {
          found.push({ name: folder + '/' + file.name, size: file.size, seenAt: file.seenAt });
        }
      }
    }
    return found;
  }
}

/** Deletes a removed server's pictures after whatever is still being written there. */
export function removePictures(root: string, files: PictureFiles): Promise<void> {
  return inTurn((): Promise<void> => files.remove(root)).catch((): void => {});
}
