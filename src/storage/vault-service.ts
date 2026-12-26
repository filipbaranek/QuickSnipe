import { Mutex } from '../core/mutex';
import { err, ok, type Result } from '../core/result';
import { openSecrets, sealSecrets, SecretsSchema, type Secrets } from '../crypto/vault';
import type { KVStore } from './kv';
import { KEYS } from './keys';

export type VaultStatus = 'empty' | 'locked' | 'unlocked';
export type VaultError =
  'exists' | 'missing' | 'wrongPassword' | 'corrupt' | 'weakPassword' | 'invalid';

export const MIN_PASSWORD_LENGTH = 8;

/**
 * Encrypted blob → `local` (disk). Decrypted secrets → `session` (memory only, cleared when the
 * browser closes or on lock()). The master password itself is never stored anywhere.
 */
export class VaultService {
  private readonly mutex = new Mutex();

  constructor(
    private readonly local: KVStore,
    private readonly session: KVStore,
    private readonly opts: {
      iterations?: number | undefined;
      onUnlock?: (s: Secrets) => void;
      onLock?: () => void;
    } = {},
  ) {}

  async status(): Promise<VaultStatus> {
    if ((await this.local.get(KEYS.vaultBlob)) === undefined) return 'empty';
    return (await this.session.get(KEYS.vaultUnlocked)) === undefined ? 'locked' : 'unlocked';
  }

  /** Creates the vault and leaves it unlocked. Refuses to overwrite an existing one. */
  create(password: string, secrets: Secrets): Promise<Result<VaultStatus, VaultError>> {
    return this.mutex.run(async () => {
      if ((await this.local.get(KEYS.vaultBlob)) !== undefined) return err('exists');
      return this.seal(password, secrets);
    });
  }

  unlock(password: string): Promise<Result<VaultStatus, VaultError>> {
    return this.mutex.run(async () => {
      const blob = await this.local.get(KEYS.vaultBlob);
      if (blob === undefined) return err('missing');
      const r = await openSecrets(password, blob);
      if (!r.ok) return err(r.error);
      await this.session.set(KEYS.vaultUnlocked, r.value);
      this.opts.onUnlock?.(r.value);
      return ok('unlocked');
    });
  }

  /** Replaces the secrets (and optionally the password). Requires the current password. */
  update(
    currentPassword: string,
    secrets: Secrets,
    newPassword?: string,
  ): Promise<Result<VaultStatus, VaultError>> {
    return this.mutex.run(async () => {
      const blob = await this.local.get(KEYS.vaultBlob);
      if (blob === undefined) return err('missing');
      const r = await openSecrets(currentPassword, blob);
      if (!r.ok) return err(r.error);
      return this.seal(newPassword ?? currentPassword, secrets);
    });
  }

  /** "Lock / forget secrets": wipes the decrypted copy from memory. */
  lock(): Promise<VaultStatus> {
    return this.mutex.run(async (): Promise<VaultStatus> => {
      await this.session.remove(KEYS.vaultUnlocked);
      this.opts.onLock?.();
      return (await this.local.get(KEYS.vaultBlob)) === undefined ? 'empty' : 'locked';
    });
  }

  /** Deletes the vault entirely. */
  destroy(): Promise<VaultStatus> {
    return this.mutex.run(async (): Promise<VaultStatus> => {
      await this.session.remove(KEYS.vaultUnlocked);
      await this.local.remove(KEYS.vaultBlob);
      this.opts.onLock?.();
      return 'empty';
    });
  }

  /** Decrypted secret, or undefined if locked/empty/not set. */
  async get<K extends keyof Secrets>(name: K): Promise<Secrets[K] | undefined> {
    const s = SecretsSchema.safeParse(await this.session.get(KEYS.vaultUnlocked));
    return s.success ? s.data[name] : undefined;
  }

  /** Called on service-worker start: re-registers already-unlocked secrets (e.g. for redaction). */
  async restore(): Promise<void> {
    const s = SecretsSchema.safeParse(await this.session.get(KEYS.vaultUnlocked));
    if (s.success) this.opts.onUnlock?.(s.data);
  }

  private async seal(password: string, secrets: Secrets): Promise<Result<VaultStatus, VaultError>> {
    if (password.length < MIN_PASSWORD_LENGTH) return err('weakPassword');
    const valid = SecretsSchema.safeParse(secrets);
    if (!valid.success) return err('invalid');
    const blob = await sealSecrets(password, valid.data, { iterations: this.opts.iterations });
    await this.local.set(KEYS.vaultBlob, blob);
    await this.session.set(KEYS.vaultUnlocked, valid.data);
    this.opts.onUnlock?.(valid.data);
    return ok('unlocked');
  }
}
