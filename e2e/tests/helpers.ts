import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import type { Page } from '@playwright/test';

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

export async function openTool(page: Page, title: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await page.waitForURL(/\/tools\//);
}

export async function uploadFixture(page: Page, paths: string[]): Promise<void> {
  await page.setInputFiles('input[type=file]', paths);
}

/** Wait until the job page reaches the given status (worker polls every second). */
export async function awaitJobStatus(page: Page, status: 'Selesai' | 'Gagal'): Promise<void> {
  await page.getByRole('status').getByText(status).waitFor({ timeout: 90_000 });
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
