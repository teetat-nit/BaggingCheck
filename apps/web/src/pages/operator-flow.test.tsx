import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App.js';
import { AuthProvider } from '../auth/AuthProvider.js';
import { LocalAuthClient } from '../auth/local-auth-client.js';
import i18n from '../i18n.js';
import type * as Compress from '../photos/compress.js';
import type * as PutObject from '../photos/put-object.js';
import { UploadHttpError } from '../photos/put-object.js';
import { GR_AREA, installFakeApi, ME, SB_AREA, savedRecord } from '../test/fake-api.js';

// jsdom has no camera, canvas encoder or network: the camera is a stub stream, a shot is a
// tiny JPEG-looking blob, and the S3 PUT is a stub. Hashing, presign, confirm and save run
// through the real code against the fake API.
let shot = 0;
vi.mock('../photos/compress.js', async (orig) => ({
  ...(await orig<typeof Compress>()),
  captureFrame: () =>
    Promise.resolve({
      blob: new Blob([`photo-${String(++shot)}`], { type: 'image/jpeg' }),
      width: 1600,
      height: 1200,
      takenAt: '2026-12-04T00:00:00.000Z',
    }),
}));
const put = vi.hoisted(() => vi.fn());
vi.mock('../photos/put-object.js', async (orig) => ({
  ...(await orig<typeof PutObject>()),
  putObject: put,
}));

const stopTrack = vi.fn();
const stubCamera = () => {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop: stopTrack }] }),
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
};
const removeCamera = () => {
  Reflect.deleteProperty(navigator, 'mediaDevices');
};

const renderApp = (path: string) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AuthProvider clients={[new LocalAuthClient()]}>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );

/** One shot through the in-app camera: open, wait for the preview, shoot (returns to the Lot). */
const takePhoto = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'ถ่ายรูป' }));
  const dialog = await screen.findByRole('dialog', { name: 'ถ่ายรูป' });
  const shutter = within(dialog).getByRole('button', { name: 'ถ่ายรูป' });
  await waitFor(() => {
    expect(shutter).toBeEnabled();
  });
  fireEvent.click(shutter);
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
};
const uploadsDone = () =>
  waitFor(() => {
    expect(screen.queryAllByRole('progressbar')).toHaveLength(0);
  });
const saveButton = () =>
  screen.getByRole('button', {
    name: /^(บันทึก v\d+|ต้องมีอย่างน้อย \d+ รูป|ยังไม่มีการเปลี่ยนแปลง|กำลังบันทึก…)$/,
  });

beforeEach(() => {
  void i18n.changeLanguage('th');
  localStorage.clear();
  stubCamera();
  put.mockReset();
  put.mockImplementation((_u: string, _h: unknown, _b: Blob, onProgress: (f: number) => void) => {
    onProgress(1);
    return Promise.resolve();
  });
});
afterEach(() => {
  removeCamera();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('operator flow (M4, prototype board 1)', () => {
  it('picks an Area, opens a new Lot, uploads photos, saves v1 and shows the success screen', async () => {
    const { state } = installFakeApi({ session: true, areas: [SB_AREA, GR_AREA] });
    renderApp('/');

    expect(await screen.findByText('เลือก Area ที่ทำงาน')).toBeInTheDocument();
    expect(screen.getByText('Small bag · อย่างน้อย 2 รูปต่อ Lot')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /ถุงเล็ก/ }));
    expect(localStorage.getItem(`bagcheck.workArea.${ME.id}`)).toBe(SB_AREA.id);
    expect(await screen.findByRole('button', { name: 'เปลี่ยน Area' })).toHaveTextContent('SB');
    expect(screen.getByText('ยังไม่มีบันทึกใน Area นี้')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('หรือพิมพ์ Lot No. เอง (สำรอง)'), {
      target: { value: ' sb-2026-0100 ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'ไป' }));
    expect(await screen.findByText('Lot ใหม่')).toBeInTheDocument();
    expect(screen.getByText(/ผูก Lot นี้กับ Area SB ถุงเล็ก/)).toBeInTheDocument();
    expect(screen.getByText(/พิมพ์เอง · Area SB/)).toBeInTheDocument();
    expect(saveButton()).toHaveTextContent('ต้องมีอย่างน้อย 2 รูป');
    expect(saveButton()).toBeDisabled();

    await takePhoto();
    await uploadsDone();
    expect(stopTrack).toHaveBeenCalled(); // camera released when the camera screen closes
    expect(saveButton()).toHaveTextContent('ต้องมีอย่างน้อย 2 รูป');

    await takePhoto();
    await uploadsDone();
    expect(screen.getByText('เปลี่ยนแปลง: +2 รูป')).toBeInTheDocument();
    expect(screen.getAllByText('ใหม่')).toHaveLength(2);
    expect(saveButton()).toHaveTextContent('บันทึก v1');
    // S3 PUT got exactly the signed headers.
    expect(put.mock.calls[0]?.[1]).toMatchObject({ 'content-type': 'image/jpeg' });

    fireEvent.click(saveButton());
    expect(await screen.findByText('บันทึก v1 แล้ว')).toBeInTheDocument();
    expect(screen.getByText('Lot SB-2026-0100 · Area SB ถุงเล็ก · 2 รูป')).toBeInTheDocument();
    const recent = await screen.findByRole('list', { name: 'รายการที่ฉันบันทึกล่าสุด' });
    expect(recent).toHaveTextContent('SB-2026-0100');

    expect(state.saves).toHaveLength(1);
    expect(state.saves[0]?.body).toMatchObject({ areaId: SB_AREA.id, expectedVersion: 0 });
    expect(state.saves[0]?.body.photoIds).toHaveLength(2);
    expect(state.saves[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(state.calls.filter((c) => c.endsWith(':presign'))).toHaveLength(2);
    expect(state.calls.filter((c) => c.endsWith(':confirm'))).toHaveLength(2);

    // "Scan next QR" goes home and opens the scanner (no camera here: it says so).
    removeCamera();
    fireEvent.click(screen.getByRole('button', { name: 'ยิง QR ถัดไป' }));
    expect(
      await screen.findByText(/เปิดกล้องไม่ได้ กรุณาอนุญาตให้ใช้กล้อง/, {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'ยกเลิก' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByRole('list', { name: 'บันทึกล่าสุดใน Area นี้' })).toHaveTextContent(
      'Lot SB-2026-0100',
    );
  });

  it('update: remove + add needs a reason; a 409 shows who saved, and Reload keeps new photos', async () => {
    const lotNo = 'SB-2026-0001';
    const { state } = installFakeApi({ session: true });
    state.records.set(lotNo, savedRecord(lotNo, SB_AREA, ['c1', 'c2', 'c3']));
    renderApp(`/lot/${lotNo}`);

    expect(await screen.findByText(/มีบันทึกแล้ว v1 · .* โดย Somchai/)).toBeInTheDocument();
    expect(screen.getByText(/บันทึกจะเป็น v2 แทนฉบับปัจจุบัน/)).toBeInTheDocument();
    expect(saveButton()).toHaveTextContent('ยังไม่มีการเปลี่ยนแปลง');
    fireEvent.click(screen.getByRole('button', { name: 'ลบรูปนี้ 1' }));
    await takePhoto();
    await uploadsDone();
    expect(screen.getByText('เปลี่ยนแปลง: +1 รูป · −1 รูป')).toBeInTheDocument();
    expect(screen.getByText('รูปประกอบ (3)')).toBeInTheDocument();
    expect(screen.getByText('กรุณาใส่เหตุผลที่แก้ไข')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    fireEvent.change(screen.getByLabelText('เหตุผลที่แก้ไข (จำเป็น)'), {
      target: { value: 'Retake blurred photo' },
    });
    state.conflictWith = {
      currentVersion: 2,
      updatedBy: 'Malee',
      updatedAt: '2026-12-04T02:00:00.000Z',
    };
    fireEvent.click(saveButton());
    const alert = await screen.findByText(/Lot นี้ถูกแก้ไขโดย Malee/);
    expect(state.saves[0]?.body).toMatchObject({
      expectedVersion: 1,
      photoIds: ['c2', 'c3', expect.any(String)],
      reason: 'Retake blurred photo',
    });

    fireEvent.click(within(alert.parentElement!).getByRole('button', { name: 'โหลดใหม่' }));
    expect(await screen.findByText(/มีบันทึกแล้ว v2/)).toBeInTheDocument();
    expect(screen.getAllByText('ใหม่')).toHaveLength(1);
    expect(screen.getByText('เปลี่ยนแปลง: +1 รูป')).toBeInTheDocument();

    fireEvent.click(saveButton());
    expect(await screen.findByText('บันทึก v3 แล้ว')).toBeInTheDocument();
    expect(screen.getByText(/v2 เก็บใน revision history แล้ว/)).toBeInTheDocument();
    expect(state.saves[1]?.body).toMatchObject({ expectedVersion: 2 });
  });

  it('a save retried after a server error reuses its Idempotency-Key (spec test 11)', async () => {
    const { state } = installFakeApi({ session: true, saveFailures: 1 });
    renderApp('/lot/SB-2026-0300');
    await screen.findByText('Lot ใหม่');
    await takePhoto();
    await takePhoto();
    await uploadsDone();
    await waitFor(() => {
      expect(saveButton()).toBeEnabled();
    });

    fireEvent.click(saveButton());
    expect(await screen.findByText('เกิดข้อผิดพลาด กรุณาลองใหม่')).toBeInTheDocument();
    fireEvent.click(saveButton());
    await screen.findByText('บันทึก v1 แล้ว');
    expect(state.saves).toHaveLength(2);
    expect(state.saves[1]?.key).toBe(state.saves[0]?.key);
  });

  it('a failed upload can be retried; removing one in progress cancels it', async () => {
    installFakeApi({ session: true });
    put.mockRejectedValueOnce(new UploadHttpError(400));
    renderApp('/lot/SB-2026-0400');
    await screen.findByText('Lot ใหม่');
    await takePhoto();
    expect(await screen.findByText('อัปโหลดไม่สำเร็จ')).toBeInTheDocument();
    expect(screen.getByText('มีรูปที่อัปโหลดไม่สำเร็จ กดลองใหม่หรือลบออก')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ลองใหม่' }));
    await uploadsDone();
    expect(screen.queryByText('อัปโหลดไม่สำเร็จ')).not.toBeInTheDocument();

    let signal: AbortSignal | undefined;
    put.mockImplementationOnce((_u: string, _h: unknown, _b: Blob, _p: unknown, s: AbortSignal) => {
      signal = s;
      return new Promise(() => undefined); // hangs until cancelled
    });
    await takePhoto();
    await screen.findByRole('progressbar');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'ลบรูปนี้ 2' }));
    });
    expect(signal?.aborted).toBe(true);
    expect(screen.getAllByText('ใหม่')).toHaveLength(1);
  });

  it('blocks a Lot of another Area the operator also works in (one Lot, one Area)', async () => {
    const { state } = installFakeApi({ session: true, areas: [SB_AREA, GR_AREA] });
    state.records.set('GR-2026-0001', savedRecord('GR-2026-0001', GR_AREA, ['g1']));
    localStorage.setItem(`bagcheck.workArea.${ME.id}`, SB_AREA.id);
    renderApp('/lot/GR-2026-0001');
    expect(await screen.findByText('บันทึกใน Area นี้ไม่ได้')).toBeInTheDocument();
    expect(
      screen.getByText('Lot GR-2026-0001 เป็นของ Area GR เม็ด แต่คุณกำลังทำงานใน Area SB ถุงเล็ก'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'ถ่ายรูป' })).not.toBeInTheDocument();
  });

  it('blocks a Lot of an Area the operator is not assigned to (API 403)', async () => {
    const { state } = installFakeApi({ session: true });
    state.records.set('GR-2026-0001', savedRecord('GR-2026-0001', GR_AREA, ['g1']));
    renderApp('/lot/GR-2026-0001');
    expect(
      await screen.findByText(/Lot GR-2026-0001 เป็นของ Area อื่น แต่คุณกำลังทำงานใน Area SB/),
    ).toBeInTheDocument();
    expect(state.calls).not.toContain('POST /records/GR-2026-0001/photos:presign');
  });

  it('shows the Lot No. rule for a bad URL', async () => {
    installFakeApi({ session: true });
    renderApp('/lot/ab');
    expect(await screen.findByText(/รูปแบบ Lot No. ไม่ถูกต้อง/)).toBeInTheDocument();
  });

  it('says so when the camera is not allowed', async () => {
    installFakeApi({ session: true });
    removeCamera();
    renderApp('/lot/SB-2026-0500');
    await screen.findByText('Lot ใหม่');
    fireEvent.click(screen.getByRole('button', { name: 'ถ่ายรูป' }));
    expect(
      await screen.findByText('เปิดกล้องไม่ได้ กรุณาอนุญาตให้แอปใช้กล้อง แล้วลองอีกครั้ง'),
    ).toBeInTheDocument();
  });

  it('tells users without an Operator Area what to do', async () => {
    installFakeApi({ session: true, areas: [] });
    renderApp('/');
    expect(await screen.findByText(/ให้แจ้ง Area admin/)).toBeInTheDocument();
  });

  it('sends Supervisors to the report instead of the operator home', async () => {
    installFakeApi({ session: true, me: { ...ME, roles: ['Supervisor'] } });
    renderApp('/');
    expect(await screen.findByRole('link', { name: 'ไปหน้า Report หัวหน้างาน' })).toBeInTheDocument();
  });

  it('the Area chip reopens the picker', async () => {
    installFakeApi({ session: true, areas: [SB_AREA, GR_AREA] });
    localStorage.setItem(`bagcheck.workArea.${ME.id}`, SB_AREA.id);
    renderApp('/');
    fireEvent.click(await screen.findByRole('button', { name: 'เปลี่ยน Area' }));
    expect(await screen.findByText('เลือก Area ที่ทำงาน')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /เม็ด/ }));
    expect(await screen.findByRole('button', { name: 'เปลี่ยน Area' })).toHaveTextContent('GR');
    expect(screen.getByText('บันทึกรูปประกอบ Lot')).toBeInTheDocument();
  });
});
