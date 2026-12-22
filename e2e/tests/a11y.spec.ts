import { expect, test } from '@playwright/test';

import { auditA11y, auditKeyboardAndMetadata, login } from './helpers.js';

test.describe('M4-10 aksesibilitas', () => {
  test('login, beranda, settings, history, dan tool lolos axe WCAG AA di tema terang dan gelap', async ({ page }) => {
    await page.goto('/login');
    await expect(page).toHaveTitle(/Berkasly/);
    await auditA11y(page);
    await expect(page.getByLabel('Email')).toBeVisible();

    await login(page);
    await auditKeyboardAndMetadata(page);

    for (const route of ['/settings', '/history', '/tools/compress-image']) {
      await page.goto(route);
      await expect(page.locator('h1').first()).toBeVisible();
      await auditA11y(page);
    }
  });
});
