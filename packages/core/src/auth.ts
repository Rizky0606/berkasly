import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

import { AppError, ErrorCode } from './errors.js';

const SESSION_TOKEN_BYTES = 32;

export const loginInputSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(1024),
  // Optional second factor; required by the service when the account has 2FA on.
  totpCode: z.string().min(1).max(16).optional()
});

export type LoginInput = z.infer<typeof loginInputSchema>;

export function parseLoginInput(value: unknown): LoginInput {
  const result = loginInputSchema.safeParse(value);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.') || 'body');
    throw new AppError(ErrorCode.VALIDATION_FAILED, 'Data login tidak valid.', {
      details: { fields: [...new Set(fields)] },
      cause: result.error
    });
  }
  return result.data;
}

export function createOpaqueToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url');
}

export function createSessionToken(): string {
  return createOpaqueToken(SESSION_TOKEN_BYTES);
}


export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function csrfTokenForSession(sessionToken: string, secret: string): string {
  return createHmac('sha256', secret).update(sessionToken, 'utf8').digest('base64url');
}

export function tokensEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

