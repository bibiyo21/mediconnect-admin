import { expect, test } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';

/** Changing your own password (backend b223883). The API is mocked; synthetic data only. */
const check = async (page: import('@playwright/test').Page) => {
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
};

test('change the password from the account menu, by keyboard', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  await page.getByRole('link', { name: 'Change password' }).click({ timeout: 60_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'Change password' })).toBeVisible({ timeout: 30_000 });
  await check(page);
  await page.getByLabel('Current password').fill('wrong-pass-1');
  await page.getByLabel('New password', { exact: true }).fill('Synthetic-pass-22');
  await page.getByLabel('Confirm new password').fill('Synthetic-pass-22');
  await page.getByRole('button', { name: 'Change password' }).press('Enter');
  await expect(page.getByText('The password is incorrect.')).toBeVisible();
  await check(page);
  await page.getByLabel('Current password').fill('Correct-horse-42');
  await page.getByRole('button', { name: 'Change password' }).press('Enter');
  await expect(page.getByText('Your password was changed. Your other devices were signed out.')).toBeVisible();
  await expect(page.getByLabel('Current password')).toHaveValue('');
  await check(page);
});

test('a signed-out visitor goes to sign-in', async ({ page }) => {
  await mockApi(page, { session: 'signedOut' });
  await page.goto('/account/password');
  await expect(page).toHaveURL(/\/sign-in/, { timeout: 60_000 });
});
