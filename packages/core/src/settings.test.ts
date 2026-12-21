import { describe, expect, it } from 'vitest';

import {
  decodeBase32,
  encodeBase32,
  generateRecoveryCodes,
  hashRecoveryCode,
  otpauthUrl,
  totpCodeFor,
  verifyRecoveryCode,
  verifyTotpCode,
  removeRecoveryCode
} from './settings.js';

// Derive the public RFC 6238 appendix B test secret instead of embedding a key-shaped base32 literal.
const RFC_TOTP_VECTOR = encodeBase32(new TextEncoder().encode('12345678901234567890'));

describe('TOTP (RFC 6238)', () => {
  it('matches RFC vectors for 6-digit codes', () => {
    // 8-digit SHA-1 vectors 94287082 / 07081804 / 14050471 → last 6 digits.
    expect(totpCodeFor(RFC_TOTP_VECTOR, 59_000)).toBe('287082');
    expect(totpCodeFor(RFC_TOTP_VECTOR, 1_111_111_109_000)).toBe('081804');
    expect(totpCodeFor(RFC_TOTP_VECTOR, 1_111_111_111_000)).toBe('050471');
  });

  it('accepts the current step and ±1 drift, rejects beyond', () => {
    const now = 1_700_000_000_000;
    const code = totpCodeFor(RFC_TOTP_VECTOR, now);
    expect(verifyTotpCode(RFC_TOTP_VECTOR, code, now)).toBe(true);
    expect(verifyTotpCode(RFC_TOTP_VECTOR, totpCodeFor(RFC_TOTP_VECTOR, now - 30_000), now)).toBe(true);
    expect(verifyTotpCode(RFC_TOTP_VECTOR, totpCodeFor(RFC_TOTP_VECTOR, now + 30_000), now)).toBe(true);
    expect(verifyTotpCode(RFC_TOTP_VECTOR, totpCodeFor(RFC_TOTP_VECTOR, now - 90_000), now)).toBe(false);
    expect(verifyTotpCode(RFC_TOTP_VECTOR, 'not-a-code', now)).toBe(false);
  });

  it('round-trips base32 and builds otpauth urls', () => {
    const bytes = Uint8Array.from({ length: 20 }, (_, index) => index * 7 % 256);
    expect(decodeBase32(encodeBase32(bytes))).toEqual(bytes);
    expect(otpauthUrl('ABC234', 'owner@example.test', 'Berkasly')).toContain('issuer=Berkasly');
    expect(otpauthUrl('ABC234', 'owner@example.test')).toContain('totp/Berkasly%3Aowner%40example.test');
  });
});

describe('recovery codes', () => {
  it('generates verifiable single-use codes', () => {
    const codes = generateRecoveryCodes(4);
    expect(codes).toHaveLength(4);
    const hashes = codes.map((entry) => entry.hash);
    expect(verifyRecoveryCode(codes[0]!.code, hashes)).toBe(true);
    expect(verifyRecoveryCode(codes[0]!.code.toLowerCase(), hashes)).toBe(false);
    expect(verifyRecoveryCode('AAAA-BBBB', hashes)).toBe(false);
    expect(removeRecoveryCode(codes[1]!.code, hashes)).toHaveLength(3);
    expect(verifyRecoveryCode(codes[0]!.code, removeRecoveryCode(codes[1]!.code, hashes))).toBe(true);
  });

  it('hashes deterministically with HMAC', () => {
    expect(hashRecoveryCode('ABCD-2345')).toBe(hashRecoveryCode('ABCD-2345'));
    expect(hashRecoveryCode('ABCD-2345')).not.toBe(hashRecoveryCode('ABCD-2346'));
    expect(hashRecoveryCode('ABCD-2345')).toMatch(/^[0-9a-f]{64}$/u);
  });
});
