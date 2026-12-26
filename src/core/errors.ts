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
