import AxeBuilder from '@axe-core/playwright';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { expect, type Page } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));

export const repoFixture = (name: string): string => join(here, '..', '..', 'tests', 'fixtures', name);

export const loginCredentials = (): { email: string; password: string } => ({
  email: process.env.E2E_OWNER_EMAIL ?? 'owner@e2e.test',
  password: process.env.E2E_OWNER_PASSWORD ?? 'e2e-owner-password'
});

/** Log in through the real login form; assumes a fresh logged-out context. */
export async function login(page: Page): Promise<void> {
  const { email, password } = loginCredentials();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Masuk' }).click();
  await page.waitForURL('/');
}

export async function auditA11y(page: Page): Promise<void> {
  const violations: string[] = [];
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    violations.push(...results.violations.map((violation) => {
      const targets = violation.nodes.map((node) => node.target.join(' ')).join('; ');
      return `${theme}: ${violation.id} (${violation.impact ?? 'unknown'}) ${violation.help} [${targets}]`;
    }));
  }
  if (violations.length > 0) throw new Error(`Accessibility violations:\n${violations.join('\n')}`);
}

export async function auditKeyboardAndMetadata(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveTitle(/Berkasly/);
  await page.keyboard.press('Tab');
  await expect(page.locator('.skip-link')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();

  const keyboardPage = await page.context().newPage();
  await keyboardPage.goto('/');
  await keyboardPage.keyboard.press('Tab');
  await expect(keyboardPage.locator('.skip-link')).toBeFocused();
  const darkThemeButton = keyboardPage.locator('.desktop-header').getByRole('button', { name: 'Gunakan tema gelap' });
  for (let index = 0; index < 20 && !(await darkThemeButton.evaluate((element) => element === document.activeElement)); index += 1) {
    await keyboardPage.keyboard.press('Tab');
  }
  await expect(darkThemeButton).toBeFocused();
  await keyboardPage.keyboard.press('Enter');
  await expect(keyboardPage.locator('html')).toHaveAttribute('data-theme', 'dark');

  await keyboardPage.emulateMedia({ reducedMotion: 'reduce' });
  await expect(keyboardPage.locator('.tool-card').first()).toBeVisible();
  const transitionDuration = await keyboardPage.locator('.tool-card').first().evaluate((element) => getComputedStyle(element).transitionDuration);
  expect(Number.parseFloat(transitionDuration)).toBeLessThan(0.0001);

  await keyboardPage.setViewportSize({ width: 390, height: 844 });
  await keyboardPage.goto('/');
  const menuButton = keyboardPage.locator('.menu-button');
  await expect(menuButton).toHaveAccessibleName('Buka navigasi');
  await keyboardPage.keyboard.press('Tab'); // skip link
  await keyboardPage.keyboard.press('Tab'); // brand
  await keyboardPage.keyboard.press('Tab'); // theme toggle
  await keyboardPage.keyboard.press('Tab'); // mobile navigation toggle
  await expect(menuButton).toBeFocused();
  await keyboardPage.keyboard.press('Enter');
  await expect(menuButton).toHaveAccessibleName('Tutup navigasi');
  await expect(menuButton).toHaveAttribute('aria-expanded', 'true');
  await keyboardPage.keyboard.press('Tab'); // first navigation link
  const homeLink = keyboardPage.getByRole('navigation', { name: 'Navigasi utama' }).getByRole('link', { name: 'Beranda' });
  await expect(homeLink).toBeFocused();
  await keyboardPage.keyboard.press('Enter');
  await expect(menuButton).toHaveAttribute('aria-expanded', 'false');
  await keyboardPage.close();
}

export async function openTool(page: Page, title: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await page.waitForURL(/\/tools\//);
}

export async function uploadFixture(page: Page, fixtureNames: string[]): Promise<void> {
  await page.setInputFiles('input[type=file]', fixtureNames.map(repoFixture));
}

/** Wait until the job page reaches the given status (worker polls every second). */
export async function awaitJobStatus(page: Page, status: 'Selesai' | 'Gagal'): Promise<void> {
  await page.getByRole('status').getByText(status, { exact: true }).waitFor({ timeout: 90_000 });
}

/**
 * Build a minimal valid single-page PDF (deterministic bytes, no engine needed).
 * Enough for real magic-byte validation, qpdf --check, and pdf.merge input.
 */
export function minimalPdf(label: string): Buffer {
  const text = label.replace(/[\\()]/g, '');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n',
    `4 0 obj\n<< /Length ${'X'} >>\nstream\nBT /F1 18 Tf 20 50 Td (${text}) Tj ET\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n'
  ];
  // Compute stream length for object 4 after reserving the header.
  const content = `BT /F1 18 Tf 20 50 Td (${text}) Tj ET\n`;
  objects[3] = `4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`;
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(body.length);
    body += object;
  }
  const xrefStart = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

export async function expectPdfDownload(page: Page, url: string): Promise<Buffer> {
  const response = await page.request.get(url);
  if (!response.ok()) throw new Error(`Download failed: ${response.status()} ${url}`);
  const body = await response.body();
  if (body.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('Downloaded file is not a PDF');
  return body;
}

export async function readRepoFixture(name: string): Promise<Buffer> {
  return readFile(repoFixture(name));
}

export function totpCodeForTest(secret: string, timestampMs = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const secretBytes: number[] = [];
  for (const character of secret.replace(/=+$/u, '').toUpperCase()) {
    const index = alphabet.indexOf(character);
    if (index < 0) throw new Error('Invalid base32 TOTP secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      secretBytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(timestampMs / 30_000)));
  const digest = createHmac('sha1', Buffer.from(secretBytes)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const code = (((digest[offset]! & 0x7f) << 24) | (digest[offset + 1]! << 16) | (digest[offset + 2]! << 8) | digest[offset + 3]!) % 1_000_000;
  return String(code).padStart(6, '0');
}
