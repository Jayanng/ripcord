/**
 * PIN unlock: the mnemonic stored encrypted on this device behind a
 * short PIN (fix 4, 2026-12-08).
 *
 * Before this, the mnemonic lived only in memory, so a page refresh
 * logged the user out and the full 12-word phrase had to be typed
 * again. Now the user sets a 6-digit PIN once, and after a refresh the
 * unlock screen asks for the PIN instead of the phrase.
 *
 * Security, stated honestly. With a PIN set, the phrase IS stored on
 * this device, encrypted with AES-GCM-256 under a key derived from
 * the PIN by PBKDF2-SHA-256 (100,000 iterations, a fresh 16-byte salt
 * per setup, a fresh 12-byte IV per encryption). The PIN is never
 * stored and the mnemonic is never stored in plaintext. A 6-digit PIN
 * is low entropy: the defence is the KDF cost (about a second per
 * guess) plus the lockout below, and that only slows guessing on THIS
 * device. An attacker who extracts the encrypted blob can brute-force
 * it offline, where only the KDF cost protects it, and the lockout
 * state lives in the same localStorage, so it can be cleared by
 * anyone with device access. The PIN protects against casual access,
 * not against a determined attacker with the blob. The seed phrase
 * always remains the ultimate recovery: a forgotten PIN never locks
 * anyone out, because the phrase route still works and lets them set
 * a new PIN. Per-device storage: a new device still needs the phrase.
 *
 * All storage access is guarded; anything malformed returns null or
 * a safe default, never throws. WebCrypto requires a secure context:
 * if crypto.subtle is unavailable, PIN setup fails loudly instead of
 * falling back to anything weaker.
 */

export interface PinVaultBlob {
  v: 1;
  kdf: 'pbkdf2-sha256';
  iter: number;
  salt: string;
  iv: string;
  ct: string;
}

const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
/** A PIN is exactly 6 digits. */
const PIN_PATTERN = /^\d{6}$/;

function vaultKey(xOnlyHex: string): string {
  return `ripcord:pin-vault:${xOnlyHex.trim().toLowerCase()}`;
}

function attemptsKey(xOnlyHex: string): string {
  return `ripcord:pin-attempts:${xOnlyHex.trim().toLowerCase()}`;
}

interface PinAttempts {
  failures: number;
  lockedUntil: number;
}

function readAttempts(xOnlyHex: string): PinAttempts {
  try {
    if (typeof localStorage === 'undefined') return { failures: 0, lockedUntil: 0 };
    const raw = localStorage.getItem(attemptsKey(xOnlyHex));
    if (!raw) return { failures: 0, lockedUntil: 0 };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { failures: 0, lockedUntil: 0 };
    const record = parsed as Record<string, unknown>;
    if (typeof record.failures !== 'number' || !Number.isInteger(record.failures) || record.failures < 0) {
      return { failures: 0, lockedUntil: 0 };
    }
    if (typeof record.lockedUntil !== 'number' || !Number.isInteger(record.lockedUntil) || record.lockedUntil < 0) {
      return { failures: 0, lockedUntil: 0 };
    }
    return { failures: record.failures, lockedUntil: record.lockedUntil };
  } catch {
    return { failures: 0, lockedUntil: 0 };
  }
}

function writeAttempts(xOnlyHex: string, attempts: PinAttempts): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(attemptsKey(xOnlyHex), JSON.stringify(attempts));
  } catch {
    // Best-effort: the KDF cost still throttles guesses.
  }
}

function clearAttempts(xOnlyHex: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(attemptsKey(xOnlyHex));
  } catch {
    // Best-effort.
  }
}

/**
 * Lockout after failed PIN guesses. The first two failures are free
 * (a typo must not lock anyone out); then 30 s, 2 min, 10 min, and
 * 30 min from the sixth failure on. Returns the ms epoch until which
 * the PIN is locked, or 0 when it is not locked.
 */
export function pinLockedUntil(xOnlyHex: string): number {
  const attempts = readAttempts(xOnlyHex);
  return attempts.lockedUntil > Date.now() ? attempts.lockedUntil : 0;
}

function lockoutForFailures(failures: number): number {
  if (failures < 3) return 0;
  if (failures === 3) return 30_000;
  if (failures === 4) return 2 * 60_000;
  if (failures === 5) return 10 * 60_000;
  return 30 * 60_000;
}

function recordFailedAttempt(xOnlyHex: string): void {
  const attempts = readAttempts(xOnlyHex);
  const failures = attempts.failures + 1;
  writeAttempts(xOnlyHex, { failures, lockedUntil: Date.now() + lockoutForFailures(failures) });
}

function encodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function subtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('PIN unlock needs a secure connection (WebCrypto is unavailable here).');
  return subtle;
}

async function deriveKey(pin: string, salt: Uint8Array): Promise<CryptoKey> {
  const subtle = subtleCrypto();
  const base = await subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function parseBlob(raw: string | null): PinVaultBlob | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const blob = parsed as Record<string, unknown>;
    if (blob.v !== 1 || blob.kdf !== 'pbkdf2-sha256') return null;
    if (typeof blob.iter !== 'number' || blob.iter !== PBKDF2_ITERATIONS) return null;
    if (typeof blob.salt !== 'string' || typeof blob.iv !== 'string' || typeof blob.ct !== 'string') return null;
    // Structural validation (audit fix): canonical base64, exactly
    // 16 salt bytes and 12 IV bytes, and a ciphertext longer than the
    // 16-byte GCM tag. A malformed blob is not a PIN vault at all, so
    // hasPinVault returns false and the unlock screen falls back to
    // the phrase form, instead of failing PIN attempts against garbage.
    const salt = decodeBytes(blob.salt);
    const iv = decodeBytes(blob.iv);
    const ct = decodeBytes(blob.ct);
    if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || ct.length <= 16) return null;
    if (encodeBytes(salt) !== blob.salt || encodeBytes(iv) !== blob.iv || encodeBytes(ct) !== blob.ct) return null;
    return blob as unknown as PinVaultBlob;
  } catch {
    return null;
  }
}

/** True when an encrypted phrase exists for this wallet key. */
export function hasPinVault(xOnlyHex: string): boolean {
  try {
    if (typeof localStorage === 'undefined' || !xOnlyHex.trim()) return false;
    return parseBlob(localStorage.getItem(vaultKey(xOnlyHex))) !== null;
  } catch {
    return false;
  }
}

/**
 * Store the mnemonic encrypted under the PIN. Fresh salt and IV every
 * time, so changing the PIN never reuses them. Overwrites any existing
 * blob and clears the attempt state.
 */
export async function setupPin(xOnlyHex: string, mnemonic: string, pin: string): Promise<void> {
  if (!PIN_PATTERN.test(pin)) throw new Error('The PIN must be exactly 6 digits.');
  if (!mnemonic.trim()) throw new Error('No recovery phrase to protect.');
  if (!xOnlyHex.trim()) throw new Error('No wallet key to protect.');
  const subtle = subtleCrypto();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(pin, salt);
  const ct = await subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    new TextEncoder().encode(mnemonic.trim().toLowerCase().replace(/\s+/g, ' ')),
  );
  const blob: PinVaultBlob = {
    v: 1,
    kdf: 'pbkdf2-sha256',
    iter: PBKDF2_ITERATIONS,
    salt: encodeBytes(salt),
    iv: encodeBytes(iv),
    ct: encodeBytes(new Uint8Array(ct)),
  };
  try {
    localStorage.setItem(vaultKey(xOnlyHex), JSON.stringify(blob));
  } catch {
    throw new Error('Could not save the PIN on this device (storage unavailable).');
  }
  clearAttempts(xOnlyHex);
}

export class PinLockedError extends Error {
  readonly lockedUntil: number;
  constructor(lockedUntil: number) {
    super('Too many wrong PINs. Try again later.');
    this.name = 'PinLockedError';
    this.lockedUntil = lockedUntil;
  }
}

export class WrongPinError extends Error {
  constructor() {
    super('Wrong PIN. Check the digits and try again.');
    this.name = 'WrongPinError';
  }
}

/**
 * Decrypt the stored phrase with the PIN. Checks the lockout first, so
 * a locked PIN costs no KDF run. A wrong PIN records a failure and
 * applies the backoff; a right one clears the attempt state. The
 * caller must still verify the returned phrase against the vault key
 * before unlocking, exactly as the phrase path does.
 */
export async function unlockWithPin(xOnlyHex: string, pin: string): Promise<string> {
  if (!PIN_PATTERN.test(pin)) throw new WrongPinError();
  const lockedUntil = pinLockedUntil(xOnlyHex);
  if (lockedUntil > 0) throw new PinLockedError(lockedUntil);
  // Guarded like every other storage access in this file (audit fix):
  // a throwing localStorage must fail closed with a readable error,
  // never escape as a raw exception from the unlock handler.
  let raw: string | null;
  try {
    raw = localStorage.getItem(vaultKey(xOnlyHex));
  } catch {
    throw new Error('PIN storage is unavailable on this device.');
  }
  const blob = parseBlob(raw);
  if (!blob) throw new Error('No PIN is set for this wallet.');
  const subtle = subtleCrypto();
  try {
    const key = await deriveKey(pin, decodeBytes(blob.salt));
    const plain = await subtle.decrypt(
      { name: 'AES-GCM', iv: decodeBytes(blob.iv) as BufferSource },
      key,
      decodeBytes(blob.ct) as BufferSource,
    );
    const mnemonic = new TextDecoder().decode(plain);
    if (!mnemonic.trim()) throw new Error('decrypt produced nothing');
    clearAttempts(xOnlyHex);
    return mnemonic;
  } catch {
    // A failed decrypt is a wrong PIN (or a tampered blob, which no
    // honest PIN can open): count it and back off either way.
    recordFailedAttempt(xOnlyHex);
    throw new WrongPinError();
  }
}

/** Verify the current PIN, then store under the new one. */
export async function changePin(xOnlyHex: string, currentPin: string, newPin: string): Promise<void> {
  const mnemonic = await unlockWithPin(xOnlyHex, currentPin);
  await setupPin(xOnlyHex, mnemonic, newPin);
}

/** Verify the current PIN, then delete the encrypted phrase and the attempt state. */
export async function removePin(xOnlyHex: string, currentPin: string): Promise<void> {
  await unlockWithPin(xOnlyHex, currentPin);
  try {
    localStorage.removeItem(vaultKey(xOnlyHex));
  } catch {
    // Best-effort: the blob is unreadable without the PIN in any case.
  }
  clearAttempts(xOnlyHex);
}
