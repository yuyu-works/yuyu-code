// Keeps the app running for a short while after the user leaves it. Someone who shares from another
// app goes back there at once, and the system would stop an upload within seconds.

import { backgroundTaskManager } from '@kit.BackgroundTasksKit';

/** Lets the app go on in the background, for as long as the system allows, until the result is called. */
export function keepRunning(reason: string): () => void {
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
    requestId = backgroundTaskManager.requestSuspendDelay(reason, release).requestId;
  } catch {
    // Refused, such as when today's time is used up. The work goes on while the app is open.
  }
  return release;
}

/** Runs `work` to its end also in the background, for as long as the system allows. */
export async function finishInBackground<T>(work: () => Promise<T>): Promise<T> {
  const release = keepRunning('Finish sending shared content');
  try {
    return await work();
  } finally {
    release();
  }
}
