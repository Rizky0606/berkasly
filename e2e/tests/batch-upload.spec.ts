import { EventEmitter, once } from 'node:events';
import { expect, test } from '@playwright/test';

import { readRepoFixture } from './helpers.js';

const firstId = '11111111-1111-4111-8111-111111111111';
const secondId = '22222222-2222-4222-8222-222222222222';

for (const recovery of ['retry', 'remove'] as const) {
  test(`batch waits for uploads and requires an explicit ${recovery} after failure`, async ({ page, baseURL }) => {
    if (baseURL === undefined) throw new Error('Playwright baseURL is required');
    await page.context().addCookies([{ name: 'berkasly_session', value: 'browser-test', url: baseURL }]);
    await page.route('**/api/auth/me', (route) => route.fulfill({ json: { csrfToken: 'browser-test' } }));

    const gate = new EventEmitter();
    const secondUpload = once(gate, 'release');
    let secondAttempts = 0;
    await page.route('**/api/files', async (route) => {
      const isSecond = route.request().postDataBuffer()?.includes(Buffer.from('filename="tertunda.jpg"'));
      if (isSecond && ++secondAttempts === 1) {
        await secondUpload;
        await route.fulfill({ status: 503, json: { error: { message: 'Unggahan tertunda gagal.' } } });
        return;
      }
      await route.fulfill({ status: 201, json: { files: [{ id: isSecond ? secondId : firstId }] } });
    });
    const submittedIds: unknown[] = [];
    await page.route('**/api/jobs', async (route) => {
      submittedIds.push(route.request().postDataJSON().inputFileIds);
      await route.fulfill({ status: 409, json: { error: { message: 'Batch diterima oleh pengujian.' } } });
    });

    await page.goto('/tools/compress-image');
    const image = await readRepoFixture('image-exif-orientation-6.jpg');
    await page.setInputFiles('input[type=file]', [
      { name: 'siap.jpg', mimeType: 'image/jpeg', buffer: image },
      { name: 'tertunda.jpg', mimeType: 'image/jpeg', buffer: image }
    ]);
    const processButton = page.getByRole('button', { name: 'Proses file' });
    const form = page.locator('form.tool-workspace');
    try {
      await expect(page.getByText('1 file siap diproses', { exact: false })).toBeVisible();
      await expect(page.getByText('Tunggu hingga semua unggahan selesai.')).toBeVisible();
      await expect(processButton).toBeDisabled();
      await form.evaluate((element: HTMLFormElement) => element.requestSubmit());
    } finally {
      gate.emit('release');
    }
    await expect(page.getByText('Coba unggah ulang atau hapus file yang gagal sebelum memproses.')).toBeVisible();
    await expect(processButton).toBeDisabled();
    await form.evaluate((element: HTMLFormElement) => element.requestSubmit());

    const failedFile = page.getByRole('listitem').filter({ hasText: 'tertunda.jpg' });
    await failedFile.getByRole('button', { name: recovery === 'retry' ? 'Coba lagi' : 'Hapus', exact: true }).click();
    await expect(processButton).toBeEnabled();
    await processButton.click();
    await expect(page.getByText('Batch diterima oleh pengujian.')).toBeVisible();
    expect(submittedIds).toEqual([recovery === 'retry' ? [firstId, secondId] : [firstId]]);
  });
}
