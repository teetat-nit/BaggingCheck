import { expect, type Page } from '@playwright/test';

/** Seed users (apps/api/prisma/seed.ts): one per role per Area, same local password. */
export const OPERATOR = process.env.E2E_USERNAME ?? 'sb.operator';
export const SUPERVISOR = process.env.E2E_SUPERVISOR ?? 'sb.supervisor';
export const AREA_ADMIN = process.env.E2E_AREA_ADMIN ?? 'sb.areaadmin';
const PASSWORD = process.env.E2E_PASSWORD ?? process.env.SEED_LOCAL_PASSWORD ?? 'BagCheck-dev-2026';

/** A fresh sign-in: drops the refresh cookie first (the access token lives in memory only). */
export const signIn = async (page: Page, username: string) => {
  await page.context().clearCookies();
  await page.goto('/');
  await page.getByLabel('ชื่อผู้ใช้').fill(username);
  await page.getByLabel('รหัสผ่าน').fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await expect(page.getByRole('button', { name: /^บัญชีของฉัน/ })).toBeVisible();
};

/** Spec section 6 (phones on the line): nothing may make the page scroll sideways. */
export const expectFitsPhone = async (page: Page) => {
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll, 'page is wider than the phone screen').toBeLessThanOrEqual(client);
};

/** In-app camera: open, shoot once (returns to the Lot screen). */
export const takePhoto = async (page: Page) => {
  await page.getByRole('button', { name: 'ถ่ายรูป' }).click();
  const dialog = page.getByRole('dialog', { name: 'ถ่ายรูป' });
  await expect(dialog.getByText(/กำลังถ่ายให้ Lot/)).toBeVisible();
  await dialog.getByRole('button', { name: 'ถ่ายรูป' }).click();
  await expect(dialog).toBeHidden();
};

/** Unique per run, valid as a Lot No. or an Area code (A-Z, 0-9). */
export const runId = () => Date.now().toString(36).toUpperCase();
