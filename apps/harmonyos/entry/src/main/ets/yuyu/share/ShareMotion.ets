import type { AnimatorOptions, AnimatorResult, UIContext } from '@kit.ArkUI';

// Use the presented fraction for both layout and painting. A cancelled animator
// can still deliver its last frame or finish after the next change.
export class ShareMotion {
  private active?: AnimatorResult;

  stop(): void {
    const old = this.active;
    this.active = undefined;
    old?.cancel();
  }

  play(context: UIContext, duration: number, draw: (progress: number) => void): void {
    this.stop();
    const options: AnimatorOptions = {
      duration, easing: 'ease-in-out', delay: 0, fill: 'forwards', direction: 'normal', iterations: 1, begin: 0, end: 1
    };
    try {
      const animator = context.createAnimator(options);
      this.active = animator;
      animator.onFrame = (progress: number): void => {
        if (this.active === animator) draw(progress);
      };
      animator.onFinish = (): void => {
        if (this.active !== animator) return;
        this.active = undefined;
        draw(1);
      };
      animator.play();
    } catch {
      this.active = undefined;
      draw(1);
    }
  }
}
