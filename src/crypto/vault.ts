// Secret vault: AES-GCM-256 encryption with a key derived from your master password (PBKDF2).
//
// - PBKDF2-SHA-256 with 600 000 iterations (OWASP recommendation) and a random 16-byte salt
//   makes brute-forcing the password from a stolen blob slow.
// - AES-GCM with a random 12-byte IV is authenticated encryption: a wrong password or any
//   tampering makes decryption fail, so no separate "password check" value is stored.
// - The derived key is non-extractable and only lives for the duration of one call.
// Uses the Web Crypto API (crypto.subtle), available in service workers and in Node for tests.

import { z } from 'zod';
import { err, ok, type Result } from '../core/result';
import { fromBase64, toBase64 } from './encoding';

export const VAULT_ITERATIONS = 600_000;
const AAD = new TextEncoder().encode('quicksnipe-vault-v1');

export const SecretsSchema = z.object({
  cvv: z
    .string()
    .regex(/^\d{3,4}$/, 'CVV must be 3 or 4 digits')
    .optional(),
});
export type Secrets = z.infer<typeof SecretsSchema>;

export const VaultBlobSchema = z.object({
  v: z.literal(1),
  kdf: z.object({
    name: z.literal('PBKDF2'),
    hash: z.literal('SHA-256'),
    iterations: z.int().min(1000),
    salt: z.string().min(1),
  }),
  cipher: z.object({ name: z.literal('AES-GCM'), iv: z.string().min(1) }),
  ct: z.string().min(1),
  createdAt: z.int(),
});
export type VaultBlob = z.infer<typeof VaultBlobSchema>;

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false, // non-extractable
    ['encrypt', 'decrypt'],
  );
}

export async function sealSecrets(
  password: string,
  secrets: Secrets,
  opts: { iterations?: number | undefined; now?: number | undefined } = {},
): Promise<VaultBlob> {
  const valid = SecretsSchema.parse(secrets);
  const iterations = opts.iterations ?? VAULT_ITERATIONS;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, iterations);
  const plaintext = new TextEncoder().encode(JSON.stringify(valid));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: AAD },
    key,
    plaintext,
  );
  return {
    v: 1,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: toBase64(salt) },
    cipher: { name: 'AES-GCM', iv: toBase64(iv) },
    ct: toBase64(new Uint8Array(ct)),
    createdAt: opts.now ?? Date.now(),
  };
}

export type OpenError = 'wrongPassword' | 'corrupt';

export async function openSecrets(
  password: string,
  blob: unknown,
): Promise<Result<Secrets, OpenError>> {
  const parsed = VaultBlobSchema.safeParse(blob);
  if (!parsed.success) return err('corrupt');
  const b = parsed.data;
  let plaintext: ArrayBuffer;
  try {
    const key = await deriveKey(password, fromBase64(b.kdf.salt), b.kdf.iterations);
    plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(b.cipher.iv), additionalData: AAD },
      key,
      fromBase64(b.ct),
    );
  } catch {
    // GCM authentication failed: wrong password (or tampered data, indistinguishable by design).
    return err('wrongPassword');
  }
  try {
    const secrets = SecretsSchema.safeParse(JSON.parse(new TextDecoder().decode(plaintext)));
    return secrets.success ? ok(secrets.data) : err('corrupt');
  } catch {
    return err('corrupt');
  }
}
