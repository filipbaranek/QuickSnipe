import { describe, expect, it } from 'vitest';
import { Logger, RingBuffer, bufferSink, type LogEntry } from '../../src/core/log';
import { maskText, Redactor, REDACTED } from '../../src/core/redact';
import { openSecrets, sealSecrets, VAULT_ITERATIONS } from '../../src/crypto/vault';
import { MemoryKV } from '../../src/storage/kv';
import { VaultService } from '../../src/storage/vault-service';

const FAST = { iterations: 1000 }; // the real 600k iterations are tested once below

describe('vault crypto', () => {
  it('round-trips secrets', async () => {
    const blob = await sealSecrets('correct horse', { cvv: '123' }, FAST);
    expect(await openSecrets('correct horse', blob)).toEqual({ ok: true, value: { cvv: '123' } });
  });

  it('wrong password fails', async () => {
    const blob = await sealSecrets('correct horse', { cvv: '123' }, FAST);
    expect(await openSecrets('wrong horse!', blob)).toEqual({ ok: false, error: 'wrongPassword' });
  });

  it('tampering is detected (AES-GCM authentication)', async () => {
    const blob = await sealSecrets('correct horse', { cvv: '123' }, FAST);
    const ct = atob(blob.ct);
    const flipped = String.fromCharCode(ct.charCodeAt(0) ^ 1) + ct.slice(1);
    expect((await openSecrets('correct horse', { ...blob, ct: btoa(flipped) })).ok).toBe(false);
  });

  it('uses a fresh salt and IV every time, and never contains the plaintext', async () => {
    const a = await sealSecrets('correct horse', { cvv: '123' }, FAST);
    const b = await sealSecrets('correct horse', { cvv: '123' }, FAST);
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.cipher.iv).not.toBe(b.cipher.iv);
    expect(a.ct).not.toBe(b.ct);
    expect(JSON.stringify(a)).not.toContain('123');
  });

  it('defaults to 600 000 PBKDF2 iterations', async () => {
    const blob = await sealSecrets('correct horse', {});
    expect(blob.kdf.iterations).toBe(VAULT_ITERATIONS);
    expect(VAULT_ITERATIONS).toBeGreaterThanOrEqual(600_000);
  });

  it('rejects malformed blobs and invalid CVVs', async () => {
    expect(await openSecrets('x', { v: 2 })).toEqual({ ok: false, error: 'corrupt' });
    await expect(sealSecrets('correct horse', { cvv: '12a' }, FAST)).rejects.toThrow();
  });
});

describe('VaultService', () => {
  const setup = () => {
    const local = new MemoryKV();
    const session = new MemoryKV();
    const unlocked: string[] = [];
    const svc = new VaultService(local, session, {
      ...FAST,
      onUnlock: (s) => unlocked.push(s.cvv ?? ''),
    });
    return { local, session, svc, unlocked };
  };

  it('create → lock → unlock lifecycle', async () => {
    const { svc, local, session } = setup();
    expect(await svc.status()).toBe('empty');
    expect(await svc.create('correct horse', { cvv: '123' })).toEqual({
      ok: true,
      value: 'unlocked',
    });
    expect(await svc.get('cvv')).toBe('123');

    expect(await svc.lock()).toBe('locked');
    expect(await svc.get('cvv')).toBeUndefined();
    expect(session.data.size).toBe(0);

    expect((await svc.unlock('nope nope')).ok).toBe(false);
    expect((await svc.unlock('correct horse')).ok).toBe(true);
    expect(await svc.get('cvv')).toBe('123');

    // plaintext never reaches persistent storage
    expect(JSON.stringify([...local.data])).not.toContain('123');
  });

  it('refuses weak passwords and overwriting', async () => {
    const { svc } = setup();
    expect(await svc.create('short', {})).toEqual({ ok: false, error: 'weakPassword' });
    await svc.create('correct horse', {});
    expect(await svc.create('another long pw', {})).toEqual({ ok: false, error: 'exists' });
  });

  it('update requires the current password and can change it', async () => {
    const { svc } = setup();
    await svc.create('correct horse', { cvv: '123' });
    expect((await svc.update('wrong wrong', { cvv: '456' })).ok).toBe(false);
    expect((await svc.update('correct horse', { cvv: '456' }, 'battery staple')).ok).toBe(true);
    await svc.lock();
    expect((await svc.unlock('correct horse')).ok).toBe(false);
    expect((await svc.unlock('battery staple')).ok).toBe(true);
    expect(await svc.get('cvv')).toBe('456');
  });

  it('destroy wipes everything', async () => {
    const { svc, local, session } = setup();
    await svc.create('correct horse', { cvv: '123' });
    expect(await svc.destroy()).toBe('empty');
    expect(local.data.size + session.data.size).toBe(0);
  });
});

describe('redaction', () => {
  it('scrubs registered secrets as whole tokens only', () => {
    const r = new Redactor();
    r.addSecret('123');
    expect(r.text('cvv 123 entered')).toBe(`cvv ${REDACTED} entered`);
    expect(r.text('order 51234')).toBe('order 51234');
  });

  it('scrubs card numbers (Luhn-valid) and emails, keeps other numbers', () => {
    const r = new Redactor();
    expect(r.text('card 4111 1111 1111 1111')).toBe('card [CARD]');
    expect(r.text('ts 1700000000000')).toBe('ts 1700000000000');
    expect(r.text('mail jan.novak@example.cz')).toBe('mail [EMAIL]');
  });

  it('removes sensitive keys deeply and survives cycles', () => {
    const r = new Redactor();
    const o: Record<string, unknown> = { password: 'x', nested: { cvv: '1', ok: 'fine' } };
    o.self = o;
    expect(r.value(o)).toEqual({
      password: REDACTED,
      nested: { cvv: REDACTED, ok: 'fine' },
      self: '[Circular]',
    });
  });

  it('maskText keeps layout but hides content', () => {
    expect(maskText('Jan Novák, Praha 11000')).toBe('xxx xxxxx, xxxxx 00000');
  });
});

describe('Logger', () => {
  it('redacts before any sink sees the entry, and filters by level', () => {
    const buf = new RingBuffer<LogEntry>(10);
    const redactor = new Redactor();
    redactor.addSecret('987');
    const log = new Logger({
      scope: 't',
      sinks: [bufferSink(buf)],
      redactor,
      level: () => 'info',
      now: () => 1,
    });
    log.debug('hidden');
    log.info('filled cvv 987', { cvv: '987', step: 'payment' });
    expect(buf.toArray()).toEqual([
      {
        t: 1,
        level: 'info',
        scope: 't',
        msg: `filled cvv ${REDACTED}`,
        data: { cvv: REDACTED, step: 'payment' },
      },
    ]);
  });

  it('ring buffer keeps the newest entries', () => {
    const b = new RingBuffer<number>(3);
    [1, 2, 3, 4, 5].forEach((n) => b.push(n));
    expect(b.toArray()).toEqual([3, 4, 5]);
  });

  it('a throwing sink does not break logging', () => {
    const buf = new RingBuffer<LogEntry>(10);
    const log = new Logger({
      scope: 't',
      sinks: [
        () => {
          throw new Error('x');
        },
        bufferSink(buf),
      ],
      redactor: new Redactor(),
      level: () => 'debug',
    });
    expect(() => log.info('hi')).not.toThrow();
    expect(buf.toArray()).toHaveLength(1);
  });
});
