import { expect, test } from '@playwright/test';

import { awaitJobStatus, login, openTool, uploadFixture } from './helpers.js';

test.describe.serial('M4-05 alur utama: login → upload → DOCX→PDF → preview → download → pin → hapus', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('konversi DOCX ke PDF lengkap dengan pin dan hapus', async ({ page }) => {
    await openTool(page, 'Word ke PDF');
    await uploadFixture(page, ['tests/fixtures/docx-benchmark-1-page.docx']);
    await expect(page.getByText('1 file')).toBeVisible();

    await page.getByRole('button', { name: 'Proses file' }).click();
    await page.waitForURL(/\/jobs\//);

    await awaitJobStatus(page, 'Selesai');

    // Preview PDF rendered by PDF.js viewer ("Preview PDF" eyebrow above the canvas heading).
    await expect(page.getByText('Preview PDF', { exact: true })).toBeVisible();

    // Download verified over authenticated API.
    const download = await page.request.get('/api/jobs/' + page.url().split('/jobs/')[1] + '/archive');
    expect(download.ok()).toBeTruthy();
    expect(download.headers()['content-type']).toContain('zip');

    // Pin input file from history, then delete the job.
    await page.goto('/history');
    const card = page.locator('.history-card', { hasText: 'docx-benchmark-1-page' });
    await card.getByRole('button', { name: 'Sematkan' }).click();
    await expect(card.getByRole('button', { name: 'Lepas sematan' })).toBeVisible();

    page.once('dialog', (dialog) => dialog.accept());
    await card.getByRole('button', { name: 'Hapus', exact: true }).click();
    await expect(page.getByText('docx-benchmark-1-page')).toHaveCount(0);
  });
});
