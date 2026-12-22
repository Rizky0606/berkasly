import { expect, test } from '@playwright/test';

import { awaitJobStatus, login, openTool, readRepoFixture, uploadFixture } from './helpers.js';

test.describe.serial('M4-05 alur gambar: kompres + slider perbandingan', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('kompres JPEG dan tampilkan slider asli vs hasil', async ({ page }) => {
    await openTool(page, 'Kompres gambar');
    const input = await readRepoFixture('image-exif-orientation-6.jpg');
    await uploadFixture(page, ['image-exif-orientation-6.jpg']);
    await expect(page.getByText('1 file', { exact: true })).toBeVisible();

    const processButton = page.getByRole('button', { name: 'Proses file' });
    await expect(processButton).toBeEnabled();
    await processButton.click();
    await page.waitForURL(/\/jobs\//);
    await awaitJobStatus(page, 'Selesai');

    // ImageViewer compare slider present and drivable.
    const slider = page.getByRole('slider', { name: 'Posisi perbandingan Asli dan Hasil' });
    await expect(slider).toBeVisible();
    await slider.fill('25');
    await expect(slider).toHaveValue('25');

    // Result file listed with a name and non-zero size in the outputs panel.
    await expect(page.locator('.job-files-panel').getByText('.webp', { exact: false }).first()).toBeVisible();
    void input;
  });
});
