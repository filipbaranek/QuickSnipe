import type { FailureCode } from './types';

/** Thrown by page drivers when a step can't be completed. The step executor turns it into a
 *  FAIL event with this code, so the reason ends up in the run history and the notification. */
export class DriverError extends Error {
  constructor(
    readonly code: FailureCode,
    message: string,
  ) {
    super(message);
    this.name = 'DriverError';
  }
}

/** Thrown by OrchestratorIO.execute when the tab still exists but the step's reply was lost,
 *  typically because the step triggered a full page navigation (the content script that was
 *  running it is gone). The run continues with the next page report. */
export class NavigatedAwayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NavigatedAwayError';
  }
}
