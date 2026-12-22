import { expect, test } from '@playwright/test';

import { login, totpCodeForTest } from './helpers.js';

test.describe.configure({ retries: 0 });

test('M4-07 enrollment, login enforcement, and one-time recovery-code disable', async ({ page }) => {
  test.setTimeout(60_000);
  await login(page);
  await page.goto('/settings');
  console.info('TOTP E2E: settings loaded');

  const enrollmentResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith('/api/auth/totp') && response.request().method() === 'POST'
  );
  await page.getByRole('button', { name: 'Mulai pasang 2FA' }).click();
  const enrollmentResponse = await enrollmentResponsePromise;
  expect(enrollmentResponse.ok()).toBeTruthy();
  console.info('TOTP E2E: enrollment response received');
  const enrollment = await enrollmentResponse.json() as { otpauthUrl: string };
  const secret = new URL(enrollment.otpauthUrl).searchParams.get('secret');
  if (secret === null) throw new Error('TOTP enrollment URL did not contain a secret');
  await expect(page.getByRole('img', { name: 'Pindai QR ini dengan aplikasi autentikator, lalu masukkan kode 6 digit.' })).toBeVisible();

  await page.getByLabel('Kode TOTP (6 digit)').fill(totpCodeForTest(secret));
  await page.getByRole('button', { name: 'Aktifkan 2FA' }).click();
  console.info('TOTP E2E: enrollment activated');
  await expect(page.getByText('2FA aktif. Simpan kode cadangan di tempat aman.')).toBeVisible();
  const recoveryCode = await page.locator('.recovery-codes code').first().textContent();
  if (recoveryCode === null || !/^[A-F0-9]{8}-[A-F0-9]{8}$/u.test(recoveryCode)) throw new Error('No valid recovery code was shown after enrollment');

  const logoutStatus = await page.evaluate(async () => {
    const response = await fetch('/api/auth/me', { cache: 'no-store' });
    const body = await response.json() as { csrfToken: string };
    const logout = await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { 'X-CSRF-Token': body.csrfToken }
    });
    return logout.status;
  });
  expect(logoutStatus).toBe(204);
  console.info('TOTP E2E: session logged out');

  await page.goto('/login');
  await page.getByLabel('Email').fill(process.env.E2E_OWNER_EMAIL ?? 'owner@e2e.test');
  await page.getByLabel('Password').fill(process.env.E2E_OWNER_PASSWORD ?? 'e2e-owner-password');
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page.locator('main').getByRole('alert')).toHaveText('Kode 2FA diperlukan atau salah.');
  console.info('TOTP E2E: password-only login rejected');

  await page.getByLabel('Kode TOTP atau kode cadangan (jika diminta)').fill(totpCodeForTest(secret));
  const totpLoginResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith('/api/auth/login') && response.request().method() === 'POST'
  );
  await page.getByRole('button', { name: 'Masuk' }).click();
  const totpLoginResponse = await totpLoginResponsePromise;
  if (!totpLoginResponse.ok()) {
    const payload: unknown = await totpLoginResponse.json().catch(() => null);
    const message = typeof payload === 'object' && payload !== null && 'error' in payload
      && typeof payload.error === 'object' && payload.error !== null
      && 'message' in payload.error && typeof payload.error.message === 'string'
      ? payload.error.message
      : 'unknown error';
    throw new Error(`Second-factor login failed (${totpLoginResponse.status()}): ${message}`);
  }
  await page.waitForURL('/');
  console.info('TOTP E2E: TOTP login succeeded');
  await page.goto('/settings');
  await expect(page.getByText('2FA aktif. Simpan kode cadangan di tempat aman.')).toBeVisible();

  await page.getByLabel('Kode TOTP atau kode cadangan').fill(recoveryCode);
  await page.getByRole('button', { name: 'Matikan 2FA' }).click();
  await expect(page.getByText('2FA belum aktif.')).toBeVisible();
});
