// Handles "the run's tab is now on page X": applies the PAGE event, then loops
// decide → execute → apply events until the flow has to wait (navigation, user, 3-D Secure).
// All I/O is injected (like passing an interface pointer), so this runs unchanged in the
// service worker and in unit tests with a simulated shop.

import { NavigatedAwayError } from './errors';
import { decideNext, withAttempt, type FlowContext } from './flow';
import { isTerminal, transitionAll, type Run, type RunEvent } from './fsm';
import type { Logger } from './log';
import type { StepCommand, StepResult } from './steps';
import type { PageKind } from './types';

export interface OrchestratorIO {
  now(): number;
  /** Sends the command to the content script in the run's tab and returns its result. */
  execute(command: StepCommand): Promise<StepResult>;
  navigate(url: string): Promise<void>;
  /** Persists the run (called after every change, so a worker restart loses nothing). */
  persist(run: Run): Promise<void>;
  log?: Logger | undefined;
}

export type PageOutcome =
  | { status: 'navigating'; run: Run }
  | { status: 'waiting'; run: Run; why: string }
  | { status: 'finished'; run: Run };

/** Safety net against decide/execute loops on one page. */
export const MAX_STEPS_PER_PAGE = 10;

export async function onPageReady(
  run: Run,
  page: PageKind,
  ctx: Omit<FlowContext, 'page'>,
  io: OrchestratorIO,
): Promise<PageOutcome> {
  let cur = await apply(run, [{ type: 'PAGE', kind: page }], io);
  const flowCtx: FlowContext = { ...ctx, page };

  for (let i = 0; i < MAX_STEPS_PER_PAGE; i++) {
    if (isTerminal(cur.state)) return { status: 'finished', run: cur };
    const d = decideNext(cur, flowCtx, io.now());
    switch (d.action) {
      case 'done':
        return { status: 'finished', run: cur };
      case 'wait':
        io.log?.debug(`run ${cur.id.slice(0, 8)} waiting: ${d.why}`);
        return { status: 'waiting', run: cur, why: d.why };
      case 'fail':
        cur = await apply(cur, [{ type: 'FAIL', code: d.code, reason: d.reason }], io);
        return { status: 'finished', run: cur };
      case 'navigate':
        cur = withAttempt(cur, d.attemptKey);
        await io.persist(cur);
        io.log?.info(`run ${cur.id.slice(0, 8)}: navigate → ${d.url}`);
        await io.navigate(d.url);
        return { status: 'navigating', run: cur };
      case 'execute': {
        cur = withAttempt(cur, d.attemptKey);
        await io.persist(cur);
        io.log?.info(`run ${cur.id.slice(0, 8)}: step ${d.command.type} on ${page}`);
        let result: StepResult;
        try {
          result = await io.execute(d.command);
        } catch (e) {
          if (e instanceof NavigatedAwayError) {
            // The page navigated before the step could reply. For the pay click we must assume
            // it happened (never click twice); other steps are simply re-decided on the next page.
            if (d.command.type === 'placeOrder') {
              cur = await apply(cur, [{ type: 'ORDER_SUBMITTED' }], io);
            }
            return { status: 'navigating', run: cur };
          }
          const reason = `content script unreachable: ${e instanceof Error ? e.message : String(e)}`;
          cur = await apply(cur, [{ type: 'FAIL', code: 'TAB_CLOSED', reason }], io);
          return { status: 'finished', run: cur };
        }
        cur = await apply(cur, result.events, io);
        if (isTerminal(cur.state)) return { status: 'finished', run: cur };
        if (result.expectNavigation) return { status: 'navigating', run: cur };
        break; // same page: decide again
      }
    }
  }
  cur = await apply(
    cur,
    [{ type: 'FAIL', code: 'STUCK', reason: `more than ${MAX_STEPS_PER_PAGE} steps on ${page}` }],
    io,
  );
  return { status: 'finished', run: cur };
}

/** Applies events; an invalid transition is a bug, so the run is failed rather than continued. */
async function apply(run: Run, events: readonly RunEvent[], io: OrchestratorIO): Promise<Run> {
  const now = io.now();
  const applied = transitionAll(run, events, now);
  const errors = applied.errors;
  let next = applied.run;
  if (errors.length) {
    io.log?.error(`run ${run.id}: invalid transition`, { errors });
    next = transitionAll(
      next,
      [{ type: 'FAIL', code: 'INTERNAL', reason: errors.join('; ') }],
      now,
    ).run;
  }
  if (next !== run) await io.persist(next);
  return next;
}
