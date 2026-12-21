/** Image handle that can be released when a partial decode fails. */
export interface ReleasableImage {
  release(): Promise<void>;
}

/** A plush preset's felt images: dye mask plus shading overlay. */
export class FeltImagePair<T extends ReleasableImage> {
  dye: T;
  shade: T;

  constructor(dye: T, shade: T) {
    this.dye = dye;
    this.shade = shade;
  }
}

/**
 * Caches decoded felt pairs per preset. Releases a decoded dye image if decoding its shade fails,
 * and removes failed attempts from the in-flight map so a later redraw can retry.
 */
export class FeltImageCache<T extends ReleasableImage> {
  private readonly ready: Map<string, FeltImagePair<T>> = new Map<string, FeltImagePair<T>>();
  private readonly loading: Map<string, Promise<boolean>> = new Map<string, Promise<boolean>>();

  get(animal: string): FeltImagePair<T> | undefined {
    return this.ready.get(animal);
  }

  load(animal: string, decode: (path: string) => Promise<T>): Promise<boolean> {
    if (this.ready.has(animal)) return Promise.resolve(true);
    const pending = this.loading.get(animal);
    if (pending !== undefined) return pending;
    let settled = false;
    const task = this.readPair(animal, decode).then((ok: boolean): boolean => {
      settled = true;
      this.loading.delete(animal);
      return ok;
    });
    if (!settled) {
      this.loading.set(animal, task);
    }
    return task;
  }

  private async readPair(animal: string, decode: (path: string) => Promise<T>): Promise<boolean> {
    let dye: T | undefined = undefined;
    try {
      dye = await decode(`bot-felt/${animal}-dye.png`);
      const shade = await decode(`bot-felt/${animal}-shade.png`);
      this.ready.set(animal, new FeltImagePair<T>(dye, shade));
      return true;
    } catch {
      if (dye !== undefined) {
        try {
          await dye.release();
        } catch {
          // Ignore cleanup release errors.
        }
      }
      return false;
    }
  }
}
