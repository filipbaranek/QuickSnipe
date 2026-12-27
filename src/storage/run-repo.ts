import { isTerminal, type Run } from '../core/fsm';
import { Mutex } from '../core/mutex';
import type { KVStore } from './kv';
import { KEYS } from './keys';

export const RECENT_RUNS_CAP = 20;

/**
 * Active runs live in session storage: they survive service-worker restarts (so a checkout
 * continues across page loads) but not a browser restart (a half-done checkout should not
 * resume the next morning). Finished runs are moved to local storage for debugging/reports.
 */
export class RunRepo {
  private readonly mutex = new Mutex();

  constructor(
    private readonly local: KVStore,
    private readonly session: KVStore,
  ) {}

  private async activeMap(): Promise<Record<string, Run>> {
    return (await this.session.get<Record<string, Run>>(KEYS.activeRuns)) ?? {};
  }

  async active(): Promise<Run[]> {
    return Object.values(await this.activeMap());
  }
  async get(id: string): Promise<Run | undefined> {
    return (await this.activeMap())[id];
  }
  async byTab(tabId: number): Promise<Run | undefined> {
    return (await this.active()).find((r) => r.tabId === tabId);
  }
  async byItem(itemId: string): Promise<Run | undefined> {
    return (await this.active()).find((r) => r.itemId === itemId);
  }
  async recent(): Promise<Run[]> {
    return (await this.local.get<Run[]>(KEYS.recentRuns)) ?? [];
  }

  /** Saves a run; terminal runs are archived to the recent list. */
  save(run: Run): Promise<void> {
    return this.mutex.run(async () => {
      const map = await this.activeMap();
      if (isTerminal(run.state)) {
        delete map[run.id];
        const recent = (await this.recent()).filter((r) => r.id !== run.id);
        await this.local.set(KEYS.recentRuns, [run, ...recent].slice(0, RECENT_RUNS_CAP));
      } else {
        map[run.id] = run;
      }
      await this.session.set(KEYS.activeRuns, map);
    });
  }

  /**
   * Saves only if the run is still active. Used by the orchestrator after each step, so a run
   * that was aborted (popup "stop", watchdog, tab closed) while a step was executing is not
   * brought back by the step's late result. Returns false if the run is gone.
   */
  replaceIfActive(run: Run): Promise<boolean> {
    return this.mutex.run(async () => {
      const map = await this.activeMap();
      if (!map[run.id]) return false;
      if (isTerminal(run.state)) {
        delete map[run.id];
        const recent = (await this.recent()).filter((r) => r.id !== run.id);
        await this.local.set(KEYS.recentRuns, [run, ...recent].slice(0, RECENT_RUNS_CAP));
      } else {
        map[run.id] = run;
      }
      await this.session.set(KEYS.activeRuns, map);
      return true;
    });
  }

  /** Atomic read-modify-write of one run. Returns the updated run, or undefined if not active. */
  update(id: string, fn: (r: Run) => Run): Promise<Run | undefined> {
    return this.mutex.run(async () => {
      const map = await this.activeMap();
      const cur = map[id];
      if (!cur) return undefined;
      const next = fn(cur);
      if (isTerminal(next.state)) {
        delete map[id];
        const recent = (await this.recent()).filter((r) => r.id !== id);
        await this.local.set(KEYS.recentRuns, [next, ...recent].slice(0, RECENT_RUNS_CAP));
      } else {
        map[id] = next;
      }
      await this.session.set(KEYS.activeRuns, map);
      return next;
    });
  }
}
