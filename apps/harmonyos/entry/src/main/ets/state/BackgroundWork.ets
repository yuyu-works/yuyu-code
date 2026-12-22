// Keeps the app running for a short while after the user leaves it. Someone who shares from another
// app goes back there at once, and the system would stop an upload within seconds.

import { backgroundTaskManager } from '@kit.BackgroundTasksKit';

/** Runs `work` to its end also in the background, for as long as the system allows. */
export async function finishInBackground<T>(work: () => Promise<T>): Promise<T> {
  let requestId: number = -1;
  const release = (): void => {
    if (requestId < 0) return;
    const ending = requestId;
    requestId = -1;
    try {
      backgroundTaskManager.cancelSuspendDelay(ending);
    } catch {
      // The system ended it already.
    }
  };
  try {
    requestId = backgroundTaskManager.requestSuspendDelay('Finish sending shared content', release).requestId;
  } catch {
    // Refused, such as when today's time is used up. The work goes on while the app is open.
  }
  try {
    return await work();
  } finally {
    release();
  }
}
