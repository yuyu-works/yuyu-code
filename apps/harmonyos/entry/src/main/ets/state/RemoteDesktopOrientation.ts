export interface OrientationWindow<T> {
  follow: T;
  portrait: T;
  landscape: T;
  read: () => T | undefined;
  write: (orientation: T) => void;
}

// The orientation belongs to the whole window. The desktop page borrows it and gives back the one it found.
export class RemoteDesktopOrientation<T> {
  private readonly window: OrientationWindow<T>;
  private found: T | undefined = undefined;

  constructor(window: OrientationWindow<T>) {
    this.window = window;
  }

  enter(): void {
    if (this.found === undefined) this.borrow(this.window.follow);
  }

  turn(landscape: boolean): void {
    this.borrow(landscape ? this.window.landscape : this.window.portrait);
  }

  leave(): void {
    const found = this.found;
    this.found = undefined;
    if (found !== undefined) this.window.write(found);
  }

  // Without an orientation to give back, leave the window as it is.
  private borrow(orientation: T): void {
    if (this.found === undefined) this.found = this.window.read();
    if (this.found !== undefined) this.window.write(orientation);
  }
}
