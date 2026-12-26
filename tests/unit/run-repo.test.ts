import { describe, expect, it } from 'vitest';
import { transition } from '../../src/core/fsm';
import { MemoryKV } from '../../src/storage/kv';
import { RECENT_RUNS_CAP, RunRepo } from '../../src/storage/run-repo';
import { makeRun, T0 } from '../helpers/runs';

describe('RunRepo', () => {
  it('keeps active runs in session and archives finished ones to local', async () => {
    const local = new MemoryKV();
    const session = new MemoryKV();
    const repo = new RunRepo(local, session);
    const run = { ...makeRun(), tabId: 7 };
    await repo.save(run);
    expect((await repo.byTab(7))?.id).toBe('run-1');
    expect((await repo.byItem('item-1'))?.id).toBe('run-1');

    const failed = transition(run, { type: 'FAIL', code: 'TIMEOUT', reason: 'x' }, T0);
    if (!failed.ok) throw new Error('unexpected');
    await repo.save(failed.run);
    expect(await repo.active()).toEqual([]);
    expect((await repo.recent())[0]?.state).toBe('FAILED');
    expect(local.data.has('runs.recent')).toBe(true);
  });

  it('update is atomic and returns undefined for unknown runs', async () => {
    const repo = new RunRepo(new MemoryKV(), new MemoryKV());
    await repo.save(makeRun());
    await Promise.all(
      [1, 2, 3].map(() =>
        repo.update('run-1', (r) => ({ ...r, attempts: { k: (r.attempts.k ?? 0) + 1 } })),
      ),
    );
    expect((await repo.get('run-1'))?.attempts.k).toBe(3);
    expect(await repo.update('nope', (r) => r)).toBeUndefined();
  });

  it('caps the recent list', async () => {
    const repo = new RunRepo(new MemoryKV(), new MemoryKV());
    for (let i = 0; i < RECENT_RUNS_CAP + 5; i++) {
      await repo.save({ ...makeRun(), id: `r${i}`, state: 'ABORTED' });
    }
    expect(await repo.recent()).toHaveLength(RECENT_RUNS_CAP);
  });
});
