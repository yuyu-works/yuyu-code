/** Image handle that can be released when a partial decode fails. */
export interface ReleasableImage {
  release(): Promise<void>;
}

/** Failure stage reported when loading or cleaning up a felt image pair. */
export type FeltImageErrorStage = 'dye' | 'shade' | 'release';

/** Optional hook for logging decode or cleanup failures without coupling the cache to platform APIs. */
export type FeltImageErrorHandler = (
  stage: FeltImageErrorStage,
  animal: string,
  error: Object,
) => void;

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
 * Whether a character figure's body/beside ops may be painted on this redraw.
 * Plush presets depend on their felt dye/shade pair; painting before that pair decodes
 * would flash unbacked eyes and accessories on a bare tile.
 */
export function shouldPaintFigureLayers(needsFelt: boolean, hasFelt: boolean): boolean {
  return !needsFelt || hasFelt;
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

  load(
    animal: string,
    decode: (path: string) => Promise<T>,
    onError?: FeltImageErrorHandler,
  ): Promise<boolean> {
    if (this.ready.has(animal)) return Promise.resolve(true);
    const pending = this.loading.get(animal);
    if (pending !== undefined) return pending;
    let settled = false;
    const task = this.readPair(animal, decode, onError).then((ok: boolean): boolean => {
      settled = true;
      this.loading.delete(animal);
      return ok;
    });
    if (!settled) {
      this.loading.set(animal, task);
    }
    return task;
  }

  private reportError(
    onError: FeltImageErrorHandler | undefined,
    stage: FeltImageErrorStage,
    animal: string,
    error: Object,
  ): void {
    if (onError === undefined) return;
    try {
      onError(stage, animal, error);
    } catch {
      // Never let a logging callback break failure cleanup or in-flight clearing.
    }
  }

  private async readPair(
    animal: string,
    decode: (path: string) => Promise<T>,
    onError?: FeltImageErrorHandler,
  ): Promise<boolean> {
    let dye: T | undefined = undefined;
    let stage: FeltImageErrorStage = 'dye';
    try {
      dye = await decode(`bot-felt/${animal}-dye.png`);
      stage = 'shade';
      const shade = await decode(`bot-felt/${animal}-shade.png`);
      this.ready.set(animal, new FeltImagePair<T>(dye, shade));
      return true;
    } catch (error) {
      this.reportError(onError, stage, animal, error as Object);
      if (dye !== undefined) {
        try {
          await dye.release();
        } catch (releaseError) {
          this.reportError(onError, 'release', animal, releaseError as Object);
        }
      }
      return false;
    }
  }
}
