import { expect, test } from '@playwright/test';

import { awaitJobStatus, login, minimalPdf, openTool, uploadFixture } from './helpers.js';

test.describe.serial('M4-05 alur PDF: merge dua PDF', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('menggabungkan dua PDF dan mengunduh hasilnya', async ({ page }) => {
    await openTool(page, 'Gabungkan PDF');
    // Minimal valid PDFs written straight into setInputFiles (no disk fixtures needed).
    const pdfA = minimalPdf('Bagian A');
    const pdfB = minimalPdf('Bagian B');
    await page.setInputFiles('input[type=file]', [
      { name: 'bagian-a.pdf', mimeType: 'application/pdf', buffer: pdfA },
      { name: 'bagian-b.pdf', mimeType: 'application/pdf', buffer: pdfB }
    ]);
    await expect(page.getByText('2 file', { exact: true })).toBeVisible();

    const processButton = page.getByRole('button', { name: 'Proses file' });
    await expect(processButton).toBeEnabled();
    await processButton.click();
    await page.waitForURL(/\/jobs\//);
    await awaitJobStatus(page, 'Selesai');

    // Merged PDF previewable with one page per input (documentInfo: "2 halaman").
    await expect(page.getByText('Preview PDF', { exact: true })).toBeVisible();
    await expect(page.getByText('2 halaman', { exact: true })).toBeVisible();
  });
});
