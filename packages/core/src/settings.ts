import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

import { AppError, ErrorCode } from './errors.js';

// RFC 6238 TOTP (SHA-1, 6 digits, 30 s step) with RFC 4648 base32 secrets —
// the profile every authenticator app implements. Hand-rolled to avoid a
// runtime dependency; vectors are pinned by unit tests.
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_DIGITS = 6;
export const TOTP_STEP_SECONDS = 30;
export const RECOVERY_CODE_COUNT = 8;

const RETENTION_MIN_HOURS = 1;
const RETENTION_MAX_HOURS = 168;

export const retentionSettingsSchema = z.object({
  retentionUploadHours: z.number().int().min(RETENTION_MIN_HOURS).max(RETENTION_MAX_HOURS).nullable(),
  retentionOutputHours: z.number().int().min(RETENTION_MIN_HOURS).max(RETENTION_MAX_HOURS).nullable()
});

export type RetentionSettings = z.infer<typeof retentionSettingsSchema>;

export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: z.string().min(12).max(1024)
});

export const totpCodeSchema = z.string().regex(/^\d{6}$/u, 'Kode TOTP harus 6 digit.');
export const totpRecoveryCodeSchema = z.string().regex(/^[A-F0-9]{8}-[A-F0-9]{8}$/u, 'Kode cadangan tidak valid.');

export function encodeBase32(input: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function decodeBase32(input: string): Uint8Array {
  const clean = input.replace(/=+$/u, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new AppError(ErrorCode.VALIDATION_FAILED, 'Rahasia TOTP tidak valid.');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(bytes);
}

function hotp(secret: Uint8Array, counter: number): string {
  const buffer = new ArrayBuffer(8);
  new DataView(buffer).setBigUint64(0, BigInt(counter));
  const digest = createHmac('sha1', secret).update(new Uint8Array(buffer)).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = ((digest[offset]! & 0x7f) << 24) | (digest[offset + 1]! << 16) | (digest[offset + 2]! << 8) | digest[offset + 3]!;
  return (binary % 10 ** TOTP_DIGITS).toString().padStart(TOTP_DIGITS, '0');
}

export function generateTotpSecret(): string {
  return encodeBase32(randomBytes(20));
}

export function totpCodeFor(secret: string, timestampMs: number, step = TOTP_STEP_SECONDS): string {
  return hotp(decodeBase32(secret), Math.floor(timestampMs / 1000 / step));
}

/** Verify a code allowing ±1 step of clock drift; constant-time compare. */
export function verifyTotpCode(secret: string, code: string, timestampMs: number, step = TOTP_STEP_SECONDS): boolean {
  const counter = Math.floor(timestampMs / 1000 / step);
  const secretBytes = decodeBase32(secret);
  const expected = Buffer.from(code, 'utf8');
  for (const candidate of [counter - 1, counter, counter + 1]) {
    const actual = Buffer.from(hotp(secretBytes, candidate), 'utf8');
    if (actual.length === expected.length && timingSafeEqual(actual, expected)) return true;
  }
  return false;
}

export function otpauthUrl(secret: string, email: string, issuer = 'Berkasly'): string {
  const label = encodeURIComponent(`${issuer}:${email}`);
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(TOTP_DIGITS), period: String(TOTP_STEP_SECONDS) });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function generateRecoveryCodes(secret: string, count = RECOVERY_CODE_COUNT): Array<{ code: string; hash: string }> {
  return Array.from({ length: count }, () => {
    const code = `${randomBytes(4).toString('hex').toUpperCase()}-${randomBytes(4).toString('hex').toUpperCase()}`;
    return { code, hash: hashRecoveryCode(code, secret) };
  });
}

// Recovery codes use a deployment-specific keyed digest and 64 bits per code.
export function hashRecoveryCode(code: string, secret: string): string {
  return createHmac('sha256', secret).update(code, 'utf8').digest('hex');
}

export function verifyRecoveryCode(code: string, hashes: unknown, secret: string): boolean {
  if (!Array.isArray(hashes)) return false;
  const digest = Buffer.from(hashRecoveryCode(code, secret), 'hex');
  let matched = false;
  for (const entry of hashes) {
    if (typeof entry !== 'string' || !/^[0-9a-f]{64}$/u.test(entry)) continue;
    const candidate = Buffer.from(entry, 'hex');
    matched = timingSafeEqual(candidate, digest) || matched;
  }
  return matched;
}

export function removeRecoveryCode(code: string, hashes: unknown, secret: string): string[] {
  if (!Array.isArray(hashes)) return [];
  const digest = hashRecoveryCode(code, secret);
  return hashes.filter((entry): entry is string => typeof entry === 'string' && entry !== digest);
}
