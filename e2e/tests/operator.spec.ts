import { expect, type Page, test } from '@playwright/test';

/**
 * M4 happy path (spec section 14): sign in, new Lot by manual entry, two photos from the
 * in-app camera, compressed + hashed + uploaded straight to S3 (emulator), save v1, success
 * screen with my recent saves, then the Lot opens as existing with its photos served.
 */
const USER = process.env.E2E_USERNAME ?? 'sb.operator';
const PASSWORD = process.env.E2E_PASSWORD ?? process.env.SEED_LOCAL_PASSWORD ?? 'BagCheck-dev-2026';

/** Spec section 6 (phones on the line): nothing may make the page scroll sideways. */
const expectFitsPhone = async (page: Page) => {
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(scroll, 'page is wider than the phone screen').toBeLessThanOrEqual(client);
};

/** In-app camera: open, shoot once (returns to the Lot screen). */
const takePhoto = async (page: Page) => {
  await page.getByRole('button', { name: 'ถ่ายรูป' }).click();
  const dialog = page.getByRole('dialog', { name: 'ถ่ายรูป' });
  await expect(dialog.getByText(/กำลังถ่ายให้ Lot/)).toBeVisible();
  await dialog.getByRole('button', { name: 'ถ่ายรูป' }).click();
  await expect(dialog).toBeHidden();
};

test('operator saves a new Lot with two photos', async ({ page }) => {
  const lotNo = `SB-E2E-${Date.now().toString(36).toUpperCase()}`;

  await page.goto('/');
  await page.getByLabel('ชื่อผู้ใช้').fill(USER);
  await page.getByLabel('รหัสผ่าน').fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();

  // One Operator Area: chosen automatically, shown as the top-bar chip.
  await expect(page.getByRole('button', { name: 'เปลี่ยน Area' })).toContainText('SB');
  await expectFitsPhone(page);
  await page.getByLabel('หรือพิมพ์ Lot No. เอง (สำรอง)').fill(lotNo.toLowerCase());
  await page.getByRole('button', { name: 'ไป', exact: true }).click();
  await expect(page.getByText('Lot ใหม่', { exact: true })).toBeVisible();
  // Seed Area SB requires at least 1 photo (DEFAULT_AREA_RULES).
  const save = page.getByRole('button', { name: /^(บันทึก v|ต้องมีอย่างน้อย)/ });
  await expect(save).toBeDisabled();
  await expectFitsPhone(page);

  await takePhoto(page);
  await takePhoto(page);
  await expect(page.getByText('เปลี่ยนแปลง: +2 รูป')).toBeVisible();
  // Uploads (compress → SHA-256 → presign → PUT to the emulator → confirm) finish.
  await expect(page.getByRole('progressbar')).toHaveCount(0, { timeout: 45_000 });
  await expect(page.getByText('อัปโหลดไม่สำเร็จ')).toHaveCount(0);

  await expect(save).toHaveText('บันทึก v1');
  await save.click();
  await expect(page.getByText('บันทึก v1 แล้ว')).toBeVisible();
  await expectFitsPhone(page);
  await expect(page.getByText(`Lot ${lotNo} · Area SB`)).toBeVisible();
  const recent = page.getByRole('list', { name: 'รายการที่ฉันบันทึกล่าสุด' });
  await expect(recent).toContainText(lotNo);

  // Re-open: now an existing Lot, and its photos load from S3 via presigned GET URLs.
  await recent
    .getByRole('link', { name: new RegExp(lotNo) })
    .first()
    .click();
  await expect(page.getByText(/มีบันทึกแล้ว v1/)).toBeVisible();
  const imgs = page.getByRole('list', { name: 'รูปประกอบ' }).getByRole('img');
  await expect(imgs).toHaveCount(2);
  for (const img of await imgs.all()) {
    await img.scrollIntoViewIfNeeded();
    await expect
      .poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
  }

  // Nothing photo-related is cached on the device (spec section 6, SEC-14).
  const cached = await page.evaluate(async () => {
    const names = 'caches' in window ? await caches.keys() : [];
    const urls: string[] = [];
    for (const n of names) {
      for (const r of await (await caches.open(n)).keys()) urls.push(r.url);
    }
    return urls.filter((u) => u.includes('/__s3') || u.includes('/api/') || u.includes('photos/'));
  });
  expect(cached).toEqual([]);
});
