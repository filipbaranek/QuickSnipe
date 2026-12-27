// Waiting for the page instead of sleeping. A MutationObserver is a callback the browser calls
// whenever the DOM tree changes (like connecting to a model's rowsInserted/dataChanged signals);
// we re-evaluate the condition on each change and resolve as soon as it holds.

import { DriverError } from '../core/errors';

export interface WaitOptions {
  timeoutMs: number;
  /** For the error message: "waiting for <description>". */
  description: string;
  root?: Node | undefined;
  signal?: AbortSignal | undefined;
  /** Safety-net re-check interval for changes that don't mutate the DOM (CSS transitions). */
  pollMs?: number | undefined;
}

/**
 * Resolves with the first truthy value returned by `probe`, re-checking on every DOM mutation.
 * Rejects with DriverError(ELEMENT_NOT_FOUND) after `timeoutMs`.
 */
export function waitFor<T>(
  probe: () => T | null | undefined | false,
  opts: WaitOptions,
): Promise<T> {
  const first = probe();
  if (first) return Promise.resolve(first);

  const root = opts.root ?? document;
  return new Promise<T>((resolve, reject) => {
    let scheduled = false;
    let done = false;

    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      observer.disconnect();
      clearTimeout(timer);
      clearInterval(poll);
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const check = () => {
      scheduled = false;
      if (done) return;
      try {
        const v = probe();
        if (v) finish(() => resolve(v));
      } catch (e) {
        finish(() => reject(e instanceof Error ? e : new Error(String(e))));
      }
    };
    // Coalesce bursts of mutations (React re-renders) into one check per ~frame.
    const schedule = () => {
      if (!scheduled) {
        scheduled = true;
        setTimeout(check, 16);
      }
    };
    const onAbort = () => finish(() => reject(new DriverError('INTERNAL', 'aborted')));

    const observer = new MutationObserver(schedule);
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    const poll = setInterval(schedule, opts.pollMs ?? 250);
    const timer = setTimeout(
      () =>
        finish(() =>
          reject(
            new DriverError(
              'ELEMENT_NOT_FOUND',
              `timed out after ${opts.timeoutMs} ms waiting for ${opts.description}`,
            ),
          ),
        ),
      opts.timeoutMs,
    );
    opts.signal?.addEventListener('abort', onAbort);
  });
}

/** Like waitFor, but resolves to null instead of rejecting on timeout. */
export async function waitForOptional<T>(
  probe: () => T | null | undefined | false,
  opts: Omit<WaitOptions, 'description'>,
): Promise<T | null> {
  try {
    return await waitFor(probe, { ...opts, description: 'optional condition' });
  } catch (e) {
    if (e instanceof DriverError && e.code === 'ELEMENT_NOT_FOUND') return null;
    throw e;
  }
}

/**
 * Resolves once the DOM under `root` has had no mutations for `quietMs` (an SPA finished
 * rendering), or after `maxMs` at the latest (pages with animations never go fully quiet).
 */
export function waitForQuiet(root: Node, opts: { quietMs: number; maxMs: number }): Promise<void> {
  return new Promise((resolve) => {
    let quiet = setTimeout(done, opts.quietMs);
    const max = setTimeout(done, opts.maxMs);
    const view = (root.ownerDocument ?? (root as Document)).defaultView ?? window;
    const observer = new view.MutationObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(done, opts.quietMs);
    });
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    function done() {
      observer.disconnect();
      clearTimeout(quiet);
      clearTimeout(max);
      resolve();
    }
  });
}
