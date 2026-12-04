import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import {
  AREA_ADMIN,
  expectFitsPhone,
  OPERATOR,
  runId,
  signIn,
  SUPERVISOR,
  takePhoto,
} from './helpers.js';

/**
 * M5 (spec sections 13 and 14): the Supervisor report (search, gallery, history, zip) on a Lot
 * saved through the real upload path, and Area admin CRUD with roles and the audit log.
 */
test('supervisor finds a Lot, sees its photos and history, and downloads the zip', async ({
  page,
}) => {
  const lotNo = `SB-RPT-${runId()}`;

  // An Operator saves the Lot (real photos in S3, so the zip has something to pack).
  await signIn(page, OPERATOR);
  await page.getByLabel('หรือพิมพ์ Lot No. เอง (สำรอง)').fill(lotNo);
  await page.getByRole('button', { name: 'ไป', exact: true }).click();
  await takePhoto(page);
  await expect(page.getByRole('progressbar')).toHaveCount(0, { timeout: 45_000 });
  await page.getByRole('button', { name: 'บันทึก v1' }).click();
  await expect(page.getByText('บันทึก v1 แล้ว')).toBeVisible();

  await signIn(page, SUPERVISOR);
  await page.getByRole('link', { name: 'ไปหน้า Report หัวหน้างาน' }).click();
  await page.getByLabel('ค้นหาด้วย Lot No.').fill(lotNo.toLowerCase());
  await page.getByRole('button', { name: 'ค้นหา' }).click();

  await expect(page.getByText(`Lot ${lotNo}`)).toBeVisible();
  await expect(page.getByText('ปัจจุบัน v1')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Revision history' })).toContainText('สร้างใหม่');
  const img = page.getByRole('img', { name: 'รูป 1' });
  await expect
    .poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await expectFitsPhone(page);

  await page.getByRole('button', { name: 'ดูรูป 1 เต็มจอ' }).click();
  await expect(page.getByRole('dialog')).toContainText('1 / 1');
  await page.getByRole('button', { name: 'ปิด' }).click();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'ดาวน์โหลด zip (v1)' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`${lotNo}_v1.zip`);
  const zip = await readFile(await file.path());
  expect(zip.subarray(0, 4).toString('latin1')).toBe('PK\x03\x04');
  expect(zip.toString('latin1')).toContain(`${lotNo}_v1_01.jpg`);
  expect(zip.toString('latin1')).toContain('manifest.csv');

  // A Lot of another Area: the orange notice, never its photos.
  await page.goto('/report/GR-2026-0002');
  await expect(page.getByText('Lot GR-2026-0002 อยู่นอก Area ที่คุณดูแล')).toBeVisible();
});

test('area admin creates an Area, changes a rule, assigns a user, reads the audit, deletes it', async ({
  page,
}) => {
  const code = `E${runId()}`.slice(0, 10);
  page.on('dialog', (d) => void d.accept());

  await signIn(page, AREA_ADMIN);
  await page.getByRole('link', { name: 'ไปหน้าจัดการ Area' }).click();
  await expect(page.getByRole('heading', { name: 'จัดการ Area' })).toBeVisible();

  await page.getByRole('button', { name: '+ เพิ่ม Area' }).click();
  const create = page.getByRole('form', { name: 'Area ใหม่' });
  await create.getByLabel('รหัส').fill(code.toLowerCase());
  await create.getByLabel('ชื่อ (ไทย)').fill('ทดสอบ E2E');
  await create.getByLabel('ชื่อ (อังกฤษ)').fill('E2E test');
  await create.getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.getByText('บันทึกแล้ว')).toBeVisible();
  const row = page.getByRole('listitem').filter({ hasText: code });
  await expect(row).toContainText('1–8 รูป');
  await expectFitsPhone(page);

  await page.getByRole('button', { name: `แก้ไข ${code}` }).click();
  const edit = page.getByRole('form', { name: `แก้ไข Area ${code}` });
  await expect(edit.getByLabel('รหัส')).toBeEnabled(); // unused: the code may still change
  await edit.getByLabel('รูปสูงสุดต่อ Lot').fill('5');
  await edit.getByRole('button', { name: 'บันทึก' }).click();
  await expect(row).toContainText('1–5 รูป');

  await row.getByRole('link', { name: 'ผู้ใช้และสิทธิ์' }).click();
  await expect(page.getByRole('heading', { name: `ผู้ใช้ใน Area ${code}` })).toBeVisible();
  await page.getByLabel('เลือกผู้ใช้').selectOption({ label: `SB supervisor (${SUPERVISOR})` });
  await page.getByLabel('สิทธิ์', { exact: true }).selectOption('supervisor');
  await page.getByRole('button', { name: 'ให้สิทธิ์' }).click();
  const remove = page.getByRole('button', { name: 'นำออก SB supervisor Supervisor' });
  await remove.click();
  await expect(remove).toBeHidden();

  await page.getByRole('link', { name: 'กลับรายการ Area' }).click();
  await row.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByText('รูปสูงสุด: 8 → 5')).toBeVisible();
  await expect(page.getByText('สิทธิ์ของ SB supervisor · เพิ่ม')).toBeVisible();
  await expect(page.getByText('สิทธิ์ของ SB supervisor · ลบ')).toBeVisible();

  // Unused, so it can go (the window.confirm prompt is accepted above).
  await page.getByRole('link', { name: 'กลับรายการ Area' }).click();
  await page.getByRole('button', { name: `แก้ไข ${code}` }).click();
  await page.getByRole('button', { name: 'ลบ' }).click();
  await expect(page.getByRole('button', { name: `แก้ไข ${code}` })).toBeHidden();
});
