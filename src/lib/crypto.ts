/**
 * Password hashing and token generation with the Web Crypto API, which is
 * available in every modern browser and in Node 20+.
 */

const PBKDF2_ITERATIONS = 120_000;
const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
export const REF_ALPHABET = '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function randomHex(byteLength: number): string {
  return toHex(randomBytes(byteLength));
}

/** Unbiased random string from an alphabet. */
export function randomString(length: number, alphabet: string = KEY_ALPHABET): string {
  const out: string[] = [];
  const limit = 256 - (256 % alphabet.length);
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < limit && out.length < length) out.push(alphabet[byte % alphabet.length]);
    }
  }
  return out.join('');
}

/** A numeric one-time code such as "482196". */
export function randomDigits(length: number): string {
  return randomString(length, '0123456789');
}

export function newSalt(): string {
  return randomHex(16);
}

export async function hashPassword(password: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS },
    key,
    256,
  );
  return toHex(new Uint8Array(bits));
}

/** Constant-time comparison of two hex digests. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyPassword(password: string, salt: string, expectedHash: string): Promise<boolean> {
  return safeEqual(await hashPassword(password, salt), expectedHash);
}

/** API key in the form <kind>_<mode>_<merchant>_<random>, such as pk_test_10482_Hc81vQ2mLp0aZ7rTe5Ux. */
export function apiKey(kind: 'pk' | 'sk', mode: 'live' | 'test', merchantId: number): string {
  return `${kind}_${mode}_${merchantId}_${randomString(20)}`;
}

/** Webhook signing secret in the form whsec_<mode>_<random>. */
export function webhookSecret(mode: 'live' | 'test'): string {
  return `whsec_${mode}_${randomString(16)}`;
}
