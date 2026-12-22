import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

import { awaitJobStatus, login, openTool, readRepoFixture } from './helpers.js';

test.describe.serial('M4-05 alur utama: login → upload → DOCX→PDF → preview → download → pin → hapus', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('konversi DOCX ke PDF lengkap dengan pin dan hapus', async ({ page }) => {
    await openTool(page, 'Word ke PDF');
    const sourceName = `docx-benchmark-1-page-${randomUUID()}.docx`;
    const sourceBytes = await readRepoFixture('docx-benchmark-1-page.docx');
    await page.setInputFiles('input[type=file]', [{ name: sourceName, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: sourceBytes }]);
    await expect(page.getByText('1 file', { exact: true })).toBeVisible();

    const processButton = page.getByRole('button', { name: 'Proses file' });
    await expect(processButton).toBeEnabled();
    await processButton.click();
    await page.waitForURL(/\/jobs\//);

    await awaitJobStatus(page, 'Selesai');

    // Preview PDF rendered by PDF.js viewer ("Preview PDF" eyebrow above the canvas heading).
    await expect(page.getByText('Preview PDF', { exact: true })).toBeVisible();

    // Download verified over authenticated API.
    const archiveUrl = '/api/jobs/' + page.url().split('/jobs/')[1] + '/archive';
    const download = await page.request.get(archiveUrl);
    if (!download.ok()) {
      const contentType = download.headers()['content-type'] ?? '(missing)';
      const body = (await download.text()).slice(0, 1000);
      throw new Error(`Archive request ${archiveUrl} failed: HTTP ${download.status()} (${contentType})\n${body}`);
    }
    expect(download.headers()['content-type']).toContain('zip');

    // Pin input file from history, then delete the job.
    await page.goto('/history');
    const card = page.locator('.history-card').filter({ hasText: sourceName });
    await expect(card.getByText('Dokumen ke PDF', { exact: true })).toBeVisible();
    const sourceFile = card.locator('li').filter({ hasText: sourceName });
    await sourceFile.getByRole('button', { name: 'Sematkan' }).click();
    await expect(sourceFile.getByRole('button', { name: 'Lepas sematan' })).toBeVisible();

    page.once('dialog', (dialog) => dialog.accept());
    await card.getByRole('button', { name: 'Hapus', exact: true }).click();
    await expect(page.getByText(sourceName)).toHaveCount(0);
  });
});
